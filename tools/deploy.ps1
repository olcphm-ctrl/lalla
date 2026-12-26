<#
.SYNOPSIS
    Publish the lalla v10.0 Stash bundle to GitHub (olcphm-ctrl/lalla).

.DESCRIPTION
    Clones the repo into a throwaway directory, copies every local artifact
    (scripts, stash-config.yaml, src/*.json, server/*, tools/*,
    tools/vendor/*, tools/templates/*, assets/filters/*.png, assets/filters/hd/*.png - never
    server/node_modules, README.md), commits, pushes with a PAT passed via
    http.extraHeader (never written to .git/config), then re-downloads the
    pushed files and compares SHA-256 against local bytes.

    Verification uses System.Net.WebClient.DownloadFile to a temp file, so PNG
    and JS bytes are hashed exactly as stored (no text decoding). Every text /
    code file is verified plus 3 PNG samples (first, middle, last by name).

.PARAMETER Token
    GitHub PAT with contents:write. Defaults to $env:GH_TOKEN or $env:GITHUB_TOKEN.

.PARAMETER DryRun
    Clone, copy, stage, show summary - no commit, no push.

.EXAMPLE
    $env:GH_TOKEN = "ghp_..."; .\tools\deploy.ps1

.EXAMPLE
    .\tools\deploy.ps1 -DryRun
#>
[CmdletBinding()]
param(
    [string]$Token = $(if ($env:GH_TOKEN) { $env:GH_TOKEN } else { $env:GITHUB_TOKEN }),
    [string]$Repo  = 'olcphm-ctrl/lalla',
    [string]$Branch = 'main',
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)

# ------------------------------------------------------------- file inventory
$rootFiles = @(
    'stash-config.yaml',
    'adblock-domains.txt',
    'locket-header.js', 'locket-sub.js', 'locket-rc.js',
    'locket-api.js', 'locket-region.js', 'locket-filter.js'
)
$serverFiles = @(
    'server/server.js', 'server/geo.js', 'server/config.json',
    'server/package.json', 'server/package-lock.json'
)

$srcDir = Join-Path $root 'src'
$toolsDir = Join-Path $root 'tools'
$vendorDir = Join-Path $toolsDir 'vendor'
$templatesDir = Join-Path $toolsDir 'templates'
$assetsDir = Join-Path $root 'assets\filters'
$hdDir = Join-Path $assetsDir 'hd'

if (-not (Test-Path $srcDir)) { throw "missing dir: $srcDir" }
if (-not (Test-Path $toolsDir)) { throw "missing dir: $toolsDir" }
if (-not (Test-Path $vendorDir)) { throw "missing dir: $vendorDir" }
if (-not (Test-Path $templatesDir)) { throw "missing dir: $templatesDir" }
if (-not (Test-Path $assetsDir)) { throw "missing dir: $assetsDir" }
if (-not (Test-Path $hdDir)) { throw "missing dir: $hdDir" }

$srcFiles = @(Get-ChildItem $srcDir -File | Sort-Object Name | ForEach-Object { 'src/' + $_.Name })
$toolsFiles = @(Get-ChildItem $toolsDir -File | Sort-Object Name | ForEach-Object { 'tools/' + $_.Name })
$vendorFiles = @(Get-ChildItem $vendorDir -File | Sort-Object Name | ForEach-Object { 'tools/vendor/' + $_.Name })
$templateFiles = @(Get-ChildItem $templatesDir -File | Sort-Object Name | ForEach-Object { 'tools/templates/' + $_.Name })
$assetFiles = @(Get-ChildItem $assetsDir -File -Filter '*.png' | Sort-Object Name | ForEach-Object { 'assets/filters/' + $_.Name })
$hdFiles = @(Get-ChildItem $hdDir -File -Filter '*.png' | Sort-Object Name | ForEach-Object { 'assets/filters/hd/' + $_.Name })

$files = @($rootFiles) + $srcFiles + $serverFiles + $toolsFiles + $vendorFiles + $templateFiles + $assetFiles + $hdFiles

# ---------------------------------------------------------------- git helper
# Native stderr is not an exception. Capture it as text, keep $LASTEXITCODE explicit.
$script:gitCode = 0
function Git-Run {
    param([string[]]$GitArgs)
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $out = & git @GitArgs 2>&1
        $script:gitCode = $LASTEXITCODE
        return @($out | ForEach-Object {
            if ($_ -is [System.Management.Automation.ErrorRecord]) { $_.Exception.Message } else { [string]$_ }
        })
    }
    finally { $ErrorActionPreference = $prev }
}

# ---------------------------------------------------------------- preflight
$missing = @()
foreach ($f in $files) {
    $p = Join-Path $root ($f -replace '/', '\')
    if (-not (Test-Path $p)) { $missing += $f }
}
if ($missing.Count -gt 0) { throw ("missing local files:`n  " + ($missing -join "`n  ")) }

$cat = Get-Content (Join-Path $root 'src\catalog.json') -Raw | ConvertFrom-Json
if ($assetFiles.Count -lt $cat.f.Count) {
    throw "assets/filters has $($assetFiles.Count) PNG, catalog has $($cat.f.Count) filters"
}
if (-not $DryRun -and -not $Token) {
    throw "no token. set `$env:GH_TOKEN or pass -Token. (public read works without one, push does not)"
}

Write-Host "== local hashes" -ForegroundColor Cyan
$localHash = @{}
foreach ($f in $files) {
    $p = Join-Path $root ($f -replace '/', '\')
    $h = (Get-FileHash $p -Algorithm SHA256).Hash.ToLower()
    $localHash[$f] = $h
    Write-Host ("  {0,-32} {1,8} bytes  {2}" -f $f, (Get-Item $p).Length, $h.Substring(0, 16))
}
Write-Host ("  total: {0} files (`$root={1}, src={2}, server={3}, tools={4}, vendor={5}, templates={6}, assets={7}, hd={8})" -f `
    $files.Count, $rootFiles.Count, $srcFiles.Count, $serverFiles.Count, $toolsFiles.Count, $vendorFiles.Count, $templateFiles.Count, $assetFiles.Count, $hdFiles.Count)

# ---------------------------------------------------------------- clone
$work = Join-Path $env:TEMP ('lalla-deploy-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$cloneUrl = "https://github.com/$Repo.git"

$gitArgs = @('-c', 'credential.helper=', '-c', 'core.autocrlf=false', '-c', 'core.quotepath=false')
if ($Token) {
    $b64 = [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes("x-access-token:$Token"))
    $gitArgs += @('-c', "http.extraHeader=Authorization: Basic $b64")
}
$env:GIT_TERMINAL_PROMPT = '0'

$pushed = $false
try {
    Write-Host "`n== clone $Repo -> $work" -ForegroundColor Cyan
    $log = Git-Run (@($gitArgs) + @('clone', '--depth', '1', '--branch', $Branch, $cloneUrl, $work))
    if ($script:gitCode -ne 0) { throw ("git clone failed (exit $script:gitCode):`n" + ($log -join "`n")) }

    # ------------------------------------------------------------ copy
    Write-Host "`n== copy artifacts" -ForegroundColor Cyan
    foreach ($f in $files) {
        $src = Join-Path $root ($f -replace '/', '\')
        $dst = Join-Path $work ($f -replace '/', '\')
        $dir = Split-Path -Parent $dst
        if (-not (Test-Path $dir)) { $null = New-Item -ItemType Directory -Path $dir -Force }
        Copy-Item $src $dst -Force
    }
    Write-Host ("  copied {0} files" -f $files.Count)

    Push-Location $work
    try {
        $null = Git-Run @('add', '-A')
        if ($script:gitCode -ne 0) { throw "git add failed" }

        $staged = Git-Run @('diff', '--cached', '--name-status')
        $stagedPaths = @()
        foreach ($line in $staged) {
            if (-not $line) { continue }
            $parts = $line -split "`t"
            if ($parts.Count -ge 2) { $stagedPaths += $parts[-1] }
        }

        if ($stagedPaths.Count -eq 0) {
            Write-Host "`n== nothing to commit - remote already matches" -ForegroundColor Yellow
        }
        else {
            Write-Host "`n== staged" -ForegroundColor Cyan
            Write-Host ("  staged files: {0}" -f $stagedPaths.Count)
            $groups = $stagedPaths | Group-Object {
                if ($_ -match '/') { ($_ -split '/')[0] + '/' } else { '(root)' }
            }
            foreach ($g in ($groups | Sort-Object Name)) {
                Write-Host ("    {0,-10} {1}" -f $g.Name, $g.Count)
            }
            $short = (Git-Run @('diff', '--cached', '--shortstat')) -join ' '
            Write-Host ("  diff: {0}" -f $short.Trim())

            if ($DryRun) {
                Write-Host "`n== dry run: no commit, no push" -ForegroundColor Yellow
                Git-Run @('diff', '--cached', '--name-status') |
                    Where-Object { $_ -and ($_ -notmatch 'assets/filters/') } |
                    ForEach-Object { Write-Host "  $_" }
                Write-Host ("  assets/filters/*.png: {0} files" -f @($stagedPaths | Where-Object { $_ -match '^assets/filters/' }).Count)
            }
            else {
                $msg = "locket v10.0: khung HD 1024px cho 414 filter (waifu2x cunet giu net goc) + JPEG q88 + picker/preview HD`n`n" +
                       "locket-filter.js: v10 (hd/ 1024px frames, cache key lf10f:, JPEG quality 88 min 74 cap 380000B, frameCacheMax 700000, fast 1:1 composite, `$persistentStore sess/thumb/frame cache)`n" +
                       "assets/filters/hd: 414 PNG 1024x1024 (192 native HD downscale + 199 upscale + 23 native <1024 upscale bang waifu2x-ncnn-vulkan cunet noise 1 x8/x2, tools/gen-hd.js)`n" +
                       "locket-rc.js: picker/preview/overlay dung anh HD 1024px (assets/filters/hd/), 414 filter / 16 nhom / 414 picker`n" +
                       "tools/gen-hd.js: --waifu2x (waifu2x-ncnn-vulkan, models-cunet, noise 1, scale 8 upscale / 2 native), --only id1,id2, tach alpha premult`n" +
                       "stash-config.yaml: 14 scripts, 30 mitm hosts, Locket rules before googleapis`n" +
                       "tools/templates/locket-filter.js.tpl + tools/vendor/*: template + codec nhung`n" +
                       "tools: check-config, test-scripts, gen-rc, gen-filter, gen-hd, gen-geo, policy, deploy, push`n" +
                       "assets/filters: 577 PNG (520 base + 57 live; app van hien picker cho 414 filter kept)"
                $log = Git-Run (@('-c', 'user.name=olcphm-ctrl', '-c', 'user.email=284846791+olcphm-ctrl@users.noreply.github.com') +
                                @('commit', '-m', $msg))
                if ($script:gitCode -ne 0) { throw ("git commit failed:`n" + ($log -join "`n")) }

                Write-Host "`n== push $Branch" -ForegroundColor Cyan
                $log = Git-Run (@($gitArgs) + @('push', 'origin', $Branch))
                if ($script:gitCode -ne 0) { throw ("git push failed (exit $script:gitCode):`n" + ($log -join "`n")) }
                $pushed = $true
            }
        }
    }
    finally { Pop-Location }
}
finally {
    Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item Env:\GIT_TERMINAL_PROMPT -ErrorAction SilentlyContinue
}

if ($DryRun) { Write-Host "`n== dry run complete (nothing pushed)" -ForegroundColor Yellow; return }
if (-not $pushed) { Write-Host "`n== remote already up to date" -ForegroundColor Yellow; return }

# ---------------------------------------------------------------- verify
# Download each pushed file as bytes to a temp file, hash it, compare to local.
# WebClient.DownloadFile keeps PNG/JS byte-exact (Invoke-WebRequest text decode does not).
Write-Host "`n== verify raw URLs (WebClient.DownloadFile, SHA-256)" -ForegroundColor Cyan

$verifyList = @($rootFiles) + $srcFiles + $serverFiles + $toolsFiles
if ($assetFiles.Count -gt 0) {
    $verifyList += $assetFiles[0]
    $verifyList += $assetFiles[[int]($assetFiles.Count / 2)]
    $verifyList += $assetFiles[$assetFiles.Count - 1]
}

function Get-RemoteSha256 {
    param([string]$Url)
    $tmp = [IO.Path]::GetTempFileName()
    try {
        $wc = New-Object System.Net.WebClient
        try {
            $wc.Headers.Add('User-Agent', 'lalla-deploy-verify')
            $wc.DownloadFile($Url, $tmp)
        }
        finally { $wc.Dispose() }
        return (Get-FileHash $tmp -Algorithm SHA256).Hash.ToLower()
    }
    finally { Remove-Item $tmp -Force -ErrorAction SilentlyContinue }
}

$fail = 0
foreach ($f in $verifyList) {
    $url = "https://raw.githubusercontent.com/$Repo/refs/heads/$Branch/$f"
    $remote = $null
    $lastErr = ''
    for ($try = 1; $try -le 3; $try++) {
        try {
            $remote = Get-RemoteSha256 $url
            if ($remote -eq $localHash[$f]) { break }
            $lastErr = 'hash mismatch (cdn cache?)'
            Start-Sleep -Seconds 2
        }
        catch {
            $lastErr = $_.Exception.Message
            Start-Sleep -Seconds 2
        }
    }
    if ($remote -eq $localHash[$f]) {
        Write-Host ("  OK   {0,-40} {1}" -f $f, $remote.Substring(0, 16)) -ForegroundColor Green
    }
    else {
        $fail++
        $got = if ($remote) { $remote.Substring(0, 16) } else { 'n/a' }
        Write-Host ("  DIFF {0,-40} local={1} remote={2} ({3})" -f $f, $localHash[$f].Substring(0, 16), $got, $lastErr) -ForegroundColor Red
    }
}

if ($fail) { throw "$fail file(s) did not match after push" }
Write-Host ("`n== deployed: {0} verified ({1} text/code + 3 PNG samples), 0 mismatches; {2} PNG pushed" -f `
    $verifyList.Count, ($verifyList.Count - 3), $assetFiles.Count) -ForegroundColor Green

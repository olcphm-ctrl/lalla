<#
.SYNOPSIS
    Publish the lalla v6.2 Stash bundle to GitHub (olcphm-ctrl/lalla).

.DESCRIPTION
    Clones the repo into a throwaway directory, copies every local artifact
    (scripts, stash-config.yaml, README.md, package.json, vercel.json, Dockerfile,
    api/*, src/*.json, server/*, tools/*, assets/filters/*.png + *.webp - never
    server/node_modules), commits, pushes with a PAT passed via http.extraHeader
    (never written to .git/config), then re-downloads the pushed files and
    compares SHA-256 against local bytes.

    Verification uses System.Net.WebClient.DownloadFile to a temp file, so PNG,
    WebP and JS bytes are hashed exactly as stored (no text decoding). Every
    text / code file is verified plus PNG and HD WebP frame samples.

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
    'stash-config.yaml', 'README.md', '.gitignore',
    'locket-header.js', 'locket-sub.js', 'locket-rc.js',
    'locket-api.js', 'locket-region.js', 'locket-filter.js',
    'package.json', 'vercel.json', 'Dockerfile', '.dockerignore', '.vercelignore'
)
$serverFiles = @(
    'server/server.js', 'server/handler.js', 'server/geo.js', 'server/config.json',
    'server/package.json', 'server/package-lock.json'
)

$srcDir = Join-Path $root 'src'
$toolsDir = Join-Path $root 'tools'
$apiDir = Join-Path $root 'api'
$assetsDir = Join-Path $root 'assets\filters'

if (-not (Test-Path $srcDir)) { throw "missing dir: $srcDir" }
if (-not (Test-Path $toolsDir)) { throw "missing dir: $toolsDir" }
if (-not (Test-Path $apiDir)) { throw "missing dir: $apiDir" }
if (-not (Test-Path $assetsDir)) { throw "missing dir: $assetsDir" }

$apiFiles = @(Get-ChildItem $apiDir -File | Sort-Object Name | ForEach-Object { 'api/' + $_.Name })
$srcFiles = @(Get-ChildItem $srcDir -File | Sort-Object Name | ForEach-Object { 'src/' + $_.Name })
$toolsFiles = @(Get-ChildItem $toolsDir -File | Sort-Object Name | ForEach-Object { 'tools/' + $_.Name })
$allAssetFiles = @(Get-ChildItem $assetsDir -File | Where-Object { $_.Extension -in '.png', '.webp' } | Sort-Object Name)
$assetFiles = @($allAssetFiles | ForEach-Object { 'assets/filters/' + $_.Name })
$pngFiles = @($allAssetFiles | Where-Object { $_.Extension -eq '.png' })
$webpFiles = @($allAssetFiles | Where-Object { $_.Extension -eq '.webp' })
$metaFiles = @('assets/hd-manifest.json')

$files = @($rootFiles) + $apiFiles + $metaFiles + $srcFiles + $serverFiles + $toolsFiles + $assetFiles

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
if ($allAssetFiles.Count -lt $cat.f.Count) {
    throw "assets/filters has $($allAssetFiles.Count) frame files ($($pngFiles.Count) png + $($webpFiles.Count) webp), catalog has $($cat.f.Count) filters"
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
    if ($f -notmatch '^assets/filters/') {
        Write-Host ("  {0,-32} {1,8} bytes  {2}" -f $f, (Get-Item $p).Length, $h.Substring(0, 16))
    }
}
$assetBytes = ($allAssetFiles | Measure-Object -Property Length -Sum).Sum
Write-Host ("  assets/filters/*                {0} files ({1} png + {2} webp), {3:N0} bytes" -f $assetFiles.Count, $pngFiles.Count, $webpFiles.Count, $assetBytes)
Write-Host ("  total: {0} files (`$root={1}, api={2}, meta={3}, src={4}, server={5}, tools={6}, assets={7})" -f `
    $files.Count, $rootFiles.Count, $apiFiles.Count, $metaFiles.Count, $srcFiles.Count, $serverFiles.Count, $toolsFiles.Count, $assetFiles.Count)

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

    # Prune tracked files that are no longer in the local inventory (replaced
    # 160px PNGs, removed tools). Root-level upstream scripts (youtube/spot/...)
    # are left alone; the managed dirs below are authoritative from $files.
    $managed = @('assets/filters', 'src', 'tools', 'api', 'server')
    $keep = @{}
    foreach ($f in $files) { $keep[$f] = $true }
    $removed = 0
    foreach ($m in $managed) {
        $mdir = Join-Path $work ($m -replace '/', '\')
        if (-not (Test-Path $mdir)) { continue }
        Get-ChildItem $mdir -File -Recurse | ForEach-Object {
            $rel = ($_.FullName.Substring($work.Length + 1) -replace '\\', '/')
            if ($rel -like 'server/node_modules/*' -or $rel -like 'server/.hd-cache/*') { return }
            if (-not $keep.ContainsKey($rel)) { Remove-Item $_.FullName -Force; $removed++ }
        }
    }
    Write-Host ("  pruned {0} stale files not in the local inventory" -f $removed)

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
                Write-Host ("  assets/filters/*: {0} files ({1} png + {2} webp)" -f @($stagedPaths | Where-Object { $_ -match '^assets/filters/' }).Count, $pngFiles.Count, $webpFiles.Count)
            }
            else {
                $msg = "locket v6.3: fast data-URL path for phone + 10s client timeout + adaptive body`n`n" +
                       "server: handler.js inline base64 photo extraction (skips slow Firebase fetch) + URL photo cache 10min/64MB + ipv4first + :443 normalize + bodyShape/inline timing logs; LALLA_URL_MODE=data default for live tunnel (hosted /r/ kept for public hosts)`n" +
                       "locket-filter.js: timeout 10s/base (was 3s, tripped breaker mid-response), big metadata-only bodies slimmed to {image_url,filter_id,+uid,+lalla_photos}, big bodies carrying an inline photo forwarded intact`n" +
                       "tools: test-server 49 checks (inline photo, junk base64), test-scripts 120 checks (slim body, inline kept, multi slim)`n" +
                       "README: v6.3 diagnosis + troubleshooting update`n" +
                       "assets/filters: 211 HD webp + 366 png = 577 frames; 520 filters / 224 multi-slot"
                $log = Git-Run (@('-c', 'user.name=loc', '-c', 'user.email=loc@users.noreply.github.com') +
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

$verifyList = @($rootFiles) + $apiFiles + $metaFiles + $srcFiles + $serverFiles + $toolsFiles
$assetSampleNames = @()
if ($pngFiles.Count -gt 0) {
    $assetSampleNames += @($pngFiles[0].Name, $pngFiles[[int]($pngFiles.Count / 2)].Name, $pngFiles[$pngFiles.Count - 1].Name)
}
foreach ($n in @('pb_khung4_kuromi_no_tim.webp', 'cmt_locket.webp')) {
    if (Test-Path (Join-Path $assetsDir $n)) { $assetSampleNames += $n }
}
if ($webpFiles.Count -gt 0) { $assetSampleNames += $webpFiles[$webpFiles.Count - 1].Name }
$assetSampleNames = @($assetSampleNames | Select-Object -Unique)
foreach ($n in $assetSampleNames) { $verifyList += ('assets/filters/' + $n) }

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
Write-Host ("`n== deployed: {0} verified ({1} text/code + {2} frame samples), 0 mismatches; {3} frames pushed ({4} png + {5} webp)" -f `
    $verifyList.Count, ($verifyList.Count - $assetSampleNames.Count), $assetSampleNames.Count, $assetFiles.Count, $pngFiles.Count, $webpFiles.Count) -ForegroundColor Green

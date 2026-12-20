<#
  push.ps1 - push this bundle to GitHub with a Personal Access Token.

  Why this exists: the Git Credential Manager browser flow on this machine is
  broken - it opens http://127.0.0.1:<random>/?code=... and nothing is
  listening on that port, so GitHub shows ERR_CONNECTION_REFUSED. This script
  bypasses the credential helper completely and pushes over HTTPS.

  Native git writes progress to stderr ("From https://..."), which Windows
  PowerShell turns into ErrorRecords under $ErrorActionPreference = 'Stop'.
  Every git call below goes through Git-Exec, which captures stderr as text
  and returns an explicit exit code.

  PAT: https://github.com/settings/tokens
       "Generate new token (classic)" -> scope: repo
       (fine-grained also works: Contents = Read and write)

  Usage:
    .\tools\push.ps1                 # hidden prompt for the token
    .\tools\push.ps1 -Token ghp_xxx  # token on the command line

  Run from anywhere; it cd's to the bundle root itself.
#>
param(
  [string]$Token,
  [string]$Repo = 'olcphm-ctrl/lalla',
  [string]$Branch = 'main'
)

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Join-Path $PSScriptRoot '..')

function Git-Exec {
  param([string[]]$GitArgs)
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $out = & git @GitArgs 2>&1
    $code = $LASTEXITCODE
    $lines = @($out | ForEach-Object {
      if ($_ -is [System.Management.Automation.ErrorRecord]) { $_.Exception.Message } else { [string]$_ }
    })
    return @{ Code = $code; Lines = $lines }
  }
  finally { $ErrorActionPreference = $prev }
}

if (-not $Token) {
  $sec  = Read-Host -AsSecureString 'Paste GitHub PAT (input hidden, then Enter)'
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
  $Token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
}
$Token = $Token.Trim()
if ($Token.Length -lt 20) { throw 'Token looks too short - paste the full PAT.' }

# --- repo state -------------------------------------------------------------
if (-not (Test-Path '.git')) {
  $null = Git-Exec @('init', '-b', $Branch)
  $null = Git-Exec @('config', 'core.autocrlf', 'false')
  $null = Git-Exec @('config', 'core.eol', 'lf')
}
$rm = Git-Exec @('remote')
if (-not ($rm.Lines -contains 'origin')) { $null = Git-Exec @('remote', 'add', 'origin', "https://github.com/$Repo.git") }

# local commits on top of origin/main so the push is a fast-forward
$f = Git-Exec @('fetch', '--depth=1', 'origin', $Branch)
if ($f.Code -eq 0) {
  $b = Git-Exec @('rev-parse', '--verify', '-q', "origin/$Branch")
  if ($b.Code -eq 0) {
    $base = ($b.Lines -join '').Trim()
    if ($base) { $null = Git-Exec @('reset', '--mixed', $base) }
  }
}

$st = Git-Exec @('status', '--porcelain')
if (($st.Lines -join "`n").Trim()) {
  $null = Git-Exec @('add', '-A')
  $c = Git-Exec @('-c', 'user.name=olcphm-ctrl', '-c', 'user.email=olcphm-ctrl@users.noreply.github.com',
                  'commit', '-q', '-m', 'bundle v6.1: 211 HD webp frames + geo reading order + always-on compositor (Vercel/Docker) + stateless strip')
  if ($c.Code -ne 0) { throw ("git commit failed:`n" + ($c.Lines -join "`n")) }
}

$ls = Git-Exec @('ls-tree', '-r', '--name-only', 'HEAD')
$lg = Git-Exec @('log', '--oneline', '-1')
Write-Host ("files in commit : " + $ls.Lines.Count)
Write-Host ("head            : " + (($lg.Lines | Select-Object -First 1)))

# --- push -------------------------------------------------------------------
$pushUrl = "https://$Token@github.com/$Repo.git"
$p = Git-Exec @('-c', 'credential.helper=', 'push', $pushUrl, "HEAD:$Branch")
$p.Lines | ForEach-Object { Write-Host ($_ -replace [regex]::Escape($Token), '<token>') }
$pushCode = $p.Code
$Token = $null

if ($pushCode -ne 0) {
  throw "push failed (exit $pushCode). If it says 'non-fast-forward', run: git fetch origin $Branch; then rerun this script."
}
Write-Host "push            : OK"

# --- verify what GitHub actually serves ------------------------------------
$tmp = Join-Path $env:TEMP ('lalla-verify-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp | Out-Null
$checks = @(
  'stash-config.yaml',
  '.gitignore',
  'api/index.js',
  'vercel.json',
  'Dockerfile',
  'server/handler.js',
  'assets/hd-manifest.json',
  'assets/filters/pb_cosmic_besties.png',
  'assets/filters/pb_instant_4cut.png',
  'assets/filters/lens_korean_soft_glow.png',
  'assets/filters/pb_khung4_kuromi_no_tim.webp',
  'assets/filters/pb_single_denim_ripped.webp',
  'src/geo.json',
  'locket-rc.js',
  'locket-filter.js'
)
$fail = 0
foreach ($p in $checks) {
  $local = (Get-FileHash -Algorithm SHA256 -LiteralPath $p).Hash.ToLower()
  $url   = "https://raw.githubusercontent.com/$Repo/refs/heads/$Branch/$p"
  $dest  = Join-Path $tmp ([guid]::NewGuid().ToString('N'))
  $ok = $false
  for ($i = 0; $i -lt 8; $i++) {
    try {
      Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 30 -OutFile $dest | Out-Null
      $remote = (Get-FileHash -Algorithm SHA256 -LiteralPath $dest).Hash.ToLower()
      if ($remote -eq $local) { $ok = $true; break }
    } catch { }
    Start-Sleep -Seconds 2
  }
  if ($ok) { Write-Host ("  OK   $p  $local") }
  else     { Write-Host ("  FAIL $p  local=$local"); $fail++ }
}
Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue

if ($fail -gt 0) { Write-Host "verify          : $fail file(s) not matching yet (raw cache - rerun in ~30s)" }
else             { Write-Host "verify          : all checked files match local SHA-256" }
Write-Host ""
Write-Host "Next: Stash -> refresh config + scripts, then reopen Locket."

<#
  push.ps1 - push this bundle to GitHub with a Personal Access Token.

  Why this exists: the Git Credential Manager browser flow on this machine is
  broken - it opens http://127.0.0.1:<random>/?code=... and nothing is
  listening on that port, so GitHub shows ERR_CONNECTION_REFUSED. This script
  bypasses the credential helper completely and pushes over HTTPS.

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
  git init -b $Branch | Out-Null
  git config core.autocrlf false
  git config core.eol lf
}
$remotes = @(git remote)
if ($remotes -notcontains 'origin') { git remote add origin "https://github.com/$Repo.git" }

# local commits on top of origin/main so the push is a fast-forward
git fetch --depth=1 origin $Branch 2>$null | Out-Null
if ($LASTEXITCODE -eq 0) {
  $base = git rev-parse --verify -q "origin/$Branch"
  if ($base) { git reset --mixed $base | Out-Null }
}

if (git status --porcelain) {
  # README.md is kept local-only (operator cleared it on GitHub) - never stage it.
  git add -A -- . ':(exclude)README.md' ':(exclude)tools/.hd-cache'
  git -c user.name='olcphm-ctrl' -c user.email='284846791+olcphm-ctrl@users.noreply.github.com' `
      commit -q -m 'locket v10: khung HD 1024px (waifu2x cunet giu net goc) + JPEG q88 + picker/preview HD'
}

Write-Host ("files in commit : " + (git ls-tree -r --name-only HEAD | Measure-Object).Count)
Write-Host ("head            : " + (git log --oneline -1))

# --- push -------------------------------------------------------------------
$pushUrl = "https://$Token@github.com/$Repo.git"
git -c credential.helper= push $pushUrl "HEAD:$Branch" 2>&1 |
  ForEach-Object { $_.ToString().Replace($Token, '<token>') }
$pushCode = $LASTEXITCODE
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
  'adblock-domains.txt',
  'assets/filters/pb_cosmic_besties.png',
  'assets/filters/pb_instant_4cut.png',
  'assets/filters/hd/pb_instant_4cut.png',
  'assets/filters/hd/pb_photobooth_hello_kitty.png',
  'assets/filters/hd/pb_khung1_luffy.png',
  'assets/filters/hd/pb_khung4_kuromi_no_tim.png',
  'tools/hd-map.json',
  'tools/gen-hd.js',
  'tools/gen-adblock.js',
  'src/filter-policy.json',
  'tools/policy.js',
  'tools/templates/locket-filter.js.tpl',
  'tools/vendor/UPNG.js',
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

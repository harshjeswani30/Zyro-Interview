<#
.SYNOPSIS
  Start a desktop release build (Windows + macOS) on GitHub Actions, on demand.

.DESCRIPTION
  Pushing to main no longer builds anything. Run this when you want a new version:
  it checks that your work is pushed, shows the version it will build and what
  changed since the last release, asks once, then starts the "Release Desktop App"
  workflow and follows it until the installers are on Zyro-Ai-Downloads.

.EXAMPLE
  pnpm release                     # next patch version, e.g. 1.0.4 -> 1.0.5
  pnpm release minor               # 1.0.4 -> 1.1.0
  pnpm release major               # 1.0.4 -> 2.0.0
  pnpm release -Version 1.2.0      # exact version
  pnpm release -Notes "Faster answers, bug fixes"
  pnpm release -DryRun             # show what would happen, start nothing
#>
param(
  [Parameter(Position = 0)]
  [ValidateSet('patch', 'minor', 'major')]
  [string]$Bump = 'patch',
  [string]$Version = '',
  [string]$Notes = '',
  [switch]$Yes,
  [switch]$NoWatch,
  [switch]$DryRun
)

# Not 'Stop': Windows PowerShell 5.1 turns any native stderr line (gh/git) into a
# terminating error under 'Stop'. Every native call checks $LASTEXITCODE instead.
$ErrorActionPreference = 'Continue'
$OutputEncoding = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = $OutputEncoding

$Workflow = 'release.yml'
$DownloadsRepo = 'harshjeswani30/Zyro-Ai-Downloads'
$AppPaths = @('src', 'resources', 'build', 'electron-builder.yml', 'package.json', 'pnpm-lock.yaml')

function Write-Step([string]$Text) { Write-Host "`n> $Text" -ForegroundColor Cyan }
function Write-Warn([string]$Text) { Write-Host "  ! $Text" -ForegroundColor Yellow }
function Stop-Release([string]$Text) { Write-Host "`nX $Text" -ForegroundColor Red; exit 1 }
function Confirm-Choice([string]$Question) {
  if ($Yes) { return $true }
  $answer = Read-Host "$Question (y/N)"
  return ($answer -match '^(y|yes|haan|ha|h)$')
}
function Invoke-Git { $out = & git @args 2>$null; if ($LASTEXITCODE -ne 0) { return $null }; return $out }
function Test-SemVer([string]$v) { return ($v -match '^\d+\.\d+\.\d+$') }
function ConvertTo-SemVer([string]$v) { return [version]$v }

Set-Location (Split-Path -Parent $PSScriptRoot)

# -- Tools ----------------------------------------------------------------------
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { Stop-Release 'GitHub CLI (gh) nahi mila. Install: winget install GitHub.cli' }
& gh auth status *> $null
if ($LASTEXITCODE -ne 0) { Stop-Release 'gh login nahi hai. Pehle chalao: gh auth login' }
$Repo = (& gh repo view --json nameWithOwner -q .nameWithOwner 2>$null)
if (-not $Repo) { Stop-Release 'Is folder ka GitHub repo nahi mila.' }

if ($Version) {
  $Version = $Version.TrimStart('v')
  if (-not (Test-SemVer $Version)) { Stop-Release "Version '$Version' galat hai - format X.Y.Z hona chahiye (jaise 1.2.0)." }
}

# -- Is the code on GitHub? -------------------------------------------------------
Write-Step 'Code check kar raha hoon'
$branch = Invoke-Git rev-parse --abbrev-ref HEAD
& git fetch origin main --quiet 2>$null
if ($LASTEXITCODE -ne 0) { Stop-Release 'git fetch fail hua - internet check karo.' }

$dirty = Invoke-Git status --porcelain -- $AppPaths
if ($dirty) {
  Write-Warn 'App files me kuch changes commit nahi hue hain - ye is build me NAHI jayenge:'
  $dirty | Select-Object -First 10 | ForEach-Object { Write-Host "      $_" }
  if (-not (Confirm-Choice '  Inke bina build karu?')) { Stop-Release 'Ruk gaya. Pehle commit + push karo, phir dobara chalao.' }
}

if ($branch -eq 'main') {
  $ahead = Invoke-Git rev-list --count origin/main..HEAD
  if ([int]$ahead -gt 0) {
    Write-Warn "$ahead local commit(s) abhi GitHub par push nahi hue. Build GitHub wale code se banta hai."
    if ($DryRun) {
      Write-Warn '(dry run: push skip)'
    } elseif (Confirm-Choice '  Abhi push kar du? (push se ab build start nahi hota)') {
      & git push origin main
      if ($LASTEXITCODE -ne 0) { Stop-Release 'git push fail hua.' }
    } elseif (-not (Confirm-Choice '  Bina push kiye, GitHub wale purane code se build karu?')) {
      Stop-Release 'Ruk gaya.'
    }
  }
} else {
  Write-Warn "Aap '$branch' branch par ho. Build hamesha GitHub ki main branch se banta hai."
}

# -- Latest release and next version ---------------------------------------------
Write-Step 'Latest release dekh raha hoon'
$latest = $null
$latestJson = & gh api "repos/$DownloadsRepo/releases/latest" 2>$null
if ($LASTEXITCODE -eq 0 -and $latestJson) {
  $rel = $latestJson | ConvertFrom-Json
  $tag = "$($rel.tag_name)".TrimStart('v')
  if (Test-SemVer $tag) { $latest = [pscustomobject]@{ Version = $tag; Body = "$($rel.body)"; Date = $rel.published_at } }
}

$pkgVersion = (Get-Content package.json -Raw | ConvertFrom-Json).version

if ($Version) {
  if ($latest -and (ConvertTo-SemVer $Version) -le (ConvertTo-SemVer $latest.Version)) {
    Stop-Release "Version $Version latest release v$($latest.Version) se badi honi chahiye."
  }
  $next = $Version
} elseif (-not $latest) {
  $next = $pkgVersion
} elseif ((ConvertTo-SemVer $pkgVersion) -gt (ConvertTo-SemVer $latest.Version)) {
  $next = $pkgVersion
} else {
  $p = $latest.Version.Split('.') | ForEach-Object { [int]$_ }
  switch ($Bump) {
    'major' { $next = "$($p[0] + 1).0.0" }
    'minor' { $next = "$($p[0]).$($p[1] + 1).0" }
    default { $next = "$($p[0]).$($p[1]).$($p[2] + 1)" }
  }
}

# -- What changed since the last release -----------------------------------------
$changes = @()
if ($latest) {
  $sha = $null
  if ($latest.Body -match 'source-commit:\s*([0-9a-f]{7,40})') { $sha = $Matches[1] }
  $shaKnown = $false
  if ($sha) { & git cat-file -e "$sha^{commit}" 2>$null; $shaKnown = ($LASTEXITCODE -eq 0) }
  if ($shaKnown) {
    $changes = @(Invoke-Git log --oneline --no-merges "$sha..origin/main" -- $AppPaths)
  } elseif ($latest.Date) {
    $changes = @(Invoke-Git log --oneline --no-merges "--since=$($latest.Date)" origin/main -- $AppPaths)
  }
  $changes = @($changes | Where-Object { $_ })
}

Write-Host ''
Write-Host '  ----------------------------------------------' -ForegroundColor DarkGray
if ($latest) { Write-Host "  Latest release : v$($latest.Version)" } else { Write-Host '  Latest release : koi nahi (pehla release)' }
Write-Host "  package.json   : $pkgVersion"
Write-Host "  Naya version   : v$next" -ForegroundColor Green
Write-Host '  Build          : Windows (.exe) + macOS (.dmg) -> Zyro-Ai-Downloads'
Write-Host '  ----------------------------------------------' -ForegroundColor DarkGray

if ($latest) {
  if ($changes.Count -eq 0) {
    Write-Warn "v$($latest.Version) ke baad app code me koi change nahi dikha."
    if (-not (Confirm-Choice '  Phir bhi naya version banau?')) { Stop-Release 'Ruk gaya - kuch naya nahi tha.' }
  } else {
    Write-Host "`n  v$($latest.Version) ke baad app changes ($($changes.Count)):"
    $changes | Select-Object -First 15 | ForEach-Object { Write-Host "    - $_" }
    if ($changes.Count -gt 15) { Write-Host "    ... aur $($changes.Count - 15)" }
  }
}

if (-not $Notes -and $changes.Count -gt 0) {
  # Commit subjects (without the hash) become the release notes by default.
  $Notes = ($changes | Select-Object -First 20 | ForEach-Object { '- ' + ($_ -replace '^[0-9a-f]+\s+', '') }) -join "`n"
}

if ($DryRun) {
  Write-Host "`n  Release notes:" -ForegroundColor DarkGray
  if ($Notes) { $Notes.Split("`n") | ForEach-Object { Write-Host "    $_" } } else { Write-Host '    (koi nahi)' }
  Write-Host "`n(dry run) Kuch start nahi kiya." -ForegroundColor Yellow
  exit 0
}

if (-not (Confirm-Choice "`n  v$next ka build start karu?")) { Stop-Release 'Cancel kar diya.' }

# -- Start the workflow -----------------------------------------------------------
Write-Step "v$next ka build start kar raha hoon"
$inputs = @{ bump = $Bump; version = $(if ($Version) { $Version } else { '' }); notes = $Notes } | ConvertTo-Json -Compress
$started = (Get-Date).ToUniversalTime().AddSeconds(-5)
$inputs | & gh workflow run $Workflow --repo $Repo --ref main --json
if ($LASTEXITCODE -ne 0) { Stop-Release 'Workflow start nahi hua.' }

$run = $null
for ($i = 0; $i -lt 15 -and -not $run; $i++) {
  Start-Sleep -Seconds 2
  $list = & gh run list --repo $Repo --workflow $Workflow --event workflow_dispatch --limit 5 --json databaseId,url,createdAt 2>$null | ConvertFrom-Json
  $run = $list | Where-Object { ([datetime]$_.createdAt).ToUniversalTime() -ge $started } | Select-Object -First 1
}
if (-not $run) {
  Write-Warn "Build start ho gaya, lekin run abhi list me nahi aaya. Yahan dekho: https://github.com/$Repo/actions/workflows/$Workflow"
  exit 0
}
Write-Host "  Run: $($run.url)"

if ($NoWatch) {
  Write-Host "`nBuild chal raha hai (~10-12 min). Release yahan aayega: https://github.com/$DownloadsRepo/releases/tag/v$next" -ForegroundColor Green
  exit 0
}

Write-Step 'Build follow kar raha hoon (~10-12 min, Ctrl+C se sirf dekhna band hoga - build chalta rahega)'
& gh run watch $run.databaseId --repo $Repo --exit-status --interval 30
if ($LASTEXITCODE -ne 0) { Stop-Release "Build fail hua. Logs: $($run.url)" }

Write-Host "`nDone! v$next live hai: https://github.com/$DownloadsRepo/releases/tag/v$next" -ForegroundColor Green
Write-Host '  Website download button aur app ka auto-update ab isi version ko dikhayenge.'

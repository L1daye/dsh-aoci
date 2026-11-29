# install.ps1 — connect dsh-aoci to a DSH profile.
#
#   .\install.ps1                 # default profile: desktop
#   .\install.ps1 -DryRun
#   .\install.ps1 -Uninstall
#
# What it does:
#   1. symlink this folder into <profile>\node_modules\dsh-aoci
#   2. add "dsh-aoci" to the profile package.json (dependencies + dsh.profile.bundles)
#   3. remove the legacy `mcp-aoci-*` insert rows from <profile>\cordis.patch.yml, so the same
#      tools are not registered twice
#   4. seed <DSH_HOME>\plugins-data\aoci\state.json with every project on, only when it is absent
#
# Restart the Harness once afterwards: the bundle list is read at startup.
[CmdletBinding()]
param(
  [string]$ProfileName = 'desktop',
  [string]$DshHome = $(if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }),
  [string]$ProjectsFile = '',
  [switch]$DryRun,
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$profileDir = Join-Path $DshHome "profiles\$ProfileName"
$pkgJson = Join-Path $profileDir 'package.json'
$patch = Join-Path $profileDir 'cordis.patch.yml'
$link = Join-Path $profileDir 'node_modules\dsh-aoci'
$projectsFile = if ($ProjectsFile) { $ProjectsFile } else { Join-Path $DshHome 'plugins-data\aoci\repos.json' }
$stateDir = Join-Path $DshHome 'plugins-data\aoci'

if (-not (Test-Path $pkgJson)) { throw "profile not found: $pkgJson" }
$stamp = Get-Date -Format 'yyyyMMddHHmmss'

if ($Uninstall) {
  $j = Get-Content $pkgJson -Raw | ConvertFrom-Json
  $j.dependencies.PSObject.Properties.Remove('dsh-aoci')
  $j.dsh.profile.bundles = @($j.dsh.profile.bundles | Where-Object { $_ -ne 'dsh-aoci' })
  if ($DryRun) { Write-Host '[dry] would unregister dsh-aoci and remove the symlink'; return }
  Copy-Item $pkgJson "$pkgJson.bak-$stamp" -Force
  [System.IO.File]::WriteAllText($pkgJson, ($j | ConvertTo-Json -Depth 20), $utf8)
  if (Test-Path $link) { (Get-Item $link).Delete() }
  Write-Host 'removed dsh-aoci from the profile (state.json kept)'
  return
}

Write-Host "profile : $profileDir"
Write-Host "package : $here"

# ---- 1. symlink -------------------------------------------------------------------------------
if ($DryRun) { Write-Host "[dry] would link $link -> $here" }
else {
  if (Test-Path $link) { (Get-Item $link).Delete() }
  New-Item -ItemType SymbolicLink -Path $link -Target $here | Out-Null
  Write-Host 'linked into node_modules'
}

# ---- 2. package.json --------------------------------------------------------------------------
$j = Get-Content $pkgJson -Raw | ConvertFrom-Json
$j.dependencies | Add-Member -NotePropertyName 'dsh-aoci' -NotePropertyValue ("link:" + ($here -replace '\\', '/')) -Force
if ($j.dsh.profile.bundles -notcontains 'dsh-aoci') { $j.dsh.profile.bundles = @($j.dsh.profile.bundles) + 'dsh-aoci' }
if ($DryRun) { Write-Host '[dry] would add dsh-aoci to dependencies and bundles' }
else {
  Copy-Item $pkgJson "$pkgJson.bak-$stamp" -Force
  [System.IO.File]::WriteAllText($pkgJson, ($j | ConvertTo-Json -Depth 20), $utf8)
  Write-Host 'registered bundle'
}

# ---- 3. drop legacy mcp-aoci rows -------------------------------------------------------------
if (Test-Path $patch) {
  $lines = [System.IO.File]::ReadAllLines($patch)
  $items = New-Object System.Collections.ArrayList
  $cur = $null
  foreach ($line in $lines) {
    if ($line -match '^- ') { if ($null -ne $cur) { [void]$items.Add($cur) }; $cur = New-Object System.Collections.ArrayList }
    if ($null -ne $cur) { [void]$cur.Add($line) }
  }
  if ($null -ne $cur) { [void]$items.Add($cur) }
  $kept = New-Object System.Collections.ArrayList; $dropped = @()
  foreach ($item in $items) {
    $text = ($item -join "`n")
    if ($text -match 'id:\s*mcp-aoci') { $m = [regex]::Match($text, 'id:\s*(mcp-aoci[-\w]*)'); $dropped += $(if ($m.Success) { $m.Groups[1].Value } else { '(?)' }) }
    else { [void]$kept.Add($text) }
  }
  if ($dropped.Count -gt 0) {
    if ($DryRun) { Write-Host "[dry] would drop legacy rows: $($dropped -join ', ')" }
    else {
      Copy-Item $patch "$patch.bak-$stamp" -Force
      [System.IO.File]::WriteAllText($patch, (($kept -join "`n").TrimEnd() + "`n"), $utf8)
      Write-Host "dropped legacy rows: $($dropped -join ', ')"
    }
  } else { Write-Host 'no legacy mcp-aoci rows to drop' }
}

# ---- 4. seed switch state ---------------------------------------------------------------------
if (-not (Test-Path (Join-Path $stateDir 'state.json'))) {
  $repos = @()
  $cfgPath = $projectsFile
  if (Test-Path $cfgPath) { $repos = @((Get-Content $cfgPath -Raw | ConvertFrom-Json).repos | ForEach-Object { $_.root }) }
  $st = [ordered]@{}
  foreach ($r in $repos) { $st[$r] = @{ enabled = $true } }
  if ($DryRun) { Write-Host "[dry] would seed state.json with $($repos.Count) projects on" }
  else {
    New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
    [System.IO.File]::WriteAllText((Join-Path $stateDir 'state.json'), ($st | ConvertTo-Json -Depth 4), $utf8)
    Write-Host "seeded state.json ($($repos.Count) projects on)"
  }
} else { Write-Host 'state.json exists — kept as is' }

Write-Host ''
Write-Host 'Next: restart the Harness once so the bundle loads. After that the composer shows an AOCI'
Write-Host 'control with one switch per project; aoci_projects / aoci_toggle work from the conversation.'

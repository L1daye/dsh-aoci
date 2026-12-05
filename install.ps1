# install.ps1 — connect dsh-aoci to a DSH profile.
#
#   .\install.ps1                 # default profile: desktop
#   .\install.ps1 -DryRun
#   .\install.ps1 -Uninstall
#
# What it does:
#   1. symlink this folder into <profile>\node_modules\@l1daye\dsh-aoci
#   2. add "@l1daye/dsh-aoci" to the profile package.json (dependencies + dsh.profile.bundles)
#   3. remove the legacy `mcp-aoci-*` insert rows from <profile>\cordis.patch.yml, so the same
#      tools are not registered twice
#   4. seed <DSH_HOME>\plugins-data\aoci\state.json (session-scoped, no project pre-bound), only when absent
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
$pkgName = (Get-Content (Join-Path $here 'package.json') -Raw | ConvertFrom-Json).name
if (-not $pkgName) { throw 'package.json name is empty' }
$profileDir = Join-Path $DshHome "profiles\$ProfileName"
$pkgJson = Join-Path $profileDir 'package.json'
$patch = Join-Path $profileDir 'cordis.patch.yml'
$link = Join-Path $profileDir ('node_modules\' + ($pkgName -replace '/', '\'))
$projectsFile = if ($ProjectsFile) { $ProjectsFile } else { Join-Path $DshHome 'plugins-data\aoci\repos.json' }
$stateDir = Join-Path $DshHome 'plugins-data\aoci'

if (-not (Test-Path $pkgJson)) { throw "profile not found: $pkgJson" }
$stamp = Get-Date -Format 'yyyyMMddHHmmss'

if ($Uninstall) {
  $j = Get-Content $pkgJson -Raw | ConvertFrom-Json
  $j.dependencies.PSObject.Properties.Remove($pkgName)
  $j.dsh.profile.bundles = @($j.dsh.profile.bundles | Where-Object { $_ -ne $pkgName })
  if ($DryRun) { Write-Host "[dry] would unregister $pkgName and remove the symlink"; return }
  Copy-Item $pkgJson "$pkgJson.bak-$stamp" -Force
  [System.IO.File]::WriteAllText($pkgJson, ($j | ConvertTo-Json -Depth 20), $utf8)
  if (Test-Path $link) { (Get-Item $link).Delete() }
  Write-Host "removed $pkgName from the profile (state.json kept)"
  return
}

Write-Host "profile : $profileDir"
Write-Host "package : $here"

# ---- 1. symlink -------------------------------------------------------------------------------
if ($DryRun) { Write-Host "[dry] would link $link -> $here" }
else {
  $linkParent = Split-Path -Parent $link
  if (-not (Test-Path $linkParent)) { New-Item -ItemType Directory -Force -Path $linkParent | Out-Null }
  if (Test-Path $link) { (Get-Item $link).Delete() }
  New-Item -ItemType SymbolicLink -Path $link -Target $here | Out-Null
  Write-Host 'linked into node_modules'
}

# ---- 2. package.json --------------------------------------------------------------------------
$j = Get-Content $pkgJson -Raw | ConvertFrom-Json
# Migrate the pre-scope package name if it is still present.
if ($pkgName -ne 'dsh-aoci') {
  $j.dependencies.PSObject.Properties.Remove('dsh-aoci')
  $j.dsh.profile.bundles = @($j.dsh.profile.bundles | Where-Object { $_ -ne 'dsh-aoci' })
}
$j.dependencies | Add-Member -NotePropertyName $pkgName -NotePropertyValue ("link:" + ($here -replace '\\', '/')) -Force
if ($j.dsh.profile.bundles -notcontains $pkgName) { $j.dsh.profile.bundles = @($j.dsh.profile.bundles) + $pkgName }
if ($DryRun) { Write-Host "[dry] would add $pkgName to dependencies and bundles" }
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
# Version 2 keeps one binding record per Session; nothing is bound globally at install time.
if (-not (Test-Path (Join-Path $stateDir 'state.json'))) {
  $st = [ordered]@{ version = 2; sessions = [ordered]@{} }
  if ($DryRun) { Write-Host '[dry] would seed state.json (session-scoped, no project pre-bound)' }
  else {
    New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
    [System.IO.File]::WriteAllText((Join-Path $stateDir 'state.json'), ($st | ConvertTo-Json -Depth 4), $utf8)
    Write-Host 'seeded state.json (session-scoped, no project pre-bound)'
  }
} else { Write-Host 'state.json exists — kept as is' }

Write-Host ''
Write-Host 'Next: restart the Harness once so the bundle loads. After that the composer shows an AOCI'
Write-Host 'control with one switch per project per Session; aoci_projects / aoci_toggle work from the conversation.'

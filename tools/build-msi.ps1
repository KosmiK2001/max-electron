<#
.SYNOPSIS
  Build an MSI installer for MAX Desktop from a finished Windows build (zip or folder).

.DESCRIPTION
  Requires WiX Toolset v5 (wix.exe) and .NET runtime/SDK.
  On the laptop they are installed portably in C:\Users\kosmi\msi-build (env.ps1, tools\wix.exe).
  Install is per-user: %LOCALAPPDATA%\Programs\MAX Desktop, no admin rights.
  MAX settings (%APPDATA%\MAX) are not touched by the installer.

.EXAMPLE
  .\build-msi.ps1 -Zip C:\Users\kosmi\Downloads\MAX-Desktop-v1.0.43-win32-x64.zip

.EXAMPLE
  .\build-msi.ps1 -SourceDir C:\Users\kosmi\Downloads\MAX-Desktop-win32-x64 -Version 1.0.43 -Output .\MAX-Desktop-1.0.43-x64.msi
#>
[CmdletBinding(DefaultParameterSetName = 'Zip')]
param(
  [Parameter(ParameterSetName = 'Zip', Mandatory = $true)]
  [string]$Zip,

  [Parameter(ParameterSetName = 'Dir', Mandatory = $true)]
  [string]$SourceDir,

  [string]$Version,
  [string]$Output,
  [string]$WixExe
)

$ErrorActionPreference = 'Stop'

function Fail([string]$msg) {
  Write-Error $msg
  exit 1
}

# Portable .NET/WiX environment on the laptop (if present).
$localEnv = 'C:\Users\kosmi\msi-build\env.ps1'
if (Test-Path -LiteralPath $localEnv) { . $localEnv }

if (-not $WixExe) {
  if ($env:WIX_EXE) { $WixExe = $env:WIX_EXE }
  elseif (Test-Path -LiteralPath 'C:\Users\kosmi\msi-build\tools\wix.exe') { $WixExe = 'C:\Users\kosmi\msi-build\tools\wix.exe' }
  else {
    $cmd = Get-Command wix.exe -ErrorAction SilentlyContinue
    if ($cmd) { $WixExe = $cmd.Source }
  }
}
if (-not $WixExe -or -not (Test-Path -LiteralPath $WixExe)) {
  Fail 'wix.exe not found. Pass -WixExe or install WiX Toolset v5 (C:\Users\kosmi\msi-build\tools\wix.exe).'
}

$wxsTemplate = Join-Path $PSScriptRoot 'msi\max-electron.wxs.in'
if (-not (Test-Path -LiteralPath $wxsTemplate)) { Fail "Missing template: $wxsTemplate" }

$cleanupStage = $false
$stageRoot = $null
$zipVersion = $null

if ($PSCmdlet.ParameterSetName -eq 'Zip') {
  $zipPath = (Resolve-Path -LiteralPath $Zip).Path
  $leaf = [IO.Path]::GetFileNameWithoutExtension($zipPath)
  if ($leaf -match 'MAX-Desktop-v?([0-9]+(?:\.[0-9]+)+)-win32-x64$') { $zipVersion = $Matches[1] }

  $stageRoot = Join-Path $env:TEMP ('max-msi-stage-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
  New-Item -ItemType Directory -Force -Path $stageRoot | Out-Null
  Write-Host "==> extracting $zipPath"
  Expand-Archive -LiteralPath $zipPath -DestinationPath $stageRoot -Force

  $found = @(Get-ChildItem -LiteralPath $stageRoot -Directory | Where-Object {
    Test-Path -LiteralPath (Join-Path $_.FullName 'MAX.exe')
  })
  if ($found.Count -eq 0) {
    if (Test-Path -LiteralPath (Join-Path $stageRoot 'MAX.exe')) { $resolvedSource = $stageRoot }
    else { Fail "No folder with MAX.exe in archive: $zipPath" }
  } else {
    if ($found.Count -gt 1) { Fail "Several folders with MAX.exe in archive: $zipPath" }
    $resolvedSource = $found[0].FullName
  }
  $cleanupStage = $true
} else {
  $resolvedSource = (Resolve-Path -LiteralPath $SourceDir).Path
}

if (-not (Test-Path -LiteralPath (Join-Path $resolvedSource 'MAX.exe'))) {
  Fail "No MAX.exe in source: $resolvedSource"
}

if (-not $Version) { $Version = $zipVersion }
if (-not $Version) {
  $vi = (Get-Item -LiteralPath (Join-Path $resolvedSource 'MAX.exe')).VersionInfo
  if ($vi.ProductVersion) { $Version = $vi.ProductVersion.Trim() }
}
if (-not $Version) { Fail 'Cannot detect version - pass -Version (e.g. 1.0.43).' }
$Version = $Version.Trim().TrimStart('v')
if ($Version -notmatch '^\d+\.\d+\.\d+(\.\d+)?$') {
  Fail "MSI version must be numeric (x.y.z or x.y.z.w), got: [$Version]"
}

if (-not $Output) {
  $Output = Join-Path (Get-Location) "MAX-Desktop-$Version-x64.msi"
} elseif (-not [IO.Path]::IsPathRooted($Output)) {
  $Output = Join-Path (Get-Location) $Output
}
$outDir = Split-Path -Parent $Output
if ($outDir -and -not (Test-Path -LiteralPath $outDir)) { New-Item -ItemType Directory -Force -Path $outDir | Out-Null }
if (Test-Path -LiteralPath $Output) { Remove-Item -LiteralPath $Output -Force }

Write-Host "==> source:  $resolvedSource"
Write-Host "==> version: $Version"

$xml = [IO.File]::ReadAllText($wxsTemplate)
$xml = $xml.Replace('@VERSION@', $Version)
$xml = $xml.Replace('@SOURCEDIR@', [System.Security.SecurityElement]::Escape($resolvedSource))

$wxs = Join-Path $env:TEMP "MAX-Desktop-$Version.wxs"
[IO.File]::WriteAllText($wxs, $xml, (New-Object System.Text.UTF8Encoding($false)))

try {
  Write-Host '==> wix build'
  & $WixExe build -arch x64 $wxs -o $Output
  if ($LASTEXITCODE -ne 0) { Fail "wix build failed with exit code $LASTEXITCODE" }
} finally {
  Remove-Item -LiteralPath $wxs -Force -ErrorAction SilentlyContinue
  if ($cleanupStage -and $stageRoot -and (Test-Path -LiteralPath $stageRoot)) {
    Remove-Item -LiteralPath $stageRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}

if (-not (Test-Path -LiteralPath $Output)) { Fail 'MSI was not created.' }
$file = Get-Item -LiteralPath $Output
$hash = (Get-FileHash -LiteralPath $Output -Algorithm SHA256).Hash
Write-Host "==> done: $($file.FullName) ($($file.Length) bytes)"
Write-Host "==> SHA256: $hash"

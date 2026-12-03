param(
  [Parameter(Mandatory = $true)][string]$Root,
  [Parameter(Mandatory = $true)][string]$VmName,
  [Parameter(Mandatory = $true)][string]$ResultFile
)

$ErrorActionPreference = "SilentlyContinue"
$result = @{
  hypervEnabled = $false
  rebootRequired = $false
  vmExists = $false
  vmRunning = $false
}

try {
  $feature = Get-CimInstance -ClassName Win32_OptionalFeature -Filter "Name='Microsoft-Hyper-V-All'"
  if ($feature) {
    $result.hypervEnabled = [int]$feature.InstallState -eq 1
    $result.rebootRequired = [int]$feature.InstallState -eq 2
  }
  if (-not $result.hypervEnabled) {
    $result.hypervEnabled = Test-Path -LiteralPath "$env:SystemRoot\System32\vmms.exe"
    $result.rebootRequired = $result.hypervEnabled -and -not (Get-Service vmms -ErrorAction SilentlyContinue)
  }
  if ($result.hypervEnabled -and -not (Get-Service vmms -ErrorAction SilentlyContinue)) {
    $result.rebootRequired = $true
  }
  Import-Module Hyper-V -ErrorAction SilentlyContinue
  $vm = Get-VM -Name $VmName -ErrorAction SilentlyContinue
  if ($vm) {
    $result.vmExists = $true
    $result.vmRunning = [string]$vm.State -eq "Running"
  }
} catch {
  $result.error = $_.Exception.Message
} finally {
  $result | ConvertTo-Json -Compress | Set-Content -LiteralPath $ResultFile -Encoding UTF8
}

param(
  [Parameter(Mandatory = $true)][string]$Root,
  [Parameter(Mandatory = $true)][string]$VmName,
  [Parameter(Mandatory = $true)][string]$IsoPath,
  [Parameter(Mandatory = $true)][string]$ResultFile
)

$ErrorActionPreference = "Stop"
$result = @{ ok = $false; message = "" }

try {
  if (-not (Test-Path -LiteralPath $IsoPath)) { throw "Windows ISO was not found: $IsoPath" }
  Import-Module Hyper-V -ErrorAction Stop

  $vmRoot = Join-Path $Root "VM"
  $vmPath = Join-Path $vmRoot "VirtualMachines"
  $vhdPath = Join-Path $vmRoot "VirtualHardDisks"
  New-Item -ItemType Directory -Force -Path $vmPath, $vhdPath | Out-Null
  Set-VMHost -VirtualMachinePath $vmPath -VirtualHardDiskPath $vhdPath

  if (-not (Get-VMSwitch -Name "HuiAgent-Internal" -ErrorAction SilentlyContinue)) {
    New-VMSwitch -Name "HuiAgent-Internal" -SwitchType Internal | Out-Null
    Start-Sleep -Seconds 2
  }
  $adapter = Get-NetAdapter | Where-Object { $_.Name -like "*HuiAgent-Internal*" } | Select-Object -First 1
  if ($adapter) {
    Get-NetIPAddress -InterfaceAlias $adapter.Name -IPAddress 192.168.240.1 -ErrorAction SilentlyContinue |
      Out-Null
    if (-not (Get-NetIPAddress -InterfaceAlias $adapter.Name -IPAddress 192.168.240.1 -ErrorAction SilentlyContinue)) {
      New-NetIPAddress -InterfaceAlias $adapter.Name -IPAddress 192.168.240.1 -PrefixLength 24 | Out-Null
    }
  }
  if (-not (Get-NetNat -Name "HuiAgent-Nat" -ErrorAction SilentlyContinue)) {
    New-NetNat -Name "HuiAgent-Nat" -InternalIPInterfaceAddressPrefix "192.168.240.0/24" | Out-Null
  }

  $vm = Get-VM -Name $VmName -ErrorAction SilentlyContinue
  if (-not $vm) {
    $vhdx = Join-Path $vhdPath "$VmName.vhdx"
    $vm = New-VM -Name $VmName -Generation 2 -MemoryStartupBytes 8GB -NewVHDPath $vhdx `
      -NewVHDSizeBytes 80GB -SwitchName "HuiAgent-Internal"
  }

  Set-VMProcessor -VMName $VmName -Count 4
  Set-VMMemory -VMName $VmName -StartupBytes 8GB -DynamicMemoryEnabled $true `
    -MinimumBytes 4GB -MaximumBytes 12GB
  Set-VMFirmware -VMName $VmName -EnableSecureBoot On -SecureBootTemplate "MicrosoftWindows"
  try { Set-VMVideo -VMName $VmName -HorizontalResolution 1920 -VerticalResolution 1080 } catch { }
  try {
    Set-VMKeyProtector -VMName $VmName -NewLocalKeyProtector
    Enable-VMTPM -VMName $VmName
  } catch {
    # vTPM is optional on hosts where the Hyper-V key protector provider is unavailable.
  }
  if (-not (Get-VMDvdDrive -VMName $VmName -ErrorAction SilentlyContinue)) {
    Add-VMDvdDrive -VMName $VmName -Path $IsoPath
  } else {
    Set-VMDvdDrive -VMName $VmName -Path $IsoPath
  }
  $dvd = Get-VMDvdDrive -VMName $VmName | Select-Object -First 1
  Set-VMFirmware -VMName $VmName -FirstBootDevice $dvd
  Set-VM -Name $VmName -AutomaticCheckpointsEnabled $true

  if ((Get-VM -Name $VmName).State -ne "Running") { Start-VM -Name $VmName }
  Start-Process vmconnect.exe -ArgumentList "localhost $VmName"
  $result.ok = $true
  $result.message = "The virtual machine was created. Complete Windows setup in VMConnect, then configure the desktop bridge."
} catch {
  $result.message = $_.Exception.Message
} finally {
  $result | ConvertTo-Json -Compress | Set-Content -LiteralPath $ResultFile -Encoding UTF8
}

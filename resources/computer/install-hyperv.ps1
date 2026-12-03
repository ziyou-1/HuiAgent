param(
  [Parameter(Mandatory = $true)][string]$Root,
  [Parameter(Mandatory = $true)][string]$ResultFile
)

$ErrorActionPreference = "Stop"
$result = @{
  ok = $false
  rebootRequired = $false
  message = ""
}

try {
  $vmRoot = Join-Path $Root "VM"
  $vmPath = Join-Path $vmRoot "VirtualMachines"
  $vhdPath = Join-Path $vmRoot "VirtualHardDisks"
  New-Item -ItemType Directory -Force -Path $vmPath, $vhdPath | Out-Null

  $feature = Get-WindowsOptionalFeature -Online -FeatureName Microsoft-Hyper-V-All
  if ($feature.State -ne "Enabled") {
    $enabled = Enable-WindowsOptionalFeature -Online -FeatureName Microsoft-Hyper-V-All -All -NoRestart
    $result.rebootRequired = [bool]$enabled.RestartNeeded
  }

  $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
  try {
    Add-LocalGroupMember -Group "Hyper-V Administrators" -Member $identity -ErrorAction Stop
  } catch {
    # The account may already be a member, or a domain group policy may own membership.
  }

  if (-not $result.rebootRequired) {
    Import-Module Hyper-V -ErrorAction Stop
    Set-VMHost -VirtualMachinePath $vmPath -VirtualHardDiskPath $vhdPath

    $switch = Get-VMSwitch -Name "HuiAgent-Internal" -ErrorAction SilentlyContinue
    if (-not $switch) {
      New-VMSwitch -Name "HuiAgent-Internal" -SwitchType Internal | Out-Null
      Start-Sleep -Seconds 2
      $adapter = Get-NetAdapter | Where-Object { $_.Name -like "*HuiAgent-Internal*" } | Select-Object -First 1
      if ($adapter) {
        New-NetIPAddress -InterfaceAlias $adapter.Name -IPAddress 192.168.240.1 -PrefixLength 24 -ErrorAction SilentlyContinue | Out-Null
      }
    }
    if (-not (Get-NetNat -Name "HuiAgent-Nat" -ErrorAction SilentlyContinue)) {
      New-NetNat -Name "HuiAgent-Nat" -InternalIPInterfaceAddressPrefix "192.168.240.0/24" | Out-Null
    }
  }

  $result.ok = $true
  $result.message = if ($result.rebootRequired) {
    "Hyper-V is enabled. Restart Windows before creating the agent computer."
  } else {
    "Hyper-V is enabled and HuiAgent VM storage paths are configured."
  }
} catch {
  $result.message = $_.Exception.Message
} finally {
  $result | ConvertTo-Json -Compress | Set-Content -LiteralPath $ResultFile -Encoding UTF8
}

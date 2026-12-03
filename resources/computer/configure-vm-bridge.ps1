param(
  [Parameter(Mandatory = $true)][string]$VmName,
  [Parameter(Mandatory = $true)][string]$BridgeScript,
  [Parameter(Mandatory = $true)][string]$ConfigFile,
  [Parameter(Mandatory = $true)][string]$ResultFile
)

$ErrorActionPreference = "Stop"
$result = @{ ok = $false; message = "" }
$session = $null

try {
  $config = Get-Content -LiteralPath $ConfigFile -Raw | ConvertFrom-Json
  if (-not $config.adminUser -or -not $config.adminPassword) {
    throw "A guest administrator user name and password are required."
  }
  if (-not $config.bridgeToken -or $config.bridgeToken.Length -lt 24) {
    throw "The generated bridge token is invalid."
  }
  if (-not $config.agentPassword -or $config.agentPassword.Length -lt 16) {
    throw "The generated agent password is invalid."
  }

  Import-Module Hyper-V -ErrorAction Stop
  $vm = Get-VM -Name $VmName -ErrorAction Stop
  if ($vm.State -ne "Running") { Start-VM -Name $VmName }

  Copy-VMFile -VMName $VmName -SourcePath $BridgeScript `
    -DestinationPath "C:\HuiAgentBridge\HuiAgentBridge.ps1" -CreateFullPath -FileSource Host

  $adminSecure = ConvertTo-SecureString $config.adminPassword -AsPlainText -Force
  $adminCredential = New-Object System.Management.Automation.PSCredential(
    $config.adminUser,
    $adminSecure
  )
  $session = New-PSSession -VMName $VmName -Credential $adminCredential -ErrorAction Stop

  $guestResult = Invoke-Command -Session $session -ArgumentList @(
    $config.agentPassword,
    $config.bridgeToken
  ) -ScriptBlock {
    param($agentPassword, $bridgeToken)
    $ErrorActionPreference = "Stop"
    $agentName = "HuiAgent"
    $agentPrincipal = "$env:COMPUTERNAME\$agentName"
    $secure = ConvertTo-SecureString $agentPassword -AsPlainText -Force
    $user = Get-LocalUser -Name $agentName -ErrorAction SilentlyContinue
    if (-not $user) {
      New-LocalUser -Name $agentName -Password $secure -PasswordNeverExpires `
        -Description "HuiAgent desktop bridge account" | Out-Null
    } else {
      Set-LocalUser -Name $agentName -Password $secure -PasswordNeverExpires:$true
    }
    Add-LocalGroupMember -Group "Users" -Member $agentName -ErrorAction SilentlyContinue

    $bridgeDir = "C:\HuiAgentBridge"
    New-Item -ItemType Directory -Force -Path $bridgeDir | Out-Null
    $tokenFile = Join-Path $bridgeDir "bridge.token"
    Set-Content -LiteralPath $tokenFile -Value $bridgeToken -NoNewline -Encoding ASCII
    & icacls.exe $tokenFile /inheritance:r /grant:r "SYSTEM:(F)" `
      "Administrators:(F)" "${agentPrincipal}:(R)" | Out-Null

    $interfaces = Get-NetAdapter | Where-Object {
      $_.Status -eq "Up" -and $_.InterfaceDescription -notlike "*Loopback*"
    }
    $adapter = $interfaces | Select-Object -First 1
    if ($adapter) {
      Get-NetIPAddress -InterfaceIndex $adapter.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object { $_.IPAddress -notlike "169.254.*" } |
        Remove-NetIPAddress -Confirm:$false -ErrorAction SilentlyContinue
      New-NetIPAddress -InterfaceIndex $adapter.ifIndex -IPAddress "192.168.240.2" `
        -PrefixLength 24 -DefaultGateway "192.168.240.1" | Out-Null
      Set-DnsClientServerAddress -InterfaceIndex $adapter.ifIndex `
        -ServerAddresses @("1.1.1.1", "8.8.8.8")
    }

    $winlogon = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon"
    Set-ItemProperty -Path $winlogon -Name "AutoAdminLogon" -Value "1" -Type String
    Set-ItemProperty -Path $winlogon -Name "DefaultUserName" -Value $agentName -Type String
    Set-ItemProperty -Path $winlogon -Name "DefaultPassword" -Value $agentPassword -Type String
    Set-ItemProperty -Path $winlogon -Name "DefaultDomainName" -Value $env:COMPUTERNAME -Type String

    $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument (
      "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden " +
      "-File `"C:\HuiAgentBridge\HuiAgentBridge.ps1`" -Port 47831 " +
      "-TokenFile `"C:\HuiAgentBridge\bridge.token`" " +
      "-LogFile `"C:\HuiAgentBridge\bridge.log`""
    )
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $agentPrincipal
    $taskPrincipal = New-ScheduledTaskPrincipal -UserId $agentPrincipal `
      -LogonType Interactive -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries `
      -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
    Register-ScheduledTask -TaskName "HuiAgent Desktop Bridge" -Action $action `
      -Trigger $trigger -Principal $taskPrincipal -Settings $settings -Force | Out-Null

    return "Bridge account, static network address, auto-login and scheduled task configured."
  }

  Remove-PSSession $session
  $session = $null

  $snapshot = Get-VMSnapshot -VMName $VmName -Name "HuiAgent-Clean" -ErrorAction SilentlyContinue
  if (-not $snapshot) { Checkpoint-VM -Name $VmName -SnapshotName "HuiAgent-Clean" }

  $result.ok = $true
  $result.message = @(
    [string]$guestResult,
    "Restart the virtual machine once so the HuiAgent account can sign in automatically."
  ) -join " "
} catch {
  $result.message = $_.Exception.Message
} finally {
  if ($session) { Remove-PSSession $session -ErrorAction SilentlyContinue }
  Remove-Item -LiteralPath $ConfigFile -Force -ErrorAction SilentlyContinue
  $result | ConvertTo-Json -Compress | Set-Content -LiteralPath $ResultFile -Encoding UTF8
}

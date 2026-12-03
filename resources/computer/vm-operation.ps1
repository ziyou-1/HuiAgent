param(
  [Parameter(Mandatory = $true)][string]$VmName,
  [Parameter(Mandatory = $true)][string]$Operation,
  [Parameter(Mandatory = $true)][string]$ResultFile
)

$ErrorActionPreference = "Stop"
$result = @{ ok = $false; running = $false; message = "" }

try {
  Import-Module Hyper-V -ErrorAction Stop
  $vm = Get-VM -Name $VmName -ErrorAction Stop
  switch ($Operation) {
    "start" {
      if ($vm.State -ne "Running") { Start-VM -Name $VmName }
    }
    "restart" {
      Restart-VM -Name $VmName -Force
    }
    "save" {
      if ($vm.State -eq "Running") { Save-VM -Name $VmName }
    }
    "shutdown" {
      if ($vm.State -eq "Running") { Stop-VM -Name $VmName -Force }
    }
    "snapshot" {
      $existing = Get-VMSnapshot -VMName $VmName -Name "HuiAgent-Clean" -ErrorAction SilentlyContinue
      if (-not $existing) { Checkpoint-VM -Name $VmName -SnapshotName "HuiAgent-Clean" }
    }
    "restore" {
      $snapshot = Get-VMSnapshot -VMName $VmName -Name "HuiAgent-Clean" -ErrorAction Stop
      Restore-VMSnapshot -VMName $VmName -Name $snapshot.Name -Confirm:$false
      Start-VM -Name $VmName
    }
    default { throw "Unsupported VM operation: $Operation" }
  }
  $vm = Get-VM -Name $VmName
  $result.ok = $true
  $result.running = [string]$vm.State -eq "Running"
  $result.message = "VM operation completed: $Operation"
} catch {
  $result.message = $_.Exception.Message
} finally {
  $result | ConvertTo-Json -Compress | Set-Content -LiteralPath $ResultFile -Encoding UTF8
}

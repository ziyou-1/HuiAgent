import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('Windows deployment assets', () => {
  it('keeps the virtual machine configuration and paths on D drive', async () => {
    const script = await readFile(resolve('resources/computer/create-vm.ps1'), 'utf8')
    expect(script).toContain('New-VM -Name $VmName -Generation 2')
    expect(script).toContain('-MemoryStartupBytes 8GB')
    expect(script).toContain('-NewVHDSizeBytes 80GB')
    expect(script).toContain('Set-VMProcessor -VMName $VmName -Count 4')
    expect(script).toContain('SecureBootTemplate "MicrosoftWindows"')
    expect(script).toContain('HorizontalResolution 1920 -VerticalResolution 1080')
    expect(script).toContain('HuiAgent-Internal')
    expect(script).toContain('192.168.240.1')
    expect(script).toContain('Join-Path $Root "VM"')
  })

  it('limits the desktop bridge surface and screenshot size', async () => {
    const bridge = await readFile(resolve('resources/computer/HuiAgentBridge.ps1'), 'utf8')
    expect(bridge).toContain('CaptureJpeg(')
    expect(bridge).toContain('1600')
    expect(bridge).toContain('$script:maxElements = 700')
    expect(bridge).toContain('snapshotId')
    expect(bridge).toContain('verification')
    expect(bridge).toContain('192.168.240.1')
    expect(bridge).toContain('"GET /observe"')
    expect(bridge).toContain('"POST /act"')
    expect(bridge).toContain('"GET /frame"')
    expect(bridge).not.toContain('/shell')
  })

  it('defaults the installer to D drive and protects data directories', async () => {
    const installer = await readFile(resolve('build/installer.nsh'), 'utf8')
    expect(installer).toContain('StrCpy $INSTDIR "D:\\HuiAgent\\App"')
    expect(installer).toContain('$INSTDIR\\Data')
    expect(installer).toContain('$INSTDIR\\VM')
    expect(installer).toContain('$INSTDIR\\Backups')
  })
})

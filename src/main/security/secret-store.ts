import { safeStorage } from 'electron'

export interface SecretStore {
  encrypt(value: string): string
  decrypt(value: string): string
  available(): boolean
}

const PREFIX = 'enc:v1:'

export class ElectronSecretStore implements SecretStore {
  available(): boolean {
    return safeStorage.isEncryptionAvailable()
  }

  encrypt(value: string): string {
    if (!this.available()) {
      throw new Error('当前系统无法使用安全存储，HuiAgent 不能保存 API Key')
    }
    return `${PREFIX}${safeStorage.encryptString(value).toString('base64')}`
  }

  decrypt(value: string): string {
    if (!value.startsWith(PREFIX)) {
      throw new Error('密钥格式无效，请重新填写 API Key')
    }
    if (!this.available()) {
      throw new Error('当前系统无法使用安全存储，无法读取 API Key')
    }
    return safeStorage.decryptString(Buffer.from(value.slice(PREFIX.length), 'base64'))
  }
}

export class MemorySecretStore implements SecretStore {
  private readonly values = new Map<string, string>()

  available(): boolean {
    return true
  }

  encrypt(value: string): string {
    const token = `${PREFIX}${crypto.randomUUID()}`
    this.values.set(token, value)
    return token
  }

  decrypt(value: string): string {
    const found = this.values.get(value)
    if (found === undefined) throw new Error('测试密钥不存在')
    return found
  }
}

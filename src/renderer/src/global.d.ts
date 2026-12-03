import type { HuiApi } from '@shared/contracts'

declare global {
  interface Window {
    hui: HuiApi
  }
}

export {}

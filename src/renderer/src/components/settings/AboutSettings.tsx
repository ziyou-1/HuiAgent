import { ExternalLink, FolderOpen, ShieldCheck } from 'lucide-react'
import type { BootstrapData } from '@shared/contracts'

export function AboutSettings({ boot }: { boot: BootstrapData }): React.JSX.Element {
  return (
    <div className="settings-section">
      <div className="about-hero">
        <div className="about-mark">H</div>
        <div>
          <h3>HuiAgent</h3>
          <p>本地优先的个人桌面智能体</p>
        </div>
      </div>
      <div className="about-version">版本 {boot.version}</div>

      <div className="info-grid">
        <div>
          <strong>运行平台</strong>
          <span>{boot.platform}</span>
        </div>
        <div>
          <strong>数据目录</strong>
          <span className="path-value">{boot.dataDir}</span>
        </div>
        <div>
          <strong>隐私</strong>
          <span>会话、记忆和配置保存在本机；只有模型请求会发往你配置的服务。</span>
        </div>
        <div>
          <strong>密钥保护</strong>
          <span>API Key 使用 Windows 安全存储加密，界面不会读取明文。</span>
        </div>
      </div>

      <div className="about-actions">
        <button type="button" className="button subtle" onClick={() => void window.hui.app.openDataDir()}>
          <FolderOpen size={15} />
          打开数据目录
        </button>
        <a className="button subtle" href="https://github.com/ziyou-1/HuiAgent" target="_blank" rel="noreferrer">
          <ExternalLink size={15} />
          GitHub 仓库
        </a>
      </div>

      <div className="security-note">
        <ShieldCheck size={18} />
        <div>
          <strong>本地优先</strong>
          <p>HuiAgent 不提供云同步，也不会把 API Key、工具输出或记忆上传到第三方平台。</p>
        </div>
      </div>
    </div>
  )
}

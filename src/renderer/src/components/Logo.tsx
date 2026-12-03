import { Sparkles } from 'lucide-react'

export function Logo({ size = 'normal' }: { size?: 'normal' | 'large' }): React.JSX.Element {
  return (
    <div className={`brand ${size === 'large' ? 'brand-large' : ''}`}>
      <div className="brand-mark">
        <span>H</span>
        <Sparkles size={size === 'large' ? 17 : 12} className="brand-spark" />
      </div>
      <div className="brand-copy">
        <strong>HuiAgent</strong>
        <span>个人智能体</span>
      </div>
    </div>
  )
}

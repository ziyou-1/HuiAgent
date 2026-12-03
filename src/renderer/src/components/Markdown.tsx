import { Check, Copy } from 'lucide-react'
import { useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ExternalLink } from './ExternalLink'

function CodeBlock({ code, language }: { code: string; language?: string }): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  const copy = async (): Promise<void> => {
    await navigator.clipboard.writeText(code)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1_500)
  }
  return (
    <div className="code-block">
      <div className="code-head">
        <span>{language || 'text'}</span>
        <button type="button" onClick={() => void copy()}>
          {copied ? <Check size={13} /> : <Copy size={13} />}
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  )
}

export function Markdown({ children }: { children: string }): React.JSX.Element {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        code({ className, children: codeChildren, ...props }) {
          const raw = String(codeChildren).replace(/\n$/, '')
          const language = /language-([\w-]+)/.exec(className ?? '')?.[1]
          if (language || raw.includes('\n')) {
            return <CodeBlock code={raw} language={language} />
          }
          return (
            <code className="inline-code" {...props}>
              {codeChildren}
            </code>
          )
        },
        a({ href, children: linkChildren }) {
          return (
            <ExternalLink href={href}>
              {linkChildren}
            </ExternalLink>
          )
        }
      }}
    >
      {children}
    </ReactMarkdown>
  )
}

import type { AnchorHTMLAttributes, ReactNode } from 'react'

export function ExternalLink({
  href,
  children,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement> & {
  children?: ReactNode
}): React.JSX.Element {
  const target = href?.trim() ?? ''
  const external = /^https?:\/\//i.test(target)
  return (
    <a
      {...props}
      href={target || undefined}
      target={external ? '_blank' : undefined}
      rel={external ? 'noreferrer' : undefined}
      title={external ? `在浏览器中打开：${target}` : props.title}
      onClick={(event) => {
        props.onClick?.(event)
        if (!external || event.defaultPrevented) return
        event.preventDefault()
        void window.hui.app.openExternal(target).catch((error: unknown) => {
          console.error('Unable to open external link', error)
        })
      }}
    >
      {children}
    </a>
  )
}

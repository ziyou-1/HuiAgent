import type { ReactNode } from 'react'
import { ExternalLink } from './ExternalLink'

const URL_PATTERN = /(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+)/gi
const TRAILING_PUNCTUATION = /[.,!?;:，。！？；：、"'”’]$/

function splitTrailingPunctuation(value: string): {
  link: string
  trailing: string
} {
  let link = value
  let trailing = ''
  while (link.endsWith(')')) {
    const opens = link.match(/\(/g)?.length ?? 0
    const closes = link.match(/\)/g)?.length ?? 0
    if (opens >= closes) break
    trailing = ')' + trailing
    link = link.slice(0, -1)
  }
  while (link && TRAILING_PUNCTUATION.test(link)) {
    trailing = link.slice(-1) + trailing
    link = link.slice(0, -1)
  }
  return { link, trailing }
}

export function LinkifiedText({ text }: { text: string }): React.JSX.Element {
  const nodes: ReactNode[] = []
  let cursor = 0
  for (const match of text.matchAll(URL_PATTERN)) {
    const index = match.index ?? 0
    if (index > cursor) nodes.push(text.slice(cursor, index))
    const { link, trailing } = splitTrailingPunctuation(match[0])
    if (link) {
      const href = /^www\./i.test(link) ? `https://${link}` : link
      nodes.push(
        <ExternalLink href={href} key={`${index}-${link}`}>
          {link}
        </ExternalLink>
      )
    }
    if (trailing) nodes.push(trailing)
    cursor = index + match[0].length
  }
  if (cursor < text.length) nodes.push(text.slice(cursor))
  return <>{nodes}</>
}

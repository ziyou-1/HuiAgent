#!/usr/bin/env node
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

const args = process.argv.slice(2)
const filters = {
  since: null,
  until: null,
  destructive: null,
  session: null,
  run: null,
  mode: null,
  pattern: null,
  limit: 50,
  json: false,
  dir: process.env.HUIAGENT_DATA_DIR
    ? join(process.env.HUIAGENT_DATA_DIR, 'command-audit')
    : 'D:\\HuiAgent\\Data\\command-audit'
}

for (let index = 0; index < args.length; index += 1) {
  const arg = args[index]
  const next = args[index + 1]
  if (arg === '--since') {
    filters.since = next
    index += 1
  } else if (arg === '--until') {
    filters.until = next
    index += 1
  } else if (arg === '--destructive') {
    filters.destructive = true
  } else if (arg === '--safe') {
    filters.destructive = false
  } else if (arg === '--session') {
    filters.session = next
    index += 1
  } else if (arg === '--run') {
    filters.run = next
    index += 1
  } else if (arg === '--mode') {
    filters.mode = next
    index += 1
  } else if (arg === '--pattern') {
    filters.pattern = next
    index += 1
  } else if (arg === '--limit') {
    filters.limit = Number(next) || 50
    index += 1
  } else if (arg === '--json') {
    filters.json = true
  } else if (arg === '--dir') {
    filters.dir = next
    index += 1
  } else if (arg === '--help' || arg === '-h') {
    console.log(`用法: node scripts/audit-commands.mjs [选项]

选项:
  --since <ISO日期>     只列出该时间之后的记录（含）
  --until <ISO日期>     只列出该时间之前的记录（含）
  --destructive          只看破坏性命令
  --safe                 只看非破坏性命令
  --session <id>         按会话过滤（前缀匹配）
  --run <id>             按运行过滤（前缀匹配）
  --mode <ask|auto|full> 按权限模式过滤
  --pattern <name>       按破坏性模式名过滤（子串匹配）
  --limit <n>            最多输出 n 条，默认 50
  --json                 输出 JSON 数组
  --dir <path>           审计目录，默认 D:\\HuiAgent\\Data\\command-audit`)
    process.exit(0)
  } else {
    console.error(`未知参数: ${arg}`)
    process.exit(1)
  }
}

function matches(entry) {
  if (filters.destructive !== null && entry.destructive !== filters.destructive) {
    return false
  }
  if (filters.session && !String(entry.sessionId ?? '').startsWith(filters.session)) {
    return false
  }
  if (filters.run && !String(entry.runId ?? '').startsWith(filters.run)) {
    return false
  }
  if (filters.mode && entry.permissionMode !== filters.mode) {
    return false
  }
  if (
    filters.pattern &&
    !(entry.patterns ?? []).some((pattern) =>
      String(pattern).includes(filters.pattern)
    )
  ) {
    return false
  }
  const createdAt = String(entry.createdAt ?? '')
  if (filters.since && createdAt < filters.since) return false
  if (filters.until && createdAt > filters.until) return false
  return true
}

async function loadEntries() {
  let names
  try {
    names = await readdir(filters.dir)
  } catch {
    console.error(`审计目录不存在或不可读: ${filters.dir}`)
    process.exit(1)
  }
  const entries = []
  for (const name of names.sort()) {
    if (!name.endsWith('.json')) continue
    try {
      const raw = await readFile(join(filters.dir, name), 'utf8')
      entries.push(JSON.parse(raw))
    } catch {
      // Skip unreadable or corrupt files instead of failing the whole query.
    }
  }
  entries.sort((left, right) =>
    String(right.createdAt).localeCompare(String(left.createdAt))
  )
  return entries
}

const entries = (await loadEntries()).filter(matches)
const limited = entries.slice(0, filters.limit)

if (filters.json) {
  console.log(JSON.stringify(limited, null, 2))
} else if (limited.length === 0) {
  console.log('没有匹配的命令审计记录。')
} else {
  for (const entry of limited) {
    const flag = entry.destructive ? '破坏性' : '普通'
    const patterns =
      (entry.patterns ?? []).length > 0
        ? ` [${(entry.patterns ?? []).join(', ')}]`
        : ''
    const error = entry.error ? ` 错误: ${entry.error}` : ''
    console.log(
      `${entry.createdAt}  ${flag}  mode=${entry.permissionMode}  exit=${entry.exitCode ?? '-'}${patterns}${error}\n  ${String(entry.command).replace(/\s+/g, ' ').slice(0, 300)}\n  session=${entry.sessionId ?? '-'} run=${entry.runId ?? '-'}`
    )
  }
  console.log(`\n共 ${entries.length} 条匹配，显示前 ${limited.length} 条。`)
}

import path from 'node:path'
import { git, tryGit } from './git.js'

export const RULES = ['boolean-return', 'duplicate-branch', 'unused-import', 'long-function', 'deep-nesting']

const lineOf = (text, index) => text.slice(0, index).split('\n').length

function countBracesLine(line) {
  let opens = 0
  let closes = 0
  for (const ch of line) {
    if (ch === '{') opens += 1
    else if (ch === '}') closes += 1
  }
  return { opens, closes }
}

export function scanSource(file, text) {
  const findings = []
  const lines = text.split('\n')
  const add = (rule, line, message, extra = {}) => {
    findings.push({
      id: `${file}:${line}:${rule}`,
      rule,
      file,
      line,
      message,
      estimated_lines_saved: 0,
      risk: 'low',
      auto_fix: false,
      ...extra,
    })
  }

  // 1. if (x) return true; else return false;
  const boolRe = /^([ \t]*)if\s*\(([^()\n]+)\)\s*return\s+(true|false);\s*else\s*return\s+(true|false);?[ \t]*$/gm
  for (const m of text.matchAll(boolRe)) {
    if (m[3] === m[4]) continue
    const line = lineOf(text, m.index)
    add('boolean-return', line, `"if (${m[2].trim()}) return ${m[3]} else return ${m[4]}" can be one return statement`, {
      estimated_lines_saved: 1,
      auto_fix: true,
      fix_kind: m[3] === 'true' ? 'boolean-true' : 'boolean-false',
      snippet: m[0].trim(),
    })
  }

  // 2. if (cond) { A } else { A } with identical bodies
  const branchRe = /if\s*\([^)]*\)\s*\{\s*([^{}]+?)\s*\}\s*else\s*\{\s*([^{}]+?)\s*\}/g
  for (const m of text.matchAll(branchRe)) {
    const a = m[1].replace(/\s+/g, ' ').trim()
    const b = m[2].replace(/\s+/g, ' ').trim()
    if (!a || a !== b) continue
    if (a.includes('return true') || /^return (true|false)/.test(a)) continue
    const line = lineOf(text, m.index)
    add('duplicate-branch', line, 'Both branches of this if/else do the same thing — drop the else and de-indent', {
      estimated_lines_saved: Math.max(1, (m[2].match(/\n/g)?.length ?? 0) + 1),
      risk: 'medium',
      snippet: m[0].replace(/\s+/g, ' ').trim().slice(0, 120),
    })
  }

  // 3. unused named imports
  const usedAfter = new Map()
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^\s*import\s+(?:(\w+)\s*,\s*)?\{([^}]+)\}\s*from\s*['"][^'"]+['"]/.exec(lines[i])
    if (!m) continue
    const names = m[2].split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
      const as = /^(\w+)\s+as\s+(\w+)$/.exec(s)
      return as ? { imported: as[1], local: as[2] } : { imported: s, local: s }
    })
    const rest = lines.filter((_, idx) => idx !== i && !/^\s*import\s/.test(lines[idx])).join('\n')
    for (const n of names) {
      const re = new RegExp(`\\b${n.local.replace(/\$/g, '\\$')}\\b`)
      if (!re.test(rest)) {
        add('unused-import', i + 1, `Imported name "${n.local}" is never used in this file`, {
          risk: 'low',
          auto_fix: false,
          identifier: n.local,
          import_line: lines[i].trim(),
        })
      }
    }
    usedAfter.set(i, true)
  }

  // 4. long functions & 5. deep nesting
  const fnRe = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+(\w+)\s*\(|^\s*(?:export\s+)?(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?\([^)]*\)\s*=>\s*\{/
  let i = 0
  while (i < lines.length) {
    const m = fnRe.exec(lines[i])
    if (!m) { i += 1; continue }
    const fnName = m[1] || m[2]
    if (!lines[i].includes('{')) { i += 1; continue }
    const start = i
    let depth = 0
    let maxDepth = 0
    let j = start
    let closed = false
    for (; j < lines.length; j += 1) {
      const { opens, closes } = countBracesLine(lines[j].replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""').replace(/\/\/.*$/, ''))
      depth += opens - closes
      if (depth > maxDepth) maxDepth = depth
      if (depth <= 0 && j > start) { closed = true; break }
    }
    const length = j - start + 1
    if (closed && length > 40) {
      add('long-function', start + 1, `Function "${fnName}" is ${length} lines long (threshold 40) — extract helpers`, {
        risk: 'info', auto_fix: false, function: fnName, length,
      })
    }
    if (closed && maxDepth >= 5) {
      add('deep-nesting', start + 1, `Function "${fnName}" nests ${maxDepth} blocks deep — prefer early returns / guard clauses`, {
        risk: 'medium', auto_fix: false, function: fnName, depth: maxDepth,
      })
    }
    i = closed ? j + 1 : j
  }

  return findings
}

export function resolveScopeFiles(cwd, scope = 'diff', target) {
  if (scope === 'file') return target ? [path.resolve(cwd, target)] : []
  if (scope === 'dir') {
    const dir = path.resolve(cwd, target || '.')
    const out = []
    const walk = (d, depth) => {
      if (depth > 4) return
      for (const entry of readDirSafe(d)) {
        if (['node_modules', '.git', 'lib', 'dist', 'coverage'].includes(entry)) continue
        const full = path.join(d, entry)
        try {
          const st = statSafe(full)
          if (st?.isDirectory()) walk(full, depth + 1)
          else if (/\.(m?js|jsx|ts|tsx)$/.test(entry)) out.push(full)
        } catch { /* ignore */ }
      }
    }
    walk(dir, 0)
    return out
  }
  const args = scope === 'staged' ? ['diff', '--cached', '--name-only', '--diff-filter=ACMR'] : ['diff', '--name-only', '--diff-filter=ACMR', 'HEAD']
  let list = tryGit(cwd, args).split('\n').map((s) => s.trim()).filter(Boolean)
  if (!list.length && scope === 'diff') list = tryGit(cwd, ['diff', '--name-only', '--diff-filter=ACMR']).split('\n').map((s) => s.trim()).filter(Boolean)
  return list.map((f) => path.resolve(cwd, f)).filter((f) => /\.(m?js|jsx|ts|tsx)$/.test(f))
}

import { readdirSync, statSync, readFileSync, existsSync } from 'node:fs'
function readDirSafe(d) { try { return readdirSync(d) } catch { return [] } }
function statSafe(f) { try { return statSync(f) } catch { return null } }
export function readFileText(file) { try { return readFileSync(file, 'utf8') } catch { return null } }
export { git }
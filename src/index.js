import path from 'node:path'
import { createLogger, registerCommand, registerTool, workspacePath } from './kit/host.js'
import { readFileSync } from 'node:fs'
import { applyFixes, isExportedFinding } from './core/apply.js'
import { isRepo, tryGit } from './core/git.js'
import { resolveScopeFiles, scanSource } from './core/scan.js'

export const name = 'dsh-code-simplify'
export const inject = ['tools', 'commands']

const cwdOf = (exec) => exec?.agent?.workspace?.path ?? exec?.agent?.cwd ?? exec?.cwd ?? process.cwd()
const lastScan = new Map()

const RISK_ORDER = { info: 0, low: 1, medium: 2, high: 3 }

function scanWorkspace(cwd, scope = 'diff', target, maxFindings = 40) {
  if (scope === 'diff' || scope === 'staged') {
    if (!isRepo(cwd)) throw new Error(`Not a git repository: ${cwd}. Use scope=file or scope=dir instead.`)
  }
  const files = resolveScopeFiles(cwd, scope, target)
  const findings = []
  for (const file of files) {
    let text
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    const rel = path.relative(cwd, file).split(path.sep).join('/')
    for (const f of scanSource(rel, text)) findings.push({ ...f, abs: file })
  }
  findings.sort((a, b) => (RISK_ORDER[b.risk] ?? 0) - (RISK_ORDER[a.risk] ?? 0) || a.file.localeCompare(b.file) || a.line - b.line)
  const limited = findings.slice(0, Math.max(1, Math.min(200, Number(maxFindings) || 40)))
  const result = { scope, target: target ?? null, files: files.length, findings: limited, total: findings.length }
  lastScan.set(cwd, result)
  return result
}

function formatScan(result) {
  const lines = [`## Simplify scan (${result.scope}${result.target ? `: ${result.target}` : ''}) — ${result.files} file(s), ${result.total} finding(s)`]
  if (!result.findings.length) {
    lines.push('', 'Nothing obvious to simplify in the scanned scope. ✨')
    lines.push('', 'If Code Simplify saved you a cleanup, ⭐ github.com/liuhange789/dsh-code-simplify')
    return lines.join('\n')
  }
  lines.push('')
  lines.push('| id | rule | where | est. lines saved | risk | auto-fix |')
  lines.push('| --- | --- | --- | --- | --- | --- |')
  for (const f of result.findings) {
    const fix = f.auto_fix ? 'yes' : f.rule === 'unused-import' ? 'manual' : '—'
    lines.push(`| ${f.id} | ${f.rule} | ${f.file}:${f.line} | ${f.estimated_lines_saved} | ${f.risk} | ${fix} |`)
  }
  const saved = result.findings.reduce((n, f) => n + (f.estimated_lines_saved || 0), 0)
  lines.push('')
  lines.push(`Total estimated deletion: **${saved} line(s)**. Next: \`/simplify plan\` then \`/simplify apply\`.`)
  lines.push('')
  lines.push('If Code Simplify saved you a cleanup, ⭐ github.com/liuhange789/dsh-code-simplify')
  return lines.join('\n')
}

function getFindings(cwd) {
  const scan = lastScan.get(cwd)
  if (!scan) throw new Error('No scan yet for this workspace. Run /simplify or simplify_scan first.')
  return scan
}

function selectFindings(cwd, ids) {
  const scan = getFindings(cwd)
  if (!ids || ids.length === 0) return scan.findings.filter((f) => f.auto_fix && (f.risk === 'low' || f.risk === 'medium'))
  const wanted = new Set(ids)
  const picked = scan.findings.filter((f) => wanted.has(f.id))
  const missing = ids.filter((id) => !picked.some((f) => f.id === id))
  return { picked, missing }
}

export function apply(ctx) {
  const log = createLogger(ctx, name)
  const disposers = []

  disposers.push(
    registerTool(ctx, {
      name: 'simplify_scan',
      description:
        'Scan only the recently changed code (git diff / staged) or a single file / directory for simplification opportunities: if-return-true-else-false, duplicate branches, unused imports, long functions, deep nesting. Reports file:line, estimated lines saved and risk. Read-only.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          scope: { type: 'string', enum: ['diff', 'staged', 'file', 'dir'], description: 'diff = working tree vs HEAD (default), staged = index, file / dir need target' },
          target: { type: 'string', description: 'File or directory for scope=file|dir' },
          max_findings: { type: 'number', description: 'Cap the number of findings (default 40)' },
        },
      },
      async execute(args, exec) {
        const cwd = cwdOf(exec)
        const result = scanWorkspace(cwd, args.scope || 'diff', args.target, args.max_findings)
        log.info(`simplify_scan: ${result.total} findings in ${result.files} file(s)`)
        return formatScan(result)
      },
    }),
  )

  disposers.push(
    registerTool(ctx, {
      name: 'simplify_plan',
      description:
        'Turn scan findings into an ordered, low-risk cleanup plan. Findings that would change an exported API are listed as blocked unless allow_api_change=true. Read-only.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          finding_ids: { type: 'array', items: { type: 'string' }, description: 'Finding ids from the last simplify_scan; empty = all auto-fixable low-risk findings' },
          allow_api_change: { type: 'boolean', description: 'Allow plans that touch exported names (default false)' },
        },
      },
      async execute(args, exec) {
        const cwd = cwdOf(exec)
        const picked = selectFindings(cwd, args.finding_ids)
        const list = Array.isArray(picked) ? picked : picked.picked
        if (!list.length) return 'No matching findings in the last scan. Run simplify_scan first. /simplify'
        const lines = ['## Simplify plan', '']
        let blocked = 0
        let saved = 0
        list.forEach((f, i) => {
          const abs = f.abs ?? path.resolve(cwd, f.file)
          let text = ''
          try { text = readFileSync(abs, 'utf8') } catch { /* ignore */ }
          const exported = !args.allow_api_change && isExportedFinding(text, f)
          if (exported) blocked += 1
          lines.push(`${i + 1}. ${exported ? '⛔ blocked (exported API) ' : ''}${f.id} — ${f.rule} (${f.risk}, saves ~${f.estimated_lines_saved} line(s))`)
          lines.push(`   ${f.message}`)
          if (f.auto_fix && !exported) saved += f.estimated_lines_saved || 0
        })
        lines.push('')
        lines.push(`${list.length} item(s), ~${saved} line(s) removable, ${blocked} blocked${args.allow_api_change ? '' : ' (pass allow_api_change=true to unblock)'}.`)
        lines.push('Apply auto-fixable items with simplify_apply({confirm:true}).')
        return lines.join('\n')
      },
    }),
  )

  disposers.push(
    registerTool(ctx, {
      name: 'simplify_apply',
      description:
        'Apply auto-fixable findings (currently if-return-true-else-false). Requires confirm=true; writes a .bak backup first. With run_tests=true runs npm test and restores the backups automatically if tests fail. Never changes exported APIs.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['confirm'],
        properties: {
          finding_ids: { type: 'array', items: { type: 'string' }, description: 'Finding ids from the last scan; empty = all auto-fixable low-risk findings' },
          confirm: { type: 'boolean', description: 'Must be true to write files' },
          run_tests: { type: 'boolean', description: 'Run npm test after applying and roll back on failure' },
        },
      },
      async execute(args, exec) {
        if (args.confirm !== true) throw new Error('Refusing to write without confirm:true. Re-run with confirm:true (files get a .bak backup first).')
        const cwd = cwdOf(exec)
        const chosen = selectFindings(cwd, args.finding_ids)
        const list = Array.isArray(chosen) ? chosen : chosen.picked
        const fixable = list.filter((f) => f.auto_fix)
        if (!fixable.length) return 'No auto-fixable findings selected. Manual items (unused-import, duplicate-branch, long-function, deep-nesting) stay in the plan for you to edit. /simplify'
        const result = applyFixes(cwd, fixable.map((f) => ({ ...f, file: f.abs ?? path.resolve(cwd, f.file) })), { runTests: args.run_tests === true })
        const lines = ['## Simplify apply', '']
        lines.push(`Applied ${result.applied.length} fix(es) in ${result.touched.length} file(s):`)
        for (const f of result.applied) lines.push(`- ${f.id} — ${f.message}`)
        if (result.skipped.length) {
          lines.push('', `Skipped ${result.skipped.length}:`)
          for (const f of result.skipped) lines.push(`- ${f.id}: ${f.reason}`)
        }
        if (result.touched.length) lines.push('', `Backups: ${result.touched.map((t) => `${path.relative(cwd, t)}.bak`).join(', ')}`)
        if (result.tests) {
          lines.push('', result.tests.ok ? 'Tests: ✅ passed' : 'Tests: ❌ failed', '```', result.tests.output, '```')
          if (result.rolledBack) lines.push('', 'Rolled back all files from their .bak backups.')
        }
        return lines.join('\n')
      },
    }),
  )

  disposers.push(
    registerTool(ctx, {
      name: 'simplify_report',
      description: 'Summarize the last simplify_scan for this workspace: counts per rule, total estimated lines saved, top findings. Read-only.',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      async execute(_args, exec) {
        const cwd = cwdOf(exec)
        const scan = lastScan.get(cwd)
        if (!scan) return 'No scan yet for this workspace. Run simplify_scan or /simplify first.'
        const byRule = {}
        let saved = 0
        for (const f of scan.findings) {
          byRule[f.rule] = (byRule[f.rule] ?? 0) + 1
          saved += f.estimated_lines_saved || 0
        }
        const lines = ['## Simplify report', '']
        lines.push(`Scope: ${scan.scope}${scan.target ? ` (${scan.target})` : ''}, files: ${scan.files}, findings: ${scan.total} (shown ${scan.findings.length})`)
        lines.push('')
        lines.push('| rule | count |')
        lines.push('| --- | --- |')
        for (const [rule, n] of Object.entries(byRule)) lines.push(`| ${rule} | ${n} |`)
        lines.push('')
        lines.push(`Estimated deletion: **${saved} line(s)**; auto-fixable: ${scan.findings.filter((f) => f.auto_fix).length}.`)
        return lines.join('\n')
      },
    }),
  )

  disposers.push(
    registerCommand(ctx, {
      name: 'simplify',
      description: 'Scan recent changes for simplification opportunities. /simplify [diff|staged] [path] | /simplify plan [--allow-api-change] | /simplify apply [--run-tests] | /simplify report',
      input: '[diff|staged|file|dir|plan|report|apply] [path]',
      handler: async (raw, invocation) => {
        const cwd = workspacePath(invocation)
        const parts = String(raw ?? '').split(/\s+/).filter(Boolean)
        const cmd = parts[0] ?? 'diff'
        if (cmd === 'report') {
          const scan = lastScan.get(cwd)
          if (!scan) return 'No scan yet. Run /simplify first.'
          return `Last scan: ${scan.scope}, ${scan.files} file(s), ${scan.total} finding(s), auto-fixable ${scan.findings.filter((f) => f.auto_fix).length}.`
        }
        if (cmd === 'plan') {
          const allow = parts.includes('--allow-api-change')
          const picked = selectFindings(cwd, [])
          const list = Array.isArray(picked) ? picked : picked.picked
          if (!list.length) return 'No auto-fixable findings. Run /simplify first.'
          return [`Plan (${list.length} item(s)${allow ? ', API change allowed' : ''}):`, ...list.map((f, i) => `${i + 1}. ${f.id} — ${f.message} (~${f.estimated_lines_saved} line(s))`)].join('\n')
        }
        if (cmd === 'apply') {
          const picked = selectFindings(cwd, [])
          const list = Array.isArray(picked) ? picked : picked.picked
          const fixable = list.filter((f) => f.auto_fix)
          if (!fixable.length) return 'Nothing auto-fixable selected. Run /simplify first.'
          const res = applyFixes(cwd, fixable.map((f) => ({ ...f, file: f.abs ?? path.resolve(cwd, f.file) })), { runTests: parts.includes('--run-tests') })
          return `Applied ${res.applied.length} fix(es) in ${res.touched.length} file(s)${res.rolledBack ? ' — rolled back after failing tests' : ''}.${res.tests ? ` Tests: ${res.tests.ok ? 'passed' : 'failed'}.` : ''}`
        }
        let scope = cmd
        let target
        if (cmd === 'file' || cmd === 'dir') target = parts[1]
        else if (cmd !== 'diff' && cmd !== 'staged') { target = cmd; scope = 'file' }
        const result = scanWorkspace(cwd, scope, target)
        const saved = result.findings.reduce((n, f) => n + (f.estimated_lines_saved || 0), 0)
        return [`Simplify scan (${scope}${target ? `: ${target}` : ''}): ${result.total} finding(s) in ${result.files} file(s), ~${saved} line(s) removable.`, ...result.findings.slice(0, 12).map((f) => `- ${f.id} [${f.risk}] ${f.message}`), result.total ? 'Run /simplify plan or /simplify apply.' : ''].filter(Boolean).join('\n')
      },
    }),
  )

  return () => {
    for (const dispose of disposers) {
      try { dispose?.() } catch { /* best effort */ }
    }
  }
}
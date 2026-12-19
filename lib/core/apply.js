import { spawnSync } from 'node:child_process'
import { backupAndWrite, readIfExists, restoreBackup } from './git.js'

const boolTrueRe = /^([ \t]*)if\s*\(([^()\n]+)\)\s*return\s+true;\s*else\s+return\s+false;?[ \t]*$/m
const boolFalseRe = /^([ \t]*)if\s*\(([^()\n]+)\)\s*return\s+false;\s*else\s*return\s+true;?[ \t]*$/m

export function applyFixToText(text, finding) {
  if (finding.rule !== 'boolean-return') return { text, changed: false }
  const re = finding.fix_kind === 'boolean-false' ? boolFalseRe : boolTrueRe
  if (!re.test(text)) return { text, changed: false }
  const next = text.replace(re, (_all, indent, cond) => {
    const c = cond.trim()
    return finding.fix_kind === 'boolean-false' ? `${indent}return !(${c});` : `${indent}return Boolean(${c});`
  })
  return { text: next, changed: next !== text }
}

export function isExportedFinding(text, finding) {
  if (finding.rule !== 'unused-import') return false
  const line = String(finding.import_line ?? '')
  if (/export\s+\{/.test(text) && new RegExp(`\\b${finding.identifier}\\b\\s*(,|\\})`).test(text.split('export')[1] ?? '')) return true
  return false
}

export function applyFixes(cwd, findings, options = {}) {
  const runTests = options.runTests === true
  const byFile = new Map()
  for (const f of findings) {
    if (!f.auto_fix) continue
    if (!byFile.has(f.file)) byFile.set(f.file, [])
    byFile.get(f.file).push(f)
  }
  const touched = []
  const applied = []
  const skipped = []
  for (const [file, list] of byFile) {
    let text = readIfExists(file)
    if (text === null) {
      skipped.push(...list.map((f) => ({ ...f, reason: 'file not readable' })))
      continue
    }
    let changed = false
    for (const f of list) {
      const res = applyFixToText(text, f)
      if (res.changed) {
        text = res.text
        applied.push(f)
        changed = true
      } else {
        skipped.push({ ...f, reason: 'pattern changed since scan' })
      }
    }
    if (changed) {
      backupAndWrite(file, text)
      touched.push(file)
    }
  }
  let tests = null
  let rolledBack = false
  if (runTests && touched.length) {
    const run = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['test'], {
      cwd, encoding: 'utf8', timeout: 120000, shell: process.platform === 'win32', windowsHide: true,
    })
    tests = { ok: run.status === 0, output: `${run.stdout ?? ''}\n${run.stderr ?? ''}`.trim().slice(-1500) }
    if (!tests.ok) {
      for (const file of touched) restoreBackup(file)
      rolledBack = true
    }
  }
  return { applied, skipped, touched, tests, rolledBack }
}
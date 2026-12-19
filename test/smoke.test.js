import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply, name, inject } from '../src/index.js'
import { scanSource } from '../src/core/scan.js'

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' })

function mockCtx() {
  const tools = new Map()
  const commands = new Map()
  return {
    tools, commands,
    ctx: {
      log() {},
      tools: { register: (d) => { tools.set(d.name, d); return () => tools.delete(d.name) } },
      commands: { register: (d) => { commands.set(d.name, d); return () => commands.delete(d.name) } },
    },
  }
}

async function fixture() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-code-simplify-'))
  git(dir, 'init', '-b', 'main')
  git(dir, 'config', 'user.email', 'test@example.com')
  git(dir, 'config', 'user.name', 'Test')
  git(dir, 'config', 'commit.gpgsign', 'false')
  await writeFile(path.join(dir, 'util.js'), 'export function isBig(n) {\n  if (n > 10) return true; else return false;\n}\n')
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', type: 'module', scripts: { test: 'node -e "process.exit(0)"' } }))
  git(dir, 'add', '-A')
  git(dir, 'commit', '-m', 'init')
  // A fresh uncommitted change so scope=diff picks the file up.
  await writeFile(path.join(dir, 'util.js'), 'export function isBig(n) {\n  if (n > 10) return true; else return false;\n}\n// touched\n')
  return dir
}

test('plugin contract: 4 tools + 1 command', () => {
  const { ctx, tools, commands } = mockCtx()
  const dispose = apply(ctx)
  assert.equal(name, 'dsh-code-simplify')
  assert.deepEqual([...inject].sort(), ['commands', 'tools'])
  assert.deepEqual([...tools.keys()].sort(), ['simplify_apply', 'simplify_plan', 'simplify_report', 'simplify_scan'])
  assert.deepEqual([...commands.keys()], ['simplify'])
  dispose()
  assert.equal(tools.size, 0)
})

test('scanSource finds boolean-return, unused-import, duplicate-branch', () => {
  const src = [
    "import { used, neverUsed } from './x.js'",
    'export function f(a) {',
    '  const v = used(a)',
    '  if (a > 1) return true; else return false;',
    '  if (v) {',
    '    return v',
    '  } else {',
    '    return v',
    '  }',
    '}',
  ].join('\n')
  const findings = scanSource('src/a.js', src)
  const rules = findings.map((f) => f.rule)
  assert.ok(rules.includes('boolean-return'))
  assert.ok(rules.includes('unused-import'))
  const unused = findings.find((f) => f.rule === 'unused-import')
  assert.equal(unused.identifier, 'neverUsed')
  assert.ok(rules.includes('duplicate-branch'))
  const br = findings.find((f) => f.rule === 'boolean-return')
  assert.equal(br.line, 4)
  assert.equal(br.auto_fix, true)
  assert.ok(br.estimated_lines_saved >= 1)
  assert.equal(br.id, 'src/a.js:4:boolean-return')
})

test('scanSource flags a long function and deep nesting', () => {
  const body = Array.from({ length: 45 }, (_, i) => `  const v${i} = ${i}`).join('\n')
  const longFn = `export function big() {\n${body}\n}\n`
  const f1 = scanSource('a.js', longFn).find((f) => f.rule === 'long-function')
  assert.ok(f1, 'long-function should be reported')
  const deep = `function d(a) {\n  if (a) {\n    while (a) {\n      for (;;) {\n        if (a > 1) {\n          return a\n        }\n      }\n    }\n  }\n}\n`
  const f2 = scanSource('a.js', deep).find((f) => f.rule === 'deep-nesting')
  assert.ok(f2, 'deep-nesting should be reported')
})

test('simplify_apply: needs confirm, writes .bak, simplifies and passes tests', async () => {
  const dir = await fixture()
  try {
    const { ctx, tools } = mockCtx()
    apply(ctx)
    const exec = { agent: { cwd: dir } }
    const scan = await tools.get('simplify_scan').execute({ scope: 'diff' }, exec)
    assert.match(scan, /boolean-return/)

    await assert.rejects(() => tools.get('simplify_apply').execute({ confirm: false }, exec), /confirm/)

    const res = await tools.get('simplify_apply').execute({ confirm: true, run_tests: true, finding_ids: ['util.js:2:boolean-return'] }, exec)
    assert.match(res, /Applied 1 fix/)
    assert.match(res, /Tests: ✅ passed/)
    const after = await readFile(path.join(dir, 'util.js'), 'utf8')
    assert.match(after, /return Boolean\(n > 10\);/)
    assert.ok(existsSync(path.join(dir, 'util.js.bak')))
    assert.match(await readFile(path.join(dir, 'util.js.bak'), 'utf8'), /return true; else return false;/)

    const report = await tools.get('simplify_report').execute({}, exec)
    assert.match(report, /Simplify report/)
    const plan = await tools.get('simplify_plan').execute({}, exec)
    assert.ok(plan.length > 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('simplify_apply rolls back when tests fail', async () => {
  const dir = await fixture()
  try {
    const { ctx, tools } = mockCtx()
    apply(ctx)
    await writeFile(path.join(dir, 'util.js'), 'export function isBig(n) {\n  if (n > 10) return true; else return false;\n}\n// touched-again\n')
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', type: 'module', scripts: { test: 'node -e "process.exit(1)"' } }))
    const exec = { agent: { cwd: dir } }
    await tools.get('simplify_scan').execute({ scope: 'diff' }, exec)
    const res = await tools.get('simplify_apply').execute({ confirm: true, run_tests: true }, exec)
    assert.match(res, /Tests: ❌ failed/)
    assert.match(res, /Rolled back/)
    const after = await readFile(path.join(dir, 'util.js'), 'utf8')
    assert.match(after, /if \(n > 10\) return true; else return false;/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
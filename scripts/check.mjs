/**
 * Pre-publish guard. Zero dependencies, run with: npm run check
 * Validates manifest, bundle patch, locale, listing, README and package size.
 */
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const root = process.cwd()
const problems = []
const fail = (msg) => problems.push(msg)
const readJson = async (rel) => JSON.parse(await readFile(path.join(root, rel), 'utf8'))

const pkg = await readJson('package.json')
if (!/^dsh-[a-z0-9-]+$/.test(pkg.name ?? '')) fail(`package name must be dsh-*: ${pkg.name}`)
if (!/^0\.1\.\d+$/.test(pkg.version ?? '')) fail(`version must be 0.1.x: ${pkg.version}`)
if (!Array.isArray(pkg.files) || !pkg.files.includes('cordis.patch.yml')) fail('files[] must include cordis.patch.yml')
if (!pkg.files?.includes('lib')) fail('files[] must include lib')
if (pkg.dsh?.bundle?.patch !== './cordis.patch.yml') fail('package.json must declare dsh.bundle.patch = ./cordis.patch.yml')
if (!pkg.engines?.dsh) fail('engines.dsh is required')
if (pkg.scripts?.postinstall) fail('postinstall scripts are forbidden')
if (pkg.dependencies && Object.keys(pkg.dependencies).length) fail('dependencies should stay empty (zero-dependency plugin)')
if (!(await stat(path.join(root, 'cordis.patch.yml')).catch(() => null))) fail('cordis.patch.yml missing')

for (const loc of ['en', 'zh']) {
  try {
    const doc = await readJson(`locale/${loc}.json`)
    if (!doc.meta?.title) fail(`locale/${loc}.json missing meta.title`)
    if (!doc.meta?.description) fail(`locale/${loc}.json missing meta.description`)
  } catch {
    fail(`locale/${loc}.json missing or invalid`)
  }
}

try {
  const listing = await readJson('listing.json')
  for (const key of ['name', 'displayName', 'tagline', 'description', 'tags', 'tools', 'commands', 'install', 'compat', 'license']) {
    if (listing[key] === undefined) fail(`listing.json missing ${key}`)
  }
  if (listing.name !== pkg.name) fail('listing.json name must match package.json')
} catch {
  fail('listing.json missing or invalid')
}

for (const file of ['README.md', 'README.zh.md']) {
  const text = await readFile(path.join(root, file), 'utf8').catch(() => '')
  if (!text) fail(`${file} missing`)
  if (!text.includes(`dsh plugin --profile web add ${pkg.name}`)) fail(`${file} must contain the install command`)
  if (/http:\/\//i.test(text)) fail(`${file} contains insecure http:// link`)
}
const readmeEn = await readFile(path.join(root, 'README.md'), 'utf8').catch(() => '')
if (!/no api key/i.test(readmeEn) || !/no config/i.test(readmeEn)) fail('README.md must state "no config" and "no API key"')

// Source guard: no plain HTTP endpoints, no eval/new Function, no hardcoded secrets.
const { readdir } = await import('node:fs/promises')
async function walk(dir) {
  const out = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await walk(full)))
    else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) out.push(full)
  }
  return out
}
for (const file of await walk(path.join(root, 'src'))) {
  const text = await readFile(file, 'utf8')
  const rel = path.relative(root, file)
  if (/['"`]http:\/\//.test(text)) fail(`${rel} contains a plain http:// endpoint`)
  if (/\beval\s*\(|new Function\s*\(/.test(text)) fail(`${rel} uses eval/new Function`)
  if (/process\.env\.[A-Z_]*(KEY|TOKEN|SECRET|PASSWORD)/.test(text)) fail(`${rel} reads a secret from process.env`)
  if (pkg.name !== 'dsh-docs-live' && /\bfetch\s*\(/.test(text)) fail(`${rel} calls fetch() — only dsh-docs-live may use the network`)
}

let packSize = 0
try {
  const out = execFileSync('npm', ['pack', '--dry-run', '--json'], { cwd: root, encoding: 'utf8', shell: process.platform === 'win32' })
  const info = JSON.parse(out.slice(out.indexOf('[')))
  packSize = info[0]?.size ?? 0
  if (packSize > 200 * 1024) fail(`package size ${packSize} bytes exceeds 200 KB`)
  const names = info[0]?.files?.map((f) => f.path) ?? []
  for (const need of ['cordis.patch.yml', 'lib/index.js', 'locale/en.json', 'locale/zh.json', 'listing.json', 'README.md', 'README.zh.md']) {
    if (!names.includes(need)) fail(`npm pack is missing ${need}`)
  }
} catch (error) {
  fail(`npm pack --dry-run failed: ${error.message}`)
}

if (problems.length) {
  console.error(`check failed for ${pkg.name}:`)
  for (const p of problems) console.error(` - ${p}`)
  process.exit(1)
}
console.log(`ok ${pkg.name}@${pkg.version} (${(packSize / 1024).toFixed(1)} KB)`)
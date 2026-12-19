import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs'

export function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 })
}

export function tryGit(cwd, args) {
  try {
    return git(cwd, args)
  } catch {
    return ''
  }
}

export function isRepo(cwd) {
  return tryGit(cwd, ['rev-parse', '--is-inside-work-tree']).trim() === 'true'
}

export function backupAndWrite(file, content) {
  if (existsSync(file)) copyFileSync(file, `${file}.bak`)
  writeFileSync(file, content, 'utf8')
}

export function restoreBackup(file) {
  if (existsSync(`${file}.bak`)) {
    copyFileSync(`${file}.bak`, file)
    return true
  }
  return false
}

export function readIfExists(file) {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}
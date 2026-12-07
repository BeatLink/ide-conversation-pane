import { cpSync, lstatSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const home = homedir()

// 1. Copy adapters/claude-code into ~/.claude/plugins/local/conversation
// (Claude Code rejects symlinks whose realpath escapes the marketplace directory.)
const claudeSrc = resolve(root, 'adapters/claude-code')
const claudeDest = join(home, '.claude', 'plugins', 'local', 'conversation')
rmSync(claudeDest, { recursive: true, force: true })
mkdirSync(dirname(claudeDest), { recursive: true })
cpSync(claudeSrc, claudeDest, { recursive: true })

// 2. Symlink ~/.gemini/config/plugins/conversation -> adapters/antigravity
const agySrc = resolve(root, 'adapters/antigravity')
const agyDest = join(home, '.gemini', 'config', 'plugins', 'conversation')
mkdirSync(dirname(agyDest), { recursive: true })
try {
  lstatSync(agyDest)
  rmSync(agyDest, { recursive: true, force: true })
} catch {
  // does not exist
}
symlinkSync(agySrc, agyDest)

console.log(`Installed Claude Code plugin to ${claudeDest}`)
console.log(`Linked Antigravity plugin at ${agyDest} -> ${agySrc}`)

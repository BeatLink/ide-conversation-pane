import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { build } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// 1. Sync pure core/ into adapters/claude-code/core/ so the Claude Code adapter is self-contained
const claudeCore = resolve(root, 'adapters/claude-code/core')
rmSync(claudeCore, { recursive: true, force: true })
cpSync(resolve(root, 'core'), claudeCore, { recursive: true })

// 2. Build Antigravity adapter artifacts if present
const agyRoot = resolve(root, 'adapters/antigravity')
const agyDist = resolve(agyRoot, 'dist')
mkdirSync(agyDist, { recursive: true })

const serverEntry = resolve(agyRoot, 'server/main.ts')
if (existsSync(serverEntry)) {
  await build({
    entryPoints: [serverEntry],
    outfile: resolve(agyDist, 'server.mjs'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node24',
    banner: {
      js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
    },
  })
}

const hookEntry = resolve(agyRoot, 'hooks/hook.ts')
if (existsSync(hookEntry)) {
  await build({
    entryPoints: [hookEntry],
    outfile: resolve(agyDist, 'hook.mjs'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node24',
  })
}

const uiEntry = resolve(agyRoot, 'ui/main.ts')
const uiTemplate = resolve(agyRoot, 'ui/index.html')
const uiCss = resolve(agyRoot, 'ui/styles.css')
if (existsSync(uiEntry) && existsSync(uiTemplate)) {
  const result = await build({
    entryPoints: [uiEntry],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    minify: true,
  })
  const js = result.outputFiles[0]?.text ?? ''
  const css = existsSync(uiCss) ? readFileSync(uiCss, 'utf8') : ''
  const template = readFileSync(uiTemplate, 'utf8')
  const html = template
    .replace('/* __STYLES__ */', () => css)
    .replace('/* __SCRIPT__ */', () => js.replace(/<\/script>/gi, '<\\/script>'))
  writeFileSync(resolve(agyDist, 'app.html'), html, 'utf8')
}

console.log('Built conversation-pane adapters.')

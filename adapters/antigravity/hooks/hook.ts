import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import {
  ANTIGRAVITY_HOST,
  LEAN_MODE_INSTRUCTION,
  auto_fold_ids,
  commit_message,
  emptySaved,
  load_session,
  restored_pane_message,
  save_session,
  steps_of,
  subagent_brief,
  track,
  worktree_path,
} from '../../../core/index.ts'
import type { Fact, Step } from '../../../core/index.ts'
import { FileStore } from '../server/file-store.ts'

type HookInput = {
  hookEventName?: string
  conversationId?: string
  workspacePaths?: string[]
  cwd?: string
  error?: string
  toolCall?: {
    id?: string
    name?: string
    args?: Record<string, unknown>
  }
}

function getDataDir(): string {
  return process.env.PLUGIN_DATA || join(homedir(), '.gemini', 'config', 'plugins-data', 'conversation')
}

function factsOf(steps: Step[], home: string): Fact[] {
  return steps.map((step): Fact => {
    try {
      if (step.git >= 0 && step.w.includes('worktree') && (step.w.includes('add') || step.w.includes('remove'))) {
        const path = worktree_path(step, home, step.w.includes('add') ? 'add' : 'remove')
        return path === '' ? {} : { exists: existsSync(`${path}/.git`) }
      }

      const message = commit_message(step)
      if (step.git >= 0 && step.w.includes('commit')) {
        const out = execFileSync('git', ['-C', step.cwd, 'log', '-20', '--format=%h%x09%s'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        })
        if (message !== '') {
          const firstLine = message.split('\n')[0]
          const line = out.split('\n').find(l => l.slice(l.indexOf('\t') + 1) === firstLine)
          return line === undefined ? {} : { hash: line.slice(0, line.indexOf('\t')) }
        }
        const first = out.split('\n')[0]
        if (first && first.includes('\t')) {
          return { hash: first.slice(0, first.indexOf('\t')) }
        }
      }
    } catch {
      // lookup failure leaves step without extra fact
    }
    return {}
  })
}

async function handle(input: HookInput): Promise<Record<string, unknown>> {
  const store = new FileStore(getDataDir())
  const sessionId = input.conversationId
  const workspace = input.workspacePaths?.[0] ?? input.cwd
  const event = input.hookEventName

  if (sessionId) {
    await store.setActiveSession(sessionId, workspace)
  }

  if (event === 'SessionStart') {
    if (!sessionId) return {}
    const saved = await load_session(store, sessionId)
    const parts = [`[Conversation pane] Session ID: ${sessionId}`]
    if (saved && saved.tasks.items.length > 0) {
      parts.push('', restored_pane_message(saved.tasks))
    }
    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: parts.join('\n'),
          },
        },
      ],
    }
  }

  if (event === 'PreInvocation') {
    if (!sessionId) return {}
    const [pending, saved] = await Promise.all([store.drainPending(sessionId), load_session(store, sessionId)])
    const parts: string[] = []
    if (pending.length > 0) {
      parts.push(`[Conversation pane] Updates made in the pane:\n${pending.join('\n')}`)
    }
    if (saved?.leanMode) {
      parts.push(`[Conversation pane] Lean mode is ON. ${LEAN_MODE_INSTRUCTION}`)
    }
    if (parts.length === 0) return {}
    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: parts.join('\n\n'),
          },
        },
      ],
    }
  }

  if (event === 'PreToolUse' && input.toolCall?.name === 'invoke_subagent') {
    if (!ANTIGRAVITY_HOST.capabilities.subagentBriefing || !sessionId) {
      return { decision: 'allow' }
    }
    const args = input.toolCall.args ?? {}
    const prompt = typeof args.Prompt === 'string' ? args.Prompt : undefined
    const agentType = typeof args.TypeName === 'string' ? args.TypeName : 'self'
    if (!prompt || prompt.includes('[Conversation pane]')) {
      return { decision: 'allow' }
    }
    const saved = await load_session(store, sessionId)
    const brief = subagent_brief(saved?.tasks.items ?? [], agentType, ANTIGRAVITY_HOST)
    return {
      decision: 'allow',
      overwrite: {
        Prompt: `${brief}\n\n${prompt}`,
      },
    }
  }

  if (event === 'PostToolUse' && input.toolCall?.name === 'run_command') {
    if (!ANTIGRAVITY_HOST.capabilities.gitToolHooks || !sessionId) {
      return {}
    }
    const command = typeof input.toolCall.args?.CommandLine === 'string' ? input.toolCall.args.CommandLine : ''
    if (!/\b(git|gh)\b/.test(command)) {
      return {}
    }

    const cwd = input.cwd || workspace || '/'
    const home = homedir()
    const steps = steps_of(command, cwd, home)
    const facts = factsOf(steps, home)
    const hasFailed = typeof input.error === 'string' && input.error.length > 0
    const existing = (await load_session(store, sessionId)) ?? emptySaved()
    const after = track(existing.tasks, steps, '', facts, hasFailed)

    if (JSON.stringify(after) !== JSON.stringify(existing.tasks)) {
      const folded = auto_fold_ids(existing.tasks.items, after.items, existing.folded ?? [], existing.autoClose ?? true)
      await save_session(store, sessionId, {
        ...existing,
        tasks: after,
        folded,
        updatedAt: Date.now(),
        ...(workspace ? { workspace } : {}),
      })
    }
    return {}
  }

  return {}
}

async function main(): Promise<void> {
  const raw = readFileSync(0, 'utf8').trim()
  const input = (raw ? JSON.parse(raw) : {}) as HookInput
  const output = await handle(input)
  process.stdout.write(JSON.stringify(output))
}

void main().catch(() => {
  // fail open per Antigravity hooks contract
  process.stdout.write('{}')
})

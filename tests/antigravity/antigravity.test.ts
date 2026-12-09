import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, it } from 'node:test'

import { FileStore } from '../../adapters/antigravity/server/file-store.ts'
import { PaneService } from '../../adapters/antigravity/server/pane-service.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../..')

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'conversation-pane-test-'))
}

describe('antigravity/PaneService & FileStore', () => {
  it('runs tasks ops, persists eagerly, and exposes Antigravity capability flags', async () => {
    const dir = makeTempDir()
    try {
      const store = new FileStore(dir)
      const service = new PaneService(store)

      const res = await service.runTasksOps(
        [
          { op: 'add', title: 'Build Antigravity adapter', status: 'active' },
          { op: 'add', parent: 'a', title: 'Choose store', options: ['Separate', 'Shared'] },
          { op: 'note', text: 'Uses MCP Apps', kind: 'note' },
        ],
        'conv-1',
      )

      assert.match(res.text, /added a\nadded a1\nadded n1/)
      assert.equal(res.snapshot.sessionId, 'conv-1')
      assert.equal(res.snapshot.capabilities.usageBars, false)
      assert.equal(res.snapshot.capabilities.manualUsageControls, true)
      assert.equal(res.snapshot.capabilities.autoCompact, false)
      assert.equal(res.snapshot.capabilities.compactReminder, true)
      assert.equal(res.snapshot.capabilities.deleteConversation, true)
      assert.equal(res.snapshot.sessions.length, 1)
      assert.equal(res.snapshot.sessions[0]?.openDecisions, 1)

      // Answer decision via pane_mutate
      const answered = await service.mutate({ type: 'answer', id: 'a1', text: 'Separate' }, 'conv-1')
      assert.equal(answered.messageToSend, 'a1 (Choose store): Separate')
      const dec = answered.snapshot.saved.tasks.items.find(i => i.id === 'a1')
      assert.equal(dec?.status, 'done')
      assert.equal(dec?.note, 'Separate')
      assert.deepEqual(dec?.comments, [{ by: 'person', text: 'Separate' }])

      // Mark status queues pending notice for model and triggers compact reminder when enabled
      await service.mutate({ type: 'set_auto_compact', value: true }, 'conv-1')
      await service.mutate({ type: 'set_compact_depth', depth: 1 }, 'conv-1')
      const closedTop = await service.mutate({ type: 'mark_status', id: 'a', status: 'done' }, 'conv-1')
      assert.equal(closedTop.snapshot.saved.compactDue, true)
      const dismissed = await service.mutate({ type: 'dismiss_compact_due' }, 'conv-1')
      assert.equal(dismissed.snapshot.saved.compactDue, false)

      // Pause & resume timer
      const paused = await service.mutate(
        { type: 'set_resume_at', resumeAt: Date.now() + 60_000, pauseAgent: true },
        'conv-1',
      )
      assert.ok((paused.snapshot.saved.resumeAt ?? 0) > Date.now())
      assert.match(paused.messageToSend ?? '', /Finish only the step in progress/)
      const resumed = await service.mutate({ type: 'trigger_resume' }, 'conv-1')
      assert.equal(resumed.snapshot.saved.resumeAt, 0)
      assert.match(resumed.messageToSend ?? '', /Resume the work in the conversation pane/)

      const readBack = await service.runTasksOps([], 'conv-1')
      assert.match(readBack.text, /Recent pane updates:/)
      assert.match(readBack.text, /The person marked a \(Build Antigravity adapter\) done/)

      // Delete conversation removes session from store and invokes host deleter
      const deletedIds: string[] = []
      const deletingService = new PaneService(store, async id => {
        deletedIds.push(id)
        return true
      })
      await store.setActiveSession('conv-1', '/tmp/ws')
      const deleted = await deletingService.mutate({ type: 'delete_conversation' }, 'conv-1')
      assert.deepEqual(deletedIds, ['conv-1'])
      assert.equal(deleted.deletedHostConversation, true)
      assert.equal(deleted.snapshot.sessions.length, 0)
      assert.equal(await store.getActiveSession(), undefined)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('stages an agent bulk delete and applies it only when the person confirms in the pane', async () => {
    const dir = makeTempDir()
    try {
      const service = new PaneService(new FileStore(dir))
      await service.runTasksOps(
        [
          { op: 'add', title: 'Keep' },
          { op: 'add', title: 'Gone' },
          { op: 'add', parent: 'b', title: 'Gone child' },
          { op: 'add', title: 'Also gone' },
        ],
        'conv-del',
      )
      const asked = await service.runTasksOps([{ op: 'delete', ids: ['b', 'c'] }], 'conv-del')
      assert.match(asked.text, /asked the person to confirm deleting b, b1, c/)
      assert.equal(asked.snapshot.saved.tasks.items.length, 4)

      const kept = await service.mutate({ type: 'cancel_delete' }, 'conv-del')
      assert.equal(kept.snapshot.saved.tasks.items.length, 4)
      assert.equal(kept.snapshot.saved.tasks.pendingDelete, undefined)

      const again = await service.runTasksOps([{ op: 'delete', ids: ['b', 'c'] }], 'conv-del')
      assert.match(again.text, /declined deleting b, b1, c/)
      const done = await service.mutate({ type: 'confirm_delete' }, 'conv-del')
      assert.deepEqual(done.snapshot.saved.tasks.items.map(i => i.id), ['a'])

      const readBack = await service.runTasksOps([], 'conv-del')
      assert.match(readBack.text, /confirmed deleting b, b1, c/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('antigravity/dist artifacts & hooks', () => {
  it('bundles a self-contained single-file app.html', () => {
    const html = readFileSync(join(REPO_ROOT, 'adapters/antigravity/dist/app.html'), 'utf8')
    assert.ok(html.length > 1000)
    assert.ok(html.includes('<style>'))
    assert.ok(html.includes('<script>'))
    assert.doesNotMatch(html, /<script\s+src=/i)
    assert.doesNotMatch(html, /<link\s+rel=["']stylesheet["']/i)
  })

  it('handles SessionStart, PreInvocation, and PreToolUse(invoke_subagent) hooks', async () => {
    const dir = makeTempDir()
    try {
      const hookPath = join(REPO_ROOT, 'adapters/antigravity/dist/hook.mjs')
      const runHook = (payload: Record<string, unknown>) => {
        const out = execFileSync('node', [hookPath], {
          input: JSON.stringify(payload),
          encoding: 'utf8',
          env: { ...process.env, PLUGIN_DATA: dir },
        })
        return JSON.parse(out) as Record<string, unknown>
      }

      const start = runHook({
        hookEventName: 'SessionStart',
        conversationId: 'conv-hook-1',
        workspacePaths: ['/tmp/ws'],
      })
      const steps = start.injectSteps as Array<{ systemMessage?: { systemMessage?: string } }>
      assert.match(steps[0]?.systemMessage?.systemMessage ?? '', /Session ID: conv-hook-1/)

      // Seed an active task, pending notice, and lean mode
      const store = new FileStore(dir)
      const service = new PaneService(store)
      await service.runTasksOps([{ op: 'add', title: 'Refactor core', status: 'active' }], 'conv-hook-1')
      await service.mutate({ type: 'add_note', text: 'Keep store separate' }, 'conv-hook-1')
      await service.mutate({ type: 'set_lean_mode', value: true }, 'conv-hook-1')

      const preInv = runHook({
        hookEventName: 'PreInvocation',
        conversationId: 'conv-hook-1',
      })
      const invSteps = preInv.injectSteps as Array<{ systemMessage?: { systemMessage?: string } }>
      assert.match(invSteps[0]?.systemMessage?.systemMessage ?? '', /Keep store separate/)
      assert.match(invSteps[0]?.systemMessage?.systemMessage ?? '', /Lean mode is ON/)

      const sub = runHook({
        hookEventName: 'PreToolUse',
        conversationId: 'conv-hook-1',
        toolCall: {
          name: 'invoke_subagent',
          args: { TypeName: 'self', Prompt: 'Implement server.' },
        },
      })
      assert.equal(sub.decision, 'allow')
      const overwrite = sub.overwrite as { Prompt?: string }
      assert.match(overwrite.Prompt ?? '', /under item a \("Refactor core"\)/)
      assert.match(overwrite.Prompt ?? '', /Implement server\.$/)

      const readerSub = runHook({
        hookEventName: 'PreToolUse',
        conversationId: 'conv-hook-1',
        toolCall: {
          name: 'invoke_subagent',
          args: { TypeName: 'research', Prompt: 'Survey files.' },
        },
      })
      const readerOverwrite = readerSub.overwrite as { Prompt?: string }
      assert.match(readerOverwrite.Prompt ?? '', /do not change it/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  ANTIGRAVITY_HOST,
  CLAUDE_CODE_HOST,
  EMPTY_TASKS,
  apply,
  auto_fold_ids,
  cancel_delete,
  closed_at,
  confirm_delete,
  count,
  emptySaved,
  finalize_rules,
  list_session_ids,
  load_session,
  pane_text,
  pr_status,
  save_session,
  steps_of,
  subagent_brief,
  track,
  tree_of,
  until,
  usage_label,
} from '../../core/index.ts'
import type { Store } from '../../core/index.ts'

function memoryStore(): Store {
  const map = new Map<string, unknown>()
  return {
    async get<T>(key: string) {
      return map.get(key) as T | undefined
    },
    async set(key: string, value: unknown) {
      map.set(key, value)
    },
    async delete(key: string) {
      map.delete(key)
    },
  }
}

describe('core/tree', () => {
  it('allocates sequential root and child ids and rolls up busiest child status', () => {
    const { state, lines } = apply(EMPTY_TASKS, [
      { op: 'add', title: 'First' },
      { op: 'add', title: 'Second' },
      { op: 'add', parent: 'a', title: 'Step 1', status: 'active' },
      { op: 'add', parent: 'a', title: 'Step 2' },
      { op: 'add', parent: 'a1', title: 'Substep', status: 'waiting' },
    ])
    assert.deepEqual(lines, ['added a', 'added b', 'added a1', 'added a2', 'added a3'])
    const tree = tree_of(state.items)
    assert.equal(tree[0]?.status, 'waiting')
    assert.equal(count(tree, 'waiting'), 1)
    assert.equal(count(tree, 'open'), 2)

    const withActive = apply(state, [{ op: 'add', parent: 'a1', title: 'Running', status: 'active' }]).state
    assert.equal(tree_of(withActive.items)[0]?.status, 'active')
  })

  it('auto-folds newly finished branches without closing parents for children', () => {
    const s1 = apply(EMPTY_TASKS, [
      { op: 'add', title: 'Root' },
      { op: 'add', parent: 'a', title: 'Leaf' },
    ]).state
    const s2 = apply(s1, [{ op: 'update', id: 'a1', status: 'done' }]).state
    assert.deepEqual(auto_fold_ids(s1.items, s2.items, [], true), [])
    const s3 = apply(s2, [{ op: 'update', id: 'a', status: 'done' }]).state
    assert.deepEqual(auto_fold_ids(s2.items, s3.items, [], true), ['a'])
    assert.deepEqual(auto_fold_ids(s2.items, s3.items, [], false), [])
  })

  it('handles notes add, update, remove and renders pane_text', () => {
    const s1 = apply(EMPTY_TASKS, [
      { op: 'add', title: 'Task' },
      { op: 'note', text: 'First note' },
      { op: 'note', text: 'Recorded', kind: 'decision' },
    ]).state
    const r2 = apply(s1, [
      { op: 'update', id: 'n1', note: 'Edited note' },
      { op: 'remove', id: 'n2' },
      { op: 'remove', id: 'a' },
    ])
    assert.ok(r2.lines.includes('skipped: no note a; op delete removes tasks, once the person confirms'))
    const text = pane_text(r2.state).join('\n')
    assert.match(text, /Notes:\nn1 \[note\] Edited note/)
    assert.doesNotMatch(text, /n2/)
  })

  it('stages a bulk delete with subtrees and removes only on confirm', () => {
    const s1 = apply(EMPTY_TASKS, [
      { op: 'add', title: 'Keep' },
      { op: 'add', title: 'Gone' },
      { op: 'add', parent: 'b', title: 'Gone child' },
      { op: 'add', title: 'Also gone' },
    ]).state
    const r2 = apply(s1, [{ op: 'delete', ids: ['b', 'c', 'zz'] }])
    assert.deepEqual(r2.state.pendingDelete, ['b', 'b1', 'c'])
    assert.equal(r2.state.items.length, 4)
    assert.ok(r2.lines.includes('skipped: no item zz'))
    assert.match(pane_text(r2.state).join('\n'), /Awaiting the person's confirmation to delete: b, b1, c/)

    // a child added after the request goes with its parent
    const s3 = apply(r2.state, [{ op: 'add', parent: 'b', title: 'Late child' }]).state
    const done = confirm_delete(s3)
    assert.deepEqual(done.deleted.map(i => i.id), ['b', 'b1', 'c', 'b2'])
    assert.deepEqual(done.state.items.map(i => i.id), ['a'])
    assert.equal(done.state.pendingDelete, undefined)
    assert.equal(apply(done.state, [{ op: 'add', title: 'Next' }]).lines[0], 'added d')

    const kept = cancel_delete(r2.state)
    assert.deepEqual(kept.kept, ['b', 'b1', 'c'])
    assert.equal(kept.state.items.length, 4)
    assert.equal(kept.state.pendingDelete, undefined)
  })

  it('detects tasks closed at a target depth', () => {
    const s1 = apply(EMPTY_TASKS, [
      { op: 'add', title: 'Root' },
      { op: 'add', parent: 'a', title: 'Child' },
    ]).state
    const s2 = apply(s1, [{ op: 'update', id: 'a1', status: 'done' }]).state
    assert.equal(closed_at(s1.items, s2.items, 1).length, 0)
    assert.equal(closed_at(s1.items, s2.items, 2).length, 1)
    assert.equal(closed_at(s1.items, s2.items, 0).length, 1)
  })
})

describe('core/rules & capabilities', () => {
  it('adapts finalize rules and subagent briefs per host', () => {
    assert.match(finalize_rules(CLAUDE_CODE_HOST), /AskUserQuestion/)
    assert.match(finalize_rules(ANTIGRAVITY_HOST), /ask_question/)
    assert.equal(CLAUDE_CODE_HOST.capabilities.usageBars, true)
    assert.equal(ANTIGRAVITY_HOST.capabilities.usageBars, false)
    assert.equal(ANTIGRAVITY_HOST.capabilities.autoCompact, false)

    const s = apply(EMPTY_TASKS, [{ op: 'add', title: 'Work', status: 'active' }]).state
    assert.match(subagent_brief(s.items, 'general-purpose', CLAUDE_CODE_HOST), /mcp__conversation__tasks/)
    assert.match(subagent_brief(s.items, 'self', ANTIGRAVITY_HOST), /under item a \("Work"\)/)
    assert.match(subagent_brief(s.items, 'research', ANTIGRAVITY_HOST), /do not change it/)
  })
})

describe('core/store', () => {
  it('saves, loads, and evicts oldest sessions beyond keep limit', async () => {
    const store = memoryStore()
    await save_session(store, 's1', emptySaved(), 2)
    await save_session(store, 's2', emptySaved(), 2)
    await save_session(store, 's3', emptySaved(), 2)
    assert.deepEqual(await list_session_ids(store), ['s2', 's3'])
    assert.equal(await load_session(store, 's1'), undefined)
    assert.ok(await load_session(store, 's3'))
  })
})

describe('core/git & core/usage', () => {
  it('tracks git worktree, commit, and PR lifecycle', () => {
    const start = apply(EMPTY_TASKS, [{ op: 'add', title: 'Feature', status: 'active' }]).state
    const steps = steps_of(
      'git worktree add -b worktree-x .claude/worktrees/x main && cd .claude/worktrees/x && git commit -m "feat: hi"',
      '/repo',
      '/home/u',
    )
    const after = track(start, steps, '[worktree-x abc1234] feat: hi', [{}, { hash: 'abc1234' }], false)
    const text = pane_text(after).join('\n')
    assert.match(text, /Worktree x \(worktree-x\)/)
    assert.match(text, /Commit feat: hi \(abc1234\)/)

    assert.deepEqual(pr_status({ state: 'MERGED' }), { status: 'done', note: 'merged' })
    assert.equal(usage_label('seven_day_fable'), 'Weekly Fable')
    assert.equal(until('2026-12-01T12:00:00Z', Date.parse('2026-12-01T10:00:00Z')), 'resets in 2h 0m')
  })
})

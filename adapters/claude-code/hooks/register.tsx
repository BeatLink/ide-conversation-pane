import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import {
  ANSWERS,
  CLAUDE_CODE_HOST,
  DECISION_ICON,
  FOLLOW_MS,
  ICON,
  POLL_MS,
  RESET_OPTIONS,
  SYNC_PROMPT,
  TOOL_DESCRIPTION,
  TOOL_SCHEMA,
  USAGE_OPTIONS,
  apply,
  auto_fold_ids,
  awaits_decision,
  branches,
  by_ref,
  cancel_delete,
  closed_at,
  confirm_delete,
  commit_message,
  count,
  descendants,
  explanation_paragraphs,
  finalize_rules,
  is_closed,
  is_finished,
  load_session,
  pane_text,
  pr_status,
  restored_pane_message,
  save_session,
  short,
  steps_of,
  subagent_brief as core_subagent_brief,
  track,
  tree_of,
  until,
  usage_label,
  usage_order,
  worktree_path,
} from '../core/index.ts'
import type { Fact, Item, ItemStatus, Node, NoteKind, Op, PrView, Saved, Step, Store, Tasks, UsageWindow } from '../core/index.ts'

const HOST = CLAUDE_CODE_HOST
const CAPS = HOST.capabilities
const FINALIZE_RULES = finalize_rules(HOST)

const tasks = atom({ plugin: 'conversation', key: 'tasks' } as const, { items: [], roots: 0, counters: {} } as Tasks)
const expanded = atom({ plugin: 'conversation', key: 'expanded' } as const, [] as string[])
const folded = atom({ plugin: 'conversation', key: 'folded' } as const, [] as string[])
// Halon's light-scheme surfaces (X-Themes/halon/tokens.json): a recessed
// frame with raised cards. The pane cannot tell the editor's scheme, so a dark
// theme gets these too
const HALON = { frame: '#f1f5f9', card: '#ffffff', border: '#e2e8f0' } as const

const askDelete = atom({ plugin: 'conversation', key: 'askDelete' } as const, false)
const showDone = atom({ plugin: 'conversation', key: 'showDone' } as const, true)
const shutSections = atom({ plugin: 'conversation', key: 'shutSections' } as const, [] as string[])
const autoClose = atom({ plugin: 'conversation', key: 'autoClose' } as const, true)
const autoCompact = atom({ plugin: 'conversation', key: 'autoCompact' } as const, true)
const compactDepth = atom({ plugin: 'conversation', key: 'compactDepth' } as const, 1)
const compactDue = atom({ plugin: 'conversation', key: 'compactDue' } as const, false)
const usage = atom({ plugin: 'conversation', key: 'usage' } as const, [] as UsageWindow[])
const threshold = atom({ plugin: 'conversation', key: 'threshold' } as const, 80)
const asked = atom({ plugin: 'conversation', key: 'asked' } as const, [] as string[])
const resumeAt = atom({ plugin: 'conversation', key: 'resumeAt' } as const, 0)
const noteKind = atom({ plugin: 'conversation', key: 'noteKind' } as const, 'note' as NoteKind)

const PANE = 'conversation-pane'
const TOOL = 'tasks'

const COLOR: Record<ItemStatus, string> = {
  active: 'claude',
  open: 'text',
  waiting: 'warning',
  done: 'success',
  dropped: 'inactive',
}

const COMPACT_DEPTHS = [
  { value: '0', label: 'every task' },
  { value: '1', label: 'top level' },
  { value: '2', label: 'level 2' },
  { value: '3', label: 'level 3' },
]

export function subagent_brief(items: Item[], agent_type: string): string {
  return core_subagent_brief(items, agent_type, HOST)
}

// ---------------------------------------------------------------- store

function store_of($: EngineInterface): Store {
  return {
    get: async <T = unknown>(key: string) => (await $.store.get(key)) as T | undefined,
    set: async (key: string, value: unknown) => {
      await $.store.set(key, value)
    },
    delete: async (key: string) => {
      await $.store.delete(key)
    },
  }
}

async function save($: EngineInterface): Promise<void> {
  const id = await $.session.id()
  const saved: Saved = {
    tasks: await read($, tasks),
    expanded: await read($, expanded),
    folded: await read($, folded),
    showDone: await read($, showDone),
    autoClose: await read($, autoClose),
    shutSections: await read($, shutSections),
    autoCompact: await read($, autoCompact),
    compactDepth: await read($, compactDepth),
    threshold: await read($, threshold),
    asked: await read($, asked),
    resumeAt: await read($, resumeAt),
  }
  await save_session(store_of($), id, saved)
}

const restoring = new Map<string, Promise<boolean>>()

async function restore_once($: EngineInterface): Promise<boolean> {
  const id = await $.session.id()
  const pending = restoring.get(id) ?? restore($)
  restoring.set(id, pending)
  return pending
}

async function restore($: EngineInterface): Promise<boolean> {
  if ((await read($, tasks)).items.length > 0) {
    return false
  }

  const saved = await load_session(store_of($), await $.session.id())

  if (saved === undefined) {
    return false
  }

  await update($, tasks, () => saved.tasks)
  await update($, expanded, () => saved.expanded)
  await update($, folded, () => saved.folded ?? [])
  await update($, showDone, () => saved.showDone)
  await update($, autoClose, () => saved.autoClose ?? true)
  await update($, shutSections, () => saved.shutSections ?? [])
  await update($, autoCompact, () => saved.autoCompact ?? true)
  await update($, compactDepth, () => saved.compactDepth ?? 1)
  await update($, threshold, () => saved.threshold ?? 80)
  await update($, asked, () => saved.asked ?? [])
  await update($, resumeAt, () => saved.resumeAt ?? 0)

  await tell($, restored_pane_message(saved.tasks))

  return true
}

// ---------------------------------------------------------------- task writes & compact

async function compact_if_due($: EngineInterface): Promise<void> {
  if (!CAPS.autoCompact || !(await read($, autoCompact)) || !(await read($, compactDue))) return

  await update($, compactDue, () => false)
  try {
    await $.session.compact({
      instructions:
        'A task just finished. The conversation pane holds the task tree and notes; keep only what the open work needs.',
    })
  } catch {
    await update($, compactDue, () => true)
  }
}

async function write_tasks($: EngineInterface, change: (state: Tasks) => Tasks): Promise<void> {
  const isAuto = await read($, autoClose)
  const start = (await read($, tasks)).items

  await update($, tasks, change)

  const afterItems = (await read($, tasks)).items

  if (CAPS.autoCompact && (await read($, autoCompact)) && closed_at(start, afterItems, await read($, compactDepth)).length > 0) {
    await update($, compactDue, () => true)
  }

  if (isAuto) {
    const current = await read($, folded)
    const nextFolded = auto_fold_ids(start, afterItems, current, true)
    if (nextFolded !== current) {
      await update($, folded, () => nextFolded)
    }
  }
}

// ---------------------------------------------------------------- git & PR host lookups

let home_dir: string | undefined

async function home_of($: EngineInterface): Promise<string> {
  if (home_dir === undefined) {
    try {
      home_dir = (await $.process.run(['sh', '-c', 'printf %s "$HOME"'])).stdout
    } catch {
      home_dir = ''
    }
  }

  return home_dir
}

type PeerInfo = { name: string; address: string; at: number }
const peer_cache = new Map<string, PeerInfo>()
const PEER_TTL_MS = 15_000

async function peer_of($: EngineInterface, sessionId: string, now: number): Promise<{ name: string; address: string }> {
  const cached = peer_cache.get(sessionId)
  if (cached !== undefined && now - cached.at < PEER_TTL_MS) {
    return { name: cached.name, address: cached.address }
  }

  const home = await home_of($)
  if (home === '' || sessionId === '') {
    return { name: '', address: '' }
  }

  let info = { name: '', address: '' }
  try {
    const safeId = sessionId.replace(/[^a-zA-Z0-9._-]/g, '')
    const ran = await $.process.run([
      'sh',
      '-c',
      'for f in "$1"/.claude/sessions/*.json; do [ -f "$f" ] && grep -Fq "$2" "$f" && cat "$f" && break; done',
      '--',
      home,
      safeId,
    ])
    if (ran.exitCode === 0 && ran.stdout.trim() !== '') {
      const meta = JSON.parse(ran.stdout) as {
        sessionId?: string
        name?: string
        pid?: number
        messagingSocketPath?: string
      }
      if (meta.sessionId === sessionId) {
        const name = typeof meta.name === 'string' ? meta.name : ''
        const address =
          typeof meta.messagingSocketPath === 'string' && meta.messagingSocketPath !== ''
            ? `uds:${meta.messagingSocketPath}`
            : typeof meta.pid === 'number'
              ? String(meta.pid)
              : ''
        info = { name, address }
      }
    }
  } catch {
    // peer registry unreadable or absent
  }

  peer_cache.set(sessionId, { ...info, at: now })
  return info
}

async function copy_text($: EngineInterface, text: string, label: string): Promise<void> {
  if (text === '') return
  const escaped = text.replace(/'/g, "'\\''")
  const cmd =
    `printf '%s' '${escaped}' | ` +
    `(command -v wl-copy >/dev/null 2>&1 && wl-copy` +
    ` || (command -v xclip >/dev/null 2>&1 && xclip -selection clipboard)` +
    ` || (command -v xsel >/dev/null 2>&1 && xsel --clipboard --input)` +
    ` || (command -v pbcopy >/dev/null 2>&1 && pbcopy)` +
    ` || (command -v clip.exe >/dev/null 2>&1 && clip.exe))`
  try {
    const ran = await $.process.run(['sh', '-c', cmd])
    if (ran.exitCode === 0) {
      await $.ui.toast(`Copied ${label}`)
      return
    }
  } catch {
    // fall through to prompt fill
  }
  await $.prompt.fill({ text, mode: 'insert' })
  await $.ui.toast(`Inserted ${label} into prompt`)
}

async function facts_of($: EngineInterface, steps: Step[], home: string): Promise<Fact[]> {
  return Promise.all(
    steps.map(async (step): Promise<Fact> => {
      try {
        if (step.git >= 0 && step.w.includes('worktree') && (step.w.includes('add') || step.w.includes('remove'))) {
          const path = worktree_path(step, home, step.w.includes('add') ? 'add' : 'remove')
          return path === '' ? {} : { exists: await $.fs.exists(`${path}/.git`) }
        }

        const message = commit_message(step)
        if (step.git >= 0 && step.w.includes('commit') && message !== '') {
          const log = await $.process.run(['git', '-C', step.cwd, 'log', '-20', '--format=%h%x09%s'])
          const line = log.stdout.split('\n').find(l => l.slice(l.indexOf('\t') + 1) === message.split('\n')[0])
          return line === undefined ? {} : { hash: line.slice(0, line.indexOf('\t')) }
        }
      } catch {
        // a lookup that cannot run leaves the step on the output alone
      }

      return {}
    }),
  )
}

async function poll_prs($: EngineInterface): Promise<void> {
  if (!CAPS.prPolling) return
  const items = (await read($, tasks)).items.filter(i => i.ref?.startsWith('pr:') === true && !is_closed(i.status))

  for (const item of items) {
    const [, repo, n] = item.ref?.match(/^pr:(.+)#(\d+)$/) ?? []

    if (repo === undefined || n === undefined) {
      continue
    }

    let found: PrView

    try {
      const ran = await $.process.run(['gh', 'pr', 'view', n, '--repo', repo, '--json', 'state,reviewDecision,statusCheckRollup'])
      if (ran.exitCode !== 0) continue
      found = JSON.parse(ran.stdout) as PrView
    } catch {
      continue
    }

    const next = pr_status(found)

    if (next.status !== item.status || next.note !== item.note) {
      await write_tasks($, s => apply(s, [{ op: 'update', id: item.id, ...next }], HOST.defaultAuthor).state)
      await tell($, `${item.id} (${item.title}) is now ${next.status}: ${next.note}.`)
    }
  }
}

// ---------------------------------------------------------------- usage (Claude Code only)

const watching = new Set<string>()

async function stored_answer($: EngineInterface, ref: string): Promise<string | undefined> {
  const all = ((await $.store.get(ANSWERS)) ?? {}) as Record<string, string>
  return all[ref]
}

async function store_answer($: EngineInterface, ref: string, reply: string): Promise<void> {
  const all = ((await $.store.get(ANSWERS)) ?? {}) as Record<string, string>
  const kept = Object.entries({ ...all, [ref]: reply }).filter(([k]) => k !== ref).slice(-49)
  await $.store.set(ANSWERS, Object.fromEntries([...kept, [ref, reply]]))
}

function arm_resume($: EngineInterface, at: number, now: number): void {
  $.clock.after(Math.max(0, at - now), () => {
    void update($, resumeAt, () => 0)
    void $.prompt.submit({ text: 'The usage limit has reset. Resume the work in the conversation pane where it stopped.' })
  })
}

async function usage_reply($: EngineInterface, item: Item, reply: string): Promise<string> {
  if (reply === USAGE_OPTIONS[0]) {
    return `${reply}. Work leaner from here: shorter replies, fewer and narrower tool calls and reads, no subagents or wide searches, and finish the current task before starting another.`
  }

  if (reply === USAGE_OPTIONS[1]) {
    const reset = item.ref?.match(/@(.+)$/)?.[1]
    const at = reset === undefined ? NaN : Date.parse(reset)

    if (!Number.isNaN(at)) {
      await update($, resumeAt, () => at)
      arm_resume($, at, await $.clock.now())
    }

    return `${reply}. Finish only the step in progress, leave its state committed or noted in the pane, and stop; the plugin resumes this conversation${Number.isNaN(at) ? ' when the limit resets' : ` at ${reset}`}.`
  }

  if (reply === USAGE_OPTIONS[2]) {
    return `${reply}. Stop after the step in progress, make sure the pane shows where everything stands, and wait for my updated instructions.`
  }

  return reply
}

async function adopt($: EngineInterface, id: string, reply: string): Promise<void> {
  const item = (await read($, tasks)).items.find(i => i.id === id)

  if (item === undefined || item.status !== 'waiting') {
    return
  }

  await write_tasks($, s => apply(s, [{ op: 'update', id, status: 'done', note: `${reply} (answered earlier)` }], HOST.defaultAuthor).state)

  if (item.ref?.startsWith('reset:') === true && reply === RESET_OPTIONS[0]) {
    await $.prompt.submit({ text: 'The usage limit has reset. Resume the work in the conversation pane where it stopped.' })
    return
  }

  const said = item.ref?.startsWith('usage:') === true ? await usage_reply($, item, reply) : reply
  await tell($, `${id} (${item.title}) was answered in another session: ${said}`)
}

function follow($: EngineInterface, id: string, ref: string): void {
  $.clock.after(FOLLOW_MS, () => {
    void (async () => {
      const item = (await read($, tasks)).items.find(i => i.id === id)

      if (item === undefined || item.status !== 'waiting') {
        return
      }

      const given = await stored_answer($, ref)

      if (given === undefined) {
        follow($, id, ref)
      } else {
        await adopt($, id, given)
      }
    })()
  })
}

function watch_reset($: EngineInterface, key: string, w: UsageWindow, now: number): void {
  const at = w.resetsAt === undefined ? NaN : Date.parse(w.resetsAt)

  if (Number.isNaN(at) || at <= now || watching.has(key)) {
    return
  }

  watching.add(key)
  $.clock.after(at - now, () => {
    void (async () => {
      const state = await read($, tasks)
      const asked_item = by_ref(state.items, `usage:${key}`)

      if (asked_item?.note === USAGE_OPTIONS[1] || by_ref(state.items, `reset:${key}`) !== undefined) {
        return
      }

      const ref = `reset:${key}`
      const given = await stored_answer($, ref)
      let id = ''
      await write_tasks($, s => {
        const applied = apply(
          s,
          [
            {
              op: 'add',
              kind: 'decision',
              title: `${usage_label(w.kind)} limit has reset: go on?`,
              description: `The ${usage_label(w.kind).toLowerCase()} limit reset at ${w.resetsAt}. Resume picks the work up where it stopped; Wait leaves Claude idle until you say what to do.`,
              options: RESET_OPTIONS,
              ref,
            },
          ],
          HOST.defaultAuthor,
        )
        id = applied.lines[0]?.replace('added ', '') ?? ''
        return applied.state
      })

      if (given !== undefined) {
        await adopt($, id, given)
        return
      }

      follow($, id, ref)
      $.ui.toast(`${usage_label(w.kind)} limit has reset; answer in the conversation pane to go on`)
    })()
  })
}

async function take_usage($: EngineInterface, windows: readonly UsageWindow[]): Promise<void> {
  if (!CAPS.usageBars) return
  const list = windows
    .map(w => ({ kind: w.kind, percentUsed: w.percentUsed, ...(w.resetsAt === undefined ? {} : { resetsAt: w.resetsAt }) }))
    .sort((a, b) => usage_order(a.kind) - usage_order(b.kind))
  await update($, usage, () => list)

  const limit = await read($, threshold)
  const done = await read($, asked)
  const now = await $.clock.now()

  for (const w of list) {
    const key = `${w.kind}@${w.resetsAt ?? ''}`

    if (w.percentUsed >= limit) {
      watch_reset($, key, w, now)
    }

    if (w.percentUsed < limit || done.includes(key)) {
      continue
    }

    await update($, asked, a => [...a, key])

    const ref = `usage:${key}`
    const given = await stored_answer($, ref)
    let id = ''
    await write_tasks($, s => {
      const applied = apply(
        s,
        [
          {
            op: 'add',
            kind: 'decision',
            title: `${usage_label(w.kind)} usage at ${w.percentUsed}%: how should Claude go on?`,
            description: `The ${usage_label(w.kind).toLowerCase()} limit passed the ${limit}% threshold${w.resetsAt === undefined ? '' : `; it resets at ${w.resetsAt}`}. Reduce keeps working leaner, Halt stops now and resumes at the reset, Stop waits for new instructions.`,
            options: USAGE_OPTIONS,
            ref,
          },
        ],
        HOST.defaultAuthor,
      )
      id = applied.lines[0]?.replace('added ', '') ?? ''
      return applied.state
    })

    if (given !== undefined) {
      await adopt($, id, given)
      continue
    }

    follow($, id, ref)
    await tell(
      $,
      `Usage: the ${usage_label(w.kind).toLowerCase()} limit is at ${w.percentUsed}%, past the ${limit}% threshold. Decision ${id} asks the person how to go on; keep token use low until it is answered.`,
    )
  }
}

// ---------------------------------------------------------------- person's actions

async function mark($: EngineInterface, id: string, status: ItemStatus): Promise<void> {
  const state = await read($, tasks)
  const item = state.items.find(i => i.id === id)

  await write_tasks($, s => apply(s, [{ op: 'update', id, status }], HOST.defaultAuthor).state)
  await tell($, `The person marked ${id} (${item?.title ?? ''}) ${status} in the conversation pane.`)
}

async function run_task($: EngineInterface, item: Item): Promise<void> {
  await write_tasks($, s => apply(s, [{ op: 'update', id: item.id, status: 'active' }], HOST.defaultAuthor).state)
  await $.prompt.submit({ text: `${item.id} (${item.title}): start working on this task now.` })
}

async function answer($: EngineInterface, item: Item, text: string): Promise<void> {
  const reply = text.trim()

  if (reply === '') {
    return
  }

  if (item.kind === 'decision') {
    await write_tasks($, s => apply(s, [{ op: 'update', id: item.id, status: 'done', note: reply }], HOST.defaultAuthor).state)
  }

  if (CAPS.usageBars && (item.ref?.startsWith('usage:') === true || item.ref?.startsWith('reset:') === true)) {
    await store_answer($, item.ref, reply)
  }

  await write_tasks($, s => apply(s, [{ op: 'update', id: item.id, comment: reply, by: 'person' }], HOST.defaultAuthor).state)

  const said = CAPS.usageBars && item.ref?.startsWith('usage:') === true ? await usage_reply($, item, reply) : reply
  await $.prompt.submit({ text: `${item.id} (${item.title}): ${said}` })
}

async function add_note($: EngineInterface, text: string): Promise<void> {
  const body = text.trim()

  if (body === '') {
    return
  }

  const kind = await read($, noteKind)
  let id = ''
  await write_tasks($, s => {
    const applied = apply(s, [{ op: 'note', text: body, kind }], HOST.defaultAuthor)
    id = applied.lines[0]?.replace('added ', '') ?? ''
    return applied.state
  })
  await tell($, `The person added ${kind} ${id} in the conversation pane: ${body}`)
}

async function add_task($: EngineInterface, text: string): Promise<void> {
  const title = text.trim()

  if (title === '') {
    return
  }

  let id = ''
  await write_tasks($, s => {
    const applied = apply(s, [{ op: 'add', title }], HOST.defaultAuthor)
    id = applied.lines[0]?.replace('added ', '') ?? ''
    return applied.state
  })
  await $.prompt.submit({ text: `${id} (${title}): new task added in the conversation pane.` })
}

async function remove_note($: EngineInterface, id: string): Promise<void> {
  await write_tasks($, s => apply(s, [{ op: 'remove', id }], HOST.defaultAuthor).state)
  await tell($, `The person removed note ${id} from the conversation pane.`)
}

async function delete_tasks($: EngineInterface): Promise<void> {
  let deleted: Item[] = []
  await write_tasks($, s => {
    const done = confirm_delete(s)
    deleted = done.deleted
    return done.state
  })
  const gone = new Set(deleted.map(i => i.id))
  await update($, expanded, list => list.filter(id => !gone.has(id)))
  await update($, folded, list => list.filter(id => !gone.has(id)))
  if (deleted.length > 0) {
    await tell($, `The person confirmed deleting ${deleted.map(i => i.id).join(', ')} from the conversation pane; they are gone.`)
  }
}

async function keep_tasks($: EngineInterface): Promise<void> {
  let kept: string[] = []
  await write_tasks($, s => {
    const done = cancel_delete(s)
    kept = done.kept
    return done.state
  })
  if (kept.length > 0) {
    await tell($, `The person declined deleting ${kept.join(', ')}; they stay in the conversation pane.`)
  }
}

async function delete_conversation($: EngineInterface): Promise<void> {
  await update($, askDelete, () => false)
  await $.command.run({ command: 'delete' })
}

async function sync_tasks($: EngineInterface): Promise<void> {
  await $.prompt.submit({ text: SYNC_PROMPT })
}

async function finalize($: EngineInterface): Promise<void> {
  await tell($, FINALIZE_RULES)
  await $.prompt.submit({ text: 'Finalize this conversation now.' })
}

async function tell($: EngineInterface, text: string): Promise<void> {
  await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } })
}

// ---------------------------------------------------------------- hooks

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.tool.register({ name: TOOL, description: TOOL_DESCRIPTION, inputSchema: TOOL_SCHEMA, isDeferred: false })
    await restore_once($)
    void $.ui.open({ id: PANE, title: 'Conversation' })
    if (CAPS.prPolling) {
      $.clock.every(POLL_MS, () => void poll_prs($))
    }

    if (CAPS.usageBars) {
      try {
        await take_usage($, (await $.session.usage()).rateLimits)
      } catch {
        // no reading yet; session.measure brings the first
      }

      const at = await read($, resumeAt)
      if (at > 0) arm_resume($, at, await $.clock.now())
    }

    return next(e)
  })

  if (CAPS.autoCompact) {
    on('turn.complete', async ($, e, next) => {
      const done = await next(e)
      if (e.agentId === undefined && e.reason === 'answer') $.clock.after(0, () => void compact_if_due($))
      return done
    })
  }

  if (CAPS.usageBars) {
    on('session.measure', async ($, e, next) => {
      await restore_once($)
      await take_usage($, e.rateLimits)
      return next(e)
    })
  }

  on('state.set', { plugin: 'conversation' }, async ($, e, next) => {
    const done = await next(e)
    await save($)
    return done
  })

  on('tool.run', { tool: `mcp__conversation__${TOOL}` }, async ($, e) => {
    const ops = ((e as unknown as { ops?: Op[] }).ops ?? []) as Op[]
    let lines: string[] = []

    await write_tasks($, s => {
      const applied = apply(s, ops, HOST.defaultAuthor)
      lines = applied.lines
      return applied.state
    })

    const text = [...lines, '', ...pane_text(await read($, tasks))].join('\n')

    return { result: text, text } as never
  })

  if (CAPS.subagentBriefing) {
    on('agent.spawn', async ($, e, next) => {
      if (e.fork || e.resume !== undefined) return next(e)
      return next({ ...e, prompt: `${subagent_brief((await read($, tasks)).items, e.subagentType)}\n\n${e.prompt}` })
    })
  }

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Select, Input, Progress } = $.ui.resolve(e)
    const shut_sections = await read($, shutSections)
    const heading = (id: string, title: string) => (
      <Button
        key={`section-${id}`}
        plain
        dimColor
        label={`${shut_sections.includes(id) ? '▸' : '▾'} ${title}`}
        onPress={() => update($, shutSections, list => (list.includes(id) ? list.filter(x => x !== id) : [...list, id]))}
      />
    )
    const windows = await read($, usage)
    const limit = await read($, threshold)
    const now = await $.clock.now().catch(() => Date.now())
    const state = await read($, tasks)
    const open = new Set(await read($, expanded))
    const shut = new Set(await read($, folded))
    const all = await read($, showDone)
    const tree = tree_of(state.items)

    const flip = (list: string[], id: string) => (list.includes(id) ? list.filter(x => x !== id) : [...list, id])
    const toggle = (id: string) => update($, expanded, list => flip(list, id))
    const fold = (id: string) => update($, folded, list => flip(list, id))

    const parents = tree.filter(n => n.children.length > 0).map(n => n.id)
    const isAllFolded = parents.length > 0 && parents.every(id => shut.has(id))
    const fold_all = () => update($, folded, () => (isAllFolded ? [] : parents))
    const expand_open = () => update($, folded, () => branches(tree).filter(is_finished).map(n => n.id))

    const staged = state.pendingDelete ?? []
    const title_color = (n: Node): string | undefined =>
      staged.includes(n.id) ? 'error' : is_closed(n.status) ? undefined : awaits_decision(n) ? 'warning' : 'suggestion'

    const prose = (item: Item, where: 'tree' | 'list') =>
      explanation_paragraphs(item).map((p, k) => <Text key={`explain-${where}-${item.id}-${k}`}>{p}</Text>)

    const reply_box = (item: Item, where: 'tree' | 'list') => (
      <Box key={`reply-${where}-${item.id}`} flexDirection="column" gap={1}>
        {item.options.length > 0 && (
          <Box flexDirection="row" gap={1} flexWrap="wrap">
            {item.options.map((o, i) => (
              <Button
                key={`pick-${where}-${item.id}-${i}`}
                variant={i === 0 ? 'primary' : 'secondary'}
                label={o}
                onPress={() => answer($, item, o)}
              />
            ))}
          </Box>
        )}
        <Input
          key={`input-${where}-${item.id}`}
          placeholder={item.kind === 'decision' ? 'Or answer in your own words' : `Comment on ${item.id}`}
          submitLabel="send"
          onSubmit={text => answer($, item, text)}
        />
      </Box>
    )

    const rows = (nodes: Node[], lasts: boolean[]): RenderChildren[] => {
      const shown = all ? nodes : nodes.filter(n => !is_finished(n))
      const hidden = nodes.length - shown.length
      const lead = lasts.map(l => (l ? '   ' : '│  ')).join('')

      return shown.flatMap((n, i) => {
        const isLast = i === shown.length - 1 && hidden === 0
        const guide = lead + (lasts.length === 0 ? '' : isLast ? '└─ ' : '├─ ')
        const isOpen = open.has(n.id)
        const isDecision = n.kind === 'decision' && n.status === 'waiting'
        const body = lead + (lasts.length === 0 ? '' : isLast ? '   ' : '│  ')

        return [
          <Box key={`row-${n.id}`} flexDirection="row" flexWrap="nowrap" alignItems="center">
            <Text dimColor mono>{guide}</Text>
            <Box key={`slot-${n.id}`} width={4} flexShrink={0}>
              {n.children.length > 0 && (
                <Button key={`fold-${n.id}`} plain dimColor label={shut.has(n.id) ? '▸' : '▾'} onPress={() => fold(n.id)} />
              )}
            </Box>
            <Box width={3} flexShrink={0} justifyContent="center">
              <Text color={COLOR[n.status]}>{isDecision ? DECISION_ICON : ICON[n.status]}</Text>
            </Box>
            <Button
              key={`ref-${n.id}`}
              plain
              dimColor
              label={n.id}
              onPress={() => $.prompt.fill({ text: `${n.id} (${n.title}) `, mode: 'insert' })}
            />
            <Text> </Text>
            <Box flexShrink={1} minWidth={0}>
              <Button key={`details-${n.id}`} plain dimColor={is_closed(n.status)} label={short(n.title)} onPress={() => toggle(n.id)}>
                <Text
                  bold={lasts.length === 0}
                  color={title_color(n)}
                  dimColor={is_closed(n.status)}
                  strikethrough={n.status === 'dropped'}
                  wrap="truncate-end"
                >
                  {short(n.title)}
                </Text>
              </Button>
            </Box>
            {shut.has(n.id) && <Text dimColor>{`  +${descendants(n)}`}</Text>}
            {n.note !== '' && (
              <Box flexShrink={2} minWidth={0}>
                <Text color={n.status === 'waiting' ? 'warning' : 'subtle'} wrap="truncate-end">
                  {`  ${n.note}`}
                </Text>
              </Box>
            )}
            {n.kind === 'task' && !is_closed(n.status) && (
              <Box flexDirection="row" flexWrap="nowrap" flexShrink={0} gap={1} marginLeft={2}>
                <Button key={`run-${n.id}`} plain dimColor label="▶" onPress={() => run_task($, n)} />
                <Button key={`done-${n.id}`} plain dimColor label="✓" onPress={() => mark($, n.id, 'done')} />
                <Button key={`drop-${n.id}`} plain dimColor label="✕" onPress={() => mark($, n.id, 'dropped')} />
              </Box>
            )}
          </Box>,
          ...(isOpen
            ? [
                <Box key={`detail-${n.id}`} flexDirection="row">
                  <Text dimColor mono>{body + '    '}</Text>
                  <Box flexDirection="column" gap={1} paddingY={1} flexShrink={1}>
                    <Text bold>{n.title}</Text>
                    {(n.description !== '' || n.explanation === undefined) && (
                      <Text dimColor={n.description === ''}>{n.description === '' ? 'No description yet.' : n.description}</Text>
                    )}
                    {prose(n, 'tree')}
                    {(n.comments ?? []).map((c, k) => (
                      <Box key={`comment-${n.id}-${k}`} flexDirection="row">
                        <Text bold color={c.by === 'person' ? 'suggestion' : 'claude'}>{c.by === 'person' ? 'You' : HOST.agentName}: </Text>
                        <Box flexShrink={1}>
                          <Text>{c.text}</Text>
                        </Box>
                      </Box>
                    ))}
                    {!is_closed(n.status) && reply_box(n, 'tree')}
                  </Box>
                </Box>,
              ]
            : []),
          ...(shut.has(n.id) ? [] : rows(n.children, [...lasts, isLast])),
          ...(hidden > 0 && i === shown.length - 1
            ? [
                <Box key={`hidden-${n.id}`} flexDirection="row">
                  <Text dimColor mono>{lead + (lasts.length === 0 ? '' : '└─ ')}</Text>
                  <Text dimColor>✓ {hidden} done</Text>
                </Box>,
              ]
            : []),
        ]
      })
    }

    const decisions = state.items.filter(i => i.kind === 'decision' && i.status === 'waiting')
    const notes = state.notes ?? []
    const sessionId = CAPS.sessionIds ? await $.session.id().catch(() => '') : ''
    const peer = CAPS.sessionIds && sessionId !== '' ? await peer_of($, sessionId, now) : { name: '', address: '' }

    return (
      <Box flexDirection="column" paddingX={1} paddingY={1} gap={1} backgroundColor={HALON.frame}>
        <Box flexDirection="row" gap={2} flexWrap="wrap">
          <Button key="sync-tasks" variant="secondary" label="Sync tasks" onPress={() => sync_tasks($)} />
          <Button key="finalize" variant="primary" label="Finalize" onPress={() => finalize($)} />
          {CAPS.deleteConversation &&
            ((await read($, askDelete)) ? (
              <Box flexDirection="row" gap={1} alignItems="center">
                <Text color="error">Delete this conversation?</Text>
                <Button key="delete-yes" variant="secondary" label="Delete" onPress={() => delete_conversation($)} />
                <Button key="delete-no" plain dimColor label="Cancel" onPress={() => update($, askDelete, () => false)} />
              </Box>
            ) : (
              <Button key="delete" variant="secondary" label="Delete" onPress={() => update($, askDelete, () => true)} />
            ))}
        </Box>
        {staged.length > 0 && (
          <Box key="card-delete" flexDirection="column" gap={1} borderStyle="round" borderColor="error" backgroundColor={HALON.card} paddingX={2} paddingY={1}>
            <Text bold color="error">
              {`${HOST.agentName} asks to delete ${staged.length} item${staged.length === 1 ? '' : 's'}`}
            </Text>
            {state.items
              .filter(i => staged.includes(i.id))
              .map(i => (
                <Text key={`staged-${i.id}`} wrap="truncate-end">
                  <Text dimColor>{i.id}</Text> {short(i.title)}
                </Text>
              ))}
            <Box flexDirection="row" gap={1}>
              <Button key="delete-tasks-yes" variant="primary" label="Delete" onPress={() => delete_tasks($)} />
              <Button key="delete-tasks-no" variant="secondary" label="Keep" onPress={() => keep_tasks($)} />
            </Box>
          </Box>
        )}
        <Box key="card-tasks" flexDirection="column" gap={1} borderStyle="round" borderColor={HALON.border} backgroundColor={HALON.card} paddingX={2} paddingY={1}>
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" flexWrap="wrap">
            <Box flexDirection="row" gap={2} flexWrap="wrap">
              <Text color="claude">● {count(tree, 'active')} active</Text>
              <Text color="warning">◐ {count(tree, 'waiting')} waiting</Text>
              <Text>○ {count(tree, 'open')} open</Text>
              <Text color="success">✓ {count(tree, 'done')} done</Text>
            </Box>
            <Box key="tree-controls" flexDirection="row" columnGap={2} flexWrap="wrap">
              {CAPS.autoCompact && (
                <Button
                  key="auto-compact"
                  plain
                  dimColor
                  label={(await read($, autoCompact)) ? 'Auto-compact: on' : 'Auto-compact: off'}
                  onPress={() => update($, autoCompact, v => !v)}
                />
              )}
              {CAPS.autoCompact && (await read($, autoCompact)) && (
                <Select
                  key="compact-depth"
                  label="after "
                  value={String(await read($, compactDepth))}
                  options={COMPACT_DEPTHS}
                  onSelect={value => update($, compactDepth, () => Number(value))}
                />
              )}
              <Button
                key="auto-close"
                plain
                dimColor
                label={(await read($, autoClose)) ? 'Auto-close: on' : 'Auto-close: off'}
                onPress={() => update($, autoClose, v => !v)}
              />
              <Button
                key="fold-all"
                plain
                dimColor
                label={isAllFolded ? 'Expand all' : 'Collapse all'}
                onPress={() => fold_all()}
              />
              <Button key="expand-open" plain dimColor label="Expand open" onPress={() => expand_open()} />
              <Button
                key="toggle-done"
                plain
                dimColor
                label={all ? 'Hide done' : 'Show done'}
                onPress={() => update($, showDone, v => !v)}
              />
            </Box>
          </Box>
          {tree.length === 0 ? (
            <Text dimColor>No tasks yet; {HOST.agentName} adds them as the conversation goes.</Text>
          ) : (
            <Box flexDirection="column">{rows(tree, [])}</Box>
          )}
          <Input key="new-task" placeholder="New task" submitLabel="add" onSubmit={text => add_task($, text)} />
        </Box>
        {decisions.length > 0 && (
          <Box flexDirection="column" borderStyle="round" borderColor="warning" backgroundColor={HALON.card} paddingX={2} paddingY={1}>
            <Text bold color="warning">Open decisions</Text>
            {decisions.map(d => (
              <Box key={`decision-${d.id}`} flexDirection="column" marginTop={1} gap={1}>
                <Text>
                  <Text dimColor>{d.id}</Text> {d.title}
                </Text>
                {d.description !== '' && <Text dimColor>{d.description}</Text>}
                {prose(d, 'list')}
                {reply_box(d, 'list')}
              </Box>
            ))}
          </Box>
        )}
        <Box key="card-notes" flexDirection="column" gap={1} borderStyle="round" borderColor={HALON.border} backgroundColor={HALON.card} paddingX={2} paddingY={1}>
          {heading('notes', `Notes${notes.length > 0 ? ` (${notes.length})` : ''}`)}
          {!shut_sections.includes('notes') && notes.length === 0 && <Text dimColor>No notes yet.</Text>}
          {!shut_sections.includes('notes') &&
            notes.map(n => (
              <Box key={`note-${n.id}`} flexDirection="row" flexWrap="nowrap" alignItems="flex-start" gap={1}>
                <Box flexDirection="row" flexWrap="nowrap" flexShrink={0} gap={1}>
                  <Text color={n.kind === 'decision' ? 'claude' : 'subtle'}>{n.kind === 'decision' ? '◆' : '•'}</Text>
                  <Button
                    key={`ref-${n.id}`}
                    plain
                    dimColor
                    label={n.id}
                    onPress={() => $.prompt.fill({ text: `${n.id} (${n.text.slice(0, 40)}) `, mode: 'insert' })}
                  />
                </Box>
                <Box flexGrow={1} flexShrink={1} minWidth={0}>
                  <Text>{n.text}</Text>
                </Box>
                <Box flexShrink={0}>
                  <Button key={`unnote-${n.id}`} plain dimColor label="✕" onPress={() => remove_note($, n.id)} />
                </Box>
              </Box>
            ))}
          {!shut_sections.includes('notes') && (
            <Box flexDirection="row" gap={1} alignItems="center">
              <Box width={14} flexShrink={0}>
                <Select
                  key="note-kind"
                  value={await read($, noteKind)}
                  options={[
                    { value: 'note', label: 'Note' },
                    { value: 'decision', label: 'Decision' },
                  ]}
                  onSelect={value => update($, noteKind, () => value as NoteKind)}
                />
              </Box>
              <Box flexGrow={1} minWidth={0}>
                <Input key="note-input" placeholder="Add a note" submitLabel="add" onSubmit={text => add_note($, text)} />
              </Box>
            </Box>
          )}
        </Box>
        {CAPS.usageBars && (
          <Box key="card-usage" flexDirection="column" gap={1} borderStyle="round" borderColor={HALON.border} backgroundColor={HALON.card} paddingX={2} paddingY={1}>
            <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={2} flexWrap="wrap">
              {heading('usage', 'Usage')}
              <Box width={18}>
                <Select
                  key="usage-threshold"
                  label="Ask at "
                  value={String(limit)}
                  options={[50, 70, 80, 90, 95].map(p => ({ value: String(p), label: `${p}%` }))}
                  onSelect={value => update($, threshold, () => Number(value))}
                />
              </Box>
            </Box>
            {!shut_sections.includes('usage') && windows.length === 0 && (
              <Text dimColor>No usage reading yet; it arrives with the next response.</Text>
            )}
            {!shut_sections.includes('usage') &&
              windows.map(w => (
                <Box key={`usage-${w.kind}`} flexDirection="row" gap={2} alignItems="flex-end">
                  <Box flexGrow={1} minWidth={0}>
                    <Progress
                      label={usage_label(w.kind)}
                      value={Math.min(w.percentUsed, 100)}
                      max={100}
                      valueText={`${w.percentUsed}%`}
                      color={w.percentUsed >= limit ? 'error' : w.percentUsed >= limit - 20 ? 'warning' : 'success'}
                    />
                  </Box>
                  <Box width={18} flexShrink={0}>
                    <Text dimColor>{until(w.resetsAt, now)}</Text>
                  </Box>
                </Box>
              ))}
          </Box>
        )}
        {CAPS.sessionIds && sessionId !== '' && (
          <Box key="card-session" flexDirection="column" gap={1} borderStyle="round" borderColor={HALON.border} backgroundColor={HALON.card} paddingX={2} paddingY={1}>
            {heading('session', 'Session')}
            {!shut_sections.includes('session') && (
              <Box flexDirection="column" gap={1}>
                <Box key="session-id-row" flexDirection="row" alignItems="center" justifyContent="space-between" gap={2}>
                  <Box flexDirection="row" gap={1} flexShrink={1} minWidth={0}>
                    <Text dimColor>Session ID</Text>
                    <Text mono wrap="truncate-end">{sessionId}</Text>
                  </Box>
                  <Box flexShrink={0}>
                    <Button key="copy-session-id" variant="secondary" label="Copy" onPress={() => copy_text($, sessionId, 'session ID')} />
                  </Box>
                </Box>
                {peer.name !== '' && (
                  <Box key="peer-name-row" flexDirection="row" alignItems="center" justifyContent="space-between" gap={2}>
                    <Box flexDirection="row" gap={1} flexShrink={1} minWidth={0}>
                      <Text dimColor>Peer name</Text>
                      <Text mono wrap="truncate-end">{peer.name}</Text>
                    </Box>
                    <Box flexShrink={0}>
                      <Button key="copy-peer-name" variant="secondary" label="Copy" onPress={() => copy_text($, peer.name, 'peer name')} />
                    </Box>
                  </Box>
                )}
                {peer.address !== '' && (
                  <Box key="peer-address-row" flexDirection="row" alignItems="center" justifyContent="space-between" gap={2}>
                    <Box flexDirection="row" gap={1} flexShrink={1} minWidth={0}>
                      <Text dimColor>Peer address</Text>
                      <Text mono wrap="truncate-end">{peer.address}</Text>
                    </Box>
                    <Box flexShrink={0}>
                      <Button key="copy-peer-address" variant="secondary" label="Copy" onPress={() => copy_text($, peer.address, 'peer address')} />
                    </Box>
                  </Box>
                )}
              </Box>
            )}
          </Box>
        )}
        <Text dimColor size="caption">Click an id to reference it, a title for its details, ▾ to fold its children.</Text>
      </Box>
    )
  })

  if (CAPS.gitToolHooks) {
    on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
      const ran = await next(e)

      if (ran.deny === undefined && /\b(git|gh)\b/.test(e.command)) {
        const out = ran.result as { stdout?: string; stderr?: string } | undefined
        const output = `${out?.stdout ?? ''}\n${out?.stderr ?? ''}\n${ran.text ?? ''}`
        const home = await home_of($)
        const cwd = await $.session.cwd().catch(() => '/')
        const steps = steps_of(e.command, cwd, home)
        const facts = await facts_of($, steps, home)
        const hasFailed = ran.isError === true
        const before = await read($, tasks)
        const after = track(before, steps, output, facts, hasFailed)

        if (JSON.stringify(after) !== JSON.stringify(before)) {
          await write_tasks($, s => track(s, steps, output, facts, hasFailed))
        }
      }

      return ran
    })
  }
}

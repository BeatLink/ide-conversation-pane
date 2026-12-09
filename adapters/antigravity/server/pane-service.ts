import {
  ANTIGRAVITY_HOST,
  RESUME_PROMPT,
  SYNC_PROMPT,
  apply,
  auto_fold_ids,
  branches,
  cancel_delete,
  closed_at,
  confirm_delete,
  delete_session,
  emptySaved,
  finalize_rules,
  is_finished,
  list_session_ids,
  load_session,
  pane_text,
  pause_prompt,
  save_session,
  tree_of,
} from '../../../core/index.ts'
import type { HostCapabilities, ItemStatus, NoteKind, Op, Saved } from '../../../core/index.ts'
import type { FileStore } from './file-store.ts'

export type SessionSummary = {
  id: string
  title: string
  updatedAt: number
  workspace?: string
  itemCount: number
  openDecisions: number
}

export type PaneSnapshot = {
  sessionId: string
  saved: Saved
  sessions: SessionSummary[]
  capabilities: HostCapabilities
  agentName: string
  syncPrompt: string
  finalizeRules: string
}

export type PaneAction =
  | { type: 'toggle_expand'; id: string }
  | { type: 'toggle_fold'; id: string }
  | { type: 'fold_all' }
  | { type: 'expand_open' }
  | { type: 'set_show_done'; value: boolean }
  | { type: 'set_auto_close'; value: boolean }
  | { type: 'set_auto_compact'; value: boolean }
  | { type: 'set_compact_depth'; depth: number }
  | { type: 'dismiss_compact_due' }
  | { type: 'set_lean_mode'; value: boolean }
  | { type: 'set_resume_at'; resumeAt: number; pauseAgent?: boolean }
  | { type: 'clear_resume' }
  | { type: 'trigger_resume' }
  | { type: 'toggle_section'; section: string }
  | { type: 'set_note_kind'; kind: NoteKind }
  | { type: 'add_task'; title: string }
  | { type: 'run_task'; id: string }
  | { type: 'mark_status'; id: string; status: ItemStatus }
  | { type: 'answer'; id: string; text: string }
  | { type: 'add_note'; text: string; kind?: NoteKind }
  | { type: 'remove_note'; id: string }
  | { type: 'confirm_delete' }
  | { type: 'cancel_delete' }
  | { type: 'delete_conversation' }

export type HostDeleter = (sessionId: string) => Promise<boolean>

export async function deleteAntigravityConversation(sessionId: string): Promise<boolean> {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN
  if (!addr || !csrf || sessionId === '' || sessionId === 'default') {
    return false
  }
  try {
    const res = await fetch(`http://${addr}/product.v1.ConversationService/DeleteConversation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrf,
      },
      body: JSON.stringify({ conversationId: sessionId }),
    })
    return res.ok
  } catch {
    return false
  }
}

function flip(list: string[], id: string): string[] {
  return list.includes(id) ? list.filter(x => x !== id) : [...list, id]
}

function deriveTitle(saved: Saved, id: string): string {
  if (saved.title && saved.title.trim() !== '') return saved.title
  const firstRoot = saved.tasks.items.find(i => i.parent === null)
  return firstRoot ? firstRoot.title : id
}

export class PaneService {
  private readonly store: FileStore
  private readonly deleteHostConversation: HostDeleter

  constructor(store: FileStore, deleteHostConversation: HostDeleter = deleteAntigravityConversation) {
    this.store = store
    this.deleteHostConversation = deleteHostConversation
  }

  async resolveSessionId(explicit?: string): Promise<string> {
    if (explicit && explicit.trim() !== '') {
      return explicit.trim()
    }
    const active = await this.store.getActiveSession()
    if (active?.sessionId) {
      return active.sessionId
    }
    const ids = await list_session_ids(this.store)
    return ids[ids.length - 1] ?? 'default'
  }

  async loadOrInit(sessionId: string): Promise<Saved> {
    const existing = await load_session(this.store, sessionId)
    if (existing) {
      return {
        ...emptySaved(),
        ...existing,
        folded: existing.folded ?? [],
        shutSections: existing.shutSections ?? [],
        autoClose: existing.autoClose ?? true,
        autoCompact: existing.autoCompact ?? false,
        compactDepth: existing.compactDepth ?? 1,
        compactDue: existing.compactDue ?? false,
        leanMode: existing.leanMode ?? false,
        resumeAt: existing.resumeAt ?? 0,
        noteKind: existing.noteKind ?? 'note',
      }
    }
    return emptySaved()
  }

  async listSummaries(): Promise<SessionSummary[]> {
    const ids = await list_session_ids(this.store)
    const summaries: SessionSummary[] = []
    for (const id of [...ids].reverse()) {
      const saved = await load_session(this.store, id)
      if (!saved) continue
      summaries.push({
        id,
        title: deriveTitle(saved, id),
        updatedAt: saved.updatedAt ?? 0,
        ...(saved.workspace ? { workspace: saved.workspace } : {}),
        itemCount: saved.tasks.items.length,
        openDecisions: saved.tasks.items.filter(i => i.kind === 'decision' && i.status === 'waiting').length,
      })
    }
    return summaries
  }

  async snapshot(explicitSessionId?: string): Promise<PaneSnapshot> {
    const sessionId = await this.resolveSessionId(explicitSessionId)
    const saved = await this.loadOrInit(sessionId)
    const sessions = await this.listSummaries()
    return {
      sessionId,
      saved,
      sessions,
      capabilities: ANTIGRAVITY_HOST.capabilities,
      agentName: ANTIGRAVITY_HOST.agentName,
      syncPrompt: SYNC_PROMPT,
      finalizeRules: finalize_rules(ANTIGRAVITY_HOST),
    }
  }

  async runTasksOps(ops: Op[], explicitSessionId?: string): Promise<{ text: string; snapshot: PaneSnapshot }> {
    const sessionId = await this.resolveSessionId(explicitSessionId)
    const current = await this.loadOrInit(sessionId)
    const beforeItems = current.tasks.items
    const applied = apply(current.tasks, ops, ANTIGRAVITY_HOST.defaultAuthor)
    const nextFolded = auto_fold_ids(
      beforeItems,
      applied.state.items,
      current.folded ?? [],
      current.autoClose ?? true,
    )

    const compactDue =
      (current.compactDue ?? false) ||
      ((current.autoCompact ?? false) &&
        closed_at(beforeItems, applied.state.items, current.compactDepth ?? 1).length > 0)

    const updated: Saved = {
      ...current,
      tasks: applied.state,
      folded: nextFolded,
      compactDue,
      updatedAt: Date.now(),
    }

    if (ops.length > 0 || (await load_session(this.store, sessionId)) !== undefined) {
      await save_session(this.store, sessionId, updated)
    }

    const pending = await this.store.drainPending(sessionId)
    const sections = [
      ...applied.lines,
      ...(pending.length > 0 ? ['', 'Recent pane updates:', ...pending] : []),
      '',
      ...pane_text(updated.tasks),
    ]
    const snap = await this.snapshot(sessionId)
    return { text: sections.join('\n').trim(), snapshot: snap }
  }

  async mutate(
    action: PaneAction,
    explicitSessionId?: string,
  ): Promise<{ snapshot: PaneSnapshot; messageToSend?: string; deletedHostConversation?: boolean }> {
    const sessionId = await this.resolveSessionId(explicitSessionId)

    if (action.type === 'delete_conversation') {
      await delete_session(this.store, sessionId)
      await this.store.clearPending(sessionId)
      await this.store.clearActiveSessionIf(sessionId)
      const deletedHostConversation = await this.deleteHostConversation(sessionId)
      return {
        snapshot: await this.snapshot(),
        deletedHostConversation,
      }
    }

    const current = await this.loadOrInit(sessionId)
    const beforeItems = current.tasks.items
    let next: Saved = { ...current }
    let messageToSend: string | undefined

    switch (action.type) {
      case 'toggle_expand': {
        next.expanded = flip(current.expanded, action.id)
        break
      }
      case 'toggle_fold': {
        next.folded = flip(current.folded ?? [], action.id)
        break
      }
      case 'fold_all': {
        const tree = tree_of(current.tasks.items)
        const parents = tree.filter(n => n.children.length > 0).map(n => n.id)
        const shut = new Set(current.folded ?? [])
        const isAllFolded = parents.length > 0 && parents.every(id => shut.has(id))
        next.folded = isAllFolded ? [] : parents
        break
      }
      case 'expand_open': {
        const tree = tree_of(current.tasks.items)
        next.folded = branches(tree).filter(is_finished).map(n => n.id)
        break
      }
      case 'set_show_done': {
        next.showDone = action.value
        break
      }
      case 'set_auto_close': {
        next.autoClose = action.value
        break
      }
      case 'set_auto_compact': {
        next.autoCompact = action.value
        if (!action.value) next.compactDue = false
        break
      }
      case 'set_compact_depth': {
        next.compactDepth = Math.max(0, Math.min(3, Math.floor(action.depth)))
        break
      }
      case 'dismiss_compact_due': {
        next.compactDue = false
        break
      }
      case 'set_lean_mode': {
        next.leanMode = action.value
        await this.store.pushPending(
          sessionId,
          action.value
            ? 'The person turned Lean mode ON in the conversation pane.'
            : 'The person turned Lean mode OFF in the conversation pane.',
        )
        break
      }
      case 'set_resume_at': {
        next.resumeAt = action.resumeAt > 0 ? action.resumeAt : 0
        if (next.resumeAt > 0 && action.pauseAgent) {
          messageToSend = pause_prompt(next.resumeAt)
        }
        break
      }
      case 'clear_resume': {
        next.resumeAt = 0
        break
      }
      case 'trigger_resume': {
        next.resumeAt = 0
        messageToSend = RESUME_PROMPT
        break
      }
      case 'toggle_section': {
        next.shutSections = flip(current.shutSections ?? [], action.section)
        break
      }
      case 'set_note_kind': {
        next.noteKind = action.kind
        break
      }
      case 'add_task': {
        const title = action.title.trim()
        if (title !== '') {
          const applied = apply(current.tasks, [{ op: 'add', title }], ANTIGRAVITY_HOST.defaultAuthor)
          const id = applied.lines[0]?.replace('added ', '') ?? ''
          next.tasks = applied.state
          messageToSend = `${id} (${title}): new task added in the conversation pane.`
        }
        break
      }
      case 'run_task': {
        const item = current.tasks.items.find(i => i.id === action.id)
        if (item) {
          const applied = apply(current.tasks, [{ op: 'update', id: item.id, status: 'active' }], ANTIGRAVITY_HOST.defaultAuthor)
          next.tasks = applied.state
          messageToSend = `${item.id} (${item.title}): start working on this task now.`
        }
        break
      }
      case 'mark_status': {
        const item = current.tasks.items.find(i => i.id === action.id)
        if (item) {
          const applied = apply(
            current.tasks,
            [{ op: 'update', id: action.id, status: action.status }],
            ANTIGRAVITY_HOST.defaultAuthor,
          )
          next.tasks = applied.state
          await this.store.pushPending(
            sessionId,
            `The person marked ${item.id} (${item.title}) ${action.status} in the conversation pane.`,
          )
        }
        break
      }
      case 'answer': {
        const item = current.tasks.items.find(i => i.id === action.id)
        const reply = action.text.trim()
        if (item && reply !== '') {
          const ops: Op[] = []
          if (item.kind === 'decision') {
            ops.push({ op: 'update', id: item.id, status: 'done', note: reply })
          }
          ops.push({ op: 'update', id: item.id, comment: reply, by: 'person' })
          const applied = apply(current.tasks, ops, ANTIGRAVITY_HOST.defaultAuthor)
          next.tasks = applied.state
          messageToSend = `${item.id} (${item.title}): ${reply}`
        }
        break
      }
      case 'add_note': {
        const body = action.text.trim()
        if (body !== '') {
          const kind = action.kind ?? current.noteKind ?? 'note'
          const applied = apply(current.tasks, [{ op: 'note', text: body, kind }], ANTIGRAVITY_HOST.defaultAuthor)
          const id = applied.lines[0]?.replace('added ', '') ?? ''
          next.tasks = applied.state
          await this.store.pushPending(
            sessionId,
            `The person added ${kind} ${id} in the conversation pane: ${body}`,
          )
        }
        break
      }
      case 'confirm_delete': {
        const done = confirm_delete(current.tasks)
        next.tasks = done.state
        const gone = new Set(done.deleted.map(i => i.id))
        next.expanded = (current.expanded ?? []).filter(id => !gone.has(id))
        next.folded = (current.folded ?? []).filter(id => !gone.has(id))
        if (gone.size > 0) {
          await this.store.pushPending(
            sessionId,
            `The person confirmed deleting ${[...gone].join(', ')} from the conversation pane; they are gone.`,
          )
        }
        break
      }
      case 'cancel_delete': {
        const done = cancel_delete(current.tasks)
        next.tasks = done.state
        if (done.kept.length > 0) {
          await this.store.pushPending(
            sessionId,
            `The person declined deleting ${done.kept.join(', ')}; they stay in the conversation pane.`,
          )
        }
        break
      }
      case 'remove_note': {
        const applied = apply(current.tasks, [{ op: 'remove', id: action.id }], ANTIGRAVITY_HOST.defaultAuthor)
        next.tasks = applied.state
        await this.store.pushPending(
          sessionId,
          `The person removed note ${action.id} from the conversation pane.`,
        )
        break
      }
    }

    if (next.tasks !== current.tasks) {
      next.folded = auto_fold_ids(beforeItems, next.tasks.items, next.folded ?? [], next.autoClose ?? true)
      if ((next.autoCompact ?? false) && closed_at(beforeItems, next.tasks.items, next.compactDepth ?? 1).length > 0) {
        next.compactDue = true
      }
    }
    next.updatedAt = Date.now()
    await save_session(this.store, sessionId, next)

    return {
      snapshot: await this.snapshot(sessionId),
      ...(messageToSend ? { messageToSend } : {}),
    }
  }
}

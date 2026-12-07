import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps'

import {
  DECISION_ICON,
  ICON,
  awaits_decision,
  count,
  descendants,
  explanation_paragraphs,
  is_closed,
  is_finished,
  short,
  tree_of,
} from '../../../core/index.ts'
import type { Item, Node, NoteKind } from '../../../core/index.ts'
import type { PaneAction, PaneSnapshot } from '../server/pane-service.ts'

const app = new App({ name: 'Conversation', version: '0.22.0' }, {})

let snapshot: PaneSnapshot | null = null
let busy = false
let askDelete = false
let toastText = ''
let toastTimer: number | undefined
let canMessage = false
let canUpdateContext = false

function showToast(text: string): void {
  toastText = text
  if (toastTimer !== undefined) window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    toastText = ''
    render()
  }, 2200)
  render()
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | boolean | undefined> = {},
  ...children: Array<HTMLElement | string | null | undefined | false>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue
    if (k === 'className') node.className = String(v)
    else if (v === true) node.setAttribute(k, '')
    else node.setAttribute(k, String(v))
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue
    node.append(typeof child === 'string' ? document.createTextNode(child) : child)
  }
  return node
}

async function sendChatMessage(text: string): Promise<void> {
  if (!canMessage) return
  try {
    await app.sendMessage({
      role: 'user',
      content: [{ type: 'text', text }],
    })
  } catch (err) {
    showToast(`Could not send message: ${err instanceof Error ? err.message : String(err)}`)
  }
}

async function referenceInPrompt(id: string, label: string): Promise<void> {
  const ref = `${id} (${label})`
  let copied = false
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(`${ref} `)
      copied = true
    }
  } catch {
    // clipboard may be blocked in sandboxed iframe
  }

  if (canUpdateContext) {
    try {
      await app.updateModelContext({
        content: [{ type: 'text', text: `Referenced item from Conversation pane: ${ref}` }],
      })
      showToast(`Attached ${id} to next message`)
      return
    } catch {
      // fall through to clipboard toast
    }
  }

  showToast(copied ? `Copied ${id}` : ref)
}

async function mutate(action: PaneAction, sessionOverride?: string): Promise<void> {
  if (!snapshot) return
  busy = true
  try {
    const res = await app.callServerTool({
      name: 'pane_mutate',
      arguments: {
        sessionId: sessionOverride ?? snapshot.sessionId,
        action,
      },
    })
    const data = res.structuredContent as
      | { snapshot?: PaneSnapshot; messageToSend?: string; deletedHostConversation?: boolean }
      | undefined
    if (data?.snapshot) {
      snapshot = data.snapshot
    }
    if (action.type === 'delete_conversation') {
      askDelete = false
      showToast(data?.deletedHostConversation ? 'Deleted conversation' : 'Removed from pane')
    } else {
      render()
    }
    if (data?.messageToSend && canMessage) {
      await sendChatMessage(data.messageToSend)
    }
  } catch (err) {
    showToast(`Update failed: ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    busy = false
  }
}

async function refresh(sessionId?: string): Promise<void> {
  if (busy) return
  try {
    const res = await app.callServerTool({
      name: 'pane_state',
      arguments: sessionId ? { sessionId } : snapshot?.sessionId ? { sessionId: snapshot.sessionId } : {},
    })
    const data = res.structuredContent as PaneSnapshot | undefined
    if (data && data.saved) {
      snapshot = data
      render()
    }
  } catch {
    // ignore background refresh failures
  }
}

function makeReplyBox(item: Item): HTMLElement {
  const wrap = el('div', { className: 'detail-reply' })
  if (item.options.length > 0) {
    const opts = el('div', { className: 'options-row' })
    item.options.forEach((option, idx) => {
      const btn = el('button', { className: idx === 0 ? 'btn btn-primary' : 'btn', type: 'button' }, option)
      btn.onclick = () => void mutate({ type: 'answer', id: item.id, text: option })
      opts.append(btn)
    })
    wrap.append(opts)
  }

  const form = el('form', { className: 'inline-form' })
  const input = el('input', {
    type: 'text',
    placeholder: item.kind === 'decision' ? 'Or answer in your own words' : `Comment on ${item.id}`,
  })
  const sendBtn = el('button', { className: 'btn', type: 'submit' }, 'Send')
  form.onsubmit = ev => {
    ev.preventDefault()
    const value = input.value.trim()
    if (!value) return
    input.value = ''
    void mutate({ type: 'answer', id: item.id, text: value })
  }
  form.append(input, sendBtn)
  wrap.append(form)
  return wrap
}

function makeProse(item: Item): HTMLElement | null {
  const paras = explanation_paragraphs(item)
  if (paras.length === 0) return null
  const box = el('div', { className: 'prose' })
  for (const p of paras) {
    box.append(el('p', {}, p))
  }
  return box
}

function renderTreeRows(
  container: HTMLElement,
  nodes: Node[],
  lasts: boolean[],
  openSet: Set<string>,
  shutSet: Set<string>,
  showAll: boolean,
  agentName: string,
): void {
  const shown = showAll ? nodes : nodes.filter(n => !is_finished(n))
  const hidden = nodes.length - shown.length
  const lead = lasts.map(l => (l ? '   ' : '│  ')).join('')

  shown.forEach((n, idx) => {
    const isLast = idx === shown.length - 1 && hidden === 0
    const guide = lead + (lasts.length === 0 ? '' : isLast ? '└─ ' : '├─ ')
    const bodyLead = lead + (lasts.length === 0 ? '' : isLast ? '   ' : '│  ')
    const isOpen = openSet.has(n.id)
    const isDecision = n.kind === 'decision' && n.status === 'waiting'

    const row = el('div', { className: 'tree-row' })
    if (guide) row.append(el('span', { className: 'guide' }, guide))

    const foldSlot = el('span', { className: 'fold-slot' })
    if (n.children.length > 0) {
      const foldBtn = el('button', { className: 'btn btn-plain', type: 'button', title: 'Fold children' }, shutSet.has(n.id) ? '▸' : '▾')
      foldBtn.onclick = () => void mutate({ type: 'toggle_fold', id: n.id })
      foldSlot.append(foldBtn)
    }
    row.append(foldSlot)

    row.append(
      el('span', { className: `status-icon status-${n.status}` }, isDecision ? DECISION_ICON : ICON[n.status]),
    )

    const refBtn = el('button', { className: 'btn btn-plain ref-id', type: 'button', title: 'Reference item' }, n.id)
    refBtn.onclick = () => void referenceInPrompt(n.id, n.title)
    row.append(refBtn)

    const titleClasses = ['btn', 'btn-plain', 'row-title']
    if (lasts.length === 0) titleClasses.push('root')
    if (n.status === 'dropped') titleClasses.push('dropped-title')
    else if (is_closed(n.status)) titleClasses.push('closed-title')
    else if (awaits_decision(n)) titleClasses.push('waiting-title')
    else titleClasses.push('open-title')

    const titleBtn = el('button', { className: titleClasses.join(' '), type: 'button', title: n.title }, short(n.title))
    titleBtn.onclick = () => void mutate({ type: 'toggle_expand', id: n.id })
    row.append(titleBtn)

    if (shutSet.has(n.id)) {
      row.append(el('span', { className: 'desc-count' }, `+${descendants(n)}`))
    }

    if (n.note !== '') {
      row.append(
        el(
          'span',
          { className: n.status === 'waiting' ? 'row-note waiting' : 'row-note', title: n.note },
          n.note,
        ),
      )
    }

    if (n.kind === 'task' && !is_closed(n.status)) {
      const actions = el('span', { className: 'row-actions' })
      if (canMessage) {
        const runBtn = el('button', { className: 'btn btn-plain', type: 'button', title: 'Start working on this task' }, '▶')
        runBtn.onclick = () => void mutate({ type: 'run_task', id: n.id })
        actions.append(runBtn)
      }
      const doneBtn = el('button', { className: 'btn btn-plain', type: 'button', title: 'Mark done' }, '✓')
      doneBtn.onclick = () => void mutate({ type: 'mark_status', id: n.id, status: 'done' })
      const dropBtn = el('button', { className: 'btn btn-plain', type: 'button', title: 'Drop task' }, '✕')
      dropBtn.onclick = () => void mutate({ type: 'mark_status', id: n.id, status: 'dropped' })
      actions.append(doneBtn, dropBtn)
      row.append(actions)
    }

    container.append(row)

    if (isOpen) {
      const detailRow = el('div', { className: 'detail-row' })
      detailRow.append(el('span', { className: 'guide' }, `${bodyLead}    `))
      const detailBody = el('div', { className: 'detail-body' })
      detailBody.append(el('div', { className: 'detail-title' }, n.title))
      if (n.description !== '' || n.explanation === undefined) {
        detailBody.append(
          el(
            'div',
            { className: n.description === '' ? 'muted' : undefined },
            n.description === '' ? 'No description yet.' : n.description,
          ),
        )
      }
      const prose = makeProse(n)
      if (prose) detailBody.append(prose)

      if ((n.comments ?? []).length > 0) {
        const comments = el('div', { className: 'comments' })
        for (const c of n.comments ?? []) {
          comments.append(
            el(
              'div',
              { className: 'comment-line' },
              el(
                'span',
                { className: c.by === 'person' ? 'comment-author-person' : 'comment-author-agent' },
                `${c.by === 'person' ? 'You' : c.by === 'claude' ? 'Claude' : agentName}: `,
              ),
              c.text,
            ),
          )
        }
        detailBody.append(comments)
      }

      if (!is_closed(n.status) && canMessage) {
        detailBody.append(makeReplyBox(n))
      }

      detailRow.append(detailBody)
      container.append(detailRow)
    }

    if (!shutSet.has(n.id)) {
      renderTreeRows(container, n.children, [...lasts, isLast], openSet, shutSet, showAll, agentName)
    }

    if (hidden > 0 && idx === shown.length - 1) {
      const hiddenRow = el('div', { className: 'tree-row muted' })
      hiddenRow.append(
        el('span', { className: 'guide' }, lead + (lasts.length === 0 ? '' : '└─ ')),
        el('span', {}, `✓ ${hidden} done`),
      )
      container.append(hiddenRow)
    }
  })
}

function render(): void {
  const root = document.getElementById('root')
  if (!root) return
  root.innerHTML = ''

  if (!snapshot) {
    root.append(el('div', { className: 'pane' }, el('div', { className: 'card muted' }, 'Loading Conversation pane…')))
    return
  }

  const current = snapshot
  const { saved, sessions, agentName } = current
  const tree = tree_of(saved.tasks.items)
  const openSet = new Set(saved.expanded)
  const shutSet = new Set(saved.folded ?? [])
  const shutSections = new Set(saved.shutSections ?? [])
  const showAll = saved.showDone
  const autoCloseOn = saved.autoClose ?? true

  const parents = tree.filter(n => n.children.length > 0).map(n => n.id)
  const isAllFolded = parents.length > 0 && parents.every(id => shutSet.has(id))

  const pane = el('div', { className: 'pane' })

  // Top toolbar
  const toolbar = el('div', { className: 'toolbar' })
  if (canMessage) {
    const syncBtn = el('button', { className: 'btn', type: 'button' }, 'Sync tasks')
    syncBtn.onclick = () => void sendChatMessage(current.syncPrompt)
    const finalizeBtn = el('button', { className: 'btn btn-primary', type: 'button' }, 'Finalize')
    finalizeBtn.onclick = () =>
      void sendChatMessage(`${current.finalizeRules}\n\nFinalize this conversation now.`)
    toolbar.append(syncBtn, finalizeBtn)
  }

  if (current.capabilities.deleteConversation) {
    if (askDelete) {
      const confirmGroup = el('div', { className: 'confirm-group' })
      confirmGroup.append(el('span', { className: 'danger-text' }, 'Delete this conversation?'))
      const yesBtn = el('button', { className: 'btn btn-danger', type: 'button' }, 'Delete')
      yesBtn.onclick = () => void mutate({ type: 'delete_conversation' })
      const noBtn = el('button', { className: 'btn btn-plain', type: 'button' }, 'Cancel')
      noBtn.onclick = () => {
        askDelete = false
        render()
      }
      confirmGroup.append(yesBtn, noBtn)
      toolbar.append(confirmGroup)
    } else {
      const delBtn = el('button', { className: 'btn', type: 'button' }, 'Delete')
      delBtn.onclick = () => {
        askDelete = true
        render()
      }
      toolbar.append(delBtn)
    }
  }

  toolbar.append(el('span', { className: 'toolbar-spacer' }))

  if (sessions.length > 1 || !canMessage) {
    const select = el('select', { className: 'session-select', title: 'Select conversation' })
    const hasCurrent = sessions.some(s => s.id === current.sessionId)
    if (!hasCurrent) {
      select.append(el('option', { value: current.sessionId, selected: true }, current.sessionId))
    }
    for (const s of sessions) {
      const label = `${short(s.title, 36)} (${s.itemCount})`
      select.append(el('option', { value: s.id, selected: s.id === current.sessionId }, label))
    }
    select.onchange = () => {
      askDelete = false
      void refresh(select.value)
    }
    toolbar.append(select)
  }

  const refreshBtn = el('button', { className: 'btn btn-plain', type: 'button', title: 'Refresh' }, '↻')
  refreshBtn.onclick = () => void refresh(current.sessionId)
  toolbar.append(refreshBtn)
  pane.append(toolbar)

  // Task tree card
  const tasksCard = el('div', { className: 'card' })
  const header = el('div', { className: 'card-header' })
  const stats = el(
    'div',
    { className: 'stats' },
    el('span', { className: 'stat-active' }, `● ${count(tree, 'active')} active`),
    el('span', { className: 'stat-waiting' }, `◐ ${count(tree, 'waiting')} waiting`),
    el('span', { className: 'stat-open' }, `○ ${count(tree, 'open')} open`),
    el('span', { className: 'stat-done' }, `✓ ${count(tree, 'done')} done`),
  )

  const controls = el('div', { className: 'controls' })
  const autoCloseBtn = el(
    'button',
    { className: 'btn btn-plain', type: 'button' },
    autoCloseOn ? 'Auto-close: on' : 'Auto-close: off',
  )
  autoCloseBtn.onclick = () => void mutate({ type: 'set_auto_close', value: !autoCloseOn })

  const foldAllBtn = el(
    'button',
    { className: 'btn btn-plain', type: 'button' },
    isAllFolded ? 'Expand all' : 'Collapse all',
  )
  foldAllBtn.onclick = () => void mutate({ type: 'fold_all' })

  const expandOpenBtn = el('button', { className: 'btn btn-plain', type: 'button' }, 'Expand open')
  expandOpenBtn.onclick = () => void mutate({ type: 'expand_open' })

  const toggleDoneBtn = el(
    'button',
    { className: 'btn btn-plain', type: 'button' },
    showAll ? 'Hide done' : 'Show done',
  )
  toggleDoneBtn.onclick = () => void mutate({ type: 'set_show_done', value: !showAll })

  controls.append(autoCloseBtn, foldAllBtn, expandOpenBtn, toggleDoneBtn)
  header.append(stats, controls)
  tasksCard.append(header)

  if (tree.length === 0) {
    tasksCard.append(
      el('div', { className: 'muted' }, `No tasks yet; ${agentName} adds them as the conversation goes.`),
    )
  } else {
    const treeEl = el('div', { className: 'tree' })
    renderTreeRows(treeEl, tree, [], openSet, shutSet, showAll, agentName)
    tasksCard.append(treeEl)
  }

  const newTaskForm = el('form', { className: 'inline-form' })
  const newTaskInput = el('input', { type: 'text', placeholder: 'New task' })
  const newTaskBtn = el('button', { className: 'btn', type: 'submit' }, 'Add')
  newTaskForm.onsubmit = ev => {
    ev.preventDefault()
    const title = newTaskInput.value.trim()
    if (!title) return
    newTaskInput.value = ''
    void mutate({ type: 'add_task', title })
  }
  newTaskForm.append(newTaskInput, newTaskBtn)
  tasksCard.append(newTaskForm)
  pane.append(tasksCard)

  // Open decisions card
  const decisions = saved.tasks.items.filter(i => i.kind === 'decision' && i.status === 'waiting')
  if (decisions.length > 0) {
    const decCard = el('div', { className: 'card card-warning' })
    decCard.append(el('div', { className: 'warning-heading' }, 'Open decisions'))
    for (const d of decisions) {
      const block = el('div', { className: 'decision-block' })
      block.append(el('div', {}, el('span', { className: 'ref-id' }, `${d.id} `), el('strong', {}, d.title)))
      if (d.description !== '') {
        block.append(el('div', { className: 'muted' }, d.description))
      }
      const prose = makeProse(d)
      if (prose) block.append(prose)
      if (canMessage) {
        block.append(makeReplyBox(d))
      }
      decCard.append(block)
    }
    pane.append(decCard)
  }

  // Notes card
  const notes = saved.tasks.notes ?? []
  const notesClosed = shutSections.has('notes')
  const notesCard = el('div', { className: 'card' })
  const notesHeading = el(
    'button',
    { className: 'btn btn-plain section-heading', type: 'button', style: 'align-self: flex-start;' },
    `${notesClosed ? '▸' : '▾'} Notes${notes.length > 0 ? ` (${notes.length})` : ''}`,
  )
  notesHeading.onclick = () => void mutate({ type: 'toggle_section', section: 'notes' })
  notesCard.append(notesHeading)

  if (!notesClosed) {
    if (notes.length === 0) {
      notesCard.append(el('div', { className: 'muted' }, 'No notes yet.'))
    } else {
      for (const n of notes) {
        const noteRow = el('div', { className: 'note-row' })
        noteRow.append(
          el('span', { className: `note-bullet ${n.kind}` }, n.kind === 'decision' ? '◆' : '•'),
        )
        const refBtn = el('button', { className: 'btn btn-plain ref-id', type: 'button' }, n.id)
        refBtn.onclick = () => void referenceInPrompt(n.id, n.text.slice(0, 40))
        noteRow.append(refBtn, el('span', { className: 'note-text' }, n.text))
        const delBtn = el('button', { className: 'btn btn-plain', type: 'button', title: 'Remove note' }, '✕')
        delBtn.onclick = () => void mutate({ type: 'remove_note', id: n.id })
        noteRow.append(delBtn)
        notesCard.append(noteRow)
      }
    }

    const noteForm = el('form', { className: 'inline-form' })
    const kindSelect = el('select', {})
    const curKind: NoteKind = saved.noteKind ?? 'note'
    kindSelect.append(
      el('option', { value: 'note', selected: curKind === 'note' }, 'Note'),
      el('option', { value: 'decision', selected: curKind === 'decision' }, 'Decision'),
    )
    kindSelect.onchange = () => void mutate({ type: 'set_note_kind', kind: kindSelect.value as NoteKind })

    const noteInput = el('input', { type: 'text', placeholder: 'Add a note' })
    const noteAddBtn = el('button', { className: 'btn', type: 'submit' }, 'Add')
    noteForm.onsubmit = ev => {
      ev.preventDefault()
      const text = noteInput.value.trim()
      if (!text) return
      noteInput.value = ''
      void mutate({ type: 'add_note', text, kind: kindSelect.value as NoteKind })
    }
    noteForm.append(kindSelect, noteInput, noteAddBtn)
    notesCard.append(noteForm)
  }
  pane.append(notesCard)

  // Footer
  const footer = el(
    'div',
    { className: 'footer' },
    el('span', {}, 'Click an id to reference it, a title for its details, ▾ to fold its children.'),
    toastText ? el('span', { className: 'toast' }, toastText) : null,
  )
  pane.append(footer)

  root.append(pane)
}

// Register handlers BEFORE connecting so no notification is missed
app.ontoolinput = () => {
  if (!snapshot) render()
}

app.ontoolresult = result => {
  const data = result.structuredContent as PaneSnapshot | undefined
  if (data && data.saved) {
    snapshot = data
    render()
  }
}

app.ontoolcancelled = () => {
  render()
}

app.onhostcontextchanged = ctx => {
  if (ctx.theme) applyDocumentTheme(ctx.theme)
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables)
}

async function boot(): Promise<void> {
  render()
  await app.connect()

  const ctx = app.getHostContext()
  if (ctx?.theme) applyDocumentTheme(ctx.theme)
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables)

  const caps = app.getHostCapabilities() as Record<string, unknown> | undefined
  canMessage = Boolean(caps?.message)
  canUpdateContext = Boolean(caps?.updateModelContext)
  render()

  if (!snapshot) {
    await refresh()
  }

  window.addEventListener('focus', () => void refresh())
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void refresh()
  })
  window.setInterval(() => {
    if (document.visibilityState === 'visible') void refresh()
  }, 10_000)
}

void boot()

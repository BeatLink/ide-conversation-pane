import type { CommentAuthor, Item, ItemStatus, Node, Op, Tasks } from './types.ts'

export const ICON: Record<ItemStatus, string> = {
  active: '●',
  open: '○',
  waiting: '◐',
  done: '✓',
  dropped: '✕',
}

export const DECISION_ICON = '?'

export const TITLE_MAX = 64

export function short(title: string, max = TITLE_MAX): string {
  return title.length > max ? `${title.slice(0, max - 1).trimEnd()}…` : title
}

// a, b, ... z, aa, ab, ... for the nth top-level item
export function root_letters(n: number): string {
  let s = ''
  let k = n

  do {
    s = String.fromCharCode(97 + (k % 26)) + s
    k = Math.floor(k / 26) - 1
  } while (k >= 0)

  return s
}

export function root_of(items: Item[], id: string): string {
  let at = items.find(i => i.id === id)

  while (at !== undefined && at.parent !== null) {
    const parent = at.parent
    at = items.find(i => i.id === parent)
  }

  return at?.id ?? id
}

export function is_closed(status: ItemStatus): boolean {
  return status === 'done' || status === 'dropped'
}

// Applies ops in order; answers the new state and a line per op
export function apply(
  state: Tasks,
  ops: Op[],
  defaultAuthor: CommentAuthor = 'claude',
): { state: Tasks; lines: string[] } {
  let { items, roots, counters } = state
  let notes = state.notes ?? []
  let noteCount = state.noteCount ?? 0
  let staged = state.pendingDelete ?? []
  const lines: string[] = []

  for (const op of ops) {
    if (op.op === 'delete') {
      const asked = [...(op.ids ?? []), ...(op.id === undefined ? [] : [op.id])]
      const missing = asked.filter(id => !items.some(i => i.id === id))
      const found = asked.filter(id => items.some(i => i.id === id))
      const fresh = with_subtrees(items, found).filter(id => !staged.includes(id))

      if (missing.length > 0) lines.push(`skipped: no item ${missing.join(', ')}`)
      if (fresh.length === 0) {
        if (found.length > 0) lines.push(`already awaiting deletion: ${found.join(', ')}`)
        continue
      }

      staged = [...staged, ...fresh]
      lines.push(
        `asked the person to confirm deleting ${fresh.join(', ')}; nothing is removed until they press Delete in the pane, and their answer arrives as a message`,
      )
    } else if (op.op === 'note') {
      noteCount += 1
      notes = [...notes, { id: `n${noteCount}`, kind: op.kind ?? 'note', text: op.text }]
      lines.push(`added n${noteCount}`)
    } else if (op.op === 'remove') {
      if (!notes.some(n => n.id === op.id)) {
        lines.push(`skipped: no note ${op.id}; op delete removes tasks, once the person confirms`)
        continue
      }

      notes = notes.filter(n => n.id !== op.id)
      lines.push(`removed ${op.id}`)
    } else if (op.op === 'update' && notes.some(n => n.id === op.id)) {
      const text = op.note ?? op.title ?? op.description
      notes = notes.map(n => (n.id !== op.id ? n : { ...n, text: text ?? n.text }))
      lines.push(`updated ${op.id}`)
    } else if (op.op === 'add') {
      if (op.parent !== undefined && !items.some(i => i.id === op.parent)) {
        lines.push(`skipped "${op.title}": no item ${op.parent}`)
        continue
      }

      let id: string

      if (op.parent === undefined) {
        id = root_letters(roots)
        roots += 1
      } else {
        const root = root_of(items, op.parent)
        const n = (counters[root] ?? 0) + 1
        counters = { ...counters, [root]: n }
        id = `${root}${n}`
      }

      const kind = op.kind ?? (op.options !== undefined ? 'decision' : 'task')
      items = [
        ...items,
        {
          id,
          parent: op.parent ?? null,
          kind,
          title: op.title,
          description: op.description ?? '',
          status: op.status ?? (kind === 'decision' ? 'waiting' : 'open'),
          note: op.note ?? '',
          options: op.options ?? [],
          ...(op.explanation === undefined || op.explanation === '' ? {} : { explanation: op.explanation }),
          ...(op.ref === undefined ? {} : { ref: op.ref }),
        },
      ]
      lines.push(`added ${id}`)
    } else {
      if (!items.some(i => i.id === op.id)) {
        lines.push(`skipped: no item ${op.id}`)
        continue
      }

      items = items.map(i =>
        i.id !== op.id
          ? i
          : {
              ...i,
              title: op.title ?? i.title,
              description: op.description ?? i.description,
              status: op.status ?? i.status,
              note: op.note ?? i.note,
              options: op.options ?? i.options,
              ...(op.explanation === undefined ? {} : { explanation: op.explanation }),
              ...(op.comment === undefined
                ? {}
                : { comments: [...(i.comments ?? []), { by: op.by ?? defaultAuthor, text: op.comment }] }),
              parent: op.parent ?? i.parent,
            },
      )
      lines.push(`updated ${op.id}`)
    }
  }

  return {
    state: { items, roots, counters, notes, noteCount, ...(staged.length > 0 ? { pendingDelete: staged } : {}) },
    lines,
  }
}

// The ids given and every item under them, in tree order
export function with_subtrees(items: Item[], ids: string[]): string[] {
  const keep = new Set<string>()
  const add = (id: string): void => {
    keep.add(id)
    for (const c of items.filter(i => i.parent === id)) add(c.id)
  }
  for (const id of ids) if (items.some(i => i.id === id)) add(id)
  return items.filter(i => keep.has(i.id)).map(i => i.id)
}

// The person confirmed: removes the staged items and anything added under them since
export function confirm_delete(state: Tasks): { state: Tasks; deleted: Item[] } {
  const gone = new Set(with_subtrees(state.items, state.pendingDelete ?? []))
  const { pendingDelete: _staged, ...rest } = state
  return {
    state: { ...rest, items: state.items.filter(i => !gone.has(i.id)) },
    deleted: state.items.filter(i => gone.has(i.id)),
  }
}

// The person kept them: clears the request
export function cancel_delete(state: Tasks): { state: Tasks; kept: string[] } {
  const { pendingDelete, ...rest } = state
  return { state: rest, kept: (pendingDelete ?? []).filter(id => state.items.some(i => i.id === id)) }
}

// A parent that is not closed shows its busiest child's status, so a branch
// reads active while anything under it is
const RANK: Record<ItemStatus, number> = { active: 4, waiting: 3, open: 2, done: 1, dropped: 0 }

export function tree_of(items: Item[]): Node[] {
  const of = (parent: string | null): Node[] =>
    items
      .filter(i => i.parent === parent)
      .map(i => {
        const children = of(i.id)
        const busiest = children
          .map(c => c.status)
          .filter(st => !is_closed(st))
          .sort((a, b) => RANK[b] - RANK[a])[0]
        const status = is_closed(i.status) || busiest === undefined ? i.status : busiest

        return { ...i, status, children }
      })

  return of(null)
}

// The branches (items with children) that hold nothing open
export function finished_branches(items: Item[]): Set<string> {
  const closed = (id: string): boolean => {
    const item = items.find(i => i.id === id)
    return item !== undefined && is_closed(item.status) && items.filter(c => c.parent === id).every(c => closed(c.id))
  }

  return new Set(items.filter(i => items.some(c => c.parent === i.id) && closed(i.id)).map(i => i.id))
}

// Returns newly folded ids when auto-close is on
export function auto_fold_ids(beforeItems: Item[], afterItems: Item[], currentFolded: string[], enabled: boolean): string[] {
  if (!enabled) return currentFolded
  const before = finished_branches(beforeItems)
  const after = finished_branches(afterItems)
  const fresh = [...after].filter(id => !before.has(id))
  return fresh.length > 0 ? [...new Set([...currentFolded, ...fresh])] : currentFolded
}

// 1 for a top-level item, 2 for its child, and so on
export function depth_of(items: Item[], item: Item): number {
  let depth = 1
  for (let at: string | null | undefined = item.parent; at != null; at = items.find(i => i.id === at)?.parent) depth++
  return depth
}

// The tasks closed by a change at the depth auto-compact watches
export function closed_at(before: Item[], after: Item[], depth: number): Item[] {
  const was = new Set(before.filter(i => is_closed(i.status)).map(i => i.id))
  return after.filter(
    i => i.kind === 'task' && is_closed(i.status) && !was.has(i.id) && (depth === 0 || depth_of(after, i) === depth),
  )
}

// The deepest task being worked on now, which a subagent's work belongs under
export function working_item(items: Item[]): Item | undefined {
  const depth = (item: Item): number => {
    const parent = items.find(i => i.id === item.parent)
    return parent === undefined ? 0 : 1 + depth(parent)
  }
  return items.filter(i => i.kind === 'task' && i.status === 'active').sort((a, b) => depth(b) - depth(a))[0]
}

export function by_ref(items: Item[], ref: string): Item | undefined {
  return [...items].reverse().find(i => i.ref === ref)
}

// A branch with nothing left open
export function is_finished(n: Node): boolean {
  return is_closed(n.status) && n.children.every(is_finished)
}

// Counts leaves only: a parent's status is its children's, counted once there
export function count(nodes: Node[], status: ItemStatus): number {
  return nodes.reduce(
    (n, t) => n + (t.children.length === 0 ? (t.status === status ? 1 : 0) : count(t.children, status)),
    0,
  )
}

export function branches(nodes: Node[]): Node[] {
  return nodes.flatMap(n => (n.children.length > 0 ? [n, ...branches(n.children)] : []))
}

export function descendants(n: Node): number {
  return n.children.reduce((k, c) => k + 1 + descendants(c), 0)
}

export function awaits_decision(n: Node): boolean {
  return (n.kind === 'decision' && n.status === 'waiting') || n.children.some(awaits_decision)
}

// How many comments an item has, as the outline shows it
export function thread(n: Item): string {
  const k = (n.comments ?? []).length
  return k === 0 ? '' : ` {${k} comment${k === 1 ? '' : 's'}}`
}

export function outline(nodes: Node[], depth = 0): string[] {
  return nodes.flatMap(n => [
    `${'  '.repeat(depth)}${n.id} [${n.kind === 'decision' ? 'decision, ' : ''}${n.status}] ${n.title}${n.note === '' ? '' : ` (${n.note})`}${thread(n)}`,
    ...outline(n.children, depth + 1),
  ])
}

// The pane as the model reads it: the outline, the notes, then any deletion awaiting the person
export function pane_text(state: Tasks): string[] {
  const notes = (state.notes ?? []).map(n => `${n.id} [${n.kind}] ${n.text}`)
  const staged = state.pendingDelete ?? []

  return [
    ...outline(tree_of(state.items)),
    ...(notes.length > 0 ? ['', 'Notes:', ...notes] : []),
    ...(staged.length > 0 ? ['', `Awaiting the person's confirmation to delete: ${staged.join(', ')}`] : []),
  ]
}

export function explanation_paragraphs(item: Item): string[] {
  return (item.explanation ?? '')
    .split(/\n\s*\n/)
    .map(p => p.trim())
    .filter(p => p !== '')
}

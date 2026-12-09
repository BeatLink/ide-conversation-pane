export type ItemStatus = 'active' | 'open' | 'waiting' | 'done' | 'dropped'
export type ItemKind = 'task' | 'decision'
export type CommentAuthor = 'person' | 'claude' | 'agent'
export type Comment = { by: CommentAuthor; text: string }

export type Item = {
  id: string
  parent: string | null
  kind: ItemKind
  title: string
  description: string
  status: ItemStatus
  note: string
  options: string[]
  // a decision's full prose for the person: context, what each option means,
  // trade-offs, a recommendation; absent when none was written
  explanation?: string
  // what the plugin tracks it by: worktree:<name>, pr:<repo>#<n>
  ref?: string
  // the thread on the item, oldest first; absent before any comment
  comments?: Comment[]
}

export type NoteKind = 'note' | 'decision'
export type Note = { id: string; kind: NoteKind; text: string }

// one rate-limit window as the session reports it (Claude Code)
export type UsageWindow = { kind: string; percentUsed: number; resetsAt?: string }

// notes and noteCount are absent in trees saved before notes existed
export type Tasks = {
  items: Item[]
  roots: number
  counters: Record<string, number>
  notes?: Note[]
  noteCount?: number
  // items the agent asked to delete, awaiting the person's confirmation in the pane
  pendingDelete?: string[]
}

export type Node = Item & { children: Node[] }

export type AddOp = {
  op: 'add'
  parent?: string
  kind?: ItemKind
  title: string
  description?: string
  status?: ItemStatus
  note?: string
  options?: string[]
  explanation?: string
  ref?: string
}

export type UpdateOp = {
  op: 'update'
  id: string
  title?: string
  description?: string
  status?: ItemStatus
  note?: string
  options?: string[]
  explanation?: string
  comment?: string
  by?: CommentAuthor
  parent?: string
}

export type NoteOp = { op: 'note'; text: string; kind?: NoteKind }
export type RemoveOp = { op: 'remove'; id: string }
// asks the person to delete items, each with its whole subtree
export type DeleteOp = { op: 'delete'; ids?: string[]; id?: string }

export type Op = AddOp | UpdateOp | NoteOp | RemoveOp | DeleteOp

export type Saved = {
  tasks: Tasks
  expanded: string[]
  folded?: string[]
  showDone: boolean
  autoClose?: boolean
  shutSections?: string[]
  noteKind?: NoteKind
  // capability-gated host fields
  autoCompact?: boolean
  compactDepth?: number
  compactDue?: boolean
  leanMode?: boolean
  threshold?: number
  asked?: string[]
  resumeAt?: number
  // optional metadata for session browsing (Antigravity global view)
  updatedAt?: number
  workspace?: string
  title?: string
}

export const STATUSES: readonly ItemStatus[] = ['active', 'open', 'waiting', 'done', 'dropped']

export const EMPTY_TASKS: Tasks = { items: [], roots: 0, counters: {} }

export function emptySaved(): Saved {
  return {
    tasks: { items: [], roots: 0, counters: {} },
    expanded: [],
    folded: [],
    showDone: true,
    autoClose: true,
    shutSections: [],
    noteKind: 'note',
  }
}

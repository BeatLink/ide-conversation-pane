import type { NoteKind, Tasks, UsageWindow } from '../core/types.ts'

export type {
  AddOp,
  Comment,
  CommentAuthor,
  DeleteOp,
  Item,
  ItemKind,
  ItemStatus,
  Node,
  Note,
  NoteKind,
  NoteOp,
  Op,
  RemoveOp,
  Saved,
  Tasks,
  UpdateOp,
  UsageWindow,
} from '../core/types.ts'

declare module 'claude-code' {
  interface PluginState {
    conversation: {
      tasks: Tasks
      expanded: string[]
      folded: string[]
      showDone: boolean
      autoClose: boolean
      noteKind: NoteKind
      usage: UsageWindow[]
      threshold: number
      asked: string[]
      resumeAt: number
      autoCompact: boolean
      compactDepth: number
      compactDue: boolean
      shutSections: string[]
      askDelete: boolean
    }
  }
}

import type { CommentAuthor } from './types.ts'

export type HostId = 'claude-code' | 'antigravity'

export interface HostCapabilities {
  usageBars: boolean
  manualUsageControls: boolean
  autoCompact: boolean
  compactReminder: boolean
  subagentBriefing: boolean
  gitToolHooks: boolean
  prPolling: boolean
  promptFill: 'direct' | 'context-pill'
  deleteConversation: boolean
  sessionIds: boolean
}

export interface HostProfile {
  id: HostId
  agentName: string
  defaultAuthor: CommentAuthor
  tasksToolName: string
  questionToolName: string
  capabilities: HostCapabilities
}

export const CLAUDE_CODE_HOST: HostProfile = {
  id: 'claude-code',
  agentName: 'Claude',
  defaultAuthor: 'claude',
  tasksToolName: 'mcp__conversation__tasks',
  questionToolName: 'AskUserQuestion',
  capabilities: {
    usageBars: true,
    manualUsageControls: false,
    autoCompact: true,
    compactReminder: false,
    subagentBriefing: true,
    gitToolHooks: true,
    prPolling: true,
    promptFill: 'direct',
    deleteConversation: true,
    sessionIds: true,
  },
}

export const ANTIGRAVITY_HOST: HostProfile = {
  id: 'antigravity',
  agentName: 'Agent',
  defaultAuthor: 'agent',
  tasksToolName: 'tasks',
  questionToolName: 'ask_question',
  capabilities: {
    usageBars: false,
    manualUsageControls: true,
    autoCompact: false,
    compactReminder: true,
    subagentBriefing: true,
    gitToolHooks: true,
    prPolling: true,
    promptFill: 'context-pill',
    deleteConversation: true,
    sessionIds: false,
  },
}

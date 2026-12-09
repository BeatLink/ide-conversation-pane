import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { RESOURCE_MIME_TYPE, registerAppResource, registerAppTool } from '@modelcontextprotocol/ext-apps/server'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

import {
  ANTIGRAVITY_HOST,
  POLL_MS,
  STATUSES,
  TOOL_DESCRIPTION,
  apply,
  auto_fold_ids,
  is_closed,
  load_session,
  pr_status,
  save_session,
} from '../../../core/index.ts'
import type { Op, PrView } from '../../../core/index.ts'
import { FileStore } from './file-store.ts'
import { PaneService } from './pane-service.ts'
import type { PaneAction } from './pane-service.ts'

const execFileAsync = promisify(execFile)
const APP_URI = 'ui://conversation/app.html'

function parseArgs(argv: string[]): { dataDir: string; appHtmlPath: string } {
  const here = dirname(fileURLToPath(import.meta.url))
  let dataDir = process.env.PLUGIN_DATA || join(homedir(), '.gemini', 'config', 'plugins-data', 'conversation')
  let appHtmlPath = process.env.CONVERSATION_APP_HTML || resolve(here, 'app.html')

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--data-dir' && argv[i + 1]) {
      dataDir = argv[++i]!
    } else if (arg?.startsWith('--data-dir=')) {
      dataDir = arg.slice('--data-dir='.length)
    } else if (arg === '--app-html' && argv[i + 1]) {
      appHtmlPath = argv[++i]!
    } else if (arg?.startsWith('--app-html=')) {
      appHtmlPath = arg.slice('--app-html='.length)
    }
  }

  return { dataDir, appHtmlPath }
}

const OpSchema = z.object({
  op: z.enum(['add', 'update', 'note', 'remove', 'delete']),
  text: z.string().optional().describe('note: the note text'),
  id: z.string().optional().describe('update or remove: the item or note id'),
  ids: z
    .array(z.string())
    .optional()
    .describe('delete: the items to delete, each with its subtree, once the person confirms in the pane'),
  parent: z.string().optional().describe('add: triggering parent item id; update: move under parent'),
  kind: z.enum(['task', 'decision', 'note']).optional().describe('add: task or decision; note: note or decision'),
  title: z.string().optional().describe('a short line'),
  description: z.string().optional().describe('what it is and why, shown when the row is expanded'),
  status: z.enum(['active', 'open', 'waiting', 'done', 'dropped']).optional(),
  note: z.string().optional().describe('commit hash, PR, blocker, or answer shown beside the title'),
  comment: z.string().optional().describe("update: reply to the person's comments on the item"),
  options: z.array(z.string()).optional().describe('decision: the choices offered'),
  explanation: z
    .string()
    .optional()
    .describe('decision: full prose behind the choice; paragraphs separated by blank lines'),
})

const MutateActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('toggle_expand'), id: z.string() }),
  z.object({ type: z.literal('toggle_fold'), id: z.string() }),
  z.object({ type: z.literal('fold_all') }),
  z.object({ type: z.literal('expand_open') }),
  z.object({ type: z.literal('set_show_done'), value: z.boolean() }),
  z.object({ type: z.literal('set_auto_close'), value: z.boolean() }),
  z.object({ type: z.literal('set_auto_compact'), value: z.boolean() }),
  z.object({ type: z.literal('set_compact_depth'), depth: z.number() }),
  z.object({ type: z.literal('dismiss_compact_due') }),
  z.object({ type: z.literal('set_lean_mode'), value: z.boolean() }),
  z.object({ type: z.literal('set_resume_at'), resumeAt: z.number(), pauseAgent: z.boolean().optional() }),
  z.object({ type: z.literal('clear_resume') }),
  z.object({ type: z.literal('trigger_resume') }),
  z.object({ type: z.literal('toggle_section'), section: z.string() }),
  z.object({ type: z.literal('set_note_kind'), kind: z.enum(['note', 'decision']) }),
  z.object({ type: z.literal('add_task'), title: z.string() }),
  z.object({ type: z.literal('run_task'), id: z.string() }),
  z.object({ type: z.literal('mark_status'), id: z.string(), status: z.enum(STATUSES as [string, ...string[]]) }),
  z.object({ type: z.literal('answer'), id: z.string(), text: z.string() }),
  z.object({ type: z.literal('add_note'), text: z.string(), kind: z.enum(['note', 'decision']).optional() }),
  z.object({ type: z.literal('remove_note'), id: z.string() }),
  z.object({ type: z.literal('confirm_delete') }),
  z.object({ type: z.literal('cancel_delete') }),
  z.object({ type: z.literal('delete_conversation') }),
])

async function pollActiveSessionPrs(store: FileStore): Promise<void> {
  if (!ANTIGRAVITY_HOST.capabilities.prPolling) return
  const active = await store.getActiveSession()
  if (!active?.sessionId) return
  const saved = await load_session(store, active.sessionId)
  if (!saved) return

  const openPrs = saved.tasks.items.filter(i => i.ref?.startsWith('pr:') === true && !is_closed(i.status))
  if (openPrs.length === 0) return

  let currentTasks = saved.tasks
  let changed = false

  for (const item of openPrs) {
    const [, repo, n] = item.ref?.match(/^pr:(.+)#(\d+)$/) ?? []
    if (!repo || !n) continue

    try {
      const { stdout } = await execFileAsync('gh', [
        'pr',
        'view',
        n,
        '--repo',
        repo,
        '--json',
        'state,reviewDecision,statusCheckRollup',
      ])
      const found = JSON.parse(stdout) as PrView
      const next = pr_status(found)
      if (next.status !== item.status || next.note !== item.note) {
        currentTasks = apply(currentTasks, [{ op: 'update', id: item.id, ...next }], ANTIGRAVITY_HOST.defaultAuthor).state
        changed = true
        await store.pushPending(active.sessionId, `${item.id} (${item.title}) is now ${next.status}: ${next.note}.`)
      }
    } catch {
      // gh unavailable or PR inaccessible; retry next interval
    }
  }

  if (changed) {
    const folded = auto_fold_ids(saved.tasks.items, currentTasks.items, saved.folded ?? [], saved.autoClose ?? true)
    await save_session(store, active.sessionId, {
      ...saved,
      tasks: currentTasks,
      folded,
      updatedAt: Date.now(),
    })
  }
}

async function main(): Promise<void> {
  const { dataDir, appHtmlPath } = parseArgs(process.argv.slice(2))
  const store = new FileStore(dataDir)
  const service = new PaneService(store)

  const server = new McpServer({
    name: 'conversation-pane',
    version: '0.22.0',
  })

  registerAppResource(
    server,
    'Conversation pane',
    APP_URI,
    {
      description: 'Interactive Conversation pane showing task tree, open decisions, and notes.',
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async () => ({
      contents: [
        {
          uri: APP_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: readFileSync(appHtmlPath, 'utf8'),
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    }),
  )

  registerAppTool(
    server,
    'tasks',
    {
      title: 'Conversation',
      description: TOOL_DESCRIPTION,
      inputSchema: {
        ops: z.array(OpSchema).optional().describe('List of ops to apply; omit or pass [] to read the pane.'),
        sessionId: z.string().optional().describe('Optional conversation/session id; defaults to the active session.'),
      },
      _meta: {
        ui: {
          resourceUri: APP_URI,
          visibility: ['model', 'app'],
        },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Conversation' },
            { type: 'global', title: 'Conversation' },
          ],
        },
      },
    },
    async args => {
      const ops = (args.ops ?? []) as Op[]
      const { text, snapshot } = await service.runTasksOps(ops, args.sessionId)
      return {
        content: [{ type: 'text', text: text || '(empty pane)' }],
        structuredContent: snapshot as unknown as Record<string, unknown>,
      }
    },
  )

  registerAppTool(
    server,
    'pane_state',
    {
      title: 'Read pane state',
      description: 'App-only tool to fetch the latest Conversation pane snapshot and session list.',
      inputSchema: {
        sessionId: z.string().optional(),
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async args => {
      const snapshot = await service.snapshot(args.sessionId)
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: snapshot as unknown as Record<string, unknown>,
      }
    },
  )

  registerAppTool(
    server,
    'pane_mutate',
    {
      title: 'Mutate pane state',
      description: 'App-only tool to persist UI interactions eagerly.',
      inputSchema: {
        sessionId: z.string().optional(),
        action: MutateActionSchema,
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async args => {
      const result = await service.mutate(args.action as PaneAction, args.sessionId)
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: result as unknown as Record<string, unknown>,
      }
    },
  )

  if (ANTIGRAVITY_HOST.capabilities.prPolling) {
    const timer = setInterval(() => {
      void pollActiveSessionPrs(store)
    }, POLL_MS)
    timer.unref()
  }

  const transport = new StdioServerTransport()
  await server.connect(transport)
}

void main().catch(err => {
  process.stderr.write(`conversation-pane server error: ${err instanceof Error ? err.stack : String(err)}\n`)
  process.exit(1)
})

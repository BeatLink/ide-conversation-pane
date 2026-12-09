# ide-conversation-pane

A shared-core **Conversation pane** plugin for **Claude Code** and **Antigravity**: a live nested task tree, open decisions, and notes kept in sync with the conversation.

## Architecture

- **`core/`**: Pure, platform-neutral TypeScript — task tree data model & ops (`add`, `update`, `note`, `remove`, `delete`), ID allocation, agent-requested bulk deletion (`delete` with `ids` stages the items and their subtrees; the pane shows a Delete/Keep card and only the person's Delete removes them), busiest-child status rollup, auto-close folding, `FINALIZE_RULES`, subagent briefing, git/PR tracking parsers, and LRU session persistence (`KEEP = 200`).
- **Host capability flags (`core/capabilities.ts`)**:
  - **Claude Code (`adapters/claude-code/`)**: `usageBars`, `autoCompact`, `subagentBriefing`, `gitToolHooks`, `prPolling`, `promptFill: 'direct'`, `deleteConversation`, `sessionIds`.
  - **Antigravity (`adapters/antigravity/`)**: `usageBars: false`, `manualUsageControls: true` (lean-mode `PreInvocation` toggle + pause/auto-resume timer), `autoCompact: false`, `compactReminder: true` (`/compact` depth reminder banner), `deleteConversation: true`, `promptFill: 'context-pill'`, adapted `subagentBriefing` (`PreToolUse` on `invoke_subagent` + `rules/AGENTS.md`), adapted `gitToolHooks` (`PostToolUse` on `run_command` + 60s `gh pr view` polling), and surface-gated MCP App UI (`aux_pane` + `global`).

## Build & Test

```bash
npm install
npm run typecheck
npm test
```

## Install

- **Local install (both hosts):** run `npm run install:local` (builds both adapters, copies `adapters/claude-code` to `~/.claude/plugins/local/conversation`, and symlinks `~/.gemini/config/plugins/conversation` to `adapters/antigravity`). For fast Antigravity UI iteration without restarting the MCP server, set `CONVERSATION_APP_HTML=/path/to/app.html`.

## License

GPL-3.0-or-later; see [LICENSE](LICENSE).

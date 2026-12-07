# Conversation pane

Keep the conversation's task tree current with the `tasks` MCP tool (`conversation_conversation` / `tasks`):

- Before doing work on a request, read the pane (`tasks` with `ops: []`) and record the request as a top-level `active` task (or nest under the existing item it continues).
- Break work into child items as deep as the causes go (steps under tasks, fixes under the test step that found them, questions under the step that raised them).
- Keep statuses current (`active`, `open`, `waiting`, `done`, `dropped`) and record commit hashes, PR numbers, or blockers in `note`.
- Record open choices for the user as `kind: "decision"` items with `options` and a full `explanation` (context, findings, trade-offs, recommendation; paragraphs separated by blank lines).
- Record non-task findings, context, and made decisions as notes (`op: "note"`, `kind: "note"` or `"decision"`).
- Reply to user comments on an item with the `update` op's `comment` field as well as in chat.
- If a `[Conversation pane] Session ID: <id>` system message is present in context, pass that `sessionId` to `tasks` calls so concurrent conversations stay isolated.

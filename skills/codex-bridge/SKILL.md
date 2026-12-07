---
name: codex-bridge
description: >-
  Orchestrate an Architect (Antigravity) + Implementer (Codex) workflow via the
  Codex Bridge MCP App in the side pane. Use when the user asks to design a plan
  and hand off implementation to Codex, open the Codex control panel, dispatch
  tasks to codex app-server, or review/iterate on Codex's changes.
---

# Codex Bridge Workflow (Architect + Implementer)

Use this skill when collaborating with local OpenAI Codex through the
`codex_bridge` MCP App (`ws://127.0.0.1:4500`). The panel renders in the
**Antigravity side pane** (never inline in chat) and persists settings
**per conversation**.

## Standard Operating Procedure

### 1. Plan First (Antigravity as Architect)
- Inspect the relevant codebase files and requirements first.
- Produce a clear, concrete implementation specification covering:
  - Goal and scope
  - Exact files to create or modify
  - Interfaces, invariants, and edge cases
  - Explicit verification commands (tests, typecheck, build)
  - Guardrail: do not run `git push` or destructive commands; leave changes unstaged/clean for review.

### 2. Hand Off via the Side-Pane Codex Bridge Console
- Call the `open_codex_console` tool and **ALWAYS pass `conversationId`** (your own Antigravity `Conversation ID` from `<user_information>`) so this conversation keeps its own independent workspace, thread, model, reasoning effort, fast mode, and draft settings when the user switches between conversations:
  - `conversationId`: current Antigravity Conversation ID (**REQUIRED for per-conversation persistence**)
  - `title`: concise task title
  - `plan`: the full implementation specification (or concise instruction pointing to a written plan file)
  - `planFile`: optional path if you wrote the spec to a file (e.g. `.codex/task.md`)
  - `cwd`: target workspace absolute path
  - `threadId`: optional existing thread ID if continuing a previous Codex conversation
- Do **not** guess the user's preferred model, reasoning effort, fast mode, or whether to start a new vs. resumed thread unless the user explicitly instructed you to reuse the current settings directly.
- Remind the user:
  - The control panel updates in the **right side pane (`Codex Bridge`)** (if collapsed, expand the right side pane or open `+ → Codex Bridge`).
  - They can watch and interact live in a terminal via:
    ```powershell
    codex --remote ws://127.0.0.1:4500
    ```

### 3. Review and Iterate (Antigravity as Reviewer)
- Once Codex finishes (either auto-triggered via "完成后自动通知 Antigravity 验收" or when the user asks for review):
  1. Call `codex_get_status` (passing `conversationId`) to check the turn status, changed files, and Codex's final summary.
  2. Inspect the actual `git diff` in the workspace and run the verification/test commands yourself.
  3. If issues remain:
     - Summarize exact, actionable review findings.
     - Either reopen `open_codex_console` (with `conversationId` and `threadId`) so the side pane updates with the review fix list, **or** if the user explicitly asks to send follow-up fixes directly with the same config, call `codex_dispatch_direct` with `conversationId`, `mode: "resume"`, and `threadId`.

## Quick Reference
- `open_codex_console`: Opens/updates the interactive Codex Bridge panel in the **right side pane** (never inline in chat). Always pass `conversationId`.
- `codex_get_status`: Checks active/latest Codex turn status, changed files, and summary for this conversation.
- `codex_dispatch_direct`: Direct dispatch reusing this conversation's saved preferences (only when explicitly requested for fast follow-ups).

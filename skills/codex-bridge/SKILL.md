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

## Thread Continuity Policy (CRITICAL)
- **Always reuse the conversation's existing Codex thread** for follow-ups, fixes,
  and subsequent phases within the same Antigravity conversation (`mode: "resume"`
  or omit `mode` so the bridge defaults to resuming the bound thread).
- **NEVER silently switch to `mode: "new"`** if a `resume` call returns an error
  (doing so discards all prior Codex context). Instead:
  - Note that the bridge automatically handles cross-client writer locks
    (`already has an active writer` from Codex Desktop / VS Code) by transparently
    forking the locked idle thread with full history preserved.
  - If an error still occurs (e.g., an active turn is still running), report the
    exact error to the user and ask before starting a brand-new thread.
- Only use `mode: "new"` when:
  1. This conversation has never dispatched a Codex task yet, **or**
  2. The user explicitly asks to start a fresh Codex conversation.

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
- Call `open_codex_console` (the bridge automatically reads your Antigravity
  `conversationId` from MCP `_meta`, and passing `conversationId` explicitly is
  also recommended):
  - `conversationId`: current Antigravity Conversation ID
  - `title`: concise task title
  - `plan`: the full implementation specification (or concise instruction pointing to a written plan file)
  - `planFile`: optional path if you wrote the spec to a file (e.g. `.codex/task.md`)
  - `cwd`: target workspace absolute path
  - `threadId`: optional existing thread ID if continuing a previous Codex conversation
- Do **not** guess the user's preferred model, reasoning effort, or fast mode unless
  the user explicitly asks to dispatch directly with existing settings.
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
  3. If issues remain or the user asks for follow-up work:
     - Summarize exact, actionable review findings.
     - Either reopen `open_codex_console` (preserving the bound thread in the side pane) **or**, if the user explicitly asks to dispatch directly with the current settings, call `codex_dispatch_direct` with `conversationId` and `mode: "resume"` (never silently downgrade to `mode: "new"`).

## Quick Reference
- `open_codex_console`: Opens/updates the interactive Codex Bridge panel in the **right side pane** (never inline in chat). Automatically binds to the current Antigravity conversation and defaults to resuming its existing Codex thread once started.
- `codex_get_status`: Checks active/latest Codex turn status, changed files, and summary for this conversation.
- `codex_dispatch_direct`: Direct dispatch reusing this conversation's saved preferences and bound Codex thread (`mode: "resume"` by default when a thread exists).

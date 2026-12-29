---
name: codex-bridge
description: >-
  Orchestrate an Architect (Antigravity) + Implementer (Codex) workflow via the
  Codex Bridge MCP App in the side pane. Use when the user asks to design a plan
  and hand off implementation to Codex, open the Codex control panel, dispatch
  tasks to codex app-server, respond to Codex approval/question prompts, or
  review/iterate on Codex's changes in an isolated subagent.
---

# Codex Bridge Workflow (Architect + Subagent Supervisor + Codex Implementer)

Use this skill when collaborating with local OpenAI Codex through the
`codex_bridge` MCP App (`ws://127.0.0.1:4500`).

## Core Architecture (Zero Main-Context Pollution)
- **Main Conversation (Architect)**: Researches requirements, designs the plan,
  aligns decisions with the user, hands off to Codex, and receives **only concise
  final verdicts (<= 12 lines)**.
  - **NEVER** inspect large `git diff`s, read dozens of changed files, run verbose
    test logs, or poll Codex directly inside the main conversation when supervising
    or reviewing a Codex run — ALWAYS delegate that work to an isolated subagent.
- **Subagent (`Codex Supervisor` / `Code Reviewer`)**: Launched via
  `invoke_subagent(TypeName="self", Role="Codex Supervisor")` in its own clean
  context window. Handles event waiting (`codex_wait_for_event`), answering Codex
  questions & safe approvals (`codex_respond_request`), diff review, and test
  verification, then reports back a crisp summary to the main conversation.

## Thread Continuity Policy (CRITICAL)
- **Always reuse the conversation's existing Codex thread** for follow-ups, fixes,
  and subsequent phases within the same Antigravity conversation (`mode: "resume"`
  or omit `mode` so the bridge defaults to resuming the bound thread).
- **NEVER silently switch to `mode: "new"`** if a `resume` call fails (doing so
  discards all prior Codex context). The bridge automatically forks locked idle
  threads (`already has an active writer`) with 100% history preserved; if an error
  still occurs (e.g. a turn is actively running), report it and ask the user first.
- Only use `mode: "new"` when this conversation has never dispatched a Codex task
  yet, or when the user explicitly requests a fresh Codex conversation.

## Standard Operating Procedure

### 1. Plan First (Main Conversation as Architect)
- Inspect the relevant codebase files and requirements.
- Produce a clear, concrete specification (goal, exact files to edit, contracts &
  edge cases, explicit verification commands, and no-git-push guardrails).
- Persist substantial plans to a scratch/plan `.md` file so the Supervisor subagent
  can read the exact spec without bloating the prompt.

### 2. Hand Off to Codex
- **Interactive handoff (default)**: Call `open_codex_console` (auto-binds to the
  current `conversationId` via MCP `_meta`; passing `conversationId` explicitly is
  still recommended) with `title`, `plan`, optional `planFile`, and `cwd`.
- **Direct handoff (when the user explicitly asks to dispatch immediately)**:
  1. Call `codex_dispatch_direct` (with `conversationId` and `mode: "resume"` if
     a thread already exists).
  2. **Immediately launch a background `Codex Supervisor` subagent** (see Step 3)
     with the `conversationId`, `threadId`, `cwd`, and plan summary/file path so
     Codex questions, approvals, and final review happen automatically with zero
     main-context pollution.

### 3. Supervise, Auto-Respond & Review in an Isolated Subagent
Whenever ANY of these happen:
- You just called `codex_dispatch_direct`, **OR**
- A `[Codex Bridge 托管响应]` message arrives (Codex paused on a question or approval), **OR**
- A `[Codex Bridge 隔离验收]` message arrives (Codex finished a turn), **OR**
- The user asks you to review Codex's completed work:

**DO NOT run `git diff`, file reads, or test suites in the main conversation.**
Immediately delegate to `invoke_subagent(TypeName="self", Role="Codex Supervisor")`
with the `conversationId`, `threadId`, `cwd`, and plan path/summary, instructing
the subagent to execute this exact loop:

1. **Supervise & Auto-Respond Loop** (when Codex is running or paused):
   - Call `codex_wait_for_event(conversationId, threadId, timeoutSec=90)` (zero-polling
     event-driven wait; repeat on `timeout` while `status == "inProgress"`).
   - If `event == "pending_request"`:
     - **`userInput` question**: If answerable unambiguously from the approved plan
       or codebase, call `codex_respond_request(requestId, answers={...})` directly
       and resume `codex_wait_for_event`.
     - **`command` / `fileChange` / `permissions` approval**:
       - Safe in-workspace actions (reading/editing scoped files, running local
         tests, typecheck, build) -> call `codex_respond_request(requestId, decision="accept")`
         and resume `codex_wait_for_event`.
       - **High-risk or out-of-scope actions** (`rm -rf`, `git push`, production
         DB/cluster writes, destructive commands, or undecided product tradeoffs)
         -> **DO NOT auto-approve**. Stop and return the exact request details
         (`requestId`, command/question, risk) to the parent conversation so the
         user can decide.
   - Continue until `event == "turn_completed"`.
2. **Isolated Review & Verification** (upon `turn_completed`):
   - Call `codex_get_status(conversationId, threadId)`.
   - Inspect the real `git diff` in `cwd` and independently run the required tests,
     typecheck, and build commands.
   - Return ONLY a **compact final report (<= 12 lines)** to the parent conversation:
     - Verdict (`通过` / `有条件通过` / `未通过`)
     - Changed files list
     - Exact verification commands run & pass/fail results
     - Any concrete blocking issues or residual risks (file + line + cause)

When the subagent reports back, present its concise verdict directly to the user
without re-reading files in the main conversation.

## Quick Reference
- `open_codex_console`: Opens/updates the interactive Codex Bridge side pane.
- `codex_dispatch_direct`: Direct dispatch reusing this conversation's preferences & bound thread.
- `codex_wait_for_event`: Event-driven wait for pending approvals/questions or turn completion (for Supervisor subagent).
- `codex_respond_request`: Answer a pending `userInput` question or approve/decline an approval request.
- `codex_get_status`: Compact status, pending requests, changed files, and short summary.

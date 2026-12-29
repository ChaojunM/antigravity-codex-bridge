import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { CodexAppServerClient } from './codex-client.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const sameDirHtml = path.join(__dirname, 'app.html');
  const defaultHtml = fs.existsSync(sameDirHtml)
    ? sameDirHtml
    : path.join(PLUGIN_ROOT, 'dist', 'app.html');
  const result = {
    wsUrl: process.env.CODEX_BRIDGE_WS_URL || 'ws://127.0.0.1:4500',
    dataDir: process.env.CODEX_BRIDGE_DATA_DIR || '',
    appHtml: process.env.CODEX_BRIDGE_APP_HTML || defaultHtml,
  };
  for (const arg of argv) {
    if (arg.startsWith('--ws-url=')) result.wsUrl = arg.slice('--ws-url='.length);
    else if (arg.startsWith('--data-dir=')) result.dataDir = arg.slice('--data-dir='.length);
    else if (arg.startsWith('--app-html=')) result.appHtml = arg.slice('--app-html='.length);
  }
  if (!result.dataDir || result.dataDir.includes('${PLUGIN_DATA}')) {
    result.dataDir = path.join(PLUGIN_ROOT, '.data');
  }
  return result;
}

const config = parseArgs(process.argv.slice(2));
const codex = new CodexAppServerClient({
  wsUrl: config.wsUrl,
  dataDir: config.dataDir,
});

const APP_URI = 'ui://codex-bridge/app.html';
const APP_MIME = 'text/html;profile=mcp-app';

// Side pane + left sidebar entrypoints: opens/updates in the side pane instead of rendering inline in chat.
const PANE_CONSOLE_META = {
  ui: { resourceUri: APP_URI },
  'com.google.antigravity/ui': {
    entrypoints: [
      { type: 'aux_pane', title: 'Codex Bridge' },
      { type: 'global', title: 'Codex Bridge' },
    ],
  },
};

const APP_ONLY_META = {
  ui: { visibility: ['app'] },
};

function resolveSessionKey(args = {}, meta = null) {
  const explicit = String(args.conversationId || args.sessionKey || '').trim();
  // Prefer explicit non-ephemeral conversation ID (e.g. user picked a saved conversation in dropdown
  // or agent passed conversationId).
  if (explicit && explicit !== 'default' && !explicit.startsWith('pane-')) {
    return explicit;
  }
  // Automatically bind to Antigravity's owning conversation ID from MCP _meta
  // (sent on manual "+" side-pane opens as well as agent tool calls!).
  const hostConvId = String(
    meta?.['antigravity.google/conversation_id'] ||
      meta?.['antigravity.google/root_conversation_id'] ||
      ''
  ).trim();
  if (hostConvId && !args.forceBlank) {
    return hostConvId;
  }
  return explicit || 'default';
}

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const MUTATING_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

const TOOLS = [
  {
    name: 'open_codex_console',
    title: 'Codex Bridge',
    description:
      'Open or update the interactive Codex Bridge control panel in the Antigravity side pane (NOT inline in chat). Always pass the current Antigravity `conversationId` so each conversation preserves its own workspace, thread, model, reasoning effort, fast mode, and draft settings across conversation switches.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: {
          type: 'string',
          description: 'Current Antigravity conversation ID so settings and draft are persisted per conversation.',
        },
        title: { type: 'string', description: 'Short task title shown in the panel.' },
        plan: { type: 'string', description: 'Detailed implementation plan or prompt to prefill in the panel.' },
        planFile: { type: 'string', description: 'Optional path to a plan markdown file (e.g. .codex/task.md).' },
        cwd: { type: 'string', description: 'Suggested default workspace directory.' },
        threadId: { type: 'string', description: 'Optional existing Codex thread ID to preselect for resume.' },
      },
      additionalProperties: false,
    },
    _meta: PANE_CONSOLE_META,
  },
  {
    name: 'codex_get_status',
    title: 'Get Codex Run Status',
    description:
      'Check the current status, pending approval/question requests, changed files, and concise summary for the active or specified Codex thread. Designed for compact context usage; pass fullSummary=true only if you need the full response text.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: { type: 'string', description: 'Optional Antigravity conversation ID.' },
        threadId: { type: 'string', description: 'Optional Codex thread ID. Defaults to the most recently dispatched thread for this conversation.' },
        fullSummary: { type: 'boolean', description: 'If true, include up to 6000 chars of Codex final message instead of the compact 1000-char tail.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'codex_wait_for_event',
    title: 'Wait for Codex Event',
    description:
      'Wait (event-driven, zero polling overhead) until the active Codex thread either hits a pending approval/userInput question, finishes its turn (completed/failed/interrupted), or reaches timeoutSec. Ideal for a Codex Supervisor subagent.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: { type: 'string', description: 'Optional Antigravity conversation ID.' },
        threadId: { type: 'string', description: 'Optional Codex thread ID. Defaults to the conversation latest dispatched thread.' },
        timeoutSec: { type: 'number', description: 'Max seconds to wait before returning a heartbeat timeout (5..240, default 90).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'codex_respond_request',
    title: 'Respond to Codex Approval or Question',
    description:
      'Respond directly to a pending Codex command/file/permissions approval or requestUserInput question so Codex can continue without manual intervention.',
    annotations: MUTATING_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        requestId: { type: 'string', description: 'The pending requestId returned by codex_wait_for_event or codex_get_status.' },
        decision: {
          type: 'string',
          enum: ['accept', 'acceptForSession', 'decline', 'cancel'],
          description: 'Decision for command/fileChange/permissions approval requests.',
        },
        answers: {
          type: 'object',
          description: 'For userInput question requests: map of questionId -> answer string or array of strings.',
          additionalProperties: true,
        },
      },
      required: ['requestId'],
      additionalProperties: false,
    },
  },
  {
    name: 'codex_dispatch_direct',
    title: 'Dispatch Task Directly to Codex',
    description:
      'Dispatch a follow-up prompt or fix directly to codex app-server reusing saved preferences for this conversation and/or an existing thread without requiring manual confirmation in the panel. Only use when the user explicitly asks to send directly with existing settings.',
    annotations: MUTATING_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: { type: 'string', description: 'Current Antigravity conversation ID.' },
        prompt: { type: 'string', description: 'Prompt or review feedback to send to Codex.' },
        cwd: { type: 'string', description: 'Workspace directory. Defaults to saved preference.' },
        mode: { type: 'string', enum: ['new', 'resume'], description: 'Start a new thread or resume an existing one.' },
        threadId: { type: 'string', description: 'Thread ID when mode is resume. Defaults to last dispatched thread.' },
        model: { type: 'string', description: 'Model ID override.' },
        effort: { type: 'string', description: 'Reasoning effort override (low/medium/high/xhigh/max/ultra).' },
        fastMode: { type: 'boolean', description: 'Enable fast service tier.' },
        sandbox: { type: 'string', enum: ['workspace-write', 'read-only', 'danger-full-access'] },
        approvalPolicy: { type: 'string', enum: ['on-request', 'untrusted', 'never'] },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
  // --- App-only tools (hidden from model, callable by the MCP App UI) ---
  {
    name: 'app_get_state',
    title: 'Get Console State',
    description: 'Fetch app-server health, models, recent workspaces, threads, per-conversation preferences, draft plan, and active run.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        sessionKey: { type: 'string' },
        forceBlank: { type: 'boolean' },
        autoStart: { type: 'boolean' },
        forceRefresh: { type: 'boolean' },
        cwd: { type: 'string' },
        searchTerm: { type: 'string' },
        watchThreadId: { type: 'string' },
      },
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_ensure_server',
    title: 'Ensure App Server Running',
    description: 'Start codex app-server in detached hidden background mode if offline and connect.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        sessionKey: { type: 'string' },
      },
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_list_threads',
    title: 'List Codex Threads',
    description: 'List Codex threads filtered by workspace and optional search query.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string' },
        searchTerm: { type: 'string' },
        limit: { type: 'number' },
      },
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_save_prefs',
    title: 'Save Preferences',
    description: 'Persist selected workspace, thread mode, model, effort, fast mode, auto-review, sandbox, and approval policy for this conversation.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionKey: { type: 'string' },
        cwd: { type: 'string' },
        mode: { type: 'string', enum: ['new', 'resume'] },
        threadId: { type: 'string' },
        model: { type: 'string' },
        effort: { type: 'string' },
        fastMode: { type: 'boolean' },
        autoReview: { type: 'boolean' },
        sandbox: { type: 'string' },
        approvalPolicy: { type: 'string' },
      },
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_save_draft',
    title: 'Save Draft Prompt',
    description: 'Persist user edits to the task prompt in the panel for this conversation.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionKey: { type: 'string' },
        title: { type: 'string' },
        plan: { type: 'string' },
        planFile: { type: 'string' },
      },
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_dispatch_task',
    title: 'Dispatch Task to Codex',
    description: 'Start or resume a Codex thread and launch a turn on codex app-server.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionKey: { type: 'string' },
        cwd: { type: 'string' },
        mode: { type: 'string', enum: ['new', 'resume'] },
        threadId: { type: 'string' },
        model: { type: 'string' },
        effort: { type: 'string' },
        fastMode: { type: 'boolean' },
        autoReview: { type: 'boolean' },
        serviceTier: { type: ['string', 'null'] },
        sandbox: { type: 'string', enum: ['workspace-write', 'read-only', 'danger-full-access'] },
        approvalPolicy: { type: 'string', enum: ['on-request', 'untrusted', 'never'] },
        prompt: { type: 'string' },
      },
      required: ['cwd', 'prompt'],
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_get_turn_live',
    title: 'Get Live Turn Progress',
    description: 'Poll live turn status, streaming output tail, events, and changed files.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        sessionKey: { type: 'string' },
        threadId: { type: 'string' },
      },
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_check_session_dispatch',
    title: 'Check Latest Session Dispatch',
    description: 'Lightweight local check for whether a newer Codex task was dispatched for this conversation (e.g. via codex_dispatch_direct).',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        sessionKey: { type: 'string' },
      },
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_interrupt_turn',
    title: 'Interrupt Active Turn',
    description: 'Send turn/interrupt to stop a running Codex turn.',
    inputSchema: {
      type: 'object',
      properties: {
        threadId: { type: 'string' },
        turnId: { type: 'string' },
      },
      required: ['threadId', 'turnId'],
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_mark_reviewed',
    title: 'Claim and Mark Auto-Review Triggered',
    description: 'Atomically mark a completed dispatched turn as review-notified so auto-review fires at most once across reloads and conversation switches.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionKey: { type: 'string' },
        threadId: { type: 'string' },
        turnId: { type: 'string' },
      },
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_respond_approval',
    title: 'Respond to Codex Approval Request',
    description: 'Accept or decline a pending Codex command, file-change, or permissions approval request directly from the panel.',
    inputSchema: {
      type: 'object',
      properties: {
        requestId: { type: 'string' },
        decision: { type: 'string', enum: ['accept', 'acceptForSession', 'decline', 'cancel'] },
      },
      required: ['requestId', 'decision'],
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_respond_request',
    title: 'Respond to Codex Interactive Request',
    description: 'Answer a pending Codex userInput question or approval request from the side pane UI.',
    inputSchema: {
      type: 'object',
      properties: {
        requestId: { type: 'string' },
        decision: { type: 'string', enum: ['accept', 'acceptForSession', 'decline', 'cancel'] },
        answers: { type: 'object', additionalProperties: true },
      },
      required: ['requestId'],
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
];

function normalizeCwdKey(p) {
  if (!p || !p.trim()) return '';
  const resolved = path.resolve(p.trim());
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

async function collectConsoleState({
  sessionKey = 'default',
  autoStart = true,
  forceRefresh = false,
  cwd = '',
  searchTerm = '',
  watchThreadId = '',
} = {}) {
  let connectError = null;
  try {
    await codex.ensureConnected({ autoStart });
    if (forceRefresh) {
      await codex.upgradeServerIfNeeded({ force: true }).catch(() => {});
    }
  } catch (err) {
    connectError = err.message;
  }

  const health = codex.getHealth();
  if (connectError) health.lastError = connectError;

  const prefs = codex.getPrefs(sessionKey);
  const draft = codex.getDraft(sessionKey);
  const effectiveCwd = cwd || prefs.cwd || draft.cwd || '';

  let models = [];
  let workspaces = [];
  let threads = [];
  let liveStatus = { hasActive: false, lastDispatch: codex.getLastDispatch(sessionKey) };

  if (health.connected) {
    const knownThreadId =
      watchThreadId ||
      codex.getLastDispatch(sessionKey)?.threadId ||
      prefs.threadId ||
      '';

    const [modelsRes, wsRes, liveRes] = await Promise.all([
      codex.listModels({ forceRefresh }).catch((e) => {
        health.lastError = `model/list error: ${e.message}`;
        return codex.modelsCache || [];
      }),
      codex.listRecentWorkspaces({ useStateDbOnly: !forceRefresh }).catch((e) => {
        health.lastError = health.lastError || `thread/list error: ${e.message}`;
        return { workspaces: [], allThreads: [] };
      }),
      knownThreadId
        ? codex.getLiveStatus(knownThreadId, sessionKey).catch(() => liveStatus)
        : Promise.resolve(null),
    ]);

    models = modelsRes || [];
    workspaces = wsRes.workspaces || [];
    const allThreads = wsRes.allThreads || [];

    // Filter threads in memory (0ms) instead of issuing a second thread/list RPC!
    const targetCwdKey = normalizeCwdKey(effectiveCwd);
    const queryLower = (searchTerm || '').trim().toLowerCase();
    threads = allThreads
      .filter((t) => {
        if (targetCwdKey && normalizeCwdKey(t.cwd) !== targetCwdKey) return false;
        if (queryLower && !String(t.name || '').toLowerCase().includes(queryLower)) return false;
        return true;
      })
      .slice(0, 40);

    if (liveRes) {
      liveStatus = liveRes;
    }
  }

  return {
    generatedAt: Date.now(),
    sessionKey,
    latestPushedDraft: codex.getLatestPushedDraft(sessionKey),
    savedSessions: codex.listSavedSessions(20),
    health,
    prefs,
    draft,
    effectiveCwd,
    models,
    workspaces,
    threads,
    liveStatus,
  };
}

const server = new Server(
  {
    name: 'codex-bridge',
    version: '1.1.0',
  },
  {
    capabilities: {
      tools: {},
      resources: {},
    },
  }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: 'Codex Bridge Console',
      description: 'Side-pane control panel for selecting Codex workspace, thread, model, reasoning effort, and fast mode per conversation.',
      mimeType: APP_MIME,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
  ],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  if (request.params.uri !== APP_URI) {
    throw new Error(`Unknown resource URI: ${request.params.uri}`);
  }
  const html = fs.existsSync(config.appHtml)
    ? fs.readFileSync(config.appHtml, 'utf8')
    : '<!doctype html><html><body><p>Codex Bridge UI has not been built yet. Run <code>npm run build:ui</code>.</p></body></html>';
  return {
    contents: [
      {
        uri: APP_URI,
        mimeType: APP_MIME,
        text: html,
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  };
});

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS,
}));

function formatPendingRequestsText(pending = []) {
  if (!Array.isArray(pending) || pending.length === 0) return '';
  const blocks = ['\nPending Interactive Requests:'];
  for (const r of pending) {
    if (r.kind === 'userInput') {
      blocks.push(`- [requestId=${r.requestId}] kind=userInput (questions: ${(r.questions || []).length})`);
      for (const q of r.questions || []) {
        const opts = Array.isArray(q.options) && q.options.length
          ? ` | options: ${q.options.map((o) => o.label + (o.description ? ` (${o.description})` : '')).join('; ')}`
          : '';
        blocks.push(`    questionId=${q.id} | ${q.header ? `[${q.header}] ` : ''}${q.question}${opts}`);
      }
    } else if (r.kind === 'permissions') {
      blocks.push(
        `- [requestId=${r.requestId}] kind=permissions | cwd=${r.cwd || ''} | reason=${r.reason || ''} | permissions=${JSON.stringify(r.permissions || {})}`
      );
    } else {
      blocks.push(
        `- [requestId=${r.requestId}] kind=${r.kind} | command=${r.command || ''} | grantRoot=${r.grantRoot || ''} | reason=${r.reason || ''}`
      );
    }
  }
  return blocks.join('\n');
}

server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
  const { name, arguments: args = {} } = request.params;
  const sessionKey = resolveSessionKey(args, request.params._meta || extra?._meta || null);

  try {
    switch (name) {
      case 'open_codex_console': {
        const hasDraftInput =
          args.title !== undefined ||
          args.plan !== undefined ||
          args.planFile !== undefined ||
          args.cwd !== undefined ||
          args.threadId !== undefined;
        if (hasDraftInput) {
          codex.saveDraft(
            {
              ...(args.title !== undefined ? { title: args.title } : {}),
              ...(args.plan !== undefined ? { plan: args.plan } : {}),
              ...(args.planFile !== undefined ? { planFile: args.planFile } : {}),
              ...(args.cwd !== undefined ? { cwd: args.cwd } : {}),
              ...(args.threadId !== undefined ? { threadId: args.threadId } : {}),
            },
            sessionKey
          );
          codex.recordPushedDraft({
            sessionKey,
            title: args.title,
            plan: args.plan,
            planFile: args.planFile,
            cwd: args.cwd,
          });
        }
        // Only seed cwd/threadId into prefs if this conversation has no saved binding yet.
        const existingPrefs = codex.getPrefs(sessionKey);
        const existingDispatch = codex.getLastDispatch(sessionKey);
        if (args.cwd && !existingPrefs.cwd) {
          codex.savePrefs({ cwd: args.cwd }, sessionKey);
        }
        const boundThreadId = existingDispatch?.threadId || existingPrefs.threadId || args.threadId || '';
        if (boundThreadId && (existingPrefs.mode !== 'resume' || existingPrefs.threadId !== boundThreadId)) {
          codex.savePrefs({ mode: 'resume', threadId: boundThreadId }, sessionKey);
        }

        const state = await collectConsoleState({
          sessionKey,
          autoStart: true,
        });
        const statusSummary = state.health.connected
          ? `Codex Bridge 已在右侧边栏更新（${state.health.wsUrl}，已加载 ${state.models.length} 个模型、${state.threads.length} 条会话，会话隔离键：${sessionKey}）。如果右侧边栏未展开，可点击右上角展开边栏或点「+ → Codex Bridge」。`
          : `Codex Bridge 侧边栏已打开，但暂未连上 ${state.health.wsUrl}（${state.health.lastError || 'unknown error'}）。可在侧边栏点击「启动服务」。`;
        return {
          content: [{ type: 'text', text: statusSummary }],
          structuredContent: state,
        };
      }

      case 'codex_get_status': {
        await codex.ensureConnected({ autoStart: false }).catch(() => {});
        const status = await codex.getLiveStatus(args.threadId || '', sessionKey);
        if (!status.hasActive) {
          return {
            content: [{ type: 'text', text: '当前对话还没有通过 Codex Bridge 派发过的任务记录。' }],
            structuredContent: status,
          };
        }
        const live = status.live;
        const maxSummary = args.fullSummary ? 6000 : 1000;
        const pendingText = formatPendingRequestsText(live.pendingRequests || live.pendingApprovals || []);
        const lines = [
          `Thread ID: ${live.threadId}`,
          `Turn ID: ${live.turnId || 'N/A'}`,
          `Status: ${live.status}`,
          status.lastDispatch?.cwd ? `Workspace: ${status.lastDispatch.cwd}` : live.cwd ? `Workspace: ${live.cwd}` : '',
          status.lastDispatch?.model
            ? `Config: ${status.lastDispatch.model} / effort=${status.lastDispatch.effort || 'default'} / tier=${status.lastDispatch.serviceTier || 'default'}`
            : '',
          live.changedFiles?.length ? `Changed files (${live.changedFiles.length}): ${live.changedFiles.join(', ')}` : '',
          live.error ? `Error: ${live.error}` : '',
          pendingText,
          live.agentMessage ? `\nLatest Codex Summary:\n${live.agentMessage.slice(-maxSummary)}` : '',
        ].filter(Boolean);
        return {
          content: [{ type: 'text', text: lines.join('\n') }],
          structuredContent: status,
        };
      }

      case 'codex_wait_for_event': {
        const res = await codex.waitForEvent({
          threadId: args.threadId || '',
          sessionKey,
          timeoutSec: args.timeoutSec ?? 90,
        });
        const pendingText = formatPendingRequestsText(res.pendingRequests || []);
        const lines = [
          `Event: ${res.event}`,
          res.threadId ? `Thread ID: ${res.threadId}` : '',
          res.turnId ? `Turn ID: ${res.turnId}` : '',
          res.status ? `Status: ${res.status}` : '',
          res.cwd ? `Workspace: ${res.cwd}` : '',
          res.changedFiles?.length ? `Changed files (${res.changedFiles.length}): ${res.changedFiles.join(', ')}` : '',
          res.stepCount ? `Steps so far: ${res.stepCount}` : '',
          res.activeCommand ? `Active command: ${res.activeCommand}` : '',
          res.error ? `Error: ${res.error}` : '',
          pendingText,
          res.summary ? `\nSummary:\n${res.summary}` : '',
        ].filter(Boolean);
        return {
          content: [{ type: 'text', text: lines.join('\n') }],
          structuredContent: res,
        };
      }

      case 'codex_respond_request': {
        const res = codex.respondRequest({
          requestId: args.requestId,
          decision: args.decision,
          answers: args.answers,
        });
        return {
          content: [
            {
              type: 'text',
              text: `已响应 Codex 请求（requestId=${res.requestId}, kind=${res.kind}${res.decision ? `, decision=${res.decision}` : ''}）。可继续调用 codex_wait_for_event 监管直到完成。`,
            },
          ],
          structuredContent: res,
        };
      }

      case 'codex_dispatch_direct': {
        const prefs = codex.getPrefs(sessionKey);
        const lastDispatch = codex.getLastDispatch(sessionKey);
        const existingThreadId = args.threadId || lastDispatch?.threadId || prefs.threadId || '';
        const mode = args.mode || (existingThreadId ? 'resume' : prefs.mode || 'new');
        const threadId = mode === 'resume' ? existingThreadId : '';
        const record = await codex.dispatchTask({
          sessionKey,
          cwd: args.cwd || lastDispatch?.cwd || prefs.cwd,
          mode,
          threadId,
          model: args.model ?? prefs.model,
          effort: args.effort ?? prefs.effort,
          fastMode: args.fastMode ?? prefs.fastMode,
          sandbox: args.sandbox || prefs.sandbox || 'workspace-write',
          approvalPolicy: args.approvalPolicy || prefs.approvalPolicy || 'on-request',
          prompt: args.prompt,
        });
        const forkNote = record.forkedFromThreadId
          ? `（原线程 ${record.forkedFromThreadId} 正被其他 Codex 客户端占用，已自动 fork 继承全部历史上下文到新线程）`
          : '';
        return {
          content: [
            {
              type: 'text',
              text: `已派发给 Codex${forkNote}（thread: ${record.threadId}, turn: ${record.turnId}, model: ${record.model}, effort: ${record.effort}, tier: ${record.serviceTier || 'default'}）。可在终端执行 \`codex --remote ${config.wsUrl}\` 实时查看。`,
            },
          ],
          structuredContent: record,
        };
      }

      case 'app_get_state': {
        const state = await collectConsoleState({
          sessionKey,
          autoStart: args.autoStart !== false,
          forceRefresh: Boolean(args.forceRefresh),
          cwd: args.cwd || '',
          searchTerm: args.searchTerm || '',
          watchThreadId: args.watchThreadId || '',
        });
        return {
          content: [{ type: 'text', text: 'State loaded.' }],
          structuredContent: state,
        };
      }

      case 'app_ensure_server': {
        const health = await codex.ensureConnected({ autoStart: true });
        const state = await collectConsoleState({ sessionKey, autoStart: false });
        return {
          content: [{ type: 'text', text: `Connected to ${health.wsUrl}` }],
          structuredContent: state,
        };
      }

      case 'app_list_threads': {
        await codex.ensureConnected({ autoStart: true });
        const threads = await codex.listThreads({
          cwd: args.cwd || '',
          searchTerm: args.searchTerm || '',
          limit: args.limit || 40,
        });
        return {
          content: [{ type: 'text', text: `Found ${threads.length} threads.` }],
          structuredContent: { threads },
        };
      }

      case 'app_save_prefs': {
        const { sessionKey: _sk, ...rest } = args;
        const prefs = codex.savePrefs(rest, sessionKey);
        return {
          content: [{ type: 'text', text: 'Preferences saved.' }],
          structuredContent: { sessionKey, prefs },
        };
      }

      case 'app_save_draft': {
        const { sessionKey: _sk, ...rest } = args;
        const draft = codex.saveDraft(rest, sessionKey);
        return {
          content: [{ type: 'text', text: 'Draft saved.' }],
          structuredContent: { sessionKey, draft },
        };
      }

      case 'app_dispatch_task': {
        const record = await codex.dispatchTask({ ...args, sessionKey });
        const liveStatus = await codex.getLiveStatus(record.threadId, sessionKey);
        return {
          content: [{ type: 'text', text: `Dispatched thread ${record.threadId}` }],
          structuredContent: { sessionKey, record, liveStatus },
        };
      }

      case 'app_get_turn_live': {
        const liveStatus = await codex.getLiveStatus(args.threadId || '', sessionKey);
        return {
          content: [{ type: 'text', text: 'Live status fetched.' }],
          structuredContent: liveStatus,
        };
      }

      case 'app_check_session_dispatch': {
        const lastDispatch = codex.getLastDispatch(sessionKey);
        return {
          content: [{ type: 'text', text: 'Checked.' }],
          structuredContent: {
            sessionKey,
            lastDispatch,
          },
        };
      }

      case 'app_interrupt_turn': {
        const res = await codex.interruptTurn(args.threadId, args.turnId);
        return {
          content: [{ type: 'text', text: 'Turn interrupted.' }],
          structuredContent: res,
        };
      }

      case 'app_mark_reviewed': {
        const res = codex.claimAutoReview({
          sessionKey,
          threadId: args.threadId || '',
          turnId: args.turnId || '',
        });
        return {
          content: [{ type: 'text', text: res.claimed ? 'Claimed auto-review.' : `Skipped: ${res.reason}` }],
          structuredContent: res,
        };
      }

      case 'app_respond_approval': {
        const res = codex.respondApproval({
          requestId: args.requestId,
          decision: args.decision,
        });
        return {
          content: [{ type: 'text', text: `Approval responded: ${args.decision}` }],
          structuredContent: res,
        };
      }

      case 'app_respond_request': {
        const res = codex.respondRequest({
          requestId: args.requestId,
          decision: args.decision,
          answers: args.answers,
        });
        return {
          content: [{ type: 'text', text: `Request responded (${res.kind}).` }],
          structuredContent: res,
        };
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: `Error in ${name}: ${err.message}` }],
      structuredContent: { error: err.message },
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
// Pre-warm codex app-server connection & model cache in background so first panel open is instant.
void codex.warmup();

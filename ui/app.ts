import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

interface EffortOption {
  reasoningEffort: string;
  description: string;
}

interface ModelItem {
  id: string;
  model: string;
  displayName: string;
  description: string;
  isDefault: boolean;
  defaultReasoningEffort: string;
  supportedReasoningEfforts: EffortOption[];
  serviceTiers: Array<{ id: string; name: string; description: string }>;
  defaultServiceTier: string | null;
  fastTierId: string;
  fastTierLabel: string;
  fastTierDescription: string;
}

interface ThreadItem {
  id: string;
  cwd: string;
  name: string;
  preview: string;
  updatedAt: number;
  status: string;
  gitBranch: string | null;
}

interface WorkspaceItem {
  cwd: string;
  threadCount: number;
  lastUsedAt: number;
}

interface TimelineItem {
  id: string;
  type: 'message' | 'reasoning' | 'plan' | 'command' | 'fileChange' | 'tool';
  text?: string;
  command?: string;
  cwd?: string;
  status?: string;
  exitCode?: number | null;
  durationMs?: number | null;
  output?: string;
  name?: string;
  files?: Array<{ path: string; kind: string; diff: string }>;
}

interface UserInputQuestion {
  id: string;
  header: string;
  question: string;
  isOther: boolean;
  isSecret: boolean;
  options: Array<{ label: string; description: string }> | null;
}

interface PendingApproval {
  requestId: string;
  kind: 'command' | 'fileChange' | 'permissions' | 'userInput';
  threadId: string;
  command: string;
  cwd: string;
  reason: string;
  grantRoot: string;
  permissions?: Record<string, any>;
  questions?: UserInputQuestion[];
}

interface LiveRun {
  threadId: string;
  threadName?: string;
  cwd?: string;
  threadStatus?: string;
  activeFlags?: string[];
  turnCount?: number;
  turnId: string | null;
  status: string;
  startedAt: number | null;
  completedAt: number | null;
  agentMessage: string;
  reasoning: string;
  activeCommand?: string;
  commandOutput: string;
  planSteps?: Array<{ step: string; status: string }>;
  diff: string;
  timeline?: TimelineItem[];
  changedFiles: string[];
  events: Array<{ ts: number; label: string; detail: string }>;
  pendingApprovals?: PendingApproval[];
  error: string | null;
}

interface SavedSessionSummary {
  sessionKey: string;
  title: string;
  cwd: string;
  threadId: string;
  hasPlan: boolean;
  updatedAt: number;
}

interface ConsoleState {
  generatedAt?: number;
  sessionKey?: string;
  latestPushedDraft?: {
    sessionKey: string;
    title: string;
    planPreview: string;
    planFile: string;
    cwd: string;
    updatedAt: number;
  } | null;
  savedSessions?: SavedSessionSummary[];
  health: {
    wsUrl: string;
    remoteCommand: string;
    connected: boolean;
    lastError: string | null;
  };
  prefs: {
    cwd: string;
    mode: 'new' | 'resume';
    threadId: string;
    model: string;
    effort: string;
    fastMode: boolean;
    autoReview?: boolean;
    sandbox: 'workspace-write' | 'read-only' | 'danger-full-access';
    approvalPolicy: 'on-request' | 'untrusted' | 'never';
  };
  draft: {
    title: string;
    plan: string;
    planFile: string;
    cwd: string;
    threadId: string;
  };
  effectiveCwd: string;
  models: ModelItem[];
  workspaces: WorkspaceItem[];
  threads: ThreadItem[];
  liveStatus: {
    hasActive: boolean;
    lastDispatch: {
      threadId: string;
      forkedFromThreadId?: string;
      turnId: string | null;
      cwd: string;
      model: string | null;
      effort: string | null;
      serviceTier: string | null;
      fastMode: boolean;
      autoReview?: boolean;
      reviewNotifiedAt?: number | null;
      dispatchedAt?: number;
    } | null;
    live?: LiveRun;
  };
}

const app = new App({ name: 'Codex Bridge', version: '1.2.0' }, {});

let state: ConsoleState | null = null;
let loading = true;
let busyAction = '';
let notice = '';
let errorBanner = '';
let copiedRemote = false;
let threadSearch = '';
let showAllWorkspacesThreads = false;
let activeView: 'config' | 'process' = 'config';
let userPinnedView = false;
let watchThreadId = '';
let followupText = '';
let pollTimer: number | null = null;
let idleWatchTimer: number | null = null;
let pollInFlight = false;
let idleWatchInFlight = false;
let knownDispatchedAt = 0;
let draftSaveTimer: number | null = null;
const EPHEMERAL_SESSION_KEY = `pane-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
let autoReviewClaimInFlight = false;
let activeSessionKey = EPHEMERAL_SESSION_KEY;
let lastHydratedSessionKey = '';
let dismissedDraftKey = '';
const expandedDetailKeys = new Set<string>();
const notifiedRequestIds = new Set<string>();
const userInputDrafts: Record<string, Record<string, string>> = {};

const form = {
  cwd: '',
  mode: 'new' as 'new' | 'resume',
  threadId: '',
  model: '',
  effort: '',
  fastMode: false,
  autoReview: true,
  sandbox: 'workspace-write' as 'workspace-write' | 'read-only' | 'danger-full-access',
  approvalPolicy: 'on-request' as 'on-request' | 'untrusted' | 'never',
  prompt: '',
  title: '',
  planFile: '',
};

function esc(str: string): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderInlineMarkdown(raw: string): string {
  // Stash inline code spans first so markdown markers inside backticks aren't touched.
  const codeSpans: string[] = [];
  let text = esc(raw).replace(/`([^`\n]+)`/g, (_m, code) => {
    const idx = codeSpans.length;
    codeSpans.push(`<code>${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  // Links [text](https://...)
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => {
    return `<a href="${url}" data-ext-link="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });

  // Bold, strikethrough, italic
  text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');

  // Restore inline code spans
  text = text.replace(/\u0000CODE(\d+)\u0000/g, (_m, i) => codeSpans[Number(i)] || '');
  return text;
}

function renderMarkdown(raw: string): string {
  const src = String(raw ?? '').replace(/\r\n?/g, '\n');
  if (!src.trim()) return '';

  // Extract fenced code blocks first.
  const codeBlocks: string[] = [];
  const withPlaceholders = src.replace(/```([a-zA-Z0-9_+-]*)[ \t]*\n([\s\S]*?)```/g, (_m, lang, body) => {
    const idx = codeBlocks.length;
    const langTag = lang ? `<div class="md-code-lang">${esc(lang)}</div>` : '';
    codeBlocks.push(`<div class="md-code-wrap">${langTag}<pre class="md-pre"><code>${esc(body.replace(/\n$/, ''))}</code></pre></div>`);
    return `\n\u0000BLOCK${idx}\u0000\n`;
  });

  const lines = withPlaceholders.split('\n');
  const out: string[] = [];
  let i = 0;

  const isTableSep = (line: string) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
  const splitTableRow = (line: string) =>
    line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => renderInlineMarkdown(c.trim()));

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    const blockMatch = trimmed.match(/^\u0000BLOCK(\d+)\u0000$/);
    if (blockMatch) {
      out.push(codeBlocks[Number(blockMatch[1])] || '');
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push('<hr class="md-hr" />');
      i++;
      continue;
    }

    // Headings
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      out.push(`<h${level + 2} class="md-h md-h${level}">${renderInlineMarkdown(headingMatch[2])}</h${level + 2}>`);
      i++;
      continue;
    }

    // Table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      out.push(
        `<div class="md-table-wrap"><table class="md-table"><thead><tr>${headers
          .map((h) => `<th>${h}</th>`)
          .join('')}</tr></thead><tbody>${rows
          .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`)
          .join('')}</tbody></table></div>`
      );
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      out.push(`<blockquote class="md-quote">${quoteLines.map((l) => renderInlineMarkdown(l)).join('<br/>')}</blockquote>`);
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInlineMarkdown(lines[i].trim().replace(/^[-*+]\s+/, ''))}</li>`);
        i++;
      }
      out.push(`<ul class="md-list">${items.join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInlineMarkdown(lines[i].trim().replace(/^\d+\.\s+/, ''))}</li>`);
        i++;
      }
      out.push(`<ol class="md-list">${items.join('')}</ol>`);
      continue;
    }

    // Paragraph (collect consecutive plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\u0000BLOCK\d+\u0000$/.test(lines[i].trim()) &&
      !/^(#{1,4})\s+/.test(lines[i].trim()) &&
      !/^[-*+]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim()) &&
      !/^>\s?/.test(lines[i].trim()) &&
      !/^(-{3,}|\*{3,}|_{3,})$/.test(lines[i].trim())
    ) {
      paraLines.push(renderInlineMarkdown(lines[i]));
      i++;
    }
    if (paraLines.length > 0) {
      out.push(`<p class="md-p">${paraLines.join('<br/>')}</p>`);
    }
  }

  return out.join('');
}

function formatRelTime(unixSec: number): string {
  if (!unixSec) return '';
  const ms = unixSec > 1e12 ? unixSec : unixSec * 1000;
  const diff = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diff < 60) return `${diff}s 前`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m 前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h 前`;
  return `${Math.floor(diff / 86400)}d 前`;
}

function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function getSelectedModel(): ModelItem | undefined {
  const models = state?.models || [];
  return (
    models.find((m) => m.id === form.model || m.model === form.model) ||
    models.find((m) => m.isDefault) ||
    models[0]
  );
}

function isRunning(): boolean {
  const live = state?.liveStatus?.live;
  if (!live) return false;
  return (
    live.status === 'inProgress' ||
    live.status === 'running' ||
    live.status === 'active' ||
    live.threadStatus === 'active'
  );
}

function isWaitingApproval(): boolean {
  const live = state?.liveStatus?.live;
  if (!live) return false;
  return (
    (live.pendingApprovals && live.pendingApprovals.length > 0) ||
    Boolean(live.activeFlags?.includes('waitingOnApproval')) ||
    Boolean(live.activeFlags?.includes('waitingOnUserInput'))
  );
}

function syncFormFromState(nextState: ConsoleState, preserveUserPrompt = false) {
  const prevKey = activeSessionKey;
  state = nextState;
  if (nextState.sessionKey && nextState.sessionKey !== 'default') {
    activeSessionKey = nextState.sessionKey;
  }
  const switchedSession = prevKey !== activeSessionKey;
  if (switchedSession) {
    watchThreadId = '';
    knownDispatchedAt = 0;
    activeView = 'config';
    userPinnedView = false;
    notice = '';
    errorBanner = '';
  }

  const incomingDispatchedAt = nextState.liveStatus?.lastDispatch?.dispatchedAt || 0;
  if (incomingDispatchedAt > knownDispatchedAt) {
    knownDispatchedAt = incomingDispatchedAt;
    if (nextState.liveStatus?.lastDispatch?.threadId) {
      watchThreadId = nextState.liveStatus.lastDispatch.threadId;
    }
  }

  const prefs = nextState.prefs || ({} as ConsoleState['prefs']);
  const draft = nextState.draft || ({} as ConsoleState['draft']);

  const suggestedCwd = prefs.cwd || nextState.effectiveCwd || draft.cwd || nextState.workspaces?.[0]?.cwd || '';
  if (!form.cwd || !preserveUserPrompt || switchedSession) {
    form.cwd = suggestedCwd;
  }

  if (!preserveUserPrompt || switchedSession) {
    const isBoundSession = activeSessionKey !== 'default';
    const dispatchedThreadId = isBoundSession ? nextState.liveStatus?.lastDispatch?.threadId || '' : '';
    const boundThreadId = isBoundSession ? dispatchedThreadId || prefs.threadId || draft.threadId || '' : '';
    if (boundThreadId) {
      form.mode = 'resume';
      form.threadId = boundThreadId;
    } else {
      form.mode = 'new';
      form.threadId = '';
    }
  }

  const models = nextState.models || [];
  const defaultModel = models.find((m) => m.isDefault) || models[0];
  if (!preserveUserPrompt || !form.model || !models.some((m) => m.id === form.model || m.model === form.model)) {
    form.model =
      (prefs.model && models.some((m) => m.id === prefs.model || m.model === prefs.model) ? prefs.model : '') ||
      defaultModel?.model ||
      '';
  }

  const currentModel = getSelectedModel();
  const validEfforts = (currentModel?.supportedReasoningEfforts || []).map((e) => e.reasoningEffort);
  if (!preserveUserPrompt || !form.effort || (validEfforts.length > 0 && !validEfforts.includes(form.effort))) {
    form.effort =
      (prefs.effort && validEfforts.includes(prefs.effort) ? prefs.effort : '') ||
      currentModel?.defaultReasoningEffort ||
      validEfforts[0] ||
      'medium';
  }

  if (!preserveUserPrompt) {
    form.fastMode = Boolean(prefs.fastMode);
    form.autoReview = prefs.autoReview !== false;
    form.sandbox = prefs.sandbox || 'workspace-write';
    form.approvalPolicy = prefs.approvalPolicy || 'on-request';
    form.title = draft.title || '';
    form.planFile = draft.planFile || '';
    if (draft.plan) {
      form.prompt = draft.plan;
    } else if (draft.planFile) {
      form.prompt = `请阅读并严格按照 ${draft.planFile} 中的方案完成实现，完成后运行相关测试并总结修改点。`;
    } else {
      form.prompt = '';
    }
  }

  if (nextState.liveStatus?.live?.threadId) {
    if (!watchThreadId || switchedSession) {
      watchThreadId = nextState.liveStatus.live.threadId;
    }
  } else if (switchedSession || !preserveUserPrompt) {
    watchThreadId = '';
  }

  // If a task is actively running or waiting for approval and user hasn't manually pinned Config tab,
  // jump straight to the Process tab so they immediately see Codex working.
  if (!userPinnedView && (isRunning() || isWaitingApproval())) {
    activeView = 'process';
  }

  ensurePolling();
}

function ensurePolling() {
  if (isRunning() || isWaitingApproval()) {
    if (pollTimer === null) {
      pollTimer = window.setInterval(() => {
        void pollLiveStatus();
      }, 1400);
    }
  } else if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }

  // Keep a lightweight 3s idle watch so tasks dispatched directly by Antigravity
  // (`codex_dispatch_direct`) automatically appear and start streaming in the open side pane.
  if (idleWatchTimer === null) {
    idleWatchTimer = window.setInterval(() => {
      void checkExternalDispatch();
    }, 3000);
  }
}

async function checkExternalDispatch() {
  if (document.hidden || idleWatchInFlight || pollInFlight) return;
  if (!state?.health?.connected) return;
  if (!activeSessionKey || activeSessionKey === 'default' || activeSessionKey.startsWith('pane-')) return;
  idleWatchInFlight = true;
  try {
    const res = await callTool<{ lastDispatch: ConsoleState['liveStatus']['lastDispatch'] }>(
      'app_check_session_dispatch',
      { sessionKey: activeSessionKey }
    );
    const latest = res?.lastDispatch;
    if (latest?.threadId && latest.dispatchedAt && latest.dispatchedAt > knownDispatchedAt) {
      knownDispatchedAt = latest.dispatchedAt;
      watchThreadId = latest.threadId;
      form.mode = 'resume';
      form.threadId = latest.threadId;
      if (latest.cwd) form.cwd = latest.cwd;
      notice = latest.forkedFromThreadId
        ? `检测到新派发的任务（原线程被占用，已自动 fork 继承全部上下文），正在实时同步...`
        : `检测到 Antigravity 新派发的 Codex 任务，正在实时同步...`;
      activeView = 'process';
      userPinnedView = true;
      await pollLiveStatus();
      void refreshThreadsOnly();
    }
  } catch {
    // Ignore transient errors quietly
  } finally {
    idleWatchInFlight = false;
  }
}

async function callTool<T = any>(name: string, args: Record<string, any> = {}): Promise<T> {
  const res = await app.callServerTool({ name, arguments: args });
  if (res.isError) {
    const text = (res.content || []).map((c: any) => c.text || '').join('\n');
    throw new Error(text || `Tool ${name} failed`);
  }
  return (res.structuredContent ?? {}) as T;
}

function persistPrefs() {
  void callTool('app_save_prefs', {
    sessionKey: activeSessionKey,
    cwd: form.cwd,
    mode: form.mode,
    threadId: form.threadId,
    model: form.model,
    effort: form.effort,
    fastMode: form.fastMode,
    autoReview: form.autoReview,
    sandbox: form.sandbox,
    approvalPolicy: form.approvalPolicy,
  }).catch(() => {});
}

function schedulePersistDraft() {
  if (draftSaveTimer !== null) window.clearTimeout(draftSaveTimer);
  draftSaveTimer = window.setTimeout(() => {
    void callTool('app_save_draft', {
      sessionKey: activeSessionKey,
      title: form.title,
      plan: form.prompt,
      planFile: form.planFile,
    }).catch(() => {});
  }, 450);
}

async function refreshState(autoStart = true, preserveUserPrompt = true, forceRefresh = false, forceBlank = false) {
  busyAction = 'refresh';
  errorBanner = '';
  render();
  try {
    const next = await callTool<ConsoleState>('app_get_state', {
      sessionKey: activeSessionKey,
      forceBlank,
      autoStart,
      forceRefresh,
      cwd: preserveUserPrompt ? (showAllWorkspacesThreads ? '' : form.cwd) : '',
      searchTerm: threadSearch,
      watchThreadId,
    });
    syncFormFromState(next, preserveUserPrompt);
    loading = false;
    await maybeTriggerAutoReview('catchup');
  } catch (e: any) {
    errorBanner = e?.message || String(e);
  } finally {
    busyAction = '';
    render();
  }
}

async function refreshThreadsOnly() {
  if (!state?.health?.connected) return;
  try {
    const res = await callTool<{ threads: ThreadItem[] }>('app_list_threads', {
      cwd: showAllWorkspacesThreads ? '' : form.cwd,
      searchTerm: threadSearch,
      limit: 40,
    });
    if (state) {
      state.threads = res.threads || [];
      render();
    }
  } catch (e: any) {
    errorBanner = e?.message || String(e);
    render();
  }
}

async function openThreadProcess(targetThreadId: string) {
  watchThreadId = targetThreadId;
  activeView = 'process';
  userPinnedView = true;
  busyAction = 'poll';
  render();
  try {
    const liveStatus = await callTool<ConsoleState['liveStatus']>('app_get_turn_live', {
      sessionKey: activeSessionKey,
      threadId: targetThreadId,
    });
    if (state) {
      state.liveStatus = liveStatus;
      ensurePolling();
    }
  } catch (e: any) {
    errorBanner = e?.message || String(e);
  } finally {
    busyAction = '';
    render();
  }
}

async function startServerNow() {
  busyAction = 'start';
  errorBanner = '';
  notice = '正在静默拉起并连接 codex app-server (ws://127.0.0.1:4500)...';
  render();
  try {
    const next = await callTool<ConsoleState>('app_ensure_server', {
      sessionKey: activeSessionKey,
    });
    syncFormFromState(next, true);
    notice = 'codex app-server 已连接就绪。';
  } catch (e: any) {
    errorBanner = e?.message || String(e);
    notice = '';
  } finally {
    busyAction = '';
    render();
  }
}

async function dispatchNow(customPrompt?: string, forceResumeThreadId?: string) {
  errorBanner = '';
  notice = '';
  const targetPrompt = (customPrompt ?? form.prompt).trim();
  const targetMode = forceResumeThreadId ? 'resume' : form.mode;
  const targetThreadId = forceResumeThreadId || (targetMode === 'resume' ? form.threadId.trim() : '');
  const targetCwd = (forceResumeThreadId ? state?.liveStatus?.live?.cwd || form.cwd : form.cwd).trim();

  if (!targetCwd) {
    errorBanner = '请先选择或输入工作区目录（Workspace）。';
    render();
    return;
  }
  if (targetMode === 'resume' && !targetThreadId) {
    errorBanner = '当前为“复用已有对话”模式，请在列表中选择一条历史对话，或切换为“新建对话”。';
    render();
    return;
  }
  if (!targetPrompt) {
    errorBanner = '请输入要交给 Codex 执行的方案或指令。';
    render();
    return;
  }

  const selectedModel = getSelectedModel();
  busyAction = 'dispatch';
  render();
  try {
    const res = await callTool<{
      record: ConsoleState['liveStatus']['lastDispatch'];
      liveStatus: ConsoleState['liveStatus'];
    }>('app_dispatch_task', {
      sessionKey: activeSessionKey,
      cwd: targetCwd,
      mode: targetMode,
      threadId: targetThreadId,
      model: form.model || selectedModel?.model || '',
      effort: form.effort || selectedModel?.defaultReasoningEffort || 'medium',
      fastMode: form.fastMode,
      autoReview: form.autoReview,
      serviceTier: form.fastMode ? selectedModel?.fastTierId || 'fast' : null,
      sandbox: form.sandbox,
      approvalPolicy: form.approvalPolicy,
      prompt: targetPrompt,
    });

    if (state) {
      state.liveStatus = res.liveStatus;
    }
    if (res.record?.threadId) {
      form.mode = 'resume';
      form.threadId = res.record.threadId;
      watchThreadId = res.record.threadId;
      if ((res.record as any).dispatchedAt) {
        knownDispatchedAt = (res.record as any).dispatchedAt;
      }
    }
    if (forceResumeThreadId) {
      followupText = '';
    }
    // Automatically jump to Live Process view so the user watches Codex step by step!
    activeView = 'process';
    userPinnedView = true;
    const willAutoReview = form.autoReview && Boolean(app.getHostCapabilities()?.message);
    const forkNote = res.record?.forkedFromThreadId
      ? `（原线程 ${res.record.forkedFromThreadId.slice(0, 8)} 被其他客户端占用，已自动 fork 继承全部历史上下文）`
      : '';
    notice = `已派发给 Codex${forkNote}（${res.record?.model || 'default'} / ${res.record?.effort || 'default'}${res.record?.serviceTier ? ` / ${res.record.serviceTier}` : ''}）。${willAutoReview ? '完成后将自动通知 Antigravity 验收。' : ''}`;
    ensurePolling();
    void refreshThreadsOnly();
  } catch (e: any) {
    errorBanner = e?.message || String(e);
  } finally {
    busyAction = '';
    render();
  }
}

async function respondApprovalNow(requestId: string, decision: 'accept' | 'acceptForSession' | 'decline') {
  busyAction = 'approval';
  errorBanner = '';
  render();
  try {
    await callTool('app_respond_request', { requestId, decision });
    notice = decision === 'decline' ? '已拒绝该审批请求。' : '已批准，Codex 继续执行中...';
    await pollLiveStatus();
  } catch (e: any) {
    errorBanner = e?.message || String(e);
  } finally {
    busyAction = '';
    render();
  }
}

async function submitUserInputNow(req: PendingApproval) {
  const drafts = userInputDrafts[req.requestId] || {};
  const answers: Record<string, string[]> = {};
  for (const q of req.questions || []) {
    const val = (drafts[q.id] || '').trim();
    if (!val) {
      errorBanner = `请先回答问题：${q.header || q.question}`;
      render();
      return;
    }
    answers[q.id] = [val];
  }
  busyAction = 'approval';
  errorBanner = '';
  render();
  try {
    await callTool('app_respond_request', { requestId: req.requestId, answers });
    delete userInputDrafts[req.requestId];
    notice = '已提交回答，Codex 继续执行中...';
    await pollLiveStatus();
  } catch (e: any) {
    errorBanner = e?.message || String(e);
  } finally {
    busyAction = '';
    render();
  }
}

async function maybeNotifyPendingRequests() {
  if (!form.autoReview || !app.getHostCapabilities()?.message) return;
  const live = state?.liveStatus?.live;
  const pending = live?.pendingApprovals || [];
  if (!live?.threadId || pending.length === 0) return;

  const fresh = pending.filter((r) => !notifiedRequestIds.has(r.requestId));
  if (fresh.length === 0) return;
  for (const r of fresh) notifiedRequestIds.add(r.requestId);

  const summaryItems = fresh.map((r) => {
    if (r.kind === 'userInput') {
      const qs = (r.questions || []).map((q) => q.question || q.header).filter(Boolean).join('；');
      return `咨询框(requestId=${r.requestId}): ${qs.slice(0, 140)}`;
    }
    const target = r.command || r.reason || r.grantRoot || r.kind;
    return `权限审批(${r.kind}, requestId=${r.requestId}): ${String(target).slice(0, 140)}`;
  });

  const msg = `[Codex Bridge 托管响应] Codex 在执行中暂停并等待响应（threadId: \`${live.threadId}\`）：${summaryItems.join(' | ')}。请立即调用 \`invoke_subagent\` 派发独立的 **Codex Supervisor** 子 Agent（不要在主对话中轮询或展开日志）：由子 Agent 调 \`codex_get_status\` 读取完整问题/权限详情，对照已定方案直接调用 \`codex_respond_request\` 代答/放行（仅高危操作或超出原方案边界时才上报本对话向用户确认），并调用 \`codex_wait_for_event\` 继续监管至完成。`;
  try {
    await app.sendMessage({
      role: 'user',
      content: [{ type: 'text', text: msg }],
    });
    notice = '检测到 Codex 弹窗请求，已自动委托 Antigravity 子 Agent 处理。';
    render();
  } catch {
    // User can still respond manually in the side pane.
  }
}

async function maybeTriggerAutoReview(source: 'live' | 'catchup') {
  if (autoReviewClaimInFlight) return;
  if (!form.autoReview || !app.getHostCapabilities()?.message) return;
  const lastDispatch = state?.liveStatus?.lastDispatch;
  const live = state?.liveStatus?.live;
  if (!lastDispatch || !live) return;
  if (lastDispatch.autoReview === false) return;
  if (lastDispatch.reviewNotifiedAt) return;
  if (live.status !== 'completed') return;
  if (live.threadId !== lastDispatch.threadId) return;
  if (lastDispatch.turnId && live.turnId && live.turnId !== lastDispatch.turnId) return;

  autoReviewClaimInFlight = true;
  try {
    const claim = await callTool<{ claimed: boolean; reviewNotifiedAt?: number }>('app_mark_reviewed', {
      sessionKey: activeSessionKey,
      threadId: live.threadId,
      turnId: live.turnId || lastDispatch.turnId || '',
    });
    if (!claim?.claimed) return;
    lastDispatch.reviewNotifiedAt = claim.reviewNotifiedAt || Date.now();
    notice =
      source === 'catchup'
        ? '检测到切走期间 Codex 已完成执行，正在自动通知 Antigravity 验收...'
        : 'Codex 已完成执行，正在自动通知 Antigravity 进行验收...';
    render();
    await askAntigravityToReview(true);
  } catch {
    // Ignore transient errors; user can still click manual review button.
  } finally {
    autoReviewClaimInFlight = false;
  }
}

function updateProcessTabBadge() {
  const tabBtn = document.getElementById('tab-process');
  if (!tabBtn) return;
  const live = state?.liveStatus?.live;
  const running = isRunning();
  const waitingApproval = isWaitingApproval();
  const dot = waitingApproval
    ? `<span class="dot pulse" style="color:var(--warning);"></span>`
    : running
      ? `<span class="dot pulse" style="color:var(--accent);"></span>`
      : '';
  const count = live?.timeline?.length ? ` (${live.timeline.length})` : '';
  tabBtn.innerHTML = `${dot}实时过程${count}`;
}

async function pollLiveStatus() {
  const targetId = watchThreadId || state?.liveStatus?.live?.threadId || state?.liveStatus?.lastDispatch?.threadId || '';
  if (pollInFlight || !targetId) return;
  pollInFlight = true;
  try {
    const liveStatus = await callTool<ConsoleState['liveStatus']>('app_get_turn_live', {
      sessionKey: activeSessionKey,
      threadId: targetId,
    });
    if (state) {
      // If a newer dispatch arrived for this conversation (e.g. via codex_dispatch_direct),
      // immediately switch over to follow the new thread instead of staying stuck on the old one.
      const latestDispatch = liveStatus?.lastDispatch;
      if (
        latestDispatch?.threadId &&
        latestDispatch.dispatchedAt &&
        latestDispatch.dispatchedAt > knownDispatchedAt &&
        latestDispatch.threadId !== targetId
      ) {
        knownDispatchedAt = latestDispatch.dispatchedAt;
        watchThreadId = latestDispatch.threadId;
        form.mode = 'resume';
        form.threadId = latestDispatch.threadId;
        const freshStatus = await callTool<ConsoleState['liveStatus']>('app_get_turn_live', {
          sessionKey: activeSessionKey,
          threadId: latestDispatch.threadId,
        });
        state.liveStatus = freshStatus;
        notice = '已自动切换到本对话最新派发的 Codex 任务。';
        ensurePolling();
        await maybeTriggerAutoReview('live');
        render();
        return;
      }

      if (latestDispatch?.dispatchedAt && latestDispatch.dispatchedAt > knownDispatchedAt) {
        knownDispatchedAt = latestDispatch.dispatchedAt;
      }
      state.liveStatus = liveStatus;
      ensurePolling();
      await maybeNotifyPendingRequests();
      await maybeTriggerAutoReview('live');
      if (activeView === 'config') {
        // Avoid replacing the Config DOM (and resetting textarea scroll/focus) during background polls.
        updateProcessTabBadge();
      } else {
        render();
      }
    }
  } catch {
    // Keep polling quietly on transient errors
  } finally {
    pollInFlight = false;
  }
}

async function interruptNow() {
  const live = state?.liveStatus?.live;
  if (!live?.threadId || !live?.turnId) return;
  busyAction = 'interrupt';
  render();
  try {
    await callTool('app_interrupt_turn', {
      threadId: live.threadId,
      turnId: live.turnId,
    });
    await pollLiveStatus();
    notice = '已发送中断请求。';
  } catch (e: any) {
    errorBanner = e?.message || String(e);
  } finally {
    busyAction = '';
    render();
  }
}

async function askAntigravityToReview(alreadyClaimed = false) {
  const live = state?.liveStatus?.live;
  const lastDispatch = state?.liveStatus?.lastDispatch;
  const cwd = live?.cwd || lastDispatch?.cwd || form.cwd;
  if (!alreadyClaimed && live?.threadId && lastDispatch && !lastDispatch.reviewNotifiedAt) {
    void callTool('app_mark_reviewed', {
      sessionKey: activeSessionKey,
      threadId: live.threadId,
      turnId: live.turnId || lastDispatch.turnId || '',
    }).catch(() => {});
    lastDispatch.reviewNotifiedAt = Date.now();
  }
  const msg = live?.threadId
    ? `[Codex Bridge 隔离验收] Codex 已在工作区 \`${cwd}\` 执行完任务（threadId: \`${live.threadId}\`）。请直接调用 \`invoke_subagent\` 派发一个独立的 **Code Reviewer** 子 Agent 在隔离上下文中完成 \`codex_get_status\`、完整 \`git diff\` 审阅与测试验证，并**只向本主对话返回 10 行以内的精简验收结论**（严禁在主对话上下文中展开大段 diff 或测试日志）。`
    : `[Codex Bridge 隔离验收] 请派发独立的 **Code Reviewer** 子 Agent 检查工作区 \`${cwd}\` 的 \`git diff\` 并验证 Codex 的修改，仅向主对话返回精简验收结论。`;
  try {
    await app.sendMessage({
      role: 'user',
      content: [{ type: 'text', text: msg }],
    });
    notice = '已通知 Antigravity 派发子 Agent 进行隔离验收。';
    render();
  } catch (e: any) {
    errorBanner = e?.message || String(e);
    render();
  }
}

function copyRemoteCommand() {
  const cmd = state?.health?.remoteCommand || 'codex --remote ws://127.0.0.1:4500';
  if (navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(cmd).then(() => {
      copiedRemote = true;
      render();
      window.setTimeout(() => {
        copiedRemote = false;
        render();
      }, 1800);
    });
  }
}

function renderTimelineItem(item: TimelineItem, liveCommandOutput = ''): string {
  switch (item.type) {
    case 'message':
      return `
        <div class="step-card message">
          <div class="step-head">
            <strong>Codex 回复</strong>
          </div>
          <div class="step-body md-body">${renderMarkdown(item.text || '')}</div>
        </div>
      `;
    case 'reasoning': {
      const dKey = `reason:${item.id}`;
      return `
        <div class="step-card reasoning">
          <details data-detail-key="${esc(dKey)}" ${expandedDetailKeys.has(dKey) ? 'open' : ''}>
            <summary>思考摘要</summary>
            <div class="step-body md-body" style="margin-top:6px;">${renderMarkdown(item.text || '')}</div>
          </details>
        </div>
      `;
    }
    case 'plan':
      return `
        <div class="step-card">
          <div class="step-head"><strong>执行计划</strong></div>
          <div class="step-body md-body">${renderMarkdown(item.text || '')}</div>
        </div>
      `;
    case 'command': {
      const st = item.status || 'completed';
      const isActiveCmd = st === 'inProgress';
      const badgeCls = isActiveCmd ? 'busy' : st === 'failed' ? 'offline' : 'online';
      const statusTxt = isActiveCmd
        ? '执行中'
        : item.exitCode !== null && item.exitCode !== undefined
          ? `exit ${item.exitCode}`
          : st;
      const effectiveOutput = isActiveCmd && liveCommandOutput && liveCommandOutput.length > (item.output?.length || 0)
        ? liveCommandOutput
        : item.output || '';
      const dKey = `cmd:${item.id}`;
      const openByDefault = isActiveCmd || expandedDetailKeys.has(dKey);
      return `
        <div class="step-card command ${esc(st)}">
          <div class="step-head">
            <span class="status-pill ${badgeCls}" style="padding:1px 6px;">
              ${isActiveCmd ? '<span class="dot pulse"></span>' : ''}
              ${esc(statusTxt)}
            </span>
            <span class="hint mono">${esc(formatDuration(item.durationMs))}</span>
          </div>
          <div class="step-cmd">$ ${esc(item.command || '')}</div>
          ${
            effectiveOutput
              ? `<details data-detail-key="${esc(dKey)}" ${openByDefault ? 'open' : ''}>
                   <summary>输出日志 (${effectiveOutput.length} 字符)</summary>
                   <pre class="step-pre">${esc(effectiveOutput)}</pre>
                 </details>`
              : ''
          }
        </div>
      `;
    }
    case 'fileChange': {
      const files = item.files || [];
      return `
        <div class="step-card fileChange">
          <div class="step-head">
            <strong>文件改动 (${files.length})</strong>
            <span class="badge">${esc(item.status || 'done')}</span>
          </div>
          ${files
            .map((f, idx) => {
              const dKey = `diff:${item.id}:${idx}`;
              return `
              <div>
                <div class="row" style="justify-content:space-between;">
                  <span class="mono" style="font-size:11.5px; word-break:break-all;">${esc(f.path)}</span>
                  <span class="badge">${esc(f.kind)}</span>
                </div>
                ${
                  f.diff
                    ? `<details data-detail-key="${esc(dKey)}" ${expandedDetailKeys.has(dKey) ? 'open' : ''}>
                         <summary>查看 Diff</summary>
                         <pre class="step-pre">${esc(f.diff)}</pre>
                       </details>`
                    : ''
                }
              </div>
            `;
            })
            .join('')}
        </div>
      `;
    }
    case 'tool':
      return `
        <div class="step-card">
          <div class="step-head">
            <span class="mono">${esc(item.name || 'tool')}</span>
            <span class="badge">${esc(item.status || 'done')} ${esc(formatDuration(item.durationMs))}</span>
          </div>
        </div>
      `;
    default:
      return '';
  }
}

function renderFinishedCommandGroup(cmds: TimelineItem[], groupKey: string): string {
  const okCount = cmds.filter((c) => c.status !== 'failed' && (c.exitCode === null || c.exitCode === undefined || c.exitCode === 0)).length;
  const failCount = cmds.length - okCount;
  const totalMs = cmds.reduce((acc, c) => acc + (typeof c.durationMs === 'number' ? c.durationMs : 0), 0);
  const isOpen = expandedDetailKeys.has(groupKey);
  return `
    <details class="cmd-group" data-detail-key="${esc(groupKey)}" ${isOpen ? 'open' : ''}>
      <summary>
        <span class="cmd-group-left">
          <span class="cmd-group-caret">▶</span>
          <strong>已执行 ${cmds.length} 条指令</strong>
          ${okCount > 0 ? `<span class="status-pill online" style="padding:1px 6px;">✓ ${okCount}</span>` : ''}
          ${failCount > 0 ? `<span class="status-pill offline" style="padding:1px 6px;">✕ ${failCount}</span>` : ''}
        </span>
        <span class="hint mono">${totalMs > 0 ? esc(formatDuration(totalMs)) : ''}</span>
      </summary>
      <div class="cmd-group-list">
        ${cmds.map((c) => renderTimelineItem(c)).join('')}
      </div>
    </details>
  `;
}

function renderTimeline(timeline: TimelineItem[], live: LiveRun | undefined): string {
  const htmlParts: string[] = [];
  const liveCmdOut = live?.commandOutput || '';
  let i = 0;

  while (i < timeline.length) {
    const item = timeline[i];
    if (item.type !== 'command') {
      // Messages (Codex replies), file changes, plans, etc. are never collapsed into command groups.
      htmlParts.push(renderTimelineItem(item));
      i++;
      continue;
    }

    // Collect a contiguous run of command items.
    const run: TimelineItem[] = [];
    while (i < timeline.length && timeline[i].type === 'command') {
      run.push(timeline[i]);
      i++;
    }

    const finished = run.filter((c) => (c.status || 'completed') !== 'inProgress');
    const active = run.filter((c) => c.status === 'inProgress');
    const hasTrailingLiveCmd = Boolean(live?.activeCommand && i === timeline.length && isRunning());

    if (finished.length >= 2 || (finished.length >= 1 && (active.length > 0 || hasTrailingLiveCmd))) {
      const groupKey = `cmdgrp:${finished[0].id || i}`;
      htmlParts.push(renderFinishedCommandGroup(finished, groupKey));
    } else if (finished.length === 1) {
      htmlParts.push(renderTimelineItem(finished[0]));
    }

    for (const act of active) {
      htmlParts.push(renderTimelineItem(act, liveCmdOut));
    }
  }

  return htmlParts.join('');
}

function renderProcessView(
  health: ConsoleState['health'],
  threads: ThreadItem[],
  live: LiveRun | undefined,
  lastDispatch: ConsoleState['liveStatus']['lastDispatch'],
  canSendMessage: boolean
): string {
  const running = isRunning();
  const waitingApproval = isWaitingApproval();
  const approvals = live?.pendingApprovals || [];
  const timeline = live?.timeline || [];
  const planSteps = live?.planSteps || [];

  const statusPillClass = waitingApproval
    ? 'warning'
    : running
      ? 'busy'
      : live?.status === 'completed'
        ? 'online'
        : live?.status === 'failed'
          ? 'offline'
          : '';
  const hasUserInput = approvals.some((a) => a.kind === 'userInput') || Boolean(live?.activeFlags?.includes('waitingOnUserInput'));
  const statusPillText = waitingApproval
    ? hasUserInput
      ? '等待回复'
      : '等待审批'
    : running
      ? '处理中'
      : live?.status === 'completed'
        ? '已完成'
        : live?.status === 'failed'
          ? '失败'
          : live?.status === 'interrupted'
            ? '已中断'
            : live?.status || '空闲';

  const currentWatchId = live?.threadId || watchThreadId || '';
  const selectableThreads = [...threads];
  if (currentWatchId && !selectableThreads.some((t) => t.id === currentWatchId)) {
    selectableThreads.unshift({
      id: currentWatchId,
      cwd: live?.cwd || '',
      name: live?.threadName || `当前线程 (${currentWatchId.slice(0, 8)})`,
      preview: '',
      updatedAt: 0,
      status: live?.status || '',
      gitBranch: null,
    });
  }

  return `
    <div class="card">
      <div class="card-header">
        <div class="row">
          <span class="section-label">查看对话</span>
          ${
            live
              ? `<span class="status-pill ${statusPillClass}">
                   <span class="dot ${running || waitingApproval ? 'pulse' : ''}"></span>
                   ${esc(statusPillText)}
                 </span>`
              : ''
          }
        </div>
        <div class="row">
          ${
            live && (running || waitingApproval) && live.turnId
              ? `<button type="button" class="danger btn-mini" id="btn-interrupt" ${busyAction === 'interrupt' ? 'disabled' : ''}>中断</button>`
              : ''
          }
          <button type="button" class="btn-mini" id="btn-poll-live" ${!currentWatchId ? 'disabled' : ''}>刷新过程</button>
          ${
            live && canSendMessage
              ? `<button type="button" class="primary btn-mini" id="btn-review">通知验收</button>`
              : ''
          }
        </div>
      </div>

      <select id="sel-watch-thread">
        <option value="">-- 选择要查看处理过程的 Codex 对话 --</option>
        ${selectableThreads
          .map((t) => {
            const activeMark = t.status === 'active' ? '● ' : '';
            return `<option value="${esc(t.id)}" ${t.id === currentWatchId ? 'selected' : ''}>${esc(activeMark + t.name)} (${esc(t.id.slice(0, 8))})</option>`;
          })
          .join('')}
      </select>

      ${
        live
          ? `<div class="hint mono">${esc(live.cwd || lastDispatch?.cwd || '')}${
              lastDispatch && lastDispatch.threadId === live.threadId
                ? ` · ${esc(lastDispatch.model || 'default')} / ${esc(lastDispatch.effort || 'default')}${lastDispatch.serviceTier ? ` / ${esc(lastDispatch.serviceTier)}` : ''}`
                : ''
            } · ${timeline.length} 步</div>`
          : `<div class="hint">尚未选择或派发任务。可在「配置与派发」页派发新任务，或在上方下拉框选一条已有 Codex 对话查看实时处理过程。</div>`
      }

      ${live?.error ? `<div class="alert error">${esc(live.error)}</div>` : ''}

      ${
        approvals.length > 0
          ? approvals
              .map((a) => {
                if (a.kind === 'userInput') {
                  const drafts = userInputDrafts[a.requestId] || {};
                  return `
              <div class="approval-card">
                <div class="approval-title">💬 Codex 咨询提问（等待回复）</div>
                ${(a.questions || [])
                  .map((q) => {
                    const currentVal = drafts[q.id] || '';
                    return `
                    <div class="field" style="gap:5px;">
                      <label>${q.header ? `[${esc(q.header)}] ` : ''}${esc(q.question)}</label>
                      ${
                        Array.isArray(q.options) && q.options.length > 0
                          ? `<div class="pills">
                              ${q.options
                                .map(
                                  (opt) => `
                                  <button
                                    type="button"
                                    class="pill-btn ${currentVal === opt.label ? 'active' : ''}"
                                    data-ui-req="${esc(a.requestId)}"
                                    data-ui-qid="${esc(q.id)}"
                                    data-ui-opt="${esc(opt.label)}"
                                    title="${esc(opt.description)}"
                                  >${esc(opt.label)}</button>`
                                )
                                .join('')}
                            </div>`
                          : ''
                      }
                      <input
                        type="text"
                        data-ui-input-req="${esc(a.requestId)}"
                        data-ui-input-qid="${esc(q.id)}"
                        value="${esc(currentVal)}"
                        placeholder="${q.options?.length ? '点选上方选项或直接输入自定义回复...' : '请输入回复...'}"
                      />
                    </div>
                  `;
                  })
                  .join('')}
                <div class="row" style="justify-content:flex-end;">
                  <button type="button" class="primary btn-mini" data-submit-ui="${esc(a.requestId)}" ${busyAction === 'approval' ? 'disabled' : ''}>提交回答</button>
                </div>
              </div>
            `;
                }
                const kindLabel =
                  a.kind === 'fileChange'
                    ? '文件修改'
                    : a.kind === 'permissions'
                      ? '扩展权限'
                      : '命令执行';
                return `
              <div class="approval-card">
                <div class="approval-title">
                  ⚠ Codex 请求审批（${esc(kindLabel)}）
                </div>
                ${a.reason ? `<div class="hint" style="color:var(--text-1);">${esc(a.reason)}</div>` : ''}
                ${a.command ? `<div class="approval-cmd">$ ${esc(a.command)}</div>` : ''}
                ${a.grantRoot ? `<div class="approval-cmd">${esc(a.grantRoot)}</div>` : ''}
                ${a.kind === 'permissions' && a.permissions ? `<div class="approval-cmd">${esc(JSON.stringify(a.permissions))}</div>` : ''}
                <div class="row" style="flex-wrap:wrap;">
                  <button type="button" class="primary btn-mini" data-approve-id="${esc(a.requestId)}" data-approve-dec="accept" ${busyAction === 'approval' ? 'disabled' : ''}>允许一次</button>
                  <button type="button" class="btn-mini" data-approve-id="${esc(a.requestId)}" data-approve-dec="acceptForSession" ${busyAction === 'approval' ? 'disabled' : ''}>本会话全部允许</button>
                  <button type="button" class="danger btn-mini" data-approve-id="${esc(a.requestId)}" data-approve-dec="decline" ${busyAction === 'approval' ? 'disabled' : ''}>拒绝</button>
                </div>
              </div>
            `;
              })
              .join('')
          : waitingApproval
            ? `<div class="approval-card">
                 <div class="approval-title">⚠ 该线程当前暂停在「${hasUserInput ? '等待用户回复' : '等待审批'}」</div>
                 <div class="hint" style="color:var(--text-1);">
                   请求发生在本面板重连之前。请在终端运行 <code class="mono">${esc(health.remoteCommand)}</code> 完成交互，或点右上角「中断」后继续。
                 </div>
               </div>`
            : ''
      }

      ${
        planSteps.length > 0
          ? `<div class="plan-list">
               <div class="section-label">执行步骤清单</div>
               ${planSteps
                 .map((s) => {
                   const icon = s.status === 'completed' ? '✓' : s.status === 'inProgress' ? '▶' : '○';
                   return `<div class="plan-item"><span>${icon}</span><span>${esc(s.step)}</span></div>`;
                 })
                 .join('')}
             </div>`
          : ''
      }

      ${
        live
          ? `
        <div class="timeline" id="timeline-box">
          ${
            timeline.length === 0
              ? `<div class="hint" style="padding:8px 4px;">${running ? 'Codex 正在初始化并读取上下文...' : '该轮次暂无处理步骤记录。'}</div>`
              : renderTimeline(timeline, live)
          }
          ${
            running &&
            !timeline.some((it) => it.type === 'command' && it.status === 'inProgress') &&
            (live.activeCommand || live.commandOutput || live.reasoning || live.agentMessage)
              ? `<div class="step-card command inProgress">
                   <div class="step-head">
                     <span class="status-pill busy" style="padding:1px 6px;"><span class="dot pulse"></span>${live.activeCommand ? '正在执行指令' : '实时流输出'}</span>
                     ${live.activeCommand ? '' : ''}
                   </div>
                   ${live.activeCommand ? `<div class="step-cmd">$ ${esc(live.activeCommand)}</div>` : ''}
                   ${
                     live.commandOutput || live.reasoning || live.agentMessage
                       ? `<pre class="step-pre">${esc((live.commandOutput || live.reasoning || live.agentMessage || '').slice(-1500))}</pre>`
                       : ''
                   }
                 </div>`
              : ''
          }
        </div>

        <div class="followup-bar">
          <input type="text" id="inp-followup" value="${esc(followupText)}" placeholder="直接向当前 Codex 对话追加指令..." />
          <button type="button" class="primary btn-mini" id="btn-send-followup" ${!health.connected || busyAction ? 'disabled' : ''}>发送</button>
        </div>
      `
          : ''
      }
    </div>
  `;
}

function render() {
  const root = document.getElementById('root');
  if (!root) return;

  // Snapshot scroll positions, manual textarea height, and focused input state before re-rendering
  const prevWinScrollY = window.scrollY;
  const prevPrompt = document.getElementById('txt-prompt') as HTMLTextAreaElement | null;
  const prevPromptScrollTop = prevPrompt ? prevPrompt.scrollTop : null;
  const prevPromptHeight = prevPrompt ? prevPrompt.style.height : '';
  const prevThreadList = document.querySelector('.thread-list') as HTMLElement | null;
  const prevThreadListScrollTop = prevThreadList ? prevThreadList.scrollTop : null;
  const activeEl = document.activeElement as (HTMLInputElement | HTMLTextAreaElement | null);
  const prevFocusId =
    activeEl && (activeEl.tagName === 'TEXTAREA' || (activeEl.tagName === 'INPUT' && activeEl.type === 'text'))
      ? activeEl.id
      : '';
  const prevSelStart = prevFocusId ? activeEl?.selectionStart ?? null : null;
  const prevSelEnd = prevFocusId ? activeEl?.selectionEnd ?? null : null;

  if (loading && !state) {
    root.innerHTML = `
      <div class="shell">
        <div class="card">
          <div class="row">
            <span class="status-pill busy"><span class="dot pulse"></span> 正在连接 Codex App Server...</span>
          </div>
          <div class="hint">首次打开会自动检测并静默拉起 ws://127.0.0.1:4500</div>
        </div>
      </div>
    `;
    return;
  }

  const health = state?.health || {
    wsUrl: 'ws://127.0.0.1:4500',
    remoteCommand: 'codex --remote ws://127.0.0.1:4500',
    connected: false,
    lastError: null,
  };
  const models = state?.models || [];
  const selectedModel = getSelectedModel();
  const efforts = selectedModel?.supportedReasoningEfforts || [];
  const activeEffortObj = efforts.find((e) => e.reasoningEffort === form.effort);
  const workspaces = state?.workspaces || [];
  const threads = state?.threads || [];
  const savedSessions = state?.savedSessions || [];
  const isEphemeralPane = activeSessionKey.startsWith('pane-') || activeSessionKey === 'default';
  const live = state?.liveStatus?.live;
  const lastDispatch = state?.liveStatus?.lastDispatch;
  const canSendMessage = Boolean(app.getHostCapabilities()?.message);

  const wsOptions = new Set<string>();
  if (form.cwd) wsOptions.add(form.cwd);
  for (const w of workspaces) wsOptions.add(w.cwd);

  const statusClass = busyAction === 'start' ? 'busy' : health.connected ? 'online' : 'offline';
  const statusText = busyAction === 'start'
    ? '启动中...'
    : health.connected
      ? `在线`
      : '未连接';

  const running = isRunning();
  const waitingApproval = isWaitingApproval();

  root.innerHTML = `
    <div class="shell">
      <!-- Top Status Bar -->
      <div class="topbar">
        <div class="brand">
          <span class="brand-title">Codex Bridge</span>
          <span class="status-pill ${statusClass}">
            <span class="dot ${statusClass === 'busy' || running ? 'pulse' : ''}"></span>
            ${esc(statusText)}
          </span>
        </div>
        <div class="topbar-actions">
          <button type="button" class="remote-chip" id="btn-copy-remote" title="点击复制并在终端执行，即可实时查看和接管 Codex">
            <span>${copiedRemote ? '✓ 已复制' : '⌘ codex --remote'}</span>
          </button>
          ${
            !health.connected
              ? `<button type="button" class="primary btn-mini" id="btn-start-server" ${busyAction ? 'disabled' : ''}>启动</button>`
              : `<button type="button" class="btn-mini" id="btn-refresh" ${busyAction ? 'disabled' : ''}>刷新</button>`
          }
        </div>
      </div>

      <!-- Primary View Tabs -->
      <div class="view-tabs">
        <button type="button" id="tab-config" class="${activeView === 'config' ? 'active' : ''}">
          配置与派发
        </button>
        <button type="button" id="tab-process" class="${activeView === 'process' ? 'active' : ''}">
          ${
            waitingApproval
              ? `<span class="dot pulse" style="color:var(--warning);"></span>`
              : running
                ? `<span class="dot pulse" style="color:var(--accent);"></span>`
                : ''
          }
          实时过程${live?.timeline?.length ? ` (${live.timeline.length})` : ''}
        </button>
      </div>

      ${errorBanner ? `<div class="alert error">${esc(errorBanner)}</div>` : ''}
      ${!errorBanner && health.lastError && !health.connected ? `<div class="alert error">${esc(health.lastError)}</div>` : ''}
      ${notice ? `<div class="alert info">${esc(notice)}</div>` : ''}
      ${
        savedSessions.length > 0
          ? `<div class="card" style="padding:8px 10px; gap:6px;">
               <div class="row" style="justify-content:space-between; flex-wrap:wrap;">
                 <span class="hint">
                   ${
                     isEphemeralPane
                       ? '当前为手动打开的临时面板（关闭重开后可在此一键恢复原对话内容）'
                       : `已关联对话：<code class="mono">${esc(activeSessionKey.slice(0, 8))}</code>`
                   }
                 </span>
                 ${
                   isEphemeralPane && canSendMessage
                     ? `<button type="button" class="btn-mini" id="btn-sync-current-conv" title="让当前 Antigravity 对话重新同步方案到本面板">同步当前对话</button>`
                     : ''
                 }
               </div>
               <select id="sel-saved-session">
                 <option value="">${isEphemeralPane ? '-- 选择要恢复的已有 Antigravity 对话内容 --' : '-- 切换其他已保存对话 / 新建空白面板 --'}</option>
                 ${!isEphemeralPane ? `<option value="__new_blank__">+ 切回全新空白临时面板</option>` : ''}
                 ${savedSessions
                   .map((s) => {
                     const selected = s.sessionKey === activeSessionKey;
                     const tag = s.threadId ? ' · 已绑线程' : s.hasPlan ? ' · 有方案' : '';
                     return `<option value="${esc(s.sessionKey)}" ${selected ? 'selected' : ''}>${esc(s.title)} (${esc(s.sessionKey.slice(0, 8))}${esc(tag)})</option>`;
                   })
                   .join('')}
               </select>
             </div>`
          : ''
      }

      ${
        activeView === 'process'
          ? renderProcessView(health, threads, live, lastDispatch, canSendMessage)
          : `
      <!-- Workspace & Thread -->
      <div class="card">
        <div class="card-header">
          <span class="section-label">1. 工作区与对话</span>
          <div class="segmented">
            <button type="button" id="btn-mode-new" class="${form.mode === 'new' ? 'active' : ''}">新建对话</button>
            <button type="button" id="btn-mode-resume" class="${form.mode === 'resume' ? 'active' : ''}">复用已有对话</button>
          </div>
        </div>

        <div class="grid-2">
          <div class="field">
            <label for="sel-ws">快速选择工作区</label>
            <select id="sel-ws">
              <option value="">-- 选择常用工作区 --</option>
              ${[...wsOptions]
                .map((cwd) => {
                  const wsInfo = workspaces.find((w) => w.cwd === cwd);
                  const suffix = wsInfo ? ` (${wsInfo.threadCount} 条)` : '';
                  return `<option value="${esc(cwd)}" ${cwd === form.cwd ? 'selected' : ''}>${esc(cwd + suffix)}</option>`;
                })
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="inp-cwd">工作区绝对路径</label>
            <input type="text" id="inp-cwd" class="mono" value="${esc(form.cwd)}" placeholder="例如 D:\\code\\my-project" />
          </div>
        </div>

        ${
          form.mode === 'resume'
            ? `
          ${
            form.threadId
              ? `<div class="hint">当前默认续接：<span class="badge mono">${esc(form.threadId.slice(0, 8))}</span> ${esc(
                  threads.find((t) => t.id === form.threadId)?.name ||
                    (live?.threadId === form.threadId ? live.threadName || '' : '')
                )}</div>`
              : ''
          }
          <div class="row">
            <input type="text" id="inp-thread-search" value="${esc(threadSearch)}" placeholder="搜索历史对话..." />
            <label class="row hint" style="flex-shrink:0; cursor:pointer;">
              <input type="checkbox" id="chk-all-ws" ${showAllWorkspacesThreads ? 'checked' : ''} />
              全部
            </label>
          </div>
          <div class="thread-list">
            ${
              threads.length === 0
                ? `<div class="hint" style="padding: 8px 4px;">该工作区暂无历史对话，可勾选“全部”或切换为“新建对话”。</div>`
                : threads
                    .map((t) => {
                      const sel = t.id === form.threadId;
                      return `
                        <div class="thread-row">
                          <button type="button" class="thread-item ${sel ? 'selected' : ''}" data-thread-id="${esc(t.id)}" data-thread-cwd="${esc(t.cwd)}">
                            <div class="thread-top">
                              <span class="thread-name">${t.status === 'active' ? '● ' : ''}${esc(t.name)}</span>
                              <span class="hint">${esc(formatRelTime(t.updatedAt))}</span>
                            </div>
                            <div class="thread-meta">
                              <span class="mono">${esc(t.id.slice(0, 8))}</span>
                              ${t.gitBranch ? `<span class="badge">${esc(t.gitBranch)}</span>` : ''}
                              ${showAllWorkspacesThreads && t.cwd ? `<span class="mono">${esc(t.cwd)}</span>` : ''}
                            </div>
                          </button>
                          <button type="button" class="btn-mini" data-watch-thread="${esc(t.id)}" title="查看该对话的处理过程">过程</button>
                        </div>
                      `;
                    })
                    .join('')
            }
          </div>
        `
            : `<div class="hint">将在 <code class="mono">${esc(form.cwd || '所选工作区')}</code> 中创建全新 Codex 对话。</div>`
        }
      </div>

      <!-- Model, Effort & Fast Mode -->
      <div class="card">
        <div class="card-header">
          <span class="section-label">2. 模型与推理配置</span>
          ${selectedModel?.isDefault ? `<span class="badge">默认模型</span>` : ''}
        </div>

        <div class="grid-2">
          <div class="field">
            <label for="sel-model">模型类型</label>
            <select id="sel-model" ${models.length === 0 ? 'disabled' : ''}>
              ${
                models.length === 0
                  ? `<option value="">未获取到模型列表</option>`
                  : models
                      .map(
                        (m) =>
                          `<option value="${esc(m.model)}" ${m.model === form.model || m.id === form.model ? 'selected' : ''}>${esc(m.displayName)}${m.isDefault ? ' (Default)' : ''}</option>`
                      )
                      .join('')
              }
            </select>
          </div>

          <div class="field">
            <label>快速模式（Fast Mode）</label>
            <div class="toggle-row">
              <div class="toggle-meta">
                <div class="toggle-title">
                  <span>快速生成</span>
                  <span class="badge ${form.fastMode ? 'fast' : ''}">${form.fastMode ? esc(selectedModel?.fastTierId || 'fast') : 'standard'}</span>
                </div>
                <span class="hint">${esc(selectedModel?.fastTierDescription || '加速生成')}</span>
              </div>
              <label class="switch">
                <input type="checkbox" id="chk-fast" ${form.fastMode ? 'checked' : ''} />
                <span class="slider"></span>
              </label>
            </div>
          </div>
        </div>

        <div class="field">
          <label>推理强度（Reasoning Effort）</label>
          <div class="pills">
            ${efforts
              .map(
                (opt) => `
                  <button
                    type="button"
                    class="pill-btn ${opt.reasoningEffort === form.effort ? 'active' : ''}"
                    data-effort="${esc(opt.reasoningEffort)}"
                    title="${esc(opt.description)}"
                  >${esc(opt.reasoningEffort)}</button>
                `
              )
              .join('')}
          </div>
          ${activeEffortObj?.description ? `<div class="hint">${esc(activeEffortObj.description)}</div>` : ''}
        </div>

        <div class="grid-2">
          <div class="field">
            <label for="sel-sandbox">沙箱权限</label>
            <select id="sel-sandbox">
              <option value="workspace-write" ${form.sandbox === 'workspace-write' ? 'selected' : ''}>workspace-write（推荐）</option>
              <option value="read-only" ${form.sandbox === 'read-only' ? 'selected' : ''}>read-only（只读）</option>
              <option value="danger-full-access" ${form.sandbox === 'danger-full-access' ? 'selected' : ''}>danger-full-access</option>
            </select>
          </div>
          <div class="field">
            <label for="sel-approval">审批策略</label>
            <select id="sel-approval">
              <option value="on-request" ${form.approvalPolicy === 'on-request' ? 'selected' : ''}>on-request（面板内审批）</option>
              <option value="never" ${form.approvalPolicy === 'never' ? 'selected' : ''}>never（沙箱内全自动）</option>
              <option value="untrusted" ${form.approvalPolicy === 'untrusted' ? 'selected' : ''}>untrusted（严格询问）</option>
            </select>
          </div>
        </div>
      </div>

      <!-- Plan & Dispatch -->
      <div class="card">
        <div class="card-header">
          <span class="section-label">3. 实现方案与派发</span>
          ${form.planFile ? `<span class="badge mono">${esc(form.planFile.split(/[\\/]/).pop() || form.planFile)}</span>` : ''}
        </div>
        ${form.title ? `<div style="font-weight:600; font-size:12.5px;">${esc(form.title)}</div>` : ''}
        <textarea id="txt-prompt" placeholder="在此粘贴或微调 Antigravity 生成的实现方案，然后点击派发...">${esc(form.prompt)}</textarea>
        <div class="footer-actions">
          ${
            canSendMessage
              ? `<label class="row hint" style="cursor:pointer;">
                  <input type="checkbox" id="chk-auto-review" ${form.autoReview ? 'checked' : ''} />
                  <span>自动代答与子 Agent 隔离验收</span>
                </label>`
              : `<span class="hint">派发后将自动切换到「实时过程」</span>`
          }
          <button type="button" class="primary" id="btn-dispatch" ${!health.connected || busyAction ? 'disabled' : ''}>
            ${busyAction === 'dispatch' ? '正在派发...' : form.mode === 'resume' ? '发送到该对话执行' : '新建对话并派发'}
          </button>
        </div>
      </div>
      `
      }
    </div>
  `;

  bindEvents();

  // Restore scroll positions, manual textarea height, and input focus/selection after DOM rebuild
  const nextPrompt = document.getElementById('txt-prompt') as HTMLTextAreaElement | null;
  if (nextPrompt) {
    if (prevPromptHeight) nextPrompt.style.height = prevPromptHeight;
    if (prevPromptScrollTop !== null) nextPrompt.scrollTop = prevPromptScrollTop;
  }
  const nextThreadList = document.querySelector('.thread-list') as HTMLElement | null;
  if (nextThreadList && prevThreadListScrollTop !== null) {
    nextThreadList.scrollTop = prevThreadListScrollTop;
  }
  if (prevFocusId) {
    const nextFocusEl = document.getElementById(prevFocusId) as (HTMLInputElement | HTMLTextAreaElement | null);
    if (nextFocusEl) {
      nextFocusEl.focus({ preventScroll: true });
      if (prevSelStart !== null && prevSelEnd !== null && typeof nextFocusEl.setSelectionRange === 'function') {
        try {
          nextFocusEl.setSelectionRange(prevSelStart, prevSelEnd);
        } catch {}
      }
      if (prevFocusId === 'txt-prompt' && prevPromptScrollTop !== null) {
        nextFocusEl.scrollTop = prevPromptScrollTop;
      }
    }
  }
  if (prevWinScrollY > 0) {
    window.scrollTo(0, prevWinScrollY);
  }
}

function bindEvents() {
  document.getElementById('btn-copy-remote')?.addEventListener('click', copyRemoteCommand);
  document.getElementById('sel-saved-session')?.addEventListener('change', (e) => {
    const val = (e.target as HTMLSelectElement).value;
    if (!val) return;
    if (val === '__new_blank__') {
      activeSessionKey = EPHEMERAL_SESSION_KEY;
      lastHydratedSessionKey = EPHEMERAL_SESSION_KEY;
      form.mode = 'new';
      form.threadId = '';
      form.title = '';
      form.prompt = '';
      form.planFile = '';
      watchThreadId = '';
      void refreshState(false, false, false, true);
      return;
    }
    activeSessionKey = val;
    lastHydratedSessionKey = val;
    void refreshState(false, false);
  });
  document.getElementById('btn-sync-current-conv')?.addEventListener('click', () => {
    void app
      .sendMessage({
        role: 'user',
        content: [
          {
            type: 'text',
            text: '请调用 `open_codex_console`（带上当前对话的 `conversationId`）把当前对话的方案和绑定线程重新同步到右侧 Codex Bridge 面板。',
          },
        ],
      })
      .then(() => {
        notice = '已请求当前对话重新同步到本面板...';
        render();
      })
      .catch((err: any) => {
        errorBanner = err?.message || String(err);
        render();
      });
  });
  document.getElementById('btn-start-server')?.addEventListener('click', () => void startServerNow());
  document.getElementById('btn-refresh')?.addEventListener('click', () => void refreshState(true, true, true));
  document.getElementById('btn-dispatch')?.addEventListener('click', () => void dispatchNow());
  document.getElementById('btn-interrupt')?.addEventListener('click', () => void interruptNow());
  document.getElementById('btn-poll-live')?.addEventListener('click', () => void pollLiveStatus());
  document.getElementById('btn-review')?.addEventListener('click', () => void askAntigravityToReview());

  document.getElementById('tab-config')?.addEventListener('click', () => {
    activeView = 'config';
    userPinnedView = true;
    render();
  });
  document.getElementById('tab-process')?.addEventListener('click', () => {
    activeView = 'process';
    userPinnedView = true;
    render();
    void pollLiveStatus();
  });

  document.getElementById('sel-watch-thread')?.addEventListener('change', (e) => {
    const id = (e.target as HTMLSelectElement).value;
    if (id) void openThreadProcess(id);
  });

  document.querySelectorAll<HTMLButtonElement>('[data-watch-thread]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.watchThread || '';
      if (id) void openThreadProcess(id);
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-approve-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.approveId || '';
      const dec = btn.dataset.approveDec as 'accept' | 'acceptForSession' | 'decline';
      if (id && dec) void respondApprovalNow(id, dec);
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-ui-opt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const reqId = btn.dataset.uiReq || '';
      const qId = btn.dataset.uiQid || '';
      const opt = btn.dataset.uiOpt || '';
      if (!reqId || !qId) return;
      userInputDrafts[reqId] = { ...(userInputDrafts[reqId] || {}), [qId]: opt };
      render();
    });
  });

  document.querySelectorAll<HTMLInputElement>('[data-ui-input-req]').forEach((inp) => {
    inp.addEventListener('input', () => {
      const reqId = inp.dataset.uiInputReq || '';
      const qId = inp.dataset.uiInputQid || '';
      if (!reqId || !qId) return;
      userInputDrafts[reqId] = { ...(userInputDrafts[reqId] || {}), [qId]: inp.value };
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-submit-ui]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const reqId = btn.dataset.submitUi || '';
      const req = (state?.liveStatus?.live?.pendingApprovals || []).find((a) => a.requestId === reqId);
      if (req) void submitUserInputNow(req);
    });
  });

  document.getElementById('inp-followup')?.addEventListener('input', (e) => {
    followupText = (e.target as HTMLInputElement).value;
  });

  document.getElementById('inp-followup')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && followupText.trim()) {
      const tid = state?.liveStatus?.live?.threadId || watchThreadId;
      if (tid) void dispatchNow(followupText, tid);
    }
  });

  document.getElementById('btn-send-followup')?.addEventListener('click', () => {
    const tid = state?.liveStatus?.live?.threadId || watchThreadId;
    if (tid && followupText.trim()) void dispatchNow(followupText, tid);
  });

  document.getElementById('btn-mode-new')?.addEventListener('click', () => {
    form.mode = 'new';
    persistPrefs();
    render();
  });
  document.getElementById('btn-mode-resume')?.addEventListener('click', () => {
    form.mode = 'resume';
    persistPrefs();
    render();
    void refreshThreadsOnly();
  });

  document.getElementById('sel-ws')?.addEventListener('change', (e) => {
    const val = (e.target as HTMLSelectElement).value;
    if (val) {
      form.cwd = val;
      persistPrefs();
      render();
      void refreshThreadsOnly();
    }
  });

  document.getElementById('inp-cwd')?.addEventListener('change', (e) => {
    form.cwd = (e.target as HTMLInputElement).value.trim();
    persistPrefs();
    void refreshThreadsOnly();
  });

  document.getElementById('inp-thread-search')?.addEventListener('input', (e) => {
    threadSearch = (e.target as HTMLInputElement).value;
    void refreshThreadsOnly();
  });

  document.getElementById('chk-all-ws')?.addEventListener('change', (e) => {
    showAllWorkspacesThreads = (e.target as HTMLInputElement).checked;
    void refreshThreadsOnly();
  });

  document.querySelectorAll<HTMLButtonElement>('[data-thread-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.threadId || '';
      const cwd = btn.dataset.threadCwd || '';
      form.threadId = id;
      if (cwd && showAllWorkspacesThreads) {
        form.cwd = cwd;
      }
      persistPrefs();
      render();
    });
  });

  document.getElementById('sel-model')?.addEventListener('change', (e) => {
    form.model = (e.target as HTMLSelectElement).value;
    const m = getSelectedModel();
    const valid = (m?.supportedReasoningEfforts || []).map((x) => x.reasoningEffort);
    if (valid.length > 0 && !valid.includes(form.effort)) {
      form.effort = m?.defaultReasoningEffort || valid[0];
    }
    persistPrefs();
    render();
  });

  document.querySelectorAll<HTMLButtonElement>('[data-effort]').forEach((btn) => {
    btn.addEventListener('click', () => {
      form.effort = btn.dataset.effort || 'medium';
      persistPrefs();
      render();
    });
  });

  document.getElementById('chk-fast')?.addEventListener('change', (e) => {
    form.fastMode = (e.target as HTMLInputElement).checked;
    persistPrefs();
    render();
  });

  document.getElementById('chk-auto-review')?.addEventListener('change', (e) => {
    form.autoReview = (e.target as HTMLInputElement).checked;
    persistPrefs();
  });

  document.getElementById('sel-sandbox')?.addEventListener('change', (e) => {
    form.sandbox = (e.target as HTMLSelectElement).value as typeof form.sandbox;
    persistPrefs();
  });

  document.getElementById('sel-approval')?.addEventListener('change', (e) => {
    form.approvalPolicy = (e.target as HTMLSelectElement).value as typeof form.approvalPolicy;
    persistPrefs();
  });

  document.getElementById('txt-prompt')?.addEventListener('input', (e) => {
    form.prompt = (e.target as HTMLTextAreaElement).value;
    schedulePersistDraft();
  });

  document.querySelectorAll<HTMLDetailsElement>('details[data-detail-key]').forEach((el) => {
    el.addEventListener('toggle', () => {
      const key = el.dataset.detailKey;
      if (!key) return;
      if (el.open) expandedDetailKeys.add(key);
      else expandedDetailKeys.delete(key);
    });
  });

  document.querySelectorAll<HTMLAnchorElement>('a[data-ext-link]').forEach((a) => {
    a.addEventListener('click', (e) => {
      const url = a.dataset.extLink;
      if (!url) return;
      if (app.getHostCapabilities()?.openLinks) {
        e.preventDefault();
        void app.openLink({ url }).catch(() => {});
      }
    });
  });
}

// Register SDK handlers BEFORE connect() so no initial notification is missed.
app.ontoolinput = ({ arguments: args }) => {
  if (args && typeof args === 'object') {
    const a = args as Record<string, any>;
    const rawKey = String(a.conversationId || a.sessionKey || '').trim();
    const incomingKey = rawKey || EPHEMERAL_SESSION_KEY;
    if (incomingKey !== activeSessionKey) {
      activeSessionKey = incomingKey;
      form.mode = 'new';
      form.threadId = '';
      form.title = '';
      form.prompt = '';
      form.planFile = '';
      watchThreadId = '';
      activeView = 'config';
      userPinnedView = false;
      notice = '';
      errorBanner = '';
    }
    if (a.title) form.title = String(a.title);
    if (a.plan) form.prompt = String(a.plan);
    if (a.planFile) form.planFile = String(a.planFile);
    if (a.cwd) form.cwd = String(a.cwd);
    if (a.threadId) {
      form.mode = 'resume';
      form.threadId = String(a.threadId);
      watchThreadId = String(a.threadId);
    }
  }
  render();
};

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    const sc = result.structuredContent as unknown as ConsoleState;
    const incomingKey =
      sc.sessionKey && sc.sessionKey !== 'default'
        ? sc.sessionKey
        : activeSessionKey || EPHEMERAL_SESSION_KEY;
    activeSessionKey = incomingKey;
    syncFormFromState(sc, false);
    loading = false;
    render();
    // Skip redundant re-fetch when open_codex_console just returned fresh data (< 4s old);
    // still re-hydrate when returning to a previous conversation whose snapshot is stale.
    const isFreshSnapshot = Boolean(sc.generatedAt && Date.now() - sc.generatedAt < 4000);
    if (lastHydratedSessionKey !== incomingKey) {
      lastHydratedSessionKey = incomingKey;
      if (!isFreshSnapshot) {
        void refreshState(false, false);
      }
    }
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function bootstrap() {
  render();
  await app.connect();
  const ctx = app.getHostContext() as Record<string, any> | undefined;
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

  const hostConvId = ctx?.conversationId || ctx?.sessionId || '';
  if (hostConvId && activeSessionKey.startsWith('pane-')) {
    activeSessionKey = String(hostConvId);
  }

  window.setTimeout(() => {
    if (!state) {
      void refreshState(true, false);
    }
  }, 80);

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      void checkExternalDispatch().then(() => pollLiveStatus());
    }
  });
}

void bootstrap();

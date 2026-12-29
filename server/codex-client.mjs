import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function appendCapped(current, addition, maxChars) {
  const next = (current || '') + (addition || '');
  if (next.length <= maxChars) return next;
  return next.slice(next.length - maxChars);
}

function parseSemver(versionText) {
  const match = String(versionText || '').match(/(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/);
  if (!match) return { major: 0, minor: 0, patch: 0, pre: [], raw: '' };
  const pre = match[4]
    ? match[4].split('.').map((seg) => (/^\d+$/.test(seg) ? Number(seg) : seg))
    : [];
  return {
    major: Number(match[1]) || 0,
    minor: Number(match[2]) || 0,
    patch: Number(match[3]) || 0,
    pre,
    raw: match[0],
  };
}

function compareSemver(a, b) {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  // Stable release (no prerelease) > prerelease of same major.minor.patch
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;
  const len = Math.max(a.pre.length, b.pre.length);
  for (let i = 0; i < len; i++) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (typeof x === 'number' && typeof y === 'number') {
      if (x !== y) return x - y;
    } else {
      const cmp = String(x).localeCompare(String(y));
      if (cmp !== 0) return cmp;
    }
  }
  return 0;
}

function probeCodexVersion(exePath) {
  try {
    const out = execFileSync(exePath, ['--version'], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return { ok: true, raw: out.trim(), semver: parseSemver(out) };
  } catch {
    return { ok: false, raw: '', semver: parseSemver('') };
  }
}

function buildCandidatesSignature(candidates) {
  return candidates
    .map((c) => {
      try {
        const st = fs.statSync(c.exe);
        return `${c.exe}:${Math.floor(st.mtimeMs)}:${st.size}`;
      } catch {
        return `${c.exe}:0`;
      }
    })
    .sort()
    .join('|');
}

function findWin32DesktopCodexViaAppx() {
  try {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "(Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction SilentlyContinue | Sort-Object Version -Descending | Select-Object -First 1).InstallLocation",
      ],
      {
        encoding: 'utf8',
        timeout: 3500,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      }
    ).trim();
    if (out) {
      const exe = path.join(out, 'app', 'resources', 'codex.exe');
      if (fs.existsSync(exe)) return exe;
    }
  } catch {}
  return '';
}

function collectWin32CodexCandidates({ includeAppx = true } = {}) {
  const candidates = [];
  const seen = new Set();
  const add = (exe, priority, source) => {
    const key = exe.toLowerCase();
    if (seen.has(key)) return;
    if (fs.existsSync(exe)) {
      seen.add(key);
      candidates.push({ exe, priority, source });
    }
  };

  if (process.env.CODEX_BINARY_PATH) {
    add(process.env.CODEX_BINARY_PATH, 100, 'env');
  }

  const home = os.homedir();
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const archTriple = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  const pkgName = process.arch === 'arm64' ? 'codex-win32-arm64' : 'codex-win32-x64';

  // 1. Primary: Codex Desktop App (WindowsApps MSIX package — no VS Code extension dependency)
  const windowsApps = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'WindowsApps');
  let foundDesktop = false;
  try {
    if (fs.existsSync(windowsApps)) {
      for (const entry of fs.readdirSync(windowsApps)) {
        if (/^OpenAI\.Codex_/i.test(entry)) {
          const exe = path.join(windowsApps, entry, 'app', 'resources', 'codex.exe');
          if (fs.existsSync(exe)) {
            add(exe, 50, 'desktop');
            foundDesktop = true;
          }
        }
      }
    }
  } catch {}
  if (!foundDesktop && includeAppx) {
    const appxExe = findWin32DesktopCodexViaAppx();
    if (appxExe) add(appxExe, 50, 'desktop');
  }

  // 2. Fallback: Global npm @openai/codex CLI (only used when Codex Desktop App is absent or older)
  const npmRoot = path.join(appData, 'npm', 'node_modules', '@openai');
  for (const p of [
    path.join(npmRoot, 'codex', 'node_modules', '@openai', pkgName, 'vendor', archTriple, 'bin', 'codex.exe'),
    path.join(npmRoot, pkgName, 'vendor', archTriple, 'bin', 'codex.exe'),
    path.join(npmRoot, 'codex', 'vendor', archTriple, 'bin', 'codex.exe'),
  ]) {
    add(p, 10, 'npm');
  }

  return candidates;
}

function resolveCodexBinaryWin32(cacheFilePath = '', { forceProbe = false } = {}) {
  // Fast path: reuse cached Codex Desktop App binary if it still exists on disk and cache is fresh (< 6h).
  // When Microsoft Store updates Codex Desktop App, the old package folder disappears so existsSync() immediately invalidates.
  if (!forceProbe && cacheFilePath && !process.env.CODEX_BINARY_PATH) {
    try {
      if (fs.existsSync(cacheFilePath)) {
        const cached = JSON.parse(fs.readFileSync(cacheFilePath, 'utf8').replace(/^\uFEFF/, ''));
        const ageMs = Date.now() - (cached.checkedAt || 0);
        const isDesktop = cached.source === 'desktop' && /OpenAI\.Codex_/i.test(cached.exe || '');
        if (cached.exe && fs.existsSync(cached.exe) && isDesktop && ageMs < 6 * 60 * 60 * 1000) {
          return { exe: cached.exe, prefixArgs: cached.prefixArgs || [], version: cached.version || '' };
        }
      }
    } catch {}
  }

  const candidates = collectWin32CodexCandidates({ includeAppx: true });
  // Prefer Codex Desktop App directly when installed; fall back to npm CLI only if Desktop App is not found.
  const desktopCandidates = candidates.filter((c) => c.source === 'desktop' || c.source === 'env');
  const pool = desktopCandidates.length > 0 ? desktopCandidates : candidates;

  let best = null;
  for (const c of pool) {
    const ver = probeCodexVersion(c.exe);
    if (!ver.ok) continue;
    if (!best) {
      best = { ...c, ver };
      continue;
    }
    const cmp = compareSemver(ver.semver, best.ver.semver);
    if (cmp > 0 || (cmp === 0 && c.priority > best.priority)) {
      best = { ...c, ver };
    }
  }
  if (best) {
    const resolved = { exe: best.exe, prefixArgs: [], version: best.ver.raw, source: best.source };
    if (cacheFilePath) {
      try {
        fs.mkdirSync(path.dirname(cacheFilePath), { recursive: true });
        fs.writeFileSync(
          cacheFilePath,
          JSON.stringify({ ...resolved, checkedAt: Date.now() }, null, 2),
          'utf8'
        );
      } catch {}
    }
    return resolved;
  }

  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const npmCodexJs = path.join(appData, 'npm', 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  if (fs.existsSync(npmCodexJs)) {
    return { exe: process.execPath, prefixArgs: [npmCodexJs], version: '', source: 'npm' };
  }
  return { exe: 'codex.cmd', prefixArgs: [], version: '', source: 'path' };
}

function psSingleQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

function collectPosixCodexCandidates() {
  const candidates = [];
  if (process.env.CODEX_BINARY_PATH && fs.existsSync(process.env.CODEX_BINARY_PATH)) {
    candidates.push({ exe: process.env.CODEX_BINARY_PATH, priority: 100, source: 'env' });
  }

  const home = os.homedir();

  // 1. Primary: macOS Codex Desktop App (no VS Code extension dependency)
  if (process.platform === 'darwin') {
    for (const appExe of [
      '/Applications/Codex.app/Contents/Resources/codex',
      path.join(home, 'Applications', 'Codex.app', 'Contents/Resources/codex'),
    ]) {
      if (fs.existsSync(appExe)) candidates.push({ exe: appExe, priority: 50, source: 'desktop' });
    }
  }

  // 2. Fallback: codex in PATH
  candidates.push({ exe: 'codex', priority: 10, source: 'path' });
  return candidates;
}

function resolveCodexBinaryPosix(cacheFilePath = '', { forceProbe = false } = {}) {
  const candidates = collectPosixCodexCandidates();
  const sig = buildCandidatesSignature(candidates);
  if (!forceProbe && cacheFilePath && !process.env.CODEX_BINARY_PATH) {
    try {
      if (fs.existsSync(cacheFilePath)) {
        const cached = JSON.parse(fs.readFileSync(cacheFilePath, 'utf8').replace(/^\uFEFF/, ''));
        const ageMs = Date.now() - (cached.checkedAt || 0);
        if (
          cached.exe &&
          (cached.exe === 'codex' || fs.existsSync(cached.exe)) &&
          cached.signature === sig &&
          ageMs < 6 * 60 * 60 * 1000
        ) {
          return { exe: cached.exe, version: cached.version || '' };
        }
      }
    } catch {}
  }

  const desktopCandidates = candidates.filter((c) => c.source === 'desktop' || c.source === 'env');
  const pool = desktopCandidates.length > 0 ? desktopCandidates : candidates;

  let best = null;
  for (const c of pool) {
    const ver = probeCodexVersion(c.exe);
    if (!ver.ok) continue;
    if (!best) {
      best = { ...c, ver };
      continue;
    }
    const cmp = compareSemver(ver.semver, best.ver.semver);
    if (cmp > 0 || (cmp === 0 && c.priority > best.priority)) {
      best = { ...c, ver };
    }
  }
  if (best) {
    const resolved = { exe: best.exe, version: best.ver.raw, source: best.source };
    if (cacheFilePath) {
      try {
        fs.mkdirSync(path.dirname(cacheFilePath), { recursive: true });
        fs.writeFileSync(
          cacheFilePath,
          JSON.stringify({ ...resolved, signature: sig, checkedAt: Date.now() }, null, 2),
          'utf8'
        );
      } catch {}
    }
    return resolved;
  }
  return { exe: 'codex', version: '', source: 'path' };
}

export function buildSandboxPolicy(sandboxMode, cwd) {
  switch (sandboxMode) {
    case 'read-only':
      return { type: 'readOnly', networkAccess: false };
    case 'danger-full-access':
      return { type: 'dangerFullAccess' };
    case 'workspace-write':
    default:
      return {
        type: 'workspaceWrite',
        writableRoots: cwd ? [cwd] : [],
        networkAccess: false,
        excludeTmpdirEnvVar: false,
        excludeSlashTmp: false,
      };
  }
}

export class CodexAppServerClient {
  constructor({ wsUrl = 'ws://127.0.0.1:4500', dataDir }) {
    this.wsUrl = wsUrl;
    this.dataDir = dataDir || path.join(os.homedir(), '.gemini', 'config', 'plugins', 'codex-bridge', '.data');
    fs.mkdirSync(this.dataDir, { recursive: true });

    this.ws = null;
    this.connected = false;
    this.serverInfo = null;
    this.lastError = null;
    this.nextRpcId = 1;
    this.pending = new Map();
    this.connectPromise = null;
    this.modelsCache = this._readJson('models-cache.json', []);
    this.modelsFetchedAt = 0;
    this.modelsFetchPromise = null;
    this.liveThreads = new Map();
    this.pendingApprovals = new Map();
    this.eventWaiters = new Set();
    this.ephemeralSessions = new Map();
    this.dispatchesByThread = new Map();
    this.latestPushedDraft = null;
    this.lastDispatch = this._readJson('last-dispatch.json', null);
    fs.mkdirSync(path.join(this.dataDir, 'sessions'), { recursive: true });
  }

  _sanitizeSessionKey(sessionKey) {
    const raw = String(sessionKey || '').trim();
    if (!raw) return 'default';
    return raw.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 96) || 'default';
  }

  _isEphemeralKey(safeKey) {
    return safeKey === 'default' || safeKey.startsWith('pane-');
  }

  _sessionFile(sessionKey) {
    return path.join('sessions', `${this._sanitizeSessionKey(sessionKey)}.json`);
  }

  _readSessionRecord(sessionKey) {
    const safeKey = this._sanitizeSessionKey(sessionKey);
    if (safeKey === 'default') {
      // Anonymous 'default' never inherits another conversation's state.
      return {
        sessionKey: 'default',
        prefs: null,
        draft: null,
        lastDispatch: null,
      };
    }
    if (safeKey.startsWith('pane-')) {
      return (
        this.ephemeralSessions.get(safeKey) || {
          sessionKey: safeKey,
          prefs: null,
          draft: null,
          lastDispatch: null,
        }
      );
    }
    const existing = this._readJson(this._sessionFile(safeKey), null);
    if (existing) return existing;
    return {
      sessionKey: safeKey,
      prefs: null,
      draft: null,
      lastDispatch: null,
    };
  }

  _writeSessionRecord(sessionKey, patch) {
    const safeKey = this._sanitizeSessionKey(sessionKey);
    if (safeKey === 'default') {
      return {
        sessionKey: 'default',
        prefs: patch.prefs ?? null,
        draft: patch.draft ?? null,
        lastDispatch: patch.lastDispatch ?? null,
        updatedAt: Date.now(),
      };
    }
    const current = this._readSessionRecord(safeKey);
    const next = {
      ...current,
      ...patch,
      sessionKey: safeKey,
      updatedAt: Date.now(),
    };
    if (safeKey.startsWith('pane-')) {
      this.ephemeralSessions.set(safeKey, next);
      return next;
    }
    this._writeJson(this._sessionFile(safeKey), next);
    return next;
  }

  recordPushedDraft({ sessionKey, title = '', plan = '', planFile = '', cwd = '' }) {
    const safeKey = this._sanitizeSessionKey(sessionKey);
    if (this._isEphemeralKey(safeKey)) return;
    if (!title && !plan && !planFile) return;
    this.latestPushedDraft = {
      sessionKey: safeKey,
      title: String(title || '').slice(0, 120),
      planPreview: String(plan || '').slice(0, 160),
      planFile: String(planFile || ''),
      cwd: String(cwd || ''),
      updatedAt: Date.now(),
    };
  }

  getLatestPushedDraft(forSessionKey = '') {
    if (!this.latestPushedDraft) return null;
    // Offer 1-click sync banner for recent drafts pushed within the last 15 minutes.
    if (Date.now() - this.latestPushedDraft.updatedAt > 15 * 60 * 1000) return null;
    if (this._sanitizeSessionKey(forSessionKey) === this.latestPushedDraft.sessionKey) return null;
    return this.latestPushedDraft;
  }

  listSavedSessions(limit = 20) {
    const dir = this._dataPath('sessions');
    const items = [];
    try {
      if (!fs.existsSync(dir)) return [];
      for (const file of fs.readdirSync(dir)) {
        if (!file.endsWith('.json')) continue;
        const rec = this._readJson(path.join('sessions', file), null);
        if (!rec || !rec.sessionKey) continue;
        const safeKey = this._sanitizeSessionKey(rec.sessionKey);
        if (this._isEphemeralKey(safeKey)) continue;
        const title = rec.draft?.title || '';
        const planLen = rec.draft?.plan?.length || 0;
        const cwd = rec.prefs?.cwd || rec.draft?.cwd || '';
        const threadId = rec.lastDispatch?.threadId || rec.prefs?.threadId || rec.draft?.threadId || '';
        if (!title && !planLen && !threadId) continue;
        items.push({
          sessionKey: safeKey,
          title: title || (rec.draft?.plan ? rec.draft.plan.slice(0, 48).replace(/\s+/g, ' ') : `对话 ${safeKey.slice(0, 8)}`),
          cwd,
          threadId,
          hasPlan: planLen > 0,
          updatedAt: rec.updatedAt || rec.draft?.updatedAt || rec.lastDispatch?.dispatchedAt || 0,
        });
      }
    } catch {}
    return items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, limit);
  }

  _defaultPrefs() {
    const globalDefaults = this._readJson('prefs.json', {});
    return {
      cwd: '',
      mode: 'new',
      threadId: '',
      model: globalDefaults.model || '',
      effort: globalDefaults.effort || '',
      fastMode: Boolean(globalDefaults.fastMode),
      autoReview: globalDefaults.autoReview !== false,
      sandbox: globalDefaults.sandbox || 'workspace-write',
      approvalPolicy: globalDefaults.approvalPolicy || 'on-request',
    };
  }

  _dataPath(file) {
    return path.join(this.dataDir, file);
  }

  _readJson(file, fallback) {
    try {
      const p = this._dataPath(file);
      if (!fs.existsSync(p)) return fallback;
      const raw = fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '');
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }

  _writeJson(file, value) {
    try {
      const target = this._dataPath(file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, JSON.stringify(value, null, 2), 'utf8');
    } catch {
      // Ignore persistence failures so runtime remains resilient.
    }
  }

  getPrefs(sessionKey = 'default') {
    const rec = this._readSessionRecord(sessionKey);
    return { ...this._defaultPrefs(), ...(rec.prefs || {}) };
  }

  savePrefs(partial, sessionKey = 'default') {
    const merged = { ...this.getPrefs(sessionKey), ...partial };
    this._writeSessionRecord(sessionKey, { prefs: merged });
    // Only remember model/execution defaults globally; NEVER leak cwd, mode, or threadId across conversations.
    this._writeJson('prefs.json', {
      model: merged.model,
      effort: merged.effort,
      fastMode: merged.fastMode,
      autoReview: merged.autoReview,
      sandbox: merged.sandbox,
      approvalPolicy: merged.approvalPolicy,
    });
    return merged;
  }

  getDraft(sessionKey = 'default') {
    const rec = this._readSessionRecord(sessionKey);
    return {
      title: '',
      plan: '',
      planFile: '',
      cwd: '',
      threadId: '',
      updatedAt: null,
      ...(rec.draft || {}),
    };
  }

  saveDraft(partial, sessionKey = 'default') {
    const merged = {
      ...this.getDraft(sessionKey),
      ...partial,
      updatedAt: Date.now(),
    };
    this._writeSessionRecord(sessionKey, { draft: merged });
    return merged;
  }

  getLastDispatch(sessionKey = 'default') {
    const rec = this._readSessionRecord(sessionKey);
    return rec.lastDispatch || null;
  }

  getHealth() {
    const serverVersion = parseSemver(this.serverInfo?.userAgent || '').raw || '';
    return {
      wsUrl: this.wsUrl,
      remoteCommand: `codex --remote ${this.wsUrl}`,
      connected: this.connected,
      serverVersion,
      serverInfo: this.serverInfo,
      lastError: this.lastError,
    };
  }

  _getOrCreateLive(threadId) {
    if (!this.liveThreads.has(threadId)) {
      this.liveThreads.set(threadId, {
        threadId,
        turnId: null,
        status: 'idle',
        activeFlags: [],
        startedAt: null,
        completedAt: null,
        agentMessage: '',
        reasoning: '',
        commandOutput: '',
        activeCommand: '',
        planSteps: [],
        diff: '',
        timeline: [],
        changedFiles: [],
        events: [],
        error: null,
      });
    }
    return this.liveThreads.get(threadId);
  }

  _pushEvent(live, label, detail = '') {
    live.events.push({
      ts: Date.now(),
      label,
      detail: detail ? String(detail).slice(0, 240) : '',
    });
    if (live.events.length > 40) {
      live.events = live.events.slice(live.events.length - 40);
    }
  }

  _handleNotification(method, params) {
    if (!params || typeof params !== 'object') return;
    const threadId = params.threadId || params.thread?.id;
    if (!threadId) return;
    const live = this._getOrCreateLive(threadId);

    switch (method) {
      case 'turn/started': {
        live.turnId = params.turn?.id || live.turnId;
        live.status = 'inProgress';
        live.startedAt = Date.now();
        live.completedAt = null;
        live.error = null;
        live.agentMessage = '';
        live.reasoning = '';
        live.commandOutput = '';
        this._pushEvent(live, 'Turn started', live.turnId || '');
        break;
      }
      case 'turn/completed': {
        live.turnId = params.turn?.id || live.turnId;
        live.status = params.turn?.status || 'completed';
        live.completedAt = Date.now();
        if (params.turn?.error) {
          live.error = params.turn.error.message || JSON.stringify(params.turn.error);
        }
        this._pushEvent(live, `Turn ${live.status}`, live.error || '');
        this._emitThreadEvent(threadId, 'turn_completed', { status: live.status, turnId: live.turnId });
        break;
      }
      case 'thread/status/changed': {
        const statusType = params.status?.type || params.status;
        if (Array.isArray(params.status?.activeFlags)) {
          live.activeFlags = params.status.activeFlags;
        }
        if (typeof statusType === 'string') {
          if (statusType === 'active' && live.status === 'idle') {
            live.status = 'inProgress';
          }
          this._pushEvent(live, `Thread status: ${statusType}`, live.activeFlags?.join(', ') || '');
        }
        break;
      }
      case 'turn/plan/updated': {
        if (Array.isArray(params.plan)) {
          live.planSteps = params.plan.map((s) => ({
            step: s.step || '',
            status: s.status || 'pending',
          }));
        }
        this._pushEvent(live, 'Plan updated', params.explanation || `${live.planSteps.length} steps`);
        break;
      }
      case 'serverRequest/resolved': {
        if (params.requestId !== undefined) {
          this.pendingApprovals.delete(String(params.requestId));
        }
        break;
      }
      case 'item/agentMessage/delta': {
        live.agentMessage = appendCapped(live.agentMessage, params.delta || '', 16000);
        break;
      }
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta': {
        live.reasoning = appendCapped(live.reasoning, params.delta || '', 6000);
        break;
      }
      case 'item/commandExecution/outputDelta':
      case 'command/exec/outputDelta': {
        live.commandOutput = appendCapped(live.commandOutput, params.delta || '', 8000);
        break;
      }
      case 'turn/diff/updated': {
        if (typeof params.diff === 'string') {
          live.diff = params.diff.slice(0, 24000);
        }
        this._pushEvent(live, 'Diff updated');
        break;
      }
      case 'item/started': {
        const item = params.item;
        if (item?.type === 'commandExecution') {
          live.activeCommand = item.command || '';
          live.commandOutput = '';
          this._pushEvent(live, 'Command started', item.command || '');
        } else if (item?.type === 'fileChange') {
          const files = (item.changes || []).map((c) => c.path).filter(Boolean).join(', ');
          this._pushEvent(live, 'Editing files', files);
        } else if (item?.type === 'mcpToolCall') {
          this._pushEvent(live, 'MCP tool', `${item.server || ''}/${item.tool || ''}`);
        }
        break;
      }
      case 'item/completed': {
        const item = params.item;
        if (item?.type === 'agentMessage' && item.text) {
          live.agentMessage = item.text.slice(0, 16000);
        } else if (item?.type === 'commandExecution') {
          const exitInfo = item.exitCode !== null && item.exitCode !== undefined ? ` (exit ${item.exitCode})` : '';
          this._pushEvent(live, `Command finished${exitInfo}`, item.command || '');
        } else if (item?.type === 'fileChange') {
          const files = (item.changes || []).map((c) => c.path).filter(Boolean).join(', ');
          this._pushEvent(live, `Files changed (${item.status || 'done'})`, files);
        }
        break;
      }
      case 'error': {
        const msg = params.error?.message || params.message || JSON.stringify(params);
        live.error = msg;
        this._pushEvent(live, 'Error', msg);
        this._emitThreadEvent(threadId, 'error', { error: msg });
        break;
      }
      default:
        break;
    }
  }

  _emitThreadEvent(threadId, eventType, payload = {}) {
    for (const waiter of [...this.eventWaiters]) {
      if (!waiter.threadId || waiter.threadId === threadId) {
        this.eventWaiters.delete(waiter);
        waiter.resolve({ event: eventType, threadId, ...payload });
      }
    }
  }

  _publicRequest(entry) {
    const { rawId: _raw, ...pub } = entry;
    return pub;
  }

  getPendingRequests(threadId = '') {
    const tid = String(threadId || '').trim();
    return [...this.pendingApprovals.values()]
      .filter((a) => !tid || !a.threadId || a.threadId === tid)
      .map((a) => this._publicRequest(a));
  }

  _handleServerRequest(id, method, params = {}) {
    const key = String(id);
    const threadId = params.threadId || '';
    let entry = null;

    if (
      method === 'item/commandExecution/requestApproval' ||
      method === 'item/fileChange/requestApproval'
    ) {
      entry = {
        requestId: key,
        rawId: id,
        method,
        kind: method === 'item/fileChange/requestApproval' ? 'fileChange' : 'command',
        threadId,
        turnId: params.turnId || '',
        itemId: params.itemId || '',
        command: params.command || '',
        cwd: params.cwd || '',
        reason: params.reason || '',
        grantRoot: params.grantRoot || '',
        receivedAt: Date.now(),
      };
    } else if (method === 'item/permissions/requestApproval') {
      entry = {
        requestId: key,
        rawId: id,
        method,
        kind: 'permissions',
        threadId,
        turnId: params.turnId || '',
        itemId: params.itemId || '',
        command: '',
        cwd: params.cwd || '',
        reason: params.reason || '',
        grantRoot: '',
        permissions: params.permissions || {},
        receivedAt: Date.now(),
      };
    } else if (method === 'item/tool/requestUserInput') {
      entry = {
        requestId: key,
        rawId: id,
        method,
        kind: 'userInput',
        threadId,
        turnId: params.turnId || '',
        itemId: params.itemId || '',
        command: '',
        cwd: '',
        reason: '',
        grantRoot: '',
        isBlocking: params.isBlocking !== false,
        questions: Array.isArray(params.questions)
          ? params.questions.map((q) => ({
              id: String(q.id || ''),
              header: String(q.header || ''),
              question: String(q.question || ''),
              isOther: Boolean(q.isOther),
              isSecret: Boolean(q.isSecret),
              options: Array.isArray(q.options)
                ? q.options.map((o) => ({
                    label: String(o.label || ''),
                    description: String(o.description || ''),
                  }))
                : null,
            }))
          : [],
        receivedAt: Date.now(),
      };
    }

    if (!entry) return;

    this.pendingApprovals.set(key, entry);
    if (threadId) {
      const live = this._getOrCreateLive(threadId);
      const label =
        entry.kind === 'userInput'
          ? 'Question (userInput)'
          : entry.kind === 'permissions'
            ? 'Approval needed (permissions)'
            : entry.kind === 'fileChange'
              ? 'Approval needed (file)'
              : 'Approval needed (cmd)';
      const detail =
        entry.kind === 'userInput'
          ? (entry.questions || []).map((q) => q.question || q.header).filter(Boolean).join(' | ')
          : entry.command || entry.reason || entry.grantRoot || JSON.stringify(entry.permissions || {});
      this._pushEvent(live, label, detail);
    }
    this._emitThreadEvent(threadId, 'pending_request', { request: this._publicRequest(entry) });
  }

  respondRequest({ requestId, decision, answers }) {
    const key = String(requestId || '').trim();
    const req = this.pendingApprovals.get(key);
    if (!req) {
      throw new Error(`Pending request "${key}" not found or already resolved.`);
    }
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('Not connected to codex app-server.');
    }

    let resultPayload;
    if (req.kind === 'userInput') {
      if (!answers || typeof answers !== 'object') {
        throw new Error('`answers` object mapping questionId -> string | string[] is required for userInput requests.');
      }
      const normalized = {};
      for (const [qId, val] of Object.entries(answers)) {
        if (val && typeof val === 'object' && Array.isArray(val.answers)) {
          normalized[qId] = { answers: val.answers.map((s) => String(s)) };
        } else if (Array.isArray(val)) {
          normalized[qId] = { answers: val.map((s) => String(s)) };
        } else if (val !== undefined && val !== null) {
          normalized[qId] = { answers: [String(val)] };
        }
      }
      resultPayload = { answers: normalized };
    } else if (req.kind === 'permissions') {
      const allowed = ['accept', 'acceptForSession', 'decline', 'cancel'];
      if (!allowed.includes(decision)) {
        throw new Error(`Unsupported decision for permissions request: ${decision}`);
      }
      if (decision === 'accept' || decision === 'acceptForSession') {
        resultPayload = {
          permissions: req.permissions || {},
          scope: decision === 'acceptForSession' ? 'session' : 'turn',
        };
      } else {
        resultPayload = {
          permissions: {},
          scope: 'turn',
        };
      }
    } else {
      const allowed = ['accept', 'acceptForSession', 'decline', 'cancel'];
      if (!allowed.includes(decision)) {
        throw new Error(`Unsupported decision: ${decision}`);
      }
      resultPayload = { decision };
    }

    this.ws.send(
      JSON.stringify({
        jsonrpc: '2.0',
        id: req.rawId,
        result: resultPayload,
      })
    );
    this.pendingApprovals.delete(key);

    if (req.threadId) {
      const live = this._getOrCreateLive(req.threadId);
      const summary =
        req.kind === 'userInput'
          ? JSON.stringify(resultPayload.answers).slice(0, 180)
          : `${decision} ${req.command || req.reason || ''}`.trim();
      this._pushEvent(live, req.kind === 'userInput' ? 'Answered userInput' : `Approval: ${decision}`, summary);
    }
    return { ok: true, requestId: key, kind: req.kind, decision: decision || null };
  }

  respondApproval({ requestId, decision }) {
    return this.respondRequest({ requestId, decision });
  }

  async waitForEvent({ threadId = '', sessionKey = 'default', timeoutSec = 90 } = {}) {
    await this.ensureConnected({ autoStart: false });
    const initial = await this.getLiveStatus(threadId, sessionKey);
    if (!initial.hasActive || !initial.live?.threadId) {
      return {
        event: 'no_active_thread',
        threadId: '',
        status: 'idle',
        pendingRequests: [],
      };
    }

    const targetId = initial.live.threadId;
    const initialPending = this.getPendingRequests(targetId);
    if (initialPending.length > 0) {
      return {
        event: 'pending_request',
        threadId: targetId,
        turnId: initial.live.turnId,
        status: initial.live.status,
        cwd: initial.live.cwd,
        pendingRequests: initialPending,
      };
    }

    const terminalStatuses = new Set(['completed', 'failed', 'interrupted']);
    if (terminalStatuses.has(initial.live.status)) {
      return {
        event: 'turn_completed',
        threadId: targetId,
        turnId: initial.live.turnId,
        status: initial.live.status,
        cwd: initial.live.cwd,
        changedFiles: initial.live.changedFiles || [],
        summary: (initial.live.agentMessage || '').slice(-1000),
        error: initial.live.error || null,
        pendingRequests: [],
      };
    }

    const clampedMs = Math.max(5, Math.min(240, Number(timeoutSec) || 90)) * 1000;
    const triggered = await new Promise((resolve) => {
      const waiter = {
        threadId: targetId,
        resolve: (ev) => {
          clearTimeout(timer);
          resolve(ev);
        },
      };
      const timer = setTimeout(() => {
        this.eventWaiters.delete(waiter);
        resolve({ event: 'timeout', threadId: targetId });
      }, clampedMs);
      this.eventWaiters.add(waiter);
    });

    const latest = await this.getLiveStatus(targetId, sessionKey).catch(() => initial);
    const live = latest.live || initial.live;
    const pendingRequests = this.getPendingRequests(targetId);

    if (pendingRequests.length > 0) {
      return {
        event: 'pending_request',
        threadId: targetId,
        turnId: live.turnId,
        status: live.status,
        cwd: live.cwd,
        pendingRequests,
      };
    }

    if (terminalStatuses.has(live.status) || triggered.event === 'turn_completed') {
      return {
        event: 'turn_completed',
        threadId: targetId,
        turnId: live.turnId,
        status: live.status,
        cwd: live.cwd,
        changedFiles: live.changedFiles || [],
        summary: (live.agentMessage || '').slice(-1000),
        error: live.error || null,
        pendingRequests: [],
      };
    }

    return {
      event: triggered.event || 'timeout',
      threadId: targetId,
      turnId: live.turnId,
      status: live.status,
      cwd: live.cwd,
      stepCount: live.timeline?.length || 0,
      recentEvents: (live.events || []).slice(-3),
      activeCommand: live.activeCommand || '',
      error: live.error || null,
      pendingRequests: [],
    };
  }

  _tryConnectOnce(timeoutMs = 2000) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const sock = new WebSocket(this.wsUrl);
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { sock.close(); } catch {}
          reject(new Error(`WebSocket connect timeout (${this.wsUrl})`));
        }
      }, timeoutMs);

      sock.addEventListener('open', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(sock);
        }
      });
      sock.addEventListener('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(err?.message || `WebSocket connection failed (${this.wsUrl})`));
        }
      });
    });
  }

  _attachSocket(sock) {
    this.ws = sock;
    this.connected = true;
    this.lastError = null;

    sock.addEventListener('message', (event) => {
      const raw = typeof event.data === 'string' ? event.data : String(event.data || '');
      for (const line of raw.split('\n').filter(Boolean)) {
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id !== undefined && msg.method === undefined && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) {
            entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          } else {
            entry.resolve(msg.result);
          }
        } else if (msg.method && msg.id === undefined) {
          this._handleNotification(msg.method, msg.params);
        } else if (msg.method && msg.id !== undefined) {
          this._handleServerRequest(msg.id, msg.method, msg.params);
        }
      }
    });

    sock.addEventListener('close', () => {
      if (this.ws === sock) {
        this.ws = null;
        this.connected = false;
        this.pendingApprovals.clear();
        for (const waiter of [...this.eventWaiters]) {
          this.eventWaiters.delete(waiter);
          waiter.resolve({ event: 'disconnected', threadId: waiter.threadId });
        }
        for (const [, entry] of this.pending) {
          entry.reject(new Error('WebSocket connection closed'));
        }
        this.pending.clear();
      }
    });

    sock.addEventListener('error', (err) => {
      this.lastError = err?.message || 'WebSocket error';
    });
  }

  _resolveLatestBinary({ forceProbe = false } = {}) {
    const cacheFile = this._dataPath('resolved-binary.json');
    if (process.platform === 'win32') {
      return resolveCodexBinaryWin32(cacheFile, { forceProbe });
    }
    return resolveCodexBinaryPosix(cacheFile, { forceProbe });
  }

  _stopManagedAppServer() {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {}
      this.ws = null;
      this.connected = false;
    }
    try {
      if (process.platform === 'win32') {
        const needle = `--listen ${this.wsUrl}`;
        const psCmd = `Get-CimInstance Win32_Process -Filter "Name = 'codex.exe'" | Where-Object { $_.CommandLine -like ${psSingleQuote('*' + needle + '*')} } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
        execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], {
          timeout: 5000,
          windowsHide: true,
          stdio: 'ignore',
        });
      } else {
        execFileSync('pkill', ['-f', `app-server --listen ${this.wsUrl}`], {
          timeout: 3000,
          stdio: 'ignore',
        });
      }
    } catch {
      // Ignore if already exited.
    }
  }

  async upgradeServerIfNeeded({ force = false } = {}) {
    if (!this.connected || !this.serverInfo?.userAgent) return false;
    const runningSemver = parseSemver(this.serverInfo.userAgent);
    const latest = this._resolveLatestBinary({ forceProbe: force });
    const latestSemver = parseSemver(latest.version || '');

    // Also switch over if port 4500 is still running a non-Desktop binary (e.g. old VS Code extension)
    // while Codex Desktop App is installed.
    let runningNonDesktop = false;
    if (process.platform === 'win32' && latest.source === 'desktop') {
      try {
        const needle = `--listen ${this.wsUrl}`;
        const exeOut = execFileSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `(Get-CimInstance Win32_Process -Filter "Name = 'codex.exe'" | Where-Object { $_.CommandLine -like ${psSingleQuote('*' + needle + '*')} } | Select-Object -First 1).ExecutablePath`,
          ],
          { encoding: 'utf8', timeout: 4000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
        ).trim();
        if (exeOut && exeOut.toLowerCase() !== latest.exe.toLowerCase()) {
          runningNonDesktop = true;
        }
      } catch {}
    }

    const isNewer = Boolean(latestSemver.raw && compareSemver(latestSemver, runningSemver) > 0);
    if (!isNewer && !runningNonDesktop) {
      return false;
    }

    // Never interrupt an active running Codex turn unless explicitly forced.
    if (!force) {
      try {
        const recent = await this.listThreads({ limit: 15, useStateDbOnly: true });
        if (recent.some((t) => t.status === 'active')) {
          return false;
        }
      } catch {
        return false;
      }
    }

    this._stopManagedAppServer();
    await sleep(300);
    this.modelsCache = [];
    this.modelsFetchedAt = 0;
    await this.ensureConnected({ autoStart: true });
    return true;
  }

  _spawnDetachedAppServer({ forceProbe = false } = {}) {
    if (process.platform === 'win32') {
      const { exe, prefixArgs } = this._resolveLatestBinary({ forceProbe });
      const allArgs = [...prefixArgs, 'app-server', '--listen', this.wsUrl];
      const argArrayLiteral = `@(${allArgs.map(psSingleQuote).join(', ')})`;
      const psCmd = `Start-Process -FilePath ${psSingleQuote(exe)} -ArgumentList ${argArrayLiteral} -WindowStyle Hidden`;
      // Launch PowerShell with detached:false + windowsHide:true so NO console window flashes;
      // Start-Process spawns codex.exe detached and completely hidden.
      const launcher = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psCmd],
        {
          detached: false,
          stdio: 'ignore',
          windowsHide: true,
        }
      );
      launcher.unref();
      return;
    }

    const { exe } = this._resolveLatestBinary({ forceProbe });
    const child = spawn(exe, ['app-server', '--listen', this.wsUrl], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
  }

  async ensureConnected({ autoStart = true } = {}) {
    if (this.connected && this.ws && this.ws.readyState === WebSocket.OPEN) {
      return this.getHealth();
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.connectPromise = (async () => {
      try {
        let sock;
        try {
          sock = await this._tryConnectOnce(600);
        } catch (firstErr) {
          if (!autoStart) {
            this.lastError = firstErr.message;
            throw firstErr;
          }
          this._spawnDetachedAppServer();
          const deadline = Date.now() + 18000;
          let lastErr = firstErr;
          while (Date.now() < deadline) {
            await sleep(180);
            try {
              sock = await this._tryConnectOnce(600);
              break;
            } catch (e) {
              lastErr = e;
            }
          }
          if (!sock) {
            this.lastError = lastErr.message;
            throw new Error(`Failed to start or connect to codex app-server at ${this.wsUrl}: ${lastErr.message}`);
          }
        }

        this._attachSocket(sock);

        const initRes = await this._rpcRaw('initialize', {
          clientInfo: {
            name: 'antigravity-codex-bridge',
            title: 'Antigravity Codex Bridge',
            version: '1.0.0',
          },
          capabilities: { experimentalApi: true },
        }, 12000);
        this.serverInfo = initRes;
        this._notifyRaw('initialized', {});
        return this.getHealth();
      } finally {
        this.connectPromise = null;
      }
    })();

    return this.connectPromise;
  }

  _notifyRaw(method, params = {}) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('Not connected to codex app-server');
    }
    this.ws.send(JSON.stringify({ jsonrpc: '2.0', method, params }));
  }

  _rpcRaw(method, params = {}, timeoutMs = 20000) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Not connected to codex app-server'));
    }
    const id = this.nextRpcId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RPC timeout (${timeoutMs}ms) for ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  async rpc(method, params = {}, timeoutMs = 25000) {
    await this.ensureConnected({ autoStart: true });
    return this._rpcRaw(method, params, timeoutMs);
  }

  async listModels({ forceRefresh = false } = {}) {
    const CACHE_TTL_MS = 10 * 60 * 1000;
    const isFresh = this.modelsCache.length > 0 && Date.now() - this.modelsFetchedAt < CACHE_TTL_MS;
    if (!forceRefresh && isFresh) {
      return this.modelsCache;
    }

    const fetchNow = async () => {
      const rawList = [];
      let cursor = null;
      for (let page = 0; page < 5; page++) {
        const params = { includeHidden: false, limit: 50 };
        if (cursor) params.cursor = cursor;
        const res = await this.rpc('model/list', params);
        const batch = Array.isArray(res?.data) ? res.data : Array.isArray(res?.models) ? res.models : [];
        rawList.push(...batch);
        cursor = res?.nextCursor || null;
        if (!cursor || batch.length === 0) break;
      }
      const normalized = rawList.map((m) => {
        const serviceTiers = Array.isArray(m.serviceTiers) ? m.serviceTiers : [];
        const additionalSpeedTiers = Array.isArray(m.additionalSpeedTiers) ? m.additionalSpeedTiers : [];
        const fastTierObj = serviceTiers.find((t) => /fast|priority/i.test(t.id || t.name || ''))
          || serviceTiers.find((t) => t.id && t.id !== m.defaultServiceTier && t.id !== 'default' && t.id !== 'flex');
        const fastTierId = fastTierObj?.id
          || additionalSpeedTiers.find((id) => /fast|priority/i.test(id))
          || additionalSpeedTiers[0]
          || 'fast';
        const fastTierLabel = fastTierObj?.name || (fastTierObj ? fastTierObj.id : 'Fast');
        const fastTierDescription = fastTierObj?.description || 'Faster token generation (serviceTier: fast)';

        return {
          id: m.id || m.model,
          model: m.model || m.id,
          displayName: m.displayName || m.id || m.model,
          description: m.description || '',
          isDefault: Boolean(m.isDefault),
          defaultReasoningEffort: m.defaultReasoningEffort || 'medium',
          supportedReasoningEfforts: Array.isArray(m.supportedReasoningEfforts)
            ? m.supportedReasoningEfforts.map((opt) =>
                typeof opt === 'string'
                  ? { reasoningEffort: opt, description: '' }
                  : { reasoningEffort: opt.reasoningEffort, description: opt.description || '' }
              )
            : [],
          serviceTiers,
          defaultServiceTier: m.defaultServiceTier || null,
          fastTierId,
          fastTierLabel,
          fastTierDescription,
        };
      });
      if (normalized.length > 0) {
        this.modelsCache = normalized;
        this.modelsFetchedAt = Date.now();
        this._writeJson('models-cache.json', normalized);
      }
      return this.modelsCache;
    };

    // Stale-while-revalidate: if we have disk-cached models and aren't forcing refresh,
    // return immediately (0ms) and refresh in the background!
    if (!forceRefresh && this.modelsCache.length > 0) {
      if (!this.modelsFetchPromise) {
        this.modelsFetchPromise = fetchNow().catch(() => this.modelsCache).finally(() => {
          this.modelsFetchPromise = null;
        });
      }
      return this.modelsCache;
    }

    if (!this.modelsFetchPromise) {
      this.modelsFetchPromise = fetchNow().finally(() => {
        this.modelsFetchPromise = null;
      });
    }
    return this.modelsFetchPromise;
  }

  async listThreads({ cwd = '', searchTerm = '', limit = 50, useStateDbOnly = true } = {}) {
    const normalizedCwd = cwd && cwd.trim() ? path.resolve(cwd.trim()) : '';
    const params = {
      limit,
      sortKey: 'updated_at',
      sortDirection: 'desc',
      archived: false,
      useStateDbOnly,
    };
    if (normalizedCwd) params.cwd = normalizedCwd;
    if (searchTerm && searchTerm.trim()) params.searchTerm = searchTerm.trim();

    const res = await this.rpc('thread/list', params);
    const rawList = Array.isArray(res?.data) ? res.data : Array.isArray(res?.threads) ? res.threads : [];
    return rawList.map((t) => ({
      id: t.id,
      cwd: t.cwd || '',
      name: t.name || t.preview?.slice(0, 64) || '(Untitled thread)',
      preview: (t.preview || '').slice(0, 140),
      updatedAt: t.updatedAt || t.createdAt || 0,
      status: typeof t.status === 'string' ? t.status : t.status?.type || 'idle',
      gitBranch: t.gitInfo?.branch || null,
    }));
  }

  async listRecentWorkspaces({ useStateDbOnly = true } = {}) {
    const allThreads = await this.listThreads({ limit: 80, useStateDbOnly });
    const counts = new Map();
    const lastSeen = new Map();
    for (const t of allThreads) {
      if (!t.cwd) continue;
      counts.set(t.cwd, (counts.get(t.cwd) || 0) + 1);
      lastSeen.set(t.cwd, Math.max(lastSeen.get(t.cwd) || 0, t.updatedAt || 0));
    }
    const workspaces = [...counts.keys()]
      .sort((a, b) => (lastSeen.get(b) || 0) - (lastSeen.get(a) || 0))
      .map((cwd) => ({
        cwd,
        threadCount: counts.get(cwd) || 0,
        lastUsedAt: lastSeen.get(cwd) || 0,
      }));
    return { workspaces, allThreads };
  }

  async warmup() {
    try {
      await this.ensureConnected({ autoStart: true });
      await this.upgradeServerIfNeeded({ force: false }).catch(() => {});
      await Promise.all([
        this.listModels({ forceRefresh: true }).catch(() => {}),
        this.listRecentWorkspaces({ useStateDbOnly: true }).catch(() => {}),
      ]);
    } catch {
      // Warmup is best-effort; explicit tool calls handle errors gracefully.
    }
  }

  async readThread(threadId, includeTurns = true) {
    return this.rpc('thread/read', { threadId, includeTurns });
  }

  async dispatchTask({
    sessionKey = 'default',
    cwd,
    mode = 'new',
    threadId = '',
    model = '',
    effort = '',
    fastMode = false,
    autoReview = true,
    serviceTier = null,
    sandbox = 'workspace-write',
    approvalPolicy = 'on-request',
    prompt,
  }) {
    if (!prompt || !prompt.trim()) {
      throw new Error('Prompt/plan cannot be empty.');
    }
    if (!cwd || !cwd.trim()) {
      throw new Error('Workspace directory (cwd) is required.');
    }

    await this.ensureConnected({ autoStart: true });
    if (this.modelsCache.length === 0) {
      await this.listModels().catch(() => {});
    }

    const cleanCwd = cwd.trim();
    const chosenModelObj = this.modelsCache.find((m) => m.id === model || m.model === model)
      || this.modelsCache.find((m) => m.isDefault)
      || this.modelsCache[0];
    const resolvedModel = model || chosenModelObj?.model || null;
    const resolvedEffort = effort || chosenModelObj?.defaultReasoningEffort || null;

    let resolvedServiceTier = serviceTier;
    if (resolvedServiceTier === null || resolvedServiceTier === undefined) {
      if (fastMode) {
        resolvedServiceTier = chosenModelObj?.fastTierId || 'fast';
      } else {
        resolvedServiceTier = null;
      }
    }

    let targetThreadId = threadId?.trim() || '';
    let forkedFromThreadId = null;
    if (mode === 'resume' && targetThreadId) {
      let alreadyLoadedHere = false;
      try {
        const loadedRes = await this.rpc('thread/loaded/list', {});
        const loadedIds = Array.isArray(loadedRes?.data) ? loadedRes.data : [];
        alreadyLoadedHere = loadedIds.includes(targetThreadId);
      } catch {}

      if (!alreadyLoadedHere) {
        try {
          const resumeRes = await this.rpc('thread/resume', {
            threadId: targetThreadId,
            cwd: cleanCwd,
            model: resolvedModel,
            serviceTier: resolvedServiceTier,
            approvalPolicy,
            sandbox,
          });
          targetThreadId = resumeRes?.thread?.id || targetThreadId;
        } catch (resumeErr) {
          const msg = String(resumeErr?.message || resumeErr || '');
          if (/already has an active writer/i.test(msg)) {
            // Another Codex client (e.g. Codex Desktop App or VS Code extension) holds the
            // cross-process writer lock on this thread. First verify no turn is actively running.
            let turnInProgress = false;
            try {
              const check = await this.readThread(targetThreadId, true);
              const turns = Array.isArray(check?.thread?.turns) ? check.thread.turns : [];
              const lastTurn = turns[turns.length - 1];
              if (lastTurn && lastTurn.status === 'inProgress') {
                turnInProgress = true;
              }
            } catch {}
            if (turnInProgress) {
              throw new Error(
                `Thread ${targetThreadId} is currently executing an in-progress turn in another Codex client. Wait for it to finish or interrupt it before sending a follow-up.`
              );
            }
            // Seamlessly fork the locked idle thread so 100% of prior Codex conversation history
            // & context is preserved without colliding with the other client's writer lock.
            const originalId = targetThreadId;
            const forkRes = await this.rpc('thread/fork', {
              threadId: originalId,
              cwd: cleanCwd,
              model: resolvedModel,
              serviceTier: resolvedServiceTier,
              approvalPolicy,
              sandbox,
              excludeTurns: true,
            });
            const forkedId = forkRes?.thread?.id;
            if (!forkedId) {
              throw resumeErr;
            }
            forkedFromThreadId = originalId;
            targetThreadId = forkedId;
          } else {
            throw resumeErr;
          }
        }
      }
    } else {
      const startRes = await this.rpc('thread/start', {
        cwd: cleanCwd,
        model: resolvedModel,
        serviceTier: resolvedServiceTier,
        approvalPolicy,
        sandbox,
      });
      targetThreadId = startRes?.thread?.id;
      if (!targetThreadId) {
        throw new Error('thread/start did not return a thread id');
      }
    }

    const live = this._getOrCreateLive(targetThreadId);
    live.status = 'inProgress';
    live.startedAt = Date.now();
    live.completedAt = null;
    live.error = null;
    live.agentMessage = '';
    live.reasoning = '';
    live.commandOutput = '';
    live.diff = '';
    live.events = [];
    this._pushEvent(live, 'Dispatched to Codex', `${resolvedModel || 'default'} / ${resolvedEffort || 'default'}${resolvedServiceTier ? ` / ${resolvedServiceTier}` : ''}`);

    const sandboxPolicy = buildSandboxPolicy(sandbox, cleanCwd);
    const turnRes = await this.rpc('turn/start', {
      threadId: targetThreadId,
      input: [{ type: 'text', text: prompt.trim(), text_elements: [] }],
      cwd: cleanCwd,
      model: resolvedModel,
      effort: resolvedEffort,
      serviceTier: resolvedServiceTier,
      approvalPolicy,
      sandboxPolicy,
    });

    const turnId = turnRes?.turn?.id || null;
    live.turnId = turnId;

    const record = {
      sessionKey: this._sanitizeSessionKey(sessionKey),
      threadId: targetThreadId,
      ...(forkedFromThreadId ? { forkedFromThreadId } : {}),
      turnId,
      cwd: cleanCwd,
      mode,
      model: resolvedModel,
      effort: resolvedEffort,
      fastMode: Boolean(fastMode),
      autoReview: Boolean(autoReview),
      reviewNotifiedAt: null,
      serviceTier: resolvedServiceTier,
      sandbox,
      approvalPolicy,
      dispatchedAt: Date.now(),
    };
    this.lastDispatch = record;
    this.dispatchesByThread.set(targetThreadId, record);
    this._writeJson('last-dispatch.json', record);
    this._writeSessionRecord(sessionKey, { lastDispatch: record });
    this.savePrefs(
      {
        cwd: cleanCwd,
        // Once a conversation has started a Codex thread, default subsequent opens to resume it.
        mode: 'resume',
        threadId: targetThreadId,
        model: resolvedModel || '',
        effort: resolvedEffort || '',
        fastMode: Boolean(fastMode),
        autoReview: Boolean(autoReview),
        sandbox,
        approvalPolicy,
      },
      sessionKey
    );

    return record;
  }

  claimAutoReview({ sessionKey = 'default', threadId = '', turnId = '' } = {}) {
    const rec = this._readSessionRecord(sessionKey);
    const dispatch = rec.lastDispatch || (threadId ? this.dispatchesByThread.get(threadId) : null);
    if (!dispatch) return { claimed: false, reason: 'no_dispatch' };
    if (threadId && dispatch.threadId !== threadId) {
      return { claimed: false, reason: 'thread_mismatch' };
    }
    if (turnId && dispatch.turnId && dispatch.turnId !== turnId) {
      return { claimed: false, reason: 'turn_mismatch' };
    }
    if (dispatch.reviewNotifiedAt) {
      return { claimed: false, reason: 'already_notified', reviewNotifiedAt: dispatch.reviewNotifiedAt };
    }
    const now = Date.now();
    const updatedDispatch = { ...dispatch, reviewNotifiedAt: now };
    this.dispatchesByThread.set(updatedDispatch.threadId, updatedDispatch);
    if (rec.lastDispatch) {
      this._writeSessionRecord(sessionKey, { lastDispatch: updatedDispatch });
    }
    if (this.lastDispatch && this.lastDispatch.threadId === updatedDispatch.threadId && this.lastDispatch.turnId === updatedDispatch.turnId) {
      this.lastDispatch = updatedDispatch;
      this._writeJson('last-dispatch.json', updatedDispatch);
    }
    return { claimed: true, reviewNotifiedAt: now, lastDispatch: updatedDispatch };
  }

  async interruptTurn(threadId, turnId) {
    if (!threadId || !turnId) {
      throw new Error('threadId and turnId are required to interrupt.');
    }
    await this.rpc('turn/interrupt', { threadId, turnId });
    const live = this._getOrCreateLive(threadId);
    live.status = 'interrupted';
    live.completedAt = Date.now();
    this._pushEvent(live, 'Interrupt requested');
    return { ok: true, threadId, turnId };
  }

  _formatTimelineItem(item) {
    if (!item || typeof item !== 'object') return null;
    switch (item.type) {
      case 'agentMessage':
        if (!item.text) return null;
        return {
          id: item.id || '',
          type: 'message',
          text: String(item.text).slice(0, 6000),
          phase: item.phase || null,
        };
      case 'reasoning': {
        const summary = Array.isArray(item.summary) ? item.summary.filter(Boolean).join('\n') : '';
        const content = Array.isArray(item.content) ? item.content.filter(Boolean).join('\n') : '';
        const text = summary || content;
        if (!text) return null;
        return {
          id: item.id || '',
          type: 'reasoning',
          text: text.slice(0, 3000),
        };
      }
      case 'plan':
        if (!item.text) return null;
        return {
          id: item.id || '',
          type: 'plan',
          text: String(item.text).slice(0, 4000),
        };
      case 'commandExecution':
        return {
          id: item.id || '',
          type: 'command',
          command: String(item.command || '').slice(0, 800),
          cwd: item.cwd || '',
          status: item.status || 'completed',
          exitCode: item.exitCode ?? null,
          durationMs: item.durationMs ?? null,
          output: item.aggregatedOutput ? String(item.aggregatedOutput).slice(-2000) : '',
        };
      case 'fileChange':
        return {
          id: item.id || '',
          type: 'fileChange',
          status: item.status || 'completed',
          files: Array.isArray(item.changes)
            ? item.changes.map((c) => ({
                path: c.path || '',
                kind: typeof c.kind === 'string' ? c.kind : c.kind?.type || 'update',
                diff: c.diff ? String(c.diff).slice(0, 3000) : '',
              }))
            : [],
        };
      case 'mcpToolCall':
        return {
          id: item.id || '',
          type: 'tool',
          name: `${item.server || 'mcp'}/${item.tool || 'call'}`,
          status: item.status || 'completed',
          durationMs: item.durationMs ?? null,
        };
      case 'dynamicToolCall':
        return {
          id: item.id || '',
          type: 'tool',
          name: item.tool || 'tool',
          status: item.status || 'completed',
          durationMs: item.durationMs ?? null,
        };
      case 'webSearch':
        return {
          id: item.id || '',
          type: 'tool',
          name: `webSearch: ${item.query || ''}`.slice(0, 200),
          status: 'completed',
          durationMs: null,
        };
      default:
        return null;
    }
  }

  async getLiveStatus(threadId, sessionKey = 'default') {
    const sessionDispatch =
      this.getLastDispatch(sessionKey) ||
      (threadId && this.dispatchesByThread.get(threadId.trim())) ||
      null;
    const targetId = (threadId && threadId.trim()) || sessionDispatch?.threadId || '';
    if (!targetId) {
      return { hasActive: false, lastDispatch: sessionDispatch };
    }
    const live = this._getOrCreateLive(targetId);

    // Sync with authoritative thread/read when connected so full step-by-step items
    // are always visible even across MCP reloads or conversation switches.
    let threadName = '';
    let threadCwd = sessionDispatch?.cwd || '';
    let threadStatusType = '';
    let turnCount = 0;
    if (this.connected) {
      try {
        const readRes = await this.readThread(targetId, true);
        const thread = readRes?.thread;
        if (thread) {
          threadName = thread.name || thread.preview?.slice(0, 80) || '';
          threadCwd = thread.cwd || threadCwd;
          if (typeof thread.status === 'string') {
            threadStatusType = thread.status;
          } else if (thread.status && typeof thread.status === 'object') {
            threadStatusType = thread.status.type || '';
            live.activeFlags = Array.isArray(thread.status.activeFlags) ? thread.status.activeFlags : [];
          }
          const turns = Array.isArray(thread.turns) ? thread.turns : [];
          turnCount = turns.length;
          const lastTurn = turns[turns.length - 1];
          if (lastTurn) {
            if (lastTurn.id) live.turnId = lastTurn.id;
            if (lastTurn.status) live.status = lastTurn.status;
            if (lastTurn.startedAt && !live.startedAt) {
              live.startedAt = lastTurn.startedAt * 1000;
            }
            if (lastTurn.completedAt) {
              live.completedAt = lastTurn.completedAt * 1000;
            }
            if (lastTurn.error?.message) {
              live.error = lastTurn.error.message;
            }
            const items = Array.isArray(lastTurn.items) ? lastTurn.items : [];
            const timeline = [];
            const changedFiles = [];
            const agentMsgs = [];
            for (const item of items) {
              const formatted = this._formatTimelineItem(item);
              if (formatted) timeline.push(formatted);
              if (item.type === 'agentMessage' && item.text) {
                agentMsgs.push(item.text);
              }
              if (item.type === 'fileChange' && Array.isArray(item.changes)) {
                for (const ch of item.changes) {
                  if (ch.path && !changedFiles.includes(ch.path)) changedFiles.push(ch.path);
                }
              }
            }
            live.timeline = timeline.slice(-60);
            live.changedFiles = changedFiles;
            if (agentMsgs.length > 0) {
              const joined = agentMsgs.join('\n\n').slice(-12000);
              if (!live.agentMessage || live.status !== 'inProgress') {
                live.agentMessage = joined;
              }
            }
          }
        }
      } catch {
        // Keep cached live state if thread/read is temporarily unavailable.
      }
    }

    const approvals = this.getPendingRequests(targetId);

    return {
      hasActive: true,
      lastDispatch: sessionDispatch,
      live: {
        threadId: live.threadId,
        threadName,
        cwd: threadCwd,
        threadStatus: threadStatusType,
        activeFlags: live.activeFlags || [],
        turnCount,
        turnId: live.turnId,
        status: live.status,
        startedAt: live.startedAt,
        completedAt: live.completedAt,
        agentMessage: live.agentMessage,
        reasoning: live.reasoning,
        activeCommand: live.activeCommand || '',
        commandOutput: live.commandOutput,
        planSteps: live.planSteps || [],
        diff: live.diff,
        timeline: live.timeline || [],
        changedFiles: live.changedFiles || [],
        events: live.events,
        pendingApprovals: approvals,
        pendingRequests: approvals,
        error: live.error,
      },
    };
  }
}

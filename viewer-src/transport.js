/**
 * viewer-src/transport.js
 *
 * HTTP(acm ui), 정적 스냅샷(export --format=html), MCP App, VS Code 웹뷰 4모드 통신 계층.
 */

const BRIDGE_APP_INFO = { name: 'agent-context-memory', version: '0.8.0' };
// VS Code 확장 호스트가 acm/command 알림으로 보낼 수 있는 뷰어 명령(extensions/vscode/src/viewer-commands.cjs와 동일).
const VSCODE_VIEWER_COMMANDS = new Set(['newTask']);

const HOST_FEATURES = {
  http: {
    bridge: false,
    chatDispatch: false,
    openFile: false,
    nativeExport: false,
    exportHtml: true,
    themeToggle: true,
    prefStore: 'local',
    openInEditor: false,
    workspacePathInput: false,
    ctrlKSearch: true,
  },
  snapshot: {
    bridge: false,
    chatDispatch: false,
    openFile: false,
    nativeExport: false,
    exportHtml: false,
    themeToggle: true,
    prefStore: 'local',
    openInEditor: false,
    workspacePathInput: false,
    ctrlKSearch: true,
  },
  'mcp-app': {
    bridge: true,
    chatDispatch: true,
    openFile: true,
    nativeExport: false,
    exportHtml: false,
    themeToggle: true,
    prefStore: 'none',
    openInEditor: false,
    workspacePathInput: true,
    ctrlKSearch: true,
  },
  vscode: {
    bridge: true,
    chatDispatch: false,
    openFile: true,
    nativeExport: true,
    exportHtml: true,
    themeToggle: false,
    prefStore: 'vscode',
    openInEditor: true,
    workspacePathInput: false,
    // Ctrl/Cmd+K는 VS Code 코드(chord) 단축키 접두키와 충돌하므로 비활성화한다.
    ctrlKSearch: false,
  },
};

/**
 * 실행 모드별 호스트 기능 플래그를 반환한다. 알 수 없는 모드는 http로 간주한다.
 */
export function getHostFeatures(mode) {
  const key = Object.prototype.hasOwnProperty.call(HOST_FEATURES, mode) ? mode : 'http';
  return { ...HOST_FEATURES[key] };
}

/**
 * VS Code 호스트가 acm/ready로 알린 에이전트 새 세션 목록을 정규화한다.
 * @returns {Array<{ id: string, label: string, available: boolean }>}
 */
export function normalizeAgentSessions(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const id = String(entry.id || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, label: String(entry.label || id), available: entry.available === true });
  }
  return out;
}

/**
 * acquireVsCodeApi()는 웹뷰당 한 번만 호출할 수 있으므로 결과를 window에 캐시한다.
 */
export function getVsCodeApi() {
  if (typeof window === 'undefined' || !window) return null;
  if (window.__ACM_VSCODE_API__) return window.__ACM_VSCODE_API__;
  if (typeof window.acquireVsCodeApi !== 'function') return null;
  try {
    window.__ACM_VSCODE_API__ = window.acquireVsCodeApi();
  } catch (_) {
    return null;
  }
  return window.__ACM_VSCODE_API__ || null;
}

function unwrapToolResult(res) {
  if (res && res.isError) {
    const txt = res.content && res.content[0] && res.content[0].text;
    let errMsg = txt || 'Tool call failed';
    let body = null;
    try {
      const parsed = JSON.parse(txt);
      if (parsed && parsed.error) errMsg = parsed.error;
      if (parsed && typeof parsed === 'object') body = parsed;
    } catch (_) {}
    const err = new Error(errMsg);
    if (body) err.body = body;
    throw err;
  }
  if (res && res.structuredContent) return res.structuredContent;
  const text = res && res.content && res.content[0] && res.content[0].text;
  return text ? JSON.parse(text) : {};
}

export async function apiGet(url, signal) {
  const res = await fetch(url, { signal, headers: { Accept: 'application/json' } });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export async function apiPost(url, body, sessionToken, signal, options = {}) {
  const res = await fetch(url, {
    signal,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-ACM-Token': sessionToken || '',
    },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json();
  // 프로필 경합(409)은 사유(reason)를 담은 결과 본문이므로 그대로 돌려준다. 그 밖의 409·오류는 기존대로 예외다.
  if (res.status === 409 && options.conflictBody && data && typeof data.reason === 'string') return data;
  if (!res.ok) {
    // 오류 본문(code, committed, failed, pending 등)을 함께 넘겨 호출자가 부분 결과를 반영할 수 있게 한다.
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.body = data;
    throw err;
  }
  return data;
}

/**
 * Antigravity / MCP App JSON-RPC 2.0 postMessage 브릿지를 생성한다.
 */
export function createMcpBridge({ config, onHostContext, onHostCapabilities, onToolResult }) {
  if (config.mode !== 'mcp-app') return null;

  let nextId = 1;
  let initialResultReceived = false;
  let hostCapabilities = {};
  const pending = new Map();

  function handleMessage(event) {
    const msg = event && event.data;
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return;

    if (msg.id !== undefined && msg.method === undefined && pending.has(msg.id)) {
      const entry = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        const rpcErr = new Error(msg.error.message || 'MCP App RPC error');
        if (msg.error.code !== undefined) rpcErr.code = msg.error.code;
        entry.reject(rpcErr);
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    if (msg.method === 'ping' && msg.id !== undefined) {
      window.parent.postMessage({ jsonrpc: '2.0', id: msg.id, result: {} }, '*');
      return;
    }

    if (msg.method === 'ui/notifications/host-context-changed') {
      if (onHostContext) onHostContext(msg.params);
      return;
    }

    if (msg.method === 'ui/notifications/tool-result') {
      if (msg.params && msg.params.structuredContent) {
        initialResultReceived = true;
        if (onToolResult) onToolResult(msg.params.structuredContent);
      }
    }
  }

  window.addEventListener('message', handleMessage);

  function request(method, params, opts) {
    const timeoutMs = (opts && Number(opts.timeoutMs)) || 15000;
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP App bridge timeout: ${method}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      window.parent.postMessage({ jsonrpc: '2.0', id, method, params: params || {} }, '*');
    });
  }

  function notify(method, params) {
    window.parent.postMessage({ jsonrpc: '2.0', method, params: params || {} }, '*');
  }

  function toFileUri(rootDir, relPath) {
    const base = String(rootDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
    const rel = String(relPath || '').replace(/\\/g, '/').replace(/^\.?\/+/, '');
    const joined = base ? `${base}/${rel}` : rel;
    const encoded = joined
      .split('/')
      .map((seg, idx) => (idx === 0 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
      .join('/');
    return /^[A-Za-z]:\//.test(joined)
      ? `file:///${encoded}`
      : `file://${encoded.startsWith('/') ? '' : '/'}${encoded}`;
  }

  return {
    hasInitialToolResult: () => initialResultReceived,
    canSendMessage: () => Boolean(hostCapabilities && hostCapabilities.message),
    destroy() {
      window.removeEventListener('message', handleMessage);
    },
    async connect() {
      const initRes = await request('ui/initialize', {
        protocolVersion: '2026-01-26',
        appInfo: { ...BRIDGE_APP_INFO },
        appCapabilities: {},
      });
      if (initRes && initRes.hostCapabilities && typeof initRes.hostCapabilities === 'object') {
        hostCapabilities = initRes.hostCapabilities;
        if (onHostCapabilities) onHostCapabilities(hostCapabilities);
      } else {
        hostCapabilities = {};
        if (onHostCapabilities) onHostCapabilities({});
      }
      if (initRes && initRes.hostContext && onHostContext) {
        onHostContext(initRes.hostContext);
      }
      notify('ui/notifications/initialized', {});
      if (typeof ResizeObserver === 'function' && document.body) {
        let lastH = 0;
        const ro = new ResizeObserver(() => {
          const h = Math.ceil(document.body.scrollHeight);
          if (h > 0 && Math.abs(h - lastH) >= 2) {
            lastH = h;
            notify('ui/notifications/size-changed', { height: h });
          }
        });
        ro.observe(document.body);
      }
      return initRes;
    },
    async callServerTool(name, args, opts) {
      const res = await request('tools/call', { name, arguments: args || {} }, opts);
      return unwrapToolResult(res);
    },
    async openWorkspaceFile(rootDir, relPath) {
      if (!rootDir || !relPath) return { ok: false, reason: 'invalid_path' };
      const uri = toFileUri(rootDir, relPath);
      try {
        const res = await request('com.google.antigravity/toggle-aux-pane', {
          tabType: 'fileView',
          uri,
        });
        if (res && res.isError) {
          return { ok: false, reason: 'host_error' };
        }
        return { ok: true };
      } catch (err) {
        const code = err && typeof err.code === 'number' ? err.code : null;
        const msg = err && err.message ? String(err.message) : '';
        const unsupported = code === -32601 || /method not found/i.test(msg);
        return { ok: false, reason: unsupported ? 'unsupported' : 'error', error: msg };
      }
    },
    /** MCP Apps 표준 `ui/open-link`로 호스트에 외부 링크 열기를 요청한다(http/https만 허용). */
    async openExternalLink(url) {
      const value = String(url || '');
      if (!/^https?:\/\//i.test(value)) return { ok: false, reason: 'invalid_url' };
      try {
        const res = await request('ui/open-link', { url: value });
        if (res && res.isError) return { ok: false, reason: 'host_error' };
        return { ok: true };
      } catch (err) {
        const code = err && typeof err.code === 'number' ? err.code : null;
        const msg = err && err.message ? String(err.message) : '';
        const unsupported = code === -32601 || /method not found/i.test(msg);
        return { ok: false, reason: unsupported ? 'unsupported' : 'error', error: msg };
      }
    },
    async sendMessage(text, { target = 'current' } = {}) {
      const messageText = String(text || '').trim();
      if (!messageText) {
        throw new Error('Empty message text');
      }
      const params = {
        role: 'user',
        content: [{ type: 'text', text: messageText }],
      };
      if (target === 'new') {
        params._meta = {
          'com.google.antigravity/message': { target: 'new' },
        };
      }
      const res = await request('ui/message', params);
      if (res && res.isError) {
        const txt = res.content && res.content[0] && res.content[0].text;
        let errMsg = txt || 'Failed to send message to host';
        try {
          const parsed = JSON.parse(txt);
          if (parsed && parsed.error) errMsg = parsed.error;
        } catch (_) {}
        throw new Error(errMsg);
      }
      const agyMeta = res && res._meta && res._meta['com.google.antigravity/message'];
      return {
        ok: true,
        target,
        conversationId: agyMeta && agyMeta.conversationId ? String(agyMeta.conversationId) : null,
      };
    },
  };
}

/**
 * VS Code 웹뷰 ↔ 확장 호스트 JSON-RPC 2.0 브릿지를 생성한다.
 *
 * 데이터 요청은 MCP App과 같은 `tools/call` + `acm_viewer_data` 규격을 그대로 사용하고,
 * VS Code 전용 기능은 `acm/*` 네임스페이스로 분리한다.
 * - 요청: acm/ready, tools/call, acm/openFile, acm/export, acm/openInEditor, acm/copyText, acm/openExternal
 * - 알림(호스트→웹뷰): acm/hostContext, acm/dataChanged, acm/restoreView, acm/command(허용 목록의 뷰어 명령만)
 * 경로 검증·Workspace Trust 가드는 확장 호스트 측 책임이다.
 */
export function createVsCodeBridge({
  config,
  vscodeApi,
  onHostContext,
  onHostCapabilities,
  onDataChanged,
  onCommand,
  onRestoreView,
} = {}) {
  if (!config || config.mode !== 'vscode') return null;
  const api = vscodeApi || getVsCodeApi();
  if (!api || typeof api.postMessage !== 'function') return null;

  let nextId = 1;
  const pending = new Map();

  function handleMessage(event) {
    const msg = event && event.data;
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return;

    if (msg.id !== undefined && msg.method === undefined) {
      if (!pending.has(msg.id)) return;
      const entry = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        const rpcErr = new Error(msg.error.message || 'VS Code bridge RPC error');
        if (msg.error.code !== undefined) rpcErr.code = msg.error.code;
        entry.reject(rpcErr);
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    if (msg.method === 'acm/hostContext') {
      if (onHostContext) onHostContext(msg.params || {});
      return;
    }

    if (msg.method === 'acm/dataChanged') {
      if (onDataChanged) onDataChanged(msg.params || {});
      return;
    }

    if (msg.method === 'acm/restoreView' && config.surface === 'editor') {
      onRestoreView?.(msg.params);
      return;
    }

    if (msg.method === 'acm/command') {
      const name = msg.params && typeof msg.params.name === 'string' ? msg.params.name : '';
      if (onCommand && VSCODE_VIEWER_COMMANDS.has(name)) onCommand(name);
    }
  }

  window.addEventListener('message', handleMessage);

  function request(method, params, opts) {
    const timeoutMs = (opts && Number(opts.timeoutMs)) || 15000;
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`VS Code bridge timeout: ${method}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        api.postMessage({ jsonrpc: '2.0', id, method, params: params || {} });
      } catch (err) {
        pending.delete(id);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  function normalizeHostAck(res) {
    if (res && res.ok === false) {
      return { ok: false, reason: String(res.reason || 'error'), error: res.error || '' };
    }
    return { ok: true, ...(res && typeof res === 'object' ? res : {}) };
  }

  function errorAck(err) {
    const code = err && typeof err.code === 'number' ? err.code : null;
    const msg = err && err.message ? String(err.message) : '';
    const unsupported = code === -32601 || /method not found/i.test(msg);
    return { ok: false, reason: unsupported ? 'unsupported' : 'error', error: msg };
  }

  return {
    kind: 'vscode',
    hasInitialToolResult: () => false,
    canSendMessage: () => false,
    destroy() {
      window.removeEventListener('message', handleMessage);
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(new Error('VS Code bridge destroyed'));
      }
      pending.clear();
    },
    async connect() {
      const res = await request('acm/ready', {
        appInfo: { ...BRIDGE_APP_INFO },
        surface: config.surface === 'editor' ? 'editor' : 'sidebar',
      });
      const caps =
        res && res.capabilities && typeof res.capabilities === 'object' ? res.capabilities : {};
      if (onHostCapabilities) {
        onHostCapabilities({
          message: false,
          openFile: caps.openFile !== false,
          openLinks: caps.openExternal === true,
          agentSessions: normalizeAgentSessions(caps.agentSessions),
          sessionOpeners: Array.isArray(caps.sessionOpeners) ? caps.sessionOpeners.map(String) : [],
        });
      }
      if (res && res.hostContext && onHostContext) onHostContext(res.hostContext);
      return res || {};
    },
    async callServerTool(name, args, opts) {
      const res = await request('tools/call', { name, arguments: args || {} }, opts);
      return unwrapToolResult(res);
    },
    async openWorkspaceFile(rootDir, relPath) {
      if (!rootDir || !relPath) return { ok: false, reason: 'invalid_path' };
      try {
        return normalizeHostAck(await request('acm/openFile', { rootDir, relPath }));
      } catch (err) {
        return errorAck(err);
      }
    },
    async exportFile(format, payload, rootDir) {
      const fmtKey = format === 'html' ? 'html' : 'json';
      try {
        return normalizeHostAck(
          await request(
            'acm/export',
            { format: fmtKey, payload: payload || null, rootDir: rootDir || undefined },
            { timeoutMs: 120000 }
          )
        );
      } catch (err) {
        return errorAck(err);
      }
    },
    async openInEditor(viewState) {
      try {
        return normalizeHostAck(
          await request('acm/openInEditor', { viewState: viewState || {} })
        );
      } catch (err) {
        return errorAck(err);
      }
    },
    async copyText(text) {
      const value = String(text || '');
      if (!value) return { ok: false, reason: 'empty' };
      try {
        return normalizeHostAck(await request('acm/copyText', { text: value }));
      } catch (err) {
        return errorAck(err);
      }
    },
    async openExternalLink(url) {
      const value = String(url || '');
      if (!/^https?:\/\//i.test(value)) return { ok: false, reason: 'invalid_url' };
      try {
        return normalizeHostAck(await request('acm/openExternal', { url: value }));
      } catch (err) {
        return errorAck(err);
      }
    },
    /**
     * 실행 프롬프트를 선택한 에이전트의 새 세션으로 연다.
     * 프롬프트는 입력창에만 채워지며 전송은 사용자가 한다.
     */
    async openAgentSession(agent, text, rootDir, taskUid, handoff = false) {
      const value = String(text || '');
      if (!value) return { ok: false, reason: 'empty' };
      // 터미널은 호스트에서 최대 10분간 사용자 확인을 기다린다. 태스크 조회와 토큰 발급·회수 시간도 확보한다.
      const terminal = agent === 'codex' || agent === 'codex-cli' || agent === 'gemini-cli';
      try {
        return normalizeHostAck(
          await request('acm/openAgentSession', { agent: String(agent || ''), text: value, rootDir, taskUid,
            ...(handoff ? { handoff: true } : {}) }, terminal ? { timeoutMs: 13 * 60 * 1000 } : undefined)
        );
      } catch (err) {
        return errorAck(err);
      }
    },
    /** 연결된 세션을 연다. target: 'ide'(확장 우선, 없으면 터미널) | 'terminal' */
    async resumeAgentSession(rootDir, taskUid, agent, sessionId, target = 'ide') {
      try {
        // IDE가 외부 링크 확인 창을 띄울 수 있어 응답을 넉넉히 기다린다.
        return normalizeHostAck(await request('acm/resumeAgentSession',
          { rootDir, taskUid, agent, sessionId, target }, { timeoutMs: 120000 }));
      } catch (err) {
        return errorAck(err);
      }
    },
    getState() {
      try {
        const st = typeof api.getState === 'function' ? api.getState() : null;
        return st && typeof st === 'object' ? st : {};
      } catch (_) {
        return {};
      }
    },
    setState(patch) {
      if (typeof api.setState !== 'function') return;
      try {
        const prev = typeof api.getState === 'function' ? api.getState() || {} : {};
        api.setState({ ...prev, ...(patch || {}) });
      } catch (_) {}
    },
    async sendMessage() {
      throw new Error('Agent task dispatch is not available in the VS Code viewer');
    },
  };
}

/**
 * 실행 모드별 데이터 로드 및 뮤테이션 트랜스포트를 생성한다.
 * mcpBridge 인자는 MCP App 또는 VS Code 브릿지(동일 인터페이스)를 받는다.
 */
export function createTransport({ config, mcpBridge, getRootDir, getSessionToken, getReadOnly }) {
  const isReadOnly = () =>
    Boolean(typeof getReadOnly === 'function' ? getReadOnly() : config && config.readOnly);
  const features = getHostFeatures(config && config.mode);
  const hostBridge = features.bridge && mcpBridge ? mcpBridge : null;

  async function cloud(action, payload) {
    if (payload && isReadOnly()) throw new Error('Read-only mode');
    const timeoutMs = payload ? 120000 : 30000;
    if (config.mode === 'http') {
      const url = '/api/cloud/' + action;
      const signal = AbortSignal.timeout(timeoutMs);
      return payload
        ? apiPost(url, payload, getSessionToken(), signal, { conflictBody: action === 'profile' })
        : apiGet(url, signal);
    }
    if (!hostBridge) throw new Error('Cloud unavailable');
    return hostBridge.callServerTool('acm_viewer_data', {
      action: 'cloud_' + action, payload, rootDir: getRootDir() || undefined,
    }, { timeoutMs });
  }

  return {
    async loadOverview() {
      if (config.mode === 'snapshot') return config.snapshot ? config.snapshot.overview : null;
      if (config.mode === 'http') return apiGet('/api/overview');
      if (hostBridge) {
        return hostBridge.callServerTool('acm_viewer_data', {
          action: 'overview',
          rootDir: getRootDir() || undefined,
        });
      }
      return null;
    },

    async loadItems(tab, statusFilter, query, scope = 'project', groupName = '') {
      const normScope = String(scope || 'project').trim().toLowerCase() || 'project';
      if (config.mode === 'snapshot') {
        const snap = config.snapshot || { tabs: {}, globalPatterns: [] };
        const globalPatterns = Array.isArray(snap.globalPatterns) ? snap.globalPatterns : [];
        const dedupeByUid = (arr) => {
          const seen = new Set();
          const out = [];
          for (const it of arr) {
            const key = it && (it.uid || it.code);
            if (!key || seen.has(key)) continue;
            seen.add(key);
            out.push(it);
          }
          return out;
        };
        const q = String(query || '').trim().toLowerCase();
        if (q) {
          let pool;
          if (tab === 'archive') {
            pool = snap.tabs.archive || [];
          } else if (normScope === 'global') {
            pool = globalPatterns;
          } else if (normScope === 'all' || normScope === 'all_projects') {
            pool = dedupeByUid([
              ...(snap.tabs.tasks || []),
              ...(snap.tabs.patterns || []),
              ...(snap.tabs.adrs || []),
              ...globalPatterns,
            ]);
          } else {
            pool = [
              ...(snap.tabs.tasks || []),
              ...(snap.tabs.patterns || []),
              ...(snap.tabs.adrs || []),
            ];
          }
          const tokens = q.split(/\s+/).filter(Boolean);
          const matched = pool.filter((it) => {
            const hay = [
              it.code,
              it.title,
              it.purpose,
              it.summary,
              it.symptom,
              it.solution,
              it.context,
              it.decision,
              it.impact,
              ...(it.results || []),
              ...(it.targets || []),
            ]
              .filter(Boolean)
              .join(' ')
              .toLowerCase();
            return tokens.every((tok) => hay.includes(tok));
          });
          return { items: matched, total: matched.length };
        }

        let list;
        if (tab === 'patterns') {
          if (normScope === 'global') {
            list = globalPatterns;
          } else if (normScope === 'all' || normScope === 'all_projects') {
            list = dedupeByUid([...(snap.tabs && snap.tabs.patterns ? snap.tabs.patterns : []), ...globalPatterns]);
          } else {
            list = (snap.tabs && snap.tabs.patterns) || [];
          }
        } else {
          list = (snap.tabs && snap.tabs[tab]) || [];
        }
        if (tab === 'tasks' && statusFilter !== 'all') {
          // 커밋 완료(푸시 대기) 태스크는 'unpushed'로 구분해 active에 포함하고 done 필터에서 제외한다.
          const viewStatus = (x) => (x && x.status === 'done' && x.pushPending ? 'unpushed' : x && x.status);
          if (statusFilter === 'active') {
            const activeParents = new Set();
            for (const x of list) {
              if (x && viewStatus(x) !== 'done') {
                if (x.subtaskSummary && x.subtaskSummary.total > 0) activeParents.add(x.uid);
                if (x.parentUid) activeParents.add(x.parentUid);
              }
            }
            list = list
              .filter((x) => {
                if (!x) return false;
                if (viewStatus(x) !== 'done') return true;
                return activeParents.has(x.uid) || (x.parentUid && activeParents.has(x.parentUid));
              })
              .map((x) => (viewStatus(x) === 'done' ? { ...x, isGroupContext: true } : x));
          } else {
            list = list.filter((x) => viewStatus(x) === statusFilter);
          }
        }
        return { items: list, total: list.length };
      }

      if (config.mode === 'http') {
        const q = String(query || '').trim();
        if (q) {
          const kindParam = tab === 'archive' ? 'archive' : 'all';
          const scopeParam = tab === 'archive' ? 'project' : normScope;
          return apiGet(
            `/api/search?q=${encodeURIComponent(q)}&kind=${encodeURIComponent(kindParam)}&scope=${encodeURIComponent(scopeParam)}&limit=0`
          );
        }
        const groupQuery = tab === 'tasks' && groupName ? '&group=' + encodeURIComponent(groupName) : '';
        const scopeQuery = tab === 'patterns' ? `&scope=${encodeURIComponent(normScope)}` : '';
        return apiGet(
          `/api/items?tab=${encodeURIComponent(tab)}&status=${encodeURIComponent(statusFilter)}${scopeQuery}${groupQuery}&limit=0`
        );
      }

      if (hostBridge) {
        const q = String(query || '').trim();
        if (q) {
          return hostBridge.callServerTool('acm_viewer_data', {
            action: 'search',
            query: q,
            kind: tab === 'archive' ? 'archive' : 'all',
            scope: tab === 'archive' ? 'project' : normScope,
            limit: 0,
            rootDir: getRootDir() || undefined,
          });
        }
        return hostBridge.callServerTool('acm_viewer_data', {
          action: 'items',
          ...(tab === 'tasks' && groupName ? { groupName } : {}),
          tab,
          status: statusFilter,
          scope: tab === 'patterns' ? normScope : 'project',
          limit: 0,
          rootDir: getRootDir() || undefined,
        });
      }

      return { items: [], total: 0 };
    },

    // 연관 기록은 현재 프로젝트 안에서만 탐색한다. 검색 결과와 상태 필터는 적용하지 않는다.
    async loadRelated(record) {
      const tab = record.archivedAt ? 'archive' : { task: 'tasks', pattern: 'patterns', adr: 'adrs' }[record.kind];
      if (!tab || !record.uid) return null;
      const matches = (item) => item && item.uid === record.uid && item.kind === record.kind &&
        item.source === 'project' && Boolean(item.archivedAt) === Boolean(record.archivedAt);
      const { items } = await this.loadItems(tab, 'all', '', 'project');
      if (items.some(matches)) return { tab, items };
      // 목록 상한 밖의 대상은 정확한 UID로 확인한 뒤 현재 목록에 보충한다.
      const detail = await this.loadDetail(record.kind, record.uid);
      return matches(detail) ? { tab, items: [...items, detail] } : null;
    },

    async sessionArchive(payload) {
      if (isReadOnly() || config.mode === 'snapshot') throw Error('Read-only mode');
      const rootDir = getRootDir();
      const response = config.mode === 'http'
        ? await apiPost('/api/session-archive', payload, getSessionToken())
        : await hostBridge.callServerTool('acm_viewer_data', {
          action: 'session_archive', scope: 'project', payload, rootDir: rootDir || undefined,
        });
      if (rootDir !== getRootDir() || !response?.result) throw Error('Workspace changed');
      return response.result;
    },

    async loadTranscript(idOrCode, transcript) {
      if (isReadOnly() || config.mode === 'snapshot') return null;
      const res = config.mode === 'http'
        ? await apiPost('/api/tasks/transcript', { idOrCode, transcript }, getSessionToken())
        : await hostBridge.callServerTool('acm_viewer_data', {
          action: 'detail', scope: 'project', kind: 'task', idOrCode,
          payload: { transcript }, rootDir: getRootDir() || undefined,
        });
      return res?.item;
    },

    async loadDetail(kind, idOrCode, handoff = false) {
      if (config.mode === 'snapshot') return null;
      if (config.mode === 'http') {
        const res = handoff ? await apiPost('/api/tasks/handoff', { idOrCode }, getSessionToken()) : await apiGet(
          `/api/item?kind=${encodeURIComponent(kind || '')}&id=${encodeURIComponent(idOrCode || '')}&scope=project`
        );
        return res && res.item ? res.item : null;
      }
      if (hostBridge) {
        const res = await hostBridge.callServerTool('acm_viewer_data', {
          action: 'detail',
          scope: 'project',
          ...(handoff ? { payload: { handoff: true } } : {}),
          kind: kind || '',
          idOrCode: idOrCode || '',
          rootDir: getRootDir() || undefined,
        });
        return res && res.item ? res.item : null;
      }
      return null;
    },

    async saveTask(payload) {
      if (isReadOnly()) throw new Error('Read-only mode');
      if (config.mode === 'http') {
        return apiPost('/api/tasks', payload, getSessionToken());
      }
      if (hostBridge) {
        return hostBridge.callServerTool('acm_viewer_data', {
          action: 'task_upsert',
          payload,
          rootDir: getRootDir() || undefined,
        });
      }
      throw new Error('Read-only mode');
    },

    async deleteTask(idOrCode) {
      if (isReadOnly()) throw new Error('Read-only mode');
      if (config.mode === 'http') {
        return apiPost('/api/tasks/delete', { idOrCode, confirm: true }, getSessionToken());
      }
      if (hostBridge) {
        return hostBridge.callServerTool('acm_viewer_data', {
          action: 'task_delete',
          payload: { idOrCode, confirm: true },
          rootDir: getRootDir() || undefined,
        });
      }
      throw new Error('Read-only mode');
    },

    async completeTask(idOrCode, commitSha, reason) {
      if (isReadOnly()) throw new Error('Read-only mode');
      // confirm: true는 사용자의 완료 승인이다. 수동 완료는 사유(reason)가 필요하다.
      const payload = { idOrCode, confirm: true };
      if (commitSha) payload.commitSha = commitSha;
      if (reason) payload.reason = reason;
      if (config.mode === 'http') {
        return apiPost('/api/tasks/complete', payload, getSessionToken());
      }
      if (hostBridge) {
        return hostBridge.callServerTool('acm_viewer_data', {
          action: 'task_complete',
          payload,
          rootDir: getRootDir() || undefined,
        });
      }
      throw new Error('Read-only mode');
    },

    async archiveTask(idOrCode) {
      if (isReadOnly()) throw new Error('Read-only mode');
      const payload = { idOrCode, confirm: true };
      if (config.mode === 'http') {
        return apiPost('/api/tasks/archive', payload, getSessionToken());
      }
      if (hostBridge) {
        return hostBridge.callServerTool('acm_viewer_data', {
          action: 'task_archive',
          payload,
          rootDir: getRootDir() || undefined,
        });
      }
      throw new Error('Read-only mode');
    },

    async reorderSubtasks(payload) {
      if (isReadOnly()) throw new Error('Read-only mode');
      if (config.mode === 'http') {
        return apiPost('/api/tasks/reorder', payload, getSessionToken());
      }
      if (hostBridge) {
        return hostBridge.callServerTool('acm_viewer_data', {
          action: 'task_reorder',
          payload,
          rootDir: getRootDir() || undefined,
        });
      }
      throw new Error('Read-only mode');
    },

    async runCompact(opts) {
      if (isReadOnly()) throw new Error('Read-only mode');
      if (config.mode === 'http') {
        return apiPost('/api/compact', opts, getSessionToken());
      }
      if (hostBridge) {
        return hostBridge.callServerTool('acm_viewer_data', {
          action: 'compact',
          payload: opts,
          rootDir: getRootDir() || undefined,
        });
      }
      throw new Error('Read-only mode');
    },

    async previewTaskCommit(payload) {
      if (isReadOnly()) throw new Error('Read-only mode');
      if (config.mode === 'http') {
        return apiPost('/api/tasks/commit-preview', payload, getSessionToken());
      }
      if (hostBridge) {
        return hostBridge.callServerTool(
          'acm_viewer_data',
          { action: 'task_commit_preview', payload, rootDir: getRootDir() || undefined },
          { timeoutMs: 30000 }
        );
      }
      throw new Error('Read-only mode');
    },

    async commitTask(payload) {
      if (isReadOnly()) throw new Error('Read-only mode');
      if (config.mode === 'http') {
        return apiPost('/api/tasks/commit', payload, getSessionToken());
      }
      if (hostBridge) {
        return hostBridge.callServerTool(
          'acm_viewer_data',
          { action: 'task_commit', payload, rootDir: getRootDir() || undefined },
          { timeoutMs: 60000 }
        );
      }
      throw new Error('Read-only mode');
    },

    async dispatchTask(text, opts = {}) {
      if (!hostBridge || !features.chatDispatch) {
        throw new Error('Agent task dispatch is only available in interactive MCP App mode');
      }
      if (isReadOnly()) {
        throw new Error('Read-only mode');
      }
      return hostBridge.sendMessage(text, opts);
    },

    async loadWorkspaces() {
      if (hostBridge) {
        return hostBridge.callServerTool('acm_viewer_data', {
          action: 'workspaces',
          rootDir: getRootDir() || undefined,
        });
      }
      return { ok: true, workspaces: [] };
    },

    async openWorkspace(dirPath) {
      if (hostBridge && features.workspacePathInput) {
        return hostBridge.callServerTool('acm_viewer_data', {
          action: 'open_workspace',
          payload: { rootDir: String(dirPath || '').trim() },
        });
      }
      throw new Error('Workspace switching is only available in interactive MCP App mode');
    },

    canEnterCloudToken: config.mode === 'http',
    setupCloud: opts => cloud('setup', opts),
    cloudAuthStatus: jobId => cloud('auth_status', { jobId }),
    logoutCloud: opts => cloud('logout', opts),
    loadCloudStatus: () => cloud('status'),
    loadCloudProjects: () => cloud('projects'),
    loadCloudProfiles: () => cloud('profiles'),
    runCloudProfile: (payload) => cloud('profile', payload),
    runCloudPush: (opts = {}) => cloud('push', opts),
    runCloudPull: (opts = {}) => cloud('pull', opts),
  };
}

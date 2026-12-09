/**
 * viewer-src/transport.js
 *
 * HTTP(acm ui), 정적 스냅샷(export --format=html), MCP App 3모드 통신 계층.
 */

export async function apiGet(url) {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export async function apiPost(url, body, sessionToken) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-ACM-Token': sessionToken || '',
    },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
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
        appInfo: { name: 'agent-context-memory', version: '0.6.0' },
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
      if (res && res.isError) {
        const txt = res.content && res.content[0] && res.content[0].text;
        let errMsg = txt || 'Tool call failed';
        try {
          const parsed = JSON.parse(txt);
          if (parsed && parsed.error) errMsg = parsed.error;
        } catch (_) {}
        throw new Error(errMsg);
      }
      if (res && res.structuredContent) return res.structuredContent;
      const text = res && res.content && res.content[0] && res.content[0].text;
      return text ? JSON.parse(text) : {};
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
 * 실행 모드별 데이터 로드 및 뮤테이션 트랜스포트를 생성한다.
 */
export function createTransport({ config, mcpBridge, getRootDir, getSessionToken, getReadOnly }) {
  const isReadOnly = () =>
    Boolean(typeof getReadOnly === 'function' ? getReadOnly() : config && config.readOnly);

  return {
    async loadOverview() {
      if (config.mode === 'snapshot') return config.snapshot ? config.snapshot.overview : null;
      if (config.mode === 'http') return apiGet('/api/overview');
      if (config.mode === 'mcp-app' && mcpBridge) {
        return mcpBridge.callServerTool('acm_viewer_data', {
          action: 'overview',
          rootDir: getRootDir() || undefined,
        });
      }
      return null;
    },

    async loadItems(tab, statusFilter, query, scope = 'project') {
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
          if (statusFilter === 'active') {
            const activeParents = new Set();
            for (const x of list) {
              if (x && x.status !== 'done') {
                if (x.subtaskSummary && x.subtaskSummary.total > 0) activeParents.add(x.uid);
                if (x.parentUid) activeParents.add(x.parentUid);
              }
            }
            list = list
              .filter((x) => {
                if (!x) return false;
                if (x.status !== 'done') return true;
                return activeParents.has(x.uid) || (x.parentUid && activeParents.has(x.parentUid));
              })
              .map((x) => (x.status === 'done' ? { ...x, isGroupContext: true } : x));
          } else {
            list = list.filter((x) => x.status === statusFilter);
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
            `/api/search?q=${encodeURIComponent(q)}&kind=${encodeURIComponent(kindParam)}&scope=${encodeURIComponent(scopeParam)}`
          );
        }
        const scopeQuery = tab === 'patterns' ? `&scope=${encodeURIComponent(normScope)}` : '';
        return apiGet(
          `/api/items?tab=${encodeURIComponent(tab)}&status=${encodeURIComponent(statusFilter)}${scopeQuery}`
        );
      }

      if (config.mode === 'mcp-app' && mcpBridge) {
        const q = String(query || '').trim();
        if (q) {
          return mcpBridge.callServerTool('acm_viewer_data', {
            action: 'search',
            query: q,
            kind: tab === 'archive' ? 'archive' : 'all',
            scope: tab === 'archive' ? 'project' : normScope,
            rootDir: getRootDir() || undefined,
          });
        }
        return mcpBridge.callServerTool('acm_viewer_data', {
          action: 'items',
          tab,
          status: statusFilter,
          scope: tab === 'patterns' ? normScope : 'project',
          rootDir: getRootDir() || undefined,
        });
      }

      return { items: [], total: 0 };
    },

    async loadDetail(kind, idOrCode) {
      if (config.mode === 'snapshot') return null;
      if (config.mode === 'http') {
        const res = await apiGet(
          `/api/item?kind=${encodeURIComponent(kind || '')}&id=${encodeURIComponent(idOrCode || '')}`
        );
        return res && res.item ? res.item : null;
      }
      if (config.mode === 'mcp-app' && mcpBridge) {
        const res = await mcpBridge.callServerTool('acm_viewer_data', {
          action: 'detail',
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
      if (config.mode === 'mcp-app' && mcpBridge) {
        return mcpBridge.callServerTool('acm_viewer_data', {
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
      if (config.mode === 'mcp-app' && mcpBridge) {
        return mcpBridge.callServerTool('acm_viewer_data', {
          action: 'task_delete',
          payload: { idOrCode, confirm: true },
          rootDir: getRootDir() || undefined,
        });
      }
      throw new Error('Read-only mode');
    },

    async completeTask(idOrCode, commitSha) {
      if (isReadOnly()) throw new Error('Read-only mode');
      const payload = { idOrCode, confirm: true };
      if (commitSha) payload.commitSha = commitSha;
      if (config.mode === 'http') {
        return apiPost('/api/tasks/complete', payload, getSessionToken());
      }
      if (config.mode === 'mcp-app' && mcpBridge) {
        return mcpBridge.callServerTool('acm_viewer_data', {
          action: 'task_complete',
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
      if (config.mode === 'mcp-app' && mcpBridge) {
        return mcpBridge.callServerTool('acm_viewer_data', {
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
      if (config.mode === 'mcp-app' && mcpBridge) {
        return mcpBridge.callServerTool(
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
      if (config.mode === 'mcp-app' && mcpBridge) {
        return mcpBridge.callServerTool(
          'acm_viewer_data',
          { action: 'task_commit', payload, rootDir: getRootDir() || undefined },
          { timeoutMs: 60000 }
        );
      }
      throw new Error('Read-only mode');
    },

    async dispatchTask(text, opts = {}) {
      if (config.mode !== 'mcp-app' || !mcpBridge) {
        throw new Error('Agent task dispatch is only available in interactive MCP App mode');
      }
      if (isReadOnly()) {
        throw new Error('Read-only mode');
      }
      return mcpBridge.sendMessage(text, opts);
    },

    async loadWorkspaces() {
      if (config.mode === 'mcp-app' && mcpBridge) {
        return mcpBridge.callServerTool('acm_viewer_data', {
          action: 'workspaces',
          rootDir: getRootDir() || undefined,
        });
      }
      return { ok: true, workspaces: [] };
    },

    async openWorkspace(dirPath) {
      if (config.mode === 'mcp-app' && mcpBridge) {
        return mcpBridge.callServerTool('acm_viewer_data', {
          action: 'open_workspace',
          payload: { rootDir: String(dirPath || '').trim() },
        });
      }
      throw new Error('Workspace switching is only available in interactive MCP App mode');
    },

    async loadCloudStatus() {
      if (config.mode === 'snapshot') {
        return { ok: true, configured: false, syncState: 'unconfigured' };
      }
      if (config.mode === 'http') {
        return apiGet('/api/cloud/status');
      }
      if (config.mode === 'mcp-app' && mcpBridge) {
        return mcpBridge.callServerTool('acm_viewer_data', {
          action: 'cloud_status',
          rootDir: getRootDir() || undefined,
        });
      }
      return { ok: true, configured: false, syncState: 'unconfigured' };
    },

    async runCloudPush(opts = {}) {
      if (isReadOnly()) throw new Error('Read-only mode');
      if (config.mode === 'http') {
        return apiPost('/api/cloud/push', opts, getSessionToken());
      }
      if (config.mode === 'mcp-app' && mcpBridge) {
        return mcpBridge.callServerTool('acm_viewer_data', {
          action: 'cloud_push',
          payload: opts,
          rootDir: getRootDir() || undefined,
        });
      }
      throw new Error('Read-only mode');
    },

    async runCloudPull(opts = {}) {
      if (isReadOnly()) throw new Error('Read-only mode');
      if (config.mode === 'http') {
        return apiPost('/api/cloud/pull', opts, getSessionToken());
      }
      if (config.mode === 'mcp-app' && mcpBridge) {
        return mcpBridge.callServerTool('acm_viewer_data', {
          action: 'cloud_pull',
          payload: opts,
          rootDir: getRootDir() || undefined,
        });
      }
      throw new Error('Read-only mode');
    },
  };
}

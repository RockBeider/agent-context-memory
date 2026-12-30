const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { detectAgentSignals } = require('./agent-profiles.cjs');

// 규칙 파일 프로필과 세션 제품을 분리한다. AGENTS.md 자체는 제품 근거가 아니다.
const adapters = new Map([
  ['vscode-chat', { file: '.github/hooks/acm.json', profile: 'standard' }],
  ['claude-code', { file: '.claude/settings.local.json', post: 'PostToolUse', failure: 'PostToolUseFailure', shells: ['Bash', 'PowerShell'],
    edits: ['NotebookEdit'], profile: 'claude' }],
  ['codex', { file: '.codex/hooks.json', post: 'PostToolUse', shells: ['Bash'], profile: 'standard' }],
  ['gemini-cli', { file: '.gemini/settings.json', post: 'AfterTool', shells: ['run_shell_command'], profile: 'gemini' }],
]);
const fileTools = 'Read|Write|Edit|MultiEdit|read_file|write_file|replace|delete_file|apply_patch';
const toolMatcher = tools => '^(' + [...tools, '.*acm_task_upsert'].join('|') + ')$';
for (const [name, spec] of adapters) {
  spec.prompt = name === 'gemini-cli' ? 'BeforeAgent' : 'UserPromptSubmit';
  if (spec.post) spec.matcher = toolMatcher([...spec.shells, ...spec.edits || [], fileTools]);
  // 실패한 편집과 MCP 호출은 쓰지 않으므로 셸만 등록한다.
  if (spec.failure) spec.failureMatcher = '^(' + spec.shells.join('|') + ')$';
}

// matcher를 기록하기 전의 소유권에는 files 여부만 있다. 당시 matcher는 첫 셸만 포함했다.
function installedMatcher(spec, entry) {
  return entry.matcher ?? toolMatcher([spec.shells[0], ...(entry.files ? [fileTools] : [])]);
}

function detectSessionProducts(root, options = {}) {
  const { project, runtime, host } = detectAgentSignals(root, options);
  const collect = (signals) => {
    const products = new Set();
    for (const [profile, reasons] of Object.entries(signals)) {
      if (profile === 'claude') products.add('claude-code');
      if (profile === 'gemini') products.add('gemini-cli');
      if (profile === 'cline') products.add('cline');
      for (const reason of reasons) {
        const value = reason === 'AI_AGENT' ? (options.env || process.env).AI_AGENT : reason;
        const product = /codex|cursor|antigravity|windsurf|copilot/i.exec(value)?.[0];
        if (product) products.add(product.toLowerCase() === 'copilot' ? 'vscode-chat' : product.toLowerCase());
      }
    }
    return products;
  };
  const local = collect(project.signals);
  if (fs.lstatSync(path.join(root, '.codex'), { throwIfNoEntry: false })?.isDirectory()) local.add('codex');
  return { project: local, runtime: collect(runtime.signals), host: collect(host.signals) };
}

function selectedProducts(root, options) {
  const { project, runtime } = detectSessionProducts(root, options);
  const products = new Set([...project, ...runtime]);
  if (options.agent) {
    products.clear();
    for (const name of String(options.agent).toLowerCase().split(',').map(s => s.trim())) {
      products.add(name === 'claude' ? 'claude-code' : name === 'gemini' ? 'gemini-cli' :
        name === 'copilot' ? 'vscode-chat' : name);
    }
  } else if (options.selectionSource === 'prompt') {
    for (const [name, spec] of adapters) {
      if (!options.agents.includes(spec.profile)) products.delete(name);
      else if (spec.profile !== 'standard') products.add(name);
    }
  }
  return [...products].filter(name => adapters.has(name));
}

function sessionGroup(name, npx, matcher) {
  const launcher = npx ? 'npx --offline -y agent-context-memory' : 'acm';
  return { hooks: [{ type: 'command', command: launcher + ' hook ' + name }], ...(matcher && { matcher }) };
}

// 소유권 기록이 없지만 ACM이 만드는 것과 똑같은 등록 하나를 찾아 소유권 항목을 만든다.
function adoptable(spec, name, matcher, groups) {
  const matchers = [matcher];
  // 이전 버전이 설치한 도구 실행 등록도 인수한 뒤 최신 matcher로 갱신한다.
  if (matcher && matcher === spec.matcher) matchers.push(...[true, false].map(files => installedMatcher(spec, { files })));
  for (const installed of matchers) {
    for (const npx of [false, true]) {
      const expected = sessionGroup(name, npx, installed);
      if (groups.filter(group => require('node:util').isDeepStrictEqual(group, expected)).length === 1) {
        return { created: groups.length === 1, npx, ...(installed && { matcher: installed }) };
      }
    }
  }
  return undefined;
}

// explicit: 사용자가 훅 설치·제거를 직접 실행한 경우다. 지워진 등록을 다시 만들고, 소유권이 없어도 ACM이 만드는 것과
// 똑같은 등록은 소유권을 기록한다(adopted). 제거할 때 남겨 둔 등록은 kept로 알린다.
function installSessionHooks(root, products, ownership = {}, { remove = false, dryRun = false, explicit = false } = {}) {
  const result = { changed: [], skipped: [], ...(explicit && { adopted: [], kept: [] }) };
  for (const name of products) {
    const spec = adapters.get(name);
    if (!spec) continue;
    const file = path.join(root, spec.file);
    const dir = path.dirname(file);
    try {
      // 사용자가 관리하는 링크, JSONC, 형식이 다른 설정은 덮어쓰지 않는다.
      if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink() ||
          fs.lstatSync(path.join(root, spec.file.split('/')[0]), { throwIfNoEntry: false })?.isSymbolicLink()) throw Error();
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (remove && !stat) continue;
      if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error();
      const config = stat ? JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : {};
      if (!config || typeof config !== 'object' || Array.isArray(config)) throw Error();
      const createdHooks = config.hooks === undefined;
      if (createdHooks) config.hooks = {};
      if (!config.hooks || typeof config.hooks !== 'object' || Array.isArray(config.hooks)) throw Error();
      // npx 설치도 네트워크 재조회 없이 동일한 로컬 패키지를 사용한다.
      const npx = /[\\/]_npx[\\/]/.test(__dirname);
      // 사용자가 명령 경로를 바꾼 등록도 이 제품의 훅으로 본다.
      const linked = groups => Array.isArray(groups) &&
        groups.some(group => group?.hooks?.some?.(h => new RegExp('\\bhook ' + name + '\\b').test(h?.command)));
      const fresh = explicit && !remove && !Object.values(config.hooks).some(linked);
      const previous = fresh ? undefined : ownership[name];
      const owned = { createdFile: !stat, createdHooks, ...previous, events: { ...previous?.events } };
      const registered = groups => groups?.some(group => group.hooks?.some(h => h.command === 'acm hook ' + name ||
        h.command === 'npx --offline -y agent-context-memory hook ' + name));
      let changed = false, adopted = false, kept = false;
      for (const event of [spec.post, spec.failure, 'SessionEnd', spec.prompt].filter(Boolean)) {
        let entry = owned.events[event];
        const groups = config.hooks[event] === undefined ? [] : config.hooks[event];
        if (!Array.isArray(groups)) throw Error();
        const matcher = event === spec.post ? spec.matcher : event === spec.failure ? spec.failureMatcher : undefined;
        if (explicit && !remove) {
          if (entry && !linked(groups)) {
            delete owned.events[event];
            entry = undefined;
          }
          if (!entry) {
            entry = adoptable(spec, name, matcher, groups);
            if (entry) {
              owned.events[event] = entry;
              adopted = true;
            }
          }
        }
        if (entry) {
          // 기록과 정확히 같은 등록이 하나일 때만 갱신하거나 제거한다. 사용자가 수정하거나 지운 등록은 되살리지 않는다.
          const installed = matcher && installedMatcher(spec, entry);
          if (!remove && installed === matcher) continue;
          const expected = sessionGroup(name, entry.npx, installed);
          const matches = groups.filter(group => require('node:util').isDeepStrictEqual(group, expected));
          if (matches.length !== 1) {
            kept ||= linked(groups);
            continue;
          }
          const index = groups.indexOf(matches[0]);
          if (remove) {
            groups.splice(index, 1);
            if (entry.created && !groups.length) delete config.hooks[event];
          } else {
            groups[index] = sessionGroup(name, entry.npx, matcher);
            owned.events[event] = { ...entry, matcher };
          }
          changed = true;
          continue;
        }
        if (remove) {
          kept ||= linked(groups);
          continue;
        }
        if (registered(groups) || (explicit && linked(groups))) {
          kept = true;
          continue;
        }
        // 사용자가 도구 실행 등록을 지운 설치에는 나중에 추가된 실패 이벤트도 등록하지 않는다.
        if (!explicit && event === spec.failure && previous?.events?.[spec.post] && !registered(config.hooks[spec.post])) continue;
        owned.events[event] = { created: config.hooks[event] === undefined, npx, ...(matcher && { matcher }) };
        config.hooks[event] = groups;
        groups.push(sessionGroup(name, npx, matcher));
        changed = true;
      }
      if (explicit && kept) result.kept.push(spec.file);
      if (adopted) {
        result.adopted.push(spec.file);
        // 파일에 ACM 등록만 있으면 제거할 때 빈 설정을 남기지 않는다.
        if (Object.keys(config.hooks).every(event => owned.events[event]?.created)) {
          owned.createdHooks = true;
          owned.createdFile = Object.keys(config).length === 1;
        }
      }
      if (dryRun) {
        if (changed) result.changed.push(spec.file);
        continue;
      }
      if (!changed) {
        if (adopted) ownership[name] = owned;
        continue;
      }
      if (remove && owned.createdHooks && !Object.keys(config.hooks).length) delete config.hooks;
      fs.mkdirSync(dir, { recursive: true });
      const data = JSON.stringify(config, null, 2) + '\n';
      if (remove && owned.createdFile && !Object.keys(config).length) {
        if (fs.statSync(file).mtimeMs !== stat.mtimeMs) throw Error();
        fs.unlinkSync(file);
      } else if (stat) {
        const temp = file + '.' + randomUUID() + '.tmp';
        try {
          fs.writeFileSync(temp, data, { flag: 'wx', mode: stat.mode & 0o777 });
          if (fs.statSync(file).mtimeMs !== stat.mtimeMs) throw Error();
          fs.renameSync(temp, file);
        } finally {
          fs.rmSync(temp, { force: true });
        }
      } else {
        fs.writeFileSync(file, data, { flag: 'wx', mode: 0o600 });
      }
      if (!remove) ownership[name] = owned;
      result.changed.push(spec.file);
    } catch {
      result.skipped.push(spec.file);
    }
  }
  return result;
}

// Codex는 승인한 훅만 실행하고, 승인 전에는 알림 없이 건너뛴다. 승인은 훅 파일의 경로 문자열로 저장해
// 드라이브 문자만 달라도 다른 훅으로 본다. 설정 파일은 읽기만 하고 승인을 대신 기록하지 않는다.
function codexHookApproval(root, env = process.env) {
  const file = path.join(root, adapters.get('codex').file);
  let events;
  try {
    const { hooks } = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    events = Object.keys(hooks).filter(event => hooks[event]?.some?.(group =>
      group?.hooks?.some?.(h => /\bhook codex\b/.test(h?.command))));
  } catch { return null; }
  if (!events.length) return null;
  let config = '';
  try {
    config = fs.readFileSync(path.join(env.CODEX_HOME || path.join(require('node:os').homedir(), '.codex'), 'config.toml'), 'utf8');
  } catch { /* 설정이 없으면 승인 기록도 없다 */ }
  const approved = new Map();
  for (const section of config.split(/^(?=[ \t]*\[)/m)) {
    const quoted = /^[ \t]*\[\s*hooks\s*\.\s*state\s*\.\s*("(?:[^"\\\r\n]|\\.)*"|'[^'\r\n]*')\s*\]/.exec(section)?.[1];
    if (!quoted || !/^[ \t]*trusted_hash[ \t]*=/m.test(section)) continue;
    let key;
    try { key = quoted[0] === '"' ? JSON.parse(quoted) : quoted.slice(1, -1); } catch { continue; }
    const [, saved, event] = /^(.*):([a-z_]+):\d+:\d+$/.exec(key) || [];
    if (saved) approved.set(saved, (approved.get(saved) || new Set()).add(event));
  }
  const names = events.map(event => event.replace(/(?!^)[A-Z]/g, c => '_' + c).toLowerCase());
  const complete = [...approved].filter(([, saved]) => names.every(name => saved.has(name))).map(([saved]) => saved);
  if (complete.includes(file)) return { status: 'approved', path: file };
  const other = process.platform === 'win32' && complete.find(saved => saved.toLowerCase() === file.toLowerCase());
  return other ? { status: 'path_mismatch', path: file, approvedPath: other } : { status: 'missing', path: file };
}

/** 사용자에게 보여 줄 Codex 승인 안내. changed는 이번에 훅 파일을 새로 썼는지 여부다. Codex 훅이 없으면 null. */
function codexApprovalNotice(root, tr, { changed = false, env } = {}) {
  const approval = codexHookApproval(root, env);
  if (!approval) return null;
  // 승인 뒤에 훅 내용이 바뀌면 다시 승인해야 한다.
  const status = approval.status === 'approved' && changed ? 'changed' : approval.status;
  const key = { approved: 'Approved', changed: 'Changed', path_mismatch: 'PathMismatch', missing: 'Missing' }[status];
  return tr('hookCli.codex' + key, approval) + (status === 'approved' ? '' : ' ' + tr('hookCli.codexHowTo'));
}

function removeSessionHooks(root, ownership, dryRun) {
  return installSessionHooks(root, Object.keys(ownership || {}), ownership, { remove: true, dryRun });
}

const updatedLine = /^\[(?:태스크 갱신|Task Updated)\] (TSK-[\w-]+): [^\r\n]* \[(?:진행 중|In Progress)\](?:\r?\n|$)/;

const startCommand = /^(?:acm|agent-context-memory|npx\s+(?:-y\s+)?agent-context-memory)\s+task\s+update\s+(TSK-[\w-]+)([ \t](?:\d?>&\d|[^;&|\r\n])*)/i;
const cdCommand = /^(?:cd|Set-Location(?:[ \t]+-(?:Literal)?Path)?)[ \t]+("[^"\r\n]*"|'[^'\r\n]*'|[^\s"';&|]+)[ \t]*(?:&&|;|\r?\n)\s*/i;

// 묶은 명령은 뒤따르는 명령도 같은 문구를 출력할 수 있어 첫 결과만 인정한다.
function updateSucceeded(code, output, compound) {
  if (typeof output !== 'string') return false;
  const same = value => String(value).toUpperCase() === code.toUpperCase();
  const text = compound ? output.replace(/^(?:npm [^\r\n]*\r?\n)+/, '') : output;
  for (const [, updated] of text.matchAll(new RegExp(updatedLine, compound ? 'g' : 'gm'))) if (same(updated)) return true;
  try {
    const { ok, task } = JSON.parse(new RegExp('^\\{[\\s\\S]*?\\n\\}', compound ? '' : 'm').exec(text)[0]);
    return Boolean(ok && same(task.code) && task.status === 'in_progress');
  } catch { return false; }
}

function cdTarget(agent, quoted, response) {
  const dir = quoted.replace(/^(["'])(.*)\1$/, '$2');
  if (/^~(?=[\\/]|$)/.test(dir)) return path.join(require('node:os').homedir(), dir.slice(1));
  // Claude Code의 cwd는 명령이 끝난 뒤의 위치라 하위 폴더에서 올라온 경우 이미 이동한 곳을 가리킨다.
  // 허용 폴더를 벗어나 되돌린 경우는 제외한다.
  if (agent === 'claude-code' && /^\.\.(?:[\\/]\.\.)*[\\/]?$/.test(dir) &&
      !/^Shell cwd was reset to /m.test(response?.stderr)) return '.';
  // Git Bash의 드라이브 경로
  return process.platform === 'win32' ? dir.replace(/^\/([a-z])(?=\/|$)/i, '$1:/') : dir;
}

function cliStartTask(agent, command, response) {
  const line = command.trim();
  const cd = cdCommand.exec(line);
  const start = cd ? line.slice(cd[0].length) : line;
  const match = startCommand.exec(start);
  if (!match || !/(?:^|\s)--status(?:=|\s+)in_progress(?:\s|$)/.test(match[2])) return null;
  const [, taskId] = match;
  const rest = start.slice(match[0].length);
  // Gemini CLI는 실패한 명령도 성공과 같은 이벤트로 보내고 본문의 종료 코드로 구분한다.
  if (agent === 'gemini-cli' &&
      /^(?:(?:Exit Code|Signal): |Command was (?:automatically )?cancelled)/m.test(response?.llmContent)) return null;
  const output = agent === 'gemini-cli' ? /^Output: ([\s\S]*)/m.exec(response?.llmContent)?.[1]
    : typeof response === 'string' ? response : response?.stdout;
  if (!cd && !rest) {
    // Codex는 실패도 종료 코드 없이 출력만 전달하므로 갱신에 성공한 출력이 있어야 한다.
    return agent === 'codex' && typeof response === 'string' && !updateSucceeded(taskId, output) ? null : { taskId };
  }
  // 묶은 명령의 종료 코드는 다른 명령의 결과일 수 있어 출력에서 성공을 확인한다. 전환이 둘 이상이면 연결하지 않는다.
  if ((rest && !/^(?:;|&&|\|\|?|\r?\n)/.test(rest)) || /\btask\s+update\b/i.test(rest) ||
      !updateSucceeded(taskId, output, true)) return null;
  return { taskId, ...(cd && { rootDir: cdTarget(agent, cd[1], response) }) };
}

function normalizeSessionEvent(agent, payload) {
  const spec = adapters.get(agent);
  const copilot = agent === 'vscode-chat';
  const id = payload?.session_id ?? (copilot && payload?.sessionId);
  if (!spec || typeof id !== 'string' || !/^[\w.-]{1,200}$/.test(id)) return null;
  const name = payload.hook_event_name;
  const transcript = typeof payload.transcript_path === 'string' && payload.transcript_path.length <= 4096
    ? { transcriptPath: payload.transcript_path } : {};
  if (name === spec.prompt || (copilot && (name === 'userPromptSubmitted' ||
      (!name && payload.sessionId && typeof payload.prompt === 'string')))) {
    const launch = require('./session-launch.cjs').parseLaunch(payload.prompt);
    if (typeof payload.cwd !== 'string' || !path.isAbsolute(payload.cwd)) return null;
    // 토큰이 없는 프롬프트는 종료된 세션을 재개했는지 확인하는 데만 쓴다.
    return { agent, sessionId: id, ...(launch ? { launch } : { resume: true }), ...transcript };
  }
  const ended = name === 'SessionEnd' || (copilot && name === 'sessionEnd');
  const failure = Boolean(spec.failure) && name === spec.failure;
  if (!ended && !failure && (!spec.post || name !== spec.post)) return null;
  const event = { agent, sessionId: id, ended, ...transcript };
  if (ended) return event;
  // 실패하거나 중단된 셸도 그 전에 파일을 바꿨을 수 있어 변경만 관찰하고 태스크는 연결하지 않는다.
  // 종료 코드가 없는 실패는 셸을 시작하지 못한 것이므로, 이때 발견한 변경은 이 세션의 것이 아니다.
  const shell = spec.shells.includes(payload.tool_name);
  if (failure) return shell && (payload.is_interrupt === true || /^Exit code -?\d+/.test(payload.error)) ? event : null;
  const input = payload.tool_input;
  const response = payload.tool_response;
  const exitCode = response?.exit_code ?? response?.exitCode ?? response?.metadata?.exit_code;
  const stopped = (exitCode != null && Number(exitCode) !== 0) || response?.interrupted;
  if (shell && stopped) return event;
  if (response?.isError || response?.error || stopped || payload.error) return null;
  if (/(?:^|_+)acm_task_upsert$/.test(payload.tool_name) && input?.status === 'in_progress') {
    event.taskId = input.idOrCode;
    event.source = 'mcp';
    event.rootDir = input.rootDir;
  } else if (shell && typeof input?.command === 'string') {
    const started = cliStartTask(agent, input.command, response);
    if (started) Object.assign(event, started, { source: 'cli' });
  }
  if (event.source && (typeof event.taskId !== 'string' || !event.taskId.trim())) return null;
  return event;
}

const resumeSpecs = new Map([
  ['claude-code', { label: 'Claude Code', program: 'claude', option: '--resume' }],
  ['codex', { label: 'Codex', program: 'codex', option: 'resume' }],
  ['gemini-cli', { label: 'Gemini CLI', program: 'gemini', option: '--resume' }],
]);

// 상대 PATH 항목이나 현재 프로젝트의 동명 파일로 실행 가능 여부를 판단하지 않는다.
function findExecutable(program, env = process.env) {
  const extensions = process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : [''];
  for (const entry of (env.PATH || '').split(path.delimiter)) {
    const dir = entry.replace(/^"|"$/g, '');
    if (!path.isAbsolute(dir)) continue;
    for (const ext of extensions) {
      try {
        const file = path.join(dir, program + ext);
        fs.accessSync(file, fs.constants.X_OK);
        if (fs.statSync(file).isFile()) return file;
      } catch { /* 다음 후보 확인 */ }
    }
  }
  return null;
}

function executableAvailable(program, env) {
  return Boolean(findExecutable(program, env));
}

function sessionLabel(agent) {
  if (agent === 'vscode-chat') return 'VS Code Chat';
  return resumeSpecs.get(agent)?.label || agent;
}

function describeSessions(rows, available = executableAvailable) {
  const seen = new Map();
  const installed = new Map();
  const items = [];
  for (const { agent, sessionId, startedAt, lastSeenAt, endedAt, transcriptPath, cwd } of rows) {
    const key = agent + ':' + sessionId;
    if (seen.has(key)) {
      seen.get(key).push({ startedAt, lastSeenAt, endedAt });
      continue;
    }
    const intervals = [{ startedAt, lastSeenAt, endedAt }];
    seen.set(key, intervals);
    const spec = resumeSpecs.get(agent);
    if (spec && !installed.has(agent)) installed.set(agent, available(spec.program));
    const valid = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}$/.test(sessionId) &&
      !(agent === 'gemini-cli' && /^(latest|\d+)$/i.test(sessionId));
    const command = valid && spec ? [spec.program, spec.option, sessionId].join(' ') : '';
    items.push({
      agent, label: sessionLabel(agent), sessionId, lastSeenAt, endedAt, intervals,
      missingDirectory: Boolean(cwd && !fs.existsSync(cwd)),
      command, available: Boolean(command && installed.get(agent)),
      missingTranscript: Boolean(transcriptPath && path.isAbsolute(transcriptPath) && !fs.existsSync(transcriptPath)),
    });
  }
  return items;
}

module.exports = {
  detectSessionProducts, selectedProducts, installSessionHooks, removeSessionHooks, normalizeSessionEvent,
  codexHookApproval, codexApprovalNotice, describeSessions, sessionLabel, findExecutable, sessionProducts: [...adapters.keys()],
};

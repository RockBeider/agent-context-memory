/**
 * scripts/acm/session-hooks-cli.cjs
 *
 * `acm hook install|uninstall`: 템플릿과 규칙 파일을 건드리지 않고 세션 훅만 설치·제거하고 소유권을 기록한다.
 * init/update가 차단되는 ACM 소스 저장소에서도 사용할 수 있다.
 */

const fs = require('node:fs');
const path = require('node:path');
const { isSelfAcmRepository } = require('./acm-manifest.cjs');
const { createTranslator, resolveLanguage, parseLangFlag } = require('./i18n.cjs');
const { getConfigPath, loadConfig, resolveMetaPath, updateMetaFields, writeFileAtomic } = require('./storage/config.cjs');
const { selectedProducts, installSessionHooks, sessionLabel, sessionProducts, codexHookApproval, codexApprovalNotice } = require('./session-adapters.cjs');
const { workspace } = require('./session-hook.cjs');

const LOCAL_OWNERSHIP = '.agents/acm/local/session-hooks.json';
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

class HookCommandError extends Error {
  constructor(reason, key, params) {
    super(reason);
    Object.assign(this, { reason, key, params });
  }
}

function readObject(file) {
  try {
    const stat = fs.lstatSync(file);
    const value = stat.isFile() && stat.nlink === 1 && JSON.parse(fs.readFileSync(file, 'utf8'));
    if (isObject(value)) return value;
  } catch { /* 아래에서 알린다 */ }
  throw new HookCommandError('ownership_unreadable', 'hookCli.ownershipUnreadable', { file });
}

// 일반 프로젝트는 init/update/uninstall과 같은 meta.json을 쓴다. 소스 저장소에 meta.json을 만들면 다른 기능이
// 일반 설치로 볼 수 있으므로 Git에서 제외된 local 폴더에 따로 기록한다.
function ownershipStore(root) {
  if (isSelfAcmRepository(root).isSelf) {
    const file = path.join(root, LOCAL_OWNERSHIP);
    return {
      ownership: fs.existsSync(file) ? readObject(file) : {},
      save: ownership => writeFileAtomic(file, JSON.stringify(ownership, null, 2) + '\n'),
    };
  }
  const file = resolveMetaPath(root);
  if (!fs.existsSync(file)) throw new HookCommandError('not_installed', 'hookCli.noMeta', {});
  const { sessionHooks } = readObject(file);
  return {
    ownership: isObject(sessionHooks) ? structuredClone(sessionHooks) : {},
    save: ownership => {
      const { status } = updateMetaFields(root, { sessionHooks: ownership });
      if (status !== 'UPDATED') throw new HookCommandError('ownership_unreadable', 'hookCli.ownershipUnreadable', { file });
    },
  };
}

function parseAgents(root, value) {
  const names = value.split(',').map(s => s.trim()).filter(Boolean);
  const known = names.map(name => [name, selectedProducts(root, { agent: name })]);
  const invalid = known.filter(([, products]) => !products.length).map(([name]) => name);
  if (!names.length || invalid.length) {
    throw new HookCommandError('invalid_agent', 'hookCli.invalidAgent', { agent: invalid.join(', ') || '-' });
  }
  return [...new Set(known.flatMap(([, products]) => products))];
}

/**
 * @param {string} cwd
 * @param {{ action: 'install'|'uninstall', agent?: string, dryRun?: boolean }} options
 */
function manageSessionHooks(cwd, { action, agent, dryRun = false }) {
  const root = workspace(cwd);
  if (!root) throw new HookCommandError('no_workspace', 'hookCli.noWorkspace', { file: getConfigPath(cwd) });
  if (loadConfig(root).storage.provider !== 'sqlite') throw new HookCommandError('sqlite_required', 'hookCli.sqliteRequired', {});
  const remove = action === 'uninstall';
  const { ownership, save } = ownershipStore(root);
  const products = agent !== undefined ? parseAgents(root, agent)
    : remove ? sessionProducts.filter(name => Object.hasOwn(ownership, name)) : selectedProducts(root, {});
  if (!products.length) {
    if (remove) return { ok: true, action, root, dryRun, products, changed: [], adopted: [], kept: [], skipped: [] };
    throw new HookCommandError('no_agent', 'hookCli.noAgent', {});
  }
  const result = installSessionHooks(root, products, ownership, { remove, dryRun, explicit: true });
  // 제거한 뒤에도 기록을 남겨 두어 이후 acm update가 사용자가 제거한 훅을 되살리지 않게 한다.
  if (!remove && !dryRun && (result.changed.length || result.adopted.length)) save(ownership);
  const codexApproval = !remove && !dryRun && products.includes('codex') && codexHookApproval(root);
  return { ok: !result.skipped.length, action, root, dryRun, products, ...result, ...(codexApproval && { codexApproval }) };
}

function run(argv = process.argv.slice(2), cwd = process.env.ACM_ROOT_DIR || process.cwd()) {
  const { lang } = parseLangFlag(argv);
  const tr = createTranslator(resolveLanguage(cwd, lang || process.env.ACM_LANG || null));
  const json = argv.includes('--json');
  try {
    const options = { action: argv[0] };
    for (let i = 1; i < argv.length; i++) {
      const arg = argv[i];
      if (arg === '--json' || /^(?:--lang|-l)=/.test(arg)) continue;
      if (arg === '--lang' || arg === '-l') i++;
      else if (arg === '--dry-run') options.dryRun = true;
      else if (/^(?:--agent|-a)=/.test(arg)) options.agent = arg.slice(arg.indexOf('=') + 1);
      else if (arg === '--agent' || arg === '-a') options.agent = argv[++i] ?? '';
      else throw new HookCommandError('unknown_option', 'hookCli.unknownOption', { option: arg });
    }
    const result = manageSessionHooks(cwd, options);
    if (json) console.log(JSON.stringify(result, null, 2));
    else {
      const verb = (result.dryRun ? 'preview' : 'changed') + (options.action === 'install' ? 'Install' : 'Uninstall');
      for (const file of result.changed) console.log(tr('hookCli.' + verb, { file }));
      for (const file of result.adopted) if (!result.changed.includes(file)) console.log(tr('hookCli.adopted', { file }));
      for (const file of result.kept) console.log(tr('hookCli.kept', { file }));
      for (const file of result.skipped) console.error(tr('hookCli.skipped', { file }));
      if (!['changed', 'adopted', 'kept', 'skipped'].some(key => result[key].length)) {
        console.log(tr('hookCli.unchanged', { agents: result.products.map(sessionLabel).join(', ') || '-' }));
      }
      if (options.action === 'install' && !result.dryRun && result.changed.length) console.log(tr('hookCli.trust'));
      if (result.codexApproval) {
        console.log(codexApprovalNotice(result.root, tr, { changed: result.changed.includes('.codex/hooks.json') }));
      }
    }
    return result.ok ? 0 : 1;
  } catch (err) {
    const message = err instanceof HookCommandError ? tr(err.key, err.params) : err.message;
    if (json) console.log(JSON.stringify({ ok: false, reason: err.reason || 'error', error: message }));
    else console.error(message);
    return 1;
  }
}

if (require.main === module) process.exitCode = run();

module.exports = { manageSessionHooks, run, LOCAL_OWNERSHIP };

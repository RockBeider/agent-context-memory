/**
 * scripts/acm/cloud/provider-registry.cjs
 *
 * 온라인 동기화 Provider 플러그인 레지스트리.
 * local-folder, github-vault, google-drive를 기본 등록하며 추가 확장 어댑터를 플러그인할 수 있다.
 */

const { LocalFolderProvider } = require('./providers/local-folder.cjs');
const { GitHubVaultProvider } = require('./providers/github-vault.cjs');
const { GoogleDriveProvider } = require('./providers/google-drive.cjs');

const onlineProviderRegistry = new Map();

function registerOnlineProvider(name, factory) {
  const key = String(name || '').trim().toLowerCase();
  if (!key || typeof factory !== 'function') {
    throw new Error('Online provider name and factory function are required');
  }
  onlineProviderRegistry.set(key, factory);
}

function getRegisteredOnlineProviders() {
  return Array.from(onlineProviderRegistry.keys());
}

function createOnlineProvider(name, options = {}) {
  const key = String(name || '').trim().toLowerCase();
  const factory = onlineProviderRegistry.get(key);
  if (!factory) {
    const supported = getRegisteredOnlineProviders().join(', ');
    const err = new Error(`Unknown online sync provider "${name}". Supported: ${supported}`);
    err.code = 'UNKNOWN_PROVIDER';
    throw err;
  }
  return factory(options);
}

registerOnlineProvider('local-folder', (opts) => new LocalFolderProvider(opts));
registerOnlineProvider('github-vault', (opts) => new GitHubVaultProvider(opts));
registerOnlineProvider('google-drive', (opts) => new GoogleDriveProvider(opts));

module.exports = {
  registerOnlineProvider,
  getRegisteredOnlineProviders,
  createOnlineProvider,
};

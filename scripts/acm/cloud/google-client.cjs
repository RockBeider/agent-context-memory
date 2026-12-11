/**
 * scripts/acm/cloud/google-client.cjs
 *
 * Google Drive OAuth Desktop 클라이언트(Client ID/Secret) 해석기.
 * - 우선순위: 명시 인자(--client-id/--client-secret) -> 환경변수(ACM_GDRIVE_CLIENT_ID/SECRET) -> 배포 번들 생성 파일
 * - 배포 번들 생성 파일(google-client.generated.cjs)은 .gitignore 대상이며 prepack 단계에서 env로부터 생성된다.
 * - Desktop app 유형의 Client Secret은 Google 정책상 기밀이 아니며(PKCE 병행), refresh token만 비밀로 취급한다.
 */

const path = require('path');

const GENERATED_CLIENT_FILE = 'google-client.generated.cjs';
const GENERATED_CLIENT_PATH = path.join(__dirname, GENERATED_CLIENT_FILE);

function cleanString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * 배포 번들에 포함된 기본 Client를 로드한다. 파일이 없거나 형식이 올바르지 않으면 null.
 */
function loadBundledGoogleClient(filePath = GENERATED_CLIENT_PATH) {
  try {
    const mod = require(filePath);
    const clientId = cleanString(mod && mod.clientId);
    if (!clientId) return null;
    return { clientId, clientSecret: cleanString(mod.clientSecret), source: 'bundled' };
  } catch (_) {
    return null;
  }
}

function getBundledClient(options) {
  if (Object.prototype.hasOwnProperty.call(options, 'bundledClient')) {
    return options.bundledClient || null;
  }
  return loadBundledGoogleClient();
}

function createClientMissingError() {
  const err = new Error(
    'Google OAuth client ID is not configured. Set ACM_GDRIVE_CLIENT_ID (and ACM_GDRIVE_CLIENT_SECRET) or pass --client-id/--client-secret.'
  );
  err.code = 'GDRIVE_CLIENT_MISSING';
  return err;
}

/**
 * 신규 인증(setup)에 사용할 Client를 해석한다.
 * options.bundledClient를 지정하면 생성 파일 대신 해당 값을 사용한다(테스트/주입용, null이면 번들 없음).
 */
function resolveGoogleClient(options = {}) {
  const env = options.env || process.env;
  const explicitId = cleanString(options.clientId);
  if (explicitId) {
    return { clientId: explicitId, clientSecret: cleanString(options.clientSecret), source: 'explicit' };
  }
  const envId = cleanString(env.ACM_GDRIVE_CLIENT_ID);
  if (envId) {
    return { clientId: envId, clientSecret: cleanString(env.ACM_GDRIVE_CLIENT_SECRET), source: 'env' };
  }
  const bundled = getBundledClient(options);
  if (bundled && bundled.clientId) {
    return { ...bundled, source: 'bundled' };
  }
  throw createClientMissingError();
}

/**
 * 저장된 refresh token과 짝을 이루는 Client를 해석한다(refresh token은 발급 Client에 귀속).
 * credentials에 Secret이 없으면(번들 Client로 발급) 동일 Client ID를 가진 env/번들에서 Secret을 보충한다.
 */
function resolveStoredGoogleClient(stored, options = {}) {
  const env = options.env || process.env;
  const clientId = cleanString(stored && stored.clientId);
  if (!clientId) {
    return resolveGoogleClient(options);
  }
  let clientSecret = cleanString(stored.clientSecret);
  if (!clientSecret) {
    if (cleanString(options.clientId) === clientId) {
      clientSecret = cleanString(options.clientSecret);
    } else if (cleanString(env.ACM_GDRIVE_CLIENT_ID) === clientId) {
      clientSecret = cleanString(env.ACM_GDRIVE_CLIENT_SECRET);
    } else {
      const bundled = getBundledClient(options);
      if (bundled && bundled.clientId === clientId) {
        clientSecret = bundled.clientSecret || null;
      }
    }
  }
  return { clientId, clientSecret, source: cleanString(stored.clientSource) || 'credentials' };
}

module.exports = {
  GENERATED_CLIENT_FILE,
  GENERATED_CLIENT_PATH,
  loadBundledGoogleClient,
  resolveGoogleClient,
  resolveStoredGoogleClient,
  createClientMissingError,
};

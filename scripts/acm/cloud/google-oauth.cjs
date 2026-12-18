/**
 * scripts/acm/cloud/google-oauth.cjs
 *
 * Google OAuth 2.0 Desktop(Installed App) 인증 흐름과 Access Token 관리자.
 * - PKCE(S256) + state(crypto.timingSafeEqual 비교) + 127.0.0.1 임의 포트 Loopback 콜백
 * - 5분 타임아웃, 브라우저 실행 실패 또는 --no-browser 시 인증 URL을 출력
 * - scope는 drive.appdata(앱 전용 숨김 폴더)만 요청
 * - Node.js 내장 fetch/http/crypto만 사용 (신규 의존성 없음)
 */

const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
const DRIVE_APPDATA_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const DEFAULT_AUTH_TIMEOUT_MS = 5 * 60 * 1000;
const ACCESS_TOKEN_SKEW_MS = 60 * 1000;

function base64Url(buffer) {
  return Buffer.from(buffer).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function createPkcePair() {
  const verifier = base64Url(crypto.randomBytes(32));
  const challenge = base64Url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge, method: 'S256' };
}

function createOAuthState() {
  return base64Url(crypto.randomBytes(24));
}

/**
 * 길이와 무관하게 상수 시간 비교를 수행한다(길이 불일치는 즉시 false).
 */
function safeEqualString(expected, actual) {
  if (typeof expected !== 'string' || typeof actual !== 'string') return false;
  const a = Buffer.from(expected, 'utf-8');
  const b = Buffer.from(actual, 'utf-8');
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function buildAuthorizationUrl({ clientId, redirectUri, state, codeChallenge, scope = DRIVE_APPDATA_SCOPE, authEndpoint }) {
  const url = new URL(authEndpoint || GOOGLE_AUTH_ENDPOINT);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', scope);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', state);
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  return url.toString();
}

/**
 * OS 기본 브라우저로 URL을 연다. 셸을 거치지 않아 URL 내 특수문자(&)가 해석되지 않는다.
 */
function openInBrowser(url) {
  return new Promise((resolve, reject) => {
    let cmd;
    let args;
    if (process.platform === 'win32') {
      cmd = 'rundll32';
      args = ['url.dll,FileProtocolHandler', url];
    } else if (process.platform === 'darwin') {
      cmd = 'open';
      args = [url];
    } else {
      cmd = 'xdg-open';
      args = [url];
    }
    let child;
    try {
      child = spawn(cmd, args, { stdio: 'ignore', detached: true, shell: false, windowsHide: true });
    } catch (err) {
      reject(err);
      return;
    }
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

function oauthError(message, code, extra = {}) {
  const err = new Error(message);
  err.code = code;
  Object.assign(err, extra);
  return err;
}

async function postTokenEndpoint(fetchImpl, tokenEndpoint, params) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('Global fetch API is unavailable in this Node.js runtime');
  }
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') body.set(k, String(v));
  }
  const res = await fetchImpl(tokenEndpoint || GOOGLE_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: body.toString(),
  });
  const raw = await res.text();
  let parsed = {};
  try {
    parsed = raw && raw.trim() ? JSON.parse(raw) : {};
  } catch (_) {
    parsed = { error: 'invalid_response', error_description: raw };
  }
  return { status: res.status, ok: res.ok, body: parsed };
}

function mapTokenError(res, phase) {
  const errCode = String((res.body && res.body.error) || `http_${res.status}`);
  const desc = res.body && res.body.error_description ? `: ${res.body.error_description}` : '';
  if (errCode === 'invalid_grant') {
    return oauthError(
      `Google authorization is no longer valid (invalid_grant${desc}). Run \`acm cloud setup --provider=google-drive\` again.`,
      'AUTH_REQUIRED',
      { provider: 'google-drive', reason: 'invalid_grant', status: res.status }
    );
  }
  return oauthError(`Google OAuth ${phase} failed (${errCode}${desc})`, 'GDRIVE_OAUTH_ERROR', {
    provider: 'google-drive',
    reason: errCode,
    status: res.status,
  });
}

/**
 * Google OAuth 토큰을 철회한다. refresh token을 철회하면 해당 사용자·Client의 승인(grant) 전체가 무효화되어
 * 같은 계정으로 인증한 다른 PC의 refresh token도 함께 사용할 수 없게 된다.
 * - 400 invalid_token은 이미 철회·만료된 토큰이므로 성공(alreadyRevoked)으로 취급한다.
 * 반환: { revoked: true, alreadyRevoked, status }
 */
async function revokeGoogleToken({ token, fetchImpl = globalThis.fetch, revokeEndpoint } = {}) {
  const value = typeof token === 'string' ? token.trim() : '';
  if (!value) {
    throw oauthError('Google token to revoke is missing', 'GDRIVE_REVOKE_FAILED', {
      provider: 'google-drive',
      reason: 'missing_token',
    });
  }
  const res = await postTokenEndpoint(fetchImpl, revokeEndpoint || GOOGLE_REVOKE_ENDPOINT, { token: value });
  if (res.ok) {
    return { revoked: true, alreadyRevoked: false, status: res.status };
  }
  const errCode = String((res.body && res.body.error) || `http_${res.status}`);
  if (res.status === 400 && errCode === 'invalid_token') {
    return { revoked: true, alreadyRevoked: true, status: res.status };
  }
  const desc = res.body && res.body.error_description ? `: ${res.body.error_description}` : '';
  throw oauthError(`Google token revocation failed (${errCode}${desc})`, 'GDRIVE_REVOKE_FAILED', {
    provider: 'google-drive',
    reason: errCode,
    status: res.status,
  });
}

/**
 * Loopback 콜백 서버를 띄우고 브라우저 동의 후 authorization code를 토큰으로 교환한다.
 * 반환: { accessToken, refreshToken, expiresAt, scope }
 */
async function runInstalledAppFlow(options = {}) {
  const {
    clientId,
    clientSecret = null,
    scope = DRIVE_APPDATA_SCOPE,
    fetchImpl = globalThis.fetch,
    tokenEndpoint = GOOGLE_TOKEN_ENDPOINT,
    authEndpoint = GOOGLE_AUTH_ENDPOINT,
    timeoutMs = DEFAULT_AUTH_TIMEOUT_MS,
    noBrowser = false,
    openBrowser = openInBrowser,
    onAuthUrl = null,
    now = Date.now,
  } = options;
  const log = typeof options.log === 'function' ? options.log : () => {};
  const messages = options.messages || {};

  if (!clientId) {
    throw oauthError('Google OAuth client ID is required', 'GDRIVE_CLIENT_MISSING');
  }

  const pkce = createPkcePair();
  const state = createOAuthState();
  const sockets = new Set();
  let settled = false;
  let timer = null;

  const server = http.createServer();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  const closeServer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    try {
      server.close();
    } catch (_) {}
    if (typeof server.closeAllConnections === 'function') {
      try {
        server.closeAllConnections();
      } catch (_) {}
    }
    for (const s of sockets) {
      try {
        s.destroy();
      } catch (_) {}
    }
  };

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const port = server.address().port;
  const redirectUri = `http://127.0.0.1:${port}`;
  const authUrl = buildAuthorizationUrl({
    clientId,
    redirectUri,
    state,
    codeChallenge: pkce.challenge,
    scope,
    authEndpoint,
  });

  const codePromise = new Promise((resolve, reject) => {
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      closeServer();
      if (err) reject(err);
      else resolve(value);
    };

    timer = setTimeout(() => {
      finish(
        oauthError(
          `Google authorization timed out after ${Math.round(timeoutMs / 1000)}s`,
          'AUTH_TIMEOUT',
          { provider: 'google-drive' }
        )
      );
    }, timeoutMs);

    server.on('request', (req, res) => {
      const respond = (status, text) => {
        res.writeHead(status, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>ACM</title></head><body><p>${text}</p></body></html>`);
      };

      let reqUrl;
      try {
        reqUrl = new URL(req.url || '/', redirectUri);
      } catch (_) {
        respond(400, 'Bad request.');
        return;
      }
      if (req.method !== 'GET' || reqUrl.pathname !== '/') {
        respond(404, 'Not found.');
        return;
      }
      const params = reqUrl.searchParams;
      const gotState = params.get('state');
      if (!safeEqualString(state, gotState || '')) {
        // 상태 불일치 요청은 무시하고 정상 콜백을 계속 기다린다(CSRF/포트 스캔 방어).
        respond(400, 'Invalid OAuth state. Please retry from the ACM CLI.');
        return;
      }
      // 응답 전송이 끝난 뒤 서버/소켓을 정리해 브라우저에 완료 페이지가 온전히 표시되도록 한다.
      const finishAfterResponse = (err, value) => {
        const done = () => finish(err, value);
        res.once('finish', done);
        res.once('close', done);
      };
      const errorParam = params.get('error');
      if (errorParam) {
        finishAfterResponse(
          oauthError(`Google authorization was denied (${errorParam})`, 'AUTH_DENIED', {
            provider: 'google-drive',
            reason: errorParam,
          })
        );
        respond(400, 'Authorization was not granted. You can close this tab.');
        return;
      }
      const code = params.get('code');
      if (!code) {
        respond(400, 'Missing authorization code.');
        return;
      }
      finishAfterResponse(null, code);
      respond(200, 'ACM Google Drive authorization complete. You can close this tab and return to the terminal.');
    });
  });
  // 브라우저 실행 대기 중 타임아웃이 먼저 발생해도 unhandledRejection으로 프로세스가 종료되지 않도록 한다.
  codePromise.catch(() => {});

  if (typeof onAuthUrl === 'function') {
    try {
      onAuthUrl(authUrl);
    } catch (_) {}
  }

  if (noBrowser) {
    log(messages.openManually || 'Open the following URL in a browser on this machine to authorize ACM:');
    log(authUrl);
  } else {
    log(messages.openingBrowser || 'Opening your browser for Google authorization...');
    try {
      await openBrowser(authUrl);
    } catch (_) {
      log(messages.browserFailed || 'Could not open a browser automatically. Open this URL manually:');
      log(authUrl);
    }
  }
  log(messages.waiting || 'Waiting for authorization (5 minutes timeout)...');

  let code;
  try {
    code = await codePromise;
  } finally {
    closeServer();
  }

  const tokenRes = await postTokenEndpoint(fetchImpl, tokenEndpoint, {
    client_id: clientId,
    client_secret: clientSecret,
    code,
    code_verifier: pkce.verifier,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
  });
  if (!tokenRes.ok) {
    throw mapTokenError(tokenRes, 'code exchange');
  }
  const body = tokenRes.body || {};
  if (!body.access_token || !body.refresh_token) {
    throw oauthError(
      'Google OAuth response did not include both access and refresh tokens',
      'GDRIVE_OAUTH_ERROR',
      { provider: 'google-drive' }
    );
  }
  const grantedScope = String(body.scope || scope);
  if (!grantedScope.split(/\s+/).includes(DRIVE_APPDATA_SCOPE)) {
    throw oauthError(
      'Google authorization did not grant the drive.appdata scope',
      'GDRIVE_SCOPE_MISSING',
      { provider: 'google-drive' }
    );
  }
  return {
    accessToken: String(body.access_token),
    refreshToken: String(body.refresh_token),
    expiresAt: now() + Math.max(0, Number(body.expires_in) || 3600) * 1000,
    scope: grantedScope,
  };
}

/**
 * refresh token으로 단기 Access Token을 발급/캐시한다(메모리 캐시 전용, 디스크에 저장하지 않음).
 */
class GoogleTokenManager {
  constructor(options = {}) {
    this.clientId = options.clientId || null;
    this.clientSecret = options.clientSecret || null;
    this.refreshToken = options.refreshToken || null;
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.tokenEndpoint = options.tokenEndpoint || GOOGLE_TOKEN_ENDPOINT;
    this.now = typeof options.now === 'function' ? options.now : Date.now;
    this.onRefreshTokenRotated =
      typeof options.onRefreshTokenRotated === 'function' ? options.onRefreshTokenRotated : null;
    this.accessToken = options.accessToken || null;
    this.expiresAt = Number(options.expiresAt) || 0;
    this.refreshCount = 0;
    this._pending = null;
  }

  async getAccessToken({ forceRefresh = false } = {}) {
    if (!forceRefresh && this.accessToken && this.expiresAt - ACCESS_TOKEN_SKEW_MS > this.now()) {
      return this.accessToken;
    }
    if (!this._pending) {
      this._pending = this._refresh().finally(() => {
        this._pending = null;
      });
    }
    return this._pending;
  }

  async _refresh() {
    if (!this.refreshToken) {
      throw oauthError(
        'Google Drive is not authorized on this machine. Run `acm cloud setup --provider=google-drive`.',
        'AUTH_REQUIRED',
        { provider: 'google-drive', reason: 'missing_refresh_token' }
      );
    }
    if (!this.clientId) {
      throw oauthError('Google OAuth client ID is required', 'GDRIVE_CLIENT_MISSING');
    }
    const res = await postTokenEndpoint(this.fetchImpl, this.tokenEndpoint, {
      client_id: this.clientId,
      client_secret: this.clientSecret,
      refresh_token: this.refreshToken,
      grant_type: 'refresh_token',
    });
    if (!res.ok) {
      this.accessToken = null;
      this.expiresAt = 0;
      throw mapTokenError(res, 'token refresh');
    }
    const body = res.body || {};
    if (!body.access_token) {
      throw oauthError('Google OAuth refresh response is missing access_token', 'GDRIVE_OAUTH_ERROR', {
        provider: 'google-drive',
      });
    }
    this.accessToken = String(body.access_token);
    this.expiresAt = this.now() + Math.max(0, Number(body.expires_in) || 3600) * 1000;
    this.refreshCount += 1;
    if (body.refresh_token && body.refresh_token !== this.refreshToken) {
      this.refreshToken = String(body.refresh_token);
      if (this.onRefreshTokenRotated) {
        try {
          this.onRefreshTokenRotated(this.refreshToken);
        } catch (_) {}
      }
    }
    return this.accessToken;
  }
}

module.exports = {
  GOOGLE_AUTH_ENDPOINT,
  GOOGLE_TOKEN_ENDPOINT,
  GOOGLE_REVOKE_ENDPOINT,
  DRIVE_APPDATA_SCOPE,
  DEFAULT_AUTH_TIMEOUT_MS,
  base64Url,
  createPkcePair,
  createOAuthState,
  safeEqualString,
  buildAuthorizationUrl,
  openInBrowser,
  runInstalledAppFlow,
  revokeGoogleToken,
  GoogleTokenManager,
};

import express from 'express';
import crypto from 'node:crypto';
import { loadDb, saveDb, newId } from '../store.js';
import { getSessionUser, requireAuth, sign, verifyToken } from '../auth.js';
import { accessibleClasses, groupInfo, resolvePermissions } from '../permissions.js';

const router = express.Router();

const SUPPORTED_SCOPES = ['profile'];
const CODE_TTL_MS = 5 * 60 * 1000;
const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
const authCodes = new Map();

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function cleanupCodes() {
  const now = Date.now();
  for (const [code, record] of authCodes) {
    if (!record || record.expiresAt <= now) authCodes.delete(code);
  }
}

function findClient(db, clientId) {
  return (db.oauthClients || []).find((client) => client.clientId === clientId) || null;
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a ?? ''));
  const right = Buffer.from(String(b ?? ''));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function parseRedirectUris(raw) {
  const source = Array.isArray(raw) ? raw : String(raw ?? '').split(/\r?\n/);
  const uris = [];
  for (const item of source) {
    const value = String(item).trim();
    if (!value) continue;
    if (!/^[a-z][a-z0-9+.-]*:\/\/[^\s]+$/i.test(value) || value.includes('#')) return null;
    if (!uris.includes(value)) uris.push(value);
  }
  return uris.length ? uris.slice(0, 20) : null;
}

function serializeClient(client) {
  return {
    id: client.id,
    name: client.name || '',
    clientId: client.clientId,
    clientSecret: client.clientSecret,
    redirectUris: Array.isArray(client.redirectUris) ? client.redirectUris : [],
    createdAt: client.createdAt,
    updatedAt: client.updatedAt
  };
}

function serializeAuthorization(db, grant) {
  const user = (db.users || []).find((u) => u.id === grant.userId) || null;
  const client = findClient(db, grant.clientId);
  if (!user || !client) return null;
  return {
    id: grant.id,
    userId: user.id,
    username: user.username,
    displayName: user.displayName || user.username,
    clientId: client.clientId,
    clientName: client.name || client.clientId,
    scopes: Array.isArray(grant.scopes) && grant.scopes.length ? grant.scopes : ['profile'],
    createdAt: grant.createdAt,
    updatedAt: grant.updatedAt
  };
}

function adminOAuthData(db) {
  return {
    enabled: db.settings.oauthEnabled === true,
    clients: (db.oauthClients || []).map(serializeClient),
    authorizations: (db.oauthGrants || [])
      .map((grant) => serializeAuthorization(db, grant))
      .filter(Boolean)
      .sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)))
  };
}

function requireSettingsPermission(db, req, res) {
  if (resolvePermissions(db, req.user).has('admin.edit_oauth_settings')) return true;
  res.status(403).json({ error: '无权管理 OAuth 设置' });
  return false;
}

function normalizeScope(raw) {
  const parts = String(raw ?? 'profile')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!parts.length) return 'profile';
  if (parts.some((part) => !SUPPORTED_SCOPES.includes(part))) return null;
  return [...new Set(parts)].join(' ');
}

function authorizeParams(source) {
  const get = (key) => (typeof source?.[key] === 'string' ? source[key] : '');
  return {
    responseType: get('response_type'),
    clientId: get('client_id'),
    redirectUri: get('redirect_uri'),
    scope: get('scope'),
    state: get('state')
  };
}

function redirectWithError(res, redirectUri, state, error, description = '') {
  const url = new URL(redirectUri);
  url.searchParams.set('error', error);
  if (description) url.searchParams.set('error_description', description);
  if (state) url.searchParams.set('state', state);
  res.redirect(302, url.toString());
}

function pageHtml(title, content) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light dark; font-family: 'Segoe UI', system-ui, -apple-system, sans-serif; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
    background: radial-gradient(900px 480px at 20% -10%, #d6e3ff, transparent), #fdfbff; color: #1a1b1f; }
  .oauth-card { width: min(440px, 100%); padding: 26px; border-radius: 18px; background: #fff;
    border: 1px solid #c5c6d0; box-shadow: 0 8px 32px rgba(0, 0, 0, 0.14); }
  h1 { margin: 0 0 8px; font-size: 1.3rem; }
  p { margin: 4px 0; line-height: 1.6; }
  .muted { color: #44464f; font-size: 0.9rem; }
  .client { margin: 16px 0; padding: 14px; border-radius: 12px; background: #f1ecf4; border: 1px solid #c5c6d0; }
  .client strong { display: block; font-size: 1.05rem; margin-bottom: 4px; }
  .scope { margin: 14px 0; padding-left: 20px; }
  .actions { display: flex; gap: 10px; justify-content: flex-end; margin-top: 20px; }
  button { border: none; border-radius: 12px; padding: 10px 18px; font: inherit; cursor: pointer; }
  .allow { background: #4a6fa5; color: #fff; }
  .deny { background: #e1e2ec; color: #1a1b1f; }
  code { font-family: ui-monospace, Consolas, monospace; word-break: break-all; }
  @media (prefers-color-scheme: dark) {
    body { background: radial-gradient(900px 480px at 20% -10%, #254777, transparent), #111318; color: #e2e2e9; }
    .oauth-card { background: #1e1f25; border-color: #44464f; }
    .client { background: #282a2f; border-color: #44464f; }
    .muted { color: #c5c6d0; }
    .deny { background: #33353a; color: #e2e2e9; }
  }
</style>
</head>
<body><main class="oauth-card">${content}</main></body>
</html>`;
}

function sendPage(res, status, title, content) {
  res.status(status).type('html').send(pageHtml(title, content));
}

function renderAuthorizeConsent(db, client, user, params, scope) {
  const hidden = [
    ['response_type', 'code'],
    ['client_id', params.clientId],
    ['redirect_uri', params.redirectUri],
    ['scope', scope],
    ['state', params.state]
  ]
    .filter(([, value]) => value)
    .map(
      ([name, value]) =>
        `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}" />`
    )
    .join('');
  const userName = user.displayName || user.username;
  return pageHtml(
    '授权登录',
    `<h1>授权登录</h1>
<p class="muted">当前登录账号：${escapeHtml(userName)}（${escapeHtml(user.username)}）</p>
<div class="client">
  <strong>${escapeHtml(client.name || client.clientId)}</strong>
  <span class="muted">请求访问你的 ClassMemos 账号</span>
</div>
<p>该应用将获得以下权限：</p>
<ul class="scope">
  <li>读取你的基本资料（学号、姓名、用户组、所在班级）</li>
</ul>
<p class="muted">授权后你可以在个人中心随时查看或撤销该授权。</p>
<form method="post" action="/oauth/authorize">
  ${hidden}
  <div class="actions">
    <button class="deny" type="submit" name="decision" value="deny">取消</button>
    <button class="allow" type="submit" name="decision" value="allow">授权</button>
  </div>
</form>`
  );
}

/* ------------------------------ Consent flow ------------------------------ */

router.get('/oauth/authorize', (req, res) => {
  const db = loadDb();
  if (db.settings.oauthEnabled !== true) {
    sendPage(res, 403, 'OAuth 未启用', '<h1>OAuth 未启用</h1><p class="muted">管理员尚未启用 OAuth 2.0 认证。</p>');
    return;
  }
  const params = authorizeParams(req.query);
  const client = findClient(db, params.clientId);
  if (!client) {
    sendPage(res, 400, '无效的请求', '<h1>无效的请求</h1><p class="muted">client_id 无效或应用不存在。</p>');
    return;
  }
  if (!params.redirectUri || !Array.isArray(client.redirectUris) || !client.redirectUris.includes(params.redirectUri)) {
    sendPage(
      res,
      400,
      '无效的回调地址',
      '<h1>无效的回调地址</h1><p class="muted">redirect_uri 未注册或与应用的配置不匹配。</p>'
    );
    return;
  }
  if (params.responseType !== 'code') {
    redirectWithError(res, params.redirectUri, params.state, 'unsupported_response_type', '仅支持 authorization code 模式');
    return;
  }
  const scope = normalizeScope(params.scope);
  if (!scope) {
    redirectWithError(res, params.redirectUri, params.state, 'invalid_scope', '请求的 scope 不受支持');
    return;
  }
  const user = getSessionUser(req);
  if (!user) {
    res.redirect(302, `/?oauth_return=${encodeURIComponent(req.originalUrl)}`);
    return;
  }
  res.status(200).type('html').send(renderAuthorizeConsent(db, client, user, params, scope));
});

router.post('/oauth/authorize', (req, res) => {
  const db = loadDb();
  if (db.settings.oauthEnabled !== true) {
    sendPage(res, 403, 'OAuth 未启用', '<h1>OAuth 未启用</h1><p class="muted">管理员尚未启用 OAuth 2.0 认证。</p>');
    return;
  }
  const params = authorizeParams(req.body);
  const client = findClient(db, params.clientId);
  if (!client) {
    sendPage(res, 400, '无效的请求', '<h1>无效的请求</h1><p class="muted">client_id 无效或应用不存在。</p>');
    return;
  }
  if (!params.redirectUri || !Array.isArray(client.redirectUris) || !client.redirectUris.includes(params.redirectUri)) {
    sendPage(
      res,
      400,
      '无效的回调地址',
      '<h1>无效的回调地址</h1><p class="muted">redirect_uri 未注册或与应用的配置不匹配。</p>'
    );
    return;
  }
  const user = getSessionUser(req);
  if (!user) {
    sendPage(res, 401, '请先登录', '<h1>请先登录</h1><p class="muted">登录会话已过期，请返回应用或重新登录 ClassMemos。</p>');
    return;
  }
  if (String(req.body?.decision || '') !== 'allow') {
    redirectWithError(res, params.redirectUri, params.state, 'access_denied', '用户拒绝了授权');
    return;
  }
  const scope = normalizeScope(params.scope);
  if (!scope) {
    redirectWithError(res, params.redirectUri, params.state, 'invalid_scope', '请求的 scope 不受支持');
    return;
  }
  cleanupCodes();
  const code = crypto.randomBytes(24).toString('hex');
  authCodes.set(code, {
    clientId: client.clientId,
    userId: user.id,
    redirectUri: params.redirectUri,
    scope,
    expiresAt: Date.now() + CODE_TTL_MS
  });
  const url = new URL(params.redirectUri);
  url.searchParams.set('code', code);
  if (params.state) url.searchParams.set('state', params.state);
  res.redirect(302, url.toString());
});

/* -------------------------------- Token flow ------------------------------- */

function getClientCredentials(req) {
  let clientId = String(req.body?.client_id || req.query?.client_id || '');
  let clientSecret = String(req.body?.client_secret || req.query?.client_secret || '');
  const header = String(req.headers.authorization || '');
  const match = header.match(/^Basic\s+(.+)$/i);
  if (match) {
    try {
      const decoded = Buffer.from(match[1], 'base64').toString('utf8');
      const idx = decoded.indexOf(':');
      if (idx >= 0) {
        const rawId = decoded.slice(0, idx);
        const rawSecret = decoded.slice(idx + 1);
        try {
          clientId = decodeURIComponent(rawId);
          clientSecret = decodeURIComponent(rawSecret);
        } catch {
          clientId = rawId;
          clientSecret = rawSecret;
        }
      }
    } catch {
      /* ignore malformed basic auth */
    }
  }
  return { clientId, clientSecret };
}

function tokenError(res, status, error, description) {
  res.status(status).json({ error, error_description: description });
}

function issueTokens(client, grant) {
  const scope = (Array.isArray(grant.scopes) && grant.scopes.length ? grant.scopes : ['profile']).join(' ');
  return {
    access_token: sign(
      { typ: 'oauth_access', uid: grant.userId, cid: client.clientId, gid: grant.id, scope },
      ACCESS_TOKEN_TTL_SECONDS
    ),
    token_type: 'Bearer',
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
    refresh_token: sign(
      { typ: 'oauth_refresh', uid: grant.userId, cid: client.clientId, gid: grant.id },
      REFRESH_TOKEN_TTL_SECONDS
    ),
    scope
  };
}

function tokenHandler(req, res) {
  const db = loadDb();
  if (db.settings.oauthEnabled !== true) {
    tokenError(res, 403, 'invalid_request', 'OAuth 未启用');
    return;
  }
  const { clientId, clientSecret } = getClientCredentials(req);
  const client = findClient(db, clientId);
  if (!client || !safeEqual(client.clientSecret, clientSecret)) {
    res.set('WWW-Authenticate', 'Basic realm="ClassMemos OAuth"');
    tokenError(res, 401, 'invalid_client', '客户端认证失败');
    return;
  }
  const grantType = String(req.body?.grant_type || '');
  if (grantType === 'authorization_code') {
    const code = String(req.body?.code || '');
    const redirectUri = String(req.body?.redirect_uri || '');
    cleanupCodes();
    const record = authCodes.get(code);
    authCodes.delete(code);
    if (!record || record.expiresAt <= Date.now() || record.clientId !== client.clientId) {
      tokenError(res, 400, 'invalid_grant', '授权码无效或已过期');
      return;
    }
    if (!redirectUri || redirectUri !== record.redirectUri) {
      tokenError(res, 400, 'invalid_grant', 'redirect_uri 不匹配');
      return;
    }
    const user = (db.users || []).find((u) => u.id === record.userId);
    if (!user) {
      tokenError(res, 400, 'invalid_grant', '用户不存在');
      return;
    }
    let grant = (db.oauthGrants || []).find(
      (g) => g.userId === user.id && g.clientId === client.clientId
    );
    const now = new Date().toISOString();
    if (!grant) {
      grant = {
        id: newId('oauthgrant'),
        userId: user.id,
        clientId: client.clientId,
        scopes: String(record.scope || 'profile').split(/\s+/).filter(Boolean),
        createdAt: now,
        updatedAt: now
      };
      db.oauthGrants.push(grant);
    } else {
      grant.scopes = String(record.scope || 'profile').split(/\s+/).filter(Boolean);
      grant.updatedAt = now;
    }
    saveDb(db);
    res.json(issueTokens(client, grant));
    return;
  }
  if (grantType === 'refresh_token') {
    const refresh = String(req.body?.refresh_token || '');
    const payload = verifyToken(refresh);
    if (!payload || payload.typ !== 'oauth_refresh' || payload.cid !== client.clientId) {
      tokenError(res, 400, 'invalid_grant', 'refresh_token 无效或已过期');
      return;
    }
    const grant = (db.oauthGrants || []).find(
      (g) => g.id === payload.gid && g.userId === payload.uid && g.clientId === client.clientId
    );
    if (!grant) {
      tokenError(res, 400, 'invalid_grant', '授权已撤销');
      return;
    }
    res.json(issueTokens(client, grant));
    return;
  }
  tokenError(res, 400, 'unsupported_grant_type', '不支持的 grant_type');
}

router.post('/api/oauth/token', tokenHandler);
router.post('/oauth/token', tokenHandler);

/* ------------------------------- User info -------------------------------- */

function userInfoHandler(req, res) {
  const db = loadDb();
  if (db.settings.oauthEnabled !== true) {
    res.set('WWW-Authenticate', 'Bearer error="invalid_token"');
    res.status(401).json({ error: 'invalid_token', error_description: 'OAuth 未启用' });
    return;
  }
  const header = String(req.headers.authorization || '');
  const match = header.match(/^Bearer\s+(.+)$/i);
  const payload = match ? verifyToken(match[1].trim()) : null;
  if (!payload || payload.typ !== 'oauth_access') {
    res.set('WWW-Authenticate', 'Bearer error="invalid_token"');
    res.status(401).json({ error: 'invalid_token', error_description: '访问令牌无效或已过期' });
    return;
  }
  const grant = (db.oauthGrants || []).find(
    (g) => g.id === payload.gid && g.userId === payload.uid && g.clientId === payload.cid
  );
  if (!grant) {
    res.set('WWW-Authenticate', 'Bearer error="invalid_token"');
    res.status(401).json({ error: 'invalid_token', error_description: '授权已撤销' });
    return;
  }
  const user = (db.users || []).find((u) => u.id === payload.uid);
  if (!user) {
    res.status(401).json({ error: 'invalid_token', error_description: '用户不存在' });
    return;
  }
  const displayName = user.displayName || user.username;
  res.json({
    sub: user.id,
    id: user.id,
    username: user.username,
    preferred_username: user.username,
    studentId: user.username,
    name: displayName,
    displayName,
    group: groupInfo(db, user),
    classes: accessibleClasses(db, user).map((cls) => ({
      id: cls.id,
      name: cls.name,
      grade: cls.grade || ''
    }))
  });
}

router.get('/api/oauth/userinfo', userInfoHandler);
router.get('/oauth/userinfo', userInfoHandler);

/* ------------------------- User authorization management -------------------- */

router.get('/api/oauth/authorizations', requireAuth, (req, res) => {
  const db = loadDb();
  const authorizations = (db.oauthGrants || [])
    .filter((grant) => grant.userId === req.user.id)
    .map((grant) => {
      const client = findClient(db, grant.clientId);
      if (!client) return null;
      return {
        id: grant.id,
        clientId: client.clientId,
        clientName: client.name || client.clientId,
        scopes: Array.isArray(grant.scopes) && grant.scopes.length ? grant.scopes : ['profile'],
        createdAt: grant.createdAt,
        updatedAt: grant.updatedAt
      };
    })
    .filter(Boolean)
    .sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));
  res.json({ enabled: db.settings.oauthEnabled === true, authorizations });
});

router.delete('/api/oauth/authorizations/:id', requireAuth, (req, res) => {
  const db = loadDb();
  const index = (db.oauthGrants || []).findIndex(
    (grant) => grant.id === req.params.id && grant.userId === req.user.id
  );
  if (index === -1) {
    res.status(404).json({ error: '授权不存在' });
    return;
  }
  db.oauthGrants.splice(index, 1);
  saveDb(db);
  res.json({ ok: true });
});

/* ---------------------------- Admin management ----------------------------- */

router.get('/api/admin/oauth', requireAuth, (req, res) => {
  const db = loadDb();
  if (!requireSettingsPermission(db, req, res)) return;
  res.json(adminOAuthData(db));
});

router.put('/api/admin/oauth-settings', requireAuth, (req, res) => {
  const db = loadDb();
  if (!requireSettingsPermission(db, req, res)) return;
  if (req.body?.enabled !== undefined) db.settings.oauthEnabled = req.body.enabled === true;
  saveDb(db);
  res.json({ ok: true, ...adminOAuthData(db) });
});

router.post('/api/admin/oauth-clients', requireAuth, (req, res) => {
  const db = loadDb();
  if (!requireSettingsPermission(db, req, res)) return;
  const name = String(req.body?.name || '').trim().slice(0, 80);
  if (!name) {
    res.status(400).json({ error: '应用名称不能为空' });
    return;
  }
  const redirectUris = parseRedirectUris(req.body?.redirectUris);
  if (!redirectUris) {
    res.status(400).json({ error: '请填写至少一个有效的回调地址（需包含协议，例如 https://example.com/callback）' });
    return;
  }
  const now = new Date().toISOString();
  const client = {
    id: newId('oauthapp'),
    name,
    clientId: `oauth_${crypto.randomBytes(12).toString('hex')}`,
    clientSecret: `secret_${crypto.randomBytes(24).toString('hex')}`,
    redirectUris,
    createdAt: now,
    updatedAt: now
  };
  db.oauthClients.push(client);
  saveDb(db);
  res.json({ ok: true, client: serializeClient(client) });
});

router.put('/api/admin/oauth-clients/:id', requireAuth, (req, res) => {
  const db = loadDb();
  if (!requireSettingsPermission(db, req, res)) return;
  const client = (db.oauthClients || []).find((item) => item.id === req.params.id);
  if (!client) {
    res.status(404).json({ error: 'OAuth 应用不存在' });
    return;
  }
  if (req.body?.name !== undefined) {
    const name = String(req.body.name).trim().slice(0, 80);
    if (!name) {
      res.status(400).json({ error: '应用名称不能为空' });
      return;
    }
    client.name = name;
  }
  if (req.body?.redirectUris !== undefined) {
    const redirectUris = parseRedirectUris(req.body.redirectUris);
    if (!redirectUris) {
      res.status(400).json({ error: '请填写至少一个有效的回调地址（需包含协议，例如 https://example.com/callback）' });
      return;
    }
    client.redirectUris = redirectUris;
  }
  if (req.body?.rotateSecret === true) {
    client.clientSecret = `secret_${crypto.randomBytes(24).toString('hex')}`;
  }
  client.updatedAt = new Date().toISOString();
  saveDb(db);
  res.json({ ok: true, client: serializeClient(client) });
});

router.delete('/api/admin/oauth-clients/:id', requireAuth, (req, res) => {
  const db = loadDb();
  if (!requireSettingsPermission(db, req, res)) return;
  const client = (db.oauthClients || []).find((item) => item.id === req.params.id);
  if (!client) {
    res.status(404).json({ error: 'OAuth 应用不存在' });
    return;
  }
  db.oauthClients = db.oauthClients.filter((item) => item.id !== client.id);
  db.oauthGrants = (db.oauthGrants || []).filter((grant) => grant.clientId !== client.clientId);
  saveDb(db);
  res.json({ ok: true });
});

router.delete('/api/admin/oauth-authorizations/:id', requireAuth, (req, res) => {
  const db = loadDb();
  if (!requireSettingsPermission(db, req, res)) return;
  const index = (db.oauthGrants || []).findIndex((grant) => grant.id === req.params.id);
  if (index === -1) {
    res.status(404).json({ error: '授权不存在' });
    return;
  }
  db.oauthGrants.splice(index, 1);
  saveDb(db);
  res.json({ ok: true });
});

export default router;

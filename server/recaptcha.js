import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { execFileSync } from 'node:child_process';

export const DEFAULT_RECAPTCHA_SCRIPT_URL =
  'https://www.recaptcha.net/recaptcha/api.js?render=explicit';
export const DEFAULT_RECAPTCHA_VERIFY_URL =
  'https://www.recaptcha.net/recaptcha/api/siteverify';
const REQUEST_TIMEOUT_MS = 10000;

let systemProxyCache = { value: '', expiresAt: 0 };

export function isCaptchaLoginEnabled(settings = {}) {
  return settings.captchaLoginEnabled === true;
}

export function getPublicCaptchaConfig(settings = {}) {
  return {
    loginEnabled: isCaptchaLoginEnabled(settings),
    siteKey: String(settings.recaptchaSiteKey || '').trim(),
    scriptUrl: String(settings.recaptchaScriptUrl || '').trim() || DEFAULT_RECAPTCHA_SCRIPT_URL
  };
}

export function getRecaptchaConfig(settings = {}, overrides = {}) {
  const siteKey =
    overrides.siteKey !== undefined
      ? String(overrides.siteKey).trim()
      : String(settings.recaptchaSiteKey || '').trim();
  const overrideSecret = overrides.secretKey !== undefined ? String(overrides.secretKey).trim() : '';
  const secretKey = overrideSecret || String(settings.recaptchaSecretKey || '').trim();
  const overrideVerifyUrl = overrides.verifyUrl !== undefined ? String(overrides.verifyUrl).trim() : '';
  const verifyUrl =
    overrideVerifyUrl ||
    String(settings.recaptchaVerifyUrl || '').trim() ||
    DEFAULT_RECAPTCHA_VERIFY_URL;
  const overrideProxyUrl = overrides.proxyUrl !== undefined ? String(overrides.proxyUrl).trim() : '';
  const proxyUrl = overrideProxyUrl || String(settings.recaptchaProxyUrl || '').trim();
  const scriptUrl =
    overrides.scriptUrl !== undefined
      ? String(overrides.scriptUrl).trim()
      : String(settings.recaptchaScriptUrl || '').trim() || DEFAULT_RECAPTCHA_SCRIPT_URL;
  return {
    siteKey,
    secretKey,
    verifyUrl,
    proxyUrl,
    scriptUrl: scriptUrl || DEFAULT_RECAPTCHA_SCRIPT_URL
  };
}

function normalizeProxyUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
  try {
    const parsed = new URL(withScheme);
    if (!parsed.hostname) return '';
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed;
  } catch {
    return '';
  }
}

function getWindowsSystemProxy() {
  if (process.platform !== 'win32') return '';
  const now = Date.now();
  if (now < systemProxyCache.expiresAt) return systemProxyCache.value;
  let value = '';
  try {
    const output = execFileSync(
      'reg',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      { encoding: 'utf8', windowsHide: true }
    );
    const enableMatch = output.match(/ProxyEnable\s+REG_DWORD\s+(0x[0-9a-fA-F]+|\d+)/);
    const serverMatch = output.match(/ProxyServer\s+REG_SZ\s+([^\r\n]+)/);
    const enabled = enableMatch
      ? parseInt(enableMatch[1], enableMatch[1].startsWith('0x') ? 16 : 10)
      : 0;
    if (enabled && serverMatch) {
      const raw = serverMatch[1].trim();
      if (raw.includes('=')) {
        const map = {};
        for (const part of raw.split(';')) {
          const index = part.indexOf('=');
          if (index > 0) map[part.slice(0, index).trim().toLowerCase()] = part.slice(index + 1).trim();
        }
        value = map.https || map.http || '';
      } else {
        value = raw;
      }
    }
  } catch {
    value = '';
  }
  systemProxyCache = { value, expiresAt: now + 30000 };
  return value;
}

function isLocalHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.localhost');
}

function shouldBypassProxy(targetUrl, noProxyValue) {
  if (isLocalHost(targetUrl.hostname)) return true;
  const host = targetUrl.hostname.toLowerCase();
  for (const raw of String(noProxyValue || '').split(',')) {
    let entry = raw.trim().toLowerCase();
    if (!entry) continue;
    if (entry === '*') return true;
    if (entry.startsWith('.')) entry = entry.slice(1);
    const entryHost = entry.split(':')[0];
    if (host === entryHost || host.endsWith(`.${entryHost}`)) return true;
  }
  return false;
}

function resolveProxyUrl(targetUrl, configuredProxyUrl = '') {
  const noProxy = process.env.NO_PROXY || process.env.no_proxy || '';
  if (shouldBypassProxy(targetUrl, noProxy)) return '';

  const configured = normalizeProxyUrl(configuredProxyUrl);
  if (configured) return configured;

  const httpProxy =
    process.env.RECAPTCHA_PROXY ||
    process.env.recaptcha_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    process.env.ALL_PROXY ||
    process.env.all_proxy;
  const httpsProxy =
    process.env.RECAPTCHA_PROXY ||
    process.env.recaptcha_proxy ||
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    httpProxy;
  const envProxy = targetUrl.protocol === 'https:' ? httpsProxy : httpProxy;
  if (envProxy) {
    const parsed = normalizeProxyUrl(envProxy);
    if (parsed) return parsed;
  }
  const systemProxy = normalizeProxyUrl(getWindowsSystemProxy());
  return systemProxy || '';
}

function openProxyTunnel(proxy, targetHost, targetPort, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const finish = (error, socket) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (error) reject(error);
      else resolve(socket);
    };
    const headers = { Host: `${targetHost}:${targetPort}` };
    if (proxy.username || proxy.password) {
      const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
      headers['Proxy-Authorization'] = `Basic ${Buffer.from(credentials).toString('base64')}`;
    }
    const req = http.request({
      host: proxy.hostname,
      port: Number(proxy.port) || (proxy.protocol === 'https:' ? 443 : 80),
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers
    });
    timer = setTimeout(() => {
      req.destroy();
      finish(new Error('代理连接超时'));
    }, timeoutMs);
    req.on('connect', (res, socket, head) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        finish(new Error(`代理 CONNECT 失败（HTTP ${res.statusCode}）`));
        return;
      }
      if (head && head.length) socket.unshift(head);
      finish(null, socket);
    });
    req.on('error', (error) => finish(error));
    req.end();
  });
}

function upgradeToTls(socket, targetUrl, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const tlsSocket = tls.connect({
      socket,
      servername: targetUrl.hostname,
      ALPNProtocols: ['http/1.1']
    });
    const finish = (error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (error) {
        tlsSocket.destroy();
        reject(error);
      } else {
        resolve(tlsSocket);
      }
    };
    timer = setTimeout(() => finish(new Error('TLS 连接超时')), timeoutMs);
    tlsSocket.once('secureConnect', () => finish());
    tlsSocket.once('error', (error) => finish(error));
  });
}

function postFormThroughProxy(targetUrl, body, proxyUrl, timeoutMs) {
  return new Promise(async (resolve, reject) => {
    let settled = false;
    let timer = null;
    let connection = null;
    let req = null;
    let agent = null;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        agent?.destroy();
      } catch {
        /* ignore */
      }
      if (error) {
        try {
          req?.destroy();
        } catch {
          /* ignore */
        }
        try {
          connection?.destroy();
        } catch {
          /* ignore */
        }
        reject(error);
      } else {
        resolve(result);
      }
    };

    try {
      const proxy = new URL(proxyUrl);
      const isHttpsTarget = targetUrl.protocol === 'https:';
      const targetPort = Number(targetUrl.port) || (isHttpsTarget ? 443 : 80);
      const socket = await openProxyTunnel(proxy, targetUrl.hostname, targetPort, timeoutMs);
      connection = isHttpsTarget ? await upgradeToTls(socket, targetUrl, timeoutMs) : socket;
      if (settled) return;

      timer = setTimeout(() => finish(new Error('人机验证服务请求超时')), timeoutMs);
      const transport = isHttpsTarget ? https : http;
      const requestHeaders = {
        Host: targetUrl.host,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(body),
        Accept: 'application/json',
        Connection: 'close'
      };
      agent = new transport.Agent({ keepAlive: false });
      agent.createConnection = () => connection;
      req = transport.request(
        {
          protocol: targetUrl.protocol,
          hostname: targetUrl.hostname,
          port: targetPort,
          path: `${targetUrl.pathname}${targetUrl.search}`,
          method: 'POST',
          headers: requestHeaders,
          agent
        },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            data += chunk;
          });
          res.on('end', () => {
            finish(null, { statusCode: res.statusCode || 0, body: data });
          });
          res.on('error', (error) => finish(error));
        }
      );
      req.on('error', (error) => finish(error));
      req.end(body);
    } catch (error) {
      finish(error);
    }
  });
}

async function postFormDirect(targetUrl, body, timeoutMs) {
  const response = await fetch(targetUrl.toString(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json'
    },
    body,
    signal: AbortSignal.timeout(timeoutMs)
  });
  return { statusCode: response.status, body: await response.text() };
}

export async function verifyRecaptchaToken(token, settings = {}, overrides = {}) {
  const value = String(token || '').trim();
  if (!value) return { success: false, error: '请完成人机验证' };
  const config = getRecaptchaConfig(settings, overrides);
  if (!config.secretKey) return { success: false, error: '未配置 reCAPTCHA Secret Key' };

  const body = new URLSearchParams();
  body.append('secret', config.secretKey);
  body.append('response', value);
  if (overrides.remoteip) body.append('remoteip', String(overrides.remoteip));
  const bodyText = body.toString();

  try {
    const targetUrl = new URL(config.verifyUrl);
    if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
      return { success: false, error: '人机验证地址格式无效' };
    }
    const proxy = resolveProxyUrl(targetUrl, config.proxyUrl);
    const response = proxy
      ? await postFormThroughProxy(targetUrl, bodyText, proxy.toString(), REQUEST_TIMEOUT_MS)
      : await postFormDirect(targetUrl, bodyText, REQUEST_TIMEOUT_MS);
    let data = null;
    try {
      data = JSON.parse(response.body);
    } catch {
      data = null;
    }
    if (response.statusCode < 200 || response.statusCode >= 300 || !data) {
      return { success: false, error: `人机验证服务请求失败（HTTP ${response.statusCode}）` };
    }
    if (!data.success) {
      const codes =
        Array.isArray(data['error-codes']) && data['error-codes'].length
          ? `：${data['error-codes'].join(', ')}`
          : '';
      return { success: false, error: `人机验证失败${codes}` };
    }
    return { success: true };
  } catch (error) {
    const cause = error?.cause?.message || error?.cause?.code || '';
    const detail = error?.message || '未知错误';
    const suffix = cause && !detail.includes(cause) ? `（${cause}）` : '';
    return {
      success: false,
      error: `人机验证服务不可用：${detail}${suffix}。请检查服务器网络连接、代理设置或验证接口地址`
    };
  }
}

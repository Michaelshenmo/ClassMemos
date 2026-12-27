import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireAuth } from '../auth.js';

const router = express.Router();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.join(__dirname, '..', '..');
const PACKAGE_FILE = path.join(ROOT_DIR, 'package.json');
const BUILD_INFO_FILE = path.join(ROOT_DIR, 'dist', 'build-info.json');

const GITHUB_REPO = 'Michaelshenmo/ClassMemos';
const GITHUB_URL = `https://github.com/${GITHUB_REPO}`;
const RELEASE_CACHE_MS = 10 * 60 * 1000;
const ERROR_CACHE_MS = 60 * 1000;

let releaseCache = { data: null, fetchedAt: 0, error: null };

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function parseVersion(value) {
  const core = String(value || '')
    .trim()
    .replace(/^v/i, '')
    .split(/[-+]/)[0];
  const parts = core.split('.').map((part) => {
    const num = Number.parseInt(part, 10);
    return Number.isFinite(num) ? num : 0;
  });
  while (parts.length < 3) parts.push(0);
  return parts.slice(0, 3);
}

function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  }
  return 0;
}

async function fetchLatestRelease({ force = false } = {}) {
  const now = Date.now();
  const cacheMs = releaseCache.error ? ERROR_CACHE_MS : RELEASE_CACHE_MS;
  if (!force && releaseCache.fetchedAt && now - releaseCache.fetchedAt < cacheMs) {
    return releaseCache;
  }
  const headers = {
    'User-Agent': 'ClassMemos',
    Accept: 'application/vnd.github+json'
  };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    let res;
    try {
      res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
        headers,
        signal: controller.signal
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) throw new Error(`GitHub API 返回 ${res.status}`);
    const release = await res.json();
    const tag = String(release.tag_name || '');
    const data = {
      tag,
      version: tag.replace(/^v/i, ''),
      name: String(release.name || tag || ''),
      url: String(release.html_url || `${GITHUB_URL}/releases`),
      publishedAt: release.published_at || null,
      body: String(release.body || '').slice(0, 4000)
    };
    releaseCache = { data, fetchedAt: Date.now(), error: null };
  } catch (err) {
    releaseCache = {
      data: releaseCache.data,
      fetchedAt: Date.now(),
      error: err?.name === 'AbortError' ? '检查更新超时' : err?.message || '检查更新失败'
    };
  }
  return releaseCache;
}

router.get('/about', requireAuth, async (req, res) => {
  const pkg = readJson(PACKAGE_FILE) || {};
  const build = readJson(BUILD_INFO_FILE) || {};
  const version = String(pkg.version || build.version || '0.0.0');
  const release = await fetchLatestRelease({ force: req.query?.refresh === '1' });
  const latestRelease = release.data || null;
  const hasUpdate = Boolean(
    latestRelease &&
      latestRelease.version &&
      compareVersions(version, latestRelease.version) < 0
  );
  res.json({
    name: 'ClassMemos',
    githubUrl: GITHUB_URL,
    backend: {
      version,
      buildNumber: String(build.buildNumber || process.env.APP_BUILD_NUMBER || 'dev'),
      builtAt: build.builtAt || null
    },
    latestRelease,
    hasUpdate,
    checkedAt: new Date(release.fetchedAt || Date.now()).toISOString(),
    updateError: release.error || null
  });
});

export default router;

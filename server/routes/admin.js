import express from 'express';
import {
  loadDb,
  saveDb,
  newId,
  safeUser,
  serializeClass,
  dateKeyAt,
  normalizeOffset,
  normalizeBlurType,
  normalizeSn,
  normalizeMac,
  formatMac
} from '../store.js';
import { requireAuth, hashPassword } from '../auth.js';
import {
  PERMISSION_GROUPS,
  PERMISSIONS,
  PERMISSION_MAP,
  ALL_PERMISSION_KEYS,
  DEFAULT_GROUP_ATTRIBUTES,
  isValidPermission,
  sanitizePermissions,
  resolvePermissions,
  effectiveClassIds,
  assignableClassIds,
  canAccessAdmin,
  normalizeWeeklyAiCredits
} from '../permissions.js';
import { AI_DEFAULTS, publicAdminSettings } from '../ai.js';
import {
  DEFAULT_RECAPTCHA_SCRIPT_URL,
  DEFAULT_RECAPTCHA_VERIFY_URL,
  verifyRecaptchaToken
} from '../recaptcha.js';

const router = express.Router();

const USER_PAGE_SIZE = 50;

function requirePermission(check, message) {
  return (req, res, next) => {
    if (!check(req.user)) {
      res.status(403).json({ error: message });
      return;
    }
    next();
  };
}

function permsOf(db, req) {
  return resolvePermissions(db, req.user);
}

function sharesClass(db, actor, target) {
  const mine = new Set(effectiveClassIds(db, actor));
  return effectiveClassIds(db, target).some((id) => mine.has(id));
}

function scopedUsers(db, actor, perms) {
  if (actor.isRoot || perms.has('admin.view_all_users')) return [...db.users];
  const mine = new Set(effectiveClassIds(db, actor));
  return db.users.filter((u) => effectiveClassIds(db, u).some((id) => mine.has(id)));
}

function canEditTarget(db, actor, perms, target) {
  if (!target) return false;
  if (target.isRoot) return Boolean(actor.isRoot) && actor.id === target.id;
  if (actor.isRoot || perms.has('admin.edit_all_users')) return true;
  if (perms.has('admin.edit_class_users') && sharesClass(db, actor, target)) return true;
  return false;
}

function serializeGroup(db, group) {
  let memberCount = db.users.filter((u) => u.groupId === group.id).length;
  if (group.key === 'admin' && db.users.some((u) => u.isRoot)) memberCount += 1;
  const fallbackCredits = group.key === 'admin' ? -1 : 0;
  return {
    id: group.id,
    name: group.name,
    icon: group.icon || 'groups',
    defaultClassIds: Array.isArray(group.defaultClassIds) ? group.defaultClassIds : [],
    attributes: {
      ...DEFAULT_GROUP_ATTRIBUTES,
      ...(group.attributes || {}),
      weeklyAiCredits: normalizeWeeklyAiCredits(group.attributes?.weeklyAiCredits, fallbackCredits)
    },
    permissions: group.locked ? [...ALL_PERMISSION_KEYS] : sanitizePermissions(group.permissions),
    builtin: Boolean(group.builtin),
    locked: Boolean(group.locked),
    key: group.key || null,
    memberCount,
    createdAt: group.createdAt,
    updatedAt: group.updatedAt
  };
}

function normalizeGroupAttributes(raw, weeklyFallback = 0) {
  const attrs = raw || {};
  return {
    hideFromDutyRoster: attrs.hideFromDutyRoster === true,
    requirePasswordForDeviceLogin: attrs.requirePasswordForDeviceLogin === true,
    weeklyAiCredits: normalizeWeeklyAiCredits(attrs.weeklyAiCredits, weeklyFallback)
  };
}

function validClassIds(db, raw) {
  const ids = Array.isArray(raw) ? raw.map(String) : [];
  return [...new Set(ids.filter((id) => db.classes.some((c) => c.id === id)))];
}

function groupName(db, id) {
  const group = db.groups.find((g) => g.id === id);
  return group ? group.name : '';
}

function csvCell(value) {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) return `"${str.replaceAll('"', '""')}"`;
  return str;
}

function usersToCsv(db, actor, perms, users) {
  const isAdmin = actor.isRoot || perms.has('admin.edit_all_users');
  const header = ['学号', '姓名', '密码', '用户组', '班级', '设备SN', '设备Mac', '创建时间'];
  const lines = [header.map(csvCell).join(',')];
  for (const user of users) {
    const classNames = effectiveClassIds(db, user)
      .map((id) => db.classes.find((c) => c.id === id))
      .filter(Boolean)
      .map((c) => c.name)
      .join('|');
    lines.push(
      [
        user.username,
        user.displayName || '',
        '',
        user.isRoot ? '主管理员' : groupName(db, user.groupId),
        classNames,
        isAdmin ? user.deviceSn || '' : '',
        isAdmin ? formatMac(user.deviceMac) : '',
        user.createdAt || ''
      ]
        .map(csvCell)
        .join(',')
    );
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/* -------------------------------- Overview -------------------------------- */

router.get('/admin/overview', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = permsOf(db, req);
  if (!canAccessAdmin(perms)) {
    res.status(403).json({ error: '无权访问管理后台' });
    return;
  }
  const showAllClasses = perms.has('admin.view_classes') || perms.has('admin.edit_all_users');
  const classes = showAllClasses
    ? [...db.classes]
    : db.classes.filter((c) => effectiveClassIds(db, req.user).includes(c.id));

  res.json({
    settings: publicAdminSettings(db.settings),
    classes: classes.map((cls) => serializeClass(cls, db)),
    assignableClassIds: assignableClassIds(db, req.user),
    groups: perms.has('admin.view_class_users') || perms.has('admin.edit_groups_of_all')
      ? db.groups.map((g) => serializeGroup(db, g))
      : [],
    defaultGroupId: db.settings.defaultGroupId || null,
    permissions: [...perms],
    isRoot: Boolean(req.user.isRoot),
    permissionGroups: PERMISSION_GROUPS,
    stats: {
      users: db.users.length,
      groups: db.groups.length,
      classes: db.classes.length,
      memos: db.memos.length,
      history: db.historyMemos.length,
      announcements: db.announcements.length
    }
  });
});

/* -------------------------------- Settings -------------------------------- */

router.put('/admin/settings', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = permsOf(db, req);
  if (!perms.has('admin.edit_settings')) {
    res.status(403).json({ error: '无权修改系统设置' });
    return;
  }
  const body = req.body || {};
  const nextTimezone =
    body.timezoneOffset !== undefined ? normalizeOffset(body.timezoneOffset) : normalizeOffset(db.settings.timezoneOffset);
  db.settings = {
    ...db.settings,
    siteName: String(body.siteName ?? db.settings.siteName).trim() || db.settings.siteName,
    subtitle: String(body.subtitle ?? db.settings.subtitle).trim(),
    blurType:
      body.blurType !== undefined
        ? normalizeBlurType(body.blurType)
        : normalizeBlurType(db.settings.blurType, db.settings.advancedAcrylic === true),
    timezoneOffset: nextTimezone
  };
  db.lastArchiveDate = dateKeyAt(nextTimezone);
  saveDb(db);
  res.json({ ok: true, settings: publicAdminSettings(db.settings) });
});

router.put('/admin/ai-settings', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = permsOf(db, req);
  if (!perms.has('admin.edit_ai_settings')) {
    res.status(403).json({ error: '无权修改 AI 设置' });
    return;
  }
  const body = req.body || {};
  const next = { ...db.settings };
  delete next.aiProvider;
  if (body.enabled !== undefined) next.aiEnabled = body.enabled === true;
  if (body.baseUrl !== undefined) {
    const baseUrl = String(body.baseUrl || '').trim();
    if (baseUrl && !/^https?:\/\//i.test(baseUrl)) {
      res.status(400).json({ error: 'API 地址必须以 http:// 或 https:// 开头' });
      return;
    }
    next.aiBaseUrl = baseUrl.slice(0, 500);
  }
  if (body.model !== undefined) next.aiModel = String(body.model || '').trim().slice(0, 200);
  if (body.maxTokens !== undefined) {
    const maxTokens = Number(body.maxTokens);
    next.aiMaxTokens = Math.min(
      32768,
      Math.max(256, Math.trunc(Number.isFinite(maxTokens) ? maxTokens : 8192))
    );
  }
  if (body.timeoutSeconds !== undefined) {
    const timeout = Number(body.timeoutSeconds);
    next.aiTimeoutSeconds = Math.min(
      180,
      Math.max(10, Math.trunc(Number.isFinite(timeout) ? timeout : 60))
    );
  }
  if (body.clearApiKey === true) {
    next.aiApiKey = '';
  } else if (body.apiKey !== undefined) {
    const key = String(body.apiKey || '').trim();
    if (key) next.aiApiKey = key.slice(0, 2000);
  }
  db.settings = next;
  saveDb(db);
  res.json({ ok: true, settings: publicAdminSettings(db.settings) });
});

router.post('/admin/ai-settings/reset', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = permsOf(db, req);
  if (!perms.has('admin.edit_ai_settings')) {
    res.status(403).json({ error: '无权修改 AI 设置' });
    return;
  }
  const next = { ...db.settings, ...AI_DEFAULTS };
  delete next.aiProvider;
  db.settings = next;
  saveDb(db);
  res.json({ ok: true, settings: publicAdminSettings(db.settings) });
});

router.get('/admin/ai-logs', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = permsOf(db, req);
  if (!perms.has('admin.view_ai_logs')) {
    res.status(403).json({ error: '无权查看 AI 使用记录' });
    return;
  }
  const all = (Array.isArray(db.aiUsage) ? db.aiUsage : [])
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => ({ ...entry }))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  const pageSizeRaw = Number(req.query.pageSize) || 20;
  const pageSize = Math.min(100, Math.max(1, Math.trunc(pageSizeRaw)));
  const total = all.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(totalPages, Math.max(1, Math.trunc(Number(req.query.page) || 1)));
  const start = (page - 1) * pageSize;
  res.json({
    items: all.slice(start, start + pageSize),
    page,
    pageSize,
    total,
    totalPages
  });
});

router.put('/admin/login-settings', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = permsOf(db, req);
  if (!perms.has('admin.edit_login_settings')) {
    res.status(403).json({ error: '无权修改登录设置' });
    return;
  }
  const body = req.body || {};
  if (body.allowPasswordLogin !== undefined) {
    db.settings.allowPasswordLogin = body.allowPasswordLogin === true;
  }
  if (body.allowDeviceLogin !== undefined) {
    db.settings.allowDeviceLogin = body.allowDeviceLogin === true;
  }
  if (body.autoBindDeviceInfo !== undefined) {
    db.settings.autoBindDeviceInfo = body.autoBindDeviceInfo === true;
  }
  saveDb(db);
  res.json({
    ok: true,
    loginSettings: {
      allowPasswordLogin: db.settings.allowPasswordLogin !== false,
      allowDeviceLogin: db.settings.allowDeviceLogin !== false,
      autoBindDeviceInfo: db.settings.autoBindDeviceInfo === true
    }
  });
});

/* ------------------------------ reCAPTCHA settings ------------------------------ */

function captchaAdminSettings(db) {
  const settings = db.settings || {};
  return {
    enabled: settings.captchaLoginEnabled === true,
    siteKey: String(settings.recaptchaSiteKey || '').trim(),
    secretKey: String(settings.recaptchaSecretKey || '').trim(),
    secretKeyConfigured: Boolean(String(settings.recaptchaSecretKey || '').trim()),
    scriptUrl: String(settings.recaptchaScriptUrl || '').trim() || DEFAULT_RECAPTCHA_SCRIPT_URL,
    verifyUrl: String(settings.recaptchaVerifyUrl || '').trim() || DEFAULT_RECAPTCHA_VERIFY_URL,
    proxyUrl: String(settings.recaptchaProxyUrl || '').trim(),
    defaults: {
      scriptUrl: DEFAULT_RECAPTCHA_SCRIPT_URL,
      verifyUrl: DEFAULT_RECAPTCHA_VERIFY_URL
    }
  };
}

function validateOptionalUrl(value, label, { allowBareHttp = false } = {}) {
  const raw = String(value ?? '').trim();
  if (!raw) return { value: '' };
  const candidate = allowBareHttp && !/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? `http://${raw}` : raw;
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol');
    return { value: raw };
  } catch {
    return { error: `${label}格式无效，请使用 http:// 或 https:// 地址` };
  }
}

router.get('/admin/captcha-settings', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = permsOf(db, req);
  if (!perms.has('admin.edit_login_settings')) {
    res.status(403).json({ error: '无权查看验证码设置' });
    return;
  }
  res.json(captchaAdminSettings(db));
});

router.put('/admin/captcha-settings', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = permsOf(db, req);
  if (!perms.has('admin.edit_login_settings')) {
    res.status(403).json({ error: '无权修改验证码设置' });
    return;
  }
  const body = req.body || {};
  const enabled = body.enabled === true;
  const siteKey = String(body.siteKey ?? db.settings.recaptchaSiteKey ?? '').trim();
  let secretKey = String(db.settings.recaptchaSecretKey || '').trim();
  if (body.clearSecretKey === true) {
    secretKey = '';
  } else if (body.secretKey !== undefined) {
    const nextSecret = String(body.secretKey).trim();
    if (nextSecret) secretKey = nextSecret;
  }
  const scriptUrl = validateOptionalUrl(body.scriptUrl ?? db.settings.recaptchaScriptUrl, 'reCAPTCHA 脚本地址');
  if (scriptUrl.error) {
    res.status(400).json({ error: scriptUrl.error });
    return;
  }
  const verifyUrl = validateOptionalUrl(body.verifyUrl ?? db.settings.recaptchaVerifyUrl, 'reCAPTCHA 验证地址');
  if (verifyUrl.error) {
    res.status(400).json({ error: verifyUrl.error });
    return;
  }
  const proxyUrl = validateOptionalUrl(body.proxyUrl ?? db.settings.recaptchaProxyUrl, '验证代理地址', {
    allowBareHttp: true
  });
  if (proxyUrl.error) {
    res.status(400).json({ error: proxyUrl.error });
    return;
  }
  if (enabled && (!siteKey || !secretKey)) {
    res.status(400).json({ error: '启用登录验证码前请填写 reCAPTCHA Site Key 和 Secret Key' });
    return;
  }
  db.settings.captchaLoginEnabled = enabled;
  db.settings.recaptchaSiteKey = siteKey;
  db.settings.recaptchaSecretKey = secretKey;
  db.settings.recaptchaScriptUrl = scriptUrl.value;
  db.settings.recaptchaVerifyUrl = verifyUrl.value;
  db.settings.recaptchaProxyUrl = proxyUrl.value;
  saveDb(db);
  res.json({ ok: true, settings: captchaAdminSettings(db) });
});

router.post('/admin/captcha-verify', requireAuth, async (req, res) => {
  const db = loadDb();
  const perms = permsOf(db, req);
  if (!perms.has('admin.edit_login_settings')) {
    res.status(403).json({ error: '无权测试验证码设置' });
    return;
  }
  const body = req.body || {};
  const verification = await verifyRecaptchaToken(body.token, db.settings, {
    secretKey: body.secretKey,
    verifyUrl: body.verifyUrl,
    proxyUrl: body.proxyUrl
  });
  if (!verification.success) {
    res.status(400).json({ error: verification.error || '人机验证失败' });
    return;
  }
  res.json({ ok: true });
});

/* --------------------------------- Classes -------------------------------- */

router.post('/admin/classes', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = permsOf(db, req);
  if (!perms.has('admin.edit_classes')) {
    res.status(403).json({ error: '无权编辑班级列表' });
    return;
  }
  const body = req.body || {};
  const name = String(body.name || '').trim();
  if (!name) {
    res.status(400).json({ error: '班级名称不能为空' });
    return;
  }
  const cls = {
    id: newId('cls'),
    name,
    grade: String(body.grade || '').trim(),
    description: String(body.description || '').trim(),
    createdAt: new Date().toISOString()
  };
  db.classes.push(cls);
  saveDb(db);
  res.json({ ok: true, class: serializeClass(cls, db) });
});

router.put('/admin/classes/reorder', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = permsOf(db, req);
  if (!perms.has('admin.edit_classes')) {
    res.status(403).json({ error: '无权编辑班级列表' });
    return;
  }
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
  const byId = new Map(db.classes.map((c) => [c.id, c]));
  const ordered = [];
  const seen = new Set();
  for (const id of ids) {
    const cls = byId.get(id);
    if (cls && !seen.has(id)) {
      ordered.push(cls);
      seen.add(id);
    }
  }
  for (const cls of db.classes) {
    if (!seen.has(cls.id)) ordered.push(cls);
  }
  db.classes = ordered;
  saveDb(db);
  res.json({ ok: true });
});

router.put('/admin/classes/:id', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = permsOf(db, req);
  if (!perms.has('admin.edit_classes')) {
    res.status(403).json({ error: '无权编辑班级列表' });
    return;
  }
  const cls = db.classes.find((c) => c.id === req.params.id);
  if (!cls) {
    res.status(404).json({ error: '班级不存在' });
    return;
  }
  const body = req.body || {};
  if (body.name !== undefined) cls.name = String(body.name).trim() || cls.name;
  if (body.grade !== undefined) cls.grade = String(body.grade).trim();
  if (body.description !== undefined) cls.description = String(body.description).trim();
  saveDb(db);
  res.json({ ok: true, class: serializeClass(cls, db) });
});

router.delete('/admin/classes/:id', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = permsOf(db, req);
  if (!perms.has('admin.edit_classes')) {
    res.status(403).json({ error: '无权编辑班级列表' });
    return;
  }
  const index = db.classes.findIndex((c) => c.id === req.params.id);
  if (index === -1) {
    res.status(404).json({ error: '班级不存在' });
    return;
  }
  const classId = req.params.id;
  db.classes.splice(index, 1);
  db.users.forEach((u) => {
    u.classIds = (u.classIds || []).filter((id) => id !== classId);
  });
  db.groups.forEach((g) => {
    g.defaultClassIds = (g.defaultClassIds || []).filter((id) => id !== classId);
  });
  db.memos = db.memos.filter((m) => m.classId !== classId);
  db.historyMemos = db.historyMemos.filter((m) => m.classId !== classId);
  db.announcements = db.announcements.filter((a) => a.classId !== classId);
  saveDb(db);
  res.json({ ok: true });
});

/* --------------------------------- Groups --------------------------------- */

router.get('/admin/groups', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = permsOf(db, req);
  if (!perms.has('admin.edit_groups_of_all')) {
    res.status(403).json({ error: '无权查看用户组' });
    return;
  }
  res.json({
    groups: db.groups.map((g) => serializeGroup(db, g)),
    permissionGroups: PERMISSION_GROUPS,
    defaultGroupId: db.settings.defaultGroupId || null
  });
});

router.post('/admin/groups', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = permsOf(db, req);
  if (!perms.has('admin.edit_groups_of_all')) {
    res.status(403).json({ error: '无权编辑用户组' });
    return;
  }
  const body = req.body || {};
  const name = String(body.name || '').trim().slice(0, 60);
  if (!name) {
    res.status(400).json({ error: '用户组名称不能为空' });
    return;
  }
  if (db.groups.some((g) => g.name === name)) {
    res.status(409).json({ error: '该用户组名称已存在' });
    return;
  }
  const now = new Date().toISOString();
  const group = {
    id: newId('grp'),
    name,
    icon: String(body.icon || 'groups').trim() || 'groups',
    defaultClassIds: validClassIds(db, body.defaultClassIds),
    attributes: normalizeGroupAttributes(body.attributes),
    permissions: sanitizePermissions(body.permissions),
    createdAt: now,
    updatedAt: now
  };
  db.groups.push(group);
  if (!db.settings.defaultGroupId) db.settings.defaultGroupId = group.id;
  saveDb(db);
  res.json({ ok: true, group: serializeGroup(db, group) });
});

router.put('/admin/groups/reorder', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = permsOf(db, req);
  if (!perms.has('admin.edit_groups_of_all')) {
    res.status(403).json({ error: '无权编辑用户组' });
    return;
  }
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
  const byId = new Map(db.groups.map((g) => [g.id, g]));
  const ordered = [];
  const seen = new Set();
  for (const id of ids) {
    const group = byId.get(id);
    if (group && !seen.has(id)) {
      ordered.push(group);
      seen.add(id);
    }
  }
  for (const group of db.groups) {
    if (!seen.has(group.id)) ordered.push(group);
  }
  db.groups = ordered;
  saveDb(db);
  res.json({ ok: true });
});

router.put('/admin/groups/:id', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = permsOf(db, req);
  if (!perms.has('admin.edit_groups_of_all')) {
    res.status(403).json({ error: '无权编辑用户组' });
    return;
  }
  const group = db.groups.find((g) => g.id === req.params.id);
  if (!group) {
    res.status(404).json({ error: '用户组不存在' });
    return;
  }
  const body = req.body || {};
  if (body.name !== undefined) {
    const name = String(body.name).trim().slice(0, 60);
    if (!name) {
      res.status(400).json({ error: '用户组名称不能为空' });
      return;
    }
    if (db.groups.some((g) => g.name === name && g.id !== group.id)) {
      res.status(409).json({ error: '该用户组名称已存在' });
      return;
    }
    group.name = name;
  }
  if (body.icon !== undefined) group.icon = String(body.icon).trim() || group.icon;
  if (body.defaultClassIds !== undefined) group.defaultClassIds = validClassIds(db, body.defaultClassIds);
  if (body.attributes !== undefined) {
    const fallback = normalizeWeeklyAiCredits(
      group.attributes?.weeklyAiCredits,
      group.key === 'admin' ? -1 : 0
    );
    group.attributes = normalizeGroupAttributes(body.attributes, fallback);
  }
  if (group.locked) {
    group.permissions = [...ALL_PERMISSION_KEYS];
  } else if (body.permissions !== undefined) {
    group.permissions = sanitizePermissions(body.permissions);
  }
  group.updatedAt = new Date().toISOString();
  saveDb(db);
  res.json({ ok: true, group: serializeGroup(db, group) });
});

router.delete('/admin/groups/:id', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = permsOf(db, req);
  if (!perms.has('admin.edit_groups_of_all')) {
    res.status(403).json({ error: '无权编辑用户组' });
    return;
  }
  const index = db.groups.findIndex((g) => g.id === req.params.id);
  if (index === -1) {
    res.status(404).json({ error: '用户组不存在' });
    return;
  }
  if (db.groups[index].builtin) {
    res.status(403).json({ error: '内置用户组不能删除' });
    return;
  }
  db.groups.splice(index, 1);
  if (db.settings.defaultGroupId === req.params.id) {
    db.settings.defaultGroupId = db.groups[0]?.id || null;
  }
  db.users.forEach((u) => {
    if (!u.isRoot && u.groupId === req.params.id) u.groupId = db.settings.defaultGroupId;
  });
  saveDb(db);
  res.json({ ok: true });
});

/* ---------------------------------- Users ---------------------------------- */

router.get('/admin/users', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = permsOf(db, req);
  if (!perms.has('admin.view_class_users')) {
    res.status(403).json({ error: '无权查看用户列表' });
    return;
  }

  let users = scopedUsers(db, req.user, perms);

  const search = String(req.query.search || '').trim().toLowerCase();
  if (search) {
    users = users.filter(
      (u) =>
        String(u.username || '').toLowerCase().includes(search) ||
        String(u.displayName || '').toLowerCase().includes(search)
    );
  }
  const groupId = String(req.query.groupId || '').trim();
  if (groupId) users = users.filter((u) => u.groupId === groupId);
  const classId = String(req.query.classId || '').trim();
  if (classId) users = users.filter((u) => effectiveClassIds(db, u).includes(classId));

  users.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));

  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(200, Math.max(1, Number(req.query.pageSize) || USER_PAGE_SIZE));
  const total = users.length;
  const start = (page - 1) * pageSize;
  const items = users.slice(start, start + pageSize).map((u) => safeUser(u, db));

  res.json({
    items,
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize))
  });
});

router.get('/admin/users/export', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = permsOf(db, req);
  if (!perms.has('admin.view_class_users')) {
    res.status(403).json({ error: '无权导出用户' });
    return;
  }
  let users = scopedUsers(db, req.user, perms);
  const search = String(req.query.search || '').trim().toLowerCase();
  if (search) {
    users = users.filter(
      (u) =>
        String(u.username || '').toLowerCase().includes(search) ||
        String(u.displayName || '').toLowerCase().includes(search)
    );
  }
  const groupId = String(req.query.groupId || '').trim();
  if (groupId) users = users.filter((u) => u.groupId === groupId);
  const classId = String(req.query.classId || '').trim();
  if (classId) users = users.filter((u) => effectiveClassIds(db, u).includes(classId));
  users.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));

  const csv = usersToCsv(db, req.user, perms, users);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="users-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(csv);
});

router.post('/admin/users/import', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = permsOf(db, req);
  if (!perms.has('admin.edit_class_users') && !perms.has('admin.edit_all_users')) {
    res.status(403).json({ error: '无权导入用户' });
    return;
  }
  const canAssignGroup = req.user.isRoot || perms.has('admin.edit_groups_of_all');
  const allowedClassIds = new Set(assignableClassIds(db, req.user));
  const groupByName = new Map(db.groups.map((g) => [g.name, g]));
  const rows = Array.isArray(req.body?.users) ? req.body.users : [];
  const result = { created: 0, failed: [] };

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i] || {};
    const line = i + 2;
    const username = String(row.username || '').trim();
    const displayName = String(row.displayName || '').trim();
    const password = String(row.password || '');
    if (!username || !displayName || !password) {
      result.failed.push({ line, reason: '缺少学号、姓名或密码' });
      continue;
    }
    if (username.length < 3) {
      result.failed.push({ line, reason: '学号至少需要 3 个字符' });
      continue;
    }
    if (password.length < 6) {
      result.failed.push({ line, reason: '密码至少需要 6 个字符' });
      continue;
    }
    if (db.users.some((u) => u.username === username)) {
      result.failed.push({ line, reason: '学号已存在' });
      continue;
    }

    let groupId = db.settings.defaultGroupId || null;
    const wantedGroup = String(row.group || '').trim();
    if (wantedGroup) {
      const found = groupByName.get(wantedGroup);
      if (found && canAssignGroup) groupId = found.id;
    }

    const rawClasses = String(row.classes || '')
      .split(/[|、;,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const classIds = [];
    for (const name of rawClasses) {
      const cls = db.classes.find((c) => c.name === name);
      if (cls && allowedClassIds.has(cls.id)) classIds.push(cls.id);
    }

    db.users.push({
      id: newId('usr'),
      username,
      displayName,
      passwordHash: hashPassword(password),
      isRoot: false,
      groupId,
      classIds: [...new Set(classIds)],
      deviceSn: normalizeSn(row.deviceSn),
      deviceMac: normalizeMac(row.deviceMac),
      createdAt: new Date().toISOString()
    });
    result.created += 1;
  }

  saveDb(db);
  res.json(result);
});

router.post('/admin/users', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = permsOf(db, req);
  if (!perms.has('admin.edit_class_users') && !perms.has('admin.edit_all_users')) {
    res.status(403).json({ error: '无权创建用户' });
    return;
  }
  const actor = req.user;
  const body = req.body || {};

  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  const displayName = String(body.displayName || '').trim() || username;

  if (username.length < 3) {
    res.status(400).json({ error: '学号至少需要 3 个字符' });
    return;
  }
  if (password.length < 6) {
    res.status(400).json({ error: '密码至少需要 6 个字符' });
    return;
  }
  if (db.users.some((u) => u.username === username)) {
    res.status(409).json({ error: '学号已存在' });
    return;
  }

  const canAssignGroup = actor.isRoot || perms.has('admin.edit_groups_of_all');
  let groupId = db.settings.defaultGroupId || null;
  if (canAssignGroup && body.groupId) {
    const group = db.groups.find((g) => g.id === body.groupId);
    if (!group) {
      res.status(400).json({ error: '用户组不存在' });
      return;
    }
    groupId = group.id;
  }

  const allowed = new Set(assignableClassIds(db, actor));
  const raw = Array.isArray(body.classIds) ? body.classIds.map(String) : [];
  const classIds = [...new Set(raw.filter((id) => allowed.has(id) && db.classes.some((c) => c.id === id)))];

  const user = {
    id: newId('usr'),
    username,
    displayName,
    passwordHash: hashPassword(password),
    isRoot: false,
    groupId,
    classIds,
    deviceSn: normalizeSn(body.deviceSn),
    deviceMac: normalizeMac(body.deviceMac),
    createdAt: new Date().toISOString()
  };
  db.users.push(user);
  saveDb(db);
  res.json({ ok: true, user: safeUser(user, db) });
});

router.put('/admin/users/:id', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = permsOf(db, req);
  const actor = req.user;
  const target = db.users.find((u) => u.id === req.params.id);
  if (!target) {
    res.status(404).json({ error: '用户不存在' });
    return;
  }
  if (!canEditTarget(db, actor, perms, target)) {
    res.status(403).json({ error: '无权操作该用户' });
    return;
  }

  const body = req.body || {};
  const targetIsRoot = Boolean(target.isRoot);

  if (body.displayName !== undefined) {
    target.displayName = String(body.displayName).trim() || target.displayName;
  }

  if (body.username !== undefined) {
    const username = String(body.username).trim();
    if (username.length < 3) {
      res.status(400).json({ error: '学号至少需要 3 个字符' });
      return;
    }
    if (db.users.some((u) => u.id !== target.id && u.username === username)) {
      res.status(409).json({ error: '学号已存在' });
      return;
    }
    target.username = username;
  }

  if (body.password !== undefined && String(body.password)) {
    const password = String(body.password);
    if (password.length < 6) {
      res.status(400).json({ error: '密码至少需要 6 个字符' });
      return;
    }
    target.passwordHash = hashPassword(password);
  }

  if (body.groupId !== undefined && !targetIsRoot) {
    const canAssignGroup = actor.isRoot || perms.has('admin.edit_groups_of_all');
    if (canAssignGroup) {
      const group = db.groups.find((g) => g.id === body.groupId);
      if (!group) {
        res.status(400).json({ error: '用户组不存在' });
        return;
      }
      target.groupId = group.id;
    }
  }

  if (body.classIds !== undefined) {
    const allowed = new Set(assignableClassIds(db, actor));
    const raw = Array.isArray(body.classIds) ? body.classIds.map(String) : [];
    target.classIds = [...new Set(raw.filter((id) => allowed.has(id) && db.classes.some((c) => c.id === id)))];
    const group = db.groups.find((g) => g.id === target.groupId);
    for (const id of group?.defaultClassIds || []) {
      if (!target.classIds.includes(id) && db.classes.some((c) => c.id === id)) target.classIds.push(id);
    }
  }

  if (actor.isRoot || perms.has('admin.edit_all_users')) {
    if (body.deviceSn !== undefined) target.deviceSn = normalizeSn(body.deviceSn);
    if (body.deviceMac !== undefined) target.deviceMac = normalizeMac(body.deviceMac);
  }

  saveDb(db);
  res.json({ ok: true, user: safeUser(target, db) });
});

router.delete('/admin/users/:id', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = permsOf(db, req);
  const actor = req.user;
  const target = db.users.find((u) => u.id === req.params.id);
  if (!target) {
    res.status(404).json({ error: '用户不存在' });
    return;
  }
  if (target.isRoot) {
    res.status(403).json({ error: '主管理员不能被删除' });
    return;
  }
  if (target.id === actor.id) {
    res.status(400).json({ error: '不能删除当前登录的账号' });
    return;
  }
  if (!canEditTarget(db, actor, perms, target)) {
    res.status(403).json({ error: '无权删除该用户' });
    return;
  }
  db.users = db.users.filter((u) => u.id !== target.id);
  db.oauthGrants = (db.oauthGrants || []).filter((grant) => grant.userId !== target.id);
  saveDb(db);
  res.json({ ok: true });
});

export default router;

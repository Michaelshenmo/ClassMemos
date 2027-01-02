import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  ALL_PERMISSION_KEYS,
  DEFAULT_USER_PERMISSIONS,
  DEFAULT_GROUP_ATTRIBUTES,
  DEFAULT_ADMIN_GROUP_ATTRIBUTES
} from './permissions.js';
import { DEFAULT_RECAPTCHA_SCRIPT_URL } from './recaptcha.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const SERVER_DIR = __dirname;
const dataDirOverride = process.env.CLASSMEMOS_DATA_DIR || process.env.OPENMEMO_DATA_DIR;
export const DATA_DIR = dataDirOverride
  ? path.resolve(dataDirOverride)
  : path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const SECRET_FILE = path.join(DATA_DIR, 'secret.key');

function ensureDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

ensureDirs();

export function newId(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

/** Local date key in YYYY-MM-DD form for a given UTC offset (minutes). */
export function dateKeyAt(offsetMinutes, date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const shifted = new Date(d.getTime() + offsetMinutes * 60000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function normalizeOffset(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 480;
  return Math.max(-720, Math.min(840, Math.round(num)));
}

const BLUR_TYPES = new Set(['solid', 'mica', 'acrylic']);

/** Valid blur modes: solid (default), mica, acrylic. */
export function normalizeBlurType(value, legacyAdvanced = false) {
  const type = String(value ?? '').trim();
  if (BLUR_TYPES.has(type)) return type;
  return legacyAdvanced ? 'acrylic' : 'solid';
}

/* Configured timezone offset in minutes (default UTC+8). Updated on every load. */
let configuredOffset = 480;

export function getTimezoneOffset() {
  return configuredOffset;
}

/** Date key in the configured system timezone. */
export function dateKey(date = new Date()) {
  return dateKeyAt(configuredOffset, date);
}

/** Monday-based week key in the configured system timezone. */
export function weekKeyAt(offsetMinutes, date = new Date()) {
  const shifted = new Date(date.getTime() + offsetMinutes * 60000);
  const day = shifted.getUTCDay();
  const daysSinceMonday = (day + 6) % 7;
  shifted.setUTCDate(shifted.getUTCDate() - daysSinceMonday);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function weekKey(date = new Date()) {
  return weekKeyAt(configuredOffset, date);
}

function defaultDb() {
  return {
    setupComplete: false,
    superAdminId: null,
    settings: {
      siteName: 'ClassMemos',
      subtitle: '每日作业与班级公告',
      blurType: 'solid',
      aiEnabled: false,
      aiBaseUrl: '',
      aiApiKey: '',
      aiModel: '',
      aiMaxTokens: 8192,
      aiTimeoutSeconds: 60,
      timezoneOffset: 480,
      defaultGroupId: null,
      allowPasswordLogin: true,
      allowDeviceLogin: true,
      autoBindDeviceInfo: false,
      captchaLoginEnabled: false,
      recaptchaSiteKey: '',
      recaptchaSecretKey: '',
      recaptchaScriptUrl: '',
      recaptchaVerifyUrl: '',
      recaptchaProxyUrl: '',
      oauthEnabled: false
    },
    classes: [],
    groups: [],
    users: [],
    memos: [],
    historyMemos: [],
    announcements: [],
    dutyPresets: [],
    dutyGroupPresets: [],
    dutyAssignments: [],
    dutyRosters: [],
    dutyAttendance: [],
    dutySettings: [],
    aiUsage: [],
    oauthClients: [],
    oauthGrants: [],
    lastArchiveDate: null,
    createdAt: new Date().toISOString()
  };
}

/**
 * Moves every "current" memo into the history archive and clears the current
 * list whenever the calendar day changes. Runs lazily on load so a server that
 * was offline at midnight still archives on its next request.
 */
function archiveIfNeeded(db) {
  const today = dateKey();
  if (db.lastArchiveDate === today) return false;

  if (!db.lastArchiveDate) {
    db.lastArchiveDate = today;
    return true;
  }

  const archivedAt = new Date().toISOString();
  for (const memo of db.memos || []) {
    db.historyMemos.push({ ...memo, archivedAt });
  }
  db.memos = [];
  db.lastArchiveDate = today;
  return true;
}

export function loadDb() {
  ensureDirs();
  if (!fs.existsSync(DB_FILE)) {
    const db = defaultDb();
    db.lastArchiveDate = dateKey();
    migrateLegacyRoles(db);
    saveDb(db);
    return db;
  }

  let parsed = {};
  try {
    parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch {
    parsed = {};
  }

  const base = defaultDb();
  const parsedSettings = parsed.settings || {};
  const hadBlurType = BLUR_TYPES.has(String(parsedSettings.blurType ?? '').trim());
  const db = {
    ...base,
    ...parsed,
    settings: {
      ...base.settings,
      ...parsedSettings,
      blurType: hadBlurType
        ? parsedSettings.blurType
        : normalizeBlurType(undefined, parsedSettings.advancedAcrylic === true)
    },
    classes: Array.isArray(parsed.classes) ? parsed.classes : [],
    groups: Array.isArray(parsed.groups) ? parsed.groups : [],
    users: Array.isArray(parsed.users) ? parsed.users : [],
    memos: Array.isArray(parsed.memos) ? parsed.memos : [],
    historyMemos: Array.isArray(parsed.historyMemos) ? parsed.historyMemos : [],
    announcements: Array.isArray(parsed.announcements) ? parsed.announcements : [],
    dutyPresets: Array.isArray(parsed.dutyPresets) ? parsed.dutyPresets : [],
    dutyGroupPresets: Array.isArray(parsed.dutyGroupPresets) ? parsed.dutyGroupPresets : [],
    dutyAssignments: Array.isArray(parsed.dutyAssignments) ? parsed.dutyAssignments : [],
    dutyRosters: Array.isArray(parsed.dutyRosters) ? parsed.dutyRosters : [],
    dutyAttendance: Array.isArray(parsed.dutyAttendance) ? parsed.dutyAttendance : [],
    dutySettings: Array.isArray(parsed.dutySettings) ? parsed.dutySettings : [],
    aiUsage: Array.isArray(parsed.aiUsage) ? parsed.aiUsage : [],
    oauthClients: Array.isArray(parsed.oauthClients) ? parsed.oauthClients : [],
    oauthGrants: Array.isArray(parsed.oauthGrants) ? parsed.oauthGrants : []
  };

  configuredOffset = normalizeOffset(db.settings.timezoneOffset);

  const migrated = migrateLegacyRoles(db);
  if (migrated || !hadBlurType) saveDb(db);
  if (archiveIfNeeded(db)) saveDb(db);
  return db;
}

/** Migrates the old fixed-role database to the group-based model. */
function migrateLegacyRoles(db) {
  let changed = false;
  const now = new Date().toISOString();

  // Group attributes: migrate the old "hide from duty roster" permission and
  // ensure every group has a complete attribute object.
  for (const group of db.groups) {
    const rawAttrs = group.attributes || {};
    const hadWeeklyCredits = Object.prototype.hasOwnProperty.call(rawAttrs, 'weeklyAiCredits');
    const before = JSON.stringify(group.attributes || null);
    const isAdminGroup = group.key === 'admin' || group.name === '管理员';
    group.attributes = {
      ...DEFAULT_GROUP_ATTRIBUTES,
      ...rawAttrs,
      weeklyAiCredits: hadWeeklyCredits
        ? rawAttrs.weeklyAiCredits
        : isAdminGroup
          ? -1
          : 0
    };
    if (Array.isArray(group.permissions) && group.permissions.includes('duty.hide_from_roster')) {
      group.attributes.hideFromDutyRoster = true;
      group.permissions = group.permissions.filter((k) => k !== 'duty.hide_from_roster');
    }
    if (JSON.stringify(group.attributes) !== before) changed = true;
  }

  // Ensure the two built-in groups exist.
  let userGroup = db.groups.find((g) => g.key === 'default') || db.groups.find((g) => g.name === '普通用户');
  if (!userGroup) {
    userGroup = {
      id: newId('grp'),
      name: '普通用户',
      icon: 'person',
      defaultClassIds: [],
      permissions: [...DEFAULT_USER_PERMISSIONS],
      attributes: { ...DEFAULT_GROUP_ATTRIBUTES },
      builtin: true,
      key: 'default',
      createdAt: now,
      updatedAt: now
    };
    db.groups.unshift(userGroup);
    changed = true;
  } else {
    if (!userGroup.builtin) {
      userGroup.builtin = true;
      changed = true;
    }
    if (userGroup.key !== 'default') {
      userGroup.key = 'default';
      changed = true;
    }
  }

  let adminGroup = db.groups.find((g) => g.key === 'admin') || db.groups.find((g) => g.name === '管理员');
  if (!adminGroup) {
    adminGroup = {
      id: newId('grp'),
      name: '管理员',
      icon: 'admin_panel_settings',
      defaultClassIds: [],
      permissions: [...ALL_PERMISSION_KEYS],
      attributes: { ...DEFAULT_ADMIN_GROUP_ATTRIBUTES },
      builtin: true,
      locked: true,
      key: 'admin',
      createdAt: now,
      updatedAt: now
    };
    db.groups.push(adminGroup);
    changed = true;
  } else {
    if (!adminGroup.builtin || !adminGroup.locked || adminGroup.key !== 'admin') {
      adminGroup.builtin = true;
      adminGroup.locked = true;
      adminGroup.key = 'admin';
      changed = true;
    }
    const current = sanitizeSet(adminGroup.permissions);
    if (current.length !== ALL_PERMISSION_KEYS.length) {
      adminGroup.permissions = [...ALL_PERMISSION_KEYS];
      changed = true;
    }
  }

  if (!db.settings.defaultGroupId || !db.groups.some((g) => g.id === db.settings.defaultGroupId)) {
    db.settings.defaultGroupId = userGroup.id;
    changed = true;
  }

  for (const user of db.users) {
    if (user.isRoot === undefined) {
      user.isRoot = user.role === 'superadmin';
      changed = true;
    }
    if (user.role !== undefined) {
      delete user.role;
      changed = true;
    }
    if (user.isRoot) {
      if (user.groupId) {
        user.groupId = null;
        changed = true;
      }
      if (user.displayName === '主管理员') {
        user.displayName = '管理员';
        changed = true;
      }
      continue;
    }
    if (!user.groupId || !db.groups.some((g) => g.id === user.groupId)) {
      user.groupId = db.settings.defaultGroupId;
      changed = true;
    }
  }

  // Every memo item needs a stable id so per-user completion records can be
  // attached to it and survive archiving into the history list.
  for (const memo of [...(db.memos || []), ...(db.historyMemos || [])]) {
    if (!memo || typeof memo !== 'object') continue;
    if (!Array.isArray(memo.items)) {
      memo.items = [];
      changed = true;
      continue;
    }
    for (const item of memo.items) {
      if (item && typeof item === 'object' && !item.id) {
        item.id = newId('item');
        changed = true;
      }
    }
  }

  return changed;
}

function sanitizeSet(list) {
  const source = new Set(Array.isArray(list) ? list : []);
  return ALL_PERMISSION_KEYS.filter((key) => source.has(key));
}

export function saveDb(db) {
  ensureDirs();
  const tmp = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, DB_FILE);
}

export function mutate(mutator) {
  const db = loadDb();
  const result = mutator(db);
  saveDb(db);
  return result;
}

let cachedSecret = null;

export function getSecret() {
  if (cachedSecret) return cachedSecret;
  const fromEnv = (process.env.APP_SECRET || '').trim();
  if (fromEnv) {
    cachedSecret = fromEnv;
    return cachedSecret;
  }
  ensureDirs();
  if (fs.existsSync(SECRET_FILE)) {
    cachedSecret = fs.readFileSync(SECRET_FILE, 'utf8').trim();
    return cachedSecret;
  }
  cachedSecret = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(SECRET_FILE, cachedSecret, { mode: 0o600 });
  return cachedSecret;
}

/* ------------------------------- Serializers ------------------------------- */

export function safeUser(user, db) {
  if (!user) return null;
  let group;
  let effectiveClassIds = [];
  if (user.isRoot) {
    const adminGroup = db ? (db.groups || []).find((g) => g.key === 'admin') : null;
    group = {
      id: adminGroup ? adminGroup.id : null,
      name: '管理员',
      icon: (adminGroup && adminGroup.icon) || 'admin_panel_settings'
    };
    effectiveClassIds = db ? db.classes.map((c) => c.id) : [];
  } else {
    const found = db ? (db.groups || []).find((g) => g.id === user.groupId) : null;
    group = found
      ? { id: found.id, name: found.name, icon: found.icon || 'person' }
      : { id: null, name: '未分组', icon: 'person' };
    effectiveClassIds = [
      ...new Set([...(user.classIds || []), ...((found && found.defaultClassIds) || [])])
    ];
  }
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName || user.username,
    isRoot: Boolean(user.isRoot),
    groupId: user.groupId || null,
    group,
    classIds: Array.isArray(user.classIds) ? user.classIds : [],
    effectiveClassIds,
    deviceSn: user.deviceSn || '',
    deviceMac: user.deviceMac || '',
    createdAt: user.createdAt
  };
}

export function publicSettings(settings) {
  return {
    siteName: settings.siteName,
    subtitle: settings.subtitle,
    blurType: normalizeBlurType(settings.blurType, settings.advancedAcrylic === true),
    aiEnabled: settings.aiEnabled === true,
    timezoneOffset: normalizeOffset(settings.timezoneOffset),
    allowPasswordLogin: settings.allowPasswordLogin !== false,
    allowDeviceLogin: settings.allowDeviceLogin !== false,
    autoBindDeviceInfo: settings.autoBindDeviceInfo === true,
    captcha: {
      loginEnabled: settings.captchaLoginEnabled === true,
      siteKey: String(settings.recaptchaSiteKey || '').trim(),
      scriptUrl:
        String(settings.recaptchaScriptUrl || '').trim() || DEFAULT_RECAPTCHA_SCRIPT_URL
    },
    oauthEnabled: settings.oauthEnabled === true
  };
}

/** Uppercase, whitespace-free device serial number. */
export function normalizeSn(value) {
  return String(value ?? '').trim().replace(/\s+/g, '').toUpperCase();
}

/** Uppercase MAC without separators. */
export function normalizeMac(value) {
  return String(value ?? '')
    .trim()
    .replace(/[\s:.-]/g, '')
    .toUpperCase();
}

/** Display a MAC as AA:BB:CC:DD:EE:FF when it is a 12-digit MAC. */
export function formatMac(value) {
  const mac = normalizeMac(value);
  if (!/^[0-9A-F]{12}$/.test(mac)) return String(value ?? '').trim();
  return mac.match(/../g).join(':');
}

/** Treat empty and all-zero codes as "not set". */
export function isBlankDeviceCode(value) {
  const v = String(value ?? '').trim();
  return !v || /^0+$/.test(v.replace(/[\s:.-]/g, ''));
}

export function serializeClass(cls, db) {
  const memberCount = (db.users || []).filter((u) => {
    if (u.isRoot) return false;
    const group = (db.groups || []).find((g) => g.id === u.groupId);
    const ids = new Set([...(u.classIds || []), ...((group && group.defaultClassIds) || [])]);
    return ids.has(cls.id);
  }).length;
  return {
    id: cls.id,
    name: cls.name,
    grade: cls.grade || '',
    description: cls.description || '',
    memberCount,
    createdAt: cls.createdAt
  };
}

export function serializeMemo(memo) {
  if (!memo) return null;
  return {
    id: memo.id,
    classId: memo.classId,
    date: memo.date,
    items: Array.isArray(memo.items) ? memo.items : [],
    note: memo.note || '',
    authorId: memo.authorId || null,
    authorName: memo.authorName || '',
    createdAt: memo.createdAt,
    updatedAt: memo.updatedAt,
    archivedAt: memo.archivedAt || null
  };
}

export function serializeAnnouncement(item, viewerId) {
  const readBy = Array.isArray(item.readBy) ? item.readBy : [];
  return {
    id: item.id,
    classId: item.classId,
    batchId: item.batchId || null,
    title: item.title,
    content: item.content,
    important: Boolean(item.important),
    markdown: Boolean(item.markdown),
    read: viewerId ? readBy.includes(viewerId) : false,
    authorId: item.authorId || null,
    authorName: item.authorName || '',
    createdAt: item.createdAt,
    updatedAt: item.updatedAt
  };
}

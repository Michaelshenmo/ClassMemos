import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const SERVER_DIR = __dirname;
export const DATA_DIR = path.join(__dirname, 'data');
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

/* Configured timezone offset in minutes (default UTC+8). Updated on every load. */
let configuredOffset = 480;

export function getTimezoneOffset() {
  return configuredOffset;
}

/** Date key in the configured system timezone. */
export function dateKey(date = new Date()) {
  return dateKeyAt(configuredOffset, date);
}

function defaultDb() {
  return {
    setupComplete: false,
    superAdminId: null,
    settings: {
      siteName: '班级备忘录',
      subtitle: '每日作业与班级公告',
      footer: 'Powered by Msyark Studio',
      timezoneOffset: 480
    },
    classes: [],
    users: [],
    memos: [],
    historyMemos: [],
    announcements: [],
    dutyPresets: [],
    dutyAssignments: [],
    dutyRosters: [],
    dutyAttendance: [],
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
  const db = {
    ...base,
    ...parsed,
    settings: { ...base.settings, ...(parsed.settings || {}) },
    classes: Array.isArray(parsed.classes) ? parsed.classes : [],
    users: Array.isArray(parsed.users) ? parsed.users : [],
    memos: Array.isArray(parsed.memos) ? parsed.memos : [],
    historyMemos: Array.isArray(parsed.historyMemos) ? parsed.historyMemos : [],
    announcements: Array.isArray(parsed.announcements) ? parsed.announcements : [],
    dutyPresets: Array.isArray(parsed.dutyPresets) ? parsed.dutyPresets : [],
    dutyAssignments: Array.isArray(parsed.dutyAssignments) ? parsed.dutyAssignments : [],
    dutyRosters: Array.isArray(parsed.dutyRosters) ? parsed.dutyRosters : [],
    dutyAttendance: Array.isArray(parsed.dutyAttendance) ? parsed.dutyAttendance : []
  };

  configuredOffset = normalizeOffset(db.settings.timezoneOffset);

  if (archiveIfNeeded(db)) saveDb(db);
  return db;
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

export function safeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName || user.username,
    role: user.role,
    classIds: Array.isArray(user.classIds) ? user.classIds : [],
    deviceSn: user.deviceSn || '',
    deviceMac: user.deviceMac || '',
    createdAt: user.createdAt
  };
}

export function publicSettings(settings) {
  return {
    siteName: settings.siteName,
    subtitle: settings.subtitle,
    footer: settings.footer,
    timezoneOffset: normalizeOffset(settings.timezoneOffset)
  };
}

export function serializeClass(cls, db) {
  const memberCount = (db.users || []).filter((u) => (u.classIds || []).includes(cls.id)).length;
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
    title: item.title,
    content: item.content,
    important: Boolean(item.important),
    read: viewerId ? readBy.includes(viewerId) : false,
    authorId: item.authorId || null,
    authorName: item.authorName || '',
    createdAt: item.createdAt,
    updatedAt: item.updatedAt
  };
}

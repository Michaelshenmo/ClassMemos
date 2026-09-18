import express from 'express';
import {
  loadDb,
  saveDb,
  newId,
  dateKey,
  serializeClass,
  serializeMemo,
  serializeAnnouncement
} from '../store.js';
import { requireAuth } from '../auth.js';
import {
  canAccessClass,
  accessibleClasses,
  canEditMemo,
  canManageAnnouncements,
  isAtLeast
} from '../permissions.js';

const router = express.Router();

const MAX_ITEMS = 50;
const MAX_TEXT = 2000;

function normalizeItems(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, MAX_ITEMS)
    .map((item) => ({
      id: item && item.id ? String(item.id) : newId('item'),
      subject: String((item && item.subject) || '').trim().slice(0, 120),
      content: String((item && item.content) || '').trim().slice(0, MAX_TEXT)
    }))
    .filter((item) => item.subject || item.content);
}

function findClass(db, classId) {
  return db.classes.find((cls) => cls.id === classId) || null;
}

function guardClass(req, res) {
  const db = loadDb();
  const cls = findClass(db, req.params.classId);
  if (!cls) {
    res.status(404).json({ error: '班级不存在' });
    return null;
  }
  if (!canAccessClass(req.user, cls.id)) {
    res.status(403).json({ error: '无权访问该班级' });
    return null;
  }
  return { db, cls };
}

/* --------------------------------- Classes --------------------------------- */

router.get('/classes', requireAuth, (req, res) => {
  const db = loadDb();
  res.json({ classes: accessibleClasses(db, req.user).map((cls) => serializeClass(cls, db)) });
});

/* ------------------------------ Today's memo ------------------------------ */

router.get('/classes/:classId/memo', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  const today = dateKey();
  const memo = ctx.db.memos.find((m) => m.classId === ctx.cls.id && m.date === today) || null;
  res.json({ date: today, memo: serializeMemo(memo) });
});

router.put('/classes/:classId/memo', requireAuth, (req, res) => {
  if (!canEditMemo(req.user)) {
    res.status(403).json({ error: '只有课代表及更高权限可以设置备忘录' });
    return;
  }
  const ctx = guardClass(req, res);
  if (!ctx) return;

  const body = req.body || {};
  const items = normalizeItems(body.items);
  const note = String(body.note || '').trim().slice(0, MAX_TEXT);

  const now = new Date().toISOString();
  const today = dateKey();
  const existing = ctx.db.memos.find((m) => m.classId === ctx.cls.id && m.date === today);

  // An empty memo clears (deletes) today's memo.
  if (!items.length && !note) {
    if (existing) {
      ctx.db.memos = ctx.db.memos.filter((m) => m.id !== existing.id);
      saveDb(ctx.db);
    }
    res.json({ ok: true, memo: null, deleted: Boolean(existing) });
    return;
  }

  let memo = existing;
  if (memo) {
    memo.items = items;
    memo.note = note;
    memo.authorId = req.user.id;
    memo.authorName = req.user.displayName || req.user.username;
    memo.updatedAt = now;
  } else {
    memo = {
      id: newId('memo'),
      classId: ctx.cls.id,
      date: today,
      items,
      note,
      authorId: req.user.id,
      authorName: req.user.displayName || req.user.username,
      createdAt: now,
      updatedAt: now
    };
    ctx.db.memos.push(memo);
  }
  saveDb(ctx.db);
  res.json({ ok: true, memo: serializeMemo(memo) });
});

/* --------------------------------- History --------------------------------- */

router.get('/classes/:classId/history', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;

  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Math.max(5, Number(req.query.pageSize) || 20));
  const from = req.query.from ? String(req.query.from) : '';
  const to = req.query.to ? String(req.query.to) : '';

  let list = ctx.db.historyMemos.filter((m) => m.classId === ctx.cls.id);
  if (from) list = list.filter((m) => m.date >= from);
  if (to) list = list.filter((m) => m.date <= to);
  list = list.sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.archivedAt).localeCompare(String(a.archivedAt)));

  const total = list.length;
  const start = (page - 1) * pageSize;
  const items = list.slice(start, start + pageSize).map(serializeMemo);
  res.json({ items, page, pageSize, total });
});

router.put('/classes/:classId/history/:id', requireAuth, (req, res) => {
  if (!canEditMemo(req.user)) {
    res.status(403).json({ error: '只有课代表及更高权限可以修改历史备忘录' });
    return;
  }
  const ctx = guardClass(req, res);
  if (!ctx) return;

  const memo = ctx.db.historyMemos.find((m) => m.id === req.params.id && m.classId === ctx.cls.id);
  if (!memo) {
    res.status(404).json({ error: '历史备忘录不存在' });
    return;
  }

  const body = req.body || {};
  const items = normalizeItems(body.items);
  const note = String(body.note || '').trim().slice(0, MAX_TEXT);
  if (!items.length && !note) {
    res.status(400).json({ error: '备忘录内容不能为空' });
    return;
  }
  memo.items = items;
  memo.note = note;
  memo.updatedAt = new Date().toISOString();
  memo.editedBy = req.user.id;
  saveDb(ctx.db);
  res.json({ ok: true, memo: serializeMemo(memo) });
});

router.delete('/classes/:classId/history/:id', requireAuth, (req, res) => {
  if (!isAtLeast(req.user, 'admin')) {
    res.status(403).json({ error: '只有管理员及更高权限可以删除历史备忘录' });
    return;
  }
  const ctx = guardClass(req, res);
  if (!ctx) return;
  const index = ctx.db.historyMemos.findIndex((m) => m.id === req.params.id && m.classId === ctx.cls.id);
  if (index === -1) {
    res.status(404).json({ error: '历史备忘录不存在' });
    return;
  }
  ctx.db.historyMemos.splice(index, 1);
  saveDb(ctx.db);
  res.json({ ok: true });
});

/* ------------------------------ Announcements ------------------------------ */

router.get('/classes/:classId/announcements', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  const list = ctx.db.announcements
    .filter((a) => a.classId === ctx.cls.id)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const items = list.map((a) => serializeAnnouncement(a, req.user.id));
  const unreadCount = items.filter((a) => !a.read).length;
  res.json({ items, unreadCount });
});

router.post('/classes/:classId/announcements', requireAuth, (req, res) => {
  if (!canManageAnnouncements(req.user)) {
    res.status(403).json({ error: '只有班干部及更高权限可以发布公告' });
    return;
  }
  const ctx = guardClass(req, res);
  if (!ctx) return;

  const body = req.body || {};
  const title = String(body.title || '').trim().slice(0, 160);
  const content = String(body.content || '').trim().slice(0, MAX_TEXT);
  if (!title || !content) {
    res.status(400).json({ error: '公告标题和内容不能为空' });
    return;
  }
  const now = new Date().toISOString();
  const item = {
    id: newId('ann'),
    classId: ctx.cls.id,
    title,
    content,
    important: Boolean(body.important),
    readBy: [req.user.id],
    authorId: req.user.id,
    authorName: req.user.displayName || req.user.username,
    createdAt: now,
    updatedAt: now
  };
  ctx.db.announcements.push(item);
  saveDb(ctx.db);
  res.json({ ok: true, announcement: serializeAnnouncement(item, req.user.id) });
});

function findAnnouncement(db, id) {
  return db.announcements.find((a) => a.id === id) || null;
}

router.put('/announcements/:id', requireAuth, (req, res) => {
  if (!canManageAnnouncements(req.user)) {
    res.status(403).json({ error: '只有班干部及更高权限可以修改公告' });
    return;
  }
  const db = loadDb();
  const item = findAnnouncement(db, req.params.id);
  if (!item) {
    res.status(404).json({ error: '公告不存在' });
    return;
  }
  if (!canAccessClass(req.user, item.classId)) {
    res.status(403).json({ error: '无权操作该班级' });
    return;
  }
  const body = req.body || {};
  if (body.title !== undefined) item.title = String(body.title).trim().slice(0, 160) || item.title;
  if (body.content !== undefined) item.content = String(body.content).trim().slice(0, MAX_TEXT) || item.content;
  if (body.important !== undefined) item.important = Boolean(body.important);
  item.updatedAt = new Date().toISOString();
  // An edited announcement is treated as brand new: everyone except the editor
  // is marked unread again (important ones will pop up again on next visit).
  item.readBy = [req.user.id];
  saveDb(db);
  res.json({ ok: true, announcement: serializeAnnouncement(item, req.user.id) });
});

router.post('/announcements/:id/read', requireAuth, (req, res) => {
  const db = loadDb();
  const item = findAnnouncement(db, req.params.id);
  if (!item) {
    res.status(404).json({ error: '公告不存在' });
    return;
  }
  if (!canAccessClass(req.user, item.classId)) {
    res.status(403).json({ error: '无权操作该班级' });
    return;
  }
  if (!Array.isArray(item.readBy)) item.readBy = [];
  if (!item.readBy.includes(req.user.id)) {
    item.readBy.push(req.user.id);
    saveDb(db);
  }
  res.json({ ok: true });
});

router.delete('/announcements/:id', requireAuth, (req, res) => {
  if (!canManageAnnouncements(req.user)) {
    res.status(403).json({ error: '只有班干部及更高权限可以删除公告' });
    return;
  }
  const db = loadDb();
  const index = db.announcements.findIndex((a) => a.id === req.params.id);
  if (index === -1) {
    res.status(404).json({ error: '公告不存在' });
    return;
  }
  if (!canAccessClass(req.user, db.announcements[index].classId)) {
    res.status(403).json({ error: '无权操作该班级' });
    return;
  }
  db.announcements.splice(index, 1);
  saveDb(db);
  res.json({ ok: true });
});

export default router;

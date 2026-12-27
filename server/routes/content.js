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
  resolvePermissions
} from '../permissions.js';
import { markAiLogApplied } from '../ai.js';

const router = express.Router();

const MAX_ITEMS = 50;
const MAX_TEXT = 2000;

function permsOf(db, req) {
  return resolvePermissions(db, req.user);
}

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

/* --------------------------- Completion helpers --------------------------- */

function parseContentLines(content) {
  return String(content ?? '')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((raw) => {
      const match = raw.match(/^\s*[#＃]\s*(.*)$/);
      if (match) return { text: match[1], homework: false };
      return { text: raw, homework: true };
    });
}

function completionKey(itemId, lineIndex) {
  return `${itemId}:${lineIndex}`;
}

function validCompletionKeys(memo) {
  const keys = new Set();
  for (const item of (memo && memo.items) || []) {
    if (!item || !item.id) continue;
    parseContentLines(item.content).forEach((line, index) => {
      if (line.homework) keys.add(completionKey(item.id, index));
    });
  }
  return keys;
}

function userCompletionsFor(memo, userId) {
  const raw = memo && memo.completions && memo.completions[userId];
  if (!raw || typeof raw !== 'object') return {};
  const valid = validCompletionKeys(memo);
  const out = {};
  for (const [key, completedAt] of Object.entries(raw)) {
    if (valid.has(key) && typeof completedAt === 'string' && completedAt) out[key] = completedAt;
  }
  return out;
}

function pruneCompletions(memo) {
  if (!memo || !memo.completions || typeof memo.completions !== 'object') return;
  const valid = validCompletionKeys(memo);
  for (const [userId, map] of Object.entries(memo.completions)) {
    if (!map || typeof map !== 'object') {
      delete memo.completions[userId];
      continue;
    }
    for (const key of Object.keys(map)) {
      if (!valid.has(key)) delete map[key];
    }
    if (!Object.keys(map).length) delete memo.completions[userId];
  }
}

function classStudents(db, classId) {
  return (db.users || [])
    .filter((user) => {
      if (!user || user.isRoot) return false;
      const group = (db.groups || []).find((g) => g.id === user.groupId);
      const ids = new Set([...(user.classIds || []), ...((group && group.defaultClassIds) || [])]);
      return ids.has(classId);
    })
    .map((user) => ({
      id: user.id,
      username: user.username,
      displayName: user.displayName || user.username
    }))
    .sort(
      (a, b) =>
        String(a.username).localeCompare(String(b.username), 'zh-CN', { numeric: true }) ||
        String(a.displayName).localeCompare(String(b.displayName), 'zh-CN')
    );
}

function completionPayload(db, classId, memo) {
  const items = (memo.items || [])
    .filter((item) => item && item.id)
    .map((item) => ({
      id: item.id,
      subject: item.subject || '',
      content: item.content || '',
      lines: parseContentLines(item.content).map((line, index) => ({
        index,
        homework: line.homework,
        key: line.homework ? completionKey(item.id, index) : null,
        text: line.text
      }))
    }));
  const students = classStudents(db, classId).map((student) => ({
    ...student,
    completions: userCompletionsFor(memo, student.id)
  }));
  return { memoId: memo.id, date: memo.date, items, students };
}

function guardClass(req, res) {
  const db = loadDb();
  const cls = findClass(db, req.params.classId);
  if (!cls) {
    res.status(404).json({ error: '班级不存在' });
    return null;
  }
  if (!canAccessClass(db, req.user, cls.id)) {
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
  if (!permsOf(ctx.db, req).has('memo.view_today')) {
    res.status(403).json({ error: '无权查看今日备忘录' });
    return;
  }
  const today = dateKey();
  const memo = ctx.db.memos.find((m) => m.classId === ctx.cls.id && m.date === today) || null;
  res.json({
    date: today,
    memo: serializeMemo(memo),
    completions: userCompletionsFor(memo, req.user.id)
  });
});

router.put('/classes/:classId/memo', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  if (!permsOf(ctx.db, req).has('memo.edit_today')) {
    res.status(403).json({ error: '无权编辑今日备忘录' });
    return;
  }

  const body = req.body || {};
  const items = normalizeItems(body.items);
  const note = String(body.note || '').trim().slice(0, MAX_TEXT);
  const aiLogId = body.aiLogId ? String(body.aiLogId) : null;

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
    pruneCompletions(memo);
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
  if (aiLogId) markAiLogApplied(ctx.db, aiLogId, req.user, ctx.cls.id);
  saveDb(ctx.db);
  res.json({ ok: true, memo: serializeMemo(memo) });
});

/* --------------------- Granular today's memo editing --------------------- */

function memoEditContext(req, res) {
  const ctx = guardClass(req, res);
  if (!ctx) return null;
  if (!permsOf(ctx.db, req).has('memo.edit_today')) {
    res.status(403).json({ error: '无权编辑今日备忘录' });
    return null;
  }
  return ctx;
}

function findTodayMemo(db, classId) {
  const today = dateKey();
  return db.memos.find((m) => m.classId === classId && m.date === today) || null;
}

function ensureMemoItemIds(memo) {
  if (!memo) return false;
  let changed = false;
  memo.items = (memo.items || []).map((item) => {
    if (item && item.id) return item;
    changed = true;
    return { ...item, id: newId('item') };
  });
  return changed;
}

function touchMemo(memo, req) {
  memo.authorId = req.user.id;
  memo.authorName = req.user.displayName || req.user.username;
  memo.updatedAt = new Date().toISOString();
}

function createMemo(db, classId, req) {
  const now = new Date().toISOString();
  const memo = {
    id: newId('memo'),
    classId,
    date: dateKey(),
    items: [],
    note: '',
    authorId: req.user.id,
    authorName: req.user.displayName || req.user.username,
    createdAt: now,
    updatedAt: now
  };
  db.memos.push(memo);
  return memo;
}

router.post('/classes/:classId/memo/items', requireAuth, (req, res) => {
  const ctx = memoEditContext(req, res);
  if (!ctx) return;
  const body = req.body || {};
  const subject = String(body.subject || '').trim().slice(0, 120);
  const content = String(body.content || '').trim().slice(0, MAX_TEXT);
  if (!subject && !content) {
    res.status(400).json({ error: '科目和内容不能同时为空' });
    return;
  }
  let memo = findTodayMemo(ctx.db, ctx.cls.id);
  if (!memo) memo = createMemo(ctx.db, ctx.cls.id, req);
  ensureMemoItemIds(memo);
  const item = { id: newId('item'), subject, content };
  memo.items.push(item);
  touchMemo(memo, req);
  saveDb(ctx.db);
  res.json({ ok: true, item, memo: serializeMemo(memo) });
});

router.put('/classes/:classId/memo/items/:itemId', requireAuth, (req, res) => {
  const ctx = memoEditContext(req, res);
  if (!ctx) return;
  const memo = findTodayMemo(ctx.db, ctx.cls.id);
  if (!memo) {
    res.status(404).json({ error: '今日备忘录不存在' });
    return;
  }
  ensureMemoItemIds(memo);
  const item = memo.items.find((it) => it.id === req.params.itemId);
  if (!item) {
    res.status(404).json({ error: '该科目不存在' });
    return;
  }
  const body = req.body || {};
  if (body.subject !== undefined) item.subject = String(body.subject).trim().slice(0, 120);
  if (body.content !== undefined) item.content = String(body.content).trim().slice(0, MAX_TEXT);
  if (!item.subject && !item.content) {
    res.status(400).json({ error: '科目和内容不能同时为空' });
    return;
  }
  pruneCompletions(memo);
  touchMemo(memo, req);
  saveDb(ctx.db);
  res.json({ ok: true, item, memo: serializeMemo(memo) });
});

router.delete('/classes/:classId/memo/items/:itemId', requireAuth, (req, res) => {
  const ctx = memoEditContext(req, res);
  if (!ctx) return;
  const memo = findTodayMemo(ctx.db, ctx.cls.id);
  if (!memo) {
    res.status(404).json({ error: '今日备忘录不存在' });
    return;
  }
  ensureMemoItemIds(memo);
  const index = memo.items.findIndex((it) => it.id === req.params.itemId);
  if (index === -1) {
    res.status(404).json({ error: '该科目不存在' });
    return;
  }
  memo.items.splice(index, 1);
  pruneCompletions(memo);
  if (!memo.items.length && !memo.note) {
    ctx.db.memos = ctx.db.memos.filter((m) => m.id !== memo.id);
    saveDb(ctx.db);
    res.json({ ok: true, memo: null });
    return;
  }
  touchMemo(memo, req);
  saveDb(ctx.db);
  res.json({ ok: true, memo: serializeMemo(memo) });
});

router.put('/classes/:classId/memo/note', requireAuth, (req, res) => {
  const ctx = memoEditContext(req, res);
  if (!ctx) return;
  const note = String(req.body?.note || '').trim().slice(0, MAX_TEXT);
  let memo = findTodayMemo(ctx.db, ctx.cls.id);
  if (!memo) {
    if (!note) {
      res.json({ ok: true, memo: null });
      return;
    }
    memo = createMemo(ctx.db, ctx.cls.id, req);
  }
  ensureMemoItemIds(memo);
  memo.note = note;
  if (!memo.items.length && !note) {
    ctx.db.memos = ctx.db.memos.filter((m) => m.id !== memo.id);
    saveDb(ctx.db);
    res.json({ ok: true, memo: null });
    return;
  }
  touchMemo(memo, req);
  saveDb(ctx.db);
  res.json({ ok: true, memo: serializeMemo(memo) });
});

/* ------------------------- Personal assignment state ------------------------ */

router.put('/classes/:classId/memo/items/:itemId/completion', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  if (!permsOf(ctx.db, req).has('memo.view_today')) {
    res.status(403).json({ error: '无权查看今日备忘录' });
    return;
  }
  const memo = findTodayMemo(ctx.db, ctx.cls.id);
  if (!memo) {
    res.status(404).json({ error: '今日备忘录不存在' });
    return;
  }
  const item = (memo.items || []).find((it) => it && it.id === req.params.itemId);
  if (!item) {
    res.status(404).json({ error: '该科目不存在' });
    return;
  }
  const lineIndex = Number(req.body?.lineIndex);
  const lines = parseContentLines(item.content);
  const line = Number.isInteger(lineIndex) && lineIndex >= 0 ? lines[lineIndex] : null;
  if (!line || !line.homework) {
    res.status(400).json({ error: '作业行不存在' });
    return;
  }
  if (!memo.completions || typeof memo.completions !== 'object') memo.completions = {};
  const userId = req.user.id;
  const key = completionKey(item.id, lineIndex);
  const completed = Boolean(req.body?.completed);
  let completedAt = null;
  if (completed) {
    if (!memo.completions[userId] || typeof memo.completions[userId] !== 'object') {
      memo.completions[userId] = {};
    }
    completedAt = memo.completions[userId][key] || new Date().toISOString();
    memo.completions[userId][key] = completedAt;
  } else if (memo.completions[userId] && typeof memo.completions[userId] === 'object') {
    delete memo.completions[userId][key];
    if (!Object.keys(memo.completions[userId]).length) delete memo.completions[userId];
  }
  saveDb(ctx.db);
  res.json({
    ok: true,
    itemId: item.id,
    lineIndex,
    key,
    completed,
    completedAt: completed ? completedAt : null
  });
});

router.get('/classes/:classId/memo/completions', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  const perms = permsOf(ctx.db, req);
  if (!perms.has('memo.view_completions')) {
    res.status(403).json({ error: '无权查看学生完成情况' });
    return;
  }
  if (!perms.has('memo.view_today')) {
    res.status(403).json({ error: '无权查看今日备忘录' });
    return;
  }
  const memo = findTodayMemo(ctx.db, ctx.cls.id);
  if (!memo) {
    res.status(404).json({ error: '今日备忘录不存在' });
    return;
  }
  res.json(completionPayload(ctx.db, ctx.cls.id, memo));
});

/* --------------------------------- History --------------------------------- */

router.get('/classes/:classId/history', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  if (!permsOf(ctx.db, req).has('memo.view_history')) {
    res.status(403).json({ error: '无权查看历史备忘录' });
    return;
  }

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

router.get('/classes/:classId/history/:id/completions', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  const perms = permsOf(ctx.db, req);
  if (!perms.has('memo.view_history')) {
    res.status(403).json({ error: '无权查看历史备忘录' });
    return;
  }
  if (!perms.has('memo.view_completions')) {
    res.status(403).json({ error: '无权查看学生完成情况' });
    return;
  }
  const memo = ctx.db.historyMemos.find((m) => m.id === req.params.id && m.classId === ctx.cls.id);
  if (!memo) {
    res.status(404).json({ error: '历史备忘录不存在' });
    return;
  }
  res.json(completionPayload(ctx.db, ctx.cls.id, memo));
});

router.put('/classes/:classId/history/:id', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  if (!permsOf(ctx.db, req).has('memo.edit_history')) {
    res.status(403).json({ error: '无权修改历史备忘录' });
    return;
  }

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
  pruneCompletions(memo);
  memo.updatedAt = new Date().toISOString();
  memo.editedBy = req.user.id;
  saveDb(ctx.db);
  res.json({ ok: true, memo: serializeMemo(memo) });
});

router.delete('/classes/:classId/history/:id', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  if (!permsOf(ctx.db, req).has('memo.delete_history')) {
    res.status(403).json({ error: '无权删除历史备忘录' });
    return;
  }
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
  const ctx = guardClass(req, res);
  if (!ctx) return;
  const perms = permsOf(ctx.db, req);
  if (!perms.has('announce.publish')) {
    res.status(403).json({ error: '无权发布公告' });
    return;
  }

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
    important: perms.has('announce.important') ? Boolean(body.important) : false,
    markdown: perms.has('announce.markdown'),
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

/* Publish the same announcement to multiple accessible classes at once. */
router.post('/announcements', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = resolvePermissions(db, req.user);
  if (!perms.has('announce.publish')) {
    res.status(403).json({ error: '无权发布公告' });
    return;
  }

  const body = req.body || {};
  const title = String(body.title || '').trim().slice(0, 160);
  const content = String(body.content || '').trim().slice(0, MAX_TEXT);
  if (!title || !content) {
    res.status(400).json({ error: '公告标题和内容不能为空' });
    return;
  }

  const rawIds = Array.isArray(body.classIds) ? body.classIds.map(String) : [];
  const targets = [...new Set(rawIds)].filter(
    (id) => db.classes.some((c) => c.id === id) && canAccessClass(db, req.user, id)
  );
  if (!targets.length) {
    res.status(400).json({ error: '请选择至少一个班级' });
    return;
  }

  const now = new Date().toISOString();
  const important = perms.has('announce.important') ? Boolean(body.important) : false;
  const markdown = perms.has('announce.markdown');
  const batchId = newId('batch');
  const created = [];
  for (const classId of targets) {
    const item = {
      id: newId('ann'),
      classId,
      batchId,
      title,
      content,
      important,
      markdown,
      readBy: [req.user.id],
      authorId: req.user.id,
      authorName: req.user.displayName || req.user.username,
      createdAt: now,
      updatedAt: now
    };
    db.announcements.push(item);
    created.push(serializeAnnouncement(item, req.user.id));
  }
  saveDb(db);
  res.json({ ok: true, count: created.length, announcements: created });
});

function findAnnouncement(db, id) {
  return db.announcements.find((a) => a.id === id) || null;
}

router.put('/announcements/:id', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = resolvePermissions(db, req.user);
  if (!perms.has('announce.publish')) {
    res.status(403).json({ error: '无权修改班级公告' });
    return;
  }
  const item = findAnnouncement(db, req.params.id);
  if (!item) {
    res.status(404).json({ error: '公告不存在' });
    return;
  }
  if (!canAccessClass(db, req.user, item.classId)) {
    res.status(403).json({ error: '无权操作该班级' });
    return;
  }
  const body = req.body || {};
  if (body.title !== undefined) item.title = String(body.title).trim().slice(0, 160) || item.title;
  if (body.content !== undefined) item.content = String(body.content).trim().slice(0, MAX_TEXT) || item.content;
  if (body.important !== undefined) {
    item.important = perms.has('announce.important') ? Boolean(body.important) : false;
  }
  item.markdown = perms.has('announce.markdown');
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
  if (!canAccessClass(db, req.user, item.classId)) {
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

router.get('/announcements/:id/siblings', requireAuth, (req, res) => {
  const db = loadDb();
  const item = findAnnouncement(db, req.params.id);
  if (!item) {
    res.status(404).json({ error: '公告不存在' });
    return;
  }
  if (!canAccessClass(db, req.user, item.classId)) {
    res.status(403).json({ error: '无权操作该班级' });
    return;
  }
  const siblings = item.batchId
    ? db.announcements.filter((a) => a.batchId === item.batchId)
    : [item];
  res.json({
    batchId: item.batchId || null,
    items: siblings.map((a) => ({
      id: a.id,
      classId: a.classId,
      className: (db.classes.find((c) => c.id === a.classId) || {}).name || ''
    }))
  });
});

router.delete('/announcements/:id', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = resolvePermissions(db, req.user);
  if (!perms.has('announce.publish')) {
    res.status(403).json({ error: '无权删除公告' });
    return;
  }
  const index = db.announcements.findIndex((a) => a.id === req.params.id);
  if (index === -1) {
    res.status(404).json({ error: '公告不存在' });
    return;
  }
  const announcement = db.announcements[index];
  if (!canAccessClass(db, req.user, announcement.classId)) {
    res.status(403).json({ error: '无权操作该班级' });
    return;
  }
  if (announcement.authorId !== req.user.id && !perms.has('announce.delete_others')) {
    res.status(403).json({ error: '无权删除他人发布的公告' });
    return;
  }

  // A batch-published announcement is deleted from every class it was sent to.
  let deleted = 1;
  if (announcement.batchId) {
    const before = db.announcements.length;
    db.announcements = db.announcements.filter((a) => a.batchId !== announcement.batchId);
    deleted = before - db.announcements.length;
  } else {
    db.announcements.splice(index, 1);
  }
  saveDb(db);
  res.json({ ok: true, deleted });
});

export default router;

import express from 'express';
import {
  loadDb,
  saveDb,
  newId,
  safeUser,
  serializeClass,
  dateKeyAt,
  normalizeOffset
} from '../store.js';
import { requireAuth, hashPassword } from '../auth.js';
import {
  ROLE_LABELS,
  isValidRole,
  isAtLeast,
  canManageUser,
  canManageUsers,
  canManageClasses,
  canManageSettings,
  assignableRoles,
  assignableClassIds,
  accessibleClasses
} from '../permissions.js';

const router = express.Router();

const USER_PAGE_SIZE = 50;

const ROLE_BY_LABEL = Object.fromEntries(Object.entries(ROLE_LABELS).map(([key, label]) => [label, key]));

function requirePermission(check, message) {
  return (req, res, next) => {
    if (!check(req.user)) {
      res.status(403).json({ error: message });
      return;
    }
    next();
  };
}

function classIdsForActor(actor, db, rawIds) {
  const allowed = new Set(assignableClassIds(actor, db));
  const ids = Array.isArray(rawIds) ? rawIds.map(String) : [];
  const filtered = ids.filter((id) => allowed.has(id) && db.classes.some((c) => c.id === id));
  return [...new Set(filtered)];
}

/** Users visible to the actor (admin+ see everyone, teachers only their classes). */
function scopeUsers(db, actor) {
  if (isAtLeast(actor, 'admin')) return [...db.users];
  const myClasses = new Set(actor.classIds || []);
  return db.users.filter((u) => (u.classIds || []).some((id) => myClasses.has(id)));
}

function resolveRole(value) {
  const raw = String(value || '').trim();
  if (isValidRole(raw)) return raw;
  if (ROLE_BY_LABEL[raw]) return ROLE_BY_LABEL[raw];
  return '';
}

function csvCell(value) {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) return `"${str.replaceAll('"', '""')}"`;
  return str;
}

function usersToCsv(db, actor, users) {
  const isAdmin = isAtLeast(actor, 'admin');
  const header = ['学号', '姓名', '密码', '权限', '班级', '设备SN', '设备Mac', '创建时间'];
  const lines = [header.map(csvCell).join(',')];
  for (const user of users) {
    const classNames = (user.classIds || [])
      .map((id) => db.classes.find((c) => c.id === id))
      .filter(Boolean)
      .map((c) => c.name)
      .join('|');
    lines.push(
      [
        user.username,
        user.displayName || '',
        '',
        ROLE_LABELS[user.role] || user.role,
        classNames,
        isAdmin ? user.deviceSn || '' : '',
        isAdmin ? user.deviceMac || '' : '',
        user.createdAt || ''
      ]
        .map(csvCell)
        .join(',')
    );
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/* -------------------------------- Overview -------------------------------- */

router.get('/admin/overview', requireAuth, requirePermission(canManageUsers, '无权访问管理后台'), (req, res) => {
  const db = loadDb();
  const classes = accessibleClasses(db, req.user).map((cls) => serializeClass(cls, db));
  res.json({
    settings: db.settings,
    classes,
    roleLabels: ROLE_LABELS,
    assignableRoles: assignableRoles(req.user),
    assignableClassIds: assignableClassIds(req.user, db),
    permissions: {
      canManageUsers: canManageUsers(req.user),
      canManageClasses: canManageClasses(req.user),
      canManageSettings: canManageSettings(req.user)
    },
    stats: {
      users: db.users.length,
      classes: db.classes.length,
      memos: db.memos.length,
      history: db.historyMemos.length,
      announcements: db.announcements.length
    }
  });
});

/* -------------------------------- Settings -------------------------------- */

router.put('/admin/settings', requireAuth, requirePermission(canManageSettings, '只有管理员及更高权限可以修改系统配置'), (req, res) => {
  const db = loadDb();
  const body = req.body || {};
  const nextTimezone =
    body.timezoneOffset !== undefined ? normalizeOffset(body.timezoneOffset) : normalizeOffset(db.settings.timezoneOffset);
  db.settings = {
    ...db.settings,
    siteName: String(body.siteName ?? db.settings.siteName).trim() || db.settings.siteName,
    subtitle: String(body.subtitle ?? db.settings.subtitle).trim(),
    footer: String(body.footer ?? db.settings.footer).trim(),
    timezoneOffset: nextTimezone
  };
  // Recompute the archive marker in the (possibly new) timezone so changing
  // the timezone does not trigger an immediate, surprising archive.
  db.lastArchiveDate = dateKeyAt(nextTimezone);
  saveDb(db);
  res.json({ ok: true, settings: db.settings });
});

/* --------------------------------- Classes -------------------------------- */

router.post('/admin/classes', requireAuth, requirePermission(canManageClasses, '只有管理员及更高权限可以管理班级'), (req, res) => {
  const body = req.body || {};
  const name = String(body.name || '').trim();
  if (!name) {
    res.status(400).json({ error: '班级名称不能为空' });
    return;
  }
  const db = loadDb();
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

router.put('/admin/classes/:id', requireAuth, requirePermission(canManageClasses, '只有管理员及更高权限可以管理班级'), (req, res) => {
  const db = loadDb();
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

router.delete('/admin/classes/:id', requireAuth, requirePermission(canManageClasses, '只有管理员及更高权限可以管理班级'), (req, res) => {
  const db = loadDb();
  const index = db.classes.findIndex((c) => c.id === req.params.id);
  if (index === -1) {
    res.status(404).json({ error: '班级不存在' });
    return;
  }
  db.classes.splice(index, 1);
  db.users.forEach((u) => {
    u.classIds = (u.classIds || []).filter((id) => id !== req.params.id);
  });
  db.memos = db.memos.filter((m) => m.classId !== req.params.id);
  db.historyMemos = db.historyMemos.filter((m) => m.classId !== req.params.id);
  db.announcements = db.announcements.filter((a) => a.classId !== req.params.id);
  saveDb(db);
  res.json({ ok: true });
});

/* ---------------------------------- Users ---------------------------------- */

router.get('/admin/users', requireAuth, requirePermission(canManageUsers, '无权查看用户列表'), (req, res) => {
  const db = loadDb();
  const actor = req.user;

  let users = scopeUsers(db, actor);

  const search = String(req.query.search || '').trim().toLowerCase();
  if (search) {
    users = users.filter(
      (u) =>
        String(u.username || '').toLowerCase().includes(search) ||
        String(u.displayName || '').toLowerCase().includes(search)
    );
  }
  const role = String(req.query.role || '').trim();
  if (role && isValidRole(role)) users = users.filter((u) => u.role === role);
  const classId = String(req.query.classId || '').trim();
  if (classId) users = users.filter((u) => (u.classIds || []).includes(classId));

  users.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));

  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(200, Math.max(1, Number(req.query.pageSize) || USER_PAGE_SIZE));
  const total = users.length;
  const start = (page - 1) * pageSize;
  const items = users.slice(start, start + pageSize).map(safeUser);

  res.json({
    items,
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    roleLabels: ROLE_LABELS
  });
});

router.get('/admin/users/export', requireAuth, requirePermission(canManageUsers, '无权导出用户'), (req, res) => {
  const db = loadDb();
  const actor = req.user;
  let users = scopeUsers(db, actor);

  const search = String(req.query.search || '').trim().toLowerCase();
  if (search) {
    users = users.filter(
      (u) =>
        String(u.username || '').toLowerCase().includes(search) ||
        String(u.displayName || '').toLowerCase().includes(search)
    );
  }
  const role = String(req.query.role || '').trim();
  if (role && isValidRole(role)) users = users.filter((u) => u.role === role);
  const classId = String(req.query.classId || '').trim();
  if (classId) users = users.filter((u) => (u.classIds || []).includes(classId));
  users.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));

  const csv = usersToCsv(db, actor, users);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="users-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(csv);
});

router.post('/admin/users/import', requireAuth, requirePermission(canManageUsers, '无权导入用户'), (req, res) => {
  const db = loadDb();
  const actor = req.user;
  const rows = Array.isArray(req.body?.users) ? req.body.users : [];
  const isAdmin = isAtLeast(actor, 'admin');
  const roleAllowed = new Set(assignableRoles(actor));
  const allowedClassIds = new Set(assignableClassIds(actor, db));
  const classByName = new Map(db.classes.map((c) => [c.name, c]));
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

    const role = resolveRole(row.role) || 'user';
    if (!roleAllowed.has(role)) {
      result.failed.push({ line, reason: '无权设置该权限等级' });
      continue;
    }

    let classIds = [];
    const rawClasses = String(row.classes || '')
      .split(/[|、;,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const name of rawClasses) {
      const cls = classByName.get(name);
      if (cls && allowedClassIds.has(cls.id)) classIds.push(cls.id);
    }
    classIds = [...new Set(classIds)];
    if (!isAdmin && classIds.length === 0) {
      result.failed.push({ line, reason: '教师导入的用户需要指定有效班级' });
      continue;
    }

    db.users.push({
      id: newId('usr'),
      username,
      displayName,
      passwordHash: hashPassword(password),
      role,
      classIds,
      deviceSn: isAdmin ? String(row.deviceSn || '').trim() : '',
      deviceMac: isAdmin ? String(row.deviceMac || '').trim() : '',
      createdAt: new Date().toISOString()
    });
    result.created += 1;
  }

  saveDb(db);
  res.json(result);
});

router.post('/admin/users', requireAuth, requirePermission(canManageUsers, '无权创建用户'), (req, res) => {
  const db = loadDb();
  const actor = req.user;
  const body = req.body || {};

  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  const displayName = String(body.displayName || '').trim() || username;
  const role = String(body.role || 'user').trim();

  if (username.length < 3) {
    res.status(400).json({ error: '用户名至少需要 3 个字符' });
    return;
  }
  if (password.length < 6) {
    res.status(400).json({ error: '密码至少需要 6 个字符' });
    return;
  }
  if (db.users.some((u) => u.username === username)) {
    res.status(409).json({ error: '用户名已存在' });
    return;
  }
  if (!assignableRoles(actor).includes(role)) {
    res.status(403).json({ error: '无权设置该权限等级' });
    return;
  }

  const classIds = classIdsForActor(actor, db, body.classIds);
  if (!isAtLeast(actor, 'admin') && classIds.length === 0) {
    res.status(400).json({ error: '教师创建用户时至少需要指定一个所在班级' });
    return;
  }

  const user = {
    id: newId('usr'),
    username,
    displayName,
    passwordHash: hashPassword(password),
    role,
    classIds,
    deviceSn: isAtLeast(actor, 'admin') ? String(body.deviceSn || '').trim() : '',
    deviceMac: isAtLeast(actor, 'admin') ? String(body.deviceMac || '').trim() : '',
    createdAt: new Date().toISOString()
  };
  db.users.push(user);
  saveDb(db);
  res.json({ ok: true, user: safeUser(user) });
});

router.put('/admin/users/:id', requireAuth, requirePermission(canManageUsers, '无权修改用户'), (req, res) => {
  const db = loadDb();
  const actor = req.user;
  const target = db.users.find((u) => u.id === req.params.id);
  if (!target) {
    res.status(404).json({ error: '用户不存在' });
    return;
  }
  if (!canManageUser(actor, target)) {
    res.status(403).json({ error: '无权操作该用户' });
    return;
  }

  const body = req.body || {};
  const targetIsSuper = target.role === 'superadmin';

  if (body.displayName !== undefined) {
    target.displayName = String(body.displayName).trim() || target.displayName;
  }

  if (body.username !== undefined) {
    const username = String(body.username).trim();
    if (username.length < 3) {
      res.status(400).json({ error: '用户名至少需要 3 个字符' });
      return;
    }
    if (db.users.some((u) => u.id !== target.id && u.username === username)) {
      res.status(409).json({ error: '用户名已存在' });
      return;
    }
    target.username = username;
  }

  if (body.role !== undefined && !targetIsSuper) {
    const role = String(body.role).trim();
    if (!assignableRoles(actor).includes(role)) {
      res.status(403).json({ error: '无权设置该权限等级' });
      return;
    }
    target.role = role;
  }

  if (body.password !== undefined && String(body.password)) {
    const password = String(body.password);
    if (password.length < 6) {
      res.status(400).json({ error: '密码至少需要 6 个字符' });
      return;
    }
    target.passwordHash = hashPassword(password);
  }

  if (body.classIds !== undefined) {
    const classIds = classIdsForActor(actor, db, body.classIds);
    if (!isAtLeast(actor, 'admin') && classIds.length === 0) {
      res.status(400).json({ error: '教师管理的用户至少需要保留一个所在班级' });
      return;
    }
    target.classIds = classIds;
  }

  if (isAtLeast(actor, 'admin')) {
    if (body.deviceSn !== undefined) target.deviceSn = String(body.deviceSn).trim();
    if (body.deviceMac !== undefined) target.deviceMac = String(body.deviceMac).trim();
  }

  saveDb(db);
  res.json({ ok: true, user: safeUser(target) });
});

router.delete('/admin/users/:id', requireAuth, requirePermission(canManageClasses, '只有管理员及更高权限可以删除用户'), (req, res) => {
  const db = loadDb();
  const target = db.users.find((u) => u.id === req.params.id);
  if (!target) {
    res.status(404).json({ error: '用户不存在' });
    return;
  }
  if (target.role === 'superadmin') {
    res.status(403).json({ error: '主管理员不能被删除' });
    return;
  }
  if (target.id === req.user.id) {
    res.status(400).json({ error: '不能删除当前登录的账号' });
    return;
  }
  db.users = db.users.filter((u) => u.id !== target.id);
  saveDb(db);
  res.json({ ok: true });
});

export default router;

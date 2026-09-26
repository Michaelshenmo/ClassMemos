import express from 'express';
import {
  loadDb,
  saveDb,
  newId,
  safeUser,
  publicSettings,
  dateKey
} from '../store.js';
import {
  hashPassword,
  verifyPassword,
  createSessionToken,
  setSessionCookie,
  clearSessionCookie,
  getSessionUser,
  requireAuth
} from '../auth.js';
import {
  accessibleClasses,
  assignableRoles,
  canEditMemo,
  canManageAnnouncements,
  canManageUsers,
  canManageClasses,
  canManageSettings
} from '../permissions.js';

const router = express.Router();

router.get('/status', (req, res) => {
  const db = loadDb();
  res.json({
    setupComplete: db.setupComplete,
    settings: publicSettings(db.settings)
  });
});

/* ------------------------------ Initialization ------------------------------ */

router.post('/setup', (req, res) => {
  const db = loadDb();
  if (db.setupComplete) {
    res.status(409).json({ error: '系统已完成初始化' });
    return;
  }

  const body = req.body || {};
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  if (username.length < 3) {
    res.status(400).json({ error: '用户名至少需要 3 个字符' });
    return;
  }
  if (password.length < 6) {
    res.status(400).json({ error: '密码至少需要 6 个字符' });
    return;
  }

  const now = new Date().toISOString();
  const superAdmin = {
    id: newId('usr'),
    username,
    displayName: String(body.displayName || '').trim() || '主管理员',
    passwordHash: hashPassword(password),
    role: 'superadmin',
    classIds: [],
    createdAt: now
  };
  db.users.push(superAdmin);
  db.superAdminId = superAdmin.id;

  const className = String(body.className || '').trim();
  if (className) {
    db.classes.push({
      id: newId('cls'),
      name: className,
      grade: String(body.classGrade || '').trim(),
      description: '',
      createdAt: now
    });
  }

  db.settings = {
    ...db.settings,
    siteName: String(body.siteName || '').trim() || db.settings.siteName,
    subtitle: String(body.subtitle || '').trim() || db.settings.subtitle,
    footer: String(body.footer || '').trim() || db.settings.footer
  };
  db.lastArchiveDate = dateKey();
  db.setupComplete = true;
  saveDb(db);

  setSessionCookie(res, createSessionToken(superAdmin.id));
  res.json({ ok: true, user: safeUser(superAdmin) });
});

/* --------------------------------- Auth --------------------------------- */

router.post('/auth/login', (req, res) => {
  const db = loadDb();
  if (!db.setupComplete) {
    res.status(409).json({ error: '系统尚未初始化' });
    return;
  }
  const body = req.body || {};
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  const user = db.users.find((u) => u.username === username);
  if (!user || !verifyPassword(password, user.passwordHash)) {
    res.status(401).json({ error: '用户名或密码错误' });
    return;
  }
  setSessionCookie(res, createSessionToken(user.id));
  res.json({ ok: true, user: safeUser(user) });
});

router.post('/auth/logout', (req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

router.get('/auth/me', (req, res) => {
  const user = getSessionUser(req);
  if (!user) {
    res.json({ authenticated: false });
    return;
  }
  const db = loadDb();
  res.json({
    authenticated: true,
    user: safeUser(user),
    classes: accessibleClasses(db, user),
    permissions: {
      canEditMemo: canEditMemo(user),
      canManageAnnouncements: canManageAnnouncements(user),
      canManageUsers: canManageUsers(user),
      canManageClasses: canManageClasses(user),
      canManageSettings: canManageSettings(user)
    },
    assignableRoles: assignableRoles(user)
  });
});

router.post('/auth/password', requireAuth, (req, res) => {
  const body = req.body || {};
  const oldPassword = String(body.oldPassword || '');
  const newPassword = String(body.newPassword || '');
  if (!verifyPassword(oldPassword, req.user.passwordHash)) {
    res.status(403).json({ error: '原密码不正确' });
    return;
  }
  if (newPassword.length < 6) {
    res.status(400).json({ error: '新密码至少需要 6 个字符' });
    return;
  }
  const db = loadDb();
  const user = db.users.find((u) => u.id === req.user.id);
  if (!user) {
    res.status(404).json({ error: '用户不存在' });
    return;
  }
  user.passwordHash = hashPassword(newPassword);
  saveDb(db);
  res.json({ ok: true });
});

export default router;

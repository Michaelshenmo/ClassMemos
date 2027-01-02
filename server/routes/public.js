import express from 'express';
import {
  loadDb,
  saveDb,
  newId,
  safeUser,
  publicSettings,
  dateKey,
  normalizeSn,
  normalizeMac,
  isBlankDeviceCode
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
  resolvePermissions,
  groupInfo,
  groupAttributes
} from '../permissions.js';
import { getAiStatus } from '../ai.js';
import { isCaptchaLoginEnabled, verifyRecaptchaToken } from '../recaptcha.js';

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
    displayName: String(body.displayName || '').trim() || '管理员',
    passwordHash: hashPassword(password),
    isRoot: true,
    groupId: null,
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
    subtitle: String(body.subtitle || '').trim() || db.settings.subtitle
  };
  db.lastArchiveDate = dateKey();
  db.setupComplete = true;
  saveDb(db);

  setSessionCookie(res, createSessionToken(superAdmin.id));
  res.json({ ok: true, user: safeUser(superAdmin, db) });
});

/* --------------------------------- Auth --------------------------------- */

function resolveDeviceUser(db, { username, deviceSn, deviceMac, password = '', bind = false }) {
  if (db.settings.allowDeviceLogin === false) {
    return {
      error: {
        status: 403,
        code: 'device_login_disabled',
        message: '设备认证已关闭，请联系管理员'
      }
    };
  }
  const sn = normalizeSn(deviceSn);
  if (!sn || isBlankDeviceCode(sn)) {
    return { error: { status: 401, code: 'device_mismatch', message: '设备 SN 无效' } };
  }
  const mac = normalizeMac(deviceMac);
  const validMac = mac && !isBlankDeviceCode(mac) ? mac : '';

  const needsPassword = (user) => groupAttributes(db, user).requirePasswordForDeviceLogin;
  const checkPassword = (user) => {
    if (!bind || !needsPassword(user)) return null;
    if (!verifyPassword(password, user.passwordHash)) {
      return {
        error: { status: 401, code: 'invalid_credentials', message: '该用户组需要验证登录密码' },
        user,
        requiresPassword: true
      };
    }
    return null;
  };

  if (db.settings.autoBindDeviceInfo === true) {
    const bySn = db.users.find((u) => normalizeSn(u.deviceSn) === sn);
    if (bySn) {
      const pwError = checkPassword(bySn);
      if (pwError) return pwError;
      if (bind) {
        const current = normalizeMac(bySn.deviceMac);
        if (!current || isBlankDeviceCode(current)) {
          bySn.deviceMac = validMac;
          saveDb(db);
        }
      }
      return { user: bySn, autoBound: false, requiresPassword: needsPassword(bySn) };
    }
    if (!username) {
      return {
        error: { status: 404, code: 'student_not_found', message: '未找到对应用户，请输入学号' }
      };
    }
    const byNo = db.users.find((u) => u.username === username);
    if (!byNo) {
      return { error: { status: 404, code: 'student_not_found', message: '未找到对应用户' } };
    }
    if (!isBlankDeviceCode(byNo.deviceSn)) {
      return {
        error: { status: 401, code: 'device_mismatch', message: '该用户已绑定其他设备' },
        user: byNo
      };
    }
    const pwError = checkPassword(byNo);
    if (pwError) return pwError;
    if (bind) {
      byNo.deviceSn = sn;
      byNo.deviceMac = validMac;
      saveDb(db);
    }
    return { user: byNo, autoBound: bind, requiresPassword: needsPassword(byNo) };
  }

  if (!username) {
    return { error: { status: 401, code: 'student_not_found', message: '请输入学号' } };
  }
  const user = db.users.find((u) => u.username === username);
  if (!user) {
    return { error: { status: 404, code: 'student_not_found', message: '未找到对应用户' } };
  }
  const boundSn = normalizeSn(user.deviceSn);
  if (isBlankDeviceCode(boundSn) || boundSn !== sn) {
    return {
      error: { status: 401, code: 'device_mismatch', message: '设备信息与登记不一致' },
      user
    };
  }
  const pwError = checkPassword(user);
  if (pwError) return pwError;
  return { user, autoBound: false, requiresPassword: needsPassword(user) };
}

router.post('/auth/login', async (req, res) => {
  const db = loadDb();
  if (!db.setupComplete) {
    res.status(409).json({ error: '系统尚未初始化' });
    return;
  }
  const body = req.body || {};
  const username = String(body.username || body.studentid || body.studentNo || '').trim();
  const password = String(body.password || '');
  const deviceSnRaw = String(body.deviceSn || body.sn || '').trim();
  const deviceMacRaw = String(body.deviceMac || body.mac || '').trim();

  const loginAs = (user) => {
    setSessionCookie(res, createSessionToken(user.id));
    res.json({ ok: true, user: safeUser(user, db) });
  };

  if (deviceSnRaw || deviceMacRaw) {
    const result = resolveDeviceUser(db, {
      username,
      deviceSn: deviceSnRaw,
      deviceMac: deviceMacRaw,
      password,
      bind: true
    });
    if (result.error) {
      res.status(result.error.status || 401).json({ error: result.error.message });
      return;
    }
    loginAs(result.user);
    return;
  }

  if (isCaptchaLoginEnabled(db.settings)) {
    const verification = await verifyRecaptchaToken(body.captchaToken, db.settings, {
      remoteip: req.ip
    });
    if (!verification.success) {
      res.status(400).json({ error: verification.error || '人机验证失败' });
      return;
    }
  }

  const user = db.users.find((u) => u.username === username);
  if (!user || !verifyPassword(password, user.passwordHash)) {
    res.status(401).json({ error: '用户名或密码错误' });
    return;
  }
  if (db.settings.allowPasswordLogin === false && !user.isRoot) {
    res.status(403).json({ error: '当前未开放密码登录，请使用设备登录' });
    return;
  }
  loginAs(user);
});

/** Preview a device-login request without establishing a session or binding. */
router.get('/auth/device/preview', (req, res) => {
  const db = loadDb();
  if (!db.setupComplete) {
    res.status(409).json({ error: '系统尚未初始化' });
    return;
  }
  const requestId = newId('req');
  const username = String(req.query.studentid || req.query.studentNo || '').trim();
  const deviceSn = String(req.query.sn || '').trim();
  const deviceMac = String(req.query.mac || '').trim();
  const result = resolveDeviceUser(db, { username, deviceSn, deviceMac, bind: false });
  if (result.error) {
    const body = {
      error: result.error.message,
      code: result.error.code || 'device_mismatch',
      requestId
    };
    const knownUser = result.user || result.error.user;
    if (knownUser) {
      body.student = {
        studentNo: knownUser.username,
        name: knownUser.displayName || knownUser.username,
        classes: accessibleClasses(db, knownUser).map((c) => c.name)
      };
    }
    res.status(result.error.status || 401).json(body);
    return;
  }
  const user = result.user;
  res.json({
    requestId,
    user: {
      username: user.username,
      name: user.displayName || user.username,
      classes: accessibleClasses(db, user).map((c) => c.name)
    },
    requirePassword: result.requiresPassword === true
  });
});

/** One-click device login for query-based device links. */
router.post('/auth/device/query-login', (req, res) => {
  const db = loadDb();
  if (!db.setupComplete) {
    res.status(409).json({ error: '系统尚未初始化' });
    return;
  }
  const body = req.body || {};
  const username = String(body.studentid || body.studentNo || '').trim();
  const deviceSn = String(body.sn || body.deviceSn || '').trim();
  const deviceMac = String(body.mac || body.deviceMac || '').trim();
  const password = String(body.password || '');
  const result = resolveDeviceUser(db, { username, deviceSn, deviceMac, password, bind: true });
  if (result.error) {
    res.status(result.error.status || 401).json({ error: result.error.message });
    return;
  }
  const user = result.user;
  setSessionCookie(res, createSessionToken(user.id));
  res.json({ ok: true, user: safeUser(user, db) });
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
    user: safeUser(user, db),
    classes: accessibleClasses(db, user),
    permissions: [...resolvePermissions(db, user)],
    isRoot: Boolean(user.isRoot),
    group: groupInfo(db, user),
    ai: getAiStatus(db, user)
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

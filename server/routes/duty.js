import express from 'express';
import crypto from 'node:crypto';
import ExcelJS from 'exceljs';
import { loadDb, saveDb, newId, dateKey, getSecret, getTimezoneOffset } from '../store.js';
import { requireAuth, verifyPassword, hashPassword } from '../auth.js';
import { canAccessClass, resolvePermissions, effectiveClassIds, hiddenFromDuty } from '../permissions.js';

const router = express.Router();

const VERIFY_MODES = new Set(['none', 'dynamic', 'login', 'custom']);
const CODE_WINDOW_MS = 30 * 1000;

function guardClass(req, res) {
  const db = loadDb();
  const cls = db.classes.find((c) => c.id === req.params.classId);
  if (!cls) {
    res.status(404).json({ error: '班级不存在' });
    return null;
  }
  if (!canAccessClass(db, req.user, cls.id)) {
    res.status(403).json({ error: '无权访问该班级' });
    return null;
  }
  return { db, cls, perms: resolvePermissions(db, req.user) };
}

function requireDutyPermission(ctx, res, key, message) {
  if (!ctx.perms.has(key)) {
    res.status(403).json({ error: message });
    return false;
  }
  return true;
}

function normalizeDate(value) {
  const raw = String(value || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  return dateKey();
}

function classMembers(db, classId) {
  return db.users
    .filter((u) => !u.isRoot && effectiveClassIds(db, u).includes(classId) && !hiddenFromDuty(db, u))
    .sort((a, b) => String(a.username).localeCompare(String(b.username)));
}

function userName(user) {
  return user ? user.displayName || user.username : '';
}

function presetsOf(db, classId) {
  return db.dutyPresets
    .filter((p) => p.classId === classId)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.createdAt).localeCompare(String(b.createdAt)));
}

function groupsOf(db, classId) {
  return db.dutyGroupPresets
    .filter((g) => g.classId === classId)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.createdAt).localeCompare(String(b.createdAt)));
}

function normalizeStudents(db, classId, raw) {
  const memberIds = new Set(classMembers(db, classId).map((u) => u.id));
  const presetIds = new Set(presetsOf(db, classId).map((p) => p.id));
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(raw) ? raw : []) {
    const studentId = String(item?.studentId || '');
    if (!memberIds.has(studentId) || seen.has(studentId)) continue;
    seen.add(studentId);
    let taskId = String(item?.taskId || '');
    if (taskId && !presetIds.has(taskId)) taskId = '';
    out.push({ studentId, taskId });
  }
  return out;
}

function getConfig(db, classId) {
  let config = db.dutySettings.find((s) => s.classId === classId);
  if (!config) {
    config = {
      classId,
      verifyMode: 'none',
      customPasswordHash: '',
      restrictTime: false,
      startTime: '08:00',
      endTime: '18:00',
      updatedAt: null
    };
    db.dutySettings.push(config);
  }
  if (!VERIFY_MODES.has(config.verifyMode)) config.verifyMode = 'none';
  if (!config.startTime) config.startTime = '08:00';
  if (!config.endTime) config.endTime = '18:00';
  return config;
}

function serializeConfig(config) {
  return {
    verifyMode: config.verifyMode,
    hasCustomPassword: Boolean(config.customPasswordHash),
    restrictTime: Boolean(config.restrictTime),
    startTime: config.startTime,
    endTime: config.endTime
  };
}

function parseTimeToMinutes(value, fallback) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || '').trim());
  if (!match) return fallback;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  if (!Number.isFinite(minutes) || minutes < 0 || minutes >= 1440) return fallback;
  return minutes;
}

function normalizeTime(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || '').trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function currentMinutes() {
  const shifted = new Date(Date.now() + getTimezoneOffset() * 60000);
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
}

function isWithinWindow(config) {
  if (!config.restrictTime) return true;
  const start = parseTimeToMinutes(config.startTime, 0);
  const end = parseTimeToMinutes(config.endTime, 1440);
  if (start === end) return true;
  const now = currentMinutes();
  if (start < end) return now >= start && now < end;
  return now >= start || now < end;
}

function codeWindow(now = Date.now()) {
  return Math.floor(now / CODE_WINDOW_MS);
}

function dynamicCode(classId, windowIndex) {
  const digest = crypto
    .createHmac('sha256', getSecret())
    .update(`duty-code:${classId}:${windowIndex}`)
    .digest();
  return String(digest.readUInt32BE(0) % 1000000).padStart(6, '0');
}

function isValidDynamicCode(classId, value) {
  const code = String(value || '').trim();
  if (!/^\d{6}$/.test(code)) return false;
  const w = codeWindow();
  return code === dynamicCode(classId, w) || code === dynamicCode(classId, w - 1);
}

function buildMembers(db, classId, students) {
  const users = new Map(db.users.map((u) => [u.id, u]));
  const presets = new Map(presetsOf(db, classId).map((p) => [p.id, p]));
  return (students || [])
    .map((s) => {
      const u = users.get(s.studentId);
      if (!u || hiddenFromDuty(db, u)) return null;
      const preset = presets.get(s.taskId);
      return {
        studentId: s.studentId,
        username: u.username,
        name: userName(u),
        taskId: s.taskId || '',
        taskName: preset ? preset.name : ''
      };
    })
    .filter(Boolean);
}

/**
 * A class has a single persistent duty roster that never auto-rotates or
 * auto-clears — it only changes when someone edits it. Falls back to the most
 * recent legacy per-date assignment for data created before rosters existed.
 */
function getRoster(db, classId) {
  const roster = db.dutyRosters.find((r) => r.classId === classId);
  if (roster) return { ...roster, presetId: roster.presetId || '' };
  const legacy = db.dutyAssignments
    .filter((a) => a.classId === classId)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  if (legacy.length) return { classId, presetId: '', students: legacy[0].students || [], updatedAt: legacy[0].updatedAt || null };
  return { classId, presetId: '', students: [], updatedAt: null };
}

function attendanceOf(db, classId, date) {
  return db.dutyAttendance.filter((a) => a.classId === classId && a.date === date);
}

/* --------------------------------- Presets --------------------------------- */

router.get('/classes/:classId/duty/presets', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  if (!requireDutyPermission(ctx, res, 'duty.view', '无权查看任务预设')) return;
  res.json({ presets: presetsOf(ctx.db, ctx.cls.id).map((p) => ({ id: p.id, name: p.name })) });
});

router.post('/classes/:classId/duty/presets', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  if (!requireDutyPermission(ctx, res, 'duty.edit_task_presets', '无权修改任务预设')) return;
  const name = String(req.body?.name || '').trim().slice(0, 60);
  if (!name) {
    res.status(400).json({ error: '预设名称不能为空' });
    return;
  }
  if (ctx.db.dutyPresets.some((p) => p.classId === ctx.cls.id && p.name === name)) {
    res.status(409).json({ error: '该预设已存在' });
    return;
  }
  const preset = { id: newId('duty'), classId: ctx.cls.id, name, order: presetsOf(ctx.db, ctx.cls.id).length, createdAt: new Date().toISOString() };
  ctx.db.dutyPresets.push(preset);
  saveDb(ctx.db);
  res.json({ ok: true, preset: { id: preset.id, name: preset.name } });
});

router.put('/classes/:classId/duty/presets/reorder', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  if (!requireDutyPermission(ctx, res, 'duty.edit_task_presets', '无权修改任务预设')) return;
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
  const list = ctx.db.dutyPresets.filter((p) => p.classId === ctx.cls.id);
  const byId = new Map(list.map((p) => [p.id, p]));
  let order = 0;
  const seen = new Set();
  for (const id of ids) {
    const preset = byId.get(id);
    if (preset && !seen.has(id)) {
      preset.order = order;
      order += 1;
      seen.add(id);
    }
  }
  for (const preset of list) {
    if (!seen.has(preset.id)) {
      preset.order = order;
      order += 1;
    }
  }
  saveDb(ctx.db);
  res.json({ ok: true });
});

router.delete('/classes/:classId/duty/presets/:id', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  if (!requireDutyPermission(ctx, res, 'duty.edit_task_presets', '无权修改任务预设')) return;
  const index = ctx.db.dutyPresets.findIndex((p) => p.id === req.params.id && p.classId === ctx.cls.id);
  if (index === -1) {
    res.status(404).json({ error: '预设不存在' });
    return;
  }
  ctx.db.dutyPresets.splice(index, 1);
  saveDb(ctx.db);
  res.json({ ok: true });
});

/* ------------------------------ Group presets ------------------------------ */

router.get('/classes/:classId/duty/groups', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  if (!requireDutyPermission(ctx, res, 'duty.view_groups', '无权查看值日组预设')) return;
  res.json({
    groups: groupsOf(ctx.db, ctx.cls.id).map((g) => ({
      id: g.id,
      name: g.name,
      members: buildMembers(ctx.db, ctx.cls.id, g.students),
      updatedAt: g.updatedAt || null
    }))
  });
});

router.post('/classes/:classId/duty/groups', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  if (!requireDutyPermission(ctx, res, 'duty.edit_groups', '无权修改值日组预设')) return;
  const name = String(req.body?.name || '').trim().slice(0, 60);
  if (!name) {
    res.status(400).json({ error: '值日组名称不能为空' });
    return;
  }
  if (groupsOf(ctx.db, ctx.cls.id).some((g) => g.name === name)) {
    res.status(409).json({ error: '该值日组名称已存在' });
    return;
  }
  const students = normalizeStudents(ctx.db, ctx.cls.id, req.body?.students);
  if (!students.length) {
    res.status(400).json({ error: '请至少选择一名成员' });
    return;
  }
  const now = new Date().toISOString();
  const group = {
    id: newId('dutygrp'),
    classId: ctx.cls.id,
    name,
    students,
    order: groupsOf(ctx.db, ctx.cls.id).length,
    createdAt: now,
    updatedAt: now
  };
  ctx.db.dutyGroupPresets.push(group);
  saveDb(ctx.db);
  res.json({ ok: true, group: { id: group.id, name: group.name } });
});

router.put('/classes/:classId/duty/groups/reorder', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  if (!requireDutyPermission(ctx, res, 'duty.edit_groups', '无权修改值日组预设')) return;
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
  const list = groupsOf(ctx.db, ctx.cls.id);
  const byId = new Map(list.map((g) => [g.id, g]));
  let order = 0;
  const seen = new Set();
  for (const id of ids) {
    const group = byId.get(id);
    if (group && !seen.has(id)) {
      group.order = order;
      order += 1;
      seen.add(id);
    }
  }
  for (const group of list) {
    if (!seen.has(group.id)) {
      group.order = order;
      order += 1;
    }
  }
  saveDb(ctx.db);
  res.json({ ok: true });
});

router.put('/classes/:classId/duty/groups/:id', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  if (!requireDutyPermission(ctx, res, 'duty.edit_groups', '无权修改值日组预设')) return;
  const group = ctx.db.dutyGroupPresets.find((g) => g.id === req.params.id && g.classId === ctx.cls.id);
  if (!group) {
    res.status(404).json({ error: '值日组不存在' });
    return;
  }
  const name = String(req.body?.name ?? group.name).trim().slice(0, 60);
  if (!name) {
    res.status(400).json({ error: '值日组名称不能为空' });
    return;
  }
  if (groupsOf(ctx.db, ctx.cls.id).some((g) => g.name === name && g.id !== group.id)) {
    res.status(409).json({ error: '该值日组名称已存在' });
    return;
  }
  const students = normalizeStudents(ctx.db, ctx.cls.id, req.body?.students);
  if (!students.length) {
    res.status(400).json({ error: '请至少选择一名成员' });
    return;
  }
  group.name = name;
  group.students = students;
  group.updatedAt = new Date().toISOString();

  // If the current roster is using this group, keep it in sync.
  const roster = ctx.db.dutyRosters.find((r) => r.classId === ctx.cls.id);
  if (roster && roster.presetId === group.id) {
    roster.students = students.map((s) => ({ ...s }));
    roster.updatedAt = group.updatedAt;
  }
  saveDb(ctx.db);
  res.json({ ok: true, group: { id: group.id, name: group.name } });
});

router.delete('/classes/:classId/duty/groups/:id', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  if (!requireDutyPermission(ctx, res, 'duty.edit_groups', '无权修改值日组预设')) return;
  const index = ctx.db.dutyGroupPresets.findIndex((g) => g.id === req.params.id && g.classId === ctx.cls.id);
  if (index === -1) {
    res.status(404).json({ error: '值日组不存在' });
    return;
  }
  ctx.db.dutyGroupPresets.splice(index, 1);
  const roster = ctx.db.dutyRosters.find((r) => r.classId === ctx.cls.id);
  if (roster && roster.presetId === req.params.id) {
    roster.presetId = '';
    roster.updatedAt = new Date().toISOString();
  }
  saveDb(ctx.db);
  res.json({ ok: true });
});

/* ------------------------------ Assignment ------------------------------ */

router.get('/classes/:classId/duty', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  if (!requireDutyPermission(ctx, res, 'duty.view', '无权查看今日值日生')) return;
  const date = normalizeDate(req.query.date);
  const presets = presetsOf(ctx.db, ctx.cls.id);
  const roster = getRoster(ctx.db, ctx.cls.id);
  const canManage = ctx.perms.has('duty.edit_today');
  const attendance = {};
  for (const entry of attendanceOf(ctx.db, ctx.cls.id, date)) {
    attendance[entry.studentId] = Boolean(entry.qualified);
  }
  const config = getConfig(ctx.db, ctx.cls.id);
  res.json({
    date,
    canManage,
    presetId: roster.presetId || '',
    presets: presets.map((p) => ({ id: p.id, name: p.name })),
    groupPresets: groupsOf(ctx.db, ctx.cls.id).map((g) => ({ id: g.id, name: g.name })),
    members: buildMembers(ctx.db, ctx.cls.id, roster.students),
    attendance,
    config: { ...serializeConfig(config), inTimeWindow: isWithinWindow(config) },
    classStudents: canManage
      ? classMembers(ctx.db, ctx.cls.id).map((u) => ({ id: u.id, username: u.username, name: userName(u) }))
      : []
  });
});

router.put('/classes/:classId/duty', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  if (!requireDutyPermission(ctx, res, 'duty.edit_today', '无权修改今日值日生')) return;

  let presetId = String(req.body?.presetId || '');
  let rawStudents = req.body?.students;
  if (presetId) {
    const group = groupsOf(ctx.db, ctx.cls.id).find((g) => g.id === presetId);
    if (group) {
      rawStudents = group.students;
    } else {
      presetId = '';
    }
  }
  const students = normalizeStudents(ctx.db, ctx.cls.id, rawStudents);

  const now = new Date().toISOString();
  let roster = ctx.db.dutyRosters.find((r) => r.classId === ctx.cls.id);
  if (roster) {
    roster.students = students;
    roster.presetId = presetId;
    roster.updatedAt = now;
  } else {
    roster = { classId: ctx.cls.id, presetId, students, createdAt: now, updatedAt: now };
    ctx.db.dutyRosters.push(roster);
  }
  saveDb(ctx.db);
  res.json({ ok: true, presetId, members: buildMembers(ctx.db, ctx.cls.id, roster.students) });
});

/* ------------------------------- Attendance ------------------------------- */

router.post('/classes/:classId/duty/attendance', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;

  const canSelf = ctx.perms.has('duty.attend_self');
  const canOthers = ctx.perms.has('duty.attend_others');
  if (!canSelf && !canOthers) {
    res.status(403).json({ error: '无权进行考勤' });
    return;
  }

  const config = getConfig(ctx.db, ctx.cls.id);
  if (!isWithinWindow(config)) {
    res.status(403).json({ error: `当前不在允许打卡时段（${config.startTime}–${config.endTime}）` });
    return;
  }

  if (config.verifyMode === 'login') {
    const password = String(req.body?.password || '');
    if (!password || !verifyPassword(password, req.user.passwordHash)) {
      res.status(403).json({ error: '登录密码校验失败' });
      return;
    }
  } else if (config.verifyMode === 'custom') {
    const password = String(req.body?.password || '');
    if (!config.customPasswordHash || !password || !verifyPassword(password, config.customPasswordHash)) {
      res.status(403).json({ error: '统一密码校验失败' });
      return;
    }
  } else if (config.verifyMode === 'dynamic') {
    if (!isValidDynamicCode(ctx.cls.id, req.body?.code)) {
      res.status(403).json({ error: '动态码错误或已过期' });
      return;
    }
  }

  const date = normalizeDate(req.body?.date);
  const roster = getRoster(ctx.db, ctx.cls.id);
  const members = buildMembers(ctx.db, ctx.cls.id, roster.students);
  if (!members.length) {
    res.status(400).json({ error: '今日没有值日生，请先设置值日生' });
    return;
  }
  const memberMap = new Map(members.map((m) => [m.studentId, m]));

  const records = Array.isArray(req.body?.records) ? req.body.records : [];
  const now = new Date().toISOString();
  for (const item of records) {
    const studentId = String(item?.studentId || '');
    const member = memberMap.get(studentId);
    if (!member) continue;
    const isSelf = studentId === req.user.id;
    if (isSelf ? !canSelf : !canOthers) {
      res.status(403).json({ error: isSelf ? '无权为自己考勤' : '无权为他人考勤' });
      return;
    }
    const qualified = Boolean(item?.qualified);
    let entry = ctx.db.dutyAttendance.find(
      (a) => a.classId === ctx.cls.id && a.date === date && a.studentId === studentId
    );
    if (entry) {
      entry.qualified = qualified;
      entry.studentName = member.name;
      entry.username = member.username;
      entry.taskName = member.taskName;
      entry.markedBy = req.user.id;
      entry.markedAt = now;
    } else {
      ctx.db.dutyAttendance.push({
        id: newId('att'),
        classId: ctx.cls.id,
        date,
        studentId,
        username: member.username,
        studentName: member.name,
        taskName: member.taskName,
        qualified,
        markedBy: req.user.id,
        markedAt: now
      });
    }
  }
  saveDb(ctx.db);
  res.json({ ok: true, date });
});

router.get('/classes/:classId/duty/records', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  if (!requireDutyPermission(ctx, res, 'duty.view_records', '无权查看考勤记录')) return;
  const entries = ctx.db.dutyAttendance.filter((a) => a.classId === ctx.cls.id);
  const byDate = new Map();
  for (const entry of entries) {
    if (!byDate.has(entry.date)) byDate.set(entry.date, []);
    byDate.get(entry.date).push({
      id: entry.id,
      date: entry.date,
      studentId: entry.studentId,
      username: entry.username || '',
      studentName: entry.studentName || '',
      taskName: entry.taskName || '',
      qualified: Boolean(entry.qualified),
      markedAt: entry.markedAt || null
    });
  }
  const groups = [...byDate.entries()]
    .sort((a, b) => String(b[0]).localeCompare(String(a[0])))
    .map(([date, list]) => ({
      date,
      entries: list.sort((a, b) => String(a.username).localeCompare(String(b.username)))
    }));
  res.json({ groups });
});

router.put('/classes/:classId/duty/records/:id', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  if (!requireDutyPermission(ctx, res, 'duty.edit_records', '无权修改考勤记录')) return;
  const entry = ctx.db.dutyAttendance.find((a) => a.id === req.params.id && a.classId === ctx.cls.id);
  if (!entry) {
    res.status(404).json({ error: '考勤记录不存在' });
    return;
  }
  if (req.body?.qualified !== undefined) entry.qualified = Boolean(req.body.qualified);
  if (req.body?.taskName !== undefined) entry.taskName = String(req.body.taskName).trim().slice(0, 60);
  entry.markedBy = req.user.id;
  entry.markedAt = new Date().toISOString();
  saveDb(ctx.db);
  res.json({ ok: true });
});

router.delete('/classes/:classId/duty/records/:id', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  if (!requireDutyPermission(ctx, res, 'duty.edit_records', '无权删除考勤记录')) return;
  const index = ctx.db.dutyAttendance.findIndex((a) => a.id === req.params.id && a.classId === ctx.cls.id);
  if (index === -1) {
    res.status(404).json({ error: '考勤记录不存在' });
    return;
  }
  ctx.db.dutyAttendance.splice(index, 1);
  saveDb(ctx.db);
  res.json({ ok: true });
});

/* ---------------------------- Attendance settings ---------------------------- */

router.get('/classes/:classId/duty/settings', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  if (!requireDutyPermission(ctx, res, 'duty.edit_settings', '无权查看考勤设置')) return;
  res.json({ settings: serializeConfig(getConfig(ctx.db, ctx.cls.id)) });
});

router.put('/classes/:classId/duty/settings', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  if (!requireDutyPermission(ctx, res, 'duty.edit_settings', '无权修改考勤设置')) return;
  const config = getConfig(ctx.db, ctx.cls.id);
  const body = req.body || {};

  const mode = String(body.verifyMode ?? config.verifyMode);
  if (!VERIFY_MODES.has(mode)) {
    res.status(400).json({ error: '无效的验证方式' });
    return;
  }

  if (mode === 'custom') {
    const password = String(body.customPassword || '');
    if (password) {
      if (password.length < 6) {
        res.status(400).json({ error: '统一密码至少需要 6 个字符' });
        return;
      }
      config.customPasswordHash = hashPassword(password);
    } else if (!config.customPasswordHash) {
      res.status(400).json({ error: '请设置统一密码' });
      return;
    }
  }

  config.verifyMode = mode;
  if (body.restrictTime !== undefined) config.restrictTime = Boolean(body.restrictTime);
  if (body.startTime !== undefined) {
    const start = normalizeTime(body.startTime);
    if (!start) {
      res.status(400).json({ error: '开始时间格式不正确' });
      return;
    }
    config.startTime = start;
  }
  if (body.endTime !== undefined) {
    const end = normalizeTime(body.endTime);
    if (!end) {
      res.status(400).json({ error: '结束时间格式不正确' });
      return;
    }
    config.endTime = end;
  }
  config.updatedAt = new Date().toISOString();
  saveDb(ctx.db);
  res.json({ ok: true, settings: serializeConfig(config) });
});

router.get('/classes/:classId/duty/code', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  if (!requireDutyPermission(ctx, res, 'duty.view_code', '无权查看动态码')) return;
  const now = Date.now();
  const windowIndex = codeWindow(now);
  res.json({
    code: dynamicCode(ctx.cls.id, windowIndex),
    windowSeconds: CODE_WINDOW_MS / 1000,
    expiresAt: (windowIndex + 1) * CODE_WINDOW_MS,
    serverTime: now
  });
});

/* --------------------------------- Export --------------------------------- */

router.get('/classes/:classId/duty/export', requireAuth, async (req, res, next) => {
  try {
    const ctx = guardClass(req, res);
    if (!ctx) return;
    if (!requireDutyPermission(ctx, res, 'duty.export_records', '无权导出考勤记录')) return;

    const from = req.query.from ? normalizeDate(req.query.from) : '';
    const to = req.query.to ? normalizeDate(req.query.to) : '';

    const students = classMembers(ctx.db, ctx.cls.id);
    const entries = ctx.db.dutyAttendance.filter((a) => {
      if (a.classId !== ctx.cls.id) return false;
      if (from && a.date < from) return false;
      if (to && a.date > to) return false;
      return true;
    });
    const dates = [...new Set(entries.map((e) => e.date))].sort();
    const lookup = new Map();
    for (const entry of entries) lookup.set(`${entry.date}|${entry.studentId}`, entry);

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('考勤记录');
    sheet.addRow(['学号', '姓名', ...dates]);
    sheet.getRow(1).font = { bold: true };

    for (const student of students) {
      const row = [student.username, userName(student)];
      for (const date of dates) {
        const entry = lookup.get(`${date}|${student.id}`);
        row.push(entry ? (entry.qualified ? '✓' : '✕') : '');
      }
      sheet.addRow(row);
    }

    sheet.columns.forEach((column, index) => {
      column.width = index < 2 ? 16 : 14;
    });

    const buffer = await workbook.xlsx.writeBuffer();
    const safeName = String(ctx.cls.name || 'class').replace(/[\\/:*?"<>|]/g, '_');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="duty-${encodeURIComponent(safeName)}.xlsx"`);
    res.send(Buffer.from(buffer));
  } catch (err) {
    next(err);
  }
});

export default router;

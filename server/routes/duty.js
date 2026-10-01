import express from 'express';
import ExcelJS from 'exceljs';
import { loadDb, saveDb, newId, dateKey } from '../store.js';
import { requireAuth, verifyPassword } from '../auth.js';
import { canAccessClass, isAtLeast } from '../permissions.js';

const router = express.Router();

function guardClass(req, res) {
  const db = loadDb();
  const cls = db.classes.find((c) => c.id === req.params.classId);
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

function canManageDuty(user) {
  return isAtLeast(user, 'officer');
}

function normalizeDate(value) {
  const raw = String(value || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  return dateKey();
}

function classMembers(db, classId) {
  return db.users
    .filter((u) => (u.classIds || []).includes(classId))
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

function buildMembers(db, classId, students) {
  const users = new Map(db.users.map((u) => [u.id, u]));
  const presets = new Map(presetsOf(db, classId).map((p) => [p.id, p]));
  return (students || [])
    .map((s) => {
      const u = users.get(s.studentId);
      if (!u) return null;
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
  if (roster) return roster;
  const legacy = db.dutyAssignments
    .filter((a) => a.classId === classId)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  if (legacy.length) return { classId, students: legacy[0].students || [], updatedAt: legacy[0].updatedAt || null };
  return { classId, students: [], updatedAt: null };
}

function attendanceOf(db, classId, date) {
  return db.dutyAttendance.filter((a) => a.classId === classId && a.date === date);
}

/* --------------------------------- Presets --------------------------------- */

router.get('/classes/:classId/duty/presets', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  res.json({ presets: presetsOf(ctx.db, ctx.cls.id).map((p) => ({ id: p.id, name: p.name })) });
});

router.post('/classes/:classId/duty/presets', requireAuth, (req, res) => {
  if (!canManageDuty(req.user)) {
    res.status(403).json({ error: '只有操作员及更高权限可以设置任务预设' });
    return;
  }
  const ctx = guardClass(req, res);
  if (!ctx) return;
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

router.delete('/classes/:classId/duty/presets/:id', requireAuth, (req, res) => {
  if (!canManageDuty(req.user)) {
    res.status(403).json({ error: '只有操作员及更高权限可以设置任务预设' });
    return;
  }
  const ctx = guardClass(req, res);
  if (!ctx) return;
  const index = ctx.db.dutyPresets.findIndex((p) => p.id === req.params.id && p.classId === ctx.cls.id);
  if (index === -1) {
    res.status(404).json({ error: '预设不存在' });
    return;
  }
  ctx.db.dutyPresets.splice(index, 1);
  saveDb(ctx.db);
  res.json({ ok: true });
});

/* ------------------------------ Assignment ------------------------------ */

router.get('/classes/:classId/duty', requireAuth, (req, res) => {
  const ctx = guardClass(req, res);
  if (!ctx) return;
  const date = normalizeDate(req.query.date);
  const presets = presetsOf(ctx.db, ctx.cls.id);
  const roster = getRoster(ctx.db, ctx.cls.id);
  const canManage = canManageDuty(req.user);
  const attendance = {};
  for (const entry of attendanceOf(ctx.db, ctx.cls.id, date)) {
    attendance[entry.studentId] = Boolean(entry.qualified);
  }
  res.json({
    date,
    canManage,
    presets: presets.map((p) => ({ id: p.id, name: p.name })),
    members: buildMembers(ctx.db, ctx.cls.id, roster.students),
    attendance,
    classStudents: canManage
      ? classMembers(ctx.db, ctx.cls.id).map((u) => ({ id: u.id, username: u.username, name: userName(u) }))
      : []
  });
});

router.put('/classes/:classId/duty', requireAuth, (req, res) => {
  if (!canManageDuty(req.user)) {
    res.status(403).json({ error: '只有操作员及更高权限可以设置值日生' });
    return;
  }
  const ctx = guardClass(req, res);
  if (!ctx) return;
  const memberIds = new Set(classMembers(ctx.db, ctx.cls.id).map((u) => u.id));
  const presetIds = new Set(presetsOf(ctx.db, ctx.cls.id).map((p) => p.id));
  const raw = Array.isArray(req.body?.students) ? req.body.students : [];
  const students = [];
  const seen = new Set();
  for (const item of raw) {
    const studentId = String(item?.studentId || '');
    if (!memberIds.has(studentId) || seen.has(studentId)) continue;
    seen.add(studentId);
    let taskId = String(item?.taskId || '');
    if (taskId && !presetIds.has(taskId)) taskId = '';
    students.push({ studentId, taskId });
  }

  const now = new Date().toISOString();
  let roster = ctx.db.dutyRosters.find((r) => r.classId === ctx.cls.id);
  if (roster) {
    roster.students = students;
    roster.updatedAt = now;
  } else {
    roster = { classId: ctx.cls.id, students, createdAt: now, updatedAt: now };
    ctx.db.dutyRosters.push(roster);
  }
  saveDb(ctx.db);
  res.json({ ok: true, members: buildMembers(ctx.db, ctx.cls.id, roster.students) });
});

/* ------------------------------- Attendance ------------------------------- */

router.post('/classes/:classId/duty/attendance', requireAuth, (req, res) => {
  if (!canManageDuty(req.user)) {
    res.status(403).json({ error: '只有操作员及更高权限可以进行考勤' });
    return;
  }
  const ctx = guardClass(req, res);
  if (!ctx) return;

  const password = String(req.body?.password || '');
  if (!password || !verifyPassword(password, req.user.passwordHash)) {
    res.status(403).json({ error: '登录密码校验失败' });
    return;
  }

  const date = normalizeDate(req.body?.date);
  const roster = getRoster(ctx.db, ctx.cls.id);
  const members = buildMembers(ctx.db, ctx.cls.id, roster.students);
  if (!members.length) {
    res.status(400).json({ error: '今日没有值日生，请先设置值日生' });
    return;
  }

  const qualifiedMap = new Map();
  for (const item of Array.isArray(req.body?.records) ? req.body.records : []) {
    qualifiedMap.set(String(item?.studentId || ''), Boolean(item?.qualified));
  }

  const now = new Date().toISOString();
  for (const member of members) {
    const qualified = qualifiedMap.get(member.studentId) || false;
    let entry = ctx.db.dutyAttendance.find(
      (a) => a.classId === ctx.cls.id && a.date === date && a.studentId === member.studentId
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
        studentId: member.studentId,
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
  if (!canManageDuty(req.user)) {
    res.status(403).json({ error: '只有操作员及更高权限可以查看考勤记录' });
    return;
  }
  const ctx = guardClass(req, res);
  if (!ctx) return;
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
  if (!canManageDuty(req.user)) {
    res.status(403).json({ error: '只有操作员及更高权限可以修改考勤记录' });
    return;
  }
  const ctx = guardClass(req, res);
  if (!ctx) return;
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
  if (!canManageDuty(req.user)) {
    res.status(403).json({ error: '只有操作员及更高权限可以删除考勤记录' });
    return;
  }
  const ctx = guardClass(req, res);
  if (!ctx) return;
  const index = ctx.db.dutyAttendance.findIndex((a) => a.id === req.params.id && a.classId === ctx.cls.id);
  if (index === -1) {
    res.status(404).json({ error: '考勤记录不存在' });
    return;
  }
  ctx.db.dutyAttendance.splice(index, 1);
  saveDb(ctx.db);
  res.json({ ok: true });
});

/* --------------------------------- Export --------------------------------- */

router.get('/classes/:classId/duty/export', requireAuth, async (req, res, next) => {
  if (!canManageDuty(req.user)) {
    res.status(403).json({ error: '只有操作员及更高权限可以导出考勤记录' });
    return;
  }
  try {
    const ctx = guardClass(req, res);
    if (!ctx) return;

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

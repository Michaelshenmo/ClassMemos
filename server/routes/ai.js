import express from 'express';
import { dateKey, loadDb, newId, saveDb, serializeMemo } from '../store.js';
import { requireAuth } from '../auth.js';
import { canAccessClass, resolvePermissions } from '../permissions.js';
import {
  AiError,
  appendMemoNote,
  diffMemoSnapshots,
  getAiStatus,
  markAiLogApplied,
  memoSnapshot,
  normalizeOcrResult,
  recordAiUsage,
  requestMemoOcr,
  resolveAiProvider
} from '../ai.js';

const router = express.Router();

router.get('/ai/status', requireAuth, (req, res) => {
  const db = loadDb();
  res.json({ ai: getAiStatus(db, req.user) });
});

router.post('/ai/ocr-memo', requireAuth, async (req, res) => {
  const db = loadDb();
  const perms = resolvePermissions(db, req.user);
  if (!perms.has('ai.use')) {
    res.status(403).json({ error: '当前用户组未开启 AI 使用权限' });
    return;
  }
  if (!perms.has('memo.edit_today')) {
    res.status(403).json({ error: '无权编辑今日备忘录' });
    return;
  }

  const classId = String(req.body?.classId || '');
  const cls = db.classes.find((c) => c.id === classId);
  if (!cls) {
    res.status(404).json({ error: '班级不存在' });
    return;
  }
  if (!canAccessClass(db, req.user, cls.id)) {
    res.status(403).json({ error: '无权访问该班级' });
    return;
  }

  const status = getAiStatus(db, req.user);
  if (!status.enabled) {
    res.status(403).json({ error: 'AI 功能未启用', ai: status });
    return;
  }
  if (!status.configured) {
    res.status(400).json({ error: 'AI 设置尚未配置完整，请联系管理员', ai: status });
    return;
  }
  if (!status.unlimited && status.remainingCredits <= 0) {
    res.status(403).json({ error: '本周 AI 使用额度已用完', ai: status });
    return;
  }

  const image = String(req.body?.image || '');
  if (!/^data:image\/(png|jpe?g|webp);base64,/i.test(image)) {
    res.status(400).json({ error: '请上传 PNG、JPG 或 WebP 图片' });
    return;
  }
  if (image.length > 8 * 1024 * 1024) {
    res.status(413).json({ error: '图片过大，请压缩后重试' });
    return;
  }

  try {
    const memoBefore = memoSnapshot(db, cls.id);
    const call = await requestMemoOcr(db.settings, image);
    const provider = resolveAiProvider(db.settings);
    const log = recordAiUsage(db, req.user, call.tokens, {
      username: req.user.username,
      displayName: req.user.displayName || req.user.username,
      classId: cls.id,
      className: cls.name,
      provider: provider.providerId,
      model: provider.model,
      purpose: 'memo_ocr',
      rawOutput: String(call.text || call.reasoningText || '').slice(0, 50000),
      parsedResult: null,
      memoBefore,
      proposedChanges: null,
      applied: false
    });
    const ai = getAiStatus(db, req.user);
    const usage = { tokens: call.tokens, credits: call.tokens / 1000000 };

    let result;
    try {
      result = normalizeOcrResult(call.text, {
        finishReason: call.finishReason,
        hasReasoning: Boolean(String(call.reasoningText || '').trim())
      });
    } catch (err) {
      if (log) log.error = err.message;
      saveDb(db);
      res.status(err.statusCode || 502).json({
        error: err.message,
        ai,
        usage,
        logId: log?.id || null
      });
      return;
    }

    if (!result.items.length && !result.note) {
      const emptyMessage = 'AI 返回结果中没有识别到任何科目或备注（items 和 note 均为空）';
      if (log) {
        log.error = emptyMessage;
        log.parsedResult = result;
        log.proposedChanges = diffMemoSnapshots(memoBefore, {
          items: [...memoBefore.items, ...result.items],
          note: appendMemoNote(memoBefore.note, result.note)
        });
      }
      saveDb(db);
      res.status(422).json({
        error: emptyMessage,
        ai,
        usage,
        result,
        logId: log?.id || null
      });
      return;
    }

    if (log) {
      log.parsedResult = result;
      log.proposedChanges = diffMemoSnapshots(memoBefore, {
        items: [...memoBefore.items, ...result.items],
        note: appendMemoNote(memoBefore.note, result.note)
      });
    }
    saveDb(db);

    res.json({ ok: true, result, usage, ai, logId: log?.id || null });
  } catch (err) {
    if (err instanceof AiError) {
      res.status(err.statusCode || 500).json({
        error: err.message,
        ai: getAiStatus(db, req.user)
      });
      return;
    }
    console.error('[ai] ocr failed:', err);
    res.status(500).json({
      error: 'AI 识别失败，请稍后重试',
      ai: getAiStatus(db, req.user)
    });
  }
});

router.post('/ai/logs/:id/apply', requireAuth, (req, res) => {
  const db = loadDb();
  const perms = resolvePermissions(db, req.user);
  if (!perms.has('memo.edit_today')) {
    res.status(403).json({ error: '无权编辑今日备忘录' });
    return;
  }
  const log = (Array.isArray(db.aiUsage) ? db.aiUsage : []).find(
    (entry) => entry && entry.id === req.params.id && entry.userId === req.user.id
  );
  if (!log) {
    res.status(404).json({ error: 'AI 使用记录不存在' });
    return;
  }
  if (!log.classId) {
    res.status(400).json({ error: '该 AI 记录缺少班级信息' });
    return;
  }
  const cls = db.classes.find((c) => c.id === log.classId);
  if (!cls) {
    res.status(404).json({ error: '班级不存在' });
    return;
  }
  if (!canAccessClass(db, req.user, cls.id)) {
    res.status(403).json({ error: '无权访问该班级' });
    return;
  }
  if (log.applied) {
    res.status(409).json({ error: '该 AI 识别结果已经合并过' });
    return;
  }
  if (!log.parsedResult) {
    res.status(400).json({ error: '该 AI 记录没有可合并的识别结果' });
    return;
  }

  const today = dateKey();
  let memo = db.memos.find((m) => m.classId === cls.id && m.date === today);
  const now = new Date().toISOString();
  const authorName = req.user.displayName || req.user.username;
  if (!memo) {
    memo = {
      id: newId('memo'),
      classId: cls.id,
      date: today,
      items: [],
      note: '',
      authorId: req.user.id,
      authorName,
      createdAt: now,
      updatedAt: now
    };
    db.memos.push(memo);
  }
  if (!Array.isArray(memo.items)) memo.items = [];
  for (const item of memo.items) {
    if (item && !item.id) item.id = newId('item');
  }
  for (const item of log.parsedResult.items || []) {
    const subject = String(item?.subject || '').trim();
    const content = String(item?.content || '').trim();
    if (!subject && !content) continue;
    memo.items.push({ id: newId('item'), subject, content });
  }
  memo.note = appendMemoNote(memo.note, log.parsedResult.note);
  memo.authorId = req.user.id;
  memo.authorName = authorName;
  memo.updatedAt = now;

  markAiLogApplied(db, log.id, req.user, cls.id);
  saveDb(db);
  res.json({ ok: true, memo: serializeMemo(memo), ai: getAiStatus(db, req.user) });
});

export default router;

import { dateKey, newId, weekKey } from './store.js';
import {
  resolvePermissions,
  groupAttributes,
  normalizeWeeklyAiCredits
} from './permissions.js';

export const AI_PROVIDERS = {
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    requiresKey: true
  },
  qwen: {
    label: '通义千问（DashScope）',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-vl-max',
    requiresKey: true
  },
  zhipu: {
    label: '智谱 AI',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4v-flash',
    requiresKey: true
  },
  custom: {
    label: '自定义（OpenAI 兼容）',
    baseUrl: '',
    model: '',
    requiresKey: false
  }
};

export class AiError extends Error {
  constructor(message, statusCode = 500) {
    super(message);
    this.name = 'AiError';
    this.statusCode = statusCode;
  }
}

export function resolveAiProvider(settings = {}) {
  const providerId = Object.prototype.hasOwnProperty.call(AI_PROVIDERS, settings.aiProvider)
    ? settings.aiProvider
    : 'custom';
  const provider = AI_PROVIDERS[providerId];
  const baseUrl = String(settings.aiBaseUrl || provider.baseUrl || '')
    .trim()
    .replace(/\/+$/, '');
  const model = String(settings.aiModel || provider.model || '').trim();
  const apiKey = String(settings.aiApiKey || '').trim();
  return { providerId, provider, baseUrl, model, apiKey };
}

export function isAiConfigured(settings = {}) {
  const { provider, baseUrl, model, apiKey } = resolveAiProvider(settings);
  if (!baseUrl || !model) return false;
  if (provider.requiresKey && !apiKey) return false;
  return true;
}

/** Full admin-facing settings without exposing the API key. */
export function publicAdminSettings(settings = {}) {
  const { aiApiKey, ...rest } = settings;
  return {
    ...rest,
    aiApiKeyConfigured: Boolean(aiApiKey)
  };
}

export function getAiStatus(db, user) {
  const perms = resolvePermissions(db, user);
  const attrs = groupAttributes(db, user);
  const quota = normalizeWeeklyAiCredits(attrs.weeklyAiCredits, 0);
  const currentWeek = weekKey();
  let usedTokens = 0;
  if (Array.isArray(db.aiUsage)) {
    for (const entry of db.aiUsage) {
      if (entry && entry.userId === user?.id && entry.weekKey === currentWeek) {
        const tokens = Number(entry.tokens);
        if (Number.isFinite(tokens) && tokens > 0) usedTokens += tokens;
      }
    }
  }
  const usedCredits = usedTokens / 1000000;
  const unlimited = quota === -1;
  return {
    enabled: db.settings.aiEnabled === true,
    configured: isAiConfigured(db.settings),
    allowed: perms.has('ai.use'),
    quota,
    unlimited,
    usedTokens,
    usedCredits,
    remainingCredits: unlimited ? -1 : Math.max(0, quota - usedCredits),
    weekKey: currentWeek
  };
}

export function recordAiUsage(db, user, tokens, meta = {}) {
  const rounded = Math.max(0, Math.round(Number(tokens) || 0));
  if (!user || rounded <= 0) return null;
  if (!Array.isArray(db.aiUsage)) db.aiUsage = [];
  const entry = {
    id: newId('aiu'),
    userId: user.id,
    weekKey: weekKey(),
    tokens: rounded,
    credits: rounded / 1000000,
    createdAt: new Date().toISOString(),
    purpose: 'memo_ocr',
    applied: false,
    ...meta
  };
  db.aiUsage.push(entry);
  return entry;
}

/** Plain snapshot of today's memo, without item IDs or author metadata. */
export function memoSnapshot(db, classId) {
  const today = dateKey();
  const memo = (db.memos || []).find((m) => m.classId === classId && m.date === today);
  return {
    items: ((memo && memo.items) || []).map((item) => ({
      subject: String(item?.subject || '').trim(),
      content: String(item?.content || '').trim()
    })),
    note: String((memo && memo.note) || '').trim()
  };
}

/** Describe how a memo changes from one snapshot to another. */
export function diffMemoSnapshots(before, after) {
  const normalize = (list) =>
    (Array.isArray(list) ? list : []).map((item) => ({
      subject: String(item?.subject || '').trim(),
      content: String(item?.content || '').trim()
    }));
  const prev = {
    items: normalize(before?.items),
    note: String(before?.note || '').trim()
  };
  const next = {
    items: normalize(after?.items),
    note: String(after?.note || '').trim()
  };
  const prevUsed = new Array(prev.items.length).fill(false);
  const nextMatched = new Array(next.items.length).fill(false);
  const unchanged = [];
  const added = [];
  const modified = [];
  const removed = [];

  // First match identical items so appended duplicates are not mistaken for edits.
  for (let i = 0; i < next.items.length; i += 1) {
    const item = next.items[i];
    const idx = prev.items.findIndex(
      (old, j) =>
        !prevUsed[j] &&
        old.subject.toLowerCase() === item.subject.toLowerCase() &&
        old.content === item.content
    );
    if (idx !== -1) {
      prevUsed[idx] = true;
      nextMatched[i] = true;
      unchanged.push(item);
    }
  }

  // Then match remaining items with the same subject as modifications.
  for (let i = 0; i < next.items.length; i += 1) {
    if (nextMatched[i]) continue;
    const item = next.items[i];
    const key = item.subject.toLowerCase();
    if (!key) continue;
    const idx = prev.items.findIndex(
      (old, j) => !prevUsed[j] && old.subject.toLowerCase() === key
    );
    if (idx !== -1) {
      prevUsed[idx] = true;
      nextMatched[i] = true;
      modified.push({
        subject: item.subject,
        before: prev.items[idx].content,
        after: item.content
      });
    }
  }

  for (let i = 0; i < next.items.length; i += 1) {
    if (!nextMatched[i]) added.push(next.items[i]);
  }
  for (let j = 0; j < prev.items.length; j += 1) {
    if (!prevUsed[j]) removed.push(prev.items[j]);
  }

  return {
    added,
    modified,
    removed,
    unchanged,
    noteChanged: prev.note !== next.note,
    noteBefore: prev.note,
    noteAfter: next.note
  };
}

/** Append an AI note to the existing note instead of replacing it. */
export function appendMemoNote(existing, addition) {
  const prev = String(existing || '').trimEnd();
  const next = String(addition || '').trim();
  if (!next) return prev;
  if (!prev) return next;
  return `${prev}\n${next}`;
}

/** Mark an AI OCR log as applied after the user confirms the memo update. */
export function markAiLogApplied(db, logId, user, classId) {
  if (!logId || !Array.isArray(db.aiUsage)) return null;
  const log = db.aiUsage.find(
    (entry) =>
      entry &&
      entry.id === String(logId) &&
      entry.userId === user?.id &&
      entry.classId === classId
  );
  if (!log) return null;
  log.applied = true;
  log.appliedAt = new Date().toISOString();
  log.memoAfter = memoSnapshot(db, classId);
  log.appliedChanges = diffMemoSnapshots(log.memoBefore, log.memoAfter);
  return log;
}

function previewContent(value, max = 160) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  if (!text) return '（空）';
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function extractTokens(data, fallbackText) {
  const usage = data && data.usage;
  if (usage) {
    const total = Number(usage.total_tokens);
    if (Number.isFinite(total) && total > 0) return Math.round(total);
    const prompt = Number(usage.prompt_tokens) || 0;
    const completion = Number(usage.completion_tokens) || 0;
    if (prompt + completion > 0) return Math.round(prompt + completion);
  }
  return Math.max(1, Math.ceil((String(fallbackText || '').length + 1000) / 4));
}

function extractMessageText(data) {
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        return part && typeof part.text === 'string' ? part.text : '';
      })
      .join('');
  }
  return '';
}

function extractReasoningText(data) {
  const message = data?.choices?.[0]?.message;
  const reasoning = message?.reasoning_content ?? message?.reasoning;
  if (typeof reasoning === 'string') return reasoning;
  if (Array.isArray(reasoning)) {
    return reasoning
      .map((part) => {
        if (typeof part === 'string') return part;
        return part && typeof part.text === 'string' ? part.text : '';
      })
      .join('');
  }
  return '';
}

/** Call an OpenAI-compatible vision endpoint for memo OCR. */
export async function requestMemoOcr(settings, imageDataUrl) {
  const { provider, baseUrl, model, apiKey } = resolveAiProvider(settings);
  if (!baseUrl) throw new AiError('AI API 地址尚未配置', 400);
  if (!model) throw new AiError('AI 模型尚未配置', 400);
  if (provider.requiresKey && !apiKey) throw new AiError('AI API Key 尚未配置', 400);
  if (!/^data:image\/(png|jpe?g|webp);base64,/i.test(String(imageDataUrl || ''))) {
    throw new AiError('请上传有效的图片', 400);
  }

  const systemPrompt =
    '你是班级备忘录 OCR 助手。你只负责识别图片中的备忘录内容，并按科目归类。只输出严格 JSON，不要输出 Markdown、代码块或额外解释。';
  const userPrompt = `请识别这张图片中的班级备忘录/作业内容，并只输出以下结构的 JSON：
{
  "items": [{"subject": "科目名称", "content": "作业或事项内容"}],
  "note": "不属于具体科目的备注或提醒；没有则填空字符串",
  "corrections": [{"original": "图片中的原文", "corrected": "更正后的文字", "reason": "错别字或语法更正"}]
}
要求：
1. 只提取图片中实际出现的备忘录内容，不要补充、猜测或编造图片中没有的信息。
2. 按科目归类；同一科目的多条内容可以合并到同一个 content 中，用换行分隔。
3. 保留原文中的日期、页码、数量、要求等关键信息，不要遗漏。
4. 只更正非常明显的错别字、标点或语法错误；不确定的内容保持原样。
5. 每处更正都必须在 corrections 中记录 original 和 corrected，且 corrected 必须原样出现在最终的 items 或 note 中；没有更正时返回空数组。
6. 不要输出学生姓名、学号等与备忘录无关的个人信息。
7. 如果图片中没有可识别的备忘录内容，返回 {"items":[],"note":"","corrections":[]}。`;

  const controller = new AbortController();
  const timeoutSeconds = Math.min(
    180,
    Math.max(10, Math.trunc(Number(settings.aiTimeoutSeconds) || 60))
  );
  const maxTokens = Math.min(
    32768,
    Math.max(256, Math.trunc(Number(settings.aiMaxTokens) || 8192))
  );
  const timer = setTimeout(() => controller.abort(), timeoutSeconds * 1000);
  let res;
  let rawText = '';
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model,
        temperature: 0.1,
        max_tokens: maxTokens,
        messages: [
          { role: 'system', content: systemPrompt },
          {
            role: 'user',
            content: [
              { type: 'text', text: userPrompt },
              { type: 'image_url', image_url: { url: imageDataUrl } }
            ]
          }
        ]
      })
    });
    rawText = await res.text();
  } catch (err) {
    clearTimeout(timer);
    if (err?.name === 'AbortError') {
      throw new AiError(`AI 请求超时（${timeoutSeconds} 秒）`, 504);
    }
    throw new AiError('无法连接 AI 服务，请检查网络或 API 地址', 502);
  }
  clearTimeout(timer);

  let data = null;
  try {
    data = rawText ? JSON.parse(rawText) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const detail =
      (data && (data.error?.message || data.message || data.error)) ||
      String(rawText || '').slice(0, 300) ||
      `HTTP ${res.status}`;
    throw new AiError(`AI 服务请求失败（${res.status}）：${detail}`, 502);
  }
  if (!data) {
    throw new AiError(
      `AI 服务返回内容不是有效 JSON（HTTP ${res.status}）。响应片段：${previewContent(rawText)}`,
      502
    );
  }
  if (data.error && !Array.isArray(data.choices)) {
    const detail = data.error?.message || data.message || data.error;
    throw new AiError(`AI 服务返回错误：${detail || previewContent(rawText)}`, 502);
  }
  const text = extractMessageText(data);
  const reasoningText = extractReasoningText(data);
  const finishReason = String(data?.choices?.[0]?.finish_reason || '');
  const tokens = extractTokens(data, `${systemPrompt}${userPrompt}${text}${reasoningText}`);
  return { text, reasoningText, tokens, finishReason };
}

export function normalizeOcrResult(rawText, meta = {}) {
  const finishReason = String(meta.finishReason || '');
  const finishHint =
    finishReason === 'length'
      ? '（finish_reason=length，输出可能因长度限制被截断）'
      : finishReason
        ? `（finish_reason=${finishReason}）`
        : '';
  const rawTrimmed = String(rawText || '').trim();
  if (!rawTrimmed) {
    const reasoningHint = meta.hasReasoning ? '（模型仅返回了推理内容）' : '';
    throw new AiError(
      `AI 未返回最终文本内容${reasoningHint}${finishHint}，请检查模型是否支持图片输入、输出长度限制或接口响应格式`,
      502
    );
  }
  let text = rawTrimmed.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1) {
    throw new AiError(
      `AI 返回内容中未找到 JSON 对象（缺少 {）${finishHint}。返回内容片段：${previewContent(text)}`,
      502
    );
  }
  if (end <= start) {
    throw new AiError(
      `AI 返回的 JSON 不完整（缺少结束的 }）${finishHint}。返回内容片段：${previewContent(text)}`,
      502
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch (err) {
    throw new AiError(
      `AI 返回的 JSON 解析失败：${err.message}${finishHint}。返回内容片段：${previewContent(text)}`,
      502
    );
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AiError(
      `AI 返回的 JSON 根节点不是对象${finishHint}。返回内容片段：${previewContent(text)}`,
      502
    );
  }

  const hasItems = Object.prototype.hasOwnProperty.call(parsed, 'items');
  const hasNote = Object.prototype.hasOwnProperty.call(parsed, 'note');
  const hasCorrections = Object.prototype.hasOwnProperty.call(parsed, 'corrections');
  if (!hasItems && !hasNote && !hasCorrections) {
    throw new AiError(
      `AI 返回的 JSON 缺少 items、note 或 corrections 字段${finishHint}。返回内容片段：${previewContent(text)}`,
      502
    );
  }
  if (hasItems && !Array.isArray(parsed.items)) {
    throw new AiError(
      `AI 返回的 items 字段格式错误：期望数组，实际为 ${parsed.items === null ? 'null' : typeof parsed.items}${finishHint}`,
      502
    );
  }
  if (hasNote && parsed.note !== null && typeof parsed.note !== 'string') {
    throw new AiError(
      `AI 返回的 note 字段格式错误：期望字符串，实际为 ${typeof parsed.note}${finishHint}`,
      502
    );
  }
  if (hasCorrections && parsed.corrections !== null && !Array.isArray(parsed.corrections)) {
    throw new AiError(
      `AI 返回的 corrections 字段格式错误：期望数组，实际为 ${typeof parsed.corrections}${finishHint}`,
      502
    );
  }

  const items = (Array.isArray(parsed.items) ? parsed.items : [])
    .slice(0, 50)
    .map((item) => ({
      subject: String(item?.subject || '').trim().slice(0, 120),
      content: String(item?.content || '').trim().slice(0, 2000)
    }))
    .filter((item) => item.subject || item.content);
  const note = String(parsed.note || '').trim().slice(0, 2000);
  const combined = `${items.map((item) => `${item.subject}\n${item.content}`).join('\n')}\n${note}`;
  const seen = new Set();
  const corrections = (Array.isArray(parsed.corrections) ? parsed.corrections : [])
    .slice(0, 50)
    .map((entry) => ({
      original: String(entry?.original || '').trim().slice(0, 300),
      corrected: String(entry?.corrected || '').trim().slice(0, 300),
      reason: String(entry?.reason || '').trim().slice(0, 200)
    }))
    .filter((entry) => {
      if (!entry.original || !entry.corrected || entry.original === entry.corrected) return false;
      if (!combined.includes(entry.corrected)) return false;
      const key = `${entry.original}\u0000${entry.corrected}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

  return { items, note, corrections };
}

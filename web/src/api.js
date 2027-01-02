async function request(url, options = {}) {
  const opts = { credentials: 'same-origin', ...options };
  if (opts.body && !(opts.body instanceof FormData)) {
    opts.headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    if (typeof opts.body !== 'string') opts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(url, opts);
  let data = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
  }
  if (!res.ok) {
    const error = new Error((data && data.error) || `请求失败 (${res.status})`);
    error.status = res.status;
    error.data = data;
    throw error;
  }
  return data;
}

async function requestBlob(url) {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) {
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* ignore */
    }
    const error = new Error((data && data.error) || `请求失败 (${res.status})`);
    error.status = res.status;
    throw error;
  }
  return res.blob();
}

function qs(params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params || {})) {
    if (value !== undefined && value !== null && value !== '') search.set(key, value);
  }
  const str = search.toString();
  return str ? `?${str}` : '';
}

export const api = {
  status: () => request('/api/status'),
  setup: (payload) => request('/api/setup', { method: 'POST', body: payload }),
  login: (payload) => request('/api/auth/login', { method: 'POST', body: payload }),
  devicePreview: (params) => request(`/api/auth/device/preview${qs(params)}`),
  deviceQueryLogin: (payload) =>
    request('/api/auth/device/query-login', { method: 'POST', body: payload }),
  logout: () => request('/api/auth/logout', { method: 'POST' }),
  me: () => request('/api/auth/me'),
  changePassword: (payload) => request('/api/auth/password', { method: 'POST', body: payload }),
  aiStatus: () => request('/api/ai/status'),
  aiOcrMemo: (payload) => request('/api/ai/ocr-memo', { method: 'POST', body: payload }),
  aiApplyOcr: (logId) => request(`/api/ai/logs/${logId}/apply`, { method: 'POST' }),

  classes: () => request('/api/classes'),
  getMemo: (classId) => request(`/api/classes/${classId}/memo`),
  saveMemo: (classId, payload) => request(`/api/classes/${classId}/memo`, { method: 'PUT', body: payload }),
  addMemoItem: (classId, payload) =>
    request(`/api/classes/${classId}/memo/items`, { method: 'POST', body: payload }),
  updateMemoItem: (classId, itemId, payload) =>
    request(`/api/classes/${classId}/memo/items/${itemId}`, { method: 'PUT', body: payload }),
  deleteMemoItem: (classId, itemId) =>
    request(`/api/classes/${classId}/memo/items/${itemId}`, { method: 'DELETE' }),
  setMemoCompletion: (classId, itemId, lineIndex, completed) =>
    request(`/api/classes/${classId}/memo/items/${itemId}/completion`, {
      method: 'PUT',
      body: { lineIndex, completed }
    }),
  todayCompletions: (classId) => request(`/api/classes/${classId}/memo/completions`),
  saveMemoNote: (classId, note) =>
    request(`/api/classes/${classId}/memo/note`, { method: 'PUT', body: { note } }),
  history: (classId, params) => request(`/api/classes/${classId}/history${qs(params)}`),
  historyCompletions: (classId, id) =>
    request(`/api/classes/${classId}/history/${id}/completions`),
  updateHistory: (classId, id, payload) =>
    request(`/api/classes/${classId}/history/${id}`, { method: 'PUT', body: payload }),
  deleteHistory: (classId, id) => request(`/api/classes/${classId}/history/${id}`, { method: 'DELETE' }),
  announcements: (classId) => request(`/api/classes/${classId}/announcements`),
  createAnnouncement: (classId, payload) =>
    request(`/api/classes/${classId}/announcements`, { method: 'POST', body: payload }),
  createAnnouncements: (payload) => request('/api/announcements', { method: 'POST', body: payload }),
  updateAnnouncement: (id, payload) => request(`/api/announcements/${id}`, { method: 'PUT', body: payload }),
  deleteAnnouncement: (id) => request(`/api/announcements/${id}`, { method: 'DELETE' }),
  announcementSiblings: (id) => request(`/api/announcements/${id}/siblings`),
  markAnnouncementRead: (id) => request(`/api/announcements/${id}/read`, { method: 'POST' }),

  about: (params) => request(`/api/about${qs(params)}`),
  overview: () => request('/api/admin/overview'),
  saveSettings: (payload) => request('/api/admin/settings', { method: 'PUT', body: payload }),
  saveLoginSettings: (payload) =>
    request('/api/admin/login-settings', { method: 'PUT', body: payload }),
  captchaSettings: () => request('/api/admin/captcha-settings'),
  saveCaptchaSettings: (payload) =>
    request('/api/admin/captcha-settings', { method: 'PUT', body: payload }),
  verifyCaptcha: (payload) =>
    request('/api/admin/captcha-verify', { method: 'POST', body: payload }),
  adminOAuth: () => request('/api/admin/oauth'),
  saveOAuthSettings: (payload) =>
    request('/api/admin/oauth-settings', { method: 'PUT', body: payload }),
  createOAuthClient: (payload) =>
    request('/api/admin/oauth-clients', { method: 'POST', body: payload }),
  updateOAuthClient: (id, payload) =>
    request(`/api/admin/oauth-clients/${id}`, { method: 'PUT', body: payload }),
  deleteOAuthClient: (id) => request(`/api/admin/oauth-clients/${id}`, { method: 'DELETE' }),
  deleteOAuthAuthorization: (id) =>
    request(`/api/admin/oauth-authorizations/${id}`, { method: 'DELETE' }),
  oauthAuthorizations: () => request('/api/oauth/authorizations'),
  revokeOAuthAuthorization: (id) =>
    request(`/api/oauth/authorizations/${id}`, { method: 'DELETE' }),
  saveAiSettings: (payload) => request('/api/admin/ai-settings', { method: 'PUT', body: payload }),
  resetAiSettings: () => request('/api/admin/ai-settings/reset', { method: 'POST' }),
  aiLogs: (params) => request(`/api/admin/ai-logs${qs(params)}`),
  createClass: (payload) => request('/api/admin/classes', { method: 'POST', body: payload }),
  updateClass: (id, payload) => request(`/api/admin/classes/${id}`, { method: 'PUT', body: payload }),
  deleteClass: (id) => request(`/api/admin/classes/${id}`, { method: 'DELETE' }),
  reorderClasses: (ids) => request('/api/admin/classes/reorder', { method: 'PUT', body: { ids } }),
  groups: () => request('/api/admin/groups'),
  createGroup: (payload) => request('/api/admin/groups', { method: 'POST', body: payload }),
  updateGroup: (id, payload) => request(`/api/admin/groups/${id}`, { method: 'PUT', body: payload }),
  deleteGroup: (id) => request(`/api/admin/groups/${id}`, { method: 'DELETE' }),
  reorderGroups: (ids) => request('/api/admin/groups/reorder', { method: 'PUT', body: { ids } }),
  users: (params) => request(`/api/admin/users${qs(params)}`),
  exportUsers: (params) => request(`/api/admin/users/export${qs(params)}`),
  importUsers: (payload) => request('/api/admin/users/import', { method: 'POST', body: payload }),
  createUser: (payload) => request('/api/admin/users', { method: 'POST', body: payload }),
  updateUser: (id, payload) => request(`/api/admin/users/${id}`, { method: 'PUT', body: payload }),
  deleteUser: (id) => request(`/api/admin/users/${id}`, { method: 'DELETE' }),

  dutyGet: (classId, date) => request(`/api/classes/${classId}/duty${qs({ date })}`),
  dutySave: (classId, payload) => request(`/api/classes/${classId}/duty`, { method: 'PUT', body: payload }),
  dutyPresets: (classId) => request(`/api/classes/${classId}/duty/presets`),
  dutyCreatePreset: (classId, payload) =>
    request(`/api/classes/${classId}/duty/presets`, { method: 'POST', body: payload }),
  dutyDeletePreset: (classId, id) => request(`/api/classes/${classId}/duty/presets/${id}`, { method: 'DELETE' }),
  dutyReorderPresets: (classId, ids) =>
    request(`/api/classes/${classId}/duty/presets/reorder`, { method: 'PUT', body: { ids } }),
  dutyGroups: (classId) => request(`/api/classes/${classId}/duty/groups`),
  dutyCreateGroup: (classId, payload) =>
    request(`/api/classes/${classId}/duty/groups`, { method: 'POST', body: payload }),
  dutyUpdateGroup: (classId, id, payload) =>
    request(`/api/classes/${classId}/duty/groups/${id}`, { method: 'PUT', body: payload }),
  dutyDeleteGroup: (classId, id) => request(`/api/classes/${classId}/duty/groups/${id}`, { method: 'DELETE' }),
  dutyReorderGroups: (classId, ids) =>
    request(`/api/classes/${classId}/duty/groups/reorder`, { method: 'PUT', body: { ids } }),
  dutyAttendance: (classId, payload) =>
    request(`/api/classes/${classId}/duty/attendance`, { method: 'POST', body: payload }),
  dutySettings: (classId) => request(`/api/classes/${classId}/duty/settings`),
  dutySaveSettings: (classId, payload) =>
    request(`/api/classes/${classId}/duty/settings`, { method: 'PUT', body: payload }),
  dutyCode: (classId) => request(`/api/classes/${classId}/duty/code`),
  dutyRecords: (classId) => request(`/api/classes/${classId}/duty/records`),
  dutyUpdateRecord: (classId, id, payload) =>
    request(`/api/classes/${classId}/duty/records/${id}`, { method: 'PUT', body: payload }),
  dutyDeleteRecord: (classId, id) => request(`/api/classes/${classId}/duty/records/${id}`, { method: 'DELETE' }),
  dutyExport: (classId, params) => requestBlob(`/api/classes/${classId}/duty/export${qs(params)}`)
};

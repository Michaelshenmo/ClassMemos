export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined) continue;
    if (key === 'class') el.className = value;
    else if (key === 'html') el.innerHTML = value;
    else if (key === 'text') el.textContent = value;
    else if (key === 'style' && typeof value === 'object') Object.assign(el.style, value);
    else if (key.startsWith('@')) el.addEventListener(key.slice(1), value);
    else if (key in el) el[key] = value;
    else el.setAttribute(key, value);
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

let toastTimer = null;

export function toast(message, isError = false) {
  let el = document.querySelector('.toast');
  let isNew = false;
  if (!el) {
    el = h('div', { class: 'toast' });
    document.body.append(el);
    isNew = true;
  }
  el.textContent = message;
  el.classList.toggle('error', isError);
  if (isNew) void el.offsetWidth;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export const ROLE_LABELS = {
  user: '普通用户',
  rep: '课代表',
  officer: '操作员',
  teacher: '教师',
  admin: '管理员',
  superadmin: '主管理员'
};

export const ROLE_ICONS = {
  user: 'person',
  rep: 'assignment_ind',
  officer: 'shield_person',
  teacher: 'school',
  admin: 'admin_panel_settings',
  superadmin: 'workspace_premium'
};

export function roleLabel(role) {
  return ROLE_LABELS[role] || role;
}

export function roleBadge(role) {
  return h('span', { class: `role-badge role-${role}`, text: roleLabel(role) });
}

export function formatDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

export function formatDay(value) {
  if (!value) return '—';
  const [y, m, d] = String(value).split('-');
  if (!y || !m || !d) return String(value);
  return `${y}年${Number(m)}月${Number(d)}日`;
}

export function formatUtcOffset(minutes) {
  const sign = Number(minutes) < 0 ? '-' : '+';
  const abs = Math.abs(Number(minutes) || 0);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `UTC${sign}${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Display a MAC as AA:BB:CC:DD:EE:FF when it looks like a 12-digit MAC. */
export function formatMac(value) {
  const mac = String(value ?? '')
    .trim()
    .replace(/[\s:.-]/g, '')
    .toUpperCase();
  if (!/^[0-9A-F]{12}$/.test(mac)) return String(value ?? '').trim();
  return mac.match(/../g).join(':');
}

const THEME_KEY = 'std_theme';

export function getTheme() {
  return localStorage.getItem(THEME_KEY) || 'auto';
}

export function setTheme(theme) {
  if (theme === 'auto') {
    localStorage.removeItem(THEME_KEY);
    delete document.documentElement.dataset.theme;
  } else {
    localStorage.setItem(THEME_KEY, theme);
    document.documentElement.dataset.theme = theme;
  }
  window.dispatchEvent(new CustomEvent('themechange', { detail: { theme } }));
}

export function cycleTheme() {
  const order = ['auto', 'light', 'dark'];
  const next = order[(order.indexOf(getTheme()) + 1) % order.length];
  setTheme(next);
  return next;
}

export function themeIcon(theme) {
  if (theme === 'light') return 'light_mode';
  if (theme === 'dark') return 'dark_mode';
  return 'brightness_auto';
}

export function applyStoredTheme() {
  const theme = localStorage.getItem(THEME_KEY);
  if (theme) document.documentElement.dataset.theme = theme;
}

/** Parse CSV text into an array of rows (array of cells), handling quotes/BOM/CRLF. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const s = String(text ?? '').replace(/^\uFEFF/, '');
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (ch === ',') {
      row.push(field);
      field = '';
      i += 1;
      continue;
    }
    if (ch === '\r') {
      i += 1;
      continue;
    }
    if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}

export function downloadText(filename, text, mime = 'text/csv;charset=utf-8') {
  const blob = new Blob([text], { type: mime });
  downloadBlob(filename, blob);
}

export function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

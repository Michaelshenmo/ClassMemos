import './material.js';

import { api } from './api.js';
import { renderMarkdown } from './markdown.js';
import { iconEl } from './icons.js';
import { createRecaptchaField } from './recaptcha.js';
import {
  h,
  toast,
  applyStoredTheme,
  cycleTheme,
  themeIcon,
  getTheme,
  formatDate,
  formatDay,
  formatUtcOffset,
  formatMac,
  parseCsv,
  downloadText,
  downloadBlob
} from './ui.js';

applyStoredTheme();

/** Apply the selected background blur mode without a page reload. */
function applyBlurType(type) {
  const next = ['solid', 'mica', 'acrylic'].includes(type) ? type : 'solid';
  document.documentElement.dataset.blur = next;
}

/*
 * Material dialogs use <dialog>.showModal(), which makes the rest of the page
 * inert. Open them as non-modal dialogs instead so the sidebar stays usable,
 * while still keeping the dialog centered above the content and below the
 * sidebar. Outside clicks are handled below.
 */
const nativeDialogShow = HTMLDialogElement.prototype.show;
HTMLDialogElement.prototype.showModal = function showModalAsNonModal() {
  // Each stacked dialog gets its own scrim+dialog pair, so a newer dialog's
  // scrim also covers dialogs opened before it.
  const openCount = document.querySelectorAll('md-dialog[open]').length;
  const baseZ = 34 + openCount * 2;
  const scrollX = window.scrollX;
  const scrollY = window.scrollY;
  const restoreScroll = () => {
    if (window.scrollX !== scrollX || window.scrollY !== scrollY) {
      window.scrollTo(scrollX, scrollY);
    }
  };
  // Apply fixed positioning before showing; otherwise the browser can scroll
  // the page to the dialog element that was appended at the end of <body>.
  this.style.position = 'fixed';
  this.style.left = 'var(--app-dialog-left, 0px)';
  this.style.right = 'var(--app-dialog-right, 0px)';
  this.style.top = 'var(--app-dialog-top, 0px)';
  this.style.bottom = 'var(--app-dialog-bottom, 0px)';
  this.style.margin = 'auto';
  this.style.zIndex = String(baseZ + 1);
  this.style.transition =
    'left 0.24s cubic-bezier(0.2, 0, 0, 1), right 0.24s cubic-bezier(0.2, 0, 0, 1), top 0.24s cubic-bezier(0.2, 0, 0, 1), bottom 0.24s cubic-bezier(0.2, 0, 0, 1)';
  nativeDialogShow.call(this);
  restoreScroll();
  requestAnimationFrame(restoreScroll);
  const host = this.getRootNode()?.host;
  if (host?.localName === 'md-dialog') {
    host.noFocusTrap = true;
    // Use the external blocker as the scrim so each dialog's scrim is part
    // of its own stacking layer.
    if (host.scrim) host.scrim.style.background = 'transparent';
    const blocker = document.createElement('div');
    blocker.className = 'dialog-backdrop-blocker';
    blocker.style.zIndex = String(baseZ);
    document.body.append(blocker);
    void blocker.offsetWidth;
    blocker.classList.add('visible');
    host.addEventListener('close', () => blocker.classList.remove('visible'));
    host.addEventListener('closed', () => blocker.remove(), { once: true });
  }
};

/*
 * Clicking outside a dialog closes it. Dialogs are non-modal, so the click
 * still reaches the target (including the sidebar) and its action runs.
 */
function topOpenDialog() {
  const dialogs = [...document.querySelectorAll('md-dialog[open]')];
  return dialogs.length ? dialogs[dialogs.length - 1] : null;
}

/** Center dialogs inside the visible content area (excluding the sidebar). */
function updateDialogArea() {
  const root = document.documentElement;
  const sidebar = document.querySelector('.sidebar');
  const main = document.querySelector('.app-main');
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let left = 0;
  let right = 0;
  let top = 0;
  let bottom = 0;
  if (sidebar && main) {
    if (window.matchMedia('(max-width: 900px)').matches) {
      const bar = sidebar.getBoundingClientRect();
      top = Math.max(0, Math.min(vh, Math.round(bar.bottom)));
    } else {
      const width = sidebar.classList.contains('collapsed') ? 76 : 264;
      left = Math.max(0, Math.min(vw, width));
    }
  }
  root.classList.toggle('app-no-shell', !(sidebar && main));
  root.style.setProperty('--app-dialog-left', `${left}px`);
  root.style.setProperty('--app-dialog-right', `${right}px`);
  root.style.setProperty('--app-dialog-top', `${top}px`);
  root.style.setProperty('--app-dialog-bottom', `${bottom}px`);
}

/** Close open dialogs after an actual sidebar action (not collapse / hover). */
function closeOpenDialogsForSidebarAction() {
  const dialogs = [...document.querySelectorAll('md-dialog[open]')];
  if (!dialogs.length) return;
  if (dialogs.some((dlg) => dlg.hasAttribute('data-locked'))) return;
  for (const dlg of dialogs.reverse()) dlg.close('cancel');
}

document.addEventListener(
  'pointerdown',
  (event) => {
    const top = topOpenDialog();
    if (!top) return;
    if (top.hasAttribute('data-locked')) return;
    if (event.composedPath().includes(top)) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('.sidebar, .side-mobile-flyout')) return;
    top.close('cancel');
  },
  true
);

/*
 * While a dialog is locked (e.g. AI recognition is running), pointerdown still
 * reaches the page so ripple animations play, but click actions are swallowed.
 */
document.addEventListener(
  'click',
  (event) => {
    const top = topOpenDialog();
    if (!top || !top.hasAttribute('data-locked')) return;
    if (event.composedPath().includes(top)) return;
    event.preventDefault();
    event.stopPropagation();
  },
  true
);

const app = document.getElementById('app');

const state = {
  auth: false,
  me: null,
  perms: new Set(),
  isRoot: false,
  classes: [],
  currentClassId: localStorage.getItem('std_class') || null,
  view: 'today',
  settings: { siteName: 'ClassMemos', subtitle: '每日作业与班级公告', blurType: 'solid', aiEnabled: false },
  today: null,
  editingToday: false,
  history: { items: [], page: 1, pageSize: 20, total: 0, from: '', to: '', expanded: new Set(), editingId: null },
  announcements: [],
  unreadCount: 0,
  announcementTimer: null,
  announcementPolling: false,
  importantDialogOpen: false,
  update: { hasUpdate: false, latestVersion: '', latestTag: '', latestUrl: '', latestName: '', checked: false, error: null },
  updateTimer: null,
  duty: {
    view: 'display',
    date: '',
    presets: [],
    groupPresets: [],
    presetId: '',
    members: [],
    attendance: {},
    config: {},
    classStudents: [],
    canManage: false,
    editing: false,
    draftSelected: {},
    draftTasks: {},
    draftAttendance: {},
    codeTimer: null
  },
  manage: {
    view: 'users',
    classes: [],
    groups: [],
    assignableClassIds: [],
    permissionGroups: [],
    defaultGroupId: null,
    overview: null,
    users: { items: [], page: 1, pageSize: 50, total: 0, totalPages: 1, search: '', groupId: '', classId: '' },
    aiLogs: { items: [], page: 1, pageSize: 20, total: 0, totalPages: 1 }
  },
  searchTimer: null,
  sidebarCollapsed: localStorage.getItem('std_sidebar') === 'collapsed'
};

/* ------------------------------- Utilities ------------------------------- */

function can(permission) {
  return state.perms instanceof Set && state.perms.has(permission);
}

function formatCredits(value) {
  if (value === -1 || value === null || value === undefined) return '无限制';
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return '0';
  return num.toFixed(6).replace(/\.?0+$/, '');
}

function currentClass() {
  return state.classes.find((c) => c.id === state.currentClassId) || state.classes[0] || null;
}

function canEditTarget(target) {
  if (!state.me || !target) return false;
  if (target.isRoot) return Boolean(state.isRoot) && target.id === state.me.id;
  if (state.isRoot || can('admin.edit_all_users')) return true;
  if (can('admin.edit_class_users')) {
    const mine = new Set(state.me.effectiveClassIds || state.me.classIds || []);
    return (target.effectiveClassIds || target.classIds || []).some((id) => mine.has(id));
  }
  return false;
}

let lastRequestFailure = null;
let currentRenderToken = 0;
let renderingView = false;

function requestFailureMessage(err) {
  const status = err && typeof err.status === 'number' ? err.status : undefined;
  const raw = String((err && err.message) || '').trim();
  if (status && status >= 400) {
    if (raw && !/^请求失败\s*[\(（]\d+[\)）]$/.test(raw)) return raw;
    return `请求失败（${status}）`;
  }
  if (!raw || /failed to fetch|network\s*error|networkerror|load failed|fetch/i.test(raw)) {
    return '网络连接失败，请检查网络后重试';
  }
  return raw;
}

function handleError(err) {
  if (err && err.status === 401) {
    state.auth = false;
    renderLogin();
    return;
  }
  toast(requestFailureMessage(err), true);
  if (renderingView) {
    lastRequestFailure = { token: currentRenderToken, err };
  }
}

function loadingBlock(label = '加载中…') {
  return h(
    'div',
    { class: 'empty-state loading-block' },
    h('md-circular-progress', { indeterminate: true, 'aria-label': label }),
    h('p', { text: label })
  );
}

function emptyState(icon, text) {
  return h('div', { class: 'empty-state' }, iconEl({ text: icon }), h('p', { text }));
}

/* ------------------------------- Dialogs ------------------------------- */

function confirmDialog(message, confirmText = '删除') {
  return new Promise((resolve) => {
    const dlg = h(
      'md-dialog',
      {},
      h('div', { slot: 'headline', text: '请确认' }),
      h('div', { slot: 'content', text: message }),
      h(
        'div',
        { slot: 'actions' },
        h('md-text-button', { '@click': () => dlg.close('cancel') }, '取消'),
        h('md-filled-button', { '@click': () => dlg.close('ok') }, confirmText)
      )
    );
    document.body.append(dlg);
    dlg.addEventListener('closed', () => {
      resolve(dlg.returnValue === 'ok');
      dlg.remove();
    });
    dlg.show();
  });
}

function confirmBatchDelete(title, classNames) {
  return new Promise((resolve) => {
    const dlg = h(
      'md-dialog',
      {},
      h('div', { slot: 'headline', text: '请确认' }),
      h(
        'div',
        { slot: 'content', class: 'dialog-form' },
        h('p', { style: { margin: '0' }, text: `将一并从以下班级删除，确定删除公告「${title}」吗？` }),
        h(
          'div',
          { class: 'batch-delete-classes' },
          classNames.map((name) => h('span', { class: 'class-chip', text: name }))
        )
      ),
      h(
        'div',
        { slot: 'actions' },
        h('md-text-button', { '@click': () => dlg.close('cancel') }, '取消'),
        h('md-filled-button', { '@click': () => dlg.close('ok') }, '删除')
      )
    );
    document.body.append(dlg);
    dlg.addEventListener('closed', () => {
      resolve(dlg.returnValue === 'ok');
      dlg.remove();
    });
    dlg.show();
  });
}

function checkboxList(options, selected) {
  const wrap = h('div', { class: 'checkbox-list' });
  const boxes = [];
  for (const opt of options) {
    const cb = h('md-checkbox', { checked: (selected || []).includes(opt.value) });
    boxes.push({ value: opt.value, cb });
    wrap.append(h('label', {}, cb, h('span', { text: opt.label })));
  }
  if (!options.length) wrap.append(h('span', { class: 'muted', text: '暂无可选班级' }));
  return { el: wrap, getValue: () => boxes.filter((b) => b.cb.checked).map((b) => b.value) };
}

function formDialog({ title, fields, submitText = '保存', onSubmit }) {
  const content = h('div', { slot: 'content', class: 'dialog-form' });
  const inputs = [];

  for (const field of fields) {
    if (field.type === 'checklist') {
      content.append(h('div', { class: 'muted', text: field.label }));
      const list = checkboxList(field.options, field.value);
      content.append(list.el);
      inputs.push({ key: field.key, getValue: () => list.getValue() });
      continue;
    }

    if (field.type === 'switch') {
      const sw = h('md-switch', { selected: Boolean(field.value) });
      content.append(
        h(
          'label',
          { class: 'switch-field' },
          h('span', { class: 'switch-label', text: field.label }),
          sw
        )
      );
      if (field.supportingText) content.append(h('div', { class: 'muted', text: field.supportingText }));
      inputs.push({ key: field.key, getValue: () => Boolean(sw.selected) });
      continue;
    }

    let el;
    if (field.type === 'select') {
      el = h('md-outlined-select', { label: field.label });
      (field.options || []).forEach((opt) =>
        el.append(h('md-select-option', { value: opt.value }, h('div', { slot: 'headline', text: opt.label })))
      );
      el.value = field.value ?? '';
    } else if (field.type === 'textarea') {
      el = h('md-outlined-text-field', {
        label: field.label,
        type: 'textarea',
        rows: field.rows || 3,
        value: field.value ?? '',
        supportingText: field.supportingText || ''
      });
    } else {
      el = h('md-outlined-text-field', {
        label: field.label,
        type: field.type || 'text',
        value: field.value ?? '',
        required: Boolean(field.required),
        supportingText: field.supportingText || ''
      });
    }
    content.append(el);
    inputs.push({ key: field.key, getValue: () => el.value });
  }

  const errorText = h('p', { class: 'error-text' });
  content.append(errorText);

  const submit = h(
    'md-filled-button',
    {
      '@click': async () => {
        errorText.textContent = '';
        const values = {};
        inputs.forEach((i) => {
          values[i.key] = i.getValue();
        });
        submit.disabled = true;
        try {
          // Keep the dialog open when the caller rejects the save so the
          // user does not lose the content they just edited.
          const result = await onSubmit(values);
          if (result === false) return;
          dlg.close('ok');
        } catch (err) {
          errorText.textContent = err?.message || '保存失败';
        } finally {
          submit.disabled = false;
        }
      }
    },
    submitText
  );

  const dlg = h(
    'md-dialog',
    {},
    h('div', { slot: 'headline', text: title }),
    content,
    h(
      'div',
      { slot: 'actions' },
      h('md-text-button', { '@click': () => dlg.close('cancel') }, '取消'),
      submit
    )
  );
  document.body.append(dlg);
  dlg.addEventListener('closed', () => dlg.remove());
  dlg.show();
}

/* ------------------------------- Login ------------------------------- */

let activeLoginCaptcha = null;

function renderLogin() {
  if (activeLoginCaptcha) {
    activeLoginCaptcha.destroy();
    activeLoginCaptcha = null;
  }
  const captchaConfig = state.settings.captcha || {};
  const captchaEnabled = captchaConfig.loginEnabled === true;
  let captchaToken = '';
  let captchaField = null;
  if (captchaEnabled) {
    captchaField = createRecaptchaField({
      siteKey: captchaConfig.siteKey || '',
      scriptUrl: captchaConfig.scriptUrl || '',
      onChange: (token) => {
        captchaToken = token;
      }
    });
    activeLoginCaptcha = captchaField;
  }

  const username = h('md-outlined-text-field', { class: 'field', label: '学号', required: true });
  const password = h('md-outlined-text-field', {
    class: 'field',
    label: '密码',
    type: 'password',
    required: true
  });
  const submit = h(
    'md-filled-button',
    { type: 'submit', style: { width: '100%' } },
    iconEl({ slot: 'icon', text: 'login' }),
    '登录'
  );

  const form = h(
    'form',
    {
      '@submit': async (e) => {
        e.preventDefault();
        if (captchaEnabled && !captchaToken) {
          toast('请完成人机验证', true);
          return;
        }
        submit.disabled = true;
        try {
          await api.login({
            username: username.value,
            password: password.value,
            ...(captchaEnabled ? { captchaToken } : {})
          });
          if (captchaField) {
            captchaField.destroy();
            activeLoginCaptcha = null;
          }
          await afterLogin();
        } catch (err) {
          toast(requestFailureMessage(err) || '登录失败', true);
          if (captchaField) {
            captchaToken = '';
            captchaField.reset();
          }
          submit.disabled = false;
        }
      }
    },
    username,
    password,
    captchaField ? captchaField.el : null,
    h('div', { class: 'actions' }, submit)
  );

  const panel = h(
    'div',
    { class: 'panel' },
    h(
      'div',
      { class: 'brand', style: { marginBottom: '20px' } },
      h('div', { class: 'brand-logo' }, iconEl({ text: 'event_note' })),
      h(
        'div',
        { class: 'brand-text' },
        h('h1', { text: state.settings.siteName || 'ClassMemos' }),
        h('p', { class: 'brand-subtitle', text: '请登录以查看今日备忘录' })
      )
    ),
    form
  );

  app.replaceChildren(h('div', { class: 'centered-page' }, panel));
  updateDialogArea();
}

function deviceQueryParams() {
  const query = new URLSearchParams(window.location.search);
  return {
    studentid: query.get('studentid') || '',
    sn: query.get('sn') || '',
    mac: query.get('mac') || ''
  };
}

function hasDeviceQuery() {
  const params = deviceQueryParams();
  return Boolean(params.studentid || params.sn || params.mac);
}

/** Remove the device-login params while keeping everything else (e.g. legacy). */
function cleanDeviceUrl() {
  const url = new URL(window.location.href);
  ['studentid', 'sn', 'mac'].forEach((key) => url.searchParams.delete(key));
  return `${url.pathname}${url.search}${url.hash}`;
}

async function renderDeviceLogin() {
  const params = deviceQueryParams();
  const brand = h(
    'div',
    { class: 'brand', style: { marginBottom: '18px' } },
    h('div', { class: 'brand-logo' }, iconEl({ text: 'devices' })),
    h(
      'div',
      { class: 'brand-text' },
      h('h1', { text: state.settings.siteName || 'ClassMemos' }),
      h('p', { class: 'brand-subtitle', text: '设备登录' })
    )
  );

  const panel = h(
    'div',
    { class: 'panel' },
    brand,
    h(
      'div',
      { class: 'device-login-loading' },
      h('md-circular-progress', { indeterminate: true, 'aria-label': '校验中' }),
      '正在校验设备信息…'
    )
  );
  app.replaceChildren(h('div', { class: 'centered-page' }, panel));
  updateDialogArea();

  let data;
  try {
    data = await api.devicePreview(params);
  } catch (err) {
    toast(requestFailureMessage(err) || '设备登录失败', true);
    renderDeviceFailure(panel, brand, err, params);
    return;
  }

  const user = data.user || {};
  const requirePassword = data.requirePassword === true;
  const passwordField = requirePassword
    ? h('md-outlined-text-field', {
        class: 'field',
        label: '登录密码',
        type: 'password',
        required: true,
        supportingText: '该用户组需要验证登录密码',
        style: { marginTop: '16px' }
      })
    : null;
  const loginBtn = h(
    'md-filled-button',
    {
      style: { width: '100%' },
      '@click': async () => {
        if (requirePassword && !passwordField.value) {
          toast('请输入登录密码', true);
          return;
        }
        loginBtn.disabled = true;
        try {
          await api.deviceQueryLogin({
            ...params,
            password: passwordField ? passwordField.value : ''
          });
          try {
            sessionStorage.setItem('std_flash_toast', '登录成功');
          } catch {
            /* ignore storage errors */
          }
          window.location.replace(cleanDeviceUrl() || '/');
        } catch (err) {
          toast(requestFailureMessage(err) || '设备登录失败', true);
          loginBtn.disabled = false;
        }
      }
    },
    iconEl({ slot: 'icon', text: 'login' }),
    '一键登录'
  );

  const row = (label, value) =>
    h(
      'div',
      { class: 'device-identity-row' },
      h('span', { text: label }),
      h('strong', { text: value || '—' })
    );

  panel.replaceChildren(
    brand,
    h(
      'div',
      { class: 'device-identity' },
      row('学号', user.username || params.studentid),
      row('姓名', user.name),
      row('班级', (user.classes || []).join('、'))
    ),
    ...(passwordField ? [passwordField] : []),
    h('div', { class: 'actions', style: { marginTop: '16px' } }, loginBtn)
  );
}

/** Device-login failure state, mirroring the troubleshooting guide in panpan-students. */
function renderDeviceFailure(panel, brand, err, params) {
  if (err?.data?.code === 'device_login_disabled') {
    panel.replaceChildren(
      brand,
      h('p', {
        class: 'error-text device-auth-error',
        text: requestFailureMessage(err) || '设备认证已关闭，请联系管理员'
      })
    );
    return;
  }

  const student = err?.data?.student || null;
  const studentNo = student?.studentNo || params.studentid;
  const classNames = Array.isArray(student?.classes) ? student.classes.filter(Boolean) : [];

  const infoCard = h(
    'div',
    { class: 'device-failure-card' },
    h('p', { text: '当前设备暂时无法完成认证，你可根据以下故障排除指南确定问题' }),
    student
      ? h(
          'div',
          { class: 'device-failure-student' },
          h(
            'div',
            { class: 'device-identity-row' },
            h('span', { text: '学号' }),
            h('strong', { text: studentNo || '—' })
          ),
          h(
            'div',
            { class: 'device-identity-row' },
            h('span', { text: '姓名' }),
            h('strong', { text: student.name || '—' })
          ),
          h(
            'div',
            { class: 'device-identity-row' },
            h('span', { text: '班级' }),
            h('strong', { text: classNames.join('、') || '—' })
          )
        )
      : null
  );

  const guide = h(
    'div',
    { class: 'device-troubleshooting' },
    h('h3', { text: '查看当前学生信息' }),
    h(
      'p',
      {},
      '打开悬浮工具栏（默认在左下角）轻触其中的 ',
      iconEl({ text: 'info' }),
      h('strong', { text: '关于' }),
      ' 按钮'
    ),
    h('p', {}, '轻触 ', iconEl({ text: 'help' }), h('strong', { text: '遇到问题？' })),
    h('p', {}, '轻触 ', iconEl({ text: 'perm_device_information' }), h('strong', { text: '设备信息' })),
    h('p', { text: '滑动到【用户与设备标识】一栏，查看信息' }),
    h(
      'p',
      {},
      h('code', { text: '学生姓名' }),
      ' ',
      h('code', { text: '所属班级' }),
      ' ',
      h('code', { text: '学校名称' }),
      ' ',
      h('code', { text: '学号' }),
      ' ',
      h('code', { text: '年级信息' }),
      '：读取到的学生信息'
    ),
    h(
      'p',
      {},
      h('code', { text: '设备 SN' }),
      '：读取到的设备SN码，每台设备是唯一的，依靠此编码获取用户信息'
    ),
    h(
      'p',
      {},
      h('code', { text: 'SN 识别来源' }),
      '：获取SN码的来源，一般为 ',
      h('code', { text: '系统属性读取' }),
      '，如果是 ',
      h('code', { text: '默认回退值' }),
      '，请检查是否为学校设备'
    ),
    h('h3', { text: '如果信息正确' }),
    h('p', { text: '请稍后重试。' }),
    h('h3', { text: '如果信息不正确' }),
    h(
      'ol',
      {},
      h(
        'li',
        {},
        '请检查 ',
        h('code', { text: 'SN 识别来源' }),
        ' 是否为 ',
        h('code', { text: '系统属性读取' }),
        '，如果不是，请检查是否为学校设备'
      ),
      h('li', { text: '如果你仍然无法确定原因，请联系技术支持老师' })
    )
  );

  panel.replaceChildren(
    brand,
    infoCard,
    h('p', {
      class: 'error-text device-failure-reason',
      text: `错误原因：${requestFailureMessage(err) || '设备登录失败'}`
    }),
    err?.data?.requestId
      ? h('p', { class: 'muted mono', text: `请求 ID：${err.data.requestId}` })
      : null,
    guide
  );
}

/* ------------------------------- Shell ------------------------------- */

function openProfileDialog() {
  const me = state.me;
  if (!me) return;
  closeOpenDialogsForSidebarAction();

  const classNodes = (me.classIds || [])
    .map((id) => state.classes.find((c) => c.id === id))
    .filter(Boolean)
    .map((c) => h('span', { class: 'class-chip', text: c.name }));

  const infoRow = (label, value) =>
    h(
      'div',
      { class: 'profile-row' },
      h('span', { class: 'profile-label', text: label }),
      h('div', { class: 'profile-value' }, value)
    );

  const oldPw = h('md-outlined-text-field', { class: 'field', label: '原密码', type: 'password', required: true });
  const newPw = h('md-outlined-text-field', {
    class: 'field',
    label: '新密码',
    type: 'password',
    required: true,
    supportingText: '至少 6 个字符'
  });
  const confirmPw = h('md-outlined-text-field', { class: 'field', label: '确认新密码', type: 'password', required: true });
  const errorText = h('p', { class: 'error-text' });

  const submit = h(
    'md-filled-button',
    {
      '@click': async () => {
        errorText.textContent = '';
        if (!oldPw.value) {
          errorText.textContent = '请输入原密码';
          return;
        }
        if (!newPw.value || newPw.value.length < 6) {
          errorText.textContent = '新密码至少需要 6 个字符';
          return;
        }
        if (newPw.value !== confirmPw.value) {
          errorText.textContent = '两次输入的新密码不一致';
          return;
        }
        submit.disabled = true;
        try {
          await api.changePassword({ oldPassword: oldPw.value, newPassword: newPw.value });
          toast('密码修改成功');
          dlg.close('ok');
        } catch (err) {
          errorText.textContent = err.message || '修改失败';
          submit.disabled = false;
        }
      }
    },
    iconEl({ slot: 'icon', text: 'lock_reset' }),
    '修改密码'
  );

  const dlg = h(
    'md-dialog',
    {},
    h('div', { slot: 'headline', text: '个人信息' }),
    h(
      'div',
      { slot: 'content', class: 'dialog-form profile-dialog' },
      infoRow('学号', me.username),
      infoRow('姓名', me.displayName || '—'),
      infoRow(
        '用户组',
        h('span', { class: 'profile-role' }, iconEl({ text: me.group?.icon || 'person' }), me.group?.name || '未分组')
      ),
      infoRow('所在班级', classNodes.length ? h('div', { class: 'profile-classes' }, classNodes) : '未分配'),
      infoRow(
        'AI 剩余额度',
        me.ai
          ? me.ai.unlimited
            ? `无限制（本周已用 ${formatCredits(me.ai.usedCredits)} credits）`
            : `${formatCredits(me.ai.remainingCredits)} credits`
          : '0 credits'
      ),
      infoRow('设备 SN', me.deviceSn || '—'),
      infoRow('设备 MAC', formatMac(me.deviceMac) || '—'),
      infoRow('创建时间', formatDate(me.createdAt)),
      state.settings.oauthEnabled === true
        ? infoRow(
            'OAuth 授权',
            h(
              'md-outlined-button',
              { '@click': () => openOAuthAuthorizationsDialog() },
              iconEl({ slot: 'icon', text: 'shield' }),
              '管理授权'
            )
          )
        : null,
      h('md-divider', { style: { margin: '10px 0' } }),
      h('h4', { style: { margin: '4px 0' }, text: '修改密码' }),
      oldPw,
      newPw,
      confirmPw,
      errorText
    ),
    h(
      'div',
      { slot: 'actions' },
      h('md-text-button', { '@click': () => dlg.close('cancel') }, '关闭'),
      submit
    )
  );
  document.body.append(dlg);
  dlg.addEventListener('closed', () => dlg.remove());
  dlg.show();
}

function openOAuthAuthorizationsDialog() {
  const body = h('div', { class: 'oauth-auth-dialog-body' }, loadingBlock('正在加载授权'));
  const dlg = h(
    'md-dialog',
    {},
    h('div', { slot: 'headline', text: 'OAuth 授权管理' }),
    h('div', { slot: 'content', class: 'dialog-form oauth-auth-dialog' }, body),
    h(
      'div',
      { slot: 'actions' },
      h('md-filled-button', { '@click': () => dlg.close('ok') }, '关闭')
    )
  );
  document.body.append(dlg);
  dlg.addEventListener('closed', () => dlg.remove());
  dlg.show();

  api
    .oauthAuthorizations()
    .then((data) => {
      let authorizations = data.authorizations || [];
      const render = () => {
        body.replaceChildren();
        if (!authorizations.length) {
          body.append(h('p', { class: 'muted', style: { margin: '0' }, text: '暂无已授权的应用。' }));
          return;
        }
        const list = h('div', { class: 'oauth-auth-list' });
        authorizations.forEach((auth) => {
          const revoke = h(
            'md-text-button',
            {
              '@click': async () => {
                const ok = await confirmDialog(`确定撤销应用「${auth.clientName}」的授权吗？`, '撤销授权');
                if (!ok) return;
                revoke.disabled = true;
                try {
                  await api.revokeOAuthAuthorization(auth.id);
                  authorizations = authorizations.filter((item) => item.id !== auth.id);
                  toast('已撤销授权');
                  render();
                } catch (err) {
                  revoke.disabled = false;
                  handleError(err);
                }
              }
            },
            iconEl({ slot: 'icon', text: 'delete' }),
            '撤销授权'
          );
          list.append(
            h(
              'div',
              { class: 'oauth-auth-row' },
              h(
                'div',
                { class: 'oauth-auth-main' },
                h('div', { class: 'oauth-client-name', text: auth.clientName }),
                h('div', {
                  class: 'muted oauth-credential',
                  text: `权限：${(auth.scopes || ['profile']).join(' ')}`
                }),
                h('div', {
                  class: 'muted oauth-credential',
                  text: `最近授权：${formatDate(auth.updatedAt || auth.createdAt)}`
                })
              ),
              revoke
            )
          );
        });
        body.append(list);
      };
      render();
    })
    .catch((err) => {
      body.replaceChildren(h('p', { class: 'error-text', text: err?.message || '加载授权失败' }));
    });
}

function classSwitcher() {
  const cls = currentClass();
  if (state.classes.length > 1) {
    const select = h('md-outlined-select', { class: 'class-switcher', label: '当前班级' });
    state.classes.forEach((c) =>
      select.append(h('md-select-option', { value: c.id }, h('div', { slot: 'headline', text: c.name })))
    );
    select.value = cls ? cls.id : '';
    select.addEventListener('change', async () => {
      state.currentClassId = select.value;
      localStorage.setItem('std_class', select.value);
      state.history.expanded = new Set();
      state.history.editingId = null;
      state.editingToday = false;
      state.duty.editing = false;
      await refreshContent({ loading: true });
      await refreshAnnouncements({ popup: true });
    });
    return select;
  }
  if (cls) {
    return h('span', { class: 'class-pill' }, iconEl({ text: 'class' }), cls.name);
  }
  return null;
}

const NAV_MENU = [
  { kind: 'item', key: 'today', label: '今日备忘录', icon: 'today', perm: 'memo.view_today' },
  { kind: 'item', key: 'history', label: '历史备忘录', icon: 'history', perm: 'memo.view_history' },
  { kind: 'item', key: 'announcements', label: '公告', icon: 'campaign' },
  {
    kind: 'group',
    key: 'duty',
    label: '值日记录',
    icon: 'cleaning_services',
    perm: 'duty.view',
    children: [
      { key: 'duty', sub: 'display', label: '值日展示', icon: 'visibility' },
      { key: 'duty', sub: 'settings', label: '值日生设置', icon: 'edit_note', perm: 'duty.edit_today' },
      { key: 'duty', sub: 'groups', label: '值日组预设', icon: 'groups', perm: 'duty.view_groups' },
      { key: 'duty', sub: 'presets', label: '任务预设', icon: 'tune', perm: 'duty.edit_task_presets' },
      { key: 'duty', sub: 'records', label: '考勤记录', icon: 'fact_check', perm: 'duty.view_records' },
      { key: 'duty', sub: 'config', label: '考勤设置', icon: 'settings', perm: 'duty.edit_settings' },
      {
        key: 'duty',
        sub: 'code',
        label: '考勤动态码',
        icon: 'qr_code_2',
        perm: 'duty.view_code',
        dynamicOnly: true
      }
    ]
  },
  {
    kind: 'group',
    key: 'manage',
    label: '管理后台',
    icon: 'admin_panel_settings',
    perm: () => canAccessAdminMenu(),
    children: [
      { key: 'manage', sub: 'users', label: '用户管理', icon: 'group', perm: 'admin.view_class_users' },
      { key: 'manage', sub: 'groups', label: '用户组管理', icon: 'groups', perm: 'admin.edit_groups_of_all' },
      { key: 'manage', sub: 'classes', label: '班级管理', icon: 'school', perm: 'admin.view_classes' },
      { key: 'manage', sub: 'login', label: '登录设置', icon: 'login', perm: 'admin.edit_login_settings' },
      { key: 'manage', sub: 'captcha', label: '验证码设置', icon: 'shield_person', perm: 'admin.edit_login_settings' },
      { key: 'manage', sub: 'oauth', label: 'OAuth 设置', icon: 'shield', perm: 'admin.edit_oauth_settings' },
      { key: 'manage', sub: 'ai', label: 'AI 设置', icon: 'smart_toy', perm: 'admin.edit_ai_settings' },
      { key: 'manage', sub: 'ai-logs', label: 'AI 使用记录', icon: 'history', perm: 'admin.view_ai_logs' },
      { key: 'manage', sub: 'settings', label: '系统设置', icon: 'settings', perm: 'admin.edit_settings' },
      { key: 'manage', sub: 'about', label: '关于', icon: 'info' }
    ]
  }
];

function canAccessAdminMenu() {
  return (
    can('admin.view_class_users') ||
    can('admin.view_classes') ||
    can('admin.edit_login_settings') ||
    can('admin.edit_oauth_settings') ||
    can('admin.edit_settings') ||
    can('admin.edit_ai_settings') ||
    can('admin.view_ai_logs') ||
    can('admin.edit_groups_of_all')
  );
}

function navEntryAllowed(entry) {
  if (entry.dynamicOnly && state.duty.config.verifyMode !== 'dynamic') return false;
  if (!entry.perm) return true;
  if (typeof entry.perm === 'function') return entry.perm();
  return can(entry.perm);
}

function currentSub(key) {
  if (key === 'duty') return state.duty.view;
  if (key === 'manage') return state.manage.view;
  return '';
}

function pageTitle() {
  for (const entry of NAV_MENU) {
    if (entry.kind === 'item' && state.view === entry.key) return entry.label;
    if (entry.kind === 'group' && state.view === entry.key) {
      const child = entry.children.find((c) => c.key === entry.key && currentSub(entry.key) === c.sub);
      return child ? child.label : entry.label;
    }
  }
  return state.settings.siteName || 'ClassMemos';
}

function updateTopBarTitle() {
  const el = document.getElementById('page-title');
  if (el) el.textContent = pageTitle();
}

const MOBILE_NAV_QUERY = '(max-width: 900px)';
let mobileFlyout = null;
let mobileFlyoutKey = null;

function isMobileNav() {
  return window.matchMedia(MOBILE_NAV_QUERY).matches;
}

function closeMobileFlyout() {
  if (mobileFlyout) {
    mobileFlyout.remove();
    mobileFlyout = null;
    mobileFlyoutKey = null;
  }
}

function openMobileFlyout(anchor, entry, children) {
  closeMobileFlyout();
  const flyout = h(
    'div',
    { class: 'side-mobile-flyout', 'data-group': entry.key },
    h('div', { class: 'side-sub-inner' }, buildSideSubItems(children))
  );
  document.body.append(flyout);
  const rect = anchor.getBoundingClientRect();
  const width = flyout.offsetWidth || 200;
  const height = flyout.offsetHeight || 0;
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
  let top = rect.bottom + 8;
  if (top + height > window.innerHeight - 8 && rect.top - height - 8 >= 8) {
    top = rect.top - height - 8;
  }
  flyout.style.left = `${left}px`;
  flyout.style.top = `${top}px`;
  mobileFlyout = flyout;
  mobileFlyoutKey = entry.key;
}

function navigateTo(view, sub) {
  closeMobileFlyout();
  closeOpenDialogsForSidebarAction();
  state.view = view;
  if (view === 'duty' && sub) state.duty.view = sub;
  if (view === 'manage' && sub) state.manage.view = sub;
  state.editingToday = false;
  state.history.editingId = null;
  state.duty.editing = false;
  refreshSidebarNav();
  void refreshContent({ loading: true });
}

function unreadBadge() {
  const count = state.unreadCount;
  return h('span', {
    class: 'red-dot',
    text: String(count),
    title: `${count} 条未读公告`
  });
}

function sideItem(entry) {
  const active = state.view === entry.key;
  const btn = h(
    'button',
    {
      class: `side-item${active ? ' active' : ''}`,
      type: 'button',
      'data-nav': entry.key,
      '@click': () => navigateTo(entry.key)
    },
    iconEl({ text: entry.icon }),
    h('span', { class: 'side-label', text: entry.label })
  );
  if (entry.key === 'announcements' && state.unreadCount > 0) {
    btn.append(unreadBadge());
  }
  return btn;
}

function updateIndicator() {
  const latest = state.update?.latestVersion || '';
  return h('span', {
    class: 'update-dot',
    title: latest ? `发现新版本 v${latest}` : '发现新版本'
  });
}

function buildSideSubItems(children) {
  return children.map((child) => {
    const active = state.view === child.key && currentSub(child.key) === child.sub;
    const btn = h(
      'button',
      {
        class: `side-sub-item${active ? ' active' : ''}`,
        type: 'button',
        'data-nav': `${child.key}:${child.sub}`,
        '@click': () => navigateTo(child.key, child.sub)
      },
      iconEl({ text: child.icon }),
      h('span', { class: 'side-label', text: child.label })
    );
    if (child.key === 'manage' && child.sub === 'about' && state.update?.hasUpdate) {
      btn.append(updateIndicator());
    }
    return btn;
  });
}

function sideGroup(entry, children) {
  const activeGroup = state.view === entry.key;

  const toggle = h(
    'button',
    {
      class: `side-item${activeGroup ? ' active' : ''}`,
      type: 'button',
      'data-group-toggle': entry.key,
      '@click': (event) => {
        if (isMobileNav()) {
          const wasOpen = mobileFlyoutKey === entry.key;
          closeMobileFlyout();
          if (!wasOpen) openMobileFlyout(event.currentTarget, entry, children);
          return;
        }
        if (state.view === entry.key) return;
        const first = children[0];
        navigateTo(first.key, first.sub);
      }
    },
    iconEl({ text: entry.icon }),
    h('span', { class: 'side-label', text: entry.label }),
    iconEl({ class: 'side-chevron', text: 'expand_more' })
  );
  if (entry.key === 'manage' && state.update?.hasUpdate) {
    const chevron = toggle.querySelector('.side-chevron');
    if (chevron) toggle.insertBefore(updateIndicator(), chevron);
    else toggle.append(updateIndicator());
  }

  const inner = h('div', { class: 'side-sub-inner' }, buildSideSubItems(children));

  return h(
    'div',
    { class: `side-group${activeGroup ? ' open' : ''}`, 'data-group': entry.key },
    toggle,
    h('div', { class: 'side-sub' }, inner)
  );
}

function buildSideNavItems() {
  const nodes = [];
  for (const entry of NAV_MENU) {
    if (!navEntryAllowed(entry)) continue;
    if (entry.kind === 'item') {
      nodes.push(sideItem(entry));
    } else {
      const children = entry.children.filter(navEntryAllowed);
      if (children.length) nodes.push(sideGroup(entry, children));
    }
  }
  return nodes;
}

function navSignature() {
  const parts = [];
  for (const entry of NAV_MENU) {
    if (!navEntryAllowed(entry)) continue;
    if (entry.kind === 'item') {
      parts.push(`i:${entry.key}`);
    } else {
      const kids = entry.children.filter(navEntryAllowed).map((c) => `${c.key}:${c.sub}`);
      parts.push(`g:${entry.key}[${kids.join(',')}]`);
    }
  }
  return parts.join('|');
}

function refreshSidebarNav() {
  const nav = document.querySelector('.sidebar .side-nav');
  if (nav) {
    const signature = navSignature();
    if (nav.dataset.signature !== signature) {
      nav.replaceChildren(...buildSideNavItems());
      nav.dataset.signature = signature;
    } else {
      nav.querySelectorAll('.side-group').forEach((groupEl) => {
        const key = groupEl.dataset.group;
        const active = state.view === key;
        groupEl.classList.toggle('open', active);
        const toggle = groupEl.querySelector('.side-item');
        if (toggle) toggle.classList.toggle('active', active);
      });
      nav.querySelectorAll('.side-item[data-nav]').forEach((btn) => {
        btn.classList.toggle('active', state.view === btn.dataset.nav);
      });
      nav.querySelectorAll('.side-sub-item').forEach((btn) => {
        const [key, sub] = btn.dataset.nav.split(':');
        btn.classList.toggle('active', state.view === key && currentSub(key) === sub);
      });
      const ann = nav.querySelector('.side-item[data-nav="announcements"]');
      if (ann) {
        ann.querySelector('.red-dot')?.remove();
        if (state.unreadCount > 0) ann.append(unreadBadge());
      }
    }
    syncUpdateIndicators(nav);
  }
  const brandTitle = document.querySelector('.sidebar .brand-title');
  if (brandTitle) brandTitle.textContent = state.settings.siteName || 'ClassMemos';
  const brandSub = document.querySelector('.sidebar .brand-subtitle');
  if (brandSub) brandSub.textContent = state.settings.subtitle || '';
}

function syncUpdateIndicators(nav = document.querySelector('.sidebar .side-nav')) {
  if (!nav) return;
  const manageToggle = nav.querySelector('.side-item[data-group-toggle="manage"]');
  if (manageToggle) {
    manageToggle.querySelector('.update-dot')?.remove();
    if (state.update?.hasUpdate) {
      const dot = updateIndicator();
      const chevron = manageToggle.querySelector('.side-chevron');
      if (chevron) manageToggle.insertBefore(dot, chevron);
      else manageToggle.append(dot);
    }
  }
  const aboutItem = nav.querySelector('.side-sub-item[data-nav="manage:about"]');
  if (aboutItem) {
    aboutItem.querySelector('.update-dot')?.remove();
    if (state.update?.hasUpdate) aboutItem.append(updateIndicator());
  }
}

function toggleSidebar(button) {
  state.sidebarCollapsed = !state.sidebarCollapsed;
  localStorage.setItem('std_sidebar', state.sidebarCollapsed ? 'collapsed' : 'expanded');
  const aside = document.querySelector('.sidebar');
  if (aside) aside.classList.toggle('collapsed', state.sidebarCollapsed);
  updateDialogArea();
  if (button) {
    button.title = state.sidebarCollapsed ? '展开侧边栏' : '折叠侧边栏';
    button.replaceChildren(iconEl({ text: state.sidebarCollapsed ? 'chevron_right' : 'chevron_left' }));
  }
}

function sidebarFooter() {
  const themeButton = h(
    'md-icon-button',
    {
      title: '切换主题（跟随系统 / 浅色 / 深色）',
      '@click': (e) => {
        const next = cycleTheme();
        e.currentTarget.replaceChildren(iconEl({ text: themeIcon(next) }));
        closeOpenDialogsForSidebarAction();
      }
    },
    iconEl({ text: themeIcon(getTheme()) })
  );

  const me = state.me;
  const userChip = h(
    'span',
    {
      class: 'user-chip',
      title: '查看个人信息',
      role: 'button',
      tabindex: '0',
      '@click': () => openProfileDialog(),
      '@keydown': (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openProfileDialog();
        }
      }
    },
    iconEl({ text: me.group?.icon || 'person' }),
    h('span', { class: 'user-name', text: `${me.displayName || me.username}` })
  );

  const logout = h(
    'md-icon-button',
    {
      title: '退出登录',
      '@click': async () => {
        closeOpenDialogsForSidebarAction();
        await api.logout().catch(() => {});
        state.auth = false;
        state.me = null;
        renderLogin();
        toast('退出登录成功');
      }
    },
    iconEl({ text: 'logout' })
  );

  return h('div', { class: 'sidebar-footer' }, themeButton, userChip, logout);
}

function sidebar() {
  const collapsed = state.sidebarCollapsed;
  const nav = h('nav', { class: 'side-nav' }, buildSideNavItems());
  nav.dataset.signature = navSignature();

  const toggle = h(
    'md-icon-button',
    {
      class: 'sidebar-toggle',
      title: collapsed ? '展开侧边栏' : '折叠侧边栏',
      '@click': (e) => toggleSidebar(e.currentTarget)
    },
    iconEl({ text: collapsed ? 'chevron_right' : 'chevron_left' })
  );

  return h(
    'aside',
    { class: `sidebar${collapsed ? ' collapsed' : ''}` },
    h(
      'div',
      { class: 'sidebar-top' },
      h(
        'div',
        { class: 'brand' },
        h('div', { class: 'brand-logo' }, iconEl({ text: 'event_note' })),
        h(
          'div',
          { class: 'brand-text' },
          h('h1', { class: 'brand-title', text: state.settings.siteName || 'ClassMemos' }),
          h('p', { class: 'brand-subtitle', text: state.settings.subtitle || '' })
        )
      ),
      toggle
    ),
    nav,
    sidebarFooter()
  );
}

function topBar() {
  return h(
    'div',
    { class: 'top-bar' },
    h('h2', { id: 'page-title', text: pageTitle() }),
    h('div', { class: 'spacer' }),
    classSwitcher()
  );
}

function updateUnreadDot() {
  const btn = document.querySelector('.side-item[data-nav="announcements"]');
  if (!btn) return;
  btn.querySelector('.red-dot')?.remove();
  if (state.unreadCount > 0) btn.append(unreadBadge());
}

function footerEl() {
  return h(
    'footer',
    { class: 'site-footer' },
    'Powered by ',
    h('a', {
      href: 'https://github.com/Michaelshenmo/ClassMemos',
      target: '_blank',
      rel: 'noopener noreferrer',
      text: 'ClassMemos'
    }),
    ', ',
    h('a', {
      href: 'https://github.com/Msyark-Studio',
      target: '_blank',
      rel: 'noopener noreferrer',
      text: 'Msyark Studio'
    })
  );
}

/* ------------------------------- Memo helpers ------------------------------- */

function parseMemoLines(content) {
  return String(content ?? '')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((raw, index) => {
      const match = raw.match(/^\s*[#＃]\s*(.*)$/);
      if (match) return { index, homework: false, text: match[1] };
      return { index, homework: true, text: raw };
    });
}



function renderMemoContent(memo, options = {}) {
  const wrap = h('div', {});
  const items = memo.items || [];
  const hasActions = Boolean(options.onEdit || options.onDelete);
  const showCompletion = typeof options.onToggleCompletion === 'function';
  const completions = options.completions || {};
  if (items.length) {
    const list = h('div', { class: 'memo-items' });
    items.forEach((item) => {
      const actions = h('div', { class: 'memo-item-actions' });
      if (options.onEdit) {
        actions.append(
          h(
            'md-icon-button',
            { title: '编辑', '@click': () => options.onEdit(item) },
            iconEl({ text: 'edit' })
          )
        );
      }
      if (options.onDelete) {
        actions.append(
          h(
            'md-icon-button',
            { title: '删除', '@click': () => options.onDelete(item) },
            iconEl({ text: 'delete' })
          )
        );
      }
      const showHead = Boolean(item.subject || hasActions);
      const head = showHead
        ? h(
            'div',
            { class: 'memo-item-head' },
            iconEl({ text: 'assignment' }),
            item.subject ? h('span', { class: 'memo-subject', text: item.subject }) : null,
            h('div', { class: 'spacer' }),
            hasActions ? actions : null
          )
        : null;

      if (!showCompletion) {
        list.append(h('div', { class: 'memo-item' }, head, h('p', { class: 'memo-content', text: item.content })));
        return;
      }

      const lines = item.id ? parseMemoLines(item.content) : [];
      const itemChildren = [head];
      if (!lines.length) {
        itemChildren.push(h('p', { class: 'memo-content', text: item.content }));
      } else {
        const linesWrap = h('div', { class: 'memo-lines' });
        lines.forEach((line) => {
          if (!line.homework) {
            linesWrap.append(
              h(
                'div',
                { class: 'memo-line memo-line-note' },
                h('div', { class: 'memo-line-main' }, h('p', { class: 'memo-content', text: line.text }))
              )
            );
            return;
          }
          const lineIndex = line.index;
          const key = `${item.id}:${lineIndex}`;
          const doneAt = completions[key];
          const checkbox = h('md-checkbox', {
            checked: Boolean(doneAt),
            'aria-label': `标记「${line.text}」为已完成`
          });
          const status = h('div', {
            class: 'memo-completion-time',
            text: doneAt ? `完成时间：${formatDate(doneAt)}` : ''
          });
          const lineEl = h(
            'div',
            { class: `memo-line${doneAt ? ' done' : ''}` },
            h('div', { class: 'memo-line-check' }, checkbox),
            h(
              'div',
              { class: 'memo-line-main' },
              h('p', { class: 'memo-content', text: line.text }),
              status
            )
          );
          let savedChecked = Boolean(doneAt);
          let pending = false;
          checkbox.addEventListener('change', async () => {
            const next = Boolean(checkbox.checked);
            if (pending) {
              checkbox.checked = savedChecked;
              return;
            }
            pending = true;
            try {
              const timestamp = await options.onToggleCompletion(item, lineIndex, next);
              savedChecked = next;
              if (next) {
                status.textContent = `完成时间：${formatDate(timestamp || new Date().toISOString())}`;
                lineEl.classList.add('done');
              } else {
                status.textContent = '';
                lineEl.classList.remove('done');
              }
            } catch (err) {
              checkbox.checked = savedChecked;
              handleError(err);
            } finally {
              pending = false;
            }
          });
          linesWrap.append(lineEl);
        });
        itemChildren.push(linesWrap);
      }
      list.append(h('div', { class: 'memo-item' }, ...itemChildren));
    });
    wrap.append(list);
  }
  if (memo.note) {
    wrap.append(h('div', { class: 'memo-note', text: memo.note }));
  }
  if (!items.length && !memo.note) {
    wrap.append(h('p', { class: 'muted', text: '暂无内容' }));
  }
  return wrap;
}

function memoEditor(initial, { onSave, onCancel }) {
  const items = (initial.items || []).map((i) => ({
    id: i.id || '',
    subject: i.subject || '',
    content: i.content || ''
  }));
  if (!items.length) items.push({ subject: '', content: '' });
  const itemsWrap = h('div', {});

  function renderItems() {
    itemsWrap.replaceChildren();
    items.forEach((item, idx) => {
      const subject = h('md-outlined-text-field', { label: '科目', value: item.subject, supportingText: '例如：语文' });
      const content = h('md-outlined-text-field', {
        label: '作业内容',
        type: 'textarea',
        rows: 2,
        value: item.content
      });
      subject.addEventListener('input', () => (item.subject = subject.value));
      content.addEventListener('input', () => (item.content = content.value));
      const remove = h(
        'md-icon-button',
        {
          class: 'remove-item',
          title: '删除该条',
          '@click': () => {
            items.splice(idx, 1);
            if (!items.length) items.push({ subject: '', content: '' });
            renderItems();
          }
        },
        iconEl({ text: 'delete' })
      );
      itemsWrap.append(h('div', { class: 'editor-item' }, subject, content, remove));
    });
  }
  renderItems();

  const add = h(
    'md-outlined-button',
    {
      '@click': () => {
        items.push({ subject: '', content: '' });
        renderItems();
      }
    },
    iconEl({ slot: 'icon', text: 'add' }),
    '添加作业'
  );

  const note = h('md-outlined-text-field', {
    label: '备注（可选）',
    type: 'textarea',
    rows: 3,
    value: initial.note || ''
  });

  const save = h(
    'md-filled-button',
    {
      '@click': () =>
        onSave({
          items: items
            .map((i) => ({
              ...(i.id ? { id: i.id } : {}),
              subject: i.subject.trim(),
              content: i.content.trim()
            }))
            .filter((i) => i.subject || i.content),
          note: note.value.trim()
        })
    },
    iconEl({ slot: 'icon', text: 'save' }),
    '保存'
  );

  const cancel = onCancel
    ? h('md-text-button', { '@click': onCancel }, '取消')
    : null;

  return h(
    'div',
    {},
    h('h4', { style: { margin: '0 0 12px' }, text: '作业条目' }),
    h('p', {
      class: 'muted',
      style: { margin: '0 0 12px' },
      text: '每行一项作业；在行首加 # 可标记该行不是作业，不显示复选框。'
    }),
    itemsWrap,
    h('div', { class: 'editor-actions' }, add),
    h('div', { style: { marginTop: '18px' } }, note),
    h('div', { class: 'editor-actions', style: { marginTop: '16px' } }, save, cancel)
  );
}

/* ------------------------------- Views ------------------------------- */

function openMemoItemDialog(existing) {
  const cls = currentClass();
  formDialog({
    title: existing ? '编辑科目' : '添加科目',
    fields: [
      {
        key: 'subject',
        label: '科目',
        value: existing ? existing.subject || '' : '',
        supportingText: '例如：语文'
      },
      {
        key: 'content',
        label: '作业内容',
        type: 'textarea',
        rows: 4,
        value: existing ? existing.content || '' : '',
        supportingText: '每行一项作业；行首加 # 表示该行不是作业'
      }
    ],
    submitText: existing ? '保存' : '添加',
    onSubmit: async (values) => {
      const subject = String(values.subject || '').trim();
      const content = String(values.content || '').trim();
      if (!subject && !content) {
        toast('科目和内容不能同时为空', true);
        return false;
      }
      try {
        if (existing) await api.updateMemoItem(cls.id, existing.id, { subject, content });
        else await api.addMemoItem(cls.id, { subject, content });
      } catch (err) {
        if (err && err.status === 401) {
          handleError(err);
          return false;
        }
        throw new Error(err?.message || (existing ? '保存失败' : '添加失败'));
      }
      toast(existing ? '已保存' : '科目已添加');
      refreshContent();
      return true;
    }
  });
}

function openMemoNoteDialog() {
  const cls = currentClass();
  const memo = state.today?.memo;
  formDialog({
    title: '编辑备注',
    fields: [
      { key: 'note', label: '备注', type: 'textarea', rows: 4, value: memo ? memo.note || '' : '' }
    ],
    submitText: '保存',
    onSubmit: async (values) => {
      let res;
      try {
        res = await api.saveMemoNote(cls.id, String(values.note || '').trim());
      } catch (err) {
        if (err && err.status === 401) {
          handleError(err);
          return false;
        }
        throw new Error(err?.message || '保存失败');
      }
      toast(res && res.memo ? '备注已保存' : '备注已清空');
      refreshContent();
      return true;
    }
  });
}

async function deleteMemoItem(item) {
  const cls = currentClass();
  const ok = await confirmDialog(`确定删除科目「${item.subject || '未命名'}」吗？`);
  if (!ok) return;
  try {
    await api.deleteMemoItem(cls.id, item.id);
    toast('已删除');
    refreshContent();
  } catch (err) {
    handleError(err);
  }
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('无法加载图片'));
    img.src = src;
  });
}

async function prepareAiImage(file) {
  if (!file || !String(file.type || '').startsWith('image/')) {
    throw new Error('请选择图片文件');
  }
  if (file.size > 20 * 1024 * 1024) {
    throw new Error('图片不能超过 20MB');
  }
  const dataUrl = await readFileAsDataUrl(file);
  const img = await loadImageElement(dataUrl);
  const sourceWidth = img.naturalWidth || img.width;
  const sourceHeight = img.naturalHeight || img.height;
  const maxDim = 1600;
  const scale = Math.min(1, maxDim / Math.max(sourceWidth, sourceHeight, 1));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return dataUrl;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  try {
    return canvas.toDataURL('image/jpeg', 0.85);
  } catch {
    return dataUrl;
  }
}

function aiCreditsText(ai) {
  if (!ai) return '本周已消耗 0 credits · 剩余：0 credits';
  const used = formatCredits(ai.usedCredits);
  if (ai.unlimited) {
    return `本周已消耗 ${used} credits · 剩余：无限制`;
  }
  return `本周已消耗 ${used} credits · 剩余：${formatCredits(ai.remainingCredits)} credits（每周额度 ${formatCredits(ai.quota)}）`;
}

function renderAiHighlightedText(text, corrections) {
  const wrap = h('span', {});
  const source = String(text || '');
  if (!source) return wrap;
  const list = Array.isArray(corrections)
    ? [...corrections]
        .filter((c) => c && c.corrected)
        .sort((a, b) => String(b.corrected).length - String(a.corrected).length)
    : [];
  if (!list.length) {
    wrap.append(document.createTextNode(source));
    return wrap;
  }
  let parts = [{ text: source, mark: null }];
  for (const correction of list) {
    const target = String(correction.corrected);
    if (!target) continue;
    const next = [];
    for (const part of parts) {
      if (part.mark) {
        next.push(part);
        continue;
      }
      let cursor = 0;
      while (cursor <= part.text.length) {
        const idx = part.text.indexOf(target, cursor);
        if (idx === -1) {
          next.push({ text: part.text.slice(cursor), mark: null });
          break;
        }
        if (idx > cursor) next.push({ text: part.text.slice(cursor, idx), mark: null });
        next.push({ text: target, mark: correction });
        cursor = idx + target.length;
      }
    }
    parts = next;
  }
  for (const part of parts) {
    if (!part.text) continue;
    if (part.mark) {
      const tip = `原文：${part.mark.original}${part.mark.reason ? `（${part.mark.reason}）` : ''}`;
      wrap.append(h('mark', { class: 'ai-correction', title: tip, text: part.text }));
    } else {
      wrap.append(document.createTextNode(part.text));
    }
  }
  return wrap;
}

function openAiOcrDialog() {
  const cls = currentClass();
  if (!cls) return;

  let aiState = state.me?.ai || {
    enabled: false,
    allowed: false,
    unlimited: false,
    quota: 0,
    usedCredits: 0,
    remainingCredits: 0
  };
  let selectedImage = null;
  let step = 'upload';
  let processing = false;
  let closed = false;
  let lastResult = null;
  let lastUsage = null;
  let lastLogId = null;
  let lastError = '';

  const headline = h('div', { slot: 'headline', text: 'AI 智能录入 · 选择图片' });
  const content = h('div', { slot: 'content', class: 'dialog-form ai-ocr-dialog' });
  const actions = h('div', { slot: 'actions' });
  const fileInput = h('input', {
    type: 'file',
    accept: 'image/*',
    style: { display: 'none' }
  });
  document.body.append(fileInput);

  const dlg = h('md-dialog', {}, headline, content, actions);
  document.body.append(dlg);
  const setLocked = (locked) => {
    if (locked) dlg.setAttribute('data-locked', '');
    else dlg.removeAttribute('data-locked');
  };
  dlg.addEventListener('cancel', (event) => {
    if (dlg.hasAttribute('data-locked')) event.preventDefault();
  });
  dlg.addEventListener('closed', () => {
    closed = true;
    fileInput.remove();
    dlg.remove();
  });
  const preventFileDrop = (event) => {
    if (event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files')) {
      event.preventDefault();
    }
  };
  content.addEventListener('dragover', preventFileDrop);
  content.addEventListener('drop', preventFileDrop);

  const canUseAi = () => aiState.unlimited || aiState.remainingCredits > 0;

  async function handleFileSelection(file) {
    if (!file) return;
    try {
      selectedImage = await prepareAiImage(file);
      step = 'preview';
      renderPreview();
    } catch (err) {
      toast(err.message || '读取图片失败', true);
    }
  }

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = '';
    await handleFileSelection(file);
  });

  function renderUpload() {
    setLocked(false);
    headline.textContent = 'AI 智能录入 · 选择图片';
    const uploadBox = h(
      'div',
      { class: 'ai-upload-box' },
      h(
        'md-filled-tonal-button',
        { '@click': () => fileInput.click() },
        iconEl({ slot: 'icon', text: 'photo_camera' }),
        '选择图片'
      ),
      h('div', { class: 'ai-upload-hint', text: '或将图片拖到此处' })
    );
    const hasFiles = (event) =>
      Boolean(event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files'));
    uploadBox.addEventListener('dragenter', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      uploadBox.classList.add('drag-over');
    });
    uploadBox.addEventListener('dragover', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      uploadBox.classList.add('drag-over');
    });
    uploadBox.addEventListener('dragleave', (event) => {
      if (event.relatedTarget && uploadBox.contains(event.relatedTarget)) return;
      uploadBox.classList.remove('drag-over');
    });
    uploadBox.addEventListener('drop', async (event) => {
      event.preventDefault();
      uploadBox.classList.remove('drag-over');
      const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
      await handleFileSelection(file);
    });
    content.replaceChildren(
      h('p', { class: 'muted', text: '选择图片或将图片拖到下方框内，确认图片后再开始 AI 识别。' }),
      h('p', { class: 'ai-credits-line', text: aiCreditsText(aiState) }),
      uploadBox
    );
    actions.replaceChildren(
      h('md-text-button', { '@click': () => dlg.close('cancel') }, '取消'),
      h(
        'md-filled-button',
        { '@click': () => fileInput.click() },
        iconEl({ slot: 'icon', text: 'photo_camera' }),
        '选择图片'
      )
    );
  }

  function renderPreview() {
    setLocked(false);
    step = 'preview';
    headline.textContent = 'AI 智能录入 · 确认图片';
    const allowed = canUseAi();
    const nodes = [
      h('div', { class: 'ai-ocr-preview' }, h('img', { src: selectedImage, alt: '待识别备忘录图片' })),
      h('p', { class: 'ai-credits-line', text: aiCreditsText(aiState) }),
      h('p', { class: 'muted', text: '确认后将开始 AI 识别，并立即扣除本次调用消耗的 credits。' })
    ];
    if (!allowed) {
      nodes.push(h('p', { class: 'error-text', text: '本周 AI 使用额度已用完或为 0，无法开始识别。' }));
    }
    content.replaceChildren(...nodes);
    actions.replaceChildren(
      h('md-text-button', { '@click': () => dlg.close('cancel') }, '取消'),
      h('md-outlined-button', { '@click': () => fileInput.click() }, '重新选择'),
      h(
        'md-filled-button',
        { disabled: !allowed || processing, '@click': () => void runOcr() },
        iconEl({ slot: 'icon', text: 'smart_toy' }),
        '开始识别'
      )
    );
  }

  function renderProcessing() {
    setLocked(true);
    headline.textContent = 'AI 智能录入 · 识别中';
    content.replaceChildren(
      h(
        'div',
        { class: 'device-login-loading' },
        h('md-circular-progress', { indeterminate: true, 'aria-label': 'AI 识别中' }),
        'AI 正在识别图片中的备忘录，请稍候…'
      ),
      h('p', { class: 'ai-credits-line', text: aiCreditsText(aiState) })
    );
    actions.replaceChildren();
  }

  function renderError() {
    setLocked(false);
    step = 'error';
    headline.textContent = 'AI 智能录入 · 识别失败';
    const usageText = lastUsage
      ? `本次已消耗 ${formatCredits(lastUsage.credits)} credits · `
      : '';
    content.replaceChildren(
      ...(selectedImage
        ? [h('div', { class: 'ai-ocr-preview ai-ocr-preview-small' }, h('img', { src: selectedImage, alt: '待识别备忘录图片' }))]
        : []),
      h('p', { class: 'error-text', text: lastError || 'AI 识别失败，请稍后重试' }),
      h('p', { class: 'ai-credits-line', text: `${usageText}${aiCreditsText(aiState)}` })
    );
    actions.replaceChildren(
      h('md-text-button', { '@click': () => dlg.close('cancel') }, '取消'),
      h('md-outlined-button', { '@click': () => fileInput.click() }, '重新选择'),
      h(
        'md-filled-button',
        { disabled: !canUseAi(), '@click': () => renderPreview() },
        iconEl({ slot: 'icon', text: 'refresh' }),
        '返回重试'
      )
    );
  }

  function renderResult() {
    setLocked(false);
    step = 'result';
    headline.textContent = 'AI 智能录入 · 确认更改';
    const result = lastResult || { items: [], note: '', corrections: [] };
    const corrections = result.corrections || [];
    const currentMemo = state.today?.memo || null;
    const currentItems = currentMemo?.items || [];
    const currentNote = currentMemo?.note || '';

    const proposedNodes = result.items.map((item) => {
      const subject = String(item.subject || '').trim();
      const content = String(item.content || '').trim();
      return h(
        'div',
        { class: 'ai-proposal-item' },
        h(
          'div',
          { class: 'ai-proposal-head' },
          h(
            'span',
            { class: 'ai-proposal-subject' },
            renderAiHighlightedText(subject || '未分类', corrections)
          ),
          h('span', { class: 'ai-change-badge ai-change-new', text: '新增' })
        ),
        h(
          'p',
          { class: 'ai-proposal-content' },
          renderAiHighlightedText(content || '（空）', corrections)
        )
      );
    });

    const note = String(result.note || '').trim();
    const hasNoteAddition = Boolean(note);
    const noteBadge = hasNoteAddition ? (currentNote ? '追加' : '新增') : '未变化';
    const noteBadgeClass = hasNoteAddition ? 'ai-change-new' : 'ai-change-same';
    const hasNonHomework = result.items.some((item) =>
      parseMemoLines(item.content).some((line) => !line.homework)
    );

    const nodes = [
      h(
        'div',
        { class: 'ai-warning' },
        iconEl({ text: 'warning' }),
        h('span', { text: 'AI 可能会出错，请务必仔细核对' })
      ),
      h('p', {
        class: 'muted',
        text: '确认后会将识别出的作业追加到今日备忘录，不会修改已有作业；识别出的备注会追加在原备注后面：'
      }),
      currentItems.length
        ? h('p', {
            class: 'muted',
            text: `现有 ${currentItems.length} 项作业将保持不变。`
          })
        : null,
      hasNonHomework
        ? h('p', { class: 'muted', text: '以 # 开头的行会保留为非作业，不参与完成勾选。' })
        : null,
      h(
        'div',
        { class: 'ai-proposal-list' },
        ...(proposedNodes.length
          ? proposedNodes
          : [h('p', { class: 'muted', text: '未识别到科目条目' })])
      ),
      note || currentNote
        ? h(
            'div',
            { class: 'ai-proposal-item ai-proposal-note' },
            h(
              'div',
              { class: 'ai-proposal-head' },
              h('span', { class: 'ai-proposal-subject', text: '备注' }),
              h('span', { class: `ai-change-badge ${noteBadgeClass}`, text: noteBadge })
            ),
            currentNote
              ? h(
                  'p',
                  { class: 'ai-proposal-content' },
                  h('span', { class: 'ai-note-label', text: '原备注：' }),
                  currentNote
                )
              : null,
            note
              ? h(
                  'p',
                  { class: 'ai-proposal-content' },
                  h('span', {
                    class: 'ai-note-label',
                    text: currentNote ? '追加备注：' : '新增备注：'
                  }),
                  renderAiHighlightedText(note, corrections)
                )
              : h('p', {
                  class: 'ai-proposal-content muted',
                  text: '不追加备注，原备注保持不变'
                })
          )
        : null,
      corrections.length
        ? h(
            'div',
            { class: 'ai-corrections' },
            h('h4', { text: 'AI 已更正以下明显错误（高亮部分）' }),
            ...corrections.map((correction) =>
              h(
                'div',
                { class: 'ai-correction-item' },
                h('span', { class: 'ai-correction-original', text: correction.original }),
                h('span', { text: ' → ' }),
                h('mark', { class: 'ai-correction', text: correction.corrected }),
                correction.reason
                  ? h('span', { class: 'muted', text: `（${correction.reason}）` })
                  : null
              )
            )
          )
        : null,
      h('p', {
        class: 'ai-credits-line',
        text: `${lastUsage ? `本次消耗 ${formatCredits(lastUsage.credits)} credits · ` : ''}${aiCreditsText(aiState)}`
      })
    ].filter(Boolean);
    content.replaceChildren(...nodes);

    const applyButton = h(
      'md-filled-button',
      {
        '@click': async () => {
          if (!lastLogId) {
            toast('缺少 AI 使用记录，无法应用', true);
            return;
          }
          applyButton.disabled = true;
          try {
            const data = await api.aiApplyOcr(lastLogId);
            if (data?.memo && state.today) state.today.memo = data.memo;
            if (data?.ai) {
              aiState = data.ai;
              if (state.me) state.me.ai = data.ai;
            }
            toast('今日备忘录已追加');
            dlg.close('ok');
            refreshContent();
          } catch (err) {
            applyButton.disabled = false;
            handleError(err);
          }
        }
      },
      iconEl({ slot: 'icon', text: 'check' }),
      '确认应用'
    );
    actions.replaceChildren(
      h('md-text-button', { '@click': () => dlg.close('cancel') }, '放弃更改'),
      applyButton
    );
  }

  async function runOcr() {
    if (processing || !selectedImage) return;
    if (!canUseAi()) {
      toast('本周 AI 使用额度已用完', true);
      return;
    }
    processing = true;
    renderProcessing();
    try {
      const data = await api.aiOcrMemo({ classId: cls.id, image: selectedImage });
      if (data.ai) {
        aiState = data.ai;
        if (state.me) state.me.ai = data.ai;
      }
      if (closed) return;
      lastResult = data.result;
      lastUsage = data.usage || null;
      lastLogId = data.logId || null;
      processing = false;
      renderResult();
    } catch (err) {
      if (err?.data?.ai) {
        aiState = err.data.ai;
        if (state.me) state.me.ai = err.data.ai;
      }
      if (err?.data?.usage) lastUsage = err.data.usage;
      if (closed) return;
      if (err?.status === 401) {
        dlg.close('cancel');
        handleError(err);
        return;
      }
      lastError = err?.message || 'AI 识别失败，请稍后重试';
      processing = false;
      renderError();
    }
  }

  dlg.show();
  renderUpload();
  api.aiStatus()
    .then((data) => {
      if (data?.ai) {
        aiState = data.ai;
        if (state.me) state.me.ai = data.ai;
        if (!processing && !closed) {
          if (step === 'upload') renderUpload();
          else if (step === 'preview') renderPreview();
        }
      }
    })
    .catch(() => {});
}

async function renderToday(main) {
  const cls = currentClass();
  if (!cls) {
    main.append(emptyState('class', '你还没有被分配到任何班级，请联系管理员。'));
    return;
  }

  let data;
  try {
    data = await api.getMemo(cls.id);
  } catch (err) {
    handleError(err);
    return;
  }
  state.today = data;
  const memo = data.memo;
  const canEdit = can('memo.edit_today');
  const canViewCompletions = can('memo.view_completions');
  const ai = state.me?.ai;
  const canAiOcr = canEdit && ai?.enabled === true && ai?.allowed === true;
  const headerActions = [];
  if (canEdit) {
    if (canAiOcr) {
      headerActions.push(
        h(
          'md-filled-tonal-button',
          {
            class: 'ai-ocr-trigger ai-gradient-button',
            '@click': () => openAiOcrDialog()
          },
          iconEl({ slot: 'icon', text: 'smart_toy' }),
          '识别图片'
        )
      );
    }
    headerActions.push(
      h(
        'md-filled-tonal-button',
        { '@click': () => openMemoItemDialog(null) },
        iconEl({ slot: 'icon', text: 'add' }),
        '添加科目'
      ),
      h(
        'md-outlined-button',
        { '@click': () => openMemoNoteDialog() },
        iconEl({ slot: 'icon', text: 'edit_note' }),
        '编辑备注'
      )
    );
  }
  if (canViewCompletions && memo) {
    headerActions.push(
      h(
        'md-outlined-button',
        { '@click': () => openTodayCompletionsDialog(memo) },
        iconEl({ slot: 'icon', text: 'fact_check' }),
        '完成情况'
      )
    );
  }

  const header = h(
    'div',
    { class: 'card-head' },
    iconEl({ text: 'today' }),
    h('h3', { text: `${cls.name} · 今日备忘录` }),
    h('div', { class: 'spacer' }),
    headerActions.length ? h('div', { class: 'actions' }, ...headerActions) : null
  );

  const card = h('section', { class: 'card' }, header);

  if (memo) {
    card.append(
      h(
        'div',
        { class: 'memo-meta' },
        h('span', { class: 'memo-date-badge' }, iconEl({ text: 'calendar_today', style: { fontSize: '18px' } }), formatDay(memo.date)),
        h('span', { text: `最后更新：${formatDate(memo.updatedAt)}` }),
        memo.authorName ? h('span', { text: `编辑者：${memo.authorName}` }) : null
      ),
      renderMemoContent(memo, {
        ...(canEdit ? { onEdit: (item) => openMemoItemDialog(item), onDelete: deleteMemoItem } : {}),
        completions: data.completions || {},
        onToggleCompletion: async (item, lineIndex, completed) => {
          const res = await api.setMemoCompletion(cls.id, item.id, lineIndex, completed);
          const timestamp = completed ? res?.completedAt || new Date().toISOString() : '';
          const key = `${item.id}:${lineIndex}`;
          if (!data.completions) data.completions = {};
          if (timestamp) data.completions[key] = timestamp;
          else delete data.completions[key];
          return timestamp;
        }
      })
    );
  } else {
    card.append(emptyState('event_available', '今日暂无备忘录。'));
  }

  main.append(card);
}

function historyRow(memo) {
  const cls = currentClass();
  const expanded = state.history.expanded.has(memo.id);

  const chevron = iconEl({ text: expanded ? 'expand_more' : 'chevron_right' });
  const countPill = h('span', { class: 'count-pill', text: `${(memo.items || []).length} 项作业` });

  const bodyInner = h('div', { class: 'history-body-inner' });
  const body = h(
    'div',
    { class: `history-body${expanded ? ' expanded' : ''}` },
    bodyInner
  );

  function renderBody() {
    bodyInner.replaceChildren();
    if (state.history.editingId === memo.id) {
      bodyInner.append(
        memoEditor(memo, {
          onSave: async (payload) => {
            try {
              const res = await api.updateHistory(cls.id, memo.id, payload);
              if (res && res.memo) {
                memo.items = res.memo.items;
                memo.note = res.memo.note;
                memo.updatedAt = res.memo.updatedAt;
              }
              toast('历史备忘录已更新');
              state.history.editingId = null;
              countPill.textContent = `${(memo.items || []).length} 项作业`;
              renderBody();
            } catch (err) {
              handleError(err);
            }
          },
          onCancel: () => {
            state.history.editingId = null;
            renderBody();
          }
        })
      );
      return;
    }

    bodyInner.append(renderMemoContent(memo));
    const actions = h('div', { class: 'editor-actions', style: { marginTop: '14px' } });
    if (can('memo.view_completions')) {
      actions.append(
        h(
          'md-outlined-button',
          { '@click': () => openHistoryCompletionsDialog(memo) },
          iconEl({ slot: 'icon', text: 'fact_check' }),
          '完成情况'
        )
      );
    }
    if (can('memo.edit_history')) {
      actions.append(
        h(
          'md-outlined-button',
          {
            '@click': () => {
              state.history.editingId = memo.id;
              renderBody();
            }
          },
          iconEl({ slot: 'icon', text: 'edit' }),
          '修改'
        )
      );
    }
    if (can('memo.delete_history')) {
      actions.append(
        h(
          'md-text-button',
          {
            '@click': async () => {
              const ok = await confirmDialog(`确定删除 ${formatDay(memo.date)} 的历史备忘录吗？`);
              if (!ok) return;
              try {
                await api.deleteHistory(cls.id, memo.id);
                toast('已删除');
                state.history.items = state.history.items.filter((m) => m.id !== memo.id);
                state.history.total = Math.max(0, state.history.total - 1);
                row.remove();
                if (!state.history.items.length) refreshContent();
              } catch (err) {
                handleError(err);
              }
            }
          },
          iconEl({ slot: 'icon', text: 'delete' }),
          '删除'
        )
      );
    }
    if (actions.childNodes.length) bodyInner.append(actions);
  }

  const head = h(
    'div',
    {
      class: 'history-head',
      '@click': () => {
        const open = body.classList.contains('expanded');
        if (open) {
          body.classList.remove('expanded');
          state.history.expanded.delete(memo.id);
          if (state.history.editingId === memo.id) state.history.editingId = null;
          chevron.textContent = 'chevron_right';
        } else {
          body.classList.add('expanded');
          state.history.expanded.add(memo.id);
          chevron.textContent = 'expand_more';
          renderBody();
        }
      }
    },
    chevron,
    iconEl({ text: 'event_note' }),
    h('span', { class: 'history-date', text: formatDay(memo.date) }),
    countPill
  );

  const row = h('div', { class: 'history-row' }, head, body);
  if (expanded) renderBody();
  return row;
}

function openCompletionsDialog(memo, loadCompletions) {
  const body = h('div', { class: 'completion-dialog-body' }, loadingBlock('正在加载完成情况'));
  const dlg = h(
    'md-dialog',
    {},
    h('div', { slot: 'headline', text: `完成情况 · ${formatDay(memo.date)}` }),
    h('div', { slot: 'content', class: 'dialog-form completion-dialog' }, body),
    h(
      'div',
      { slot: 'actions' },
      h('md-filled-button', { '@click': () => dlg.close('ok') }, '关闭')
    )
  );
  document.body.append(dlg);
  dlg.addEventListener('closed', () => dlg.remove());
  dlg.show();

  loadCompletions()
    .then((data) => {
      const items = data.items || [];
      const students = data.students || [];
      const allLines = items.flatMap((item) =>
        (item.lines || []).map((line) => ({ ...line, itemId: item.id }))
      );
      const homeworkLines = allLines.filter((line) => line.homework);
      let searchQuery = '';
      const search = h('md-outlined-text-field', {
        class: 'completion-search',
        label: '搜索学号或姓名'
      });
      const studentList = h('div', { class: 'completion-student-list' });

      const renderStudentRows = () => {
        studentList.replaceChildren();
        const query = searchQuery.trim().toLowerCase();
        const filtered = query
          ? students.filter((student) =>
              `${student.username || ''} ${student.displayName || ''}`.toLowerCase().includes(query)
            )
          : students;
        if (!filtered.length) {
          studentList.append(
            h('p', { class: 'muted', style: { margin: '0' }, text: '没有找到匹配的学生。' })
          );
          return;
        }
        filtered.forEach((student) => {
          const done = homeworkLines.filter((line) => student.completions?.[line.key]).length;
          const allDone = homeworkLines.length > 0 && done === homeworkLines.length;
          const name = student.displayName || student.username;
          const showUsername = student.username && student.username !== name;
          studentList.append(
            h(
              'button',
              {
                type: 'button',
                class: 'completion-student-row',
                '@click': () => renderStudentDetail(student)
              },
              h(
                'div',
                { class: 'completion-student-info' },
                h('span', { class: 'completion-student-name', text: name }),
                showUsername
                  ? h('span', { class: 'completion-student-id', text: student.username })
                  : null
              ),
              h('span', {
                class: `completion-student-count${allDone ? ' all-done' : ''}`,
                text: `${done}/${homeworkLines.length} 已完成`
              }),
              iconEl({ text: 'chevron_right' })
            )
          );
        });
      };

      search.addEventListener('input', () => {
        searchQuery = search.value;
        renderStudentRows();
      });

      const renderStudentList = () => {
        body.replaceChildren();
        body.append(
          h('p', {
            class: 'muted',
            style: { margin: '0' },
            text: `共 ${students.length} 名学生 · ${homeworkLines.length} 项作业`
          })
        );
        if (!students.length) {
          body.append(h('p', { class: 'muted', style: { margin: '0' }, text: '当前班级暂无学生。' }));
          return;
        }
        body.append(search, studentList);
        renderStudentRows();
      };

      const renderStudentDetail = (student) => {
        body.replaceChildren();
        const name = student.displayName || student.username;
        const done = homeworkLines.filter((line) => student.completions?.[line.key]).length;
        const back = h(
          'md-text-button',
          { '@click': renderStudentList },
          iconEl({ slot: 'icon', text: 'chevron_left' }),
          '返回学生列表'
        );
        body.append(
          h(
            'div',
            { class: 'completion-detail-bar' },
            back,
            h('div', { class: 'spacer' }),
            h('span', { class: 'muted', text: `${done}/${homeworkLines.length} 已完成` })
          ),
          h(
            'div',
            { class: 'completion-detail-student' },
            h('span', { class: 'completion-detail-name', text: name }),
            student.username && student.username !== name
              ? h('span', { class: 'muted', text: student.username })
              : null
          )
        );
        if (!items.length) {
          body.append(h('p', { class: 'muted', text: '该历史备忘录没有作业条目。' }));
          return;
        }
        const list = h('div', { class: 'completion-detail-list' });
        items.forEach((item) => {
          const itemLines = item.lines || [];
          const itemEl = h(
            'div',
            { class: 'completion-detail-item' },
            h(
              'div',
              { class: 'completion-detail-item-head' },
              iconEl({ text: 'assignment' }),
              h('span', { class: 'memo-subject', text: item.subject || '未命名科目' })
            )
          );
          if (!itemLines.length) {
            itemEl.append(h('p', { class: 'muted', style: { margin: '0' }, text: '无作业内容' }));
          } else {
            const linesEl = h('div', { class: 'completion-detail-lines' });
            itemLines.forEach((line) => {
              if (!line.homework) {
                linesEl.append(
                  h(
                    'div',
                    { class: 'completion-detail-line completion-detail-line-note' },
                    h(
                      'div',
                      { class: 'completion-detail-line-head' },
                      h('span', { class: 'completion-detail-line-text', text: line.text })
                    )
                  )
                );
                return;
              }
              const completedAt = student.completions?.[line.key] || '';
              const isDone = Boolean(completedAt);
              linesEl.append(
                h(
                  'div',
                  { class: `completion-detail-line${isDone ? ' done' : ''}` },
                  h(
                    'div',
                    { class: 'completion-detail-line-head' },
                    h('span', { class: 'completion-detail-line-text', text: line.text }),
                    h('span', {
                      class: `completion-detail-status ${isDone ? 'done' : 'todo'}`,
                      text: isDone ? '已完成' : '未完成'
                    })
                  ),
                  h('div', {
                    class: 'completion-detail-time',
                    text: isDone ? `完成时间：${formatDate(completedAt)}` : '完成时间：—'
                  })
                )
              );
            });
            itemEl.append(linesEl);
          }
          list.append(itemEl);
        });
        body.append(list);
      };

      renderStudentList();
    })
    .catch((err) => {
      body.replaceChildren(
        h('p', { class: 'error-text', text: err?.message || '加载完成情况失败' })
      );
      toast(err?.message || '加载完成情况失败', true);
    });
}

function openHistoryCompletionsDialog(memo) {
  const cls = currentClass();
  if (!cls) return;
  openCompletionsDialog(memo, () => api.historyCompletions(cls.id, memo.id));
}

function openTodayCompletionsDialog(memo) {
  const cls = currentClass();
  if (!cls) return;
  openCompletionsDialog(memo, () => api.todayCompletions(cls.id));
}

async function renderHistory(main) {
  const cls = currentClass();
  if (!cls) {
    main.append(emptyState('class', '你还没有被分配到任何班级。'));
    return;
  }

  const hstate = state.history;
  let data;
  try {
    data = await api.history(cls.id, {
      page: hstate.page,
      pageSize: hstate.pageSize,
      from: hstate.from,
      to: hstate.to
    });
  } catch (err) {
    handleError(err);
    return;
  }
  state.history.items = data.items;
  state.history.total = data.total;

  const from = h('md-outlined-text-field', { label: '起始日期', type: 'date', value: hstate.from });
  const to = h('md-outlined-text-field', { label: '结束日期', type: 'date', value: hstate.to });
  const query = h(
    'md-filled-tonal-button',
    {
      '@click': () => {
        state.history.from = from.value;
        state.history.to = to.value;
        state.history.page = 1;
        state.history.expanded = new Set();
        refreshContent();
      }
    },
    iconEl({ slot: 'icon', text: 'filter_alt' }),
    '筛选'
  );
  const reset = h(
    'md-text-button',
    {
      '@click': () => {
        state.history.from = '';
        state.history.to = '';
        state.history.page = 1;
        refreshContent();
      }
    },
    '重置'
  );

  const card = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-head' }, iconEl({ text: 'history' }), h('h3', { text: `${cls.name} · 历史备忘录` })),
    h('div', { class: 'filter-bar' }, from, to, query, reset)
  );

  if (!state.history.items.length) {
    card.append(emptyState('history_toggle_off', '没有找到历史备忘录。'));
  } else {
    state.history.items.forEach((memo) => card.append(historyRow(memo)));
    const totalPages = Math.max(1, Math.ceil(state.history.total / hstate.pageSize));
    card.append(pagination(hstate.page, totalPages, (page) => {
      state.history.page = page;
      state.history.expanded = new Set();
      refreshContent();
    }));
  }

  main.append(card);
}

function pagination(page, totalPages, onChange) {
  return h(
    'div',
    { class: 'pagination' },
    h(
      'md-outlined-button',
      { disabled: page <= 1, '@click': () => onChange(page - 1) },
      iconEl({ slot: 'icon', text: 'chevron_left' }),
      '上一页'
    ),
    h('span', { class: 'muted', text: `第 ${page} / ${totalPages} 页` }),
    h(
      'md-outlined-button',
      { disabled: page >= totalPages, '@click': () => onChange(page + 1) },
      '下一页',
      iconEl({ slot: 'icon', text: 'chevron_right' })
    )
  );
}

function renderAnnouncementContent(item, extraClass = '') {
  const className = extraClass.trim();
  if (item.markdown) {
    return h('div', { class: `markdown ${className}`.trim(), html: renderMarkdown(item.content) });
  }
  return h('div', { class: `announcement-text ${className}`.trim(), text: item.content });
}

function announcementDialog(existing) {
  const isEdit = Boolean(existing);
  const canMarkdown = can('announce.markdown');
  const canImportant = can('announce.important');

  const title = h('md-outlined-text-field', {
    class: 'field',
    label: '公告标题',
    value: isEdit ? existing.title : '',
    required: true
  });
  const content = h('md-outlined-text-field', {
    class: 'field',
    label: canMarkdown ? '公告内容（支持 Markdown / HTML）' : '公告内容',
    type: 'textarea',
    rows: 6,
    value: isEdit ? existing.content : '',
    supportingText: canMarkdown ? '支持 Markdown 语法与 HTML 标签' : '将以纯文本形式显示'
  });
  const importantSwitch = canImportant
    ? h('md-switch', { selected: isEdit ? Boolean(existing.important) : false })
    : null;

  // Class selection (only when publishing and the user has more than one class).
  const showClasses = !isEdit && state.classes.length > 1;
  const selectedClasses = new Set();
  let classList = null;
  if (showClasses) {
    const cur = currentClass();
    if (cur) selectedClasses.add(cur.id);

    const selectAll = h('md-checkbox', {});
    const boxes = [];
    const list = h('div', { class: 'checkbox-list announcement-class-list' });
    const refresh = () => {
      const total = state.classes.length;
      const count = state.classes.filter((c) => selectedClasses.has(c.id)).length;
      selectAll.checked = total > 0 && count === total;
      selectAll.indeterminate = count > 0 && count < total;
    };
    selectAll.addEventListener('change', () => {
      const value = selectAll.checked;
      state.classes.forEach((c) => {
        if (value) selectedClasses.add(c.id);
        else selectedClasses.delete(c.id);
      });
      boxes.forEach((b) => {
        b.cb.checked = value;
      });
      refresh();
    });
    state.classes.forEach((c) => {
      const cb = h('md-checkbox', { checked: selectedClasses.has(c.id) });
      cb.addEventListener('change', () => {
        if (cb.checked) selectedClasses.add(c.id);
        else selectedClasses.delete(c.id);
        refresh();
      });
      boxes.push({ cb });
      list.append(h('label', {}, cb, h('span', { text: c.name })));
    });
    refresh();
    classList = h(
      'div',
      {},
      h('div', { class: 'muted', text: '发送到班级' }),
      h('div', { class: 'duty-select-all' }, h('label', {}, selectAll, h('span', { text: '全选' }))),
      list
    );
  }

  const errorText = h('p', { class: 'error-text' });
  const save = h(
    'md-filled-button',
    {
      '@click': async () => {
        errorText.textContent = '';
        if (!title.value.trim() || !content.value.trim()) {
          errorText.textContent = '标题和内容不能为空';
          return;
        }
        const payload = { title: title.value, content: content.value };
        if (canImportant) payload.important = Boolean(importantSwitch.selected);

        if (isEdit) {
          try {
            await api.updateAnnouncement(existing.id, payload);
            toast('公告已更新');
            dlg.close('ok');
            refreshContent();
          } catch (err) {
            errorText.textContent = err.message || '保存失败';
          }
          return;
        }

        const classIds = showClasses ? [...selectedClasses] : state.classes.map((c) => c.id);
        if (!classIds.length) {
          errorText.textContent = '请选择至少一个班级';
          return;
        }
        payload.classIds = classIds;
        save.disabled = true;
        try {
          const res = await api.createAnnouncements(payload);
          toast(`公告已发布到 ${res.count || classIds.length} 个班级`);
          dlg.close('ok');
          refreshContent();
        } catch (err) {
          errorText.textContent = err.message || '发布失败';
          save.disabled = false;
        }
      }
    },
    isEdit ? '保存' : '发布'
  );

  const contentEl = h(
    'div',
    { slot: 'content', class: 'dialog-form announcement-dialog-form' },
    title,
    content,
    importantSwitch
      ? h('label', { class: 'switch-field' }, h('span', { class: 'switch-label', text: '设为重要公告' }), importantSwitch)
      : null,
    classList,
    errorText
  );

  const dlg = h(
    'md-dialog',
    {},
    h('div', { slot: 'headline', text: isEdit ? '编辑公告' : '发布公告' }),
    contentEl,
    h('div', { slot: 'actions' }, h('md-text-button', { '@click': () => dlg.close('cancel') }, '取消'), save)
  );
  document.body.append(dlg);
  dlg.addEventListener('closed', () => dlg.remove());
  dlg.show();
}

function markAnnouncementRead(item) {
  if (!item || item.read) return;
  item.read = true;
  state.unreadCount = Math.max(0, state.unreadCount - 1);
  updateUnreadDot();
  api.markAnnouncementRead(item.id).catch(() => {});
}

function openAnnouncementDialog(item) {
  return new Promise((resolve) => {
    const dlg = h(
      'md-dialog',
      {},
      h(
        'div',
        { slot: 'headline' },
        item.important
          ? h('span', { class: 'headline-important' }, iconEl({ text: 'priority_high' }), '重要公告')
          : '班级公告'
      ),
      h(
        'div',
        { slot: 'content', class: 'announcement-dialog' },
        h('h3', { class: 'announcement-dialog-title', text: item.title }),
        h('div', { class: 'announcement-meta', text: `${item.authorName || '未知'} · ${formatDate(item.createdAt)}` }),
        renderAnnouncementContent(item)
      ),
      h('div', { slot: 'actions' }, h('md-filled-button', { '@click': () => dlg.close('ok') }, '我知道了'))
    );
    document.body.append(dlg);
    dlg.addEventListener('closed', () => {
      markAnnouncementRead(item);
      dlg.remove();
      resolve();
    });
    dlg.show();
  });
}

function openImportantAnnouncementsDialog(items) {
  return new Promise((resolve) => {
    const content = h('div', { slot: 'content', class: 'announcement-dialog' });
    items.forEach((item, index) => {
      content.append(
        h(
          'div',
          { class: 'important-item' },
          h('h3', { class: 'announcement-dialog-title', text: item.title }),
          h('div', {
            class: 'announcement-meta',
            text: `${item.authorName || '未知'} · ${formatDate(item.createdAt)}`
          }),
          renderAnnouncementContent(item)
        )
      );
      if (index < items.length - 1) {
        content.append(h('md-divider', { style: { margin: '16px 0' } }));
      }
    });

    const dlg = h(
      'md-dialog',
      {},
      h(
        'div',
        { slot: 'headline' },
        h(
          'span',
          { class: 'headline-important' },
          iconEl({ text: 'priority_high' }),
          `重要公告（${items.length}）`
        )
      ),
      content,
      h('div', { slot: 'actions' }, h('md-filled-button', { '@click': () => dlg.close('ok') }, '我知道了'))
    );
    document.body.append(dlg);
    dlg.addEventListener('closed', () => {
      dlg.remove();
      for (const item of items) markAnnouncementRead(item);
      resolve();
      if (state.view === 'announcements') refreshContent();
    });
    dlg.show();
  });
}

async function refreshAnnouncements({ popup = false, silent = false } = {}) {
  const cls = currentClass();
  if (!cls) {
    state.announcements = [];
    state.unreadCount = 0;
    updateUnreadDot();
    return;
  }
  let data;
  try {
    data = await api.announcements(cls.id);
  } catch (err) {
    if (!silent) handleError(err);
    return;
  }
  state.announcements = data.items || [];
  state.unreadCount = data.unreadCount || 0;
  updateUnreadDot();

  if (popup && !state.importantDialogOpen) {
    const pending = state.announcements.filter((a) => a.important && !a.read);
    if (!pending.length) return;
    // Do not interrupt another open dialog; the next poll will retry.
    if (document.querySelector('md-dialog[open]')) return;
    state.importantDialogOpen = true;
    try {
      await openImportantAnnouncementsDialog(pending);
    } finally {
      state.importantDialogOpen = false;
    }
  }
}

function startAnnouncementPolling() {
  if (state.announcementTimer) return;
  const check = async () => {
    if (!state.auth || !currentClass() || state.announcementPolling || state.importantDialogOpen) return;
    state.announcementPolling = true;
    try {
      await refreshAnnouncements({ popup: true, silent: true });
    } finally {
      state.announcementPolling = false;
    }
  };
  state.announcementTimer = setInterval(check, 10000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void check();
  });
  window.addEventListener('focus', () => void check());
}

async function renderAnnouncements(main) {
  const cls = currentClass();
  if (!cls) {
    main.append(emptyState('class', '你还没有被分配到任何班级。'));
    return;
  }

  await refreshAnnouncements();

  const head = h(
    'div',
    { class: 'card-head' },
    iconEl({ text: 'campaign' }),
    h('h3', { text: `${cls.name} · 公告` }),
    h('div', { class: 'spacer' }),
    can('announce.publish')
      ? h(
          'md-filled-button',
          { '@click': () => announcementDialog(null) },
          iconEl({ slot: 'icon', text: 'add' }),
          '发布公告'
        )
      : null
  );
  const card = h('section', { class: 'card' }, head);

  if (!state.announcements.length) {
    card.append(emptyState('campaign', '暂无班级公告。'));
  } else {
    state.announcements.forEach((item) => {
      const actions = h('div', { class: 'editor-actions' });
      if (can('announce.publish')) {
        actions.append(
          h(
            'md-icon-button',
            {
              title: '编辑',
              '@click': (e) => {
                e.stopPropagation();
                announcementDialog(item);
              }
            },
            iconEl({ text: 'edit' })
          )
        );
        const canDelete = item.authorId === state.me.id || can('announce.delete_others');
        if (canDelete) {
          actions.append(
            h(
              'md-icon-button',
              {
                title: '删除',
                '@click': async (e) => {
                  e.stopPropagation();
                  try {
                    const info = await api.announcementSiblings(item.id);
                    const siblings = (info && info.items) || [];
                    let ok;
                    if (siblings.length > 1) {
                      ok = await confirmBatchDelete(item.title, siblings.map((s) => s.className).filter(Boolean));
                    } else {
                      ok = await confirmDialog(`确定删除公告「${item.title}」吗？`);
                    }
                    if (!ok) return;
                    const res = await api.deleteAnnouncement(item.id);
                    toast(res && res.deleted > 1 ? `已从 ${res.deleted} 个班级删除` : '已删除');
                    refreshContent();
                  } catch (err) {
                    handleError(err);
                  }
                }
              },
              iconEl({ text: 'delete' })
            )
          );
        }
      }
      card.append(
        h(
          'div',
          {
            class: `announcement${item.read ? '' : ' unread'}`,
            '@click': async () => {
              await openAnnouncementDialog(item);
              refreshContent();
            }
          },
          h(
            'div',
            { class: 'announcement-head' },
            item.important ? iconEl({ class: 'important-icon', text: 'priority_high' }) : null,
            h('h4', { class: 'announcement-title', text: item.title }),
            item.read ? null : h('span', { class: 'unread-badge', text: '未读' }),
            actions
          ),
          renderAnnouncementContent(item, 'announcement-body announcement-preview'),
          h('div', {
            class: 'announcement-meta',
            text: `${item.authorName || '未知'} · ${formatDate(item.createdAt)}${
              item.updatedAt && item.updatedAt !== item.createdAt ? '（已编辑）' : ''
            }`
          })
        )
      );
    });
  }

  main.append(card);
}

/* ------------------------------- Duty record ------------------------------- */

async function renderDuty(main) {
  const cls = currentClass();
  if (!cls) {
    main.append(emptyState('class', '你还没有被分配到任何班级。'));
    return;
  }

  let data;
  try {
    data = await api.dutyGet(cls.id);
  } catch (err) {
    handleError(err);
    return;
  }

  const d = state.duty;
  d.date = data.date;
  d.presets = data.presets || [];
  d.groupPresets = data.groupPresets || [];
  d.presetId = data.presetId || '';
  d.members = data.members || [];
  d.attendance = data.attendance || {};
  d.config = data.config || {};
  d.classStudents = data.classStudents || [];
  d.canManage = Boolean(data.canManage);

  d.draftAttendance = {};
  d.draftSelected = {};
  d.draftTasks = {};
  d.members.forEach((m) => {
    d.draftAttendance[m.studentId] = Boolean(d.attendance[m.studentId]);
    d.draftSelected[m.studentId] = true;
    d.draftTasks[m.studentId] = m.taskId || '';
  });
  // Fall back if the persisted sub-view is no longer permitted.
  const allowedViews = new Set(['display']);
  if (can('duty.edit_today')) allowedViews.add('settings');
  if (can('duty.view_groups')) allowedViews.add('groups');
  if (can('duty.edit_task_presets')) allowedViews.add('presets');
  if (can('duty.view_records')) allowedViews.add('records');
  if (can('duty.edit_settings')) allowedViews.add('config');
  if (can('duty.view_code') && d.config.verifyMode === 'dynamic') allowedViews.add('code');
  if (!allowedViews.has(d.view)) d.view = 'display';

  if (d.view === 'display') renderDutyDisplay(main);
  else if (d.view === 'settings') renderDutySettings(main);
  else if (d.view === 'groups') await renderDutyGroups(main);
  else if (d.view === 'presets') renderDutyPresets(main);
  else if (d.view === 'records') await renderDutyRecords(main);
  else if (d.view === 'config') await renderDutyConfig(main);
  else if (d.view === 'code') await renderDutyCode(main);
}

function attendanceDirty() {
  const d = state.duty;
  return d.members.some((m) => Boolean(d.attendance[m.studentId]) !== Boolean(d.draftAttendance[m.studentId]));
}

function updateAttendButton() {
  const btn = document.querySelector('.duty-attend-btn');
  if (!btn) return;
  const d = state.duty;
  const restricted = Boolean(d.config.restrictTime) && !d.config.inTimeWindow;
  btn.disabled = restricted || !attendanceDirty();
}

function openAttendanceDialog() {
  const cls = currentClass();
  const d = state.duty;
  const mode = d.config.verifyMode || 'none';
  const canSelf = can('duty.attend_self');
  const canOthers = can('duty.attend_others');
  const records = d.members
    .filter((m) => (m.studentId === state.me.id ? canSelf : canOthers))
    .map((m) => ({
      studentId: m.studentId,
      qualified: Boolean(d.draftAttendance[m.studentId])
    }));

  const submit = async (credentials) => {
    await api.dutyAttendance(cls.id, { date: d.date, ...credentials, records });
    toast('考勤已保存');
    refreshContent();
  };

  if (mode === 'none') {
    submit({}).catch((err) => handleError(err));
    return;
  }

  if (mode === 'dynamic') {
    formDialog({
      title: '校验动态码',
      fields: [{ key: 'code', label: '请输入 6 位动态码', supportingText: '动态码每 30 秒刷新一次' }],
      submitText: '确认考勤',
      onSubmit: async (values) => {
        try {
          await submit({ code: String(values.code || '').trim() });
        } catch (err) {
          handleError(err);
        }
      }
    });
    return;
  }

  const isLogin = mode === 'login';
  formDialog({
    title: isLogin ? '校验登录密码' : '校验统一密码',
    fields: [
      {
        key: 'password',
        label: isLogin ? '请输入你的登录密码' : '请输入统一密码',
        type: 'password',
        required: true
      }
    ],
    submitText: '确认考勤',
    onSubmit: async (values) => {
      if (!values.password) {
        toast('请输入密码', true);
        return;
      }
      try {
        await submit({ password: values.password });
      } catch (err) {
        handleError(err);
      }
    }
  });
}

function renderDutyDisplay(main) {
  const d = state.duty;
  const card = h(
    'section',
    { class: 'card' },
    h(
      'div',
      { class: 'card-head' },
      iconEl({ text: 'cleaning_services' }),
      h('h3', { text: '今日值日生' }),
      h('div', { class: 'spacer' }),
      h(
        'span',
        { class: 'memo-date-badge' },
        iconEl({ text: 'calendar_today', style: { fontSize: '18px' } }),
        formatDay(d.date)
      )
    )
  );

  if (!d.members.length) {
    card.append(emptyState('cleaning_services', '今日暂未安排值日生。'));
    main.append(card);
    return;
  }

  const canSelf = can('duty.attend_self');
  const canOthers = can('duty.attend_others');
  const showAttendance = canSelf || canOthers;

  const list = h('div', { class: 'duty-list' });
  d.members.forEach((m) => {
    const row = h('div', { class: 'duty-row' });
    if (showAttendance) {
      const isSelf = m.studentId === state.me.id;
      const editable = isSelf ? canSelf : canOthers;
      const cb = h('md-checkbox', {
        checked: Boolean(d.draftAttendance[m.studentId]),
        disabled: !editable
      });
      cb.addEventListener('change', () => {
        d.draftAttendance[m.studentId] = cb.checked;
        updateAttendButton();
      });
      row.append(cb);
    }
    row.append(
      h(
        'div',
        { class: 'duty-info' },
        h('span', { class: 'duty-name', text: m.name || m.username }),
        h('span', { class: 'duty-id muted', text: m.username })
      ),
      h('span', { class: `duty-task${m.taskName ? '' : ' muted'}`, text: m.taskName || '未分配任务' })
    );
    list.append(row);
  });
  card.append(list);

  if (showAttendance) {
    const button = h(
      'md-filled-button',
      { class: 'duty-attend-btn', disabled: true, '@click': () => openAttendanceDialog() },
      iconEl({ slot: 'icon', text: 'task_alt' }),
      '考勤并标记为达标'
    );
    card.append(h('div', { class: 'editor-actions', style: { marginTop: '18px' } }, button));
    updateAttendButton();
    if (d.config.restrictTime && !d.config.inTimeWindow) {
      card.append(
        h('p', {
          class: 'muted',
          text: `当前不在允许打卡时段（${d.config.startTime}–${d.config.endTime}）`
        })
      );
    }
  }

  main.append(card);
}

function renderDutySettings(main) {
  const cls = currentClass();
  const d = state.duty;

  const head = h(
    'div',
    { class: 'card-head' },
    iconEl({ text: 'edit_note' }),
    h('h3', { text: '值日生设置' }),
    h('div', { class: 'spacer' }),
    d.editing
      ? null
      : h(
          'md-filled-tonal-button',
          {
            '@click': () => {
              d.editing = true;
              refreshContent();
            }
          },
          iconEl({ slot: 'icon', text: 'edit' }),
          '编辑值日生'
        )
  );

  const card = h('section', { class: 'card' }, head);

  if (!d.editing) {
    const groupSelect = h('md-outlined-select', {
      label: '值日组'
    });
    groupSelect.append(h('md-select-option', { value: '' }, h('div', { slot: 'headline', text: '自定义' })));
    d.groupPresets.forEach((g) =>
      groupSelect.append(h('md-select-option', { value: g.id }, h('div', { slot: 'headline', text: g.name })))
    );
    groupSelect.value = d.presetId || '';
    groupSelect.addEventListener('change', async () => {
      const value = groupSelect.value;
      const students = value ? [] : d.members.map((m) => ({ studentId: m.studentId, taskId: m.taskId }));
      try {
        await api.dutySave(cls.id, { presetId: value, students });
        toast(value ? '已应用值日组' : '已切换为自定义');
        refreshContent();
      } catch (err) {
        handleError(err);
      }
    });
    card.append(h('div', { class: 'duty-group-select' }, groupSelect));
  }

  if (d.editing) {
    card.append(h('p', { class: 'muted', text: '在班级名单中勾选今日值日生，确定后返回任务设置。' }));

    const checkboxes = [];
    const selectAll = h('md-checkbox', {});
    selectAll.addEventListener('change', () => {
      const value = selectAll.checked;
      d.classStudents.forEach((s) => {
        d.draftSelected[s.id] = value;
      });
      checkboxes.forEach((cb) => {
        cb.checked = value;
      });
    });
    card.append(
      h('div', { class: 'duty-select-all' }, h('label', {}, selectAll, h('span', { text: '全选' })))
    );

    const list = h('div', { class: 'checkbox-list duty-picker' });
    d.classStudents.forEach((s) => {
      const cb = h('md-checkbox', { checked: Boolean(d.draftSelected[s.id]) });
      cb.addEventListener('change', () => {
        d.draftSelected[s.id] = cb.checked;
        const total = d.classStudents.length;
        const selected = d.classStudents.filter((x) => d.draftSelected[x.id]).length;
        selectAll.checked = selected === total && total > 0;
        selectAll.indeterminate = selected > 0 && selected < total;
      });
      checkboxes.push(cb);
      list.append(h('label', {}, cb, h('span', { text: `${s.name || s.username}（${s.username}）` })));
    });
    if (!d.classStudents.length) list.append(h('span', { class: 'muted', text: '班级暂无学生。' }));
    card.append(list);
    // reflect current selection in the select-all box
    {
      const total = d.classStudents.length;
      const selected = d.classStudents.filter((x) => d.draftSelected[x.id]).length;
      selectAll.checked = total > 0 && selected === total;
      selectAll.indeterminate = selected > 0 && selected < total;
    }
    card.append(
      h(
        'div',
        { class: 'editor-actions', style: { marginTop: '16px' } },
        h(
          'md-filled-button',
          {
            '@click': async () => {
              const students = d.classStudents
                .filter((s) => d.draftSelected[s.id])
                .map((s) => ({ studentId: s.id, taskId: d.draftTasks[s.id] || '' }));
              try {
                await api.dutySave(cls.id, { students });
                d.editing = false;
                toast('值日生已更新');
                refreshContent();
              } catch (err) {
                handleError(err);
              }
            }
          },
          iconEl({ slot: 'icon', text: 'check' }),
          '确定'
        ),
        h(
          'md-text-button',
          {
            '@click': () => {
              d.editing = false;
              refreshContent();
            }
          },
          '取消'
        )
      )
    );
  } else if (!d.members.length) {
    card.append(emptyState('group', '今日暂无值日生，点击右上角「编辑值日生」添加。'));
  } else {
    const list = h('div', { class: 'duty-task-list' });
    d.members.forEach((m) => {
      const select = h('md-outlined-select', { label: '任务' });
      select.append(h('md-select-option', { value: '' }, h('div', { slot: 'headline', text: '未分配' })));
      d.presets.forEach((p) =>
        select.append(h('md-select-option', { value: p.id }, h('div', { slot: 'headline', text: p.name })))
      );
      select.value = m.taskId || '';
      select.addEventListener('change', () => {
        d.draftTasks[m.studentId] = select.value;
      });
      list.append(
        h(
          'div',
          { class: 'duty-task-row' },
          h(
            'div',
            { class: 'duty-info' },
            h('span', { class: 'duty-name', text: m.name || m.username }),
            h('span', { class: 'duty-id muted', text: m.username })
          ),
          select
        )
      );
    });
    card.append(list);
    card.append(
      h(
        'div',
        { class: 'editor-actions', style: { marginTop: '16px' } },
        h(
          'md-filled-button',
          {
            '@click': async () => {
              const students = d.members.map((m) => ({ studentId: m.studentId, taskId: d.draftTasks[m.studentId] || '' }));
              try {
                await api.dutySave(cls.id, { students });
                toast('任务已保存');
                refreshContent();
              } catch (err) {
                handleError(err);
              }
            }
          },
          iconEl({ slot: 'icon', text: 'save' }),
          '保存'
        )
      )
    );
  }

  main.append(card);
}

function openGroupPresetDialog(existing) {
  const cls = currentClass();
  const d = state.duty;

  const name = h('md-outlined-text-field', {
    label: '值日组名称',
    value: existing ? existing.name : '',
    required: true
  });
  const errorText = h('p', { class: 'error-text' });

  const selected = {};
  const tasks = {};
  (existing?.members || []).forEach((m) => {
    selected[m.studentId] = true;
    tasks[m.studentId] = m.taskId || '';
  });

  const rows = h('div', { class: 'group-member-list' });
  if (!d.classStudents.length) rows.append(h('span', { class: 'muted', text: '班级暂无学生。' }));
  d.classStudents.forEach((s) => {
    const cb = h('md-checkbox', { checked: Boolean(selected[s.id]) });
    const select = h('md-outlined-select', { label: '任务' });
    select.append(h('md-select-option', { value: '' }, h('div', { slot: 'headline', text: '未分配' })));
    d.presets.forEach((p) =>
      select.append(h('md-select-option', { value: p.id }, h('div', { slot: 'headline', text: p.name })))
    );
    select.value = tasks[s.id] || '';
    select.disabled = !selected[s.id];
    cb.addEventListener('change', () => {
      selected[s.id] = cb.checked;
      select.disabled = !cb.checked;
    });
    select.addEventListener('change', () => {
      tasks[s.id] = select.value;
    });
    rows.append(
      h(
        'div',
        { class: 'group-member-row' },
        cb,
        h('span', { class: 'group-member-name', text: `${s.name || s.username}（${s.username}）` }),
        select
      )
    );
  });

  const save = h(
    'md-filled-button',
    {
      '@click': async () => {
        errorText.textContent = '';
        const groupName = name.value.trim();
        if (!groupName) {
          errorText.textContent = '请输入值日组名称';
          return;
        }
        const students = d.classStudents
          .filter((s) => selected[s.id])
          .map((s) => ({ studentId: s.id, taskId: tasks[s.id] || '' }));
        if (!students.length) {
          errorText.textContent = '请至少选择一名成员';
          return;
        }
        save.disabled = true;
        try {
          if (existing) await api.dutyUpdateGroup(cls.id, existing.id, { name: groupName, students });
          else await api.dutyCreateGroup(cls.id, { name: groupName, students });
          toast(existing ? '值日组已更新' : '值日组已添加');
          dlg.close('ok');
          refreshContent();
        } catch (err) {
          errorText.textContent = err.message || '保存失败';
          save.disabled = false;
        }
      }
    },
    iconEl({ slot: 'icon', text: 'save' }),
    '保存'
  );

  const dlg = h(
    'md-dialog',
    {},
    h('div', { slot: 'headline', text: existing ? '编辑值日组' : '新增值日组' }),
    h(
      'div',
      { slot: 'content', class: 'dialog-form group-dialog' },
      name,
      h('div', { class: 'muted', text: '选择成员并为其分配任务（任务可留空）' }),
      rows,
      errorText
    ),
    h('div', { slot: 'actions' }, h('md-text-button', { '@click': () => dlg.close('cancel') }, '取消'), save)
  );
  document.body.append(dlg);
  dlg.addEventListener('closed', () => dlg.remove());
  dlg.show();
}

async function renderDutyGroups(main) {
  const cls = currentClass();
  const canEdit = can('duty.edit_groups');
  let data;
  try {
    data = await api.dutyGroups(cls.id);
  } catch (err) {
    handleError(err);
    return;
  }
  const groups = data.groups || [];

  const add = canEdit
    ? h(
        'md-filled-button',
        { '@click': () => openGroupPresetDialog(null) },
        iconEl({ slot: 'icon', text: 'group_add' }),
        '新增值日组'
      )
    : null;

  const card = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-head' }, iconEl({ text: 'groups' }), h('h3', { text: '值日组预设' }), h('div', { class: 'spacer' }), add)
  );

  if (!groups.length) {
    card.append(emptyState('groups', canEdit ? '还没有值日组，点击右上角新增。' : '暂无值日组。'));
  } else {
    const listEl = h('div', { class: 'sortable-list' });
    const rows = [];
    groups.forEach((g) => {
      const summary = g.members.map((m) => `${m.name}${m.taskName ? `（${m.taskName}）` : ''}`).join('、') || '无成员';
      const children = [
        iconEl({ class: 'drag-handle', text: 'drag_indicator' }),
        iconEl({ text: 'groups' }),
        h(
          'div',
          { class: 'book-row-info' },
          h('div', { class: 'book-row-title', text: g.name }),
          h('div', { class: 'book-row-sub', text: summary })
        )
      ];
      if (canEdit) {
        children.push(
          h('md-icon-button', { title: '编辑', '@click': () => openGroupPresetDialog(g) }, iconEl({ text: 'edit' })),
          h(
            'md-icon-button',
            {
              title: '删除',
              '@click': async () => {
                const ok = await confirmDialog(`确定删除值日组「${g.name}」吗？`);
                if (!ok) return;
                try {
                  await api.dutyDeleteGroup(cls.id, g.id);
                  toast('已删除');
                  refreshContent();
                } catch (err) {
                  handleError(err);
                }
              }
            },
            iconEl({ text: 'delete' })
          )
        );
      }
      const row = h('div', { class: 'book-row' }, children);
      row.dataset.id = g.id;
      rows.push(row);
      listEl.append(row);
    });
    card.append(listEl);
    if (canEdit) {
      makeSortable(listEl, rows, async (ids) => {
        try {
          await api.dutyReorderGroups(cls.id, ids);
          refreshContent();
        } catch (err) {
          handleError(err);
        }
      });
    }
  }

  main.append(card);
}

function makeSortable(listEl, rows, onReorder) {
  let dragIndex = null;
  const clearOver = () => listEl.querySelectorAll('.drag-over').forEach((n) => n.classList.remove('drag-over'));
  rows.forEach((row, index) => {
    row.draggable = true;
    row.classList.add('sortable-row');
    row.addEventListener('dragstart', (e) => {
      dragIndex = index;
      row.classList.add('dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        try {
          e.dataTransfer.setData('text/plain', String(index));
        } catch {
          /* ignore */
        }
      }
    });
    row.addEventListener('dragend', () => {
      row.classList.remove('dragging');
      dragIndex = null;
      clearOver();
    });
    row.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      row.classList.add('drag-over');
    });
    row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      row.classList.remove('drag-over');
      const from = dragIndex;
      if (from === null || from === index) return;
      const reordered = [...rows];
      const [moved] = reordered.splice(from, 1);
      reordered.splice(index, 0, moved);
      onReorder(reordered.map((r) => r.dataset.id));
    });
  });
}

function renderDutyPresets(main) {
  const cls = currentClass();
  const d = state.duty;

  const input = h('md-outlined-text-field', { label: '新预设名称', style: { minWidth: '240px' } });
  const add = h(
    'md-filled-button',
    {
      '@click': async () => {
        const name = input.value.trim();
        if (!name) {
          toast('请输入预设名称', true);
          return;
        }
        try {
          await api.dutyCreatePreset(cls.id, { name });
          toast('预设已添加');
          refreshContent();
        } catch (err) {
          handleError(err);
        }
      }
    },
    iconEl({ slot: 'icon', text: 'add' }),
    '添加'
  );

  const card = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-head' }, iconEl({ text: 'tune' }), h('h3', { text: '任务预设' })),
    h('div', { class: 'filter-bar' }, input, add)
  );

  if (!d.presets.length) {
    card.append(emptyState('tune', '暂无任务预设。'));
  } else {
    const listEl = h('div', { class: 'sortable-list' });
    const rows = [];
    d.presets.forEach((p) => {
      const row = h(
        'div',
        { class: 'book-row' },
        iconEl({ class: 'drag-handle', text: 'drag_indicator' }),
        iconEl({ text: 'label' }),
        h('div', { class: 'book-row-info' }, h('div', { class: 'book-row-title', text: p.name })),
        h(
          'md-icon-button',
          {
            title: '删除',
            '@click': async () => {
              const ok = await confirmDialog(`确定删除预设「${p.name}」吗？`);
              if (!ok) return;
              try {
                await api.dutyDeletePreset(cls.id, p.id);
                toast('已删除');
                refreshContent();
              } catch (err) {
                handleError(err);
              }
            }
          },
          iconEl({ text: 'delete' })
        )
      );
      row.dataset.id = p.id;
      rows.push(row);
      listEl.append(row);
    });
    card.append(listEl);
    makeSortable(listEl, rows, async (ids) => {
      try {
        await api.dutyReorderPresets(cls.id, ids);
        refreshContent();
      } catch (err) {
        handleError(err);
      }
    });
  }

  main.append(card);
}

function openDutyRecordDialog(entry) {
  const cls = currentClass();
  const sw = h('md-switch', { selected: Boolean(entry.qualified) });
  const dlg = h(
    'md-dialog',
    {},
    h('div', { slot: 'headline', text: '编辑考勤记录' }),
    h(
      'div',
      { slot: 'content', class: 'dialog-form' },
      h('div', { class: 'muted', text: `${entry.studentName || entry.username} · ${formatDay(entry.date)}` }),
      h('label', { class: 'switch-field' }, h('span', { class: 'switch-label', text: '考勤达标' }), sw)
    ),
    h(
      'div',
      { slot: 'actions' },
      h('md-text-button', { '@click': () => dlg.close('cancel') }, '取消'),
      h('md-filled-button', { '@click': () => dlg.close('ok') }, '保存')
    )
  );
  document.body.append(dlg);
  dlg.addEventListener('closed', async () => {
    if (dlg.returnValue === 'ok') {
      try {
        await api.dutyUpdateRecord(cls.id, entry.id, { qualified: Boolean(sw.selected) });
        toast('已保存');
        refreshContent();
      } catch (err) {
        handleError(err);
      }
    }
    dlg.remove();
  });
  dlg.show();
}

async function renderDutyRecords(main) {
  const cls = currentClass();
  let data;
  try {
    data = await api.dutyRecords(cls.id);
  } catch (err) {
    handleError(err);
    return;
  }
  const groups = data.groups || [];

  const canExport = can('duty.export_records');
  const canEditRecords = can('duty.edit_records');
  const exportBtn = canExport
    ? h(
        'md-filled-tonal-button',
        {
          '@click': async () => {
            try {
              const blob = await api.dutyExport(cls.id);
              downloadBlob(`duty-${cls.name}-${new Date().toISOString().slice(0, 10)}.xlsx`, blob);
              toast('已导出考勤记录');
            } catch (err) {
              handleError(err);
            }
          }
        },
        iconEl({ slot: 'icon', text: 'download' }),
        '导出 XLSX'
      )
    : null;

  const card = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-head' }, iconEl({ text: 'fact_check' }), h('h3', { text: '考勤记录' }), h('div', { class: 'spacer' }), exportBtn)
  );

  if (!groups.length) {
    card.append(emptyState('fact_check', '暂无考勤记录。'));
  } else {
    groups.forEach((group) => {
      const headCells = [
        h('th', { text: '学号' }),
        h('th', { text: '姓名' }),
        h('th', { text: '任务' }),
        h('th', { text: '达标' })
      ];
      if (canEditRecords) headCells.push(h('th', { text: '操作' }));
      const table = h('table', { class: 'user-table' }, h('thead', {}, h('tr', {}, headCells)));
      const tbody = h('tbody', {});
      group.entries.forEach((entry) => {
        const cells = [
          h('td', { text: entry.username }),
          h('td', { text: entry.studentName || '—' }),
          h('td', { text: entry.taskName || '—' }),
          h(
            'td',
            {},
            h('span', {
              class: `status-chip ${entry.qualified ? 'status-available' : 'status-unavailable'}`,
              text: entry.qualified ? '达标' : '未达标'
            })
          )
        ];
        if (canEditRecords) {
          cells.push(
            h(
              'td',
              {},
              h(
                'div',
                { class: 'actions' },
                h('md-icon-button', { title: '编辑', '@click': () => openDutyRecordDialog(entry) }, iconEl({ text: 'edit' })),
                h(
                  'md-icon-button',
                  {
                    title: '删除',
                    '@click': async () => {
                      const ok = await confirmDialog(`确定删除 ${entry.studentName || entry.username} 的这条考勤记录吗？`);
                      if (!ok) return;
                      try {
                        await api.dutyDeleteRecord(cls.id, entry.id);
                        toast('已删除');
                        refreshContent();
                      } catch (err) {
                        handleError(err);
                      }
                    }
                  },
                  iconEl({ text: 'delete' })
                )
              )
            )
          );
        }
        tbody.append(h('tr', {}, cells));
      });
      table.append(tbody);
      card.append(h('div', { class: 'duty-record-group' }, h('h4', { text: formatDay(group.date) }), h('div', { class: 'table-wrap' }, table)));
    });
  }

  main.append(card);
}

async function renderDutyConfig(main) {
  const cls = currentClass();
  let data;
  try {
    data = await api.dutySettings(cls.id);
  } catch (err) {
    handleError(err);
    return;
  }
  const settings = data.settings || {};

  const modeSelect = h('md-outlined-select', { label: '验证方式', style: { minWidth: '220px' } });
  const modes = [
    { value: 'none', label: '无' },
    { value: 'dynamic', label: '动态码' },
    { value: 'login', label: '登录密码' },
    { value: 'custom', label: '自定义统一密码' }
  ];
  modes.forEach((m) =>
    modeSelect.append(h('md-select-option', { value: m.value }, h('div', { slot: 'headline', text: m.label })))
  );
  modeSelect.value = settings.verifyMode || 'none';

  const customPw = h('md-outlined-text-field', {
    class: 'field',
    label: settings.hasCustomPassword ? '统一密码（留空则不修改）' : '统一密码',
    type: 'password',
    supportingText: '至少 6 个字符'
  });
  const customWrap = h('div', { class: settings.verifyMode === 'custom' ? '' : 'hidden' }, customPw);

  const restrictSwitch = h('md-switch', { selected: Boolean(settings.restrictTime) });
  const startTime = h('md-outlined-text-field', {
    class: 'field',
    label: '开始时间',
    type: 'time',
    value: settings.startTime || '08:00'
  });
  const endTime = h('md-outlined-text-field', {
    class: 'field',
    label: '结束时间',
    type: 'time',
    value: settings.endTime || '18:00'
  });
  const timeWrap = h(
    'div',
    { class: settings.restrictTime ? 'form-grid' : 'form-grid hidden' },
    startTime,
    endTime
  );

  modeSelect.addEventListener('change', () => {
    customWrap.classList.toggle('hidden', modeSelect.value !== 'custom');
  });
  restrictSwitch.addEventListener('change', () => {
    timeWrap.classList.toggle('hidden', !restrictSwitch.selected);
  });

  const errorText = h('p', { class: 'error-text' });
  const save = h(
    'md-filled-button',
    {
      '@click': async () => {
        errorText.textContent = '';
        const mode = modeSelect.value;
        const payload = {
          verifyMode: mode,
          restrictTime: Boolean(restrictSwitch.selected),
          startTime: startTime.value,
          endTime: endTime.value
        };
        if (mode === 'custom') {
          if (!settings.hasCustomPassword && !customPw.value) {
            errorText.textContent = '请设置统一密码';
            return;
          }
          if (customPw.value && customPw.value.length < 6) {
            errorText.textContent = '统一密码至少需要 6 个字符';
            return;
          }
          if (customPw.value) payload.customPassword = customPw.value;
        }
        if (restrictSwitch.selected && (!startTime.value || !endTime.value)) {
          errorText.textContent = '请选择允许打卡的时间段';
          return;
        }
        save.disabled = true;
        try {
          await api.dutySaveSettings(cls.id, payload);
          toast('考勤设置已保存');
          refreshContent();
        } catch (err) {
          errorText.textContent = err.message || '保存失败';
          save.disabled = false;
        }
      }
    },
    iconEl({ slot: 'icon', text: 'save' }),
    '保存设置'
  );

  const card = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-head' }, iconEl({ text: 'settings' }), h('h3', { text: '考勤设置' })),
    h(
      'div',
      { class: 'duty-config-form' },
      h('div', { class: 'duty-config-row' }, h('span', { class: 'duty-config-label', text: '验证方式' }), modeSelect),
      customWrap,
      h(
        'div',
        { class: 'duty-config-row' },
        h('span', { class: 'duty-config-label', text: '限制打卡时段' }),
        restrictSwitch
      ),
      timeWrap,
      errorText,
      h('div', { class: 'actions', style: { marginTop: '16px' } }, save)
    )
  );
  main.append(card);
}

async function renderDutyCode(main) {
  const cls = currentClass();
  const d = state.duty;
  if (d.config.verifyMode !== 'dynamic') {
    main.append(emptyState('qr_code_2', '请先在考勤设置中选择「动态码」。'));
    return;
  }

  let data;
  try {
    data = await api.dutyCode(cls.id);
  } catch (err) {
    handleError(err);
    return;
  }

  const skew = data.serverTime - Date.now();
  const total = (data.windowSeconds || 30) * 1000;
  const radius = 54;
  const circumference = 2 * Math.PI * radius;

  const codeText = h('div', { class: 'duty-code-value', text: data.code });
  const secondsText = h('div', { class: 'duty-code-seconds' });
  const dial = h('div', { class: 'duty-code-dial' });
  dial.innerHTML = `<svg class="duty-code-svg" viewBox="0 0 120 120"><circle class="duty-code-bg" cx="60" cy="60" r="${radius}"></circle><circle class="duty-code-ring" cx="60" cy="60" r="${radius}"></circle></svg>`;
  const ring = dial.querySelector('.duty-code-ring');
  ring.style.strokeDasharray = String(circumference);
  dial.append(h('div', { class: 'duty-code-center' }, codeText, secondsText));

  main.append(
    h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-head' }, iconEl({ text: 'qr_code_2' }), h('h3', { text: '考勤动态码' })),
      h('p', { class: 'muted', text: '将该动态码提供给考勤人员，每 30 秒自动刷新。' }),
      dial
    )
  );

  const expiresAt = data.expiresAt;
  const tick = () => {
    const remaining = expiresAt - (Date.now() + skew);
    if (remaining <= 0) {
      if (state.duty.codeTimer) {
        clearInterval(state.duty.codeTimer);
        state.duty.codeTimer = null;
      }
      refreshContent();
      return;
    }
    const fraction = Math.max(0, Math.min(1, remaining / total));
    ring.style.strokeDashoffset = String(circumference * (1 - fraction));
    secondsText.textContent = `${Math.ceil(remaining / 1000)} 秒后刷新`;
  };
  tick();
  state.duty.codeTimer = setInterval(tick, 250);
}

/* ------------------------------- Manage ------------------------------- */

async function renderManage(main) {
  const adminAccess =
    can('admin.view_class_users') ||
    can('admin.view_classes') ||
    can('admin.edit_login_settings') ||
    can('admin.edit_oauth_settings') ||
    can('admin.edit_settings') ||
    can('admin.edit_ai_settings') ||
    can('admin.view_ai_logs') ||
    can('admin.edit_groups_of_all');
  if (!adminAccess) {
    main.append(emptyState('lock', '你没有权限访问管理后台。'));
    return;
  }

  let overview;
  try {
    overview = await api.overview();
  } catch (err) {
    handleError(err);
    return;
  }
  state.manage.overview = overview;
  state.manage.classes = overview.classes || [];
  state.manage.groups = overview.groups || [];
  state.manage.assignableClassIds = overview.assignableClassIds || [];
  state.manage.permissionGroups = overview.permissionGroups || [];
  state.manage.defaultGroupId = overview.defaultGroupId || null;
  state.isRoot = Boolean(overview.isRoot);
  if (Array.isArray(overview.permissions)) {
    state.perms = new Set([...state.perms, ...overview.permissions]);
  }

  const allowed = {
    users: can('admin.view_class_users'),
    groups: can('admin.edit_groups_of_all'),
    classes: can('admin.view_classes'),
    login: can('admin.edit_login_settings'),
    captcha: can('admin.edit_login_settings'),
    oauth: can('admin.edit_oauth_settings'),
    ai: can('admin.edit_ai_settings'),
    'ai-logs': can('admin.view_ai_logs'),
    settings: can('admin.edit_settings'),
    about: true
  };
  if (!allowed[state.manage.view]) {
    state.manage.view = ['users', 'groups', 'classes', 'login', 'captcha', 'oauth', 'ai', 'ai-logs', 'settings', 'about'].find((v) => allowed[v]) || 'users';
  }

  if (state.manage.view === 'users') await renderUsers(main);
  else if (state.manage.view === 'groups') await renderGroups(main);
  else if (state.manage.view === 'classes') renderClasses(main);
  else if (state.manage.view === 'login') renderLoginSettings(main);
  else if (state.manage.view === 'captcha') await renderCaptchaSettings(main);
  else if (state.manage.view === 'oauth') main.append(await renderOAuthSettingsCard());
  else if (state.manage.view === 'ai') renderAiSettings(main);
  else if (state.manage.view === 'ai-logs') await renderAiLogs(main);
  else if (state.manage.view === 'about') await renderAbout(main);
  else renderSettings(main);
}

async function exportUsersCsv() {
  try {
    const data = await api.exportUsers({
      search: state.manage.users.search,
      groupId: state.manage.users.groupId,
      classId: state.manage.users.classId
    });
    const csv = (data && data.raw) || '';
    downloadText(`users-${new Date().toISOString().slice(0, 10)}.csv`, csv);
    toast('已导出用户列表');
  } catch (err) {
    handleError(err);
  }
}

async function importUsersCsv(file, onDone) {
  let text;
  try {
    text = await file.text();
  } catch {
    toast('无法读取文件', true);
    return;
  }

  const rows = parseCsv(text);
  if (!rows.length) {
    toast('CSV 文件为空', true);
    return;
  }
  const header = rows[0].map((c) => String(c).trim());
  const idx = (names) => header.findIndex((h) => names.includes(h));
  const iUser = idx(['学号', '用户名']);
  const iName = idx(['姓名', '昵称']);
  const iPass = idx(['密码']);
  if (iUser === -1 || iName === -1 || iPass === -1) {
    toast('CSV 必须包含「学号」「姓名」「密码」三列', true);
    return;
  }
  const iRole = idx(['用户组', '权限']);
  const iClass = idx(['班级']);
  const iSn = idx(['设备SN', 'SN', '设备sn']);
  const iMac = idx(['设备Mac', '设备MAC', 'Mac']);

  const users = rows
    .slice(1)
    .map((r) => ({
      username: (r[iUser] || '').trim(),
      displayName: (r[iName] || '').trim(),
      password: (r[iPass] || '').trim(),
      group: iRole >= 0 ? (r[iRole] || '').trim() : '',
      classes: iClass >= 0 ? (r[iClass] || '').trim() : '',
      deviceSn: iSn >= 0 ? (r[iSn] || '').trim() : '',
      deviceMac: iMac >= 0 ? (r[iMac] || '').trim() : ''
    }))
    .filter((u) => u.username || u.displayName || u.password);

  if (!users.length) {
    toast('没有可导入的数据行', true);
    return;
  }

  try {
    const result = await api.importUsers({ users });
    const failed = result.failed || [];
    if (failed.length) {
      toast(`导入完成：成功 ${result.created} 条，失败 ${failed.length} 条（第 ${failed.map((f) => f.line).join('、')} 行）`, true);
    } else {
      toast(`导入成功：共 ${result.created} 条`);
    }
    onDone();
  } catch (err) {
    handleError(err);
  }
}

async function renderUsers(main) {
  const u = state.manage.users;
  const canEditUsers = can('admin.edit_class_users') || can('admin.edit_all_users');

  const search = h('md-outlined-text-field', {
    label: '搜索学号 / 姓名',
    value: u.search,
    style: { minWidth: '220px' }
  });

  const groups = state.manage.groups || [];
  const groupSelect = h('md-outlined-select', { label: '用户组筛选' });
  groupSelect.append(h('md-select-option', { value: '' }, h('div', { slot: 'headline', text: '全部用户组' })));
  groups.forEach((g) =>
    groupSelect.append(h('md-select-option', { value: g.id }, h('div', { slot: 'headline', text: g.name })))
  );
  groupSelect.value = u.groupId || '';
  groupSelect.addEventListener('change', () => {
    state.manage.users.groupId = groupSelect.value;
    state.manage.users.page = 1;
    refresh();
  });

  const classSelect = h('md-outlined-select', { label: '班级筛选' });
  classSelect.append(h('md-select-option', { value: '' }, h('div', { slot: 'headline', text: '全部班级' })));
  state.manage.classes.forEach((c) =>
    classSelect.append(h('md-select-option', { value: c.id }, h('div', { slot: 'headline', text: c.name })))
  );
  classSelect.value = u.classId;
  classSelect.addEventListener('change', () => {
    state.manage.users.classId = classSelect.value;
    state.manage.users.page = 1;
    refresh();
  });

  search.addEventListener('input', () => {
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => {
      state.manage.users.search = search.value.trim();
      state.manage.users.page = 1;
      refresh();
    }, 350);
  });

  const fileInput = h('input', { type: 'file', accept: '.csv,text/csv', style: { display: 'none' } });
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files[0];
    fileInput.value = '';
    if (file) await importUsersCsv(file, refresh);
  });

  const addButton = canEditUsers
    ? h(
        'md-filled-button',
        { '@click': () => openUserDialog(null, refresh) },
        iconEl({ slot: 'icon', text: 'person_add' }),
        '添加用户'
      )
    : null;
  const importButton = canEditUsers
    ? h(
        'md-outlined-button',
        { '@click': () => fileInput.click() },
        iconEl({ slot: 'icon', text: 'upload_file' }),
        '导入'
      )
    : null;
  const exportButton = h(
    'md-outlined-button',
    { '@click': () => exportUsersCsv() },
    iconEl({ slot: 'icon', text: 'download' }),
    '导出'
  );

  const title = h('h3', { text: `用户列表（共 ${state.manage.users.total} 人）` });
  const tableHost = h('div', {});

  const card = h(
    'section',
    { class: 'card' },
    h(
      'div',
      { class: 'card-head' },
      iconEl({ text: 'group' }),
      title,
      h('div', { class: 'spacer' }),
      h('div', { class: 'actions' }, importButton, exportButton, addButton, fileInput)
    ),
    h('div', { class: 'filter-bar' }, search, groups.length ? groupSelect : null, classSelect),
    tableHost
  );
  main.append(card);

  async function refresh() {
    tableHost.replaceChildren(loadingBlock('加载用户…'));
    let data;
    try {
      data = await api.users({
        page: state.manage.users.page,
        pageSize: state.manage.users.pageSize,
        search: state.manage.users.search,
        groupId: state.manage.users.groupId,
        classId: state.manage.users.classId
      });
    } catch (err) {
      handleError(err);
      return;
    }
    state.manage.users = { ...state.manage.users, items: data.items, total: data.total, totalPages: data.totalPages };
    title.textContent = `用户列表（共 ${state.manage.users.total} 人）`;
    renderTable();
  }

  function applyUserSaved(saved) {
    if (!saved) {
      refresh();
      return;
    }
    const filtered =
      state.manage.users.search || state.manage.users.groupId || state.manage.users.classId;
    if (filtered) {
      refresh();
      return;
    }
    const index = state.manage.users.items.findIndex((u) => u.id === saved.id);
    if (index === -1) {
      refresh();
      return;
    }
    state.manage.users.items[index] = saved;
    if (saved.id === state.me.id) state.me = saved;
    renderTable();
  }

  function renderTable() {
    tableHost.replaceChildren();
    if (!state.manage.users.items.length) {
      tableHost.append(emptyState('group_off', '没有符合条件的用户。'));
      return;
    }

    const showDevices = state.isRoot || can('admin.edit_all_users');
    const headerCells = [
      h('th', { text: '学号' }),
      h('th', { text: '姓名' }),
      h('th', { text: '用户组' }),
      h('th', { text: '所在班级' })
    ];
    if (showDevices) headerCells.push(h('th', { text: '设备 SN / MAC' }));
    headerCells.push(h('th', { text: '创建时间' }));
    if (canEditUsers) headerCells.push(h('th', { text: '操作' }));

    const table = h('table', { class: 'user-table' }, h('thead', {}, h('tr', {}, headerCells)));
    const tbody = h('tbody', {});
    for (const user of state.manage.users.items) {
      const manageable = canEditTarget(user);
      const classNames = (user.effectiveClassIds || user.classIds || [])
        .map((id) => state.manage.classes.find((c) => c.id === id))
        .filter(Boolean)
        .map((c) => h('span', { class: 'class-chip', text: c.name }));
      const actions = h('div', { class: 'actions' });
      if (manageable) {
        actions.append(
          h('md-icon-button', { title: '编辑', '@click': () => openUserDialog(user, applyUserSaved) }, iconEl({ text: 'edit' }))
        );
      }
      if (manageable && !user.isRoot && user.id !== state.me.id) {
        actions.append(
          h(
            'md-icon-button',
            {
              title: '删除',
              '@click': async () => {
                const ok = await confirmDialog(`确定删除用户「${user.displayName || user.username}」吗？`);
                if (!ok) return;
                try {
                  await api.deleteUser(user.id);
                  toast('已删除');
                  const index = state.manage.users.items.findIndex((u) => u.id === user.id);
                  if (index !== -1) state.manage.users.items.splice(index, 1);
                  state.manage.users.total = Math.max(0, state.manage.users.total - 1);
                  title.textContent = `用户列表（共 ${state.manage.users.total} 人）`;
                  if (!state.manage.users.items.length) refresh();
                  else renderTable();
                } catch (err) {
                  handleError(err);
                }
              }
            },
            iconEl({ text: 'delete' })
          )
        );
      }
      const cells = [
        h('td', { text: user.username }),
        h('td', { text: user.displayName || '—' }),
        h(
          'td',
          {},
          h(
            'span',
            { class: 'user-group-cell' },
            iconEl({ text: user.group?.icon || 'person' }),
            user.group?.name || '未分组'
          )
        ),
        h('td', {}, classNames.length ? classNames : h('span', { class: 'muted', text: '未分配' }))
      ];
      if (showDevices) {
        cells.push(
          h('td', {
            class: 'muted device-cell',
            text:
              user.deviceSn || user.deviceMac
                ? `${user.deviceSn || '—'} / ${formatMac(user.deviceMac) || '—'}`
                : '—'
          })
        );
      }
      cells.push(h('td', { class: 'muted', text: formatDate(user.createdAt) }));
      if (canEditUsers) cells.push(h('td', {}, actions));
      tbody.append(h('tr', {}, cells));
    }
    table.append(tbody);
    tableHost.append(h('div', { class: 'table-wrap' }, table));
    tableHost.append(
      pagination(state.manage.users.page, state.manage.users.totalPages, (page) => {
        state.manage.users.page = page;
        refresh();
      })
    );
  }

  await refresh();
}

function classChecklist(options, initialSelected, initialLocked) {
  const selected = new Set(initialSelected || []);
  const wrap = h('div', { class: 'checkbox-list' });
  let boxes = [];

  function build(lockedIds) {
    const locked = new Set(lockedIds || []);
    wrap.replaceChildren();
    boxes = [];
    if (!options.length) {
      wrap.append(h('span', { class: 'muted', text: '暂无可选班级' }));
      return;
    }
    for (const opt of options) {
      const isLocked = locked.has(opt.value);
      const cb = h('md-checkbox', { checked: isLocked || selected.has(opt.value), disabled: isLocked });
      cb.addEventListener('change', () => {
        if (cb.checked) selected.add(opt.value);
        else selected.delete(opt.value);
      });
      boxes.push({ value: opt.value, cb });
      wrap.append(h('label', {}, cb, h('span', { text: opt.label })));
    }
  }

  build(initialLocked);
  return {
    el: wrap,
    setLocked: (ids) => build(ids),
    getValue: () => boxes.filter((b) => b.cb.checked).map((b) => b.value)
  };
}

function openUserDialog(user, onDone = () => render()) {
  const isEdit = Boolean(user);
  const targetIsRoot = isEdit && Boolean(user.isRoot);
  const canAssignGroup = state.isRoot || can('admin.edit_groups_of_all');
  const showDevices = state.isRoot || can('admin.edit_all_users');
  const groups = state.manage.groups || [];

  const username = h('md-outlined-text-field', {
    label: '学号',
    value: isEdit ? user.username : '',
    required: true,
    supportingText: '至少 3 个字符'
  });
  const displayName = h('md-outlined-text-field', { label: '姓名', value: isEdit ? user.displayName || '' : '' });
  const password = h('md-outlined-text-field', {
    label: isEdit ? '重置密码（留空则不修改）' : '密码',
    type: 'password',
    supportingText: '至少 6 个字符'
  });

  const groupDefaultIds = (groupId) => {
    const group = groups.find((g) => g.id === groupId);
    return group ? group.defaultClassIds || [] : [];
  };
  const classOptions = state.manage.classes.map((c) => ({ value: c.id, label: c.name }));
  const allClassIds = classOptions.map((o) => o.value);
  const initialGroupId = isEdit ? user.groupId || '' : state.manage.defaultGroupId || '';
  const checklist = classChecklist(
    classOptions,
    targetIsRoot ? allClassIds : isEdit ? user.classIds || [] : [],
    targetIsRoot ? allClassIds : groupDefaultIds(initialGroupId)
  );

  let groupSelect = null;
  if (canAssignGroup && !targetIsRoot) {
    groupSelect = h('md-outlined-select', { label: '用户组' });
    groups.forEach((g) =>
      groupSelect.append(h('md-select-option', { value: g.id }, h('div', { slot: 'headline', text: g.name })))
    );
    groupSelect.value = initialGroupId;
    groupSelect.addEventListener('change', () => {
      checklist.setLocked(groupDefaultIds(groupSelect.value));
    });
  }

  let deviceSn = null;
  let deviceMac = null;
  if (showDevices) {
    deviceSn = h('md-outlined-text-field', { label: '设备 SN（可选）', value: isEdit ? user.deviceSn || '' : '' });
    deviceMac = h('md-outlined-text-field', { label: '设备 MAC（可选）', value: isEdit ? formatMac(user.deviceMac) : '' });
  }

  const errorText = h('p', { class: 'error-text' });
  const save = h(
    'md-filled-button',
    {
      '@click': async () => {
        errorText.textContent = '';
        if (!username.value || username.value.trim().length < 3) {
          errorText.textContent = '学号至少需要 3 个字符';
          return;
        }
        if (!isEdit && (!password.value || password.value.length < 6)) {
          errorText.textContent = '密码至少需要 6 个字符';
          return;
        }
        if (password.value && password.value.length < 6) {
          errorText.textContent = '密码至少需要 6 个字符';
          return;
        }
        const payload = {
          username: username.value.trim(),
          displayName: displayName.value,
          classIds: checklist.getValue()
        };
        if (password.value) payload.password = password.value;
        if (groupSelect && !targetIsRoot) payload.groupId = groupSelect.value;
        if (showDevices) {
          payload.deviceSn = deviceSn.value;
          payload.deviceMac = deviceMac.value;
        }
        save.disabled = true;
        try {
          let saved = null;
          if (isEdit) {
            const res = await api.updateUser(user.id, payload);
            saved = res.user;
            toast('用户已更新');
          } else {
            const res = await api.createUser(payload);
            saved = res.user;
            toast('用户已创建');
          }
          dlg.close('ok');
          onDone(saved);
        } catch (err) {
          errorText.textContent = err.message || '保存失败';
          save.disabled = false;
        }
      }
    },
    '保存'
  );

  const content = h(
    'div',
    { slot: 'content', class: 'dialog-form user-dialog' },
    username,
    displayName,
    password,
    groupSelect,
    h('div', {
      class: 'muted',
      text: targetIsRoot ? '所在班级（全部班级，不可修改）' : '所在班级（用户组默认班级已锁定）'
    }),
    checklist.el,
    deviceSn,
    deviceMac,
    errorText
  );

  const dlg = h(
    'md-dialog',
    {},
    h('div', { slot: 'headline', text: isEdit ? `编辑用户：${user.displayName || user.username}` : '添加用户' }),
    content,
    h(
      'div',
      { slot: 'actions' },
      h('md-text-button', { '@click': () => dlg.close('cancel') }, '取消'),
      save
    )
  );
  document.body.append(dlg);
  dlg.addEventListener('closed', () => dlg.remove());
  dlg.show();
}

async function renderGroups(main) {
  const groups = state.manage.groups || [];

  const add = h(
    'md-filled-button',
    { '@click': () => openGroupDialog(null) },
    iconEl({ slot: 'icon', text: 'add' }),
    '添加用户组'
  );

  const card = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-head' }, iconEl({ text: 'groups' }), h('h3', { text: '用户组管理' }), h('div', { class: 'spacer' }), add)
  );

  if (!groups.length) {
    card.append(emptyState('groups', '还没有用户组，点击右上角添加。'));
  } else {
    const listEl = h('div', { class: 'sortable-list' });
    const rows = [];
    groups.forEach((g) => {
      const classNames = g.defaultClassIds
        .map((id) => state.manage.classes.find((c) => c.id === id))
        .filter(Boolean)
        .map((c) => c.name);
      const summary = `${g.memberCount} 位成员 · ${g.permissions.length} 项权限${
        classNames.length ? ` · 默认班级：${classNames.join('、')}` : ''
      }`;
      const children = [
        iconEl({ class: 'drag-handle', text: 'drag_indicator' }),
        iconEl({ text: g.icon || 'groups' }),
        h(
          'div',
          { class: 'book-row-info' },
          h(
            'div',
            { class: 'book-row-title' },
            h('span', { text: g.name }),
            g.builtin ? h('span', { class: 'builtin-badge', text: '内置' }) : null
          ),
          h('div', { class: 'book-row-sub', text: summary })
        ),
        h('md-icon-button', { title: '编辑', '@click': () => openGroupDialog(g) }, iconEl({ text: 'edit' }))
      ];
      if (!g.builtin) {
        children.push(
          h(
            'md-icon-button',
            {
              title: '删除',
              '@click': async () => {
                const ok = await confirmDialog(`确定删除用户组「${g.name}」吗？该组成员将转到默认用户组。`);
                if (!ok) return;
                try {
                  await api.deleteGroup(g.id);
                  toast('用户组已删除');
                  refreshContent();
                } catch (err) {
                  handleError(err);
                }
              }
            },
            iconEl({ text: 'delete' })
          )
        );
      }
      const row = h('div', { class: 'book-row' }, children);
      row.dataset.id = g.id;
      rows.push(row);
      listEl.append(row);
    });
    card.append(listEl);
    makeSortable(listEl, rows, async (ids) => {
      try {
        await api.reorderGroups(ids);
        refreshContent();
      } catch (err) {
        handleError(err);
      }
    });
  }

  main.append(card);
}

function openGroupDialog(existing) {
  const isEdit = Boolean(existing);
  const permissionGroups = state.manage.permissionGroups || [];
  const allPerms = permissionGroups.flatMap((grp) =>
    grp.items.map((item) => ({ ...item, group: grp.name }))
  );
  const permMap = Object.fromEntries(allPerms.map((p) => [p.key, p]));

  const name = h('md-outlined-text-field', {
    label: '用户组名称',
    value: isEdit ? existing.name : '',
    required: true
  });
  const icon = h('md-outlined-text-field', {
    label: '图标（Material Symbols）',
    value: isEdit ? existing.icon || 'groups' : 'groups',
    supportingText: '显示在导航栏用户标识上'
  });
  const iconPreview = h('span', { class: 'group-icon-preview' }, iconEl({ text: icon.value || 'groups' }));
  icon.addEventListener('input', () => {
    iconPreview.replaceChildren(iconEl({ text: icon.value.trim() || 'help_outline' }));
  });

  /* Default classes with select-all */
  const selectedClasses = new Set(isEdit ? existing.defaultClassIds || [] : []);
  const classWrap = h('div', { class: 'checkbox-list group-class-list' });
  const classBoxes = [];
  const selectAll = h('md-checkbox', {});

  function refreshSelectAll() {
    const total = state.manage.classes.length;
    const count = state.manage.classes.filter((c) => selectedClasses.has(c.id)).length;
    selectAll.checked = total > 0 && count === total;
    selectAll.indeterminate = count > 0 && count < total;
  }

  function renderClassList() {
    classWrap.replaceChildren();
    classBoxes.length = 0;
    if (!state.manage.classes.length) {
      classWrap.append(h('span', { class: 'muted', text: '暂无班级' }));
      return;
    }
    state.manage.classes.forEach((cls) => {
      const cb = h('md-checkbox', { checked: selectedClasses.has(cls.id) });
      cb.addEventListener('change', () => {
        if (cb.checked) selectedClasses.add(cls.id);
        else selectedClasses.delete(cls.id);
        refreshSelectAll();
      });
      classBoxes.push({ id: cls.id, cb });
      classWrap.append(h('label', {}, cb, h('span', { text: cls.name })));
    });
    refreshSelectAll();
  }
  selectAll.addEventListener('change', () => {
    const value = selectAll.checked;
    state.manage.classes.forEach((cls) => {
      if (value) selectedClasses.add(cls.id);
      else selectedClasses.delete(cls.id);
    });
    classBoxes.forEach((b) => {
      b.cb.checked = value;
    });
    refreshSelectAll();
  });
  renderClassList();

  /* Attributes */
  const existingAttrs = (isEdit && existing.attributes) || {};
  const defaultWeeklyCredits = existing?.key === 'admin' ? -1 : 0;
  const hideDutySwitch = h('md-switch', { selected: existingAttrs.hideFromDutyRoster === true });
  const requirePwSwitch = h('md-switch', {
    selected: existingAttrs.requirePasswordForDeviceLogin === true
  });
  const weeklyCreditsField = h('md-outlined-text-field', {
    label: '每周 AI 使用额度',
    type: 'number',
    min: -1,
    step: 1,
    value: String(
      existingAttrs.weeklyAiCredits === undefined || existingAttrs.weeklyAiCredits === null
        ? defaultWeeklyCredits
        : existingAttrs.weeklyAiCredits
    )
  });
  const attributeSection = h(
    'div',
    { class: 'login-settings' },
    h(
      'div',
      { class: 'login-setting-row' },
      h(
        'div',
        {},
        h('div', { class: 'login-setting-label', text: '允许不展示在值日生列表' }),
        h('div', { class: 'muted', text: '该组成员不会出现在值日生选择、考勤与导出列表中。' })
      ),
      hideDutySwitch
    ),
    h(
      'div',
      { class: 'login-setting-row' },
      h(
        'div',
        {},
        h('div', { class: 'login-setting-label', text: '需要验证密码才能登录' }),
        h('div', { class: 'muted', text: '该组使用设备登录时仍需输入登录密码。' })
      ),
      requirePwSwitch
    ),
    h(
      'div',
      { class: 'login-setting-row group-attribute-row' },
      h(
        'div',
        {},
        h('div', { class: 'login-setting-label', text: '每周 AI 使用额度' }),
        h('div', {
          class: 'muted',
          text: '每百万 tokens = 1 credit，-1 表示无限制。'
        })
      ),
      h('div', { class: 'group-attribute-field' }, weeklyCreditsField)
    )
  );

  /* Permissions */
  const lockedPerms = isEdit && Boolean(existing.locked);
  const permState = new Set(
    lockedPerms ? allPerms.map((p) => p.key) : isEdit ? existing.permissions || [] : []
  );
  const switches = {};

  function prerequisitesOf(p) {
    return [p.need, ...(p.alsoNeed || [])].filter(Boolean);
  }

  function descendantsOf(key) {
    return allPerms.filter((p) => {
      const queue = [p];
      const seen = new Set();
      while (queue.length) {
        const cur = queue.shift();
        if (!cur || seen.has(cur.key)) continue;
        seen.add(cur.key);
        for (const dep of prerequisitesOf(cur)) {
          if (dep === key) return true;
          queue.push(permMap[dep]);
        }
      }
      return false;
    });
  }

  function updateDisabled() {
    for (const p of allPerms) {
      const sw = switches[p.key];
      if (!sw) continue;
      const parentOk = !p.need || permState.has(p.need);
      sw.disabled = lockedPerms || !parentOk;
      if (!lockedPerms && !parentOk && permState.has(p.key)) {
        permState.delete(p.key);
        sw.selected = false;
      }
    }
  }

  const permSections = [];
  if (lockedPerms) {
    permSections.push(h('p', { class: 'muted', text: '内置管理员用户组拥有全部权限，权限不可关闭。' }));
  }
  permissionGroups.forEach((group) => {
    permSections.push(h('h4', { class: 'perm-group-title', text: group.name }));
    group.items.forEach((item) => {
      const sw = h('md-switch', { selected: permState.has(item.key), disabled: lockedPerms });
      switches[item.key] = sw;
      if (!lockedPerms) {
        sw.addEventListener('change', async () => {
          if (sw.selected && item.dangerous) {
            const ok = await confirmDialog(`「${item.label}」是高危权限，开启后可能影响系统安全，确定开启吗？`, '确认开启');
            if (!ok) {
              sw.selected = false;
              return;
            }
          }
          if (sw.selected) {
            permState.add(item.key);
            for (const dep of item.alsoNeed || []) {
              permState.add(dep);
              if (switches[dep]) switches[dep].selected = true;
            }
          } else {
            permState.delete(item.key);
            for (const child of descendantsOf(item.key)) {
              permState.delete(child.key);
              if (switches[child.key]) switches[child.key].selected = false;
            }
          }
          updateDisabled();
        });
      }
      permSections.push(
        h(
          'div',
          { class: 'perm-row' },
          h(
            'div',
            { class: 'perm-label' },
            h('span', { text: item.label }),
            item.dangerous ? h('span', { class: 'danger-badge', text: '高危' }) : null,
            item.need ? h('span', { class: 'perm-need', text: `需先启用：${permMap[item.need].label}` }) : null,
            Array.isArray(item.alsoNeed) && item.alsoNeed.length
              ? h('span', {
                  class: 'perm-need',
                  text: `同时启用：${item.alsoNeed
                    .map((key) => permMap[key]?.label || key)
                    .join('、')}`
                })
              : null
          ),
          sw
        )
      );
    });
  });
  updateDisabled();

  const errorText = h('p', { class: 'error-text' });
  const save = h(
    'md-filled-button',
    {
      '@click': async () => {
        errorText.textContent = '';
        const groupName = name.value.trim();
        if (!groupName) {
          errorText.textContent = '请输入用户组名称';
          return;
        }
        const weeklyRaw = String(weeklyCreditsField.value ?? '').trim();
        const weeklyNum = Number(weeklyRaw);
        const weeklyAiCredits =
          weeklyRaw === '' || !Number.isFinite(weeklyNum)
            ? 0
            : Math.max(-1, Math.trunc(weeklyNum));
        const payload = {
          name: groupName,
          icon: icon.value.trim() || 'groups',
          defaultClassIds: [...selectedClasses],
          attributes: {
            hideFromDutyRoster: Boolean(hideDutySwitch.selected),
            requirePasswordForDeviceLogin: Boolean(requirePwSwitch.selected),
            weeklyAiCredits
          },
          permissions: [...permState]
        };
        save.disabled = true;
        try {
          if (isEdit) {
            await api.updateGroup(existing.id, payload);
            toast('用户组已更新');
          } else {
            await api.createGroup(payload);
            toast('用户组已添加');
          }
          dlg.close('ok');
          refreshContent();
        } catch (err) {
          errorText.textContent = err.message || '保存失败';
          save.disabled = false;
        }
      }
    },
    '保存'
  );

  const content = h(
    'div',
    { slot: 'content', class: 'dialog-form group-editor-dialog' },
    name,
    h('div', { class: 'group-icon-row' }, icon, iconPreview),
    h('h4', { class: 'perm-group-title', text: '默认班级' }),
    h('div', { class: 'duty-select-all' }, h('label', {}, selectAll, h('span', { text: '全选' }))),
    classWrap,
    h('h4', { class: 'perm-group-title', text: '属性' }),
    attributeSection,
    h('h4', { class: 'perm-group-title', text: '权限' }),
    h('div', { class: 'perm-list' }, permSections),
    errorText
  );

  const dlg = h(
    'md-dialog',
    {},
    h('div', { slot: 'headline', text: isEdit ? `编辑用户组：${existing.name}` : '添加用户组' }),
    content,
    h('div', { slot: 'actions' }, h('md-text-button', { '@click': () => dlg.close('cancel') }, '取消'), save)
  );
  document.body.append(dlg);
  dlg.addEventListener('closed', () => dlg.remove());
  dlg.show();
}

function renderClasses(main) {
  const canEdit = can('admin.edit_classes');

  const addButton = canEdit
    ? h(
        'md-filled-button',
        {
          '@click': () =>
            formDialog({
              title: '新增班级',
              fields: [
                { key: 'name', label: '班级名称', required: true },
                { key: 'grade', label: '年级' },
                { key: 'description', label: '备注', type: 'textarea', rows: 2 }
              ],
              submitText: '创建',
              onSubmit: async (values) => {
                if (!values.name.trim()) {
                  toast('班级名称不能为空', true);
                  return;
                }
                try {
                  await api.createClass(values);
                  toast('班级已创建');
                  refreshContent();
                } catch (err) {
                  handleError(err);
                }
              }
            })
        },
        iconEl({ slot: 'icon', text: 'add' }),
        '新增班级'
      )
    : null;

  const card = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-head' }, iconEl({ text: 'school' }), h('h3', { text: '班级管理' }), h('div', { class: 'spacer' }), addButton)
  );

  if (!state.manage.classes.length) {
    card.append(emptyState('school', canEdit ? '还没有班级，先创建一个吧。' : '暂无班级。'));
  } else {
    const listEl = h('div', { class: 'sortable-list' });
    const rows = [];
    state.manage.classes.forEach((cls) => {
      const children = [];
      if (canEdit) children.push(iconEl({ class: 'drag-handle', text: 'drag_indicator' }));
      children.push(
        iconEl({ text: 'class' }),
        h(
          'div',
          { class: 'book-row-info' },
          h('div', { class: 'book-row-title', text: cls.name }),
          h('div', {
            class: 'book-row-sub',
            text: `${cls.grade || '未填写年级'} · ${cls.memberCount} 位成员${cls.description ? ` · ${cls.description}` : ''}`
          })
        )
      );
      if (canEdit) {
        children.push(
          h(
            'md-icon-button',
            {
              title: '编辑',
              '@click': () =>
                formDialog({
                  title: '编辑班级',
                  fields: [
                    { key: 'name', label: '班级名称', value: cls.name, required: true },
                    { key: 'grade', label: '年级', value: cls.grade },
                    { key: 'description', label: '备注', type: 'textarea', rows: 2, value: cls.description }
                  ],
                  onSubmit: async (values) => {
                    try {
                      await api.updateClass(cls.id, values);
                      toast('班级已更新');
                      refreshContent();
                    } catch (err) {
                      handleError(err);
                    }
                  }
                })
            },
            iconEl({ text: 'edit' })
          ),
          h(
            'md-icon-button',
            {
              title: '删除',
              '@click': async () => {
                const ok = await confirmDialog(`确定删除班级「${cls.name}」吗？该班级的备忘录与公告也会被删除。`);
                if (!ok) return;
                try {
                  await api.deleteClass(cls.id);
                  toast('班级已删除');
                  refreshContent();
                } catch (err) {
                  handleError(err);
                }
              }
            },
            iconEl({ text: 'delete' })
          )
        );
      }
      const row = h('div', { class: 'book-row' }, children);
      row.dataset.id = cls.id;
      rows.push(row);
      listEl.append(row);
    });
    card.append(listEl);
    if (canEdit) {
      makeSortable(listEl, rows, async (ids) => {
        try {
          await api.reorderClasses(ids);
          refreshContent();
        } catch (err) {
          handleError(err);
        }
      });
    }
  }

  main.append(card);
}

const TZ_OFFSETS = (() => {
  const set = new Set();
  for (let h = -12; h <= 14; h += 1) set.add(h * 60);
  [210, 270, 330, 345, 525, 570, -570, 765].forEach((v) => set.add(v));
  return [...set].sort((a, b) => a - b);
})();

async function renderCaptchaSettings(main) {
  let data;
  try {
    data = await api.captchaSettings();
  } catch (err) {
    main.append(
      h(
        'section',
        { class: 'card' },
        h('div', { class: 'card-head' }, iconEl({ text: 'shield_person' }), h('h3', { text: '验证码设置' })),
        h('p', { class: 'error-text', style: { margin: 0 }, text: requestFailureMessage(err) })
      )
    );
    return;
  }

  const defaults = data.defaults || {};
  const enabledSwitch = h('md-switch', { selected: data.enabled === true });
  const siteKey = h('md-outlined-text-field', {
    class: 'field',
    label: 'reCAPTCHA Site Key',
    value: data.siteKey || ''
  });
  const secretKey = h('md-outlined-text-field', {
    class: 'field',
    label: 'reCAPTCHA Secret Key',
    type: 'password',
    value: '',
    supportingText: data.secretKeyConfigured
      ? '已配置，留空则保持当前 Secret Key 不变'
      : '尚未配置 Secret Key'
  });
  const scriptUrl = h('md-outlined-text-field', {
    class: 'field',
    label: 'reCAPTCHA 脚本地址（留空使用默认）',
    value: data.scriptUrl || '',
    supportingText: `默认：${defaults.scriptUrl || 'https://www.recaptcha.net/recaptcha/api.js?render=explicit'}`
  });
  const verifyUrl = h('md-outlined-text-field', {
    class: 'field',
    label: 'reCAPTCHA 验证地址（留空使用默认）',
    value: data.verifyUrl || '',
    supportingText: `默认：${defaults.verifyUrl || 'https://www.recaptcha.net/recaptcha/api/siteverify'}`
  });
  const proxyUrl = h('md-outlined-text-field', {
    class: 'field',
    label: '验证代理地址（可选）',
    value: data.proxyUrl || '',
    supportingText: '例如 http://127.0.0.1:7890；留空则自动使用环境变量或系统代理'
  });

  const openTestDialog = () => {
    let testBtn = null;
    let token = '';
    const errorEl = h('p', { class: 'error-text', style: { margin: '4px 0 0' } });
    const field = createRecaptchaField({
      siteKey: siteKey.value.trim(),
      scriptUrl: scriptUrl.value.trim(),
      onChange: (value) => {
        token = value;
        if (testBtn) testBtn.disabled = !token;
      }
    });
    testBtn = h(
      'md-filled-button',
      {
        disabled: true,
        '@click': async () => {
          testBtn.disabled = true;
          errorEl.textContent = '';
          try {
            await api.verifyCaptcha({
              token,
              secretKey: secretKey.value.trim(),
              verifyUrl: verifyUrl.value.trim(),
              proxyUrl: proxyUrl.value.trim()
            });
            toast('人机验证通过');
            dlg.close('ok');
          } catch (err) {
            errorEl.textContent = requestFailureMessage(err) || '人机验证失败';
            token = '';
            field.reset();
            testBtn.disabled = true;
          }
        }
      },
      '验证'
    );
    const dlg = h(
      'md-dialog',
      {},
      h('div', { slot: 'headline', text: '测试人机验证' }),
      h(
        'div',
        { slot: 'content', class: 'dialog-form captcha-dialog' },
        h('p', {
          class: 'muted',
          style: { margin: '0' },
          text: '请完成下方 reCAPTCHA 验证，以测试当前填写的配置。'
        }),
        field.el,
        errorEl
      ),
      h(
        'div',
        { slot: 'actions' },
        h('md-text-button', { '@click': () => dlg.close('cancel') }, '取消'),
        testBtn
      )
    );
    document.body.append(dlg);
    dlg.addEventListener('closed', () => {
      field.destroy();
      dlg.remove();
    });
    dlg.show();
  };

  const saveButton = h(
    'md-filled-button',
    {
      '@click': async () => {
        saveButton.disabled = true;
        try {
          const res = await api.saveCaptchaSettings({
            enabled: Boolean(enabledSwitch.selected),
            siteKey: siteKey.value.trim(),
            secretKey: secretKey.value.trim(),
            scriptUrl: scriptUrl.value.trim(),
            verifyUrl: verifyUrl.value.trim(),
            proxyUrl: proxyUrl.value.trim()
          });
          const next = res?.settings || {};
          state.settings = {
            ...state.settings,
            captcha: {
              loginEnabled: next.enabled === true,
              siteKey: next.siteKey || '',
              scriptUrl: next.scriptUrl || defaults.scriptUrl || ''
            }
          };
          toast('验证码设置已保存');
          refreshContent();
        } catch (err) {
          saveButton.disabled = false;
          handleError(err);
        }
      }
    },
    iconEl({ slot: 'icon', text: 'save' }),
    '保存设置'
  );

  const testButton = h(
    'md-outlined-button',
    { '@click': openTestDialog },
    iconEl({ slot: 'icon', text: 'task_alt' }),
    '测试验证'
  );

  main.append(
    h(
      'section',
      { class: 'card' },
      h(
        'div',
        { class: 'card-head' },
        iconEl({ text: 'shield_person' }),
        h('h3', { text: '验证码设置' })
      ),
      h(
        'p',
        {
          class: 'muted',
          style: { marginTop: 0 },
          text: '启用后，使用账号密码登录时需要完成 reCAPTCHA 人机验证；设备登录不受影响。'
        }
      ),
      h(
        'div',
        { class: 'login-settings' },
        h(
          'div',
          { class: 'login-setting-row' },
          h(
            'div',
            {},
            h('div', { class: 'login-setting-label', text: '启用登录验证码' }),
            h('div', {
              class: 'muted',
              text: '开启后，密码登录时必须完成 reCAPTCHA 验证。'
            })
          ),
          enabledSwitch
        )
      ),
      h('div', { style: { marginTop: '14px' } }, siteKey, secretKey, scriptUrl, verifyUrl, proxyUrl),
      h('div', { class: 'actions', style: { marginTop: '16px' } }, saveButton, testButton)
    )
  );
}

function openOAuthClientDialog(existing) {
  const isEdit = Boolean(existing);
  const fields = [
    {
      key: 'name',
      label: '应用名称',
      value: existing ? existing.name || '' : '',
      required: true,
      supportingText: '显示在用户授权页面和应用列表中'
    },
    {
      key: 'redirectUris',
      label: '回调地址（每行一个）',
      type: 'textarea',
      rows: 4,
      value: existing ? (existing.redirectUris || []).join('\n') : '',
      supportingText: '需包含协议且与客户端请求中的 redirect_uri 完全一致，例如 https://example.com/callback'
    }
  ];
  if (isEdit) {
    fields.push({
      key: 'rotateSecret',
      label: '重置 Client Secret',
      type: 'switch',
      value: false,
      supportingText: '开启后保存会生成新的客户端密钥，旧密钥立即失效'
    });
  }
  formDialog({
    title: isEdit ? '编辑 OAuth 应用' : '添加 OAuth 应用',
    fields,
    submitText: isEdit ? '保存' : '创建应用',
    onSubmit: async (values) => {
      const name = String(values.name || '').trim();
      const redirectUris = String(values.redirectUris || '');
      if (!name) {
        toast('应用名称不能为空', true);
        return false;
      }
      if (isEdit) {
        await api.updateOAuthClient(existing.id, {
          name,
          redirectUris,
          rotateSecret: Boolean(values.rotateSecret)
        });
      } else {
        await api.createOAuthClient({ name, redirectUris });
      }
      toast(isEdit ? 'OAuth 应用已更新' : 'OAuth 应用已创建');
      refreshContent();
      return true;
    }
  });
}

async function renderOAuthSettingsCard() {
  let data;
  try {
    data = await api.adminOAuth();
  } catch (err) {
    return h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-head' }, iconEl({ text: 'shield' }), h('h3', { text: 'OAuth 设置' })),
      h('p', {
        class: 'error-text',
        style: { margin: 0 },
        text: err?.message || 'OAuth 设置加载失败'
      })
    );
  }

  const enabledSwitch = h('md-switch', { selected: data.enabled === true });
  const save = h(
    'md-filled-button',
    {
      '@click': async () => {
        const enabled = Boolean(enabledSwitch.selected);
        save.disabled = true;
        try {
          const res = await api.saveOAuthSettings({ enabled });
          const nextEnabled = res?.enabled === true;
          state.settings = { ...state.settings, oauthEnabled: nextEnabled };
          if (state.manage.overview) {
            state.manage.overview.settings = {
              ...(state.manage.overview.settings || {}),
              oauthEnabled: nextEnabled
            };
          }
          toast('OAuth 设置已保存');
          refreshContent();
        } catch (err) {
          save.disabled = false;
          handleError(err);
        }
      }
    },
    iconEl({ slot: 'icon', text: 'save' }),
    '保存设置'
  );

  const origin = window.location.origin;
  const endpointRow = (label, url) =>
    h(
      'div',
      { class: 'oauth-endpoint-row' },
      h('span', { class: 'oauth-endpoint-label', text: label }),
      h('code', { class: 'oauth-code', text: url })
    );

  const addClient = h(
    'md-outlined-button',
    { '@click': () => openOAuthClientDialog(null) },
    iconEl({ slot: 'icon', text: 'add' }),
    '添加应用'
  );

  const clients = data.clients || [];
  const clientList = h('div', { class: 'oauth-client-list' });
  if (!clients.length) {
    clientList.append(
      h('p', { class: 'muted', style: { margin: '0' }, text: '还没有 OAuth 应用，点击右上角添加。' })
    );
  } else {
    clients.forEach((client) => {
      const removeBtn = h(
        'md-text-button',
        {
          '@click': async () => {
            const ok = await confirmDialog(
              `确定删除 OAuth 应用「${client.name}」吗？该应用的所有用户授权也会一并撤销。`,
              '删除应用'
            );
            if (!ok) return;
            removeBtn.disabled = true;
            try {
              await api.deleteOAuthClient(client.id);
              toast('OAuth 应用已删除');
              refreshContent();
            } catch (err) {
              removeBtn.disabled = false;
              handleError(err);
            }
          }
        },
        iconEl({ slot: 'icon', text: 'delete' }),
        '删除'
      );
      clientList.append(
        h(
          'div',
          { class: 'oauth-client-row' },
          h(
            'div',
            { class: 'oauth-client-info' },
            h('div', { class: 'oauth-client-name', text: client.name }),
            h(
              'div',
              { class: 'oauth-credential' },
              h('span', { text: 'Client ID：' }),
              h('code', { class: 'oauth-code', text: client.clientId })
            ),
            h(
              'div',
              { class: 'oauth-credential' },
              h('span', { text: 'Client Secret：' }),
              h('code', { class: 'oauth-code', text: client.clientSecret })
            ),
            h(
              'div',
              { class: 'oauth-credential' },
              h('span', { text: '回调地址：' }),
              h('code', { class: 'oauth-code oauth-code-block', text: (client.redirectUris || []).join('\n') })
            )
          ),
          h(
            'div',
            { class: 'oauth-client-actions' },
            h(
              'md-outlined-button',
              { '@click': () => openOAuthClientDialog(client) },
              iconEl({ slot: 'icon', text: 'edit' }),
              '编辑'
            ),
            removeBtn
          )
        )
      );
    });
  }

  const authorizations = data.authorizations || [];
  const authorizationList = h('div', { class: 'oauth-auth-list' });
  if (!authorizations.length) {
    authorizationList.append(
      h('p', { class: 'muted', style: { margin: '0' }, text: '暂无用户 OAuth 授权。' })
    );
  } else {
    authorizations.forEach((auth) => {
      const revoke = h(
        'md-text-button',
        {
          '@click': async () => {
            const ok = await confirmDialog(
              `确定撤销 ${auth.displayName || auth.username} 对「${auth.clientName}」的授权吗？`,
              '撤销授权'
            );
            if (!ok) return;
            revoke.disabled = true;
            try {
              await api.deleteOAuthAuthorization(auth.id);
              toast('已撤销授权');
              refreshContent();
            } catch (err) {
              revoke.disabled = false;
              handleError(err);
            }
          }
        },
        '撤销'
      );
      authorizationList.append(
        h(
          'div',
          { class: 'oauth-auth-row' },
          h(
            'div',
            { class: 'oauth-auth-main' },
            h(
              'div',
              { class: 'oauth-client-name' },
              `${auth.displayName || auth.username}（${auth.username}）`
            ),
            h('div', {
              class: 'muted oauth-credential',
              text: `已授权应用：${auth.clientName}（${auth.clientId}）`
            }),
            h('div', {
              class: 'muted oauth-credential',
              text: `授权时间：${formatDate(auth.updatedAt || auth.createdAt)} · 权限：${(auth.scopes || ['profile']).join(' ')}`
            })
          ),
          revoke
        )
      );
    });
  }

  return h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-head' }, iconEl({ text: 'shield' }), h('h3', { text: 'OAuth 设置' })),
    h(
      'div',
      { class: 'login-settings' },
      h(
        'div',
        { class: 'login-setting-row' },
        h(
          'div',
          {},
          h('div', { class: 'login-setting-label', text: '启用 OAuth 2.0' }),
          h('div', {
            class: 'muted',
            text: '启用后，第三方应用可通过 OAuth 2.0 授权码模式登录并读取用户基本资料；用户可在个人中心管理已授权应用。'
          })
        ),
        enabledSwitch
      )
    ),
    h(
      'div',
      { class: 'oauth-endpoints' },
      endpointRow('授权地址', `${origin}/oauth/authorize`),
      endpointRow('令牌地址', `${origin}/api/oauth/token`),
      endpointRow('用户信息地址', `${origin}/api/oauth/userinfo`)
    ),
    h(
      'div',
      { class: 'oauth-section' },
      h(
        'div',
        { class: 'oauth-section-head' },
        h('h4', { text: 'OAuth 应用' }),
        h('div', { class: 'spacer' }),
        addClient
      ),
      clientList
    ),
    h(
      'div',
      { class: 'oauth-section' },
      h('div', { class: 'oauth-section-head' }, h('h4', { text: '用户 OAuth 授权' })),
      authorizationList
    ),
    h('div', { class: 'actions', style: { marginTop: '16px' } }, save)
  );
}

function renderLoginSettings(main) {
  const settings = state.manage.overview?.settings || state.settings || {};
  const pwdSwitch = h('md-switch', { selected: settings.allowPasswordLogin !== false });
  const deviceSwitch = h('md-switch', { selected: settings.allowDeviceLogin !== false });
  const autoBindSwitch = h('md-switch', { selected: settings.autoBindDeviceInfo === true });

  const save = h(
    'md-filled-button',
    {
      '@click': async () => {
        save.disabled = true;
        try {
          const data = await api.saveLoginSettings({
            allowPasswordLogin: Boolean(pwdSwitch.selected),
            allowDeviceLogin: Boolean(deviceSwitch.selected),
            autoBindDeviceInfo: Boolean(autoBindSwitch.selected)
          });
          const next = data.loginSettings || {};
          if (state.manage.overview) {
            state.manage.overview.settings = { ...(state.manage.overview.settings || {}), ...next };
          }
          state.settings = { ...state.settings, ...next };
          toast('登录设置已保存');
        } catch (err) {
          handleError(err);
        } finally {
          save.disabled = false;
        }
      }
    },
    iconEl({ slot: 'icon', text: 'save' }),
    '保存设置'
  );

  const row = (sw, label, hint) =>
    h(
      'div',
      { class: 'login-setting-row' },
      h(
        'div',
        {},
        h('div', { class: 'login-setting-label', text: label }),
        hint ? h('div', { class: 'muted', text: hint }) : null
      ),
      sw
    );

  main.append(
    h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-head' }, iconEl({ text: 'login' }), h('h3', { text: '登录设置' })),
      h(
        'div',
        { class: 'login-settings' },
        row(pwdSwitch, '密码登录', '关闭后普通用户不能使用密码登录；主管理员始终可使用密码登录。'),
        row(deviceSwitch, '设备登录', '通过设备 SN（可附学号）登录，也可在链接中携带 studentid、sn、mac 参数。'),
        row(autoBindSwitch, '自动绑定设备', '首次设备登录时自动把 SN（及有效 MAC）写入用户信息。')
      ),
      h('p', { class: 'muted', text: '设备登录链接示例：/?studentid=学号&sn=设备SN&mac=设备MAC' }),
      h('div', { class: 'actions', style: { marginTop: '16px' } }, save)
    )
  );
}

function renderAiSettings(main) {
  const settings = state.manage.overview?.settings || state.settings;

  const enabledSwitch = h('md-switch', { selected: settings.aiEnabled === true });
  const baseUrl = h('md-outlined-text-field', {
    class: 'field',
    label: 'API 地址',
    value: settings.aiBaseUrl || '',
    supportingText: '请输入 OpenAI 兼容的 API 地址（通常以 /v1 结尾）'
  });
  const apiKey = h('md-outlined-text-field', {
    class: 'field',
    label: 'API Key',
    type: 'password',
    value: '',
    supportingText: settings.aiApiKeyConfigured
      ? '已配置，留空则保持当前 API Key 不变'
      : '尚未配置 API Key（本地无鉴权服务可留空）'
  });
  const model = h('md-outlined-text-field', {
    class: 'field',
    label: '模型',
    value: settings.aiModel || '',
    supportingText: '请手动输入用于图片识别的多模态模型名称'
  });
  const maxTokens = h('md-outlined-text-field', {
    class: 'field',
    label: '最大输出 tokens',
    type: 'number',
    value: String(settings.aiMaxTokens ?? 8192),
    supportingText: '范围 256–32768，默认 8192；如出现 finish_reason=length 可适当调大'
  });
  const timeout = h('md-outlined-text-field', {
    class: 'field',
    label: '请求超时（秒）',
    type: 'number',
    value: String(settings.aiTimeoutSeconds ?? 60),
    supportingText: '范围 10–180 秒，默认 60'
  });

  const applySettingsResponse = async (data, message) => {
    state.settings = { ...state.settings, ...data.settings };
    if (state.manage.overview) {
      state.manage.overview.settings = {
        ...(state.manage.overview.settings || {}),
        ...data.settings
      };
    }
    const me = await api.me();
    if (me && me.authenticated) applyMe(me);
    toast(message);
    refreshContent();
  };

  const save = h(
    'md-filled-button',
    {
      '@click': async () => {
        save.disabled = true;
        try {
          const data = await api.saveAiSettings({
            enabled: Boolean(enabledSwitch.selected),
            baseUrl: baseUrl.value.trim(),
            apiKey: apiKey.value.trim(),
            model: model.value.trim(),
            maxTokens: Number(maxTokens.value),
            timeoutSeconds: Number(timeout.value)
          });
          await applySettingsResponse(data, 'AI 设置已保存');
        } catch (err) {
          handleError(err);
          save.disabled = false;
        }
      }
    },
    iconEl({ slot: 'icon', text: 'save' }),
    '保存设置'
  );

  const reset = h(
    'md-text-button',
    {
      '@click': async () => {
        const ok = await confirmDialog(
          '确定将所有 AI 设置还原为初始值吗？API Key 也会被删除。',
          '确认还原'
        );
        if (!ok) return;
        reset.disabled = true;
        try {
          const data = await api.resetAiSettings();
          await applySettingsResponse(data, 'AI 设置已还原默认值');
        } catch (err) {
          handleError(err);
          reset.disabled = false;
        }
      }
    },
    iconEl({ slot: 'icon', text: 'refresh' }),
    '还原默认'
  );

  main.append(
    h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-head' }, iconEl({ text: 'smart_toy' }), h('h3', { text: 'AI 设置' })),
      h(
        'div',
        { class: 'login-settings' },
        h(
          'div',
          { class: 'login-setting-row' },
          h(
            'div',
            {},
            h('div', { class: 'login-setting-label', text: '启用 AI 功能' }),
            h('div', {
              class: 'muted',
              text: '开启后，拥有 AI 使用权限且每周额度充足的用户可以使用 AI 功能。'
            })
          ),
          enabledSwitch
        )
      ),
      h('div', { style: { marginTop: '16px' } }, baseUrl),
      apiKey,
      model,
      maxTokens,
      timeout,
      h('p', {
        class: 'muted',
        text: '每百万 tokens = 1 credit。每周 AI 使用额度请在「用户组管理 → 属性」中配置，-1 表示无限制。'
      }),
      h('div', { class: 'actions', style: { marginTop: '16px' } }, save, reset)
    )
  );
}

function renderAiChangeDiff(changes) {
  if (!changes) return h('p', { class: 'muted', text: '无变更信息' });
  const groups = [];
  if (Array.isArray(changes.added) && changes.added.length) {
    groups.push(
      h(
        'div',
        { class: 'ai-log-change-group' },
        h('h5', { text: `新增（${changes.added.length}）` }),
        ...changes.added.map((item) =>
          h(
            'div',
            { class: 'ai-log-change-item' },
            h('span', { class: 'ai-change-badge ai-change-new', text: '新增' }),
            h('span', { text: `${item.subject || '未分类'}：${item.content || ''}` })
          )
        )
      )
    );
  }
  if (Array.isArray(changes.modified) && changes.modified.length) {
    groups.push(
      h(
        'div',
        { class: 'ai-log-change-group' },
        h('h5', { text: `修改（${changes.modified.length}）` }),
        ...changes.modified.map((item) =>
          h(
            'div',
            { class: 'ai-log-change-item ai-log-change-modified' },
            h('span', { class: 'ai-change-badge ai-change-mod', text: '修改' }),
            h(
              'div',
              {},
              h('div', { text: `${item.subject || '未分类'}：${item.after || ''}` }),
              h('div', { class: 'ai-old-note', text: `原内容：${item.before || ''}` })
            )
          )
        )
      )
    );
  }
  if (Array.isArray(changes.removed) && changes.removed.length) {
    groups.push(
      h(
        'div',
        { class: 'ai-log-change-group' },
        h('h5', { text: `移除（${changes.removed.length}）` }),
        ...changes.removed.map((item) =>
          h(
            'div',
            { class: 'ai-log-change-item ai-log-change-removed' },
            h('span', { class: 'ai-change-badge ai-change-remove', text: '移除' }),
            h('span', { text: `${item.subject || '未分类'}：${item.content || ''}` })
          )
        )
      )
    );
  }
  if (changes.noteChanged) {
    groups.push(
      h(
        'div',
        { class: 'ai-log-change-group' },
        h('h5', { text: '备注变更' }),
        h('div', { class: 'ai-old-note', text: `原备注：${changes.noteBefore || '（空）'}` }),
        h('div', { text: `新备注：${changes.noteAfter || '（空）'}` })
      )
    );
  }
  if (!groups.length) {
    groups.push(h('p', { class: 'muted', text: '无变更（与原备忘录一致）' }));
  }
  return h('div', { class: 'ai-log-changes' }, ...groups);
}

function renderAiLogParsedContent(log) {
  const parsed = log.parsedResult;
  const resultNodes = [];
  if (parsed) {
    const list = [];
    (parsed.items || []).forEach((item) => {
      list.push(
        h(
          'div',
          { class: 'ai-log-parsed-card' },
          h('div', { class: 'ai-log-parsed-subject', text: item.subject || '未分类' }),
          h('p', { class: 'ai-log-parsed-content', text: item.content || '' })
        )
      );
    });
    if (parsed.note) {
      list.push(
        h(
          'div',
          { class: 'ai-log-parsed-card' },
          h('div', { class: 'ai-log-parsed-subject', text: '备注' }),
          h('p', { class: 'ai-log-parsed-content', text: parsed.note })
        )
      );
    }
    if (Array.isArray(parsed.corrections) && parsed.corrections.length) {
      const corrections = parsed.corrections.map((item) =>
        h(
          'div',
          { class: 'ai-log-result-item' },
          h('span', { class: 'ai-correction-original', text: item.original }),
          h('span', { text: ' → ' }),
          h('mark', { class: 'ai-correction', text: item.corrected }),
          item.reason ? h('span', { class: 'muted', text: `（${item.reason}）` }) : null
        )
      );
      list.push(
        h(
          'div',
          { class: 'ai-log-parsed-card' },
          h('div', { class: 'ai-log-parsed-subject', text: 'AI 更正' }),
          ...corrections
        )
      );
    }
    if (!list.length) {
      list.push(h('p', { class: 'muted', text: 'AI 未识别到有效条目' }));
    }
    resultNodes.push(h('div', { class: 'ai-log-parsed-list' }, ...list));
  } else if (log.error) {
    resultNodes.push(h('p', { class: 'error-text', text: log.error }));
  } else {
    resultNodes.push(h('p', { class: 'muted', text: '无解析结果' }));
  }
  return resultNodes;
}

function openAiLogDialog(log) {
  const userLabel = log.displayName || log.username || '未知用户';
  const userText = log.username ? `${userLabel}（${log.username}）` : userLabel;
  const statusBadge = log.applied
    ? h('span', { class: 'ai-change-badge ai-change-new', text: '已合并' })
    : h('span', { class: 'ai-change-badge ai-change-same', text: '未合并' });
  const metaItem = (label, value) =>
    h(
      'div',
      { class: 'ai-log-meta-item' },
      h('span', { class: 'ai-log-meta-label', text: label }),
      h('div', { class: 'ai-log-meta-value' }, value)
    );
  const meta = h(
    'div',
    { class: 'ai-log-dialog-meta' },
    metaItem('用户', userText),
    metaItem('时间', formatDate(log.createdAt)),
    metaItem('班级', log.className || '—'),
    metaItem(
      '消耗',
      `${Number(log.tokens || 0).toLocaleString()} tokens / ${formatCredits(log.credits)} credits`
    ),
    metaItem(
      '模型',
      log.model ? `${log.provider ? `${log.provider} / ` : ''}${log.model}` : '—'
    ),
    metaItem('状态', statusBadge)
  );

  const tabDefs = [
    {
      label: '识别结果',
      render: () => renderAiLogParsedContent(log)
    },
    {
      label: 'AI 输出',
      render: () => [h('pre', { class: 'ai-log-raw', text: log.rawOutput || '（无）' })]
    },
    {
      label: '提议变更',
      render: () => [renderAiChangeDiff(log.proposedChanges)]
    },
    {
      label: '最终结果',
      render: () =>
        log.applied
          ? [
              h(
                'div',
                {},
                h('p', { class: 'muted', text: `合并时间：${formatDate(log.appliedAt)}` }),
                renderAiChangeDiff(log.appliedChanges)
              )
            ]
          : [h('p', { class: 'ai-log-empty', text: '用户未将本次识别结果合并到备忘录' })]
    }
  ];

  const panel = h('div', { class: 'ai-log-tab-panel' });
  const tabs = h('md-tabs', { class: 'ai-log-tabs' });
  tabDefs.forEach((tab, index) =>
    tabs.append(h('md-primary-tab', { active: index === 0 }, tab.label))
  );
  const renderTab = (index) => {
    const next = Math.max(0, Math.min(tabDefs.length - 1, Number(index) || 0));
    const content = tabDefs[next].render();
    panel.replaceChildren(...(Array.isArray(content) ? content : [content]).filter(Boolean));
  };
  tabs.addEventListener('change', () => renderTab(tabs.activeTabIndex));
  const tabsWrap = h('div', { class: 'ai-log-tabs-wrap' }, tabs);

  const dlg = h(
    'md-dialog',
    {},
    h('div', { slot: 'headline', text: 'AI 使用记录' }),
    h(
      'div',
      { slot: 'content', class: 'dialog-form ai-log-dialog' },
      meta,
      tabsWrap,
      panel
    ),
    h(
      'div',
      { slot: 'actions' },
      h('md-filled-button', { '@click': () => dlg.close('ok') }, '关闭')
    )
  );
  document.body.append(dlg);
  dlg.addEventListener('closed', () => dlg.remove());
  dlg.show();
  renderTab(0);
}

function renderAiLogCard(log) {
  const statusBadge = log.applied
    ? h('span', { class: 'ai-change-badge ai-change-new', text: '已合并' })
    : h('span', { class: 'ai-change-badge ai-change-same', text: '未合并' });
  const userLabel = log.displayName || log.username || '未知用户';
  const userText = log.username ? `${userLabel}（${log.username}）` : userLabel;
  const countPill = h('span', {
    class: 'count-pill',
    text: `${Number(log.tokens || 0).toLocaleString()} tokens · ${formatCredits(log.credits)} credits`
  });
  const head = h(
    'div',
    {
      class: 'history-head ai-log-row-head',
      title: '点击查看详情',
      '@click': () => openAiLogDialog(log)
    },
    iconEl({ text: 'smart_toy' }),
    h('span', {
      class: 'history-date',
      text: `${userText} · ${formatDate(log.createdAt)}`
    }),
    countPill,
    statusBadge
  );
  return h('div', { class: 'history-row ai-log-row' }, head);
}

async function renderAiLogs(main) {
  const lstate = state.manage.aiLogs;
  let data;
  try {
    data = await api.aiLogs({ page: lstate.page, pageSize: lstate.pageSize });
  } catch (err) {
    handleError(err);
    return;
  }
  state.manage.aiLogs = {
    ...lstate,
    items: data.items || [],
    page: data.page || 1,
    pageSize: data.pageSize || lstate.pageSize,
    total: data.total || 0,
    totalPages: data.totalPages || 1
  };
  const logs = state.manage.aiLogs.items;
  const card = h(
    'section',
    { class: 'card' },
    h(
      'div',
      { class: 'card-head' },
      iconEl({ text: 'smart_toy' }),
      h('h3', { text: 'AI 使用记录' }),
      h('span', { class: 'count-pill', text: `${state.manage.aiLogs.total} 条` })
    ),
    h('p', {
      class: 'muted',
      text: '记录用户每次 AI 识别的时间、消耗、AI 输出和备忘录变更；为节省空间不保存原始图片。'
    })
  );

  if (!logs.length) {
    card.append(emptyState('history', '暂无 AI 使用记录。'));
  } else {
    const list = h('div', { class: 'ai-log-list' });
    logs.forEach((log) => list.append(renderAiLogCard(log)));
    card.append(list);
    card.append(
      pagination(state.manage.aiLogs.page, state.manage.aiLogs.totalPages, (page) => {
        state.manage.aiLogs.page = page;
        refreshContent();
      })
    );
  }
  main.append(card);
}

function renderSettings(main) {
  const settings = state.manage.overview?.settings || state.settings;
  const siteName = h('md-outlined-text-field', { class: 'field', label: '网站名称', value: settings.siteName || '' });
  const subtitle = h('md-outlined-text-field', { class: 'field', label: '副标题', value: settings.subtitle || '' });

  const timezone = h('md-outlined-select', {
    class: 'field',
    label: '时区',
    supportingText: '备忘录在此时区的 0:00 自动归档并清空'
  });
  TZ_OFFSETS.forEach((off) =>
    timezone.append(h('md-select-option', { value: String(off) }, h('div', { slot: 'headline', text: formatUtcOffset(off) })))
  );
  timezone.value = String(settings.timezoneOffset ?? 480);

  const blurType = h('md-outlined-select', {
    class: 'field',
    label: '模糊类型',
    supportingText: '该选项用于设置元素背景模糊类型'
  });
  [
    { value: 'solid', label: '纯色' },
    { value: 'mica', label: '云母' },
    { value: 'acrylic', label: '亚克力' }
  ].forEach((option) =>
    blurType.append(
      h('md-select-option', { value: option.value }, h('div', { slot: 'headline', text: option.label }))
    )
  );
  const initialBlurType = ['solid', 'mica', 'acrylic'].includes(settings.blurType)
    ? settings.blurType
    : 'solid';
  blurType.value = initialBlurType;
  // Read from settings rather than the not-yet-connected select: `.value` is
  // still empty until the element has booted and selected its option.
  let previousBlurType = initialBlurType;
  blurType.addEventListener('change', async () => {
    const next = blurType.value;
    if (next === 'acrylic' && previousBlurType !== 'acrylic') {
      const ok = await confirmDialog(
        '亚克力特效会启用更强烈的实时模糊、噪点与高光渲染，在性能较差的设备上可能造成卡顿。确定要使用吗？',
        '仍然使用'
      );
      if (!ok) {
        blurType.value = previousBlurType;
        return;
      }
    }
    previousBlurType = blurType.value;
  });

  const save = h(
    'md-filled-button',
    {
      '@click': async () => {
        save.disabled = true;
        try {
          const data = await api.saveSettings({
            siteName: siteName.value,
            subtitle: subtitle.value,
            timezoneOffset: Number(timezone.value),
            blurType: blurType.value
          });
          const nextSettings = { ...state.settings, ...data.settings };
          state.settings = nextSettings;
          if (state.manage.overview) {
            state.manage.overview.settings = {
              ...(state.manage.overview.settings || {}),
              ...data.settings
            };
          }
          applyBlurType(nextSettings.blurType);
          toast('设置已保存');
          refreshContent();
        } catch (err) {
          handleError(err);
          save.disabled = false;
        }
      }
    },
    iconEl({ slot: 'icon', text: 'save' }),
    '保存设置'
  );

  main.append(
    h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-head' }, iconEl({ text: 'settings' }), h('h3', { text: '系统设置' })),
      h('div', { class: 'form-grid' }, siteName, subtitle),
      h('div', { style: { marginTop: '14px' } }, timezone),
      h('div', { style: { marginTop: '14px' } }, blurType),
      h('div', { class: 'actions', style: { marginTop: '16px' } }, save)
    )
  );
}

/* ------------------------------- Render ------------------------------- */

let viewToken = 0;

function applyAboutData(data) {
  const latest = data?.latestRelease || null;
  state.update = {
    hasUpdate: data?.hasUpdate === true,
    latestVersion: latest?.version || '',
    latestTag: latest?.tag || '',
    latestUrl: latest?.url || '',
    latestName: latest?.name || '',
    checked: true,
    error: data?.updateError || null
  };
  refreshSidebarNav();
}

async function refreshUpdateStatus({ force = false } = {}) {
  try {
    const data = await api.about(force ? { refresh: 1 } : undefined);
    applyAboutData(data);
    return data;
  } catch (err) {
    state.update = { ...state.update, checked: true, error: err?.message || '检查更新失败' };
    refreshSidebarNav();
    return null;
  }
}

const UPDATE_POLL_INTERVAL_MS = 30 * 60 * 1000;

function startUpdatePolling() {
  if (state.updateTimer) clearInterval(state.updateTimer);
  state.updateTimer = setInterval(() => {
    if (!state.auth || document.hidden) return;
    void refreshUpdateStatus({ force: true });
  }, UPDATE_POLL_INTERVAL_MS);
}

function attachSmoothHeight(wrap, content) {
  if (!wrap || !content) return;
  let initialized = false;
  let current = 0;
  let frame = 0;
  let observer = null;
  const resize = () => {
    if (!wrap.isConnected) {
      if (observer) observer.disconnect();
      return;
    }
    const next = content.scrollHeight;
    if (!initialized) {
      initialized = true;
      current = next;
      wrap.style.height = `${next}px`;
      requestAnimationFrame(() => {
        if (wrap.isConnected) wrap.classList.add('ready');
      });
      return;
    }
    if (next === current) return;
    wrap.style.height = `${current}px`;
    wrap.getBoundingClientRect();
    current = next;
    wrap.style.height = `${next}px`;
  };
  const connect = () => {
    if (!wrap.isConnected) {
      requestAnimationFrame(connect);
      return;
    }
    observer = new ResizeObserver(() => {
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = 0;
        resize();
      });
    });
    observer.observe(content);
    resize();
  };
  connect();
}

function frontendBuildInfo() {
  return {
    version: typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '未知',
    buildNumber: typeof __APP_BUILD_NUMBER__ !== 'undefined' ? __APP_BUILD_NUMBER__ : '未知',
    builtAt: typeof __APP_BUILT_AT__ !== 'undefined' ? __APP_BUILT_AT__ : null
  };
}

async function renderAbout(main) {
  let data;
  try {
    data = await api.about();
  } catch (err) {
    handleError(err);
    return;
  }
  applyAboutData(data);

  const frontend = frontendBuildInfo();
  const backend = data.backend || {};
  const githubUrl = data.githubUrl || 'https://github.com/Michaelshenmo/ClassMemos';
  const metaRow = (label, value) =>
    h(
      'div',
      { class: 'about-meta-row' },
      h('span', { class: 'about-meta-label', text: label }),
      h('span', { class: 'about-meta-value', text: String(value ?? '—') })
    );

  const bannerInner = h('div', { class: 'about-update-banner-inner' });
  const bannerWrap = h('div', { class: 'about-update-banner-wrap' }, bannerInner);
  const metaInner = h('div', { class: 'about-update-meta-inner' });
  const metaWrap = h('div', { class: 'about-update-meta-wrap' }, metaInner);
  const updateBody = h('div', { class: 'about-update-body' }, bannerWrap, metaWrap);
  let lastAboutData = data;

  const renderUpdateBody = (info) => {
    const latestRelease = info?.latestRelease || null;
    const bannerNode = info?.updateError
      ? h(
          'div',
          {
            class: 'about-update-banner error',
            title: info.updateError
          },
          iconEl({ text: 'close' }),
          h('span', {
            text: `更新检查失败，请重试${info.updateError ? `：${info.updateError}` : ''}`
          })
        )
      : info?.hasUpdate && latestRelease
        ? h(
            'div',
            { class: 'about-update-banner available' },
            iconEl({ text: 'rocket_launch' }),
            h(
              'div',
              { class: 'about-update-text' },
              h('strong', { text: `发现新版本 v${latestRelease.version || latestRelease.tag}` }),
              latestRelease.name
                ? h('div', { class: 'about-update-sub', text: latestRelease.name })
                : null
            ),
            h('div', { class: 'spacer' }),
            h('a', {
              class: 'about-release-link',
              href: latestRelease.url || `${githubUrl}/releases`,
              target: '_blank',
              rel: 'noopener noreferrer',
              text: '查看 Release'
            })
          )
        : latestRelease
          ? h(
              'div',
              { class: 'about-update-banner up-to-date' },
              iconEl({ text: 'check' }),
              h('span', { text: '当前已是最新版本' })
            )
          : null;
    const metaNodes = [];
    if (latestRelease) {
      metaNodes.push(
        h('p', {
          class: 'muted',
          text: `最新 Release：${latestRelease.name || latestRelease.tag || latestRelease.version}${
            latestRelease.publishedAt ? ` · 发布于 ${formatDate(latestRelease.publishedAt)}` : ''
          }`
        })
      );
    }
    if (info?.checkedAt) {
      metaNodes.push(
        h('p', {
          class: 'muted',
          text: `最近检查：${formatDate(info.checkedAt)}`
        })
      );
    }
    bannerInner.replaceChildren(...(bannerNode ? [bannerNode] : []));
    metaInner.replaceChildren(...metaNodes);
  };

  const checkButton = h(
    'md-outlined-button',
    {
      '@click': async () => {
        checkButton.disabled = true;
        const loadingBanner = h(
          'div',
          { class: 'about-update-banner loading' },
          h('md-circular-progress', { indeterminate: true, 'aria-label': '检查更新中' }),
          h('span', { text: '检查更新中…' })
        );
        const existingBanner = bannerInner.querySelector('.about-update-banner');
        if (existingBanner) existingBanner.replaceWith(loadingBanner);
        else bannerInner.replaceChildren(loadingBanner);
        try {
          const next = await refreshUpdateStatus({ force: true });
          if (next) {
            lastAboutData = next;
            renderUpdateBody(next);
          } else {
            renderUpdateBody({
              ...lastAboutData,
              updateError: state.update?.error || '网络请求失败',
              checkedAt: new Date().toISOString()
            });
          }
        } finally {
          checkButton.disabled = false;
        }
      }
    },
    iconEl({ slot: 'icon', text: 'refresh' }),
    '检查更新'
  );
  renderUpdateBody(data);

  main.append(
    h(
      'section',
      { class: 'card about-card' },
      h(
        'div',
        { class: 'about-hero' },
        h('img', { class: 'about-logo', src: '/favicon.svg', alt: 'ClassMemos' }),
        h('h2', { class: 'about-title', text: 'ClassMemos' }),
        h(
          'a',
          {
            class: 'about-github',
            href: githubUrl,
            target: '_blank',
            rel: 'noopener noreferrer',
            text: githubUrl
          }
        )
      ),
      h(
        'div',
        { class: 'about-versions' },
        h(
          'div',
          { class: 'about-version-card' },
          h('h4', { text: '前端' }),
          metaRow('版本号', frontend.version),
          metaRow('构建号', frontend.buildNumber),
          frontend.builtAt ? metaRow('构建时间', formatDate(frontend.builtAt)) : null
        ),
        h(
          'div',
          { class: 'about-version-card' },
          h('h4', { text: '后端' }),
          metaRow('版本号', backend.version || '未知'),
          metaRow('构建号', backend.buildNumber || '未知'),
          backend.builtAt ? metaRow('构建时间', formatDate(backend.builtAt)) : null
        )
      ),
      h(
        'div',
        { class: 'about-update' },
        h(
          'div',
          { class: 'about-update-head' },
          h('h4', { text: '版本更新' }),
          h('div', { class: 'spacer' }),
          checkButton
        ),
        updateBody
      )
    )
  );
  attachSmoothHeight(bannerWrap, bannerInner);
  attachSmoothHeight(metaWrap, metaInner);
}

async function renderViewInto(host) {
  if (state.view === 'today') await renderToday(host);
  else if (state.view === 'history') await renderHistory(host);
  else if (state.view === 'announcements') await renderAnnouncements(host);
  else if (state.view === 'duty') await renderDuty(host);
  else if (state.view === 'manage') await renderManage(host);
}

async function render() {
  closeMobileFlyout();
  if (!state.auth) {
    renderLogin();
    updateDialogArea();
    return;
  }

  const token = ++viewToken;
  currentRenderToken = token;
  if (state.duty.codeTimer) {
    clearInterval(state.duty.codeTimer);
    state.duty.codeTimer = null;
  }

  normalizeView();

  const content = h('div', { class: 'view-content' });
  const main = h('div', { class: 'app-main' }, topBar(), content);
  app.replaceChildren(h('div', { class: 'app-shell' }, sidebar(), main));
  updateDialogArea();

  content.append(loadingBlock());
  renderingView = true;
  try {
    await renderViewInto(content);
  } catch (err) {
    handleError(err);
    if (err && err.status === 401) return;
  } finally {
    renderingView = false;
  }
  content.querySelectorAll('.loading-block').forEach((node) => node.remove());
  if (lastRequestFailure && lastRequestFailure.token === token) lastRequestFailure = null;
  content.append(footerEl());
  refreshSidebarNav();
  updateTopBarTitle();
}

/** Re-render only the view area. Navigation can show a spinner; post-actions stay silent. */
async function refreshContent({ loading = false } = {}) {
  const token = ++viewToken;
  currentRenderToken = token;
  if (state.duty.codeTimer) {
    clearInterval(state.duty.codeTimer);
    state.duty.codeTimer = null;
  }
  const content = document.querySelector('.app-main .view-content');
  if (!content) {
    await render();
    return;
  }
  const previousNodes = loading ? [...content.childNodes] : null;
  if (loading) content.replaceChildren(loadingBlock());
  const box = h('div', { class: 'view-body' });
  renderingView = true;
  try {
    await renderViewInto(box);
  } catch (err) {
    handleError(err);
    if (err && err.status === 401) return;
  } finally {
    renderingView = false;
  }
  if (token !== viewToken) return;
  const failed = Boolean(lastRequestFailure && lastRequestFailure.token === token);
  if (failed) {
    lastRequestFailure = null;
    if (previousNodes) content.replaceChildren(...previousNodes);
    refreshSidebarNav();
    updateTopBarTitle();
    return;
  }
  content.replaceChildren(box);
  content.append(footerEl());
  refreshSidebarNav();
  updateTopBarTitle();
}

function applyMe(me) {
  state.me = me.user;
  if (state.me) state.me.ai = me.ai || null;
  state.perms = new Set(me.permissions || []);
  state.isRoot = Boolean(me.isRoot || me.user?.isRoot);
  state.classes = me.classes || [];
}

function normalizeView() {
  const allowed = {
    today: can('memo.view_today'),
    history: can('memo.view_history'),
    announcements: true,
    duty: can('duty.view'),
    manage:
      can('admin.view_class_users') ||
      can('admin.view_classes') ||
      can('admin.edit_login_settings') ||
      can('admin.edit_oauth_settings') ||
      can('admin.edit_settings') ||
      can('admin.edit_ai_settings') ||
      can('admin.view_ai_logs') ||
      can('admin.edit_groups_of_all')
  };
  if (!allowed[state.view]) {
    state.view = ['today', 'history', 'announcements', 'duty', 'manage'].find((v) => allowed[v]) || 'announcements';
  }
}

function chooseClass() {
  if (!state.classes.length) {
    state.currentClassId = null;
    return;
  }
  const stored = state.currentClassId && state.classes.some((c) => c.id === state.currentClassId);
  if (!stored) state.currentClassId = state.classes[0].id;
}

async function afterLogin() {
  const me = await api.me();
  applyMe(me);
  state.auth = true;
  const oauthReturn = new URLSearchParams(window.location.search).get('oauth_return');
  if (oauthReturn && /^\/oauth\/authorize(?:\?|$)/.test(oauthReturn)) {
    window.location.replace(oauthReturn);
    return;
  }
  state.view = 'today';
  normalizeView();
  chooseClass();
  await render();
  toast('登录成功');
  void refreshUpdateStatus();
  startUpdatePolling();
  await refreshAnnouncements({ popup: true });
}

/* ------------------------------- Boot ------------------------------- */

async function boot() {
  try {
    const status = await api.status();
    if (!status.setupComplete) {
      window.location.replace('/setup');
      return;
    }
    state.settings = { ...state.settings, ...status.settings };
    applyBlurType(state.settings.blurType);
    document.title = state.settings.siteName || 'ClassMemos';

    const me = await api.me();
    if (!me.authenticated) {
      state.auth = false;
      if (hasDeviceQuery()) {
        await renderDeviceLogin();
      } else {
        renderLogin();
      }
      return;
    }
    applyMe(me);
    state.auth = true;
    normalizeView();
    chooseClass();
    await render();
    try {
      const flash = sessionStorage.getItem('std_flash_toast');
      if (flash) {
        sessionStorage.removeItem('std_flash_toast');
        toast(flash);
      }
    } catch {
      /* ignore storage errors */
    }
    void refreshUpdateStatus();
    startUpdatePolling();
    await refreshAnnouncements({ popup: true });
  } catch (err) {
    toast(requestFailureMessage(err), true);
  }
}

/*
 * Material-style pointer ripple, mirroring Cloudreve's MUI TouchRipple:
 * the outer circle expands from 10% to 30% opacity while an inner child fades
 * out on release. A quick tap therefore starts fading immediately instead of
 * waiting for the expand animation to finish. Only one ripple is created per
 * press, including WebViews that synthesize a mouse event after a touch.
 */
const RIPPLE_TARGETS =
  '.side-item, .side-sub-item, .user-chip, .history-head, .completion-student-row, .announcement, .toast-close';
const MATERIAL_RIPPLE_TARGETS =
  'md-filled-button, md-filled-tonal-button, md-outlined-button, md-text-button, md-icon-button';
const activeRipples = new Map();
const recentTouches = new WeakMap();

function appendRipple(container, host, event) {
  const rect = host.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  const radius = Math.hypot(Math.max(x, rect.width - x), Math.max(y, rect.height - y));
  const ripple = document.createElement('span');
  ripple.className = 'ripple ripple-visible';
  ripple.style.left = `${x}px`;
  ripple.style.top = `${y}px`;
  ripple.style.width = `${radius * 2}px`;
  ripple.style.height = `${radius * 2}px`;
  const child = document.createElement('span');
  child.className = 'ripple-child';
  ripple.append(child);
  container.append(ripple);
  return ripple;
}

function createRipple(host, event) {
  let container = host.querySelector('.ripple-container');
  if (!container) {
    container = document.createElement('span');
    container.className = 'ripple-container';
    host.append(container);
  }
  return appendRipple(container, host, event);
}

function rippleColorFor(host) {
  const style = getComputedStyle(host);
  const custom = style.getPropertyValue('--app-ripple-color').trim();
  if (custom) return custom;
  const name = host.localName;
  let variable = '';
  if (name === 'md-filled-button') variable = '--md-sys-color-on-primary';
  else if (name === 'md-filled-tonal-button') variable = '--md-sys-color-on-secondary-container';
  else if (name === 'md-outlined-button' || name === 'md-text-button') {
    variable = '--md-sys-color-primary';
  } else if (name === 'md-icon-button') variable = '--md-sys-color-on-surface-variant';
  const themed = variable ? style.getPropertyValue(variable).trim() : '';
  return themed || style.color || 'currentColor';
}

function syncOverlayRipple(ripple) {
  if (!ripple || !ripple.isConnected) return;
  const host = ripple._sourceButton;
  const container = ripple._overlayContainer;
  if (!host || !host.isConnected || !container || !container.isConnected) {
    removeRipple(ripple);
    return;
  }
  const rect = host.getBoundingClientRect();
  const style = getComputedStyle(host);
  if (
    rect.width <= 0 ||
    rect.height <= 0 ||
    style.display === 'none' ||
    style.visibility === 'hidden'
  ) {
    removeRipple(ripple);
    return;
  }
  container.style.left = `${rect.left}px`;
  container.style.top = `${rect.top}px`;
  container.style.width = `${rect.width}px`;
  container.style.height = `${rect.height}px`;
  requestAnimationFrame(() => syncOverlayRipple(ripple));
}

function createOverlayRipple(host, event) {
  const rect = host.getBoundingClientRect();
  const container = document.createElement('span');
  container.className = 'ripple-overlay-container';
  container.style.left = `${rect.left}px`;
  container.style.top = `${rect.top}px`;
  container.style.width = `${rect.width}px`;
  container.style.height = `${rect.height}px`;
  container.style.color = rippleColorFor(host);
  document.body.append(container);
  const ripple = appendRipple(container, host, event);
  ripple._sourceButton = host;
  ripple._overlayContainer = container;
  requestAnimationFrame(() => syncOverlayRipple(ripple));
  return ripple;
}

function removeRipple(ripple) {
  if (!ripple) return;
  const parent = ripple.parentElement;
  ripple.remove();
  if (parent && parent.classList.contains('ripple-overlay-container')) parent.remove();
}

function releaseRipple(ripple) {
  if (!ripple || ripple.dataset.leaving === '1') return;
  ripple.dataset.leaving = '1';
  const child = ripple.querySelector('.ripple-child');
  if (!child) {
    removeRipple(ripple);
    return;
  }
  // MUI removes the ripple after its fixed 550ms exit duration, even when the
  // expand animation is still running.
  child.classList.add('ripple-child-leaving');
  child.addEventListener('animationend', () => removeRipple(ripple), { once: true });
  // Fallback for WebViews that do not fire animationend reliably.
  setTimeout(() => removeRipple(ripple), 700);
}

document.addEventListener('pointerdown', (event) => {
  if (event.isPrimary === false || event.button !== 0 || activeRipples.has(event.pointerId)) return;
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  let directHost = target.closest(RIPPLE_TARGETS);
  let materialHost = target.closest(MATERIAL_RIPPLE_TARGETS);
  // Material buttons inside a direct ripple host (e.g. edit/delete buttons in
  // announcement cards) should use the overlay ripple, not the ancestor host.
  if (directHost && materialHost && directHost.contains(materialHost)) {
    directHost = null;
  } else if (materialHost && directHost && materialHost.contains(directHost)) {
    materialHost = null;
  }
  const host = directHost || materialHost;
  if (!host) return;
  if (
    host.disabled ||
    host.hasAttribute('disabled') ||
    host.getAttribute('aria-disabled') === 'true'
  ) {
    return;
  }
  if (host.matches('.announcement') && target.closest('button')) return;

  const now = performance.now();
  const lastTouch = recentTouches.get(host);
  if (
    event.pointerType === 'mouse' &&
    (event.sourceCapabilities?.firesTouchEvents ||
      (event.sourceCapabilities == null &&
        lastTouch &&
        now - lastTouch.at < 800 &&
        Math.hypot(event.clientX - lastTouch.x, event.clientY - lastTouch.y) <= 32))
  ) {
    return;
  }
  if (event.pointerType === 'touch') {
    recentTouches.set(host, { x: event.clientX, y: event.clientY, at: now });
  }

  activeRipples.set(
    event.pointerId,
    directHost ? createRipple(host, event) : createOverlayRipple(host, event)
  );
});

for (const type of ['pointerup', 'pointercancel']) {
  document.addEventListener(
    type,
    (event) => {
      const ripple = activeRipples.get(event.pointerId);
      if (!ripple) return;
      activeRipples.delete(event.pointerId);
      releaseRipple(ripple);
    },
    true
  );
}

// If a dialog starts closing, remove ripples owned by its buttons immediately
// so they do not stay behind after the dialog disappears.
document.addEventListener(
  'close',
  (event) => {
    const host = event.target;
    if (!host || host.localName !== 'md-dialog') return;
    for (const [pointerId, ripple] of activeRipples) {
      const button = ripple?._sourceButton;
      if (button && host.contains(button)) {
        removeRipple(ripple);
        activeRipples.delete(pointerId);
      }
    }
  },
  true
);

/* Dismiss the mobile submenu flyout on outside clicks, resize, or scrolling. */
document.addEventListener(
  'pointerdown',
  (event) => {
    if (!mobileFlyout) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('.side-mobile-flyout')) return;
    if (target?.closest('.sidebar .side-group')) return;
    closeMobileFlyout();
  },
  true
);
window.addEventListener('resize', () => {
  closeMobileFlyout();
  updateDialogArea();
});
window.addEventListener(
  'scroll',
  () => {
    if (mobileFlyout) closeMobileFlyout();
  },
  true
);

startAnnouncementPolling();
boot();

import './material.js';

import { api } from './api.js';
import { renderMarkdown } from './markdown.js';
import {
  h,
  toast,
  applyStoredTheme,
  cycleTheme,
  themeIcon,
  getTheme,
  roleBadge,
  roleLabel,
  ROLE_LABELS,
  ROLE_ICONS,
  formatDate,
  formatDay,
  formatUtcOffset,
  parseCsv,
  downloadText,
  downloadBlob
} from './ui.js';

applyStoredTheme();

const app = document.getElementById('app');

const RANK = { user: 0, rep: 1, officer: 2, teacher: 3, admin: 4, superadmin: 5 };

const state = {
  auth: false,
  me: null,
  permissions: {},
  assignableRoles: [],
  classes: [],
  currentClassId: localStorage.getItem('std_class') || null,
  view: 'today',
  settings: { siteName: '班级备忘录', subtitle: '每日作业与班级公告', footer: '' },
  today: null,
  editingToday: false,
  history: { items: [], page: 1, pageSize: 20, total: 0, from: '', to: '', expanded: new Set(), editingId: null },
  announcements: [],
  unreadCount: 0,
  duty: {
    view: 'display',
    date: '',
    presets: [],
    members: [],
    attendance: {},
    classStudents: [],
    canManage: false,
    editing: false,
    draftSelected: {},
    draftTasks: {},
    draftAttendance: {}
  },
  manage: {
    view: 'users',
    classes: [],
    overview: null,
    users: { items: [], page: 1, pageSize: 50, total: 0, totalPages: 1, search: '', role: '', classId: '' }
  },
  searchTimer: null
};

/* ------------------------------- Utilities ------------------------------- */

function currentClass() {
  return state.classes.find((c) => c.id === state.currentClassId) || state.classes[0] || null;
}

function canManageTarget(target) {
  const me = state.me;
  if (!me || !target) return false;
  if (target.role === 'superadmin') return me.id === target.id;
  if (RANK[me.role] >= RANK.admin) return true;
  if (me.role === 'teacher') {
    if (RANK[target.role] > RANK.officer) return false;
    return (target.classIds || []).some((id) => (me.classIds || []).includes(id));
  }
  return false;
}

function handleError(err) {
  if (err && err.status === 401) {
    state.auth = false;
    renderLogin();
    return;
  }
  toast(err.message || '操作失败', true);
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
  return h('div', { class: 'empty-state' }, h('md-icon', { text: icon }), h('p', { text }));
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

  const dlg = h(
    'md-dialog',
    {},
    h('div', { slot: 'headline', text: title }),
    content,
    h(
      'div',
      { slot: 'actions' },
      h('md-text-button', { '@click': () => dlg.close('cancel') }, '取消'),
      h('md-filled-button', { '@click': () => dlg.close('ok') }, submitText)
    )
  );
  document.body.append(dlg);
  dlg.addEventListener('closed', () => {
    if (dlg.returnValue === 'ok') {
      const values = {};
      inputs.forEach((i) => {
        values[i.key] = i.getValue();
      });
      onSubmit(values);
    }
    dlg.remove();
  });
  dlg.show();
}

/* ------------------------------- Login ------------------------------- */

function renderLogin() {
  const username = h('md-outlined-text-field', { class: 'field', label: '学号', required: true });
  const password = h('md-outlined-text-field', {
    class: 'field',
    label: '密码',
    type: 'password',
    required: true
  });
  const errorText = h('p', { class: 'error-text' });
  const submit = h(
    'md-filled-button',
    { type: 'submit' },
    h('md-icon', { slot: 'icon', text: 'login' }),
    '登录'
  );

  const form = h(
    'form',
    {
      '@submit': async (e) => {
        e.preventDefault();
        errorText.textContent = '';
        submit.disabled = true;
        try {
          await api.login({ username: username.value, password: password.value });
          await afterLogin();
        } catch (err) {
          errorText.textContent = err.message || '登录失败';
          submit.disabled = false;
        }
      }
    },
    username,
    password,
    errorText,
    h('div', { class: 'actions' }, submit)
  );

  const panel = h(
    'div',
    { class: 'panel' },
    h(
      'div',
      { class: 'brand', style: { marginBottom: '20px' } },
      h('div', { class: 'brand-logo' }, h('md-icon', { text: 'event_note' })),
      h(
        'div',
        { class: 'brand-text' },
        h('h1', { text: state.settings.siteName || '班级备忘录' }),
        h('p', { class: 'brand-subtitle', text: '请登录以查看班级备忘录' })
      )
    ),
    form
  );

  app.replaceChildren(h('div', { class: 'centered-page' }, panel));
}

/* ------------------------------- Shell ------------------------------- */

function openProfileDialog() {
  const me = state.me;
  if (!me) return;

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
    h('md-icon', { slot: 'icon', text: 'lock_reset' }),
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
        '权限',
        h('span', { class: 'profile-role' }, h('md-icon', { text: ROLE_ICONS[me.role] || 'person' }), roleLabel(me.role))
      ),
      infoRow('所在班级', classNodes.length ? h('div', { class: 'profile-classes' }, classNodes) : '未分配'),
      infoRow('设备 SN', me.deviceSn || '—'),
      infoRow('设备 MAC', me.deviceMac || '—'),
      infoRow('创建时间', formatDate(me.createdAt)),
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
      await render();
      await refreshAnnouncements({ popup: true });
    });
    return select;
  }
  if (cls) {
    return h('span', { class: 'user-chip' }, h('md-icon', { text: 'class' }), cls.name);
  }
  return null;
}

function appBar() {
  const themeButton = h(
    'md-icon-button',
    {
      title: '切换主题（跟随系统 / 浅色 / 深色）',
      '@click': (e) => {
        const next = cycleTheme();
        e.currentTarget.querySelector('md-icon').textContent = themeIcon(next);
      }
    },
    h('md-icon', { text: themeIcon(getTheme()) })
  );

  const logout = h(
    'md-outlined-button',
    {
      '@click': async () => {
        await api.logout().catch(() => {});
        state.auth = false;
        state.me = null;
        renderLogin();
      }
    },
    h('md-icon', { slot: 'icon', text: 'logout' }),
    '退出'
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
    h('md-icon', { text: ROLE_ICONS[me.role] || 'person' }),
    `${me.displayName || me.username}`
  );

  return h(
    'header',
    { class: 'app-bar' },
    h(
      'div',
      { class: 'container app-bar-inner' },
      h(
        'div',
        { class: 'brand' },
        h('div', { class: 'brand-logo' }, h('md-icon', { text: 'event_note' })),
        h(
          'div',
          { class: 'brand-text' },
          h('h1', { class: 'brand-title', text: state.settings.siteName || '班级备忘录' }),
          h('p', { class: 'brand-subtitle', text: state.settings.subtitle || '' })
        )
      ),
      h('div', { class: 'spacer' }),
      classSwitcher(),
      themeButton,
      userChip,
      logout
    )
  );
}

function navItem(view, icon, label) {
  const item = h(
    'button',
    {
      class: `nav-item${state.view === view ? ' active' : ''}`,
      type: 'button',
      'data-nav': view,
      '@click': () => {
        if (state.view === view) return;
        state.view = view;
        state.editingToday = false;
        state.history.editingId = null;
        render();
      }
    },
    h('md-icon', { text: icon }),
    label
  );
  if (view === 'announcements' && state.unreadCount > 0) {
    item.append(h('span', { class: 'red-dot', title: `${state.unreadCount} 条未读公告` }));
  }
  return item;
}

function updateUnreadDot() {
  const btn = document.querySelector('[data-nav="announcements"]');
  if (!btn) return;
  btn.querySelector('.red-dot')?.remove();
  if (state.unreadCount > 0) {
    btn.append(h('span', { class: 'red-dot', title: `${state.unreadCount} 条未读公告` }));
  }
}

function navBar() {
  const items = [
    navItem('today', 'today', '今日备忘录'),
    navItem('history', 'history', '历史备忘录'),
    navItem('announcements', 'campaign', '班级公告'),
    navItem('duty', 'cleaning_services', '值日记录')
  ];
  if (state.permissions.canManageUsers) {
    items.push(navItem('manage', 'admin_panel_settings', '管理后台'));
  }
  return h('nav', { class: 'app-nav' }, items);
}

function footerEl() {
  return h('footer', { class: 'site-footer' }, state.settings.footer || '');
}

/* ------------------------------- Memo helpers ------------------------------- */

function renderMemoContent(memo) {
  const wrap = h('div', {});
  const items = memo.items || [];
  if (items.length) {
    const list = h('div', { class: 'memo-items' });
    items.forEach((item) => {
      list.append(
        h(
          'div',
          { class: 'memo-item' },
          item.subject
            ? h('div', { class: 'memo-item-head' }, h('md-icon', { text: 'assignment' }), h('span', { class: 'memo-subject', text: item.subject }))
            : null,
          h('p', { class: 'memo-content', text: item.content })
        )
      );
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
  const items = (initial.items || []).map((i) => ({ subject: i.subject || '', content: i.content || '' }));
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
        h('md-icon', { text: 'delete' })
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
    h('md-icon', { slot: 'icon', text: 'add' }),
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
            .map((i) => ({ subject: i.subject.trim(), content: i.content.trim() }))
            .filter((i) => i.subject || i.content),
          note: note.value.trim()
        })
    },
    h('md-icon', { slot: 'icon', text: 'save' }),
    '保存'
  );

  const cancel = onCancel
    ? h('md-text-button', { '@click': onCancel }, '取消')
    : null;

  return h(
    'div',
    {},
    h('h4', { style: { margin: '0 0 12px' }, text: '作业条目' }),
    itemsWrap,
    h('div', { class: 'editor-actions' }, add),
    h('div', { style: { marginTop: '18px' } }, note),
    h('div', { class: 'editor-actions', style: { marginTop: '16px' } }, save, cancel)
  );
}

/* ------------------------------- Views ------------------------------- */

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
  const canEdit = state.permissions.canEditMemo;

  const header = h(
    'div',
    { class: 'card-head' },
    h('md-icon', { text: 'today' }),
    h('h3', { text: `${cls.name} · 今日备忘录` }),
    h('div', { class: 'spacer' }),
    canEdit && !state.editingToday
      ? h(
          'md-filled-tonal-button',
          {
            '@click': () => {
              state.editingToday = true;
              render();
            }
          },
          h('md-icon', { slot: 'icon', text: memo ? 'edit' : 'add' }),
          memo ? '编辑' : '设置今日备忘录'
        )
      : null
  );

  const card = h('section', { class: 'card' }, header);

  if (canEdit && state.editingToday) {
    card.append(
      memoEditor(memo || { items: [], note: '' }, {
        onSave: async (payload) => {
          try {
            const result = await api.saveMemo(cls.id, payload);
            toast(result && result.memo ? '今日备忘录已保存' : '今日备忘录已删除');
            state.editingToday = false;
            render();
          } catch (err) {
            handleError(err);
          }
        },
        onCancel: () => {
          state.editingToday = false;
          render();
        }
      })
    );
  } else if (memo) {
    card.append(
      h(
        'div',
        { class: 'memo-meta' },
        h('span', { class: 'memo-date-badge' }, h('md-icon', { text: 'calendar_today', style: { fontSize: '18px' } }), formatDay(memo.date)),
        h('span', { text: `最后更新：${formatDate(memo.updatedAt)}` }),
        memo.authorName ? h('span', { text: `编辑者：${memo.authorName}` }) : null
      ),
      renderMemoContent(memo)
    );
  } else {
    card.append(emptyState('event_available', '今日暂无备忘录。'));
  }

  main.append(card);
}

function historyRow(memo) {
  const expanded = state.history.expanded.has(memo.id);
  const editing = state.history.editingId === memo.id;
  const cls = currentClass();

  const head = h(
    'div',
    {
      class: 'history-head',
      '@click': () => {
        if (expanded) state.history.expanded.delete(memo.id);
        else state.history.expanded.add(memo.id);
        if (!expanded && state.history.editingId === memo.id) state.history.editingId = null;
        render();
      }
    },
    h('md-icon', { text: expanded ? 'expand_more' : 'chevron_right' }),
    h('md-icon', { text: 'event_note' }),
    h('span', { class: 'history-date', text: formatDay(memo.date) }),
    h('span', { class: 'count-pill', text: `${(memo.items || []).length} 项作业` })
  );

  const row = h('div', { class: 'history-row' }, head);

  if (expanded) {
    const body = h('div', { class: 'history-body' });
    if (editing) {
      body.append(
        memoEditor(memo, {
          onSave: async (payload) => {
            try {
              await api.updateHistory(cls.id, memo.id, payload);
              toast('历史备忘录已更新');
              state.history.editingId = null;
              render();
            } catch (err) {
              handleError(err);
            }
          },
          onCancel: () => {
            state.history.editingId = null;
            render();
          }
        })
      );
    } else {
      body.append(renderMemoContent(memo));
      const actions = h('div', { class: 'editor-actions', style: { marginTop: '14px' } });
      if (state.permissions.canEditMemo) {
        actions.append(
          h(
            'md-outlined-button',
            {
              '@click': () => {
                state.history.editingId = memo.id;
                render();
              }
            },
            h('md-icon', { slot: 'icon', text: 'edit' }),
            '修改'
          )
        );
      }
      if (RANK[state.me.role] >= RANK.admin) {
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
                  render();
                } catch (err) {
                  handleError(err);
                }
              }
            },
            h('md-icon', { slot: 'icon', text: 'delete' }),
            '删除'
          )
        );
      }
      if (actions.childNodes.length) body.append(actions);
    }
    row.append(body);
  }

  return row;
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
        render();
      }
    },
    h('md-icon', { slot: 'icon', text: 'filter_alt' }),
    '筛选'
  );
  const reset = h(
    'md-text-button',
    {
      '@click': () => {
        state.history.from = '';
        state.history.to = '';
        state.history.page = 1;
        render();
      }
    },
    '重置'
  );

  const card = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-head' }, h('md-icon', { text: 'history' }), h('h3', { text: `${cls.name} · 历史备忘录` })),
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
      render();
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
      h('md-icon', { slot: 'icon', text: 'chevron_left' }),
      '上一页'
    ),
    h('span', { class: 'muted', text: `第 ${page} / ${totalPages} 页` }),
    h(
      'md-outlined-button',
      { disabled: page >= totalPages, '@click': () => onChange(page + 1) },
      '下一页',
      h('md-icon', { slot: 'icon', text: 'chevron_right' })
    )
  );
}

function announcementDialog(existing) {
  const cls = currentClass();
  formDialog({
    title: existing ? '编辑公告' : '发布班级公告',
    fields: [
      { key: 'title', label: '公告标题', value: existing ? existing.title : '', required: true },
      {
        key: 'content',
        label: '公告内容（支持 Markdown / HTML）',
        type: 'textarea',
        rows: 6,
        value: existing ? existing.content : '',
        supportingText: '支持 Markdown 语法与 HTML 标签'
      },
      {
        key: 'important',
        label: '设为重要公告',
        type: 'switch',
        value: existing ? Boolean(existing.important) : false,
        supportingText: '重要公告会在用户进入系统时弹出提醒'
      }
    ],
    submitText: existing ? '保存' : '发布',
    onSubmit: async (values) => {
      if (!values.title.trim() || !values.content.trim()) {
        toast('标题和内容不能为空', true);
        return;
      }
      try {
        const payload = { title: values.title, content: values.content, important: values.important };
        if (existing) await api.updateAnnouncement(existing.id, payload);
        else await api.createAnnouncement(cls.id, payload);
        toast(existing ? '公告已更新' : '公告已发布');
        render();
      } catch (err) {
        handleError(err);
      }
    }
  });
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
          ? h('span', { class: 'headline-important' }, h('md-icon', { text: 'priority_high' }), '重要公告')
          : '班级公告'
      ),
      h(
        'div',
        { slot: 'content', class: 'announcement-dialog' },
        h('h3', { class: 'announcement-dialog-title', text: item.title }),
        h('div', { class: 'announcement-meta', text: `${item.authorName || '未知'} · ${formatDate(item.createdAt)}` }),
        h('div', { class: 'markdown', html: renderMarkdown(item.content) })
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

async function refreshAnnouncements({ popup = false } = {}) {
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
    handleError(err);
    return;
  }
  state.announcements = data.items || [];
  state.unreadCount = data.unreadCount || 0;
  updateUnreadDot();

  if (popup) {
    const pending = state.announcements.filter((a) => a.important && !a.read);
    for (const item of pending) {
      await openAnnouncementDialog(item);
    }
  }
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
    h('md-icon', { text: 'campaign' }),
    h('h3', { text: `${cls.name} · 班级公告` }),
    h('div', { class: 'spacer' }),
    state.permissions.canManageAnnouncements
      ? h(
          'md-filled-button',
          { '@click': () => announcementDialog(null) },
          h('md-icon', { slot: 'icon', text: 'add' }),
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
      if (state.permissions.canManageAnnouncements) {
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
            h('md-icon', { text: 'edit' })
          ),
          h(
            'md-icon-button',
            {
              title: '删除',
              '@click': async (e) => {
                e.stopPropagation();
                const ok = await confirmDialog(`确定删除公告「${item.title}」吗？`);
                if (!ok) return;
                try {
                  await api.deleteAnnouncement(item.id);
                  toast('已删除');
                  render();
                } catch (err) {
                  handleError(err);
                }
              }
            },
            h('md-icon', { text: 'delete' })
          )
        );
      }
      card.append(
        h(
          'div',
          {
            class: `announcement${item.read ? '' : ' unread'}`,
            '@click': async () => {
              await openAnnouncementDialog(item);
              render();
            }
          },
          h(
            'div',
            { class: 'announcement-head' },
            item.important ? h('md-icon', { class: 'important-icon', text: 'priority_high' }) : null,
            h('h4', { class: 'announcement-title', text: item.title }),
            item.read ? null : h('span', { class: 'unread-badge', text: '未读' }),
            actions
          ),
          h('div', {
            class: 'announcement-body markdown announcement-preview',
            html: renderMarkdown(item.content)
          }),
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

function dutyTab(view, icon, label) {
  return h(
    'button',
    {
      class: `nav-item${state.duty.view === view ? ' active' : ''}`,
      type: 'button',
      '@click': () => {
        if (state.duty.view === view) return;
        state.duty.view = view;
        state.duty.editing = false;
        render();
      }
    },
    h('md-icon', { text: icon }),
    label
  );
}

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
  d.members = data.members || [];
  d.attendance = data.attendance || {};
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
  if (!d.canManage && d.view !== 'display') d.view = 'display';

  const tabs = [dutyTab('display', 'visibility', '值日展示')];
  if (d.canManage) {
    tabs.push(dutyTab('settings', 'edit_note', '值日生设置'));
    tabs.push(dutyTab('presets', 'tune', '任务预设'));
    tabs.push(dutyTab('records', 'fact_check', '考勤记录'));
  }
  main.append(h('div', { class: 'app-nav' }, tabs));

  if (d.view === 'display') renderDutyDisplay(main);
  else if (d.view === 'settings') renderDutySettings(main);
  else if (d.view === 'presets') renderDutyPresets(main);
  else if (d.view === 'records') await renderDutyRecords(main);
}

function attendanceDirty() {
  const d = state.duty;
  return d.members.some((m) => Boolean(d.attendance[m.studentId]) !== Boolean(d.draftAttendance[m.studentId]));
}

function updateAttendButton() {
  const btn = document.querySelector('.duty-attend-btn');
  if (btn) btn.disabled = !attendanceDirty();
}

function openAttendanceDialog() {
  const cls = currentClass();
  const d = state.duty;
  formDialog({
    title: '校验登录密码',
    fields: [{ key: 'password', label: '请输入你的登录密码', type: 'password', required: true }],
    submitText: '确认考勤',
    onSubmit: async (values) => {
      if (!values.password) {
        toast('请输入密码', true);
        return;
      }
      const records = d.members.map((m) => ({
        studentId: m.studentId,
        qualified: Boolean(d.draftAttendance[m.studentId])
      }));
      try {
        await api.dutyAttendance(cls.id, { date: d.date, password: values.password, records });
        toast('考勤已保存');
        render();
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
      h('md-icon', { text: 'cleaning_services' }),
      h('h3', { text: '今日值日生' }),
      h('div', { class: 'spacer' }),
      h(
        'span',
        { class: 'memo-date-badge' },
        h('md-icon', { text: 'calendar_today', style: { fontSize: '18px' } }),
        formatDay(d.date)
      )
    )
  );

  if (!d.members.length) {
    card.append(emptyState('cleaning_services', '今日暂未安排值日生。'));
    main.append(card);
    return;
  }

  const list = h('div', { class: 'duty-list' });
  d.members.forEach((m) => {
    const row = h('div', { class: 'duty-row' });
    if (d.canManage) {
      const cb = h('md-checkbox', { checked: Boolean(d.draftAttendance[m.studentId]) });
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

  if (d.canManage) {
    const button = h(
      'md-filled-button',
      { class: 'duty-attend-btn', disabled: true, '@click': () => openAttendanceDialog() },
      h('md-icon', { slot: 'icon', text: 'task_alt' }),
      '考勤并标记为达标'
    );
    card.append(h('div', { class: 'editor-actions', style: { marginTop: '18px' } }, button));
    updateAttendButton();
  }

  main.append(card);
}

function renderDutySettings(main) {
  const cls = currentClass();
  const d = state.duty;

  const head = h(
    'div',
    { class: 'card-head' },
    h('md-icon', { text: 'edit_note' }),
    h('h3', { text: '值日生设置' }),
    h('div', { class: 'spacer' }),
    d.editing
      ? null
      : h(
          'md-filled-tonal-button',
          {
            '@click': () => {
              d.editing = true;
              render();
            }
          },
          h('md-icon', { slot: 'icon', text: 'edit' }),
          '编辑值日生'
        )
  );

  const card = h('section', { class: 'card' }, head);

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
                render();
              } catch (err) {
                handleError(err);
              }
            }
          },
          h('md-icon', { slot: 'icon', text: 'check' }),
          '确定'
        ),
        h(
          'md-text-button',
          {
            '@click': () => {
              d.editing = false;
              render();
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
                render();
              } catch (err) {
                handleError(err);
              }
            }
          },
          h('md-icon', { slot: 'icon', text: 'save' }),
          '保存'
        )
      )
    );
  }

  main.append(card);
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
          render();
        } catch (err) {
          handleError(err);
        }
      }
    },
    h('md-icon', { slot: 'icon', text: 'add' }),
    '添加'
  );

  const card = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-head' }, h('md-icon', { text: 'tune' }), h('h3', { text: '任务预设' })),
    h('div', { class: 'filter-bar' }, input, add)
  );

  if (!d.presets.length) {
    card.append(emptyState('tune', '暂无任务预设。'));
  } else {
    d.presets.forEach((p) => {
      card.append(
        h(
          'div',
          { class: 'book-row' },
          h('md-icon', { text: 'label' }),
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
                  render();
                } catch (err) {
                  handleError(err);
                }
              }
            },
            h('md-icon', { text: 'delete' })
          )
        )
      );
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
        render();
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

  const exportBtn = h(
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
    h('md-icon', { slot: 'icon', text: 'download' }),
    '导出 XLSX'
  );

  const card = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-head' }, h('md-icon', { text: 'fact_check' }), h('h3', { text: '考勤记录' }), h('div', { class: 'spacer' }), exportBtn)
  );

  if (!groups.length) {
    card.append(emptyState('fact_check', '暂无考勤记录。'));
  } else {
    groups.forEach((group) => {
      const table = h(
        'table',
        { class: 'user-table' },
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            h('th', { text: '学号' }),
            h('th', { text: '姓名' }),
            h('th', { text: '任务' }),
            h('th', { text: '达标' }),
            h('th', { text: '操作' })
          )
        )
      );
      const tbody = h('tbody', {});
      group.entries.forEach((entry) => {
        tbody.append(
          h(
            'tr',
            {},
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
            ),
            h(
              'td',
              {},
              h(
                'div',
                { class: 'actions' },
                h('md-icon-button', { title: '编辑', '@click': () => openDutyRecordDialog(entry) }, h('md-icon', { text: 'edit' })),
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
                        render();
                      } catch (err) {
                        handleError(err);
                      }
                    }
                  },
                  h('md-icon', { text: 'delete' })
                )
              )
            )
          )
        );
      });
      table.append(tbody);
      card.append(h('div', { class: 'duty-record-group' }, h('h4', { text: formatDay(group.date) }), h('div', { class: 'table-wrap' }, table)));
    });
  }

  main.append(card);
}

/* ------------------------------- Manage ------------------------------- */

async function renderManage(main) {
  if (!state.permissions.canManageUsers) {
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
  state.manage.classes = overview.classes;
  state.permissions = { ...state.permissions, ...overview.permissions };
  state.assignableRoles = overview.assignableRoles;

  if (state.manage.view === 'classes' && !overview.permissions.canManageClasses) state.manage.view = 'users';
  if (state.manage.view === 'settings' && !overview.permissions.canManageSettings) state.manage.view = 'users';

  const tabs = [h(
    'button',
    {
      class: `nav-item${state.manage.view === 'users' ? ' active' : ''}`,
      '@click': () => {
        state.manage.view = 'users';
        render();
      }
    },
    h('md-icon', { text: 'group' }),
    '用户管理'
  )];
  if (overview.permissions.canManageClasses) {
    tabs.push(
      h(
        'button',
        {
          class: `nav-item${state.manage.view === 'classes' ? ' active' : ''}`,
          '@click': () => {
            state.manage.view = 'classes';
            render();
          }
        },
        h('md-icon', { text: 'school' }),
        '班级管理'
      )
    );
  }
  if (overview.permissions.canManageSettings) {
    tabs.push(
      h(
        'button',
        {
          class: `nav-item${state.manage.view === 'settings' ? ' active' : ''}`,
          '@click': () => {
            state.manage.view = 'settings';
            render();
          }
        },
        h('md-icon', { text: 'settings' }),
        '系统设置'
      )
    );
  }

  main.append(h('div', { class: 'app-nav' }, tabs));

  if (state.manage.view === 'users') await renderUsers(main);
  else if (state.manage.view === 'classes') renderClasses(main);
  else renderSettings(main);
}

async function exportUsersCsv() {
  try {
    const data = await api.exportUsers({
      search: state.manage.users.search,
      role: state.manage.users.role,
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
  const iRole = idx(['权限']);
  const iClass = idx(['班级']);
  const iSn = idx(['设备SN', 'SN', '设备sn']);
  const iMac = idx(['设备Mac', '设备MAC', 'Mac']);

  const users = rows
    .slice(1)
    .map((r) => ({
      username: (r[iUser] || '').trim(),
      displayName: (r[iName] || '').trim(),
      password: (r[iPass] || '').trim(),
      role: iRole >= 0 ? (r[iRole] || '').trim() : '',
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

  const search = h('md-outlined-text-field', {
    label: '搜索学号 / 姓名',
    value: u.search,
    style: { minWidth: '220px' }
  });

  const roleSelect = h('md-outlined-select', { label: '权限筛选' });
  roleSelect.append(h('md-select-option', { value: '' }, h('div', { slot: 'headline', text: '全部权限' })));
  (state.manage.overview?.assignableRoles || []).concat('superadmin').forEach((role) => {
    if (!ROLE_LABELS[role]) return;
    roleSelect.append(h('md-select-option', { value: role }, h('div', { slot: 'headline', text: ROLE_LABELS[role] })));
  });
  roleSelect.value = u.role;
  roleSelect.addEventListener('change', () => {
    state.manage.users.role = roleSelect.value;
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

  const addButton = h(
    'md-filled-button',
    { '@click': () => openUserDialog(null, refresh) },
    h('md-icon', { slot: 'icon', text: 'person_add' }),
    '添加用户'
  );
  const importButton = h(
    'md-outlined-button',
    { '@click': () => fileInput.click() },
    h('md-icon', { slot: 'icon', text: 'upload_file' }),
    '导入'
  );
  const exportButton = h(
    'md-outlined-button',
    { '@click': () => exportUsersCsv() },
    h('md-icon', { slot: 'icon', text: 'download' }),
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
      h('md-icon', { text: 'group' }),
      title,
      h('div', { class: 'spacer' }),
      h('div', { class: 'actions' }, importButton, exportButton, addButton, fileInput)
    ),
    h('div', { class: 'filter-bar' }, search, roleSelect, classSelect),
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
        role: state.manage.users.role,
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

  function renderTable() {
    tableHost.replaceChildren();
    if (!state.manage.users.items.length) {
      tableHost.append(emptyState('group_off', '没有符合条件的用户。'));
      return;
    }

    const isAdmin = RANK[state.me.role] >= RANK.admin;
    const headerCells = [
      h('th', { text: '学号' }),
      h('th', { text: '姓名' }),
      h('th', { text: '权限' }),
      h('th', { text: '所在班级' })
    ];
    if (isAdmin) headerCells.push(h('th', { text: '设备 SN / MAC' }));
    headerCells.push(h('th', { text: '创建时间' }), h('th', { text: '操作' }));

    const table = h('table', { class: 'user-table' }, h('thead', {}, h('tr', {}, headerCells)));
    const tbody = h('tbody', {});
    for (const user of state.manage.users.items) {
      const manageable = canManageTarget(user);
      const classNames = (user.classIds || [])
        .map((id) => state.manage.classes.find((c) => c.id === id))
        .filter(Boolean)
        .map((c) => h('span', { class: 'class-chip', text: c.name }));
      const actions = h('div', { class: 'actions' });
      if (manageable) {
        actions.append(
          h('md-icon-button', { title: '编辑', '@click': () => openUserDialog(user, refresh) }, h('md-icon', { text: 'edit' }))
        );
      }
      if (RANK[state.me.role] >= RANK.admin && user.role !== 'superadmin' && user.id !== state.me.id) {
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
                  refresh();
                } catch (err) {
                  handleError(err);
                }
              }
            },
            h('md-icon', { text: 'delete' })
          )
        );
      }
      const cells = [
        h('td', { text: user.username }),
        h('td', { text: user.displayName || '—' }),
        h('td', {}, roleBadge(user.role)),
        h('td', {}, classNames.length ? classNames : h('span', { class: 'muted', text: '未分配' }))
      ];
      if (isAdmin) {
        cells.push(
          h('td', {
            class: 'muted device-cell',
            text: user.deviceSn || user.deviceMac ? `${user.deviceSn || '—'} / ${user.deviceMac || '—'}` : '—'
          })
        );
      }
      cells.push(h('td', { class: 'muted', text: formatDate(user.createdAt) }), h('td', {}, actions));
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

function openUserDialog(user, onDone = () => render()) {
  const isEdit = Boolean(user);
  const isSuperTarget = isEdit && user.role === 'superadmin';
  const isAdmin = RANK[state.me.role] >= RANK.admin;
  const roleOptions = (state.assignableRoles || []).map((role) => ({ value: role, label: ROLE_LABELS[role] }));
  const classOptions = state.manage.classes.map((c) => ({ value: c.id, label: c.name }));

  const fields = [
    { key: 'username', label: '学号', value: isEdit ? user.username : '', required: true, supportingText: '至少 3 个字符' },
    { key: 'displayName', label: '姓名', value: isEdit ? user.displayName || '' : '' },
    {
      key: 'password',
      label: isEdit ? '重置密码（留空则不修改）' : '密码',
      type: 'password',
      value: '',
      required: !isEdit,
      supportingText: '至少 6 个字符'
    }
  ];
  if (!isSuperTarget) {
    fields.push({ key: 'role', label: '权限等级', type: 'select', value: isEdit ? user.role : 'user', options: roleOptions });
  }
  fields.push({ key: 'classIds', label: '所在班级（可多选）', type: 'checklist', value: isEdit ? user.classIds : [], options: classOptions });
  if (isAdmin) {
    fields.push({ key: 'deviceSn', label: '设备 SN（可选）', value: isEdit ? user.deviceSn || '' : '' });
    fields.push({ key: 'deviceMac', label: '设备 MAC（可选）', value: isEdit ? user.deviceMac || '' : '' });
  }

  formDialog({
    title: isEdit ? `编辑用户：${user.displayName || user.username}` : '添加用户',
    fields,
    submitText: isEdit ? '保存' : '创建',
    onSubmit: async (values) => {
      if (!values.username || values.username.trim().length < 3) {
        toast('学号至少需要 3 个字符', true);
        return;
      }
      if (!isEdit && (!values.password || values.password.length < 6)) {
        toast('密码至少需要 6 个字符', true);
        return;
      }
      if (values.password && values.password.length < 6) {
        toast('密码至少需要 6 个字符', true);
        return;
      }
      try {
        if (isEdit) {
          const payload = {
            username: values.username.trim(),
            displayName: values.displayName,
            classIds: values.classIds
          };
          if (!isSuperTarget) payload.role = values.role;
          if (values.password) payload.password = values.password;
          if (isAdmin) {
            payload.deviceSn = values.deviceSn;
            payload.deviceMac = values.deviceMac;
          }
          await api.updateUser(user.id, payload);
          toast('用户已更新');
        } else {
          const payload = {
            username: values.username.trim(),
            displayName: values.displayName,
            password: values.password,
            role: values.role,
            classIds: values.classIds
          };
          if (isAdmin) {
            payload.deviceSn = values.deviceSn;
            payload.deviceMac = values.deviceMac;
          }
          await api.createUser(payload);
          toast('用户已创建');
        }
        onDone();
      } catch (err) {
        handleError(err);
      }
    }
  });
}

function renderClasses(main) {
  const card = h(
    'section',
    { class: 'card' },
    h(
      'div',
      { class: 'card-head' },
      h('md-icon', { text: 'school' }),
      h('h3', { text: '班级管理' }),
      h('div', { class: 'spacer' }),
      h(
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
                  render();
                } catch (err) {
                  handleError(err);
                }
              }
            })
        },
        h('md-icon', { slot: 'icon', text: 'add' }),
        '新增班级'
      )
    )
  );

  if (!state.manage.classes.length) {
    card.append(emptyState('school', '还没有班级，先创建一个吧。'));
  } else {
    state.manage.classes.forEach((cls) => {
      card.append(
        h(
          'div',
          { class: 'book-row' },
          h('md-icon', { text: 'class' }),
          h(
            'div',
            { class: 'book-row-info' },
            h('div', { class: 'book-row-title', text: cls.name }),
            h('div', {
              class: 'book-row-sub',
              text: `${cls.grade || '未填写年级'} · ${cls.memberCount} 位成员${cls.description ? ` · ${cls.description}` : ''}`
            })
          ),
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
                      render();
                    } catch (err) {
                      handleError(err);
                    }
                  }
                })
            },
            h('md-icon', { text: 'edit' })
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
                  render();
                } catch (err) {
                  handleError(err);
                }
              }
            },
            h('md-icon', { text: 'delete' })
          )
        )
      );
    });
  }

  main.append(card);
}

const TZ_OFFSETS = (() => {
  const set = new Set();
  for (let h = -12; h <= 14; h += 1) set.add(h * 60);
  [210, 270, 330, 345, 525, 570, -570, 765].forEach((v) => set.add(v));
  return [...set].sort((a, b) => a - b);
})();

function renderSettings(main) {
  const settings = state.manage.overview?.settings || state.settings;
  const siteName = h('md-outlined-text-field', { class: 'field', label: '网站名称', value: settings.siteName || '' });
  const subtitle = h('md-outlined-text-field', { class: 'field', label: '副标题', value: settings.subtitle || '' });
  const footer = h('md-outlined-text-field', { class: 'field', label: '页脚文字', value: settings.footer || '' });

  const timezone = h('md-outlined-select', {
    class: 'field',
    label: '时区',
    supportingText: '备忘录在此时区的 0:00 自动归档并清空'
  });
  TZ_OFFSETS.forEach((off) =>
    timezone.append(h('md-select-option', { value: String(off) }, h('div', { slot: 'headline', text: formatUtcOffset(off) })))
  );
  timezone.value = String(settings.timezoneOffset ?? 480);

  const save = h(
    'md-filled-button',
    {
      '@click': async () => {
        save.disabled = true;
        try {
          const data = await api.saveSettings({
            siteName: siteName.value,
            subtitle: subtitle.value,
            footer: footer.value,
            timezoneOffset: Number(timezone.value)
          });
          state.settings = { ...state.settings, ...data.settings };
          toast('设置已保存');
          render();
        } catch (err) {
          handleError(err);
          save.disabled = false;
        }
      }
    },
    h('md-icon', { slot: 'icon', text: 'save' }),
    '保存设置'
  );

  main.append(
    h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-head' }, h('md-icon', { text: 'settings' }), h('h3', { text: '系统设置' })),
      h('div', { class: 'form-grid' }, siteName, subtitle),
      h('div', { style: { marginTop: '14px' } }, footer),
      h('div', { style: { marginTop: '14px' } }, timezone),
      h('div', { class: 'actions', style: { marginTop: '16px' } }, save)
    )
  );
}

/* ------------------------------- Render ------------------------------- */

async function render() {
  if (!state.auth) {
    renderLogin();
    return;
  }

  const main = h('div', { class: 'admin-main' });
  const shell = h(
    'div',
    {},
    appBar(),
    h('div', { class: 'container' }, navBar(), main, footerEl())
  );
  app.replaceChildren(shell);
  main.append(loadingBlock());

  try {
    if (state.view === 'today') await renderToday(main);
    else if (state.view === 'history') await renderHistory(main);
    else if (state.view === 'announcements') await renderAnnouncements(main);
    else if (state.view === 'duty') await renderDuty(main);
    else if (state.view === 'manage') await renderManage(main);
  } catch (err) {
    handleError(err);
  } finally {
    main.querySelectorAll('.loading-block').forEach((node) => node.remove());
  }
}

function applyMe(me) {
  state.me = me.user;
  state.permissions = me.permissions || {};
  state.assignableRoles = me.assignableRoles || [];
  state.classes = me.classes || [];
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
  state.view = 'today';
  chooseClass();
  await render();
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
    document.title = state.settings.siteName || '班级备忘录';

    const me = await api.me();
    if (!me.authenticated) {
      state.auth = false;
      renderLogin();
      return;
    }
    applyMe(me);
    state.auth = true;
    chooseClass();
    await render();
    await refreshAnnouncements({ popup: true });
  } catch (err) {
    toast(err.message || '加载失败', true);
  }
}

boot();

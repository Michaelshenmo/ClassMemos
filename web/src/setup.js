import './material.js';

import { api } from './api.js';
import { h, toast, applyStoredTheme } from './ui.js';
import { iconEl } from './icons.js';

applyStoredTheme();

const app = document.getElementById('app');

const username = h('md-outlined-text-field', {
  class: 'field',
  label: '主管理员账号',
  required: true,
  supportingText: '至少 3 个字符'
});
const displayName = h('md-outlined-text-field', {
  class: 'field',
  label: '主管理员姓名',
  value: '管理员'
});
const password = h('md-outlined-text-field', {
  class: 'field',
  label: '主管理员密码',
  type: 'password',
  required: true,
  supportingText: '至少 6 个字符'
});
const confirm = h('md-outlined-text-field', {
  class: 'field',
  label: '确认密码',
  type: 'password',
  required: true
});
const siteName = h('md-outlined-text-field', {
  class: 'field',
  label: '网站名称',
  value: '班级备忘录'
});
const subtitle = h('md-outlined-text-field', {
  class: 'field',
  label: '网站副标题',
  value: '每日作业与班级公告'
});
const footer = h('md-outlined-text-field', {
  class: 'field',
  label: '页脚文字',
  value: 'Powered by Msyark Studio'
});
const className = h('md-outlined-text-field', {
  class: 'field',
  label: '首个班级名称（可选）',
  supportingText: '例如：高一（1）班'
});
const classGrade = h('md-outlined-text-field', {
  class: 'field',
  label: '年级（可选）',
  supportingText: '例如：高一'
});

const errorText = h('p', { class: 'error-text' });

const submitBtn = h(
  'md-filled-button',
  { type: 'submit' },
  iconEl({ slot: 'icon', text: 'rocket_launch' }),
  '完成初始化'
);

const form = h(
  'form',
  {
    '@submit': async (e) => {
      e.preventDefault();
      errorText.textContent = '';

      if (!username.value || username.value.trim().length < 3) {
        errorText.textContent = '用户名至少需要 3 个字符';
        return;
      }
      if (!password.value || password.value.length < 6) {
        errorText.textContent = '密码至少需要 6 个字符';
        return;
      }
      if (password.value !== confirm.value) {
        errorText.textContent = '两次输入的密码不一致';
        return;
      }

      submitBtn.disabled = true;
      try {
        await api.setup({
          username: username.value.trim(),
          displayName: displayName.value.trim(),
          password: password.value,
          siteName: siteName.value,
          subtitle: subtitle.value,
          footer: footer.value,
          className: className.value.trim(),
          classGrade: classGrade.value.trim()
        });
        toast('初始化完成，正在进入系统…');
        setTimeout(() => window.location.replace('/'), 700);
      } catch (err) {
        errorText.textContent = err.message || '初始化失败';
        submitBtn.disabled = false;
      }
    }
  },
  h('div', { class: 'form-grid' }, username, displayName),
  password,
  confirm,
  h('md-divider', { style: { margin: '6px 0 20px' } }),
  siteName,
  subtitle,
  footer,
  h('md-divider', { style: { margin: '6px 0 20px' } }),
  h('div', { class: 'form-grid' }, className, classGrade),
  errorText,
  h('div', { class: 'actions' }, submitBtn)
);

const panel = h(
  'div',
  { class: 'panel wide' },
  h(
    'div',
    { class: 'brand', style: { marginBottom: '18px' } },
    h('div', { class: 'brand-logo' }, iconEl({ text: 'event_note' })),
    h(
      'div',
      { class: 'brand-text' },
      h('h1', { text: '初始化班级备忘录系统' }),
      h('p', { class: 'brand-subtitle', text: '首次使用，请创建唯一的主管理员账号' })
    )
  ),
  form
);

app.append(h('div', { class: 'centered-page' }, panel));

(async function check() {
  try {
    const status = await api.status();
    if (status.setupComplete) {
      window.location.replace('/');
    }
  } catch {
    /* ignore */
  }
})();

/**
 * Permission catalog and resolution helpers for the group-based permission
 * system. A user belongs to one user group which carries a set of permissions
 * and a set of default classes. The root user (created at setup) implicitly
 * has every permission and access to every class.
 */

export const PERMISSION_GROUPS = [
  {
    name: '备忘录',
    items: [
      { key: 'memo.view_today', label: '允许查看今日备忘录' },
      { key: 'memo.edit_today', label: '允许编辑今日备忘录', need: 'memo.view_today' },
      { key: 'memo.view_history', label: '允许查看历史备忘录' },
      {
        key: 'memo.view_completions',
        label: '允许查看学生完成情况',
        need: 'memo.view_history',
        alsoNeed: ['memo.view_today']
      },
      { key: 'memo.edit_history', label: '允许编辑历史备忘录', need: 'memo.view_history' },
      { key: 'memo.delete_history', label: '允许删除历史备忘录', need: 'memo.edit_history' }
    ]
  },
  {
    name: '公告',
    items: [
      { key: 'announce.publish', label: '允许发布公告' },
      { key: 'announce.important', label: '允许发布重要公告', need: 'announce.publish' },
      { key: 'announce.markdown', label: '允许使用 Markdown/HTML 语法', need: 'announce.publish' },
      { key: 'announce.delete_others', label: '允许删除他人发布的公告', need: 'announce.publish' }
    ]
  },
  {
    name: '值日生',
    items: [
      { key: 'duty.view', label: '允许查看今日值日生' },
      { key: 'duty.attend_self', label: '允许为自己考勤', need: 'duty.view' },
      { key: 'duty.attend_others', label: '允许为他人考勤', need: 'duty.attend_self' },
      { key: 'duty.edit_today', label: '允许修改今日值日生', need: 'duty.view' },
      { key: 'duty.view_groups', label: '允许查看值日组预设', need: 'duty.view' },
      { key: 'duty.edit_groups', label: '允许修改值日组预设', need: 'duty.edit_today' },
      { key: 'duty.edit_task_presets', label: '允许修改任务预设', need: 'duty.edit_today' },
      { key: 'duty.view_records', label: '允许查看考勤记录', need: 'duty.view' },
      { key: 'duty.export_records', label: '允许导出考勤记录', need: 'duty.view_records' },
      { key: 'duty.edit_records', label: '允许修改考勤记录', need: 'duty.edit_today' },
      { key: 'duty.edit_settings', label: '允许修改考勤设置', need: 'duty.edit_today' },
      { key: 'duty.view_code', label: '允许查看考勤动态码', need: 'duty.view' }
    ]
  },
  {
    name: 'AI',
    items: [
      { key: 'ai.use', label: '允许使用 AI 功能' }
    ]
  },
  {
    name: '管理后台',
    items: [
      { key: 'admin.view_class_users', label: '允许查看本班用户列表' },
      { key: 'admin.edit_class_users', label: '允许修改本班用户信息（不含用户组）', need: 'admin.view_class_users' },
      { key: 'admin.view_all_users', label: '允许查看全部用户列表', need: 'admin.view_class_users', dangerous: true },
      { key: 'admin.edit_all_users', label: '允许修改全部用户信息（不含用户组）', need: 'admin.view_all_users', dangerous: true },
      { key: 'admin.edit_groups_of_all', label: '允许编辑全部用户所属用户组', need: 'admin.edit_all_users', dangerous: true },
      { key: 'admin.view_classes', label: '允许查看班级列表' },
      { key: 'admin.edit_classes', label: '允许编辑班级列表', need: 'admin.view_classes', dangerous: true },
      { key: 'admin.edit_login_settings', label: '允许修改登录设置', dangerous: true },
      { key: 'admin.edit_oauth_settings', label: '允许修改 OAuth 设置', dangerous: true },
      { key: 'admin.edit_ai_settings', label: '允许修改 AI 设置', dangerous: true },
      { key: 'admin.view_ai_logs', label: '允许查看 AI 使用记录' },
      { key: 'admin.edit_settings', label: '允许修改系统设置', dangerous: true }
    ]
  }
];

export const PERMISSIONS = PERMISSION_GROUPS.flatMap((group) =>
  group.items.map((item) => ({ ...item, group: group.name }))
);

export const PERMISSION_MAP = Object.fromEntries(PERMISSIONS.map((p) => [p.key, p]));
export const ALL_PERMISSION_KEYS = PERMISSIONS.map((p) => p.key);

/** Built-in "普通用户" group permissions. */
export const DEFAULT_USER_PERMISSIONS = [
  'memo.view_today',
  'memo.view_history',
  'duty.view',
  'duty.view_groups'
];

export function isValidPermission(key) {
  return Object.prototype.hasOwnProperty.call(PERMISSION_MAP, key);
}

/** Keep only known permissions whose full ancestor chain is also granted. */
export function sanitizePermissions(raw) {
  const source = new Set(Array.isArray(raw) ? raw : []);
  // Some permissions automatically imply additional permissions (for example,
  // viewing student completions also grants access to today's memo).
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const key of [...source]) {
      const def = PERMISSION_MAP[key];
      for (const extra of def?.alsoNeed || []) {
        if (!source.has(extra)) {
          source.add(extra);
          expanded = true;
        }
      }
    }
  }
  const out = [];
  for (const key of ALL_PERMISSION_KEYS) {
    if (!source.has(key)) continue;
    let ok = true;
    const queue = [PERMISSION_MAP[key]];
    const seen = new Set();
    while (queue.length) {
      const current = queue.shift();
      if (!current || seen.has(current.key)) continue;
      seen.add(current.key);
      const deps = [current.need, ...(current.alsoNeed || [])].filter(Boolean);
      for (const dep of deps) {
        if (!source.has(dep)) {
          ok = false;
          break;
        }
        queue.push(PERMISSION_MAP[dep]);
      }
      if (!ok) break;
    }
    if (ok) out.push(key);
  }
  return out;
}

export function resolvePermissions(db, user) {
  if (!user) return new Set();
  if (user.isRoot) return new Set(ALL_PERMISSION_KEYS);
  const group = (db.groups || []).find((g) => g.id === user.groupId);
  return new Set(sanitizePermissions(group ? group.permissions : []));
}

export function hasPermission(perms, key) {
  return perms instanceof Set ? perms.has(key) : false;
}

export function groupOf(db, user) {
  if (!user || !user.groupId) return null;
  return (db.groups || []).find((g) => g.id === user.groupId) || null;
}

/** Group default classes are always accessible; users may add more. */
export function effectiveClassIds(db, user) {
  if (!user) return [];
  if (user.isRoot) return db.classes.map((c) => c.id);
  const group = groupOf(db, user);
  const ids = new Set(user.classIds || []);
  for (const id of group?.defaultClassIds || []) ids.add(id);
  return [...ids].filter((id) => db.classes.some((c) => c.id === id));
}

export function accessibleClasses(db, user) {
  const ids = new Set(effectiveClassIds(db, user));
  return db.classes.filter((c) => ids.has(c.id));
}

export function canAccessClass(db, user, classId) {
  return effectiveClassIds(db, user).includes(classId);
}

/** Classes a user can be assigned by an actor when editing membership. */
export function assignableClassIds(db, actor) {
  if (actor?.isRoot) return db.classes.map((c) => c.id);
  const perms = resolvePermissions(db, actor);
  if (perms.has('admin.edit_all_users')) return db.classes.map((c) => c.id);
  return effectiveClassIds(db, actor);
}

/** Editable per-group attributes (not permissions). */
export const DEFAULT_GROUP_ATTRIBUTES = {
  hideFromDutyRoster: false,
  requirePasswordForDeviceLogin: false,
  weeklyAiCredits: 0
};

export const DEFAULT_ADMIN_GROUP_ATTRIBUTES = {
  ...DEFAULT_GROUP_ATTRIBUTES,
  weeklyAiCredits: -1
};

/** Weekly AI quota: -1 means unlimited, otherwise a non-negative integer. */
export function normalizeWeeklyAiCredits(value, fallback = 0) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const int = Math.trunc(num);
  return int < -1 ? -1 : int;
}

export function groupAttributes(db, user) {
  if (!user) return { ...DEFAULT_GROUP_ATTRIBUTES };
  const group = user.isRoot
    ? (db.groups || []).find((g) => g.key === 'admin') || null
    : groupOf(db, user);
  const attrs = (group && group.attributes) || {};
  const fallback = user.isRoot || group?.key === 'admin' ? -1 : 0;
  return {
    hideFromDutyRoster: attrs.hideFromDutyRoster === true,
    requirePasswordForDeviceLogin: attrs.requirePasswordForDeviceLogin === true,
    weeklyAiCredits: normalizeWeeklyAiCredits(attrs.weeklyAiCredits, fallback)
  };
}

/** Whether the user should be omitted from duty rosters even though they belong to the class. */
export function hiddenFromDuty(db, user) {
  return groupAttributes(db, user).hideFromDutyRoster;
}

export function groupInfo(db, user) {
  if (!user) return { id: null, name: '未分组', icon: 'person' };
  if (user.isRoot) {
    const adminGroup = (db.groups || []).find((g) => g.key === 'admin') || null;
    return {
      id: adminGroup ? adminGroup.id : null,
      name: '管理员',
      icon: adminGroup ? adminGroup.icon || 'admin_panel_settings' : 'admin_panel_settings'
    };
  }
  const group = groupOf(db, user);
  return {
    id: group ? group.id : null,
    name: group ? group.name : '未分组',
    icon: group ? group.icon || 'person' : 'person'
  };
}

/** Whether the actor may reach the management area at all. */
export function canAccessAdmin(perms) {
  return (
    perms.has('admin.view_class_users') ||
    perms.has('admin.view_classes') ||
    perms.has('admin.edit_settings') ||
    perms.has('admin.edit_login_settings') ||
    perms.has('admin.edit_oauth_settings') ||
    perms.has('admin.edit_ai_settings') ||
    perms.has('admin.view_ai_logs') ||
    perms.has('admin.edit_groups_of_all')
  );
}

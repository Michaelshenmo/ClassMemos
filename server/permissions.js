/**
 * Role hierarchy and authorization helpers.
 *
 * 普通用户 < 课代表 < 操作员 < 教师 < 管理员 < 主管理员
 */

export const ROLE_ORDER = ['user', 'rep', 'officer', 'teacher', 'admin', 'superadmin'];

export const ROLE_LABELS = {
  user: '普通用户',
  rep: '课代表',
  officer: '操作员',
  teacher: '教师',
  admin: '管理员',
  superadmin: '主管理员'
};

const ROLE_RANK = Object.fromEntries(ROLE_ORDER.map((role, index) => [role, index]));

export function rankOf(role) {
  return ROLE_RANK[role] ?? -1;
}

export function isValidRole(role) {
  return Object.prototype.hasOwnProperty.call(ROLE_RANK, role);
}

export function isAtLeast(user, role) {
  return Boolean(user) && rankOf(user.role) >= rankOf(role);
}

export function isSuperAdmin(user) {
  return Boolean(user) && user.role === 'superadmin';
}

/** Admin and above can reach every class; everyone else only their own. */
export function canAccessClass(user, classId) {
  if (!user || !classId) return false;
  if (isAtLeast(user, 'admin')) return true;
  return (user.classIds || []).includes(classId);
}

export function accessibleClasses(db, user) {
  if (!user) return [];
  if (isAtLeast(user, 'admin')) return [...db.classes];
  const ids = new Set(user.classIds || []);
  return db.classes.filter((cls) => ids.has(cls.id));
}

export function canEditMemo(user) {
  return isAtLeast(user, 'rep');
}

export function canManageAnnouncements(user) {
  return isAtLeast(user, 'officer');
}

export function canManageDuty(user) {
  return isAtLeast(user, 'officer');
}

export function canManageUsers(user) {
  return isAtLeast(user, 'teacher');
}

export function canManageClasses(user) {
  return isAtLeast(user, 'admin');
}

export function canManageSettings(user) {
  return isAtLeast(user, 'admin');
}

/**
 * Whether `actor` may edit `target` at all.
 * - The super admin is untouchable by anyone except themselves.
 * - Admin and above may manage everyone except the super admin.
 * - Teachers may only manage students (up to 操作员) who share one of their classes.
 */
export function canManageUser(actor, target) {
  if (!actor || !target) return false;
  if (target.role === 'superadmin') return actor.id === target.id;
  if (isAtLeast(actor, 'admin')) return true;
  if (actor.role === 'teacher') {
    if (rankOf(target.role) > rankOf('officer')) return false;
    return (target.classIds || []).some((id) => (actor.classIds || []).includes(id));
  }
  return false;
}

/**
 * Roles the actor is allowed to assign.
 * Nobody may create another super admin — it is unique and created at setup.
 */
export function assignableRoles(actor) {
  if (isAtLeast(actor, 'admin')) return ['user', 'rep', 'officer', 'teacher', 'admin'];
  if (actor.role === 'teacher') return ['user', 'rep', 'officer'];
  return [];
}

/** Class ids the actor may assign to a managed user. */
export function assignableClassIds(actor, db) {
  if (isAtLeast(actor, 'admin')) return db.classes.map((cls) => cls.id);
  return [...(actor.classIds || [])];
}

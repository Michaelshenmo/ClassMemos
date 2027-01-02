import { loadDb, saveDb } from '../store.js';
import { hashPassword } from '../auth.js';

const password = process.argv.slice(2).join(' ');
if (!password) {
  console.error('用法：npm run reset-admin-password -- <新密码>');
  process.exit(1);
}
if (password.length < 6) {
  console.error('密码至少需要 6 个字符');
  process.exit(1);
}

const db = loadDb();
const admin = db.users.find((user) => user.isRoot) || db.users.find((user) => user.id === db.superAdminId);
if (!admin) {
  console.error('未找到主管理员账号');
  process.exit(1);
}

admin.passwordHash = hashPassword(password);
saveDb(db);
console.log(`主管理员用户名：${admin.username}`);
console.log(`新密码：${password}`);

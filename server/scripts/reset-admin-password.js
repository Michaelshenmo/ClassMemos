import crypto from 'node:crypto';
import { loadDb, saveDb } from '../store.js';
import { hashPassword } from '../auth.js';

if (process.argv.length > 2) {
  console.error('用法：npm run reset-admin-password（无需携带密码，将自动生成随机密码）');
  process.exit(1);
}

const db = loadDb();
const admin = db.users.find((user) => user.isRoot) || db.users.find((user) => user.id === db.superAdminId);
if (!admin) {
  console.error('未找到主管理员账号');
  process.exit(1);
}

const password = crypto.randomBytes(12).toString('base64url');
admin.passwordHash = hashPassword(password);
saveDb(db);
console.log(`主管理员用户名：${admin.username}`);
console.log(`新密码：${password}`);

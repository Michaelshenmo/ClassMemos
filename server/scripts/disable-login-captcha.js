import { loadDb, saveDb } from '../store.js';

const db = loadDb();
const wasEnabled = db.settings.captchaLoginEnabled === true;
db.settings.captchaLoginEnabled = false;
saveDb(db);
console.log(wasEnabled ? '登录验证码已关闭' : '登录验证码原本就是关闭状态');

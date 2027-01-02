import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import publicRoutes from './routes/public.js';
import contentRoutes from './routes/content.js';
import adminRoutes from './routes/admin.js';
import dutyRoutes from './routes/duty.js';
import aiRoutes from './routes/ai.js';
import oauthRoutes from './routes/oauth.js';
import aboutRoutes from './routes/about.js';
import { loadDb } from './store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.join(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.disable('x-powered-by');
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

app.get('/api/health', (req, res) => res.json({ ok: true, time: new Date().toISOString() }));
app.use('/api', publicRoutes);
app.use('/api', contentRoutes);
app.use('/api', adminRoutes);
app.use('/api', dutyRoutes);
app.use('/api', aiRoutes);
app.use('/api', aboutRoutes);
app.use(oauthRoutes);

if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR, { index: false }));

  const page = (file) => (req, res) => res.sendFile(path.join(DIST_DIR, file));
  app.get('/', page('index.html'));
  app.get('/setup', page('setup.html'));
} else {
  app.get('/', (req, res) => {
    res.status(200).send('前端尚未构建。开发模式请访问 Vite 地址，或先运行 npm run build。');
  });
}

app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

app.use((err, req, res, next) => {
  console.error('[server]', err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: '服务器内部错误' });
});

/* Poll once a minute so memos archive at midnight even without incoming traffic. */
setInterval(() => {
  try {
    loadDb();
  } catch (err) {
    console.error('[archive]', err);
  }
}, 60 * 1000);

const server = app.listen(PORT, () => {
  console.log(`[classmemos] server listening on http://localhost:${PORT}`);
  loadDb();
});

server.on('error', (err) => {
  if (err?.code === 'EACCES') {
    console.error(
      `[classmemos] 无法监听端口 ${PORT}：该端口可能被系统保留或被占用。` +
        `请设置其他端口后重试，例如 PORT=3300（开发模式默认使用 3300）。`
    );
  } else if (err?.code === 'EADDRINUSE') {
    console.error(`[classmemos] 端口 ${PORT} 已被占用，请设置其他端口后重试，例如 PORT=3300。`);
  } else {
    console.error('[classmemos] 服务启动失败：', err);
  }
  process.exit(1);
});

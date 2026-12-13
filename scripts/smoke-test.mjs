import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'classmemos-test-'));
const port = 3100 + Math.floor(Math.random() * 800);
const baseUrl = `http://127.0.0.1:${port}`;
let child = null;
let output = '';

async function waitForHealth() {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`server exited before becoming ready:\n${output}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // Server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`server did not become ready:\n${output}`);
}

async function stopServer() {
  if (!child || child.exitCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 2000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill();
  });
}

try {
  child = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      CLASSMEMOS_DATA_DIR: dataDir
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    output += chunk;
  });

  await waitForHealth();

  const health = await (await fetch(`${baseUrl}/api/health`)).json();
  if (health.ok !== true) {
    throw new Error(`unexpected health response: ${JSON.stringify(health)}`);
  }

  const statusRes = await fetch(`${baseUrl}/api/status`);
  if (!statusRes.ok) {
    throw new Error(`status endpoint returned ${statusRes.status}`);
  }
  const status = await statusRes.json();
  if (typeof status.setupComplete !== 'boolean') {
    throw new Error('status endpoint did not return setupComplete');
  }
  if (!status.settings || !['solid', 'mica', 'acrylic'].includes(status.settings.blurType)) {
    throw new Error(`unexpected blurType: ${JSON.stringify(status.settings?.blurType)}`);
  }

  console.log(`Smoke test passed (blurType: ${status.settings.blurType})`);
} finally {
  await stopServer();
  await rm(dataDir, { recursive: true, force: true });
}

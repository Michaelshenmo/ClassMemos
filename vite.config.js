import { defineConfig } from 'vite';
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const resolvePath = (p) => fileURLToPath(new URL(p, import.meta.url));
const rootPackage = JSON.parse(
  fs.readFileSync(fileURLToPath(new URL('./package.json', import.meta.url)), 'utf8')
);

function detectBuildNumber() {
  if (process.env.APP_BUILD_NUMBER) return String(process.env.APP_BUILD_NUMBER);
  if (process.env.GITHUB_SHA) return String(process.env.GITHUB_SHA).slice(0, 7);
  try {
    const sha = execSync('git rev-parse --short HEAD', {
      cwd: fileURLToPath(new URL('.', import.meta.url)),
      stdio: ['ignore', 'pipe', 'ignore']
    })
      .toString()
      .trim();
    if (sha) return sha;
  } catch {
    /* not a git checkout */
  }
  return new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
}

const buildInfo = {
  version: rootPackage.version || '0.0.0',
  buildNumber: detectBuildNumber(),
  builtAt: new Date().toISOString()
};

const devApiPort = process.env.CLASSMEMOS_DEV_PORT || process.env.PORT || '3300';
const devApiTarget = `http://localhost:${devApiPort}`;

export default defineConfig({
  root: 'web',
  publicDir: 'public',
  define: {
    __APP_VERSION__: JSON.stringify(buildInfo.version),
    __APP_BUILD_NUMBER__: JSON.stringify(buildInfo.buildNumber),
    __APP_BUILT_AT__: JSON.stringify(buildInfo.builtAt)
  },
  plugins: [
    {
      name: 'setup-route',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.url === '/setup' || req.url === '/setup/') req.url = '/setup.html';
          next();
        });
      }
    },
    {
      name: 'build-info',
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'build-info.json',
          source: `${JSON.stringify(buildInfo, null, 2)}\n`
        });
      }
    }
  ],
  build: {
    outDir: resolvePath('./dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolvePath('./web/index.html'),
        setup: resolvePath('./web/setup.html')
      }
    }
  },
  server: {
    port: 5173,
    proxy: {
      '/api': devApiTarget,
      '/oauth': devApiTarget
    }
  }
});

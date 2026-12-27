import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const resolvePath = (p) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  root: 'web',
  publicDir: 'public',
  plugins: [
    {
      name: 'setup-route',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.url === '/setup' || req.url === '/setup/') req.url = '/setup.html';
          next();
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
      '/api': 'http://localhost:3000',
      '/oauth': 'http://localhost:3000'
    }
  }
});

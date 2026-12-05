import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function readAppVersion(): string {
  try {
    const v = fs.readFileSync(path.resolve(__dirname, '../../VERSION'), 'utf8').trim();
    if (v) return v;
  } catch {
    // fallback to root package.json
  }
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8'),
    ) as { version?: string };
    if (pkg.version?.trim()) return pkg.version.trim();
  } catch {
    // ignore
  }
  return '2.0.0.0';
}

const APP_VERSION = readAppVersion();

const devHost = process.env.VITE_DEV_HOST?.trim() || '127.0.0.1';
const allowedHostsEnv = process.env.VITE_ALLOWED_HOSTS?.trim();
const allowedHosts = allowedHostsEnv
  ? allowedHostsEnv
      .split(',')
      .map((h) => h.trim())
      .filter(Boolean)
  : ['localhost', '127.0.0.1'];

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    __FMKAL_APP_VERSION__: JSON.stringify(APP_VERSION),
  },
  resolve: {
    alias: {
      '@fmkal/shared': path.resolve(__dirname, '../../packages/shared/src/index.ts'),
    },
  },
  server: {
    host: devHost,
    port: 5173,
    allowedHosts,
    hmr: false,
    watch: {
      ignored: ['**/storage/**', '**/dist/**', '**/.git/**'],
    },
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
        timeout: 0,
        proxyTimeout: 0,
      },
      '/socket.io': {
        target: 'http://localhost:4000',
        ws: true,
        changeOrigin: true,
      },
    },
  },
});

import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const isVitestInvocation = process.argv.some((argument) => argument.includes('vitest'));
if (isVitestInvocation) {
  process.env.GREENMINCE_DISABLE_DOTENV = 'true';
  process.env.VITE_API_BASE_URL = 'http://localhost:5000';
}

export default defineConfig(({ command }) => ({
  envDir:
    process.env.GREENMINCE_DISABLE_DOTENV === 'true' || command === 'build' ? false : undefined,
  plugins: [react(), tailwindcss()],
  server: { host: '127.0.0.1', port: 5174, strictPort: true },
  test: {
    environment: 'jsdom',
    setupFiles: ['./tests/setup.js'],
    restoreMocks: true,
    pool: 'threads',
    fileParallelism: false,
    maxWorkers: 1,
    minWorkers: 1,
  },
}));

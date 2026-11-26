import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    strictPort: true,
    proxy: Object.fromEntries(['/api', '/auth', '/oauth', '/internal'].map((path) => [path, {
      target: process.env.API_PROXY_URL || 'http://127.0.0.1:8787', changeOrigin: false,
    }])),
  },
  build: { sourcemap: false },
});

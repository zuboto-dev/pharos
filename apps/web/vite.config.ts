import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const serverTarget = `http://127.0.0.1:${process.env['PHAROS_PORT'] ?? '4310'}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { dedupe: ['react', 'react-dom'] },
  server: {
    headers: {
      'X-Frame-Options': 'SAMEORIGIN',
    },
    proxy: {
      '/api': {
        target: serverTarget,
        changeOrigin: false,
      },
      '/reports': {
        target: serverTarget,
        changeOrigin: false,
      },
      '/mcp': {
        target: serverTarget,
        changeOrigin: false,
      },
    },
  },
});

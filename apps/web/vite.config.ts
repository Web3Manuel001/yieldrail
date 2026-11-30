import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

const API_TARGET = 'http://localhost:3000';

/**
 * The API sends no CORS headers, so the dev server proxies same-origin
 * (`/v1`, `/health`) to the Fastify port instead of adding CORS middleware.
 */
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      '/v1': { target: API_TARGET, changeOrigin: true },
      '/health': { target: API_TARGET, changeOrigin: true },
    },
  },
});

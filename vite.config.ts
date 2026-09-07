import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  server: { port: 5178 },
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
});

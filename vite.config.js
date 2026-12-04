import { defineConfig } from 'vite';

// Relative base so the app works at https://<user>.github.io/video-diary/
export default defineConfig({
  base: './',
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
});

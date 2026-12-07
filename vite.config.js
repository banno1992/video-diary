import { defineConfig } from 'vite';
import { cpSync, readdirSync, mkdirSync } from 'node:fs';

// The smile/laugh models (src/moments.worker.js) need MediaPipe's WebAssembly
// files. They are copied from node_modules into dist/mediapipe/ at build time,
// so the app serves them itself and nothing large is committed.
function copyMediapipe() {
  return {
    name: 'copy-mediapipe-wasm',
    apply: 'build',
    closeBundle() {
      for (const kind of ['vision', 'audio']) {
        const from = `node_modules/@mediapipe/tasks-${kind}/wasm`;
        const to = `dist/mediapipe/${kind}`;
        mkdirSync(to, { recursive: true });
        for (const f of readdirSync(from)) {
          if (/_module_internal\.(js|wasm)$/.test(f)) cpSync(`${from}/${f}`, `${to}/${f}`);
        }
      }
    },
  };
}

// Relative base so the app works at https://<user>.github.io/video-diary/
export default defineConfig({
  base: './',
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
  worker: { format: 'es' },
  plugins: [copyMediapipe()],
});

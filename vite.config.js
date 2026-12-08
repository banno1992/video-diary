import { defineConfig } from 'vite';
import { cpSync, readdirSync, mkdirSync, existsSync, createReadStream } from 'node:fs';

// The smile/laugh models (src/moments.worker.js) need MediaPipe's WebAssembly
// files. Serve them straight from node_modules during `vite dev`, and copy
// them into dist/mediapipe/ during `vite build`.
function mediapipePlugin() {
  let isBuild = false;
  return {
    name: 'mediapipe-wasm',
    configResolved(cfg) {
      isBuild = cfg.command === 'build';
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = req.url?.match(/\/mediapipe\/(vision|audio)\/([^/?#]+)$/);
        if (!m || !/_module_internal\.(js|wasm)$/.test(m[2])) return next();
        const file = `node_modules/@mediapipe/tasks-${m[1]}/wasm/${m[2]}`;
        if (!existsSync(file)) return next();
        res.setHeader('Content-Type', m[2].endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
        createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      if (!isBuild) return;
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
  plugins: [mediapipePlugin()],
});

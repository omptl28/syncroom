import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In dev, Vite serves the React app on :5173 and forwards API + WebSocket traffic to the
// Node server on :1234, so the browser only ever talks to one origin (same as production).
const backend = process.env.SYNCROOM_BACKEND ?? 'http://localhost:1234';

export default defineConfig({
  plugins: [react()],
  resolve: {
    // CodeMirror and Yjs both break subtly if two copies get bundled: CodeMirror rejects
    // extensions from a "different" @codemirror/state, and Yjs warns that it was imported
    // twice (its type checks use instanceof). Force a single copy of each.
    dedupe: ['yjs', '@codemirror/state', '@codemirror/view', '@codemirror/language'],
  },
  server: {
    port: 5173,
    proxy: {
      '/api': backend,
      '/ws': { target: backend.replace(/^http/, 'ws'), ws: true },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    chunkSizeWarningLimit: 1200,
  },
});

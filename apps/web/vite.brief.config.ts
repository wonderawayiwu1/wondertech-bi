import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Standalone Executive Brief bundle for offline exports: one self-contained IIFE (React + component + CSS + fonts),
// read by the API and inlined into exported HTML. Library mode inlines every asset (fonts become data URIs).
export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: 'dist-standalone',
    emptyOutDir: true,
    copyPublicDir: false,
    sourcemap: false,
    lib: {
      entry: 'src/standalone/briefStandalone.tsx',
      name: 'WTBriefBundle',
      formats: ['iife'],
      fileName: () => 'wt-brief.js'
    }
  }
});

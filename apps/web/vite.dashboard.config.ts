import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const here = path.dirname(fileURLToPath(import.meta.url));
const API_MODULE = path.resolve(here, 'src/api.ts');
const OFFLINE_API_MODULE = path.resolve(here, 'src/offline/offlineApi.ts');

/** Every import of src/api.ts is served by the offline adapter, so the app's own pages read embedded data. */
function offlineApi(): Plugin {
  return {
    name: 'wt-offline-api',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer || !/(^|\/)api(\.ts)?$/.test(source)) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (resolved && path.normalize(resolved.id) === path.normalize(API_MODULE)) return OFFLINE_API_MODULE;
      return null;
    }
  };
}

// Standalone dashboard bundle for offline exports: one self-contained IIFE (React + the app's DashboardPage +
// visuals + CSS + fonts), inlined into the exported HTML by the API.
export default defineConfig({
  plugins: [offlineApi(), react(), tailwindcss()],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: 'dist-standalone-dashboard',
    emptyOutDir: true,
    copyPublicDir: false,
    sourcemap: false,
    chunkSizeWarningLimit: 4000,
    lib: {
      entry: 'src/standalone/dashboardStandalone.tsx',
      name: 'WTDashboardBundle',
      formats: ['iife'],
      fileName: () => 'wt-dashboard.js'
    }
  }
});

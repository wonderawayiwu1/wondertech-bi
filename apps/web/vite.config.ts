import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Stable vendor chunks: long-cached by browsers and shared by the lazily loaded pages.
const VENDOR_CHUNKS: [RegExp, string][] = [
  [/[\/]node_modules[\/](echarts|zrender)[\/]/, 'vendor-echarts'],
  [/[\/]node_modules[\/](@codemirror|@uiw|@lezer|crelt|style-mod|w3c-keyname)[\/]/, 'vendor-codemirror'],
  [/[\/]node_modules[\/]xlsx[\/]/, 'vendor-xlsx'],
  [/[\/]node_modules[\/]lucide-react[\/]/, 'vendor-icons'],
  [/[\/]node_modules[\/](react-grid-layout|react-resizable|react-draggable)[\/]/, 'vendor-grid'],
  [/[\/]node_modules[\/]sweetalert2[\/]/, 'vendor-swal'],
  [/[\/]node_modules[\/](react|react-dom|scheduler|react-router|react-router-dom)[\/]/, 'vendor-react']
];

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    // ECharts alone is ~1 MB minified; it is isolated in its own cached chunk.
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          for (const [re, name] of VENDOR_CHUNKS) if (re.test(id)) return name;
          return 'vendor';
        }
      }
    }
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true
      }
    }
  }
});

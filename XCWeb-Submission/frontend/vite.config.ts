import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath, URL } from 'node:url'

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:8080',
        changeOrigin: true,
      },
    },
  },
  build: {
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalizedId = id.replace(/\\/g, '/')
          if (normalizedId.includes('vue/dist/vue.esm-browser')) {
            return 'vendor-vue-browser-compiler'
          }
          if (normalizedId.includes('node_modules/echarts') || normalizedId.includes('node_modules/zrender')) {
            return 'vendor-echarts'
          }
          if (normalizedId.includes('node_modules/highlight.js') || normalizedId.includes('node_modules/marked')) {
            return 'vendor-markdown'
          }
          if (
            normalizedId.includes('node_modules/vue') ||
            normalizedId.includes('node_modules/@vue') ||
            normalizedId.includes('node_modules/pinia') ||
            normalizedId.includes('node_modules/lucide-vue-next')
          ) {
            return 'vendor-vue'
          }
        },
      },
    },
  },
})

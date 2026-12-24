import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const bridge = process.env.PLOS_BRIDGE ?? 'http://127.0.0.1:1421'
export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, proxy: { '/__engine': { target: bridge, rewrite: () => '/' } }, watch: { ignored: ['**/src-tauri/**'] } },
  build: { target: ['chrome111', 'safari16.4'], chunkSizeWarningLimit: 1500 },
  test: { include: ['tests/unit/**/*.test.ts'] },
})

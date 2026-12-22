import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// PORT moves the web app, and the demo daemon to the port after it, so demos
// from several worktrees can run at once.
const { PORT, FAMILIAR_DEMO_PORT, FAMILIAR_API, RELEASE_VERSION } = process.env
const demoPort = FAMILIAR_DEMO_PORT ?? (PORT ? Number(PORT) + 1 : 4318)

export default defineConfig({
  plugins: [
    tanstackRouter({ target: 'react', autoCodeSplitting: true }),
    react(),
    tailwindcss(),
  ],
  define: {
    // The release this build is packaged as, as the daemon's bundle names it;
    // empty for any other build. See `reloadFor`.
    'import.meta.env.FAMILIAR_VERSION': JSON.stringify(
      (RELEASE_VERSION ?? '').replace(/^v/, ''),
    ),
  },
  build: {
    rolldownOptions: {
      // The app, and a display's page, which loads without it.
      input: ['index.html', 'display.html'].map((page) =>
        resolve(import.meta.dirname, page),
      ),
    },
  },
  resolve: {
    alias: {
      '@': resolve(import.meta.dirname, './src'),
    },
  },
  server: {
    // Reachable over the LAN and tailnet for reviewing on other devices.
    host: true,
    allowedHosts: ['.ts.net'],
    port: PORT ? Number(PORT) : 5174,
    strictPort: true,
    // The daemon owns the API; same origin in dev as in production. Plain
    // `vite` reaches the demo daemon, never the installed assistant, which
    // only `dev:live` targets on purpose. The proxy keeps the browser's Host
    // so the daemon's same-origin check matches it against Origin; the
    // shorthand would rewrite it, refusing every change from another device
    // over HTTP.
    proxy: {
      '/api': {
        target: FAMILIAR_API ?? `http://127.0.0.1:${demoPort}`,
        changeOrigin: false,
        // Plugins' WebSocket routes, such as a computer's screen.
        ws: true,
      },
    },
  },
})

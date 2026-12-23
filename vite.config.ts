import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // Build-Zeitpunkt — wird bei Fehlermeldungen mitgeschickt (hooks/fehlerMelden.ts), damit klar ist,
  // welche Version beim Benutzer lief
  // __APP_DEV__: Branch-Deployment bei Vercel (Dev-App) — zeigt "DEV" im Kopf, Speicher siehe api/_speicher.js
  define: {
    __APP_BUILD__: JSON.stringify(new Date().toISOString().slice(0, 16)),
    __APP_DEV__: JSON.stringify(process.env.VERCEL_ENV === 'preview'),
  },
})

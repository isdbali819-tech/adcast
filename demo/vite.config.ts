import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({ root: 'demo', base: './', plugins: [react(), tailwindcss()] })

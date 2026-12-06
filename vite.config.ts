import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  base: '/hk-debt-planner/',
  plugins: [react()],
})

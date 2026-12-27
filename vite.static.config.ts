import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite-plus';

/** The page alone, for GitHub Pages. Relative asset URLs let it live under /REPOSITORY/. */
export default defineConfig({
  root: 'static',
  base: './',
  plugins: [react()],
  build: { outDir: '../dist-pages', emptyOutDir: true },
});

import { voidReact } from '@void/react/plugin';
import { defineConfig } from 'vite-plus';
import { voidPlugin } from 'void';

export default defineConfig({
  // The Void plugins need a Worker environment; the engine tests are plain Node.
  plugins: process.env.VITEST ? [] : [voidPlugin(), voidReact()],
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
});

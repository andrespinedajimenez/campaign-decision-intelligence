import { defineConfig } from 'void/config';

export default defineConfig({
  output: 'server',
  routing: {
    typedRoutes: true,
    headers: {
      '/': ['Cache-Control: no-cache'],
      '/assets/*': ['Access-Control-Allow-Origin: *'],
    },
  },
  cloudflare: { name: 'campaign-decision-intelligence', workers_dev: true },
});

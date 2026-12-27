import { createBackend } from '@owox/plugin-sdk/server';
import { defineHandler } from 'void';
import { runDailyForecast } from '../src/data/backend';
import { REPOSITORY_ID } from '../src/repository';

const backend = createBackend({
  repositoryId: REPOSITORY_ID,
  actions: { 'run-forecast': (_input, ctx) => runDailyForecast(ctx) },
});

export const POST = defineHandler(c => backend.fetch(c.req.raw));

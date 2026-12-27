import type { BackendActionHandler } from '@owox/plugin-sdk/server';
import type { Analysis, CustomerConfig } from '../engine/types';
import { owoxGateway } from './gateway';
import { runAnalysis } from './run';
import { COLLECTIONS, loadConfig, saveRun, type DecisionDay } from './store';

type BackendContext = Parameters<BackendActionHandler>[1];

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });

/** Runs on a schedule, or when a member asks. Reads data and saves results; it never touches ads. */
export async function runDailyForecast(ctx: BackendContext) {
  const stores = {
    config: ctx.collections<CustomerConfig>(COLLECTIONS.config),
    snapshots: ctx.collections<Analysis>(COLLECTIONS.snapshots),
    decisions: ctx.collections<DecisionDay>(COLLECTIONS.decisions),
  };
  const config = await loadConfig(stores);
  if (!config) throw fail('SETUP_REQUIRED', 'Save the plugin setup before running a forecast.');
  const analysis = await runAnalysis(owoxGateway(ctx.owox, ctx.signal), config);
  const decisions = await saveRun(stores, analysis, config, ctx.execution.trigger === 'schedule' ? 'schedule' : 'manual');
  return { asOf: analysis.health.asOf, probability: analysis.outlook.probability, headline: analysis.recommendation.headline, decisions };
}

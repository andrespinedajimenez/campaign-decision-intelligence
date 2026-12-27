import type { PluginContext } from '@owox/plugin-sdk';
import { demoGateway, memoryCollection } from '../data/demo';
import { owoxGateway, type Gateway } from '../data/gateway';
import { COLLECTIONS, type Collection, type Preferences, type Stores } from '../data/store';

export interface Session {
  demo: boolean;
  ctx: PluginContext | null;
  gateway: Gateway;
  stores: Stores;
  preferences: Collection<Preferences>;
  /** Shown beside approvals. */
  memberName: string;
}

export async function openSession(ctx: PluginContext): Promise<Session> {
  let memberName = ctx.userId;
  try {
    memberName = (await ctx.owox.auth.getContext()).member.fullName ?? memberName;
  } catch {
    // A name is a nicety; the member id still identifies who approved.
  }
  return {
    demo: false,
    ctx,
    memberName,
    gateway: owoxGateway(ctx.owox, ctx.signal),
    stores: { config: ctx.collections(COLLECTIONS.config), snapshots: ctx.collections(COLLECTIONS.snapshots), decisions: ctx.collections(COLLECTIONS.decisions) },
    preferences: ctx.collections(COLLECTIONS.preferences),
  };
}

export const demoSession = (): Session => ({
  demo: true,
  ctx: null,
  memberName: 'Demo user',
  gateway: demoGateway(),
  stores: { config: memoryCollection(), snapshots: memoryCollection(), decisions: memoryCollection() },
  preferences: memoryCollection(),
});

interface Payload {
  code?: string;
  status?: number;
  message?: string;
}
function payloadOf(error: unknown): Payload | null {
  for (let e: unknown = error; e instanceof Error; e = e.cause) {
    if (e.name === 'PluginTransportError' && 'payload' in e) return e.payload as Payload;
    if (e.name === 'PluginActionError' && 'code' in e) return { code: String(e.code), message: e.message };
  }
  return null;
}

export const isForbidden = (error: unknown): boolean => payloadOf(error)?.status === 403;

export function describeError(error: unknown): string {
  const p = payloadOf(error);
  if (p?.status === 403) return 'You do not have access to do this in OWOX.';
  if (p?.code === 'TIMEOUT') return 'OWOX did not answer in time. Try again.';
  if (p?.code === 'SUSPENDED') return 'An administrator suspended this plugin.';
  if (p?.message) return p.message;
  return error instanceof Error ? error.message : String(error);
}

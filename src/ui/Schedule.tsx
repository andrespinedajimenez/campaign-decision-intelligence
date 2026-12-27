import type { PluginSchedule } from '@owox/plugin-sdk';
import { useEffect, useState } from 'react';
import manifest from '../../plugin.json';
import { Notice, SelectField } from './parts';
import { describeError, type Session } from './session';

const ACTION = 'run-forecast';
/** OWOX can only schedule actions of a backend, which a release on static hosting does not have. */
const HAS_BACKEND = 'backend' in manifest;
const hourText = (h: number) => `${h % 12 || 12}:00 ${h < 12 ? 'AM' : 'PM'}`;

/** One daily run per member. OWOX starts it whether or not the plugin is open. */
export function Schedule({ session, timeZone, configSaved }: { session: Session; timeZone: string; configSaved: boolean }) {
  const api = HAS_BACKEND ? session.ctx?.schedules : undefined;
  const [schedule, setSchedule] = useState<PluginSchedule | null>(null);
  const [hour, setHour] = useState('7');
  const [state, setState] = useState<'loading' | 'ready' | 'busy'>('loading');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!api) return setState('ready');
    let live = true;
    api.list().then(
      all => {
        if (!live) return;
        const mine = all.find(s => s.action === ACTION) ?? null;
        setSchedule(mine);
        const h = mine && /^0 (\d{1,2}) \* \* \*$/.exec(mine.cron);
        if (h) setHour(h[1]!);
        setState('ready');
      },
      e => { if (live) { setError(describeError(e)); setState('ready'); } }
    );
    return () => { live = false; };
  }, [api]);

  const act = async (work: () => Promise<PluginSchedule | null>) => {
    setState('busy');
    setError(null);
    try { setSchedule(await work()); } catch (e) { setError(describeError(e)); } finally { setState('ready'); }
  };

  if (!HAS_BACKEND) return <Notice>Daily runs are not available in this version. The forecast updates when someone opens the plugin and newer data may exist, or selects Recalculate.</Notice>;
  if (session.demo) return <Notice>Scheduling works once the plugin is installed in OWOX.</Notice>;
  if (!api) return <Notice>This OWOX deployment does not support plugin schedules. You can still recalculate by hand.</Notice>;
  if (state === 'loading') return <p>Loading schedule…</p>;
  const cron = `0 ${hour} * * *`;
  const busy = state === 'busy';
  const last = schedule?.lastRun;
  return (
    <div className="stack">
      {error && <Notice error>{error}</Notice>}
      <p>OWOX recalculates the forecast every day and saves the result for the team, even when nobody has the plugin open. Each run reads your Data Mart, which uses OWOX credits.</p>
      <div className="row" style={{ alignItems: 'flex-end' }}>
        <div style={{ width: '10rem' }}><SelectField label="Run every day at" value={hour} options={Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: hourText(h) }))} onChange={v => setHour(v ?? '7')} /></div>
        {!schedule ? (
          <button type="button" disabled={busy || !configSaved} onClick={() => void act(() => api.create({ name: 'Daily forecast', action: ACTION, parameters: {}, cron, timeZone }))}>Turn on daily runs</button>
        ) : (
          <>
            {(schedule.cron !== cron || schedule.timeZone !== timeZone) && <button type="button" disabled={busy} onClick={() => void act(() => api.update(schedule.id, { cron, timeZone }))}>Save new time</button>}
            <button type="button" disabled={busy} onClick={() => void act(() => (schedule.enabled ? api.pause(schedule.id) : api.resume(schedule.id)))}>{schedule.enabled ? 'Pause' : 'Resume'}</button>
            <button type="button" disabled={busy} onClick={() => void act(async () => { await api.delete(schedule.id); return null; })}>Delete schedule</button>
          </>
        )}
      </div>
      {!configSaved && <small className="dm-muted">Save the setup first.</small>}
      {schedule && (
        <p className="dm-muted">
          {schedule.enabled ? `Next run: ${schedule.nextRunAt ? new Date(schedule.nextRunAt).toLocaleString('en-US') : 'being planned'}.` : 'Paused.'}
          {schedule.disabledReason === 'PAUSED_BY_ADMIN' && ' A project admin paused it.'}
          {last && ` Last run: ${last.status.toLowerCase()}${last.errorCode ? ` (${last.errorCode})` : ''}.`}
        </p>
      )}
    </div>
  );
}

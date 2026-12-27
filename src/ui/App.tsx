import { connect } from '@owox/plugin-sdk';
import { useCallback, useEffect, useRef, useState } from 'react';
import { runAnalysis } from '../data/run';
import { loadConfig, loadSnapshot, saveRun } from '../data/store';
import { addDays, todayIn } from '../engine/dates';
import type { Analysis, CustomerConfig, EntityDecision } from '../engine/types';
import { Channels, Detail } from './Channels';
import { History } from './History';
import { Overview } from './Overview';
import { Notice } from './parts';
import { demoSession, describeError, openSession, type Session } from './session';
import { Setup } from './Setup';

const TABS = [['overview', 'Overview'], ['channels', 'Channels'], ['history', 'History'], ['setup', 'Setup']] as const;
type Tab = (typeof TABS)[number][0];
const tabFrom = (route: string | undefined): Tab | null => TABS.find(([id]) => route?.split(/[?#]/)[0] === `/${id}`)?.[0] ?? null;

function applyTheme(theme: 'light' | 'dark') {
  document.documentElement.classList.toggle('dark', theme === 'dark');
  document.documentElement.style.colorScheme = theme;
}

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [config, setConfig] = useState<CustomerConfig | null>(null);
  const [sessionOnly, setSessionOnly] = useState(false);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [tab, setTabState] = useState<Tab>('overview');
  const [open, setOpen] = useState<string | null>(null);
  const [status, setStatus] = useState<'connecting' | 'loading' | 'running' | 'idle'>('connecting');
  const [error, setError] = useState<string | null>(null);
  const [saveNote, setSaveNote] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const runId = useRef(0);

  const go = useCallback((s: Session, next: Tab) => {
    setTabState(next);
    setOpen(null);
    s.ctx?.ui.setRoute(`/${next}`);
    void s.preferences.put('current', { tab: next }).catch(() => undefined);
  }, []);

  const calculate = useCallback(async (s: Session, c: CustomerConfig, persist: boolean) => {
    const id = ++runId.current;
    setStatus('running');
    setError(null);
    setSaveNote(null);
    const bar = s.ctx?.ui.startLoading();
    try {
      const result = await runAnalysis(s.gateway, c);
      if (id !== runId.current) return;
      setAnalysis(result);
      setStatus('idle');
      if (persist) {
        try {
          await saveRun(s.stores, result, c, 'manual');
          setVersion(v => v + 1);
        } catch (e) {
          setSaveNote(`This result is not saved for the team. ${describeError(e)}`);
        }
      }
    } catch (e) {
      if (id !== runId.current) return;
      setError(describeError(e));
      setStatus('idle');
    } finally {
      bar?.stop();
    }
  }, []);

  const start = useCallback(async (s: Session) => {
    setSession(s);
    setStatus('loading');
    try {
      const [c, prefs] = await Promise.all([loadConfig(s.stores), s.preferences.get('current').catch(() => null)]);
      if (!c) {
        setTabState('setup');
        setStatus('idle');
        return;
      }
      setConfig(c);
      setTabState(tabFrom(s.ctx?.route) ?? tabFrom(`/${prefs?.document.tab}`) ?? 'overview');
      const snapshot = await loadSnapshot(s.stores, c.mapping.dataMartId).catch(() => null);
      if (snapshot) setAnalysis(snapshot);
      const today = todayIn(c.timeZone, new Date());
      // Show the saved result at once; read the Data Mart again only if a newer day may exist.
      const fresh = snapshot && (snapshot.health.asOf >= addDays(today, -1) || todayIn(c.timeZone, new Date(snapshot.generatedAt)) === today);
      if (fresh) setStatus('idle');
      else await calculate(s, c, true);
    } catch (e) {
      setError(describeError(e));
      setStatus('idle');
    }
  }, [calculate]);

  useEffect(() => {
    let live = true;
    let stopTheme: (() => void) | undefined;
    connect().then(
      async ctx => {
        if (!live) return;
        applyTheme(ctx.theme);
        stopTheme = ctx.onThemeChange?.(applyTheme);
        const s = await openSession(ctx);
        if (live) void start(s);
      },
      e => { if (live) setConnectError(describeError(e)); }
    );
    return () => { live = false; stopTheme?.(); };
  }, [start]);

  if (!session) {
    return (
      <div className="dm-page">
        <header className="dm-page-header"><h1 className="dm-page-header-title">Campaign Decision Intelligence</h1></header>
        <main className="dm-page-content">
          {connectError ? (
            <Notice>
              <p>This page could not connect to OWOX. It is meant to be opened from Plugins inside OWOX Data Marts.</p>
              <button type="button" onClick={() => { applyTheme(matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'); void start(demoSession()); }}>Explore with invented demo data</button>
            </Notice>
          ) : <Notice>Connecting to OWOX…</Notice>}
        </main>
      </div>
    );
  }

  const openEntity = (d: EntityDecision) => { go(session, 'channels'); setOpen(d.id); window.scrollTo(0, 0); };
  const entity = analysis && open ? [...analysis.channels, ...analysis.entities].find(d => d.id === open) : undefined;
  const busy = status === 'running' || status === 'loading';
  return (
    <div className="dm-page">
      <header className="dm-page-header">
        <div className="row between">
          <h1 className="dm-page-header-title">Campaign Decision Intelligence</h1>
          {config && tab !== 'setup' && <button type="button" disabled={busy} onClick={() => void calculate(session, config, !sessionOnly)}>{status === 'running' ? 'Calculating…' : 'Recalculate'}</button>}
        </div>
        <nav aria-label="Views">{TABS.map(([id, label]) => <button key={id} type="button" aria-current={tab === id ? 'page' : undefined} onClick={() => go(session, id)}>{label}</button>)}</nav>
      </header>
      <main className="dm-page-content">
        <div className="stack">
          {session.demo && <Notice><strong>Demo data.</strong> Every number here is invented and belongs to no real store.</Notice>}
          {sessionOnly && <Notice>You are using settings that are not saved. They are gone when you close the plugin.</Notice>}
          {error && <Notice error>{error}</Notice>}
          {saveNote && <Notice>{saveNote}</Notice>}
          {tab === 'setup' ? (
            status === 'loading' ? <Notice>Loading settings…</Notice> : (
              <Setup
                session={session}
                saved={sessionOnly ? null : config}
                onSaved={c => { setConfig(c); setSessionOnly(false); setAnalysis(null); go(session, 'overview'); void calculate(session, c, true); }}
                onTry={c => { setConfig(c); setSessionOnly(true); setAnalysis(null); go(session, 'overview'); void calculate(session, c, false); }}
              />
            )
          ) : !config ? (
            !busy && <Notice><p>Choose your data and goal first.</p><button type="button" onClick={() => go(session, 'setup')}>Go to setup</button></Notice>
          ) : !analysis ? (
            busy && <Notice>Reading your Data Mart and calculating the forecast. This can take a minute.</Notice>
          ) : tab === 'overview' ? (
            <Overview a={analysis} onOpen={openEntity} />
          ) : tab === 'channels' ? (
            entity ? <Detail key={entity.id} a={analysis} d={entity} onOpen={openEntity} onBack={() => setOpen(null)} onReview={!sessionOnly && (entity.level === 'channel' || (entity.level === 'campaign' && entity.state !== 'EXPLOIT')) ? () => go(session, 'history') : null} /> : <Channels a={analysis} onOpen={openEntity} />
          ) : (
            <History session={session} a={analysis} version={version} />
          )}
        </div>
      </main>
    </div>
  );
}

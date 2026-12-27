import { useEffect, useMemo, useState } from 'react';
import type { MartSchema, MartSummary } from '../data/gateway';
import { readiness, suggestMapping, type Readiness } from '../data/suggest';
import { emptyConfig, suggestLimits, validateConfig } from '../engine/config';
import { todayIn } from '../engine/dates';
import type { CustomerConfig, Strategy } from '../engine/types';
import { Card, dayText, money, Notice, NumberField, SelectField } from './parts';
import { Schedule } from './Schedule';
import { describeError, isForbidden, type Session } from './session';

const STRATEGIES: { id: Strategy; title: string; text: string }[] = [
  { id: 'maximize_revenue_efficiency', title: 'Maximize revenue at a set efficiency', text: 'Spend can grow while ROAS or CPA stays within your limit.' },
  { id: 'maximize_revenue_fixed_budget', title: 'Maximize revenue within a fixed budget', text: 'Earn as much as possible without passing the approved budget.' },
  { id: 'reach_revenue_target', title: 'Reach a revenue target with the least spend', text: 'Stop adding spend once the target is reached.' },
];

interface Check { revenue: number; spend: number; days: number; lastDay: string | null; channels: string[] }

export function Setup({ session, saved, onSaved, onTry }: { session: Session; saved: CustomerConfig | null; onSaved: (c: CustomerConfig) => void; onTry: (c: CustomerConfig) => void }) {
  const [marts, setMarts] = useState<MartSummary[] | null>(null);
  const [ready, setReady] = useState<Record<string, Readiness>>({});
  const [schema, setSchema] = useState<MartSchema | null>(null);
  const [second, setSecond] = useState<MartSchema | null>(null);
  const [draft, setDraft] = useState<CustomerConfig | null>(saved);
  const [check, setCheck] = useState<Check | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [tried, setTried] = useState(Boolean(saved));

  useEffect(() => {
    let live = true;
    (async () => {
      const list = (await session.gateway.listMarts()).filter(m => m.canQuery);
      if (!live) return;
      setMarts(list);
      // Inspect schemas a few at a time so the page stays responsive on large projects.
      const queue = [...list];
      await Promise.all(Array.from({ length: 5 }, async () => {
        for (let m = queue.shift(); m && live; m = queue.shift()) {
          const id = m.id;
          try {
            const r = readiness(await session.gateway.getSchema(id));
            if (live) setReady(x => ({ ...x, [id]: r }));
          } catch { /* One unreadable Data Mart must not block the others. */ }
        }
      }));
    })().catch(e => live && setError(describeError(e)));
    return () => { live = false; };
  }, [session]);

  const martId = draft?.mapping.dataMartId;
  useEffect(() => {
    if (!martId || schema?.id === martId) return;
    let live = true;
    session.gateway.getSchema(martId).then(s => live && setSchema(s), e => live && setError(describeError(e)));
    return () => { live = false; };
  }, [session, martId, schema?.id]);

  const secondId = draft?.reconciliation?.dataMartId;
  useEffect(() => {
    if (!secondId || second?.id === secondId) return;
    let live = true;
    session.gateway.getSchema(secondId).then(s => live && setSecond(s), e => live && setError(describeError(e)));
    return () => { live = false; };
  }, [session, secondId, second?.id]);

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  useEffect(() => { session.ctx?.ui.setUnsaved(dirty, 'Your setup changes are not saved.'); }, [session, dirty]);
  useEffect(() => () => session.ctx?.ui.setUnsaved(false), [session]);

  const issues = useMemo(() => (draft ? validateConfig(draft, todayIn(safeZone(draft.timeZone), new Date())) : []), [draft]);
  const errorOf = (field: string) => (tried ? issues.find(i => i.field === field && i.severity === 'error')?.message : undefined);
  const blocked = issues.some(i => i.severity === 'error');
  const warnings = issues.filter(i => i.severity === 'warning');
  const edit = (change: (c: CustomerConfig) => void) => setDraft(d => { const n = structuredClone(d!); change(n); return n; });

  const chooseMart = async (id: string | null) => {
    if (!id) return;
    setBusy('mart'); setError(null); setCheck(null);
    try {
      const s = await session.gateway.getSchema(id);
      setSchema(s);
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      setDraft(d => (d ? { ...structuredClone(d), mapping: suggestMapping(s), reconciliation: null } : emptyConfig(suggestMapping(s), zone)));
    } catch (e) { setError(describeError(e)); } finally { setBusy(null); }
  };

  const checkData = async () => {
    if (!draft || !schema) return;
    setBusy('check'); setError(null);
    try {
      const m = draft.mapping;
      const f = (n: string) => schema.fields.find(x => x.name === n)!;
      const rows = await session.gateway.read({ dataMartId: m.dataMartId, dateField: f(m.dateField), dimensions: m.channelFields, metrics: [f(m.revenueField), f(m.spendField)], days: 91, timeZone: draft.timeZone });
      const today = todayIn(draft.timeZone, new Date());
      const full = rows.filter(r => r.day < today);
      const name = (r: (typeof rows)[number]) => r.dimensions.join(' / ');
      const paid = new Set(full.filter(r => r.metrics[1]! > 0).map(name));
      const kept = draft.goal.revenueScope === 'paid' ? full.filter(r => paid.has(name(r))) : full;
      const days = new Set(full.map(r => r.day)).size;
      const result: Check = { revenue: kept.reduce((s, r) => s + r.metrics[0]!, 0), spend: kept.reduce((s, r) => s + r.metrics[1]!, 0), days, lastDay: full.filter(r => r.metrics[1]! > 0).map(r => r.day).sort().pop() ?? null, channels: [...paid].sort() };
      setCheck(result);
      setDraft(d => suggestLimits(d!, result));
    } catch (e) { setError(describeError(e)); } finally { setBusy(null); }
  };

  const save = async () => {
    setTried(true);
    if (!draft || blocked) return;
    setBusy('save'); setError(null); setLocked(false);
    try {
      const { saveConfig } = await import('../data/store');
      await saveConfig(session.stores, draft);
      session.ctx?.ui.setUnsaved(false);
      onSaved(draft);
    } catch (e) {
      if (isForbidden(e)) setLocked(true);
      else setError(describeError(e));
    } finally { setBusy(null); }
  };

  if (!marts) return error ? <Notice error>{error}</Notice> : <Notice>Looking for your Data Marts…</Notice>;
  if (!marts.length) return <Notice>There is no published Data Mart you can query in this project. Publish one with daily revenue and ad spend, then come back.</Notice>;

  const rank = { ready: 0, incomplete: 1, incompatible: 3 } as const;
  const martOptions = [...marts].sort((a, b) => (ready[a.id] ? rank[ready[a.id]!.status] : 2) - (ready[b.id] ? rank[ready[b.id]!.status] : 2)).map(m => {
    const r = ready[m.id];
    return { value: m.id, label: `${m.title} — ${!r ? 'checking' : r.status === 'ready' ? 'ready' : r.status === 'incomplete' ? `missing ${r.missing.join(', ')}` : 'not suitable'}` };
  });
  const options = (s: MartSchema | null, test: (f: MartSchema['fields'][number]) => boolean) => (s?.fields ?? []).filter(test).map(f => ({ value: f.name, label: f.alias ? `${f.alias} (${f.name})` : f.name }));
  const describe = (name: string | null) => schema?.fields.find(f => f.name === name)?.description ?? undefined;
  const numbers = options(schema, f => f.additive);
  const words = options(schema, f => f.kind === 'text');
  const c = draft;

  return (
    <div className="stack">
      {error && <Notice error>{error}</Notice>}
      <Card title="1. Data">
        <div className="stack">
          <SelectField label="Main Data Mart" hint="Best is one that already combines store revenue and ad spend by day and channel." value={c?.mapping.dataMartId ?? null} options={martOptions} onChange={v => void chooseMart(v)} />
          {busy === 'mart' && <p>Reading its fields…</p>}
          {c && schema && schema.id === c.mapping.dataMartId && (
            <>
              <p className="dm-muted">These matches were guessed from field names. Check each one. Ratios such as ROAS are left out because they cannot be added up.</p>
              <div className="grid3">
                <SelectField label="Date" value={c.mapping.dateField || null} error={errorOf('mapping.dateField')} options={options(schema, f => f.kind === 'date' && !f.precomputed)} onChange={v => edit(d => { d.mapping.dateField = v ?? ''; })} />
                <SelectField label="Revenue" hint={describe(c.mapping.revenueField)} value={c.mapping.revenueField || null} error={errorOf('mapping.revenueField')} options={numbers} onChange={v => edit(d => { d.mapping.revenueField = v ?? ''; })} />
                <SelectField label="Ad spend" hint={describe(c.mapping.spendField)} value={c.mapping.spendField || null} error={errorOf('mapping.spendField')} options={numbers} onChange={v => edit(d => { d.mapping.spendField = v ?? ''; })} />
                <SelectField label="Orders or conversions" hint="Without it, evidence is weaker and CPA limits are unavailable." optional="Not available" value={c.mapping.conversionsField} options={numbers} onChange={v => edit(d => { d.mapping.conversionsField = v; })} />
                <SelectField label="Channel" value={c.mapping.channelFields[0] ?? null} error={errorOf('mapping.channelFields')} options={words} onChange={v => edit(d => { d.mapping.channelFields = v ? [v, ...d.mapping.channelFields.slice(1).filter(x => x !== v)] : []; })} />
                <SelectField label="Second channel field" hint="Such as medium, to separate paid from organic." optional="None" value={c.mapping.channelFields[1] ?? null} options={words.filter(w => w.value !== c.mapping.channelFields[0])} onChange={v => edit(d => { d.mapping.channelFields = [...d.mapping.channelFields.slice(0, 1), ...(v ? [v] : [])]; })} />
                <SelectField label="Campaign" optional="Not available" value={c.mapping.campaignField} options={words} onChange={v => edit(d => { d.mapping.campaignField = v; if (!v) { d.mapping.adSetField = null; d.mapping.adField = null; } })} />
                <SelectField label="Ad set or ad group" optional="Not available" value={c.mapping.adSetField} options={c.mapping.campaignField ? words : []} onChange={v => edit(d => { d.mapping.adSetField = v; if (!v) d.mapping.adField = null; })} />
                <SelectField label="Ad" optional="Not available" hint={c.mapping.adSetField ? undefined : 'Needs an ad set field.'} value={c.mapping.adField} options={c.mapping.adSetField ? words : []} onChange={v => edit(d => { d.mapping.adField = v; })} />
              </div>
              <div className="grid3">
                <SelectField label="Revenue counted toward the goal" value={c.goal.revenueScope} options={[{ value: 'paid', label: 'Only channels with ad spend' }, { value: 'all', label: 'All revenue in the Data Mart' }]} onChange={v => edit(d => { d.goal.revenueScope = v === 'all' ? 'all' : 'paid'; })} />
                <label className="field"><span>Time zone</span><input value={c.timeZone} onChange={e => edit(d => { d.timeZone = e.target.value; })} />{errorOf('timeZone') && <small className="err">{errorOf('timeZone')}</small>}</label>
              </div>
            </>
          )}
        </div>
      </Card>

      {c && (
        <>
          <Card title="2. Strategy">
            <div className="grid3" role="radiogroup" aria-label="Strategy">
              {STRATEGIES.map(s => (
                <label key={s.id} className="choice">
                  <input type="radio" name="strategy" checked={c.strategy === s.id} onChange={() => edit(d => { d.strategy = s.id; })} />
                  <span><strong>{s.title}</strong><br /><span className="dm-muted">{s.text}</span></span>
                </label>
              ))}
            </div>
          </Card>

          <Card title="3. Goal">
            <div className="grid3">
              {c.strategy === 'maximize_revenue_efficiency' && (
                <>
                  <NumberField label="Minimum ROAS" hint="Revenue divided by ad spend, over the period." error={errorOf('goal.minimumRoas')} value={c.goal.minimumRoas} onChange={v => edit(d => { d.goal.minimumRoas = v; })} />
                  <NumberField label="Maximum CPA" suffix="$" error={errorOf('goal.maximumCpa')} value={c.goal.maximumCpa} onChange={v => edit(d => { d.goal.maximumCpa = v; })} />
                </>
              )}
              {c.strategy === 'maximize_revenue_fixed_budget' && (
                <>
                  <NumberField label="Approved budget" suffix="$" error={errorOf('goal.approvedBudget')} value={c.goal.approvedBudget} onChange={v => edit(d => { d.goal.approvedBudget = v; })} />
                  <NumberField label="Highest spend as a share of revenue" suffix="%" scale={100} hint="Ad spend ÷ the revenue above, over the period. 100% means never spending more than is earned. Empty means off." error={errorOf('goal.maximumSpendToRevenue')} value={c.goal.maximumSpendToRevenue} onChange={v => edit(d => { d.goal.maximumSpendToRevenue = v; })} />
                  <NumberField label="Revenue to aim for" suffix="$, optional" error={errorOf('goal.revenueTarget')} value={c.goal.revenueTarget} onChange={v => edit(d => { d.goal.revenueTarget = v; })} />
                </>
              )}
              {c.strategy === 'reach_revenue_target' && (
                <>
                  <NumberField label="Revenue target" suffix="$" error={errorOf('goal.revenueTarget')} value={c.goal.revenueTarget} onChange={v => edit(d => { d.goal.revenueTarget = v; })} />
                  <NumberField label="Spend ceiling" suffix="$" error={errorOf('goal.maximumSpend')} value={c.goal.maximumSpend} onChange={v => edit(d => { d.goal.maximumSpend = v; })} />
                </>
              )}
              <SelectField label="Period" value={c.period.type} options={[{ value: 'month', label: 'Calendar month' }, { value: 'quarter', label: 'Calendar quarter' }, { value: 'custom', label: 'Custom dates' }]} onChange={v => edit(d => { d.period.type = (v ?? 'month') as CustomerConfig['period']['type']; })} />
              {c.period.type === 'custom' && (['start', 'end'] as const).map(k => (
                <label key={k} className="field"><span>{k === 'start' ? 'First day' : 'Last day'}</span><input type="date" value={c.period[k] ?? ''} onChange={e => edit(d => { d.period[k] = e.target.value || null; })} />{errorOf(`period.${k}`) && <small className="err">{errorOf(`period.${k}`)}</small>}</label>
              ))}
            </div>
            <div className="row" style={{ marginTop: '1rem' }}>
              <button type="button" disabled={busy !== null || !schema || !c.mapping.dateField || !c.mapping.revenueField || !c.mapping.spendField || !c.mapping.channelFields.length} onClick={() => void checkData()}>{busy === 'check' ? 'Reading the last 90 days…' : 'Check data and suggest limits'}</button>
              {check && <span>{money(check.revenue, c.currency)} revenue and {money(check.spend, c.currency)} spend over {check.days} days. {check.lastDay ? `Spend data through ${dayText(check.lastDay)}.` : 'No ad spend found.'} Empty limits were filled in from this; edit any of them.</span>}
            </div>
          </Card>

          <Card title="4. Limits">
            <div className="stack">
              <div className="grid3">
                <NumberField label="Exploration pool" suffix="% of budget" hint="A starting suggestion, not a rule." error={errorOf('exploration.percent')} value={c.exploration.percent} onChange={v => edit(d => { d.exploration.percent = v; })} />
                <NumberField label="Learning cap per campaign" suffix="$" error={errorOf('exploration.campaignCap')} value={c.exploration.campaignCap} onChange={v => edit(d => { d.exploration.campaignCap = v; })} />
                <NumberField label="Daily spend stop" suffix="$" error={errorOf('hardStops.dailySpend')} value={c.hardStops.dailySpend} onChange={v => edit(d => { d.hardStops.dailySpend = v; })} />
                <NumberField label="Period spend stop" suffix="$" error={errorOf('hardStops.periodSpend')} value={c.hardStops.periodSpend} onChange={v => edit(d => { d.hardStops.periodSpend = v; })} />
              </div>
              <details>
                <summary>Advanced limits</summary>
                <div className="grid3">
                  <NumberField label="Exploration pool, fixed amount" suffix="$" hint="Replaces the percentage." error={errorOf('exploration.amount')} value={c.exploration.amount} onChange={v => edit(d => { d.exploration.amount = v; })} />
                  <NumberField label="Size of each test step" suffix="$" error={errorOf('exploration.trancheAmount')} value={c.exploration.trancheAmount} onChange={v => edit(d => { d.exploration.trancheAmount = v; })} />
                  <NumberField label="Learning cap per ad set" suffix="$" error={errorOf('exploration.adSetCap')} value={c.exploration.adSetCap} onChange={v => edit(d => { d.exploration.adSetCap = v; })} />
                  <NumberField label="Learning cap per ad" suffix="$" error={errorOf('exploration.adCap')} value={c.exploration.adCap} onChange={v => edit(d => { d.exploration.adCap = v; })} />
                  <NumberField label="Maximum spend per campaign" suffix="$" error={errorOf('hardStops.campaignExposure')} value={c.hardStops.campaignExposure} onChange={v => edit(d => { d.hardStops.campaignExposure = v; })} />
                  <NumberField label="Maximum spend per ad set" suffix="$" error={errorOf('hardStops.adSetExposure')} value={c.hardStops.adSetExposure} onChange={v => edit(d => { d.hardStops.adSetExposure = v; })} />
                  <NumberField label="Maximum spend per ad" suffix="$" error={errorOf('hardStops.adExposure')} value={c.hardStops.adExposure} onChange={v => edit(d => { d.hardStops.adExposure = v; })} />
                  <NumberField label="Hard minimum ROAS" hint="Applies to every channel and campaign." error={errorOf('hardStops.minimumRoas')} value={c.hardStops.minimumRoas} onChange={v => edit(d => { d.hardStops.minimumRoas = v; })} />
                  <NumberField label="Hard maximum CPA" suffix="$" error={errorOf('hardStops.maximumCpa')} value={c.hardStops.maximumCpa} onChange={v => edit(d => { d.hardStops.maximumCpa = v; })} />
                  <NumberField label="Days left for late conversions" error={errorOf('evidence.conversionLagDays')} value={c.evidence.conversionLagDays} onChange={v => edit(d => { d.evidence.conversionLagDays = v ?? NaN; })} />
                  <NumberField label="Conversions needed as proof" error={errorOf('evidence.minimumConversions')} value={c.evidence.minimumConversions} onChange={v => edit(d => { d.evidence.minimumConversions = v ?? NaN; })} />
                  <NumberField label="Drop that raises a warning" suffix="%" scale={100} error={errorOf('evidence.maximumDeterioration')} value={c.evidence.maximumDeterioration} onChange={v => edit(d => { d.evidence.maximumDeterioration = v ?? NaN; })} />
                  <NumberField label="Source difference that raises a warning" suffix="%" scale={100} error={errorOf('evidence.maximumDiscrepancy')} value={c.evidence.maximumDiscrepancy} onChange={v => edit(d => { d.evidence.maximumDiscrepancy = v ?? NaN; })} />
                  <label className="choice"><input type="checkbox" checked={c.exploration.incrementalRelease} onChange={e => edit(d => { d.exploration.incrementalRelease = e.target.checked; })} /><span>Release test money in steps</span></label>
                </div>
              </details>
              <details>
                <summary>Compare with a platform’s own numbers (optional)</summary>
                <p className="dm-muted">For example, Meta’s reported purchases against store revenue. The two are compared and never added together.</p>
                <div className="grid3">
                  <SelectField label="Platform Data Mart" optional="None" value={c.reconciliation?.dataMartId ?? null} options={martOptions.filter(m => m.value !== c.mapping.dataMartId)} onChange={v => {
                    if (!v) return edit(d => { d.reconciliation = null; });
                    session.gateway.getSchema(v).then(s => {
                      const m = suggestMapping(s);
                      setSecond(s);
                      edit(d => { d.reconciliation = { dataMartId: v, dataMartTitle: s.title, dateField: m.dateField, revenueField: m.revenueField || null, spendField: m.spendField || null, channel: check?.channels[0] ?? '' }; });
                    }, e => setError(describeError(e)));
                  }} />
                  {c.reconciliation && (
                    <>
                      <SelectField label="Date" value={c.reconciliation.dateField || null} options={options(second, f => f.kind === 'date')} onChange={v => edit(d => { d.reconciliation!.dateField = v ?? ''; })} />
                      <SelectField label="Reported revenue" optional="Not available" value={c.reconciliation.revenueField} options={options(second, f => f.additive)} onChange={v => edit(d => { d.reconciliation!.revenueField = v; })} />
                      <SelectField label="Reported spend" optional="Not available" value={c.reconciliation.spendField} options={options(second, f => f.additive)} onChange={v => edit(d => { d.reconciliation!.spendField = v; })} />
                      <SelectField label="Channel it reports on" hint={check ? undefined : 'Select “Check data” above to list channels.'} value={c.reconciliation.channel || null} options={[...new Set([...(check?.channels ?? []), ...(c.reconciliation.channel ? [c.reconciliation.channel] : [])])].map(x => ({ value: x, label: x }))} onChange={v => edit(d => { d.reconciliation!.channel = v ?? ''; })} />
                    </>
                  )}
                </div>
              </details>
            </div>
          </Card>

          <Card title="5. Save">
            <div className="stack">
              {warnings.map(w => <Notice key={w.message}>{w.message}</Notice>)}
              {tried && blocked && <Notice error>Fix these first: {[...new Set(issues.filter(i => i.severity === 'error').map(i => i.message))].join(' ')}</Notice>}
              {locked && (
                <Notice>
                  <p>These settings are shared by the whole project, so saving them needs edit access to “{c.mapping.dataMartTitle}”. Ask someone with edit access to save them, or try them yourself first.</p>
                  <button type="button" onClick={() => onTry(c)}>Use for this session only</button>
                </Notice>
              )}
              <p className="dm-muted">Settings are shared with everyone in this OWOX project who can see the Data Mart. The plugin only gives advice; it never changes live campaigns.</p>
              <div><button type="button" className="primary" disabled={busy !== null || (!dirty && saved !== null)} onClick={() => void save()}>{busy === 'save' ? 'Saving…' : 'Save and show the forecast'}</button></div>
            </div>
          </Card>
          <Card title="6. Daily run"><Schedule session={session} timeZone={safeZone(c.timeZone)} configSaved={saved !== null} /></Card>
        </>
      )}
    </div>
  );
}

function safeZone(zone: string): string {
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); return zone; } catch { return 'UTC'; }
}

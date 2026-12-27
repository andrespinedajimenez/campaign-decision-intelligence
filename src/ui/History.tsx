import { useEffect, useState } from 'react';
import { loadDecisionDays, sameScope, saveReview, type DecisionDay, type DecisionRecord } from '../data/store';
import type { Analysis } from '../engine/types';
import { Card, chance, dayText, money, Notice, ratio, StateBadge } from './parts';
import { describeError, type Session } from './session';

export function History({ session, a, version }: { session: Session; a: Analysis; version: number }) {
  const [days, setDays] = useState<DecisionDay[] | null>(null);
  const [span, setSpan] = useState(14);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const mart = a.source.dataMartId;

  useEffect(() => {
    let live = true;
    loadDecisionDays(session.stores, mart, a.health.asOf, span).then(d => live && setDays(d), e => live && setError(describeError(e)));
    return () => { live = false; };
  }, [session, mart, a.health.asOf, span, version]);

  const review = async (day: DecisionDay, r: DecisionRecord, verdict: 'approved' | 'overridden') => {
    setBusy(true);
    setError(null);
    try {
      const next = await saveReview(session.stores, mart, day.asOf, r.scope, { verdict, note: note.trim().slice(0, 500), by: session.memberName, at: new Date().toISOString() });
      setDays(ds => ds!.map(d => (d.asOf === next.asOf ? next : d)));
      setEditing(null);
      setNote('');
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };
  const outcome = (day: DecisionDay, r: DecisionRecord): string => {
    const now = [...a.channels, ...a.entities].find(e => sameScope({ level: e.level, path: e.path }, r.scope));
    if (day.asOf === a.health.asOf || r.scope.level === 'business') return '–';
    if (!now) return 'No longer spending';
    return `Now ${now.state.toLowerCase()}; 14-day ROAS ${ratio(r.evidence?.recentRoas ?? null)} → ${ratio(now.recent.roas)}`;
  };

  if (!days && !error) return <Notice>Loading decision history…</Notice>;
  return (
    <div className="stack">
      {error && <Notice error>{error}</Notice>}
      <p className="dm-muted">Approving records your decision. It does not change any live campaign.</p>
      {days?.length === 0 && <Notice>No saved decisions yet. Each calculation saves one entry per day of data.</Notice>}
      {days?.map(day => (
        <Card key={day.asOf} title={dayText(day.asOf)}>
          <p className="dm-muted">{day.goalLabel}. Chance: {day.probability === null ? 'not enough evidence' : chance(day.probability)}. {day.trigger === 'schedule' ? 'Scheduled run' : 'Run by a member'}, {new Date(day.recordedAt).toLocaleString('en-US')}.</p>
          <div className="table"><table>
            <thead><tr><th>Scope</th><th>Decision</th><th>Recommendation</th><th>Evidence then</th><th>Since then</th><th>Your decision</th></tr></thead>
            <tbody>
              {day.records.map(r => {
                const key = `${day.asOf}${JSON.stringify(r.scope)}`;
                return (
                  <tr key={key}>
                    <td>{r.scope.path.join(' › ') || 'Whole business'}</td>
                    <td><StateBadge state={r.state} /></td>
                    <td style={{ minWidth: '14rem' }}>{r.recommendation}<br /><small className="dm-muted">{r.why}</small></td>
                    <td>{r.evidence ? `${money(r.evidence.spend, a.currency)} spent, ROAS ${ratio(r.evidence.roas)}, ${r.evidence.window}` : '–'}</td>
                    <td>{outcome(day, r)}</td>
                    <td style={{ minWidth: '12rem' }}>
                      {r.review ? (
                        <>{r.review.verdict === 'approved' ? 'Approved' : 'Overridden'} by {r.review.by}{r.review.note && <><br /><small>{r.review.note}</small></>}</>
                      ) : editing === key ? (
                        <div className="stack" style={{ gap: '0.5rem' }}>
                          <label className="field"><span>Note (optional)</span><input value={note} maxLength={500} onChange={e => setNote(e.target.value)} /></label>
                          <div className="row">
                            <button type="button" disabled={busy} onClick={() => void review(day, r, 'approved')}>Approve</button>
                            <button type="button" disabled={busy} onClick={() => void review(day, r, 'overridden')}>Override</button>
                          </div>
                        </div>
                      ) : (
                        <button type="button" onClick={() => { setEditing(key); setNote(''); }}>Decide</button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table></div>
          <details><summary>Settings used</summary><pre style={{ overflowX: 'auto', fontSize: '0.75rem' }}>{JSON.stringify(day.settings, null, 2)}</pre></details>
        </Card>
      ))}
      <div><button type="button" onClick={() => setSpan(s => s + 28)}>Look further back than {span} days</button></div>
    </div>
  );
}

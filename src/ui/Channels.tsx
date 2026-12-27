import { useState } from 'react';
import { labelOf } from '../engine/decide';
import type { Analysis, EntityDecision } from '../engine/types';
import { Card, chance, DecisionTable, money, Notice, ratio, StateBadge } from './parts';

const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

export function Channels({ a, onOpen }: { a: Analysis; onOpen: (d: EntityDecision) => void }) {
  if (!a.channels.length) return <Notice>No channel spent money in the last 7 days, so there is nothing to decide.</Notice>;
  return (
    <div className="grid2">
      {a.channels.map(c => (
        <Card key={c.id}>
          <div className="row between"><h2>{c.name}</h2><StateBadge state={c.state} channel /></div>
          <dl>
            <dt>Spend this period</dt><dd>{money(c.period.spend, a.currency)}</dd>
            <dt>Revenue this period</dt><dd>{money(c.period.revenue, a.currency)}</dd>
            <dt>ROAS, 90 days</dt><dd>{ratio(c.cumulative.roas)}{c.target && ` against ${ratio(c.target.value)}`}</dd>
            <dt>ROAS, last 14 days</dt><dd>{ratio(c.recent.roas)}{c.deterioration.change !== null && ` (${c.deterioration.change >= 0 ? '+' : ''}${Math.round(c.deterioration.change * 100)}% against its baseline)`}</dd>
            {c.cap && <><dt>Limit remaining</dt><dd>{money(c.cap.remaining, a.currency)}</dd></>}
          </dl>
          <p style={{ marginTop: '0.75rem' }}>{c.explanation.nextAction}</p>
          <button type="button" onClick={() => onOpen(c)}>{c.state === 'EXPLOIT' ? 'See evidence' : 'Find the cause'}</button>
        </Card>
      ))}
    </div>
  );
}

export function Detail({ a, d, onOpen, onBack, onReview }: { a: Analysis; d: EntityDecision; onOpen: (d: EntityDecision) => void; onBack: () => void; onReview: (() => void) | null }) {
  const [showAll, setShowAll] = useState(false);
  const cash = (n: number) => money(n, a.currency);
  const children = a.entities.filter(e => e.path.length === d.path.length + 1 && d.path.every((p, i) => p === e.path[i]));
  const flagged = children.filter(c => c.state !== 'EXPLOIT');
  const visible = showAll || d.state !== 'EXPLOIT' ? children : flagged;
  const parents = d.path.slice(0, -1).map((_, i) => [...a.channels, ...a.entities].find(e => e.id === JSON.stringify(d.path.slice(0, i + 1))));
  return (
    <div className="stack">
      <div className="row">
        <button type="button" className="link" onClick={onBack}>All channels</button>
        {parents.map(p => p && <span key={p.id}>› <button type="button" className="link" onClick={() => onOpen(p)}>{p.name}</button></span>)}
      </div>
      <Card>
        <div className="row between"><div><span className="dm-muted">{capital(labelOf(d.level))}</span><h2 style={{ fontSize: '1.25rem' }}>{d.name}</h2></div><StateBadge state={d.state} /></div>
        <p className="figure">{d.explanation.nextAction}</p>
        <dl>
          <dt>What happened</dt><dd>{d.explanation.whatHappened}</dd>
          <dt>Why this advice</dt><dd>{d.explanation.why}</dd>
          <dt>If nothing changes</dt><dd>{d.explanation.ifNothingChanges}</dd>
          <dt>Your rule</dt><dd>{d.explanation.rule}{d.hardStop ? ' (hard stop)' : ''}</dd>
          <dt>What is uncertain</dt><dd>{d.explanation.limitations.length ? <ul>{d.explanation.limitations.map(l => <li key={l}>{l}</li>)}</ul> : 'Nothing notable.'}</dd>
        </dl>
        {onReview && <p style={{ marginTop: '1rem' }}><button type="button" onClick={onReview}>Approve or override in history</button></p>}
      </Card>
      <div className="grid2">
        <Card title="Opportunity and risk">
          <dl>
            <dt>Opportunity</dt><dd>{capital(d.opportunity.level)}: {chance(d.opportunity.probabilityMeetsTarget ?? 0)} chance of meeting {d.target ? `a ROAS of ${ratio(d.target.value)}` : 'the reference'}</dd>
            <dt>Risk</dt><dd>{capital(d.risk.level)}: about {cash(d.risk.expectedSpendRemaining)} still to be spent this period</dd>
            <dt>Limit used</dt><dd>{d.risk.capUsed !== null && d.cap ? `${Math.round(d.risk.capUsed * 100)}% of ${cash(d.cap.amount)}` : 'No limit set at this level'}</dd>
            <dt>Evidence</dt><dd>{capital(d.evidence)}, {Math.round(d.cumulative.conversions)} {a.source.evidenceUnit}</dd>
          </dl>
        </Card>
        <Card title="Recent against earlier results">
          <div className="table"><table>
            <thead><tr><th>Mature days</th><th className="num">Spend</th><th className="num">Revenue</th><th className="num">ROAS</th></tr></thead>
            <tbody>
              {([['All 90', d.cumulative], ['Last 14', d.recent], ['Before that', d.baseline]] as const).map(([l, t]) => (
                <tr key={l}><td>{l}</td><td className="num">{cash(t.spend)}</td><td className="num">{cash(t.revenue)}</td><td className="num">{ratio(t.roas)}</td></tr>
              ))}
            </tbody>
          </table></div>
        </Card>
      </div>
      {d.tranche && (
        <Card title={`Next test step: ${cash(d.tranche.amount)}`}>
          <dl>
            <dt>Hypothesis</dt><dd>{d.tranche.hypothesis}</dd>
            <dt>Already spent</dt><dd>{cash(d.tranche.spentThisPeriod)} this period</dd>
            <dt>Cap remaining</dt><dd>{d.tranche.capRemaining === null ? 'No cap at this level' : cash(d.tranche.capRemaining)}</dd>
            <dt>What it will tell you</dt><dd>{d.tranche.expectedEvidence}</dd>
            <dt>Success</dt><dd>{d.tranche.success}</dd>
            <dt>Stop</dt><dd>{d.tranche.stop}</dd>
            <dt>Review</dt><dd>{d.tranche.review}</dd>
          </dl>
        </Card>
      )}
      {children.length > 0 && (
        <Card title={`Inside this ${labelOf(d.level)}`} action={visible.length < children.length ? <button type="button" onClick={() => setShowAll(true)}>Show all {children.length}</button> : undefined}>
          {visible.length ? <DecisionTable items={visible} currency={a.currency} onOpen={onOpen} /> : <p>It is on track and nothing inside it needs a decision.</p>}
          {a.omittedEntities ? <p className="dm-muted">{a.omittedEntities} smaller ad sets or ads are not in this saved copy. Select Recalculate to see them.</p> : null}
        </Card>
      )}
    </div>
  );
}

import type { Analysis, EntityDecision } from '../engine/types';
import { Card, chance, dayText, Meter, money, Notice, RangeBar, ratio, StateBadge, Trend } from './parts';

const CONFIDENCE = { high: 'High confidence', moderate: 'Moderate confidence', low: 'Low confidence', insufficient: 'Not enough evidence' } as const;

export function Overview({ a, onOpen }: { a: Analysis; onOpen: (d: EntityDecision) => void }) {
  const o = a.outlook;
  const cash = (n: number) => money(n, a.currency);
  const show = (n: number) => (o.outcomeUnit === 'money' ? cash(n) : n.toFixed(2));
  const active = a.channels.filter(c => c.state !== 'STOP');
  const threat = [...a.channels].filter(c => c.state === 'STOP' || c.state === 'INVESTIGATE').sort((x, y) => y.risk.expectedSpendRemaining - x.risk.expectedSpendRemaining)[0];
  const chanceOf = (d: EntityDecision) => d.opportunity.probabilityMeetsTarget ?? 0;
  const best = [...active].filter(c => c.state === 'EXPLOIT' || c.state === 'EXPLORE').sort((x, y) => chanceOf(y) - chanceOf(x))[0];
  return (
    <div className="stack">
      <Card>
        <h2>Chance of hitting your goal if nothing changes</h2>
        <div className="grid2">
          <div>
            {o.probability !== null ? <div className="hero">{chance(o.probability)}</div> : <div className="hero words">Not enough evidence to estimate reliably</div>}
            <p style={{ marginTop: '0.5rem' }}>{o.probability !== null && <strong>{CONFIDENCE[o.confidence]}. </strong>}{o.goalLabel}.</p>
            <p className="dm-muted">{a.period.daysRemaining === 0 ? 'The period has ended.' : `${a.period.daysRemaining} days remaining.`} Data through {dayText(a.health.asOf)}.</p>
          </div>
          <div>
            {o.expected ? (
              <>
                <h3>Expected {o.outcomeLabel} by {dayText(a.period.end)}</h3>
                <RangeBar range={o.expected} target={o.target} format={show} />
                <p>Likely range: {show(o.expected.low)} to {show(o.expected.high)} (8 in 10 outcomes).</p>
              </>
            ) : (
              <><h3>Why there is no number</h3><ul>{o.reasons.map(r => <li key={r}>{r}</li>)}</ul></>
            )}
            <p className="dm-muted">
              So far: {o.current === null ? 'no result yet' : `${show(o.current)} ${o.outcomeLabel === 'Revenue' ? 'revenue' : o.outcomeLabel}`}
              {o.gap !== null && ` · expected to finish ${show(Math.abs(o.gap))} ${o.gap >= 0 ? 'above' : 'below'} target`}
            </p>
          </div>
        </div>
      </Card>

      <Card title="Recommended action">
        <p className="figure">{a.recommendation.headline}</p>
        <ul>{a.recommendation.steps.map(s => <li key={s}>{s}</li>)}</ul>
      </Card>

      <Card title="Budget and safety limits">
        <div className="grid3">
          <Meter label="Spent this period" used={a.budget.spent} total={a.budget.limit} currency={a.currency} />
          <Meter label="Exploration pool" used={a.exploration.used} total={a.exploration.pool} currency={a.currency} note={a.exploration.proposed > 0 ? `${cash(a.exploration.proposed)} more is proposed for tests.` : `${cash(a.exploration.remaining)} available.`} />
        </div>
        {a.limits.length > 0 && (
          <div className="table" style={{ marginTop: '1rem' }}>
            <table>
              <thead><tr><th>Limit</th><th className="num">Now</th><th className="num">Limit</th><th>Status</th></tr></thead>
              <tbody>
                {a.limits.map(l => {
                  const f = (n: number) => (l.unit === 'money' ? cash(n) : n.toFixed(2));
                  return (
                    <tr key={l.id}>
                      <td>{l.label}</td><td className="num">{f(l.current)}</td><td className="num">{l.direction === 'min' ? 'at least ' : 'at most '}{f(l.limit)}</td>
                      <td>{l.breached ? <strong>Outside the limit</strong> : 'Within the limit'}{l.breachProbability !== null && `; ${chance(l.breachProbability)} chance of ending outside it`}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Channels">
        {a.channels.length === 0 && <p>No channel spent money in the last 7 days.</p>}
        <div className="stack">
          {a.channels.map(c => (
            <div key={c.id} className="row between" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}>
              <div>
                <button type="button" className="link" onClick={() => onOpen(c)}><strong>{c.name}</strong></button>
                {c.state !== 'EXPLOIT' && <p>{c.explanation.why}</p>}
              </div>
              <StateBadge state={c.state} channel />
            </div>
          ))}
        </div>
        {(threat || best) && (
          <p className="dm-muted" style={{ marginTop: '1rem' }}>
            {threat && `Biggest risk: ${threat.name}, with about ${cash(threat.risk.expectedSpendRemaining)} still to be spent this period. `}
            {best && `Best opportunity: ${best.name}, ROAS ${ratio(best.cumulative.roas)}.`}
          </p>
        )}
      </Card>

      <Card title="If nothing changes, or if you act">
        {a.scenario && o.expected ? (
          <>
            <div className="table">
              <table>
                <thead><tr><th /><th className="num">Chance of goal</th><th className="num">Expected {o.outcomeLabel}</th><th className="num">Likely range</th><th className="num">Spend change</th></tr></thead>
                <tbody>
                  <tr><td>Current trajectory</td><td className="num">{chance(o.probability ?? 0)}</td><td className="num">{show(o.expected.mid)}</td><td className="num">{show(o.expected.low)} to {show(o.expected.high)}</td><td className="num">–</td></tr>
                  <tr><td>With these changes (estimate)</td><td className="num">{chance(a.scenario.probability ?? 0)}</td><td className="num">{show(a.scenario.expected!.mid)}</td><td className="num">{show(a.scenario.expected!.low)} to {show(a.scenario.expected!.high)}</td><td className="num">{a.scenario.spendChange > 0 ? '+' : ''}{cash(a.scenario.spendChange)}</td></tr>
                </tbody>
              </table>
            </div>
            <ul style={{ marginTop: '1rem' }}>{a.scenario.actions.map(s => <li key={s}>{s}</li>)}</ul>
            <details><summary>Assumptions behind this estimate</summary><ul>{a.scenario.assumptions.map(s => <li key={s}>{s}</li>)}</ul></details>
          </>
        ) : (
          <p>The evidence does not justify an alternative plan right now, so none is estimated.</p>
        )}
      </Card>

      <Card title="Data confidence">
        {a.health.issues.map(i => <Notice key={i}>{i}</Notice>)}
        <dl style={{ marginTop: a.health.issues.length ? '1rem' : 0 }}>
          <dt>Source</dt><dd>{a.source.dataMartTitle}</dd>
          <dt>Revenue used</dt><dd>{a.source.revenueBasis}</dd>
          <dt>Evidence unit</dt><dd>{a.source.evidenceUnit}</dd>
          <dt>History</dt><dd>{a.health.historyDays} days</dd>
          {o.expected && <><dt>Forecast check</dt><dd>{o.reasons.join(' ') || 'The period is over.'}</dd></>}
          <dt>Last calculated</dt><dd>{new Date(a.generatedAt).toLocaleString('en-US')}</dd>
        </dl>
        <details style={{ marginTop: '1rem' }}>
          <summary>Daily revenue and spend</summary>
          <div className="grid2">
            <Trend title="Revenue" points={a.history.map(h => ({ day: h.day, value: h.revenue }))} format={cash} />
            <Trend title="Ad spend" points={a.history.map(h => ({ day: h.day, value: h.spend }))} format={cash} />
          </div>
          <details>
            <summary>View as a table</summary>
            <div className="table" style={{ maxHeight: '18rem', overflowY: 'auto' }}>
              <table>
                <thead><tr><th>Day</th><th className="num">Revenue</th><th className="num">Ad spend</th></tr></thead>
                <tbody>{[...a.history].reverse().map(h => <tr key={h.day}><td>{h.day}</td><td className="num">{cash(h.revenue)}</td><td className="num">{cash(h.spend)}</td></tr>)}</tbody>
              </table>
            </div>
          </details>
        </details>
      </Card>
    </div>
  );
}

import { useId, useState, type ReactNode } from 'react';
import { chance, money } from '../engine/decide';
import type { DecisionState, EntityDecision, Range } from '../engine/types';

export { chance, money };
export const ratio = (n: number | null): string => (n === null ? '–' : n.toFixed(2));
export { readable as dayText } from '../engine/dates';
import { readable as dayText } from '../engine/dates';

const STATES: Record<DecisionState, { label: string; color: string; icon: ReactNode }> = {
  EXPLOIT: { label: 'Exploit', color: 'var(--good)', icon: <path d="M3 8.5 6.5 12 13 4.5" fill="none" strokeWidth="2.5" stroke="currentColor" /> },
  EXPLORE: { label: 'Explore', color: 'var(--test)', icon: <path d="M8 2v12M2 8h12" fill="none" strokeWidth="2.5" stroke="currentColor" /> },
  INVESTIGATE: { label: 'Investigate', color: 'var(--warning)', icon: <path d="M8 1 15.5 14.5H.5z" fill="currentColor" /> },
  STOP: { label: 'Stop', color: 'var(--critical)', icon: <rect x="2" y="2" width="12" height="12" rx="2" fill="currentColor" /> },
};

export function StateBadge({ state, channel }: { state: DecisionState; channel?: boolean }) {
  const s = STATES[state];
  return (
    <span className="badge">
      <svg width="12" height="12" viewBox="0 0 16 16" style={{ color: s.color }} aria-hidden="true">{s.icon}</svg>
      {channel && state === 'EXPLOIT' ? 'On track' : s.label}
    </span>
  );
}

export const Card = ({ title, children, action }: { title?: string; children: ReactNode; action?: ReactNode }) => (
  <section className="dm-card">
    {title && <div className="row between"><h2>{title}</h2>{action}</div>}
    {children}
  </section>
);

export const Notice = ({ children, error }: { children: ReactNode; error?: boolean }) => (
  <div className={`notice${error ? ' error' : ''}`} role={error ? 'alert' : 'status'}>{children}</div>
);

/** Likely range, middle estimate and target on one scale. */
export function RangeBar({ range, target, format }: { range: Range; target: number | null; format: (n: number) => string }) {
  const values = [range.low, range.high, ...(target !== null ? [target] : [])];
  const span = Math.max(...values) - Math.min(...values) || 1;
  const min = Math.max(0, Math.min(...values) - span * 0.25);
  const max = Math.max(...values) + span * 0.25;
  const at = (v: number) => ((v - min) / (max - min)) * 100;
  const label = (v: number) => `${Math.min(90, Math.max(10, at(v)))}%`;
  return (
    <div className="track" role="img" aria-label={`Likely range ${format(range.low)} to ${format(range.high)}, middle ${format(range.mid)}${target !== null ? `, target ${format(target)}` : ''}`}>
      <div className="range" title={`Likely range: ${format(range.low)} to ${format(range.high)}`} style={{ left: `${at(range.low)}%`, width: `${at(range.high) - at(range.low)}%` }} />
      <div className="mid" title={`Expected: ${format(range.mid)}`} style={{ left: `${at(range.mid)}%` }} />
      <span className="label" style={{ left: label(range.mid), top: '1.1rem' }}>Expected {format(range.mid)}</span>
      {target !== null && (
        <>
          <div className="goal" style={{ left: `${at(target)}%` }} />
          <span className="label" style={{ left: label(target), top: '-1.6rem' }}>Target {format(target)}</span>
        </>
      )}
    </div>
  );
}

/** One measure over time, 7-day average, with a hover readout. */
export function Trend({ title, points, format }: { title: string; points: { day: string; value: number }[]; format: (n: number) => string }) {
  const [hover, setHover] = useState<number | null>(null);
  const smooth = points.map((p, i) => {
    const w = points.slice(Math.max(0, i - 6), i + 1);
    return { day: p.day, value: w.reduce((a, b) => a + b.value, 0) / w.length };
  }).slice(6);
  if (smooth.length < 2) return null;
  const max = Math.max(...smooth.map(p => p.value), 1e-9) * 1.1;
  const x = (i: number) => (i / (smooth.length - 1)) * 100;
  const y = (v: number) => 90 - (v / max) * 86;
  const active = hover === null ? smooth.length - 1 : hover;
  const p = smooth[active]!;
  return (
    <div>
      <div className="row between"><h3>{title}</h3><span className="dm-muted">{dayText(p.day)}: {format(p.value)} a day</span></div>
      <div
        className="chart"
        onPointerMove={e => {
          const box = e.currentTarget.getBoundingClientRect();
          setHover(Math.min(smooth.length - 1, Math.max(0, Math.round(((e.clientX - box.left) / box.width) * (smooth.length - 1)))));
        }}
        onPointerLeave={() => setHover(null)}
      >
        <svg viewBox="0 0 100 92" height="110" preserveAspectRatio="none" role="img" aria-label={`${title}, 7-day average, latest ${format(smooth[smooth.length - 1]!.value)} a day`}>
          <line x1="0" x2="100" y1="90" y2="90" stroke="var(--border)" vectorEffect="non-scaling-stroke" />
          <polyline points={smooth.map((q, i) => `${x(i)},${y(q.value)}`).join(' ')} fill="none" stroke="var(--series)" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          {hover !== null && <line x1={x(active)} x2={x(active)} y1="0" y2="90" stroke="var(--muted-foreground)" vectorEffect="non-scaling-stroke" />}
        </svg>
      </div>
      <div className="row between dm-muted"><small>{dayText(smooth[0]!.day)}</small><small>{dayText(smooth[smooth.length - 1]!.day)}</small></div>
    </div>
  );
}

export function Meter({ label, used, total, currency, note }: { label: string; used: number; total: number | null; currency: string; note?: string }) {
  const share = total ? Math.min(1, used / total) : 0;
  return (
    <div>
      <h3>{label}</h3>
      <p><span className="figure">{money(used, currency)}</span> <span className="dm-muted">{total !== null ? `of ${money(total, currency)}` : 'no limit set'}</span></p>
      {total !== null && <div className="meter" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)}><div style={{ width: `${share * 100}%` }} /></div>}
      {note && <small className="dm-muted">{note}</small>}
    </div>
  );
}

export function DecisionTable({ items, currency, onOpen }: { items: EntityDecision[]; currency: string; onOpen: (d: EntityDecision) => void }) {
  return (
    <div className="table">
      <table>
        <thead><tr><th>Name</th><th>Decision</th><th className="num">Spend this period</th><th className="num">ROAS, 90 days</th><th className="num">ROAS, last 14</th><th>Next action</th></tr></thead>
        <tbody>
          {items.map(d => (
            <tr key={d.id}>
              <td><button type="button" className="link" onClick={() => onOpen(d)}>{d.name}</button></td>
              <td><StateBadge state={d.state} /></td>
              <td className="num">{money(d.period.spend, currency)}</td>
              <td className="num">{ratio(d.cumulative.roas)}</td>
              <td className="num">{ratio(d.recent.roas)}</td>
              <td style={{ minWidth: '16rem' }}>{d.explanation.nextAction}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function NumberField({ label, hint, error, value, onChange, scale = 1, suffix }: { label: string; hint?: string; error?: string | undefined; value: number | null; onChange: (v: number | null) => void; scale?: number; suffix?: string }) {
  const id = useId();
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? (value === null ? '' : String(Math.round(value * scale * 1e6) / 1e6));
  return (
    <label className="field" htmlFor={id}>
      <span>{label}{suffix ? ` (${suffix})` : ''}</span>
      <input
        id={id}
        inputMode="decimal"
        value={shown}
        aria-invalid={Boolean(error)}
        onChange={e => {
          const raw = e.target.value;
          setText(raw);
          const clean = raw.replace(/[$,%\s]/g, '');
          onChange(clean === '' ? null : Number(clean) / scale);
        }}
        onBlur={() => setText(null)}
      />
      {error ? <small className="err">{error}</small> : hint ? <small>{hint}</small> : null}
    </label>
  );
}

export function SelectField({ label, hint, error, value, options, onChange, optional }: { label: string; hint?: string; error?: string | undefined; value: string | null; options: { value: string; label: string }[]; onChange: (v: string | null) => void; optional?: string }) {
  const id = useId();
  return (
    <label className="field" htmlFor={id}>
      <span>{label}</span>
      <select id={id} value={value ?? ''} aria-invalid={Boolean(error)} onChange={e => onChange(e.target.value || null)}>
        <option value="">{optional ?? 'Choose…'}</option>
        {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      {error ? <small className="err">{error}</small> : hint ? <small>{hint}</small> : null}
    </label>
  );
}

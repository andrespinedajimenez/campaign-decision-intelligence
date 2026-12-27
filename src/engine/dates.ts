const DAY = 86_400_000;

export const toIndex = (day: string): number => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY);
export const fromIndex = (i: number): string => new Date(i * DAY).toISOString().slice(0, 10);
export const addDays = (day: string, n: number): string => fromIndex(toIndex(day) + n);
export const daysBetween = (a: string, b: string): number => toIndex(b) - toIndex(a);
/** 0 = Sunday. */
export const weekday = (index: number): number => (((index + 4) % 7) + 7) % 7;
export const isDay = (s: unknown): s is string =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

export function todayIn(timeZone: string, now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export function resolvePeriod(
  period: { type: 'month' | 'quarter' | 'custom'; start: string | null; end: string | null },
  today: string
): { start: string; end: string } {
  if (period.type === 'custom') {
    if (!period.start || !period.end) throw new Error('A custom period needs a start and an end date.');
    return { start: period.start, end: period.end };
  }
  const [y, m] = today.split('-').map(Number) as [number, number];
  const first = period.type === 'month' ? m : Math.floor((m - 1) / 3) * 3 + 1;
  const length = period.type === 'month' ? 1 : 3;
  const iso = (year: number, month: number, day: number) => new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
  return { start: iso(y, first, 1), end: iso(y, first + length, 0) };
}

/** US peak shopping weeks (Black Friday to Cyber Week), when daily levels break their own pattern. */
export function touchesPeakSeason(from: string, to: string): boolean {
  for (let i = toIndex(from); i <= toIndex(to); i++) {
    const md = fromIndex(i).slice(5);
    if (md >= '11-20' && md <= '12-03') return true;
  }
  return false;
}

export const readable = (day: string): string =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

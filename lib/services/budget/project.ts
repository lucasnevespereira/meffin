import { MonthKey, fromKey, occurrenceDate, dayOfMonth, monthKeyFromDateString } from './keys';
import { RepeatType, canonicalEndDate, repeatTypeOf } from './schedule';

/**
 * Pure projection. No database, no session, no clock — everything it needs is an
 * argument, which is what makes the awkward parts (day 31 in February, inclusive end
 * bounds, annual renewals) cheap to test.
 */

export type Cadence = 'monthly' | 'annual';

/**
 * The most recent *live* occurrence of a series. It defines what the future looks like.
 *
 * `monthKey` is the template row's own month. `lastOccupied` is the newest month the
 * series has a row for at all, voided ones included — projection resumes after that, so
 * deleting an occurrence leaves a permanent gap instead of being refilled, and gaps left
 * behind by earlier deletions are never retroactively populated.
 */
export type SeriesHead = {
  seriesId: string;
  monthKey: MonthKey;
  lastOccupied: MonthKey;
  endMonth: MonthKey | null;
  cadence: Cadence;
  id: string;
  userId: string;
  createdBy: string;
  categoryId: string;
  description: string;
  amount: number;
  date: string;
  isPrivate: boolean;
  repeatType: RepeatType;
  endDate: string | null;
};

export type Entry = {
  id: string;
  source: 'actual' | 'projected';
  seriesId: string | null;
  monthKey: MonthKey;
  userId: string;
  createdBy: string;
  categoryId: string;
  description: string;
  amount: number;
  date: string;
  isFixed: boolean;
  isPrivate: boolean;
  repeatType: RepeatType;
  endDate: string | null;
};

export const occupiedKey = (seriesId: string, key: MonthKey) => `${seriesId}:${key}`;

/** Ids for months with no row behind them. Underscores, not colons: expo-router
 *  gives `:` special meaning inside path templates. */
export const projectedId = (seriesId: string, key: MonthKey) => `p_${seriesId}_${key}`;

export function isProjectedId(id: string): boolean {
  return id.startsWith('p_');
}

export function isActive(head: SeriesHead, key: MonthKey): boolean {
  if (key < head.monthKey) return false;
  if (head.endMonth !== null && key > head.endMonth) return false;
  if (head.cadence === 'annual') {
    return fromKey(key).month === fromKey(head.monthKey).month;
  }
  return true;
}

/**
 * Months a series covers after its newest row, up to `through`, that have no row yet.
 *
 * Starting after `lastOccupied` rather than the head means a deleted occurrence stays
 * deleted and an old gap is never filled in. `occupied` holds every stored
 * `(seriesId, monthKey)`, voided ones included.
 */
export function pendingMonths(head: SeriesHead, from: MonthKey, through: MonthKey, occupied: Set<string>): MonthKey[] {
  const start = Math.max(from, head.lastOccupied + 1);
  const last = head.endMonth === null ? through : Math.min(through, head.endMonth);
  const months: MonthKey[] = [];
  for (let key = start; key <= last; key++) {
    if (isActive(head, key) && !occupied.has(occupiedKey(head.seriesId, key))) months.push(key);
  }
  return months;
}

/** Forecast entries for the months between `from` and `to` that have no stored row. */
export function projectSeries(
  heads: SeriesHead[],
  from: MonthKey,
  to: MonthKey,
  occupied: Set<string>
): Entry[] {
  const entries: Entry[] = [];

  for (const head of heads) {
    for (const key of pendingMonths(head, from, to, occupied)) {
      entries.push({
        id: projectedId(head.seriesId, key),
        source: 'projected',
        seriesId: head.seriesId,
        monthKey: key,
        userId: head.userId,
        createdBy: head.createdBy,
        categoryId: head.categoryId,
        description: head.description,
        amount: head.amount,
        date: occurrenceDate(key, dayOfMonth(head.date)),
        isFixed: true,
        isPrivate: head.isPrivate,
        repeatType: head.repeatType,
        endDate: head.endDate,
      });
    }
  }

  return entries;
}

/**
 * How far ahead a series is stored. Monthly series are stored through the current month.
 * Annual series are stored through their next renewal, so the annual list always holds a
 * real row for it: editing that row changes the coming renewal and leaves paid years alone.
 */
/** The first occurrence on or after `today` (`YYYY-MM-DD`), or null once the series has ended. */
export function nextOccurrence(head: SeriesHead, today: string): string | null {
  const day = dayOfMonth(head.date);
  const start = Math.max(head.monthKey, monthKeyFromDateString(today));
  // 13 months: this month's occurrence may already be past, and an annual one is a year off.
  for (let key = start; key <= start + 12; key++) {
    if (!isActive(head, key)) continue;
    const date = occurrenceDate(key, day).slice(0, 10);
    if (date >= today) return date;
  }
  return null;
}

export function storedThrough(head: SeriesHead, current: MonthKey): MonthKey {
  return head.cadence === 'annual' ? current + 11 : current;
}

export function cadenceOf(repeatType: string | null): Cadence {
  return repeatType === 'annual' ? 'annual' : 'monthly';
}

/** Rows are only recurring if they carry a series. `isFixed` is not a reliable
 *  discriminator: it has no constraint and legacy rows disagree with it. */
export function toSeriesHead(row: {
  id: string;
  userId: string;
  createdBy: string;
  categoryId: string;
  description: string;
  amount: string | number;
  date: string;
  isPrivate: boolean | null;
  repeatType: string | null;
  endDate: string | null;
  monthKey: number;
  seriesId: string | null;
  endMonth: number | null;
}, lastOccupied?: number): SeriesHead | null {
  if (!row.seriesId) return null;
  const monthKey = row.monthKey ?? monthKeyFromDateString(row.date);
  const repeatType = repeatTypeOf(row.repeatType);
  return {
    seriesId: row.seriesId,
    monthKey,
    lastOccupied: lastOccupied ?? monthKey,
    endMonth: row.endMonth,
    cadence: cadenceOf(row.repeatType),
    id: row.id,
    userId: row.userId,
    createdBy: row.createdBy,
    categoryId: row.categoryId,
    description: row.description,
    amount: Number(row.amount),
    date: row.date,
    isPrivate: row.isPrivate ?? false,
    repeatType,
    endDate: canonicalEndDate(
      row.endMonth,
      repeatType,
      row.date,
      row.endDate
    ),
  };
}

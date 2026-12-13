import {
  MonthKey,
  clampDay,
  oldestLocalMonthKey,
  dayOfMonth,
  fromKey,
  monthKey,
  monthKeyFromDateString,
  occurrenceDate,
} from './keys';

export type RepeatType =
  | 'once'
  | 'forever'
  | '3months'
  | '4months'
  | '6months'
  | '12months'
  | 'until'
  | 'annual';

/** Converts legacy database values into the supported recurrence model. */
export function repeatTypeOf(value: string | null | undefined): RepeatType {
  switch (value) {
    case 'once':
    case 'forever':
    case '3months':
    case '4months':
    case '6months':
    case '12months':
    case 'until':
    case 'annual':
      return value;
    default:
      return 'forever';
  }
}

const FIXED_DURATION_MONTHS: Partial<Record<RepeatType, number>> = {
  '3months': 3,
  '4months': 4,
  '6months': 6,
  '12months': 12,
};

export function fixedDurationMonths(repeatType: RepeatType): number | null {
  return FIXED_DURATION_MONTHS[repeatType] ?? null;
}

/**
 * Fixed durations count occurrences, including the starting month.
 *
 * A three-month series beginning in July therefore ends in September:
 * July (1), August (2), September (3).
 */
export function fixedDurationEndMonth(
  startMonth: MonthKey,
  repeatType: RepeatType
): MonthKey | null {
  const duration = fixedDurationMonths(repeatType);
  return duration === null ? null : startMonth + duration - 1;
}

/** Form helper that keeps day 31 inside the final month. */
export function fixedDurationEndDate(start: Date, repeatType: RepeatType): Date | null {
  const endMonth = fixedDurationEndMonth(
    monthKey(start.getFullYear(), start.getMonth()),
    repeatType
  );
  if (endMonth === null) return null;

  const { year, month } = fromKey(endMonth);
  return new Date(
    year,
    month,
    clampDay(start.getDate(), year, month),
    12,
    0,
    0,
    0
  );
}

type ExistingSchedule = {
  seriesId: string | null;
  monthKey: MonthKey;
  repeatType: string | null;
  endMonth: MonthKey | null;
};

/**
 * Resolves the occurrence month accepted by the update API.
 *
 * A monthly occurrence can't move: another occurrence may already occupy the target
 * month. An annual one can change month within its own year, which moves the renewal
 * month for the years after it. Each year holds at most one renewal, so that never
 * collides.
 */
export function resolveOccurrenceMonth(
  existing: ExistingSchedule | null,
  submittedMonth: MonthKey,
  nextRepeatType: RepeatType,
  currentMonth: MonthKey = oldestLocalMonthKey()
): MonthKey {
  if (existing?.seriesId) {
    const remainsAnnual =
      existing.repeatType === 'annual' && nextRepeatType === 'annual';
    return remainsAnnual
      ? monthKey(fromKey(existing.monthKey).year, fromKey(submittedMonth).month)
      : existing.monthKey;
  }

  return nextRepeatType === 'once' || nextRepeatType === 'annual'
    ? submittedMonth
    : Math.max(submittedMonth, currentMonth);
}

/**
 * Resolves the inclusive final month for a create or edit.
 *
 * Editing an unchanged fixed-duration series keeps its existing bound. Otherwise a simple
 * amount edit in the current month would restart "for 6 months" and extend it repeatedly.
 */
export function resolveEndMonth(
  existing: ExistingSchedule | null,
  occurrenceMonth: MonthKey,
  nextRepeatType: RepeatType,
  submittedEndDate: string | null
): MonthKey | null {
  if (nextRepeatType === 'once') {
    return existing?.seriesId ? existing.monthKey : null;
  }

  if (nextRepeatType === 'forever') {
    return null;
  }

  if (nextRepeatType === 'annual') {
    // The form can't express a stopped annual series, so an edit keeps its bound.
    return existing?.seriesId && existing.repeatType === 'annual' ? existing.endMonth : null;
  }

  const fixedEnd = fixedDurationEndMonth(occurrenceMonth, nextRepeatType);
  if (fixedEnd !== null) {
    if (
      existing?.seriesId &&
      existing.repeatType === nextRepeatType &&
      existing.endMonth !== null
    ) {
      return existing.endMonth;
    }
    return fixedEnd;
  }

  return submittedEndDate ? monthKeyFromDateString(submittedEndDate) : null;
}

/** Normalizes the stored end date to the authoritative end month. */
export function canonicalEndDate(
  endMonth: MonthKey | null,
  repeatType: RepeatType,
  occurrence: string,
  submittedEndDate: string | null
): string | null {
  if (endMonth === null || repeatType === 'once') return null;

  const preferredDay =
    repeatType === 'until' && submittedEndDate
      ? dayOfMonth(submittedEndDate)
      : dayOfMonth(occurrence);

  return occurrenceDate(endMonth, preferredDay);
}

/**
 * Where a new transaction lands and when its series ends, shared by the form's API and the
 * AI connector so both create the same rows. `date` and `endDate` are ISO timestamps.
 */
export function planNewTransaction(input: {
  date: string;
  repeatType: RepeatType;
  endDate: string | null;
}): { error: string } | { date: string; endMonth: MonthKey | null; endDate: string | null; isSeries: boolean } {
  const { repeatType } = input;
  // A monthly series backdated to last year would otherwise project into every month
  // since, rewriting months the user already reconciled. Annual keeps its date: the
  // renewal month is the whole point, and annuals never materialize.
  const requestedKey = monthKeyFromDateString(input.date);
  const startKey = resolveOccurrenceMonth(null, requestedKey, repeatType);
  const date = startKey === requestedKey ? input.date : occurrenceDate(startKey, dayOfMonth(input.date));

  const endMonth = resolveEndMonth(null, startKey, repeatType, input.endDate);
  if (repeatType === 'until' && endMonth === null) return { error: 'End date is required' };
  if (endMonth !== null && endMonth < startKey) return { error: 'End date cannot be before the first occurrence' };

  return {
    date,
    endMonth,
    endDate: canonicalEndDate(endMonth, repeatType, date, input.endDate),
    // `repeatType` is the discriminator, not `isFixed`: the latter has no constraint and
    // legacy rows disagree with it.
    isSeries: repeatType !== 'once',
  };
}

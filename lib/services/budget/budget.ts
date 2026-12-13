import { db } from '@/lib/db';
import { transactions, categories, users } from '@/lib/db/schema';
import { eq, and, or, gte, lte, desc, ilike, inArray, isNotNull, isNull, count, sum } from 'drizzle-orm';
import { DEFAULT_CATEGORIES } from '@/lib/default-categories';
import { Category } from '@/types';
import { MonthKey, monthKey, currentMonthKey, newestLocalMonthKey, occurrenceDate, dayOfMonth } from './keys';
import {
  Entry,
  SeriesHead,
  pendingMonths,
  projectSeries,
  occupiedKey,
  storedThrough,
  toSeriesHead,
} from './project';
import { canonicalEndDate, repeatTypeOf } from './schedule';

/**
 * The only place that reads transaction rows for display.
 *
 * Everything that used to be duplicated across the dashboard, history and transactions
 * routes lives here now — partner resolution, the private-transaction filter, the
 * category lookup, and the choice between a stored row and a projected one. Routes get
 * finished entries and never touch the table.
 */

export type MonthPoint = {
  month: number;
  year: number;
  income: number;
  expenses: number;
  balance: number;
};

export type CategorySummary = {
  categoryId: string;
  category: Category;
  total: number;
  transactionCount: number;
};

export type MonthView = {
  balance: { balance: number; income: number; expenses: number };
  categoryBreakdown: CategorySummary[];
  month: number;
  year: number;
};

export type Viewer = {
  userId: string;
  userIds: string[];
};

export async function resolveViewer(viewerId: string): Promise<Viewer | null> {
  const [user] = await db
    .select({ id: users.id, partnerId: users.partnerId })
    .from(users)
    .where(eq(users.id, viewerId))
    .limit(1);

  if (!user) return null;
  return {
    userId: viewerId,
    userIds: user.partnerId ? [viewerId, user.partnerId] : [viewerId],
  };
}

/**
 * A partner's private transactions are excluded outright, not masked. The amount is the
 * sensitive part of a budget entry, so each partner's totals legitimately differ.
 */
const isVisibleTo = (viewerId: string) => (row: { isPrivate: boolean | null; createdBy: string }) =>
  !(row.isPrivate && row.createdBy !== viewerId);

/** isVisibleTo, in SQL, for queries whose limit or totals must count only visible rows. */
const visibleInSql = (viewerId: string) =>
  or(isNull(transactions.isPrivate), eq(transactions.isPrivate, false), eq(transactions.createdBy, viewerId));

/**
 * Every category the household can see: its own, plus any its transactions point at. The
 * second half matters after partners unlink: a transaction filed under the ex-partner's
 * category would otherwise lose its category and drop out of every total.
 */
export async function getCategoryLookup(userIds: string[]): Promise<Record<string, Category>> {
  const referenced = db
    .selectDistinct({ id: transactions.categoryId })
    .from(transactions)
    .where(inArray(transactions.userId, userIds));

  const custom = await db
    .select()
    .from(categories)
    .where(or(inArray(categories.userId, userIds), inArray(categories.id, referenced)));

  const lookup: Record<string, Category> = {};

  for (const cat of DEFAULT_CATEGORIES) {
    lookup[cat.id] = {
      id: cat.id,
      name: cat.name, // i18n key
      type: cat.type,
      color: cat.color,
      isCustom: false,
      userId: null,
      createdAt: undefined,
      archivedAt: null,
    };
  }

  for (const cat of custom) {
    lookup[cat.id] = {
      id: cat.id,
      name: cat.name,
      type: cat.type,
      color: cat.color,
      isCustom: true,
      userId: cat.userId,
      createdAt: cat.createdAt,
      archivedAt: cat.archivedAt,
    };
  }

  return lookup;
}

/** Routes render `createdBy` as `{ id, name }`; the column only holds the id. */
export async function getCreators(userIds: string[]): Promise<Record<string, { id: string; name: string }>> {
  const rows = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, userIds));

  return Object.fromEntries(rows.map(row => [row.id, row]));
}

async function loadHeads(
  userIds: string[],
  lastOccupied: Map<string, number>
): Promise<SeriesHead[]> {
  // One row per series: the latest occurrence that hasn't been deleted. Its amount,
  // description and day are what carry into future months, so editing this month's rent
  // updates the forecast while past months keep the amounts actually charged.
  //
  // Voided rows are excluded on purpose. Delete every occurrence of a series and it has no
  // live row left, so nothing projects.
  const rows = await db
    .selectDistinctOn([transactions.seriesId])
    .from(transactions)
    .where(and(
      inArray(transactions.userId, userIds),
      isNotNull(transactions.seriesId),
      eq(transactions.voided, false)
    ))
    .orderBy(transactions.seriesId, desc(transactions.monthKey));

  return rows
    .map(row => toSeriesHead(row, lastOccupied.get(row.seriesId as string)))
    .filter((head): head is SeriesHead => head !== null);
}

/**
 * Writes the rows each series owes, up to `storedThrough`.
 *
 * Running this on read replaces the old monthly cron: a missed run can't leave a
 * permanent hole. Idempotent: the partial unique index on (series_id, month_key) turns a
 * concurrent double-write into a no-op.
 */
async function materialize(heads: SeriesHead[], occupied: Set<string>, current: MonthKey): Promise<MonthKey[][]> {
  const written: MonthKey[][] = [];
  const rows = heads.flatMap(head => {
    const months = pendingMonths(head, head.lastOccupied + 1, storedThrough(head, current), occupied);
    written.push(months);
    return months.map(key => ({
      id: crypto.randomUUID(),
      userId: head.userId,
      createdBy: head.createdBy,
      categoryId: head.categoryId,
      description: head.description,
      amount: head.amount.toString(),
      date: occurrenceDate(key, dayOfMonth(head.date)),
      isFixed: true,
      isPrivate: head.isPrivate,
      repeatType: head.repeatType,
      endDate: head.endDate,
      seriesId: head.seriesId,
      endMonth: head.endMonth,
      voided: false,
    }));
  });

  if (rows.length > 0) {
    await db.insert(transactions).values(rows).onConflictDoNothing();
  }
  return written;
}

type EntryOptions = {
  /** Skips the materialization write. Used by read-only callers like the MCP tools. */
  readOnly?: boolean;
};

/** Every series visible to the viewer's household, with its stored rows brought up to date. */
async function loadSeries(viewer: Viewer, options: EntryOptions) {
  // Series rows outside any requested window still matter: they tell us which months are
  // already spoken for, so materialization and projection don't duplicate them.
  const seriesRows = await db
    .select({ seriesId: transactions.seriesId, monthKey: transactions.monthKey })
    .from(transactions)
    .where(and(inArray(transactions.userId, viewer.userIds), isNotNull(transactions.seriesId)));

  const occupied = new Set<string>();
  const lastOccupied = new Map<string, number>();
  const occupy = (seriesId: string, key: MonthKey) => {
    occupied.add(occupiedKey(seriesId, key));
    lastOccupied.set(seriesId, Math.max(lastOccupied.get(seriesId) ?? key, key));
  };
  for (const row of seriesRows) occupy(row.seriesId as string, row.monthKey);

  let heads = await loadHeads(viewer.userIds, lastOccupied);
  if (options.readOnly) return { heads, occupied };

  // The user's own current month must be backed by real rows, or it renders as planned and
  // can't be edited. ponytail: for up to 14h before a month starts in UTC, it materializes
  // early for everyone, so a same-day edit to the old month won't carry into it.
  const written = await materialize(heads, occupied, newestLocalMonthKey());
  if (written.some(months => months.length > 0)) {
    heads.forEach((head, i) => written[i].forEach(key => occupy(head.seriesId, key)));
    // A new row may be the new head. Reload rather than guess its id: a concurrent request
    // can win the insert with a different one.
    heads = await loadHeads(viewer.userIds, lastOccupied);
  }
  return { heads, occupied };
}

/**
 * Annual series that are still renewing, one entry each: their next renewal. Editing it
 * changes that renewal and the ones after, while years already paid keep their amount.
 */
export async function getAnnualSeries(viewer: Viewer): Promise<Entry[]> {
  const { heads } = await loadSeries(viewer, {});
  return heads
    .filter(head => head.cadence === 'annual' && head.endMonth === null)
    .map(head => ({
      id: head.id,
      source: 'actual' as const,
      seriesId: head.seriesId,
      monthKey: head.monthKey,
      userId: head.userId,
      createdBy: head.createdBy,
      categoryId: head.categoryId,
      description: head.description,
      amount: head.amount,
      date: head.date,
      isFixed: true,
      isPrivate: head.isPrivate,
      repeatType: head.repeatType,
      endDate: head.endDate,
    }))
    .filter(isVisibleTo(viewer.userId))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Monthly and annual series still running, as their newest occurrence. */
export async function getRecurringSeries(viewer: Viewer, options: EntryOptions = {}): Promise<SeriesHead[]> {
  const { heads } = await loadSeries(viewer, options);
  const current = currentMonthKey();
  return heads
    .filter(head => head.endMonth === null || head.endMonth >= current)
    .filter(isVisibleTo(viewer.userId))
    .sort((a, b) => b.amount - a.amount);
}

function storedEntry(row: typeof transactions.$inferSelect): Entry {
  // Only rows in a series recur, whatever a legacy repeat_type says.
  const repeatType = row.seriesId ? repeatTypeOf(row.repeatType) : 'once';
  return {
    id: row.id,
    source: 'actual',
    seriesId: row.seriesId,
    monthKey: row.monthKey,
    userId: row.userId,
    createdBy: row.createdBy,
    categoryId: row.categoryId,
    description: row.description,
    amount: Number(row.amount),
    date: row.date,
    isFixed: row.seriesId !== null,
    isPrivate: row.isPrivate ?? false,
    repeatType,
    endDate: canonicalEndDate(row.endMonth, repeatType, row.date, row.endDate),
  };
}

export type SearchFilters = {
  /** Matched against the description, or as an exact amount when it reads as a number. */
  query?: string;
  /** Inclusive calendar days, `YYYY-MM-DD`. */
  from?: string;
  to?: string;
  minAmount?: number;
  maxAmount?: number;
  categoryId?: string;
  limit?: number;
};

/** `12.50` or `12,50`, the way people type amounts in English and French. */
const AMOUNT = /^\d+(?:[.,]\d{1,2})?$/;
const escapeLike = (value: string) => value.replace(/[\\%_]/g, '\\$&');

/**
 * Stored transactions matching the filters, newest first. Forecast months are not
 * searched: a search answers "what did I record", and forecasts aren't records.
 */
export type SearchResult = {
  /** The newest matches, at most `limit`. */
  entries: Entry[];
  /** Every match, not just the ones returned. */
  count: number;
  truncated: boolean;
  /** Sums over every match, so "how much on Netflix, ever" is exact past the limit. */
  totals: { income: number; expense: number };
};

export async function searchEntries(
  viewer: Viewer,
  filters: SearchFilters,
  options: EntryOptions = {}
): Promise<SearchResult> {
  // Brings recurring rows up to date first, so this month's rent is findable.
  await loadSeries(viewer, options);

  const limit = Math.min(Math.max(filters.limit ?? 100, 1), 200);
  const query = filters.query?.trim();
  const amount = query && AMOUNT.test(query) ? Number(query.replace(',', '.')).toFixed(2) : null;

  const where = and(
    inArray(transactions.userId, viewer.userIds),
    eq(transactions.voided, false),
    visibleInSql(viewer.userId),
    query
      ? or(
          ilike(transactions.description, `%${escapeLike(query)}%`),
          amount ? eq(transactions.amount, amount) : undefined
        )
      : undefined,
    filters.from ? gte(transactions.date, `${filters.from} 00:00:00`) : undefined,
    filters.to ? lte(transactions.date, `${filters.to} 23:59:59`) : undefined,
    filters.minAmount !== undefined ? gte(transactions.amount, filters.minAmount.toFixed(2)) : undefined,
    filters.maxAmount !== undefined ? lte(transactions.amount, filters.maxAmount.toFixed(2)) : undefined,
    filters.categoryId ? eq(transactions.categoryId, filters.categoryId) : undefined
  );

  const [rows, byCategory, lookup] = await Promise.all([
    db.select().from(transactions).where(where)
      .orderBy(desc(transactions.date), desc(transactions.createdAt))
      .limit(limit),
    // Grouped by category, not type: default categories live in code, not in the table.
    db.select({ categoryId: transactions.categoryId, count: count(), sum: sum(transactions.amount) })
      .from(transactions).where(where).groupBy(transactions.categoryId),
    getCategoryLookup(viewer.userIds),
  ]);

  const totals = { income: 0, expense: 0 };
  let matches = 0;
  for (const group of byCategory) {
    matches += group.count;
    totals[lookup[group.categoryId]?.type === 'income' ? 'income' : 'expense'] += Number(group.sum ?? 0);
  }
  return { entries: rows.map(storedEntry), count: matches, truncated: matches > rows.length, totals };
}

const DAY_MS = 86_400_000;

/**
 * For each candidate, a recorded transaction with the same amount within 3 days, or null.
 * Catches a payment entered twice: once by hand, once from a bank statement. Rows the
 * viewer can't see don't count, or the answer would reveal a partner's private spending.
 */
export async function findSimilarEntries(
  viewer: Viewer,
  candidates: { amount: number; date: string }[],
  options: EntryOptions = {}
): Promise<(Entry | null)[]> {
  if (candidates.length === 0) return [];
  // This month's recurring rows must exist to be found.
  await loadSeries(viewer, options);

  const days = candidates.map(candidate => Date.parse(candidate.date.slice(0, 10)));
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const rows = await db.select().from(transactions).where(and(
    inArray(transactions.userId, viewer.userIds),
    eq(transactions.voided, false),
    visibleInSql(viewer.userId),
    inArray(transactions.amount, [...new Set(candidates.map(candidate => candidate.amount.toFixed(2)))]),
    gte(transactions.date, `${day(Math.min(...days) - 3 * DAY_MS)} 00:00:00`),
    lte(transactions.date, `${day(Math.max(...days) + 3 * DAY_MS)} 23:59:59`)
  ));

  return candidates.map((candidate, i) => {
    const match = rows.find(row =>
      Number(row.amount) === Number(candidate.amount.toFixed(2)) &&
      Math.abs(Date.parse(row.date.slice(0, 10)) - days[i]) <= 3 * DAY_MS
    );
    return match ? storedEntry(match) : null;
  });
}

/**
 * Every entry visible to `viewer` between two months, stored and projected.
 *
 * The query count doesn't grow with the range, so a two-year trends chart costs about the
 * same as a single month.
 */
export async function getEntries(
  viewer: Viewer,
  from: MonthKey,
  to: MonthKey,
  options: EntryOptions = {}
): Promise<Entry[]> {
  const { heads, occupied } = await loadSeries(viewer, options);

  const stored = await db
    .select()
    .from(transactions)
    .where(
      and(
        inArray(transactions.userId, viewer.userIds),
        gte(transactions.monthKey, from),
        lte(transactions.monthKey, to),
        eq(transactions.voided, false)
      )
    );

  const visible = isVisibleTo(viewer.userId);
  const actual = stored.filter(visible).map(storedEntry);
  const projected = projectSeries(heads, from, to, occupied).filter(visible);

  return [...actual, ...projected].sort((a, b) => b.date.localeCompare(a.date));
}

export async function getRange(viewer: Viewer, from: MonthKey, to: MonthKey, options: EntryOptions = {}): Promise<MonthPoint[]> {
  const [entries, lookup] = await Promise.all([
    getEntries(viewer, from, to, options),
    getCategoryLookup(viewer.userIds),
  ]);

  const buckets: MonthPoint[] = [];
  const indexByKey = new Map<MonthKey, number>();
  for (let key = from; key <= to; key++) {
    const year = Math.floor(key / 12);
    buckets.push({ month: key % 12, year, income: 0, expenses: 0, balance: 0 });
    indexByKey.set(key, buckets.length - 1);
  }

  for (const entry of entries) {
    const index = indexByKey.get(entry.monthKey);
    if (index === undefined) continue;
    const type = lookup[entry.categoryId]?.type;
    if (type === 'income') buckets[index].income += entry.amount;
    else if (type === 'expense') buckets[index].expenses += entry.amount;
  }

  for (const bucket of buckets) bucket.balance = bucket.income - bucket.expenses;
  return buckets;
}

export async function getMonth(viewer: Viewer, year: number, month: number, options: EntryOptions = {}): Promise<MonthView> {
  const key = monthKey(year, month);
  const [entries, lookup] = await Promise.all([
    getEntries(viewer, key, key, options),
    getCategoryLookup(viewer.userIds),
  ]);

  let income = 0;
  let expenses = 0;
  const totals = new Map<string, CategorySummary>();

  for (const entry of entries) {
    const category = lookup[entry.categoryId];
    if (!category) continue;

    if (category.type === 'income') income += entry.amount;
    else if (category.type === 'expense') expenses += entry.amount;

    const summary = totals.get(entry.categoryId) ?? {
      categoryId: entry.categoryId,
      category,
      total: 0,
      transactionCount: 0,
    };
    summary.total += entry.amount;
    summary.transactionCount += 1;
    totals.set(entry.categoryId, summary);
  }

  const categoryBreakdown = Array.from(totals.values())
    .filter(summary => summary.category.type === 'expense')
    .sort((a, b) => b.total - a.total);

  return {
    balance: { balance: income - expenses, income, expenses },
    categoryBreakdown,
    month,
    year,
  };
}

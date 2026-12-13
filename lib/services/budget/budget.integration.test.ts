import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { and, asc, eq, sql } from 'drizzle-orm';
import { transactions, users } from '@/lib/db/schema';
import { currentMonthKey, fromKey, occurrenceDate } from './keys';

const session = vi.hoisted(() => ({ userId: '' }));
vi.mock('@/lib/auth', () => ({
  auth: { api: { getSession: async () => ({ user: { id: session.userId } }) } },
}));

describe.skipIf(!process.env.MEFFIN_INTEGRATION_DATABASE_URL)('budget with PostgreSQL', () => {
  let database: typeof import('@/lib/db').db;
  let budget: typeof import('./budget');
  let deleteRoute: typeof import('@/app/api/transactions/[id]/route').DELETE;
  const userId = crypto.randomUUID();
  // Mid-month noon, so the timezone window in newestLocalMonthKey can't shift it.
  const current = currentMonthKey();

  const rowsOf = (seriesId: string) => database.select().from(transactions)
    .where(eq(transactions.seriesId, seriesId)).orderBy(asc(transactions.monthKey));

  beforeAll(async () => {
    const url = process.env.MEFFIN_INTEGRATION_DATABASE_URL;
    if (!url || !['localhost', '127.0.0.1'].includes(new URL(url).hostname)) {
      throw new Error('The integration test requires a local PostgreSQL URL');
    }
    process.env.DATABASE_URL = url;
    database = (await import('@/lib/db')).db;
    budget = await import('./budget');
    deleteRoute = (await import('@/app/api/transactions/[id]/route')).DELETE;
    session.userId = userId;
    await database.insert(users).values({ id: userId, name: 'Budget test', email: `${userId}@example.invalid` });
  });

  afterAll(async () => {
    if (!database) return;
    await database.delete(transactions).where(eq(transactions.userId, userId));
    await database.delete(users).where(eq(users.id, userId));
  });

  const viewer = () => ({ userId, userIds: [userId] });

  const insert = (values: Partial<typeof transactions.$inferInsert> & { monthKey: number }) => {
    const id = crypto.randomUUID();
    const { monthKey, ...rest } = values;
    return database.insert(transactions).values({
      id,
      userId,
      createdBy: userId,
      categoryId: 'default_insurance',
      description: 'Insurance',
      amount: '500',
      date: occurrenceDate(monthKey, 15),
      repeatType: 'once',
      ...rest,
    }).returning().then(([row]) => row);
  };

  it('stores an annual series one renewal ahead and keeps paid years when the price changes', async () => {
    const start = current - 13; // last year's renewal month, one month before this one
    const first = await insert({ monthKey: start, repeatType: 'annual', isFixed: true });
    await database.update(transactions).set({ seriesId: first.id }).where(eq(transactions.id, first.id));

    const [next] = await budget.getAnnualSeries(viewer());
    expect(next.monthKey).toBe(current + 11);
    expect((await rowsOf(first.id)).map(row => row.monthKey)).toEqual([start, current - 1, current + 11]);

    // Raising the price edits the next renewal only.
    await database.update(transactions).set({ amount: '600' }).where(eq(transactions.id, next.id));
    const paid = await budget.getMonth(viewer(), fromKey(current - 1).year, fromKey(current - 1).month);
    const coming = await budget.getMonth(viewer(), fromKey(current + 11).year, fromKey(current + 11).month);
    const later = await budget.getEntries(viewer(), current + 23, current + 23);
    expect(paid.balance.expenses).toBe(500);
    expect(coming.balance.expenses).toBe(600);
    expect(later.map(entry => [entry.amount, entry.source])).toEqual([[600, 'projected']]);

    // Deleting it from the annual list stops renewing but keeps every paid year.
    session.userId = userId;
    const response = await deleteRoute(
      new NextRequest(`http://localhost/api/transactions/${next.id}`, { method: 'DELETE' }),
      { params: Promise.resolve({ id: next.id }) },
    );
    expect(response.status).toBe(200);
    const rows = await rowsOf(first.id);
    expect(rows.map(row => [row.monthKey, row.voided, row.repeatType])).toEqual([
      [start, false, 'annual'],
      [current - 1, false, 'annual'],
      [current + 11, true, 'annual'],
    ]);
    expect(await budget.getAnnualSeries(viewer())).toEqual([]);
    expect(await budget.getEntries(viewer(), current + 11, current + 35)).toEqual([]);
  });

  it('hides old cron rows everywhere once migrated, so the dashboard and Trends agree', async () => {
    const month = current - 2;
    await insert({ monthKey: month, description: 'Rent (Monthly Budget)', amount: '900', categoryId: 'default_housing' });
    await insert({ monthKey: month, description: 'Groceries', amount: '120', categoryId: 'default_groceries' });

    await database.execute(sql.raw(
      readFileSync('lib/db/migrations/0010_void_legacy_generated_rows.sql', 'utf8')
    ));

    const { year, month: index } = fromKey(month);
    const view = await budget.getMonth(viewer(), year, index);
    const [point] = await budget.getRange(viewer(), month, month);
    const listed = await budget.getEntries(viewer(), month, month);

    expect(view.balance.expenses).toBe(120);
    expect(point.expenses).toBe(view.balance.expenses);
    expect(listed.map(entry => entry.description)).toEqual(['Groceries']);
    const [legacy] = await database.select().from(transactions)
      .where(and(eq(transactions.userId, userId), eq(transactions.description, 'Rent (Monthly Budget)')));
    expect(legacy.voided).toBe(true);
  });

  it('searches every month by text or amount, without voided rows or a partner\'s private ones', async () => {
    const partnerId = crypto.randomUUID();
    await database.insert(users).values({ id: partnerId, name: 'Partner', email: `${partnerId}@example.invalid` });
    try {
      await insert({ monthKey: current - 14, description: 'Zq Netflix', amount: '12.50' });
      await insert({ monthKey: current, description: 'Zq NETFLIX', amount: '13.49' });
      await insert({ monthKey: current, description: 'Zq Netflix gone', voided: true });
      await insert({ monthKey: current, description: 'Zq Netflix gift', createdBy: partnerId, isPrivate: true });
      await insert({ monthKey: current, description: 'Zq 50% off', amount: '7' });
      await insert({ monthKey: current, description: 'Zq Netflix refund', amount: '13.49', categoryId: 'default_salary' });

      const search = (query: string, limit?: number) => budget.searchEntries(viewer(), { query, limit });

      const netflix = await search('zq netflix');
      expect(netflix.entries.map(entry => entry.description).sort()).toEqual(['Zq NETFLIX', 'Zq Netflix', 'Zq Netflix refund']);
      expect(netflix.totals).toEqual({ expense: 25.99, income: 13.49 });
      expect((await search('12,50')).entries.map(entry => entry.description)).toEqual(['Zq Netflix']);
      // A % in the query is text, not a wildcard.
      expect((await search('zq%')).entries).toEqual([]);
      // Count and totals cover every match, past the limit.
      expect(await search('zq', 2)).toMatchObject({ count: 4, truncated: true, entries: { length: 2 }, totals: { expense: 32.99 } });
      const inCategory = await budget.searchEntries(viewer(), { query: 'zq', categoryId: 'default_salary' });
      expect(inCategory.entries.map(entry => entry.description)).toEqual(['Zq Netflix refund']);

      // The partner sees their own private row.
      const partner = await budget.searchEntries({ userId: partnerId, userIds: [userId, partnerId] }, { query: 'gift' });
      expect(partner.entries.map(entry => entry.description)).toEqual(['Zq Netflix gift']);
    } finally {
      await database.delete(transactions).where(eq(transactions.createdBy, partnerId));
      await database.delete(users).where(eq(users.id, partnerId));
    }
  });
});

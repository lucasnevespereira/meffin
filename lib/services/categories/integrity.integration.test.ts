import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { inArray } from 'drizzle-orm';
import { categories, transactions, users } from '@/lib/db/schema';
import { currentMonthKey, fromKey, occurrenceDate } from '@/lib/services/budget/keys';

const session = vi.hoisted(() => ({ userId: '' }));
vi.mock('@/lib/auth', () => ({
  auth: { api: { getSession: async () => ({ user: { id: session.userId } }) } },
}));

describe.skipIf(!process.env.MEFFIN_INTEGRATION_DATABASE_URL)('category integrity with PostgreSQL', () => {
  let database: typeof import('@/lib/db').db;
  let budget: typeof import('@/lib/services/budget/budget');
  let updateTransaction: typeof import('@/app/api/transactions/[id]/route').PUT;
  let updateCategory: typeof import('@/app/api/categories/[id]/route').PUT;
  const me = crypto.randomUUID();
  const exPartner = crypto.randomUUID();
  const partnerCategory = crypto.randomUUID();
  const transactionId = crypto.randomUUID();
  const month = currentMonthKey() - 1;

  beforeAll(async () => {
    const url = process.env.MEFFIN_INTEGRATION_DATABASE_URL;
    if (!url || !['localhost', '127.0.0.1'].includes(new URL(url).hostname)) {
      throw new Error('The integration test requires a local PostgreSQL URL');
    }
    process.env.DATABASE_URL = url;
    database = (await import('@/lib/db')).db;
    budget = await import('@/lib/services/budget/budget');
    updateTransaction = (await import('@/app/api/transactions/[id]/route')).PUT;
    updateCategory = (await import('@/app/api/categories/[id]/route')).PUT;

    // Two users who were partners and have since unlinked: partnerId is null on both,
    // but my expense still points at the ex-partner's custom category.
    await database.insert(users).values([
      { id: me, name: 'Me', email: `${me}@example.invalid` },
      { id: exPartner, name: 'Ex', email: `${exPartner}@example.invalid` },
    ]);
    await database.insert(categories).values({
      id: partnerCategory, userId: exPartner, createdBy: exPartner, name: 'Pets', type: 'expense', color: '#123456',
    });
    await database.insert(transactions).values({
      id: transactionId, userId: me, createdBy: me, categoryId: partnerCategory,
      description: 'Vet', amount: '80', date: occurrenceDate(month, 10), repeatType: 'once',
    });
  });

  afterAll(async () => {
    if (!database) return;
    await database.delete(transactions).where(inArray(transactions.userId, [me, exPartner]));
    await database.delete(categories).where(inArray(categories.userId, [me, exPartner]));
    await database.delete(users).where(inArray(users.id, [me, exPartner]));
  });

  it('keeps counting an expense filed under an ex-partner category', async () => {
    const { year, month: index } = fromKey(month);
    const view = await budget.getMonth({ userId: me, userIds: [me] }, year, index);
    const [point] = await budget.getRange({ userId: me, userIds: [me] }, month, month);

    expect(view.balance.expenses).toBe(80);
    expect(view.categoryBreakdown[0].category.name).toBe('Pets');
    expect(point.expenses).toBe(80);
  });

  it('still lets me edit that expense without changing its category', async () => {
    session.userId = me;
    const response = await updateTransaction(
      new NextRequest(`http://localhost/api/transactions/${transactionId}`, {
        method: 'PUT',
        body: JSON.stringify({
          description: 'Vet visit', amount: 85, categoryId: partnerCategory,
          date: occurrenceDate(month, 10).replace(' ', 'T') + 'Z', repeatType: 'once', isPrivate: false,
        }),
      }),
      { params: Promise.resolve({ id: transactionId }) },
    );
    expect(response.status).toBe(200);
  });

  it('refuses to flip a used category from expense to income', async () => {
    session.userId = exPartner;
    const response = await updateCategory(
      new NextRequest(`http://localhost/api/categories/${partnerCategory}`, {
        method: 'PUT',
        body: JSON.stringify({ name: 'Pets', type: 'income', color: '#123456' }),
      }),
      { params: Promise.resolve({ id: partnerCategory }) },
    );
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe('CATEGORY_TYPE_LOCKED');
  });
});

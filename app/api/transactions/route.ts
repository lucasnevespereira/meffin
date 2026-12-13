import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { transactions, users } from '@/lib/db/schema';
import { auth } from '@/lib/auth';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { Category } from '@/types';
import {
  resolveViewer,
  getEntries,
  getCategoryLookup,
  getCreators,
  getAnnualSeries,
  searchEntries,
  type SearchResult,
} from '@/lib/services/budget/budget';
import { monthKey } from '@/lib/services/budget/keys';
import {
  planNewTransaction,
} from '@/lib/services/budget/schedule';
import { canUseCategory } from '@/lib/services/categories/access';

const createTransactionSchema = z.object({
  description: z.string().min(1, 'Description is required'),
  amount: z.number().positive('Amount must be positive'),
  categoryId: z.string().min(1, 'Category ID is required'),
  date: z.string().pipe(z.coerce.date()),
  isFixed: z.boolean().default(false),
  isPrivate: z.boolean().default(false),
  repeatType: z.enum(['forever', '3months', '4months', '6months', '12months', 'annual', 'until', 'once']).default('once'),
  endDate: z.string().pipe(z.coerce.date()).optional().nullable(),
});

const UNKNOWN_CATEGORY: Category = {
  id: '',
  name: 'Unknown',
  type: 'expense',
  color: '#6B7280',
  isCustom: false,
  userId: null,
  createdAt: undefined,
};

export async function GET(request: NextRequest) {
  try {
    const session = await auth.api.getSession({ headers: request.headers });

    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const viewer = await resolveViewer(session.user.id);
    if (!viewer) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    const url = new URL(request.url);
    const now = new Date();
    const monthParam = parseInt(url.searchParams.get('month') ?? '');
    const yearParam = parseInt(url.searchParams.get('year') ?? '');
    const month = Number.isInteger(monthParam) && monthParam >= 0 && monthParam <= 11 ? monthParam : now.getMonth();
    const year = Number.isInteger(yearParam) && yearParam >= 1970 && yearParam <= 9999 ? yearParam : now.getFullYear();
    const isAnnualQuery = url.searchParams.get('annual') === 'true';
    const query = url.searchParams.get('q')?.trim().slice(0, 100);
    const categoryId = url.searchParams.get('category')?.slice(0, 100) || undefined;

    const [lookup, creators] = await Promise.all([
      getCategoryLookup(viewer.userIds),
      getCreators(viewer.userIds),
    ]);

    let search: Omit<SearchResult, 'entries'> | undefined;
    let entries;
    if (query || categoryId) {
      ({ entries, ...search } = await searchEntries(viewer, { query, categoryId }));
    } else if (isAnnualQuery) {
      entries = await getAnnualSeries(viewer);
    } else {
      entries = await getEntries(viewer, monthKey(year, month), monthKey(year, month));
    }

    const transactionsWithCategories = entries.map(row => ({
      ...row,
      amount: row.amount.toString(),
      createdBy: creators[row.createdBy] ?? null,
      category: lookup[row.categoryId] ?? { ...UNKNOWN_CATEGORY, id: row.categoryId },
    }));

    return NextResponse.json({ transactions: transactionsWithCategories, ...search });
  } catch (error) {
    console.error('Error fetching transactions:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await auth.api.getSession({ headers: request.headers });

    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const validatedData = createTransactionSchema.parse(body);

    const [user] = await db.select({ partnerId: users.partnerId })
      .from(users)
      .where(eq(users.id, session.user.id))
      .limit(1);

    const userIds = user?.partnerId
      ? [session.user.id, user.partnerId]
      : [session.user.id];

    if (!await canUseCategory({ categoryId: validatedData.categoryId, userIds })) {
      return NextResponse.json({ error: 'Invalid category' }, { status: 400 });
    }

    const id = crypto.randomUUID();
    const plan = planNewTransaction({
      date: validatedData.date.toISOString(),
      repeatType: validatedData.repeatType,
      endDate: validatedData.endDate ? validatedData.endDate.toISOString() : null,
    });
    if ('error' in plan) {
      return NextResponse.json({ error: plan.error }, { status: 400 });
    }
    const { date, endMonth, endDate, isSeries } = plan;
    const repeatType = validatedData.repeatType;

    const [newTransaction] = await db.insert(transactions).values({
      id,
      userId: session.user.id,
      createdBy: session.user.id,
      categoryId: validatedData.categoryId,
      description: validatedData.description,
      amount: validatedData.amount.toString(),
      date,
      isFixed: isSeries,
      isPrivate: validatedData.isPrivate || false,
      repeatType,
      endDate,
      seriesId: isSeries ? id : null,
      endMonth,
    }).returning();

    return NextResponse.json({ transaction: newTransaction });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    console.error('Error creating transaction:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

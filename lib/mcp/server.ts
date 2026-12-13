import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { listItems, lists, mcpActionReceipts, transactions, users } from '@/lib/db/schema';
import { findSimilarEntries, getCategoryLookup, getEntries, getMonth, getRange, getRecurringSeries, resolveViewer, searchEntries } from '@/lib/services/budget/budget';
import { planNewTransaction, type RepeatType } from '@/lib/services/budget/schedule';
import type { Category } from '@/types';
import { currentMonthKey, dayOfMonth, fromKey, monthKey, type MonthKey } from '@/lib/services/budget/keys';
import { nextOccurrence } from '@/lib/services/budget/project';

const monthInput = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');
const money = z.number().finite().nonnegative().max(99_999_999.99).multipleOf(0.01);
const newTransactionInput = z.object({
  description: z.string().trim().min(1).max(255),
  amount: money.min(0.01).describe('Positive, in the user’s currency. The category decides income or expense'),
  date: z.iso.date().describe('Day of the transaction, YYYY-MM-DD. For a recurring one, its first occurrence'),
  categoryId: z.string().min(1).describe('An id from list_categories'),
  repeats: z.enum(['once', 'monthly', 'yearly']).default('once'),
  lastMonth: monthInput.optional().describe('Monthly only: the last month it occurs, YYYY-MM. Omit to repeat until changed'),
  isPrivate: z.boolean().default(false).describe('Hide it from the linked budget partner'),
  addEvenIfSimilar: z.boolean().default(false)
    .describe('Add it even though a transaction with the same amount exists within 3 days. Only once the user confirms it is not a duplicate'),
});
const REPEAT_TYPES = { once: 'once', monthly: 'forever', yearly: 'annual' } as const;
// Bank statements are recent; a date decades off is a misread, not a transaction.
const DATE_RANGE_YEARS = 5;

const itemInput = z.object({
  name: z.string().trim().min(1).max(255),
  estimatedPrice: money.optional().describe('Estimated total price of this line in the user’s currency'),
});

function selectedMonth(value?: string) {
  if (!value) return fromKey(currentMonthKey());
  const [year, oneBasedMonth] = value.split('-').map(Number);
  return { year, month: oneBasedMonth - 1 };
}

function formatMonth(key: MonthKey) {
  const { year, month } = fromKey(key);
  return `${year}-${String(month + 1).padStart(2, '0')}`;
}

/** Not archived, and the household's own: an ex-partner's category can't take new rows. */
function isUsableCategory(category: Category, userIds: string[]) {
  return !category.archivedAt && (!category.isCustom || (!!category.userId && userIds.includes(category.userId)));
}

function result(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }], structuredContent: value as Record<string, unknown> };
}

function categoryName(id: string, name?: string) {
  return id.startsWith('default_') ? id.slice('default_'.length).replaceAll('_', ' ') : name || id;
}

export function createMeffinMcpServer(userId: string, clientId: string, scopes: ReadonlySet<string>, origin: string) {
  const server = new McpServer({ name: 'Meffin', version: '1.0.0' });

  server.registerTool('get_budget_month', {
    title: 'Get monthly budget',
    description: 'Read income, expenses, balance, and spending by category for one calendar month. Recurring entries in future months are forecasts.',
    inputSchema: z.object({ month: monthInput.optional().describe('Calendar month YYYY-MM; defaults to the current month') }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ month }) => {
    const viewer = await resolveViewer(userId);
    if (!viewer) return result({ error: 'Account no longer exists' });
    const { year, month: index } = selectedMonth(month);
    const [view, [user]] = await Promise.all([
      getMonth(viewer, year, index, { readOnly: true }),
      db.select({ currency: users.currency }).from(users).where(eq(users.id, userId)).limit(1),
    ]);
    return result({ month: `${year}-${String(index + 1).padStart(2, '0')}`, currency: user?.currency || 'EUR',
      ...view.balance,
      categories: view.categoryBreakdown.map(({ categoryId, category, total, transactionCount }) => ({
        categoryId, categoryName: categoryName(categoryId, category.name), type: category.type, total, transactionCount,
      })),
      note: 'Future recurring entries are estimates, not completed spending.',
    });
  });

  server.registerTool('get_budget_trend', {
    title: 'Get budget trend',
    description: 'Read monthly income, expenses and balance for the last 3 to 12 calendar months, ending in the selected month.',
    inputSchema: z.object({ months: z.number().int().min(3).max(12).default(6), throughMonth: monthInput.optional() }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ months, throughMonth }) => {
    const viewer = await resolveViewer(userId);
    if (!viewer) return result({ error: 'Account no longer exists' });
    const { year, month } = selectedMonth(throughMonth);
    const end = monthKey(year, month);
    const [points, [user]] = await Promise.all([
      getRange(viewer, end - months + 1, end, { readOnly: true }),
      db.select({ currency: users.currency }).from(users).where(eq(users.id, userId)).limit(1),
    ]);
    return result({ currency: user?.currency || 'EUR', note: 'Future recurring entries are estimates, not completed spending.', months: points.map((point) => ({
      month: `${point.year}-${String(point.month + 1).padStart(2, '0')}`,
      income: point.income, expenses: point.expenses, balance: point.balance,
    })) });
  });

  server.registerTool('get_transactions', {
    title: 'Get transactions',
    description: 'Read up to 50 visible transactions for a calendar month. Partner transactions marked private are excluded. Future recurring entries are labeled projected.',
    inputSchema: z.object({ month: monthInput.optional(), limit: z.number().int().min(1).max(50).default(30) }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ month, limit }) => {
    const viewer = await resolveViewer(userId);
    if (!viewer) return result({ error: 'Account no longer exists' });
    const { year, month: index } = selectedMonth(month);
    const [entries, lookup] = await Promise.all([
      getEntries(viewer, monthKey(year, index), monthKey(year, index), { readOnly: true }),
      getCategoryLookup(viewer.userIds),
    ]);
    return result({ month: `${year}-${String(index + 1).padStart(2, '0')}`, total: entries.length,
      transactions: entries.slice(0, limit).map(({ id, description, amount, date, categoryId, source, isPrivate }) => ({
        id, description, amount, date, categoryId, categoryName: categoryName(categoryId, lookup[categoryId]?.name),
        type: lookup[categoryId]?.type || 'unknown', source, isPrivate,
      })),
    });
  });

  server.registerTool('search_transactions', {
    title: 'Search transactions',
    description: 'Find recorded transactions by text, exact amount, date range, amount range or category, newest first. Use it to check whether a payment from a bank statement is already in Meffin. Forecasts are not included. Partner transactions marked private are excluded.',
    inputSchema: z.object({
      query: z.string().trim().min(1).max(100).optional().describe('Text in the description, or an exact amount such as 12.50'),
      from: z.iso.date().optional().describe('First day, YYYY-MM-DD, inclusive'),
      to: z.iso.date().optional().describe('Last day, YYYY-MM-DD, inclusive'),
      minAmount: z.number().nonnegative().optional(),
      maxAmount: z.number().nonnegative().optional(),
      categoryId: z.string().optional(),
      limit: z.number().int().min(1).max(200).default(100),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async (filters) => {
    const viewer = await resolveViewer(userId);
    if (!viewer) return result({ error: 'Account no longer exists' });
    const [{ entries, count, truncated, totals }, lookup] = await Promise.all([
      searchEntries(viewer, filters, { readOnly: true }),
      getCategoryLookup(viewer.userIds),
    ]);
    return result({
      matches: count,
      totals,
      truncated,
      note: truncated ? `Showing the newest ${entries.length} of ${count}. Totals cover all ${count}. Narrow the dates or filters to see the rest.` : undefined,
      transactions: entries.map(({ id, description, amount, date, categoryId, repeatType }) => ({
        id, date: date.slice(0, 10), description, amount, categoryId,
        categoryName: categoryName(categoryId, lookup[categoryId]?.name),
        type: lookup[categoryId]?.type || 'unknown', repeats: repeatType,
      })),
    });
  });

  server.registerTool('list_recurring', {
    title: 'List recurring transactions',
    description: 'List the monthly and yearly transactions Meffin repeats automatically (rent, salary, subscriptions, insurance), with amount, day and next date. Compare them with a bank statement to spot regular payments that are not set up as recurring yet. Partner transactions marked private are excluded.',
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => {
    const viewer = await resolveViewer(userId);
    if (!viewer) return result({ error: 'Account no longer exists' });
    const [series, lookup, [user]] = await Promise.all([
      getRecurringSeries(viewer, { readOnly: true }),
      getCategoryLookup(viewer.userIds),
      db.select({ currency: users.currency }).from(users).where(eq(users.id, userId)).limit(1),
    ]);
    // ponytail: UTC today, so the next date can be a day early or late for the user.
    const today = new Date().toISOString().slice(0, 10);
    return result({
      currency: user?.currency || 'EUR',
      recurring: series.map((head) => ({
        seriesId: head.seriesId,
        description: head.description,
        amount: head.amount,
        type: lookup[head.categoryId]?.type || 'unknown',
        categoryId: head.categoryId,
        categoryName: categoryName(head.categoryId, lookup[head.categoryId]?.name),
        repeats: head.cadence === 'annual' ? 'yearly' : 'monthly',
        dayOfMonth: dayOfMonth(head.date),
        nextDate: nextOccurrence(head, today),
        lastMonth: head.endMonth === null ? null : formatMonth(head.endMonth),
      })),
      note: 'Amounts are per occurrence. lastMonth is when a series stops; null means it repeats until changed.',
    });
  });

  server.registerTool('list_categories', {
    title: 'List categories',
    description: 'List the income and expense categories that new transactions can use, the defaults and the household’s own, with the ids that other tools take as categoryId.',
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => {
    const viewer = await resolveViewer(userId);
    if (!viewer) return result({ error: 'Account no longer exists' });
    const lookup = await getCategoryLookup(viewer.userIds);
    return result({
      categories: Object.values(lookup)
        .filter(category => isUsableCategory(category, viewer.userIds))
        .map(({ id, name, type }) => ({ id, name: categoryName(id, name), type, isDefault: id.startsWith('default_') }))
        .sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name)),
    });
  });

  server.registerTool('add_transactions', {
    title: 'Add transactions',
    description: 'Add up to 50 transactions, one-off, monthly or yearly, for example the ones a bank statement shows but Meffin is missing. Before calling, show the user the exact list (date, description, amount, category, repeats) and get their yes. A transaction with the same amount within 3 days of an existing one is skipped and returned under `skipped`; ask the user, and resend only the ones they confirm with addEvenIfSimilar. A monthly transaction starts no earlier than the current month: to also record a past month’s payment, add that payment as a separate one-off. Nothing is added if any item is invalid. Reuse requestId on retries.',
    inputSchema: z.object({
      requestId: z.uuid().describe('A unique UUID for this action; reuse it if retrying the same action'),
      transactions: z.array(newTransactionInput).min(1).max(50),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ requestId, transactions: items }) => {
    if (!scopes.has('meffin:write')) return result({ error: 'This connection needs meffin:write permission to add transactions.' });
    const viewer = await resolveViewer(userId);
    if (!viewer) return result({ error: 'Account no longer exists' });

    const receipt = () => db.select({ result: mcpActionReceipts.result }).from(mcpActionReceipts)
      .where(and(eq(mcpActionReceipts.userId, userId), eq(mcpActionReceipts.clientId, clientId),
        eq(mcpActionReceipts.requestId, requestId))).limit(1).then(([row]) => row);
    const done = await receipt();
    if (done) return result({ ...(done.result as Record<string, unknown>), alreadyDone: true });

    // Validate everything before writing anything, so a bad item can't leave half a batch.
    const lookup = await getCategoryLookup(viewer.userIds);
    const usable = new Set(Object.values(lookup).filter(category => isUsableCategory(category, viewer.userIds)).map(category => category.id));
    const thisYear = new Date().getUTCFullYear();
    const plans: { item: typeof items[number]; repeatType: RepeatType; plan: Exclude<ReturnType<typeof planNewTransaction>, { error: string }> }[] = [];
    for (const [index, item] of items.entries()) {
      const fail = (error: string) => result({ error: `Item ${index + 1} (${item.description}): ${error}. Nothing was added.` });
      if (!usable.has(item.categoryId)) return fail(`unknown category ${item.categoryId}; use an id from list_categories`);
      const year = Number(item.date.slice(0, 4));
      if (Math.abs(year - thisYear) > DATE_RANGE_YEARS) return fail(`date ${item.date} is more than ${DATE_RANGE_YEARS} years away`);
      if (item.lastMonth && item.repeats !== 'monthly') return fail('lastMonth only applies to monthly transactions');
      const repeatType: RepeatType = item.lastMonth ? 'until' : REPEAT_TYPES[item.repeats];
      const plan = planNewTransaction({
        // Noon UTC of the day, like the app's form, so no timezone moves it to another day.
        date: `${item.date}T12:00:00.000Z`,
        repeatType,
        endDate: item.lastMonth ? `${item.lastMonth}-01T12:00:00.000Z` : null,
      });
      if ('error' in plan) return fail(plan.error);
      plans.push({ item, repeatType, plan });
    }

    const checked = plans.filter(({ item }) => !item.addEvenIfSimilar);
    const similar = await findSimilarEntries(viewer, checked.map(({ item, plan }) => ({ amount: item.amount, date: plan.date })));
    const matchOf = new Map(checked.map(({ item }, i) => [item, similar[i]]));

    const toAdd = plans.filter(({ item }) => !matchOf.get(item)).map(({ item, repeatType, plan }) => {
      const id = crypto.randomUUID();
      return { item, row: { id, userId, createdBy: userId, categoryId: item.categoryId, description: item.description,
        amount: item.amount.toFixed(2), date: plan.date, isFixed: plan.isSeries, isPrivate: item.isPrivate,
        repeatType, endDate: plan.endDate, seriesId: plan.isSeries ? id : null, endMonth: plan.endMonth } };
    });
    const answer = {
      added: toAdd.map(({ item, row }) => ({ id: row.id, date: row.date.slice(0, 10), description: item.description,
        amount: item.amount, categoryName: categoryName(item.categoryId, lookup[item.categoryId]?.name),
        type: lookup[item.categoryId]?.type, repeats: item.repeats, lastMonth: item.lastMonth ?? null,
        // Monthly series start in the current month at the earliest; say so rather than hide it.
        ...(row.date.slice(0, 10) !== item.date && { requestedDate: item.date }) })),
      skipped: plans.flatMap(({ item }) => {
        const existing = matchOf.get(item);
        return existing ? [{ description: item.description, amount: item.amount, date: item.date,
          reason: 'similar transaction already in Meffin',
          existing: { id: existing.id, description: existing.description, amount: existing.amount, date: existing.date.slice(0, 10) } }] : [];
      }),
      url: `${origin}/transactions`,
    };

    try {
      await db.transaction(async (tx) => {
        if (toAdd.length > 0) await tx.insert(transactions).values(toAdd.map(({ row }) => row));
        await tx.insert(mcpActionReceipts).values({ id: crypto.randomUUID(), userId, clientId, requestId, result: answer });
      });
    } catch (error) {
      // A concurrent retry won the receipt; its rows are the ones that count.
      const winner = await receipt();
      if (winner) return result({ ...(winner.result as Record<string, unknown>), alreadyDone: true });
      throw error;
    }
    return result({ ...answer, alreadyDone: false });
  });

  server.registerTool('list_shopping_lists', {
    title: 'List shopping lists',
    description: 'See your lists and shopping plans, including shared lists from your budget partner.',
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => {
    const viewer = await resolveViewer(userId);
    if (!viewer) return result({ error: 'Account no longer exists' });
    const visible = or(eq(lists.userId, userId), and(inArray(lists.userId, viewer.userIds), eq(lists.isShared, true)));
    const rows = await db.select({ id: lists.id, title: lists.title, description: lists.description,
      categoryId: lists.categoryId, budgetAmount: lists.budgetAmount, isShared: lists.isShared,
      itemCount: sql<number>`count(${listItems.id})::integer`,
      estimatedTotal: sql<string>`coalesce(sum(${listItems.estimatedPrice}), 0)`,
    }).from(lists).leftJoin(listItems, eq(listItems.listId, lists.id))
      .where(visible).groupBy(lists.id).orderBy(desc(lists.updatedAt)).limit(50);
    return result({ lists: rows.map(({ budgetAmount, estimatedTotal, ...row }) => ({
      ...row, budgetAmount: budgetAmount === null ? null : Number(budgetAmount), estimatedTotal: Number(estimatedTotal),
      url: `${origin}/lists/${row.id}`,
    })) });
  });

  server.registerTool('get_shopping_list', {
    title: 'Get shopping list',
    description: 'Read a shopping list and its items by ID. Only your own lists or a partner’s shared lists are visible.',
    inputSchema: z.object({ listId: z.uuid() }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ listId }) => {
    const viewer = await resolveViewer(userId);
    if (!viewer) return result({ error: 'Account no longer exists' });
    const [list] = await db.select().from(lists).where(and(eq(lists.id, listId),
      or(eq(lists.userId, userId), and(inArray(lists.userId, viewer.userIds), eq(lists.isShared, true))))).limit(1);
    if (!list) return result({ error: 'List not found' });
    const items = await db.select({ id: listItems.id, name: listItems.name, estimatedPrice: listItems.estimatedPrice,
      isChecked: listItems.isChecked, categoryId: listItems.categoryId }).from(listItems).where(eq(listItems.listId, list.id));
    return result({ id: list.id, title: list.title, description: list.description,
      budgetAmount: list.budgetAmount === null ? null : Number(list.budgetAmount),
      isShared: list.isShared, items: items.map((item) => ({ ...item,
        estimatedPrice: item.estimatedPrice === null ? null : Number(item.estimatedPrice),
      })), url: `${origin}/lists/${list.id}` });
  });

  server.registerTool('create_shopping_list', {
    title: 'Create shopping plan',
    description: 'Save a new grocery or shopping list in Meffin with optional target budget and estimated item prices. Ask the user to review the plan before calling this tool. Prices are estimates; this does not create transactions or spend money. Reuse requestId on retries.',
    inputSchema: z.object({
      requestId: z.uuid().describe('A unique UUID for this action; reuse it if retrying the same action'),
      title: z.string().trim().min(1).max(255),
      description: z.string().trim().max(1000).optional(),
      budgetAmount: money.optional().describe('Target maximum for this list in the user’s currency'),
      items: z.array(itemInput).min(1).max(50),
      isShared: z.boolean().default(false).describe('Share with the user’s linked budget partner; defaults to private'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ requestId, title, description, budgetAmount, items, isShared }) => {
    if (!scopes.has('meffin:write')) return result({ error: 'This connection needs meffin:write permission to save a list.' });
    const viewer = await resolveViewer(userId);
    if (!viewer) return result({ error: 'Account no longer exists' });
    if (isShared && viewer.userIds.length === 1) return result({ error: 'No budget partner is linked to this account.' });
    const [existing] = await db.select({ listId: mcpActionReceipts.listId })
      .from(mcpActionReceipts).where(and(eq(mcpActionReceipts.userId, userId),
        eq(mcpActionReceipts.clientId, clientId), eq(mcpActionReceipts.requestId, requestId))).limit(1);
    if (existing?.listId) return result({ id: existing.listId, url: `${origin}/lists/${existing.listId}`, alreadyCreated: true });

    const listId = crypto.randomUUID();
    try {
      await db.transaction(async (tx) => {
        await tx.insert(lists).values({ id: listId, userId, createdBy: userId, title,
          description: description || null, categoryId: 'default_groceries', color: '#EF4444',
          budgetAmount: budgetAmount === undefined ? null : budgetAmount.toFixed(2), isShared });
        await tx.insert(listItems).values(items.map((item) => ({ id: crypto.randomUUID(), listId,
          createdBy: userId, name: item.name, categoryId: 'default_groceries',
          estimatedPrice: item.estimatedPrice === undefined ? null : item.estimatedPrice.toFixed(2),
        })));
        await tx.insert(mcpActionReceipts).values({ id: crypto.randomUUID(), userId, clientId, requestId, listId });
      });
    } catch (error) {
      const [retry] = await db.select({ listId: mcpActionReceipts.listId })
        .from(mcpActionReceipts).where(and(eq(mcpActionReceipts.userId, userId),
          eq(mcpActionReceipts.clientId, clientId), eq(mcpActionReceipts.requestId, requestId))).limit(1);
      if (retry?.listId) return result({ id: retry.listId, url: `${origin}/lists/${retry.listId}`, alreadyCreated: true });
      throw error;
    }
    return result({ id: listId, url: `${origin}/lists/${listId}`, title, budgetAmount: budgetAmount ?? null,
      estimatedTotal: items.reduce((sum, item) => sum + Math.round((item.estimatedPrice || 0) * 100), 0) / 100,
      itemCount: items.length, isShared, alreadyCreated: false });
  });

  server.registerPrompt('check_bank_statement', {
    title: 'Check a bank statement',
    description: 'Compare a bank statement with Meffin: find missing transactions and regular payments that are not recurring yet.',
  }, () => ({
    messages: [{ role: 'user' as const, content: { type: 'text' as const, text: [
      'Compare the bank statement I share with my Meffin budget.',
      '1. Read the statement’s transactions: date, description, amount, money in or out.',
      '2. For each one, use search_transactions (same amount, a few days around the date) to see whether Meffin already has it.',
      '3. Use list_recurring to see which regular payments are set up. Point out charges that come back every month or year but aren’t recurring in Meffin.',
      '4. Show me what’s missing in one short table, with the category you’d use from list_categories, and which ones should repeat.',
      '5. Only after I say yes, add them with add_transactions. Ignore transfers between my own accounts.',
    ].join('\n') } }],
  }));

  return server;
}

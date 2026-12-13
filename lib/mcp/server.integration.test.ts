import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { eq, inArray } from 'drizzle-orm';
import { categories, transactions, users } from '@/lib/db/schema';
import { currentMonthKey, fromKey, occurrenceDate } from '@/lib/services/budget/keys';

describe.skipIf(!process.env.MEFFIN_INTEGRATION_DATABASE_URL)('AI connector with PostgreSQL', () => {
  let database: typeof import('@/lib/db').db;
  let createServer: typeof import('./server').createMeffinMcpServer;
  const userId = crypto.randomUUID();
  const partnerId = crypto.randomUUID();
  const current = currentMonthKey();
  const petsId = crypto.randomUUID();

  beforeAll(async () => {
    const url = process.env.MEFFIN_INTEGRATION_DATABASE_URL;
    if (!url || !['localhost', '127.0.0.1'].includes(new URL(url).hostname)) {
      throw new Error('The integration test requires a local PostgreSQL URL');
    }
    process.env.DATABASE_URL = url;
    database = (await import('@/lib/db')).db;
    createServer = (await import('./server')).createMeffinMcpServer;

    await database.insert(users).values([
      { id: userId, name: 'Connector test', email: `${userId}@example.invalid` },
      { id: partnerId, name: 'Partner', email: `${partnerId}@example.invalid` },
    ]);
    await database.update(users).set({ partnerId }).where(eq(users.id, userId));
    await database.update(users).set({ partnerId: userId }).where(eq(users.id, partnerId));
    await database.insert(categories).values({
      id: petsId, userId, createdBy: userId, name: 'Pets', type: 'expense', color: '#123456',
    });

    const series = (values: { description: string; amount: string; monthKey: number; day: number; categoryId: string;
      repeatType?: string; endMonth?: number; createdBy?: string; isPrivate?: boolean }) => {
      const id = crypto.randomUUID();
      const { monthKey, day, createdBy = userId, ...rest } = values;
      return database.insert(transactions).values({
        id, seriesId: id, userId: createdBy, createdBy, isFixed: true, repeatType: 'forever',
        date: occurrenceDate(monthKey, day), ...rest,
      });
    };
    await series({ description: 'Rent', amount: '950', monthKey: current, day: 5, categoryId: 'default_housing' });
    await series({ description: 'Salary', amount: '3200', monthKey: current, day: 28, categoryId: 'default_salary' });
    await series({ description: 'Home insurance', amount: '420', monthKey: current + 3, day: 10, categoryId: 'default_insurance', repeatType: 'annual' });
    await series({ description: 'Old gym', amount: '30', monthKey: current - 1, day: 1, categoryId: petsId, repeatType: 'until', endMonth: current - 1 });
    await series({ description: 'Partner secret', amount: '15', monthKey: current, day: 3, categoryId: 'default_subscriptions', createdBy: partnerId, isPrivate: true });
  });

  afterAll(async () => {
    if (!database) return;
    await database.delete(transactions).where(inArray(transactions.userId, [userId, partnerId]));
    await database.delete(categories).where(eq(categories.id, petsId));
    await database.update(users).set({ partnerId: null }).where(inArray(users.id, [userId, partnerId]));
    await database.delete(users).where(inArray(users.id, [userId, partnerId]));
  });

  /** Calls a tool the way an AI client does: JSON-RPC over an MCP transport. */
  async function callTool(name: string, args: Record<string, unknown> = {}) {
    const [client, serverSide] = InMemoryTransport.createLinkedPair();
    const server = createServer(userId, 'test-client', new Set(['meffin:read']), 'http://localhost:3000');
    await server.connect(serverSide);
    const pending = new Map<number, (message: unknown) => void>();
    client.onmessage = (message) => {
      if ('id' in message && typeof message.id === 'number') pending.get(message.id)?.(message);
    };
    await client.start();
    const request = (id: number, method: string, params: Record<string, unknown>) =>
      new Promise<{ result?: { structuredContent?: Record<string, unknown>; isError?: boolean }; error?: unknown }>((resolve) => {
        pending.set(id, resolve as (message: unknown) => void);
        void client.send({ jsonrpc: '2.0', id, method, params });
      });
    await request(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    await client.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    const response = await request(2, 'tools/call', { name, arguments: args });
    await server.close();
    expect(response.error).toBeUndefined();
    expect(response.result?.isError).toBeFalsy();
    return response.result!.structuredContent!;
  }

  it('lists running recurring transactions with their next date, without stopped or private ones', async () => {
    const { recurring } = await callTool('list_recurring') as { recurring: Record<string, unknown>[] };
    const { year, month } = fromKey(current + 3);
    const renewal = `${year}-${String(month + 1).padStart(2, '0')}-10`;

    expect(recurring.map(item => item.description)).toEqual(['Salary', 'Rent', 'Home insurance']);
    expect(recurring[0]).toMatchObject({ amount: 3200, type: 'income', repeats: 'monthly', dayOfMonth: 28, lastMonth: null });
    expect(recurring[1]).toMatchObject({ amount: 950, type: 'expense', categoryName: 'housing', dayOfMonth: 5 });
    expect(recurring[2]).toMatchObject({ amount: 420, repeats: 'yearly', nextDate: renewal });
    expect(String(recurring[1].nextDate) >= new Date().toISOString().slice(0, 10)).toBe(true);
  });

  it('lists default and household categories with their ids', async () => {
    const { categories: list } = await callTool('list_categories') as { categories: { id: string; name: string; type: string; isDefault: boolean }[] };
    expect(list).toContainEqual({ id: petsId, name: 'Pets', type: 'expense', isDefault: false });
    expect(list).toContainEqual({ id: 'default_salary', name: 'salary', type: 'income', isDefault: true });
    // Expenses, then income, each alphabetical.
    const types = list.map(category => category.type);
    expect(types).toEqual([...types].sort());
    const expenses = list.filter(category => category.type === 'expense').map(category => category.name);
    expect(expenses).toEqual([...expenses].sort((a, b) => a.localeCompare(b)));
  });
});

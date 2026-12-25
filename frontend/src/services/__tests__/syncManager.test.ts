/**
 * The offline queue end to end: the real offline API and sync manager over a
 * real (in-memory) IndexedDB. Only the network is faked.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../db';
import type { ExpensePayload } from '../../types/expense';
import { offlineExpensesApi, offlineGroupsApi } from '../offlineApi';
import { syncManager, type SyncState } from '../syncManager';

interface Call {
  method: string;
  path: string;
  body: unknown;
  token: string | undefined;
}

type Handler = (call: Call) => Response | undefined;

const reply = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status });

/** Fake the server. Anything the handler leaves alone gets an empty success. */
const serve = (handler: Handler): Call[] => {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    const call: Call = {
      method: init.method ?? 'GET',
      path: new URL(url).pathname,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      token: headers.Authorization?.replace('Bearer ', ''),
    };
    calls.push(call);
    return handler(call) ?? reply(200, call.path === '/balances' ? { balances: [] } : []);
  }));
  return calls;
};

const writes = (calls: Call[]) =>
  calls.filter((c) => c.method !== 'GET' && c.path !== '/auth/refresh');

const setOnline = (value: boolean) =>
  Object.defineProperty(navigator, 'onLine', { value, configurable: true });

const expense = (overrides: Partial<ExpensePayload> = {}) =>
  ({ description: 'Dinner', amount: 1000, group_id: null, ...overrides }) as ExpensePayload;

const state = (): SyncState => {
  let current!: SyncState;
  syncManager.subscribe((s) => { current = s; })();
  return current;
};

const saves: Handler = ({ method }) =>
  method === 'POST' ? reply(200, { id: 42 }) : undefined;

const queueOffline = async (overrides: Partial<ExpensePayload> = {}) => {
  setOnline(false);
  const { data } = await offlineExpensesApi.create(expense(overrides));
  return (data as { id: string }).id;
};

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  localStorage.clear();
  localStorage.setItem('token', 'current');
  localStorage.setItem('refreshToken', 'refresh');
  await syncManager.setUser(null);
});

afterEach(() => {
  setOnline(true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('reconnecting after the access token expired', () => {
  const expired: Handler = (call) => {
    if (call.path === '/auth/refresh') return reply(200, { access_token: 'fresh' });
    if (call.token !== 'fresh') return reply(401);
    return saves(call);
  };

  it('refreshes the token and saves the expense', async () => {
    await queueOffline();
    const calls = serve(expired);
    setOnline(true);
    await syncManager.sync();

    expect(writes(calls).at(-1)).toMatchObject({ path: '/expenses', token: 'fresh' });
    expect(await db.pendingOperations.count()).toBe(0);
    expect(localStorage.getItem('token')).toBe('fresh');
  });

  it('keeps the change waiting, however often it tries, while nobody is signed in', async () => {
    await queueOffline();
    serve(() => reply(401));
    setOnline(true);
    for (let i = 0; i < 4; i++) await syncManager.sync();

    expect(await db.pendingOperations.toArray()).toMatchObject([
      { status: 'pending', retry_count: 0 },
    ]);
    expect(state()).toMatchObject({ pendingCount: 1, failedCount: 0 });
  });
});

describe('a sync that was cut off', () => {
  it('sends the change when the app is next opened', async () => {
    await queueOffline();
    await db.pendingOperations.toCollection().modify({ status: 'processing' });
    const calls = serve(saves);
    setOnline(true);

    await syncManager.setUser(1);

    expect(writes(calls)).toHaveLength(1);
    expect(await db.pendingOperations.count()).toBe(0);
  });

  it('does not count a dropped connection against the change', async () => {
    await queueOffline();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    setOnline(true);
    for (let i = 0; i < 4; i++) await syncManager.sync();

    expect(await db.pendingOperations.toArray()).toMatchObject([
      { status: 'pending', retry_count: 0 },
    ]);
  });
});

describe('a change the server will not take', () => {
  it('is reported at once when the answer is final', async () => {
    await queueOffline();
    serve(({ method }) => (method === 'POST' ? reply(400) : undefined));
    setOnline(true);
    await syncManager.sync();
    expect(state()).toMatchObject({ pendingCount: 0, failedCount: 1 });
  });

  it('gets three attempts at a struggling server, then is reported, and can be retried', async () => {
    await queueOffline();
    serve(({ method }) => (method === 'POST' ? reply(503) : undefined));
    setOnline(true);
    await syncManager.sync();
    await syncManager.sync();
    expect(state()).toMatchObject({ pendingCount: 1, failedCount: 0 });
    await syncManager.sync();
    expect(state()).toMatchObject({ pendingCount: 0, failedCount: 1 });

    serve(saves);
    await syncManager.retryFailed();
    expect(state()).toMatchObject({ pendingCount: 0, failedCount: 0 });
  });

  it('can be discarded, taking its local copy with it', async () => {
    const tempId = await queueOffline();
    serve(({ method }) => (method === 'POST' ? reply(400) : undefined));
    setOnline(true);
    await syncManager.sync();
    await syncManager.discardFailed();

    expect(state()).toMatchObject({ failedCount: 0 });
    expect(await db.expenses.get(tempId)).toBeUndefined();
  });
});

describe('a shared device', () => {
  it('leaves one person\'s changes for them when somebody else signs in', async () => {
    setOnline(false);
    await syncManager.setUser(1);
    await queueOffline();
    const calls = serve(saves);
    setOnline(true);

    await syncManager.setUser(2);
    await syncManager.sync();
    expect(writes(calls)).toHaveLength(0);
    expect(state().pendingCount).toBe(0);

    await syncManager.setUser(1);
    expect(writes(calls)).toHaveLength(1);
  });
});

describe('work done offline', () => {
  it('sends a new group first, then the expense inside it under its real id', async () => {
    setOnline(false);
    const { data } = await offlineGroupsApi.create('Trip');
    await queueOffline({ group_id: (data as { id: string }).id as unknown as number });
    const calls = serve(({ method, path }) =>
      method === 'POST' ? reply(200, { id: path === '/groups' ? 7 : 42 }) : undefined);
    setOnline(true);
    await syncManager.sync();

    expect(writes(calls).map((c) => c.path)).toEqual(['/groups', '/expenses']);
    expect(writes(calls)[1].body).toMatchObject({ group_id: 7 });
  });

  it('sends changes in the order they were made, even within one millisecond', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    setOnline(false);
    const made = Array.from({ length: 8 }, (_, i) => `Expense ${i}`);
    for (const description of made) await queueOffline({ description });
    let id = 100;
    const calls = serve(({ method }) =>
      method === 'POST' ? reply(200, { id: id++ }) : undefined);
    setOnline(true);
    await syncManager.sync();

    expect(writes(calls).map((c) => (c.body as ExpensePayload).description)).toEqual(made);
  });
});

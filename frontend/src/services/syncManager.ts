import { db, type PendingOperation } from '../db';
import { API_BASE_URL } from '../config';
import type { CachedExpense, CachedBalance } from '../db/schema';
import { mergeCachedGroups } from './groupCache';
import { refreshAccessToken } from './api';

export type SyncStatus = 'idle' | 'syncing' | 'error' | 'conflict';

export interface SyncState {
  status: SyncStatus;
  pendingCount: number;
  /** Changes sync has given up on. They stay queued until retried or discarded. */
  failedCount: number;
  lastSync: number | null;
  errors: string[];
  conflicts: PendingOperation[];
}

/**
 * Nothing can sync right now: the connection dropped, or nobody is signed in.
 * That says nothing about the change itself, so it stops the run without
 * counting against the change.
 */
class SyncUnavailable extends Error {}

/** The server answered, and the answer was no. */
class RequestRejected extends Error {
  /** Whether sending the same thing again could get a different answer. */
  readonly retryable: boolean;

  constructor(message: string, status: number) {
    super(`${message}: ${status}`);
    this.retryable = status >= 500 || status === 408 || status === 429;
  }
}

const MAX_ATTEMPTS = 3;

class SyncManager {
  private listeners: Set<(state: SyncState) => void> = new Set();
  private state: SyncState = {
    status: 'idle',
    pendingCount: 0,
    failedCount: 0,
    lastSync: null,
    errors: [],
    conflicts: []
  };
  private syncInProgress = false;
  private userId: number | null = null;

  /**
   * Say who is signed in, and pick up anything their last visit left unsent.
   * Coming back online is the only other thing that starts a sync, and an app
   * that was closed mid-sync may be reopened with the connection already up.
   */
  async setUser(userId: number | null) {
    this.userId = userId;
    await this.updateState({});
    if (userId === null) return;

    const unsent = await db.pendingOperations
      .where('status')
      .anyOf('pending', 'processing')
      .filter((op) => this.isMine(op))
      .count();
    if (unsent > 0) await this.sync();
  }

  // The queue outlives a sign-out, so on a shared device it can hold somebody
  // else's changes. Those wait for their owner. Rows queued before owners were
  // recorded have none, and sync for whoever is here, as they always did.
  private isMine(op: PendingOperation): boolean {
    return op.user_id === undefined || op.user_id === this.userId;
  }

  private countByStatus(status: PendingOperation['status']) {
    return db.pendingOperations
      .where('status')
      .equals(status)
      .filter((op) => this.isMine(op))
      .count();
  }

  // Subscribe to sync state changes
  subscribe(listener: (state: SyncState) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  private notifyListeners() {
    this.listeners.forEach((l) => l(this.state));
  }

  private async updateState(partial: Partial<SyncState>) {
    this.state = { ...this.state, ...partial };
    this.state.pendingCount = await this.countByStatus('pending');
    this.state.failedCount = await this.countByStatus('failed');
    this.notifyListeners();
  }

  // Queue an operation for sync
  async queueOperation(
    operation: Omit<
      PendingOperation,
      'id' | 'created_at' | 'retry_count' | 'status' | 'user_id'
    >
  ) {
    // Sync replays the queue in this order, and a later change can depend on an
    // earlier one (an expense on the group it's in). Two made within the same
    // millisecond must not tie.
    const latest = await db.pendingOperations.orderBy('created_at').last();

    const op: PendingOperation = {
      ...operation,
      id: crypto.randomUUID(),
      created_at: Math.max(Date.now(), (latest?.created_at ?? 0) + 1),
      retry_count: 0,
      status: 'pending',
      ...(this.userId !== null && { user_id: this.userId })
    };

    await db.pendingOperations.add(op);
    await this.updateState({});

    // Attempt immediate sync if online
    if (navigator.onLine) {
      this.sync();
    }
  }

  // Main sync function
  async sync(): Promise<void> {
    if (this.syncInProgress || !navigator.onLine) return;

    this.syncInProgress = true;

    try {
      // One tab at a time. Otherwise two could send the same change, and
      // neither could tell an abandoned change from one the other is sending.
      if (navigator.locks) {
        await navigator.locks.request('splitwiser-sync', () => this.runSync());
      } else {
        await this.runSync();
      }
    } finally {
      this.syncInProgress = false;
    }
  }

  private async runSync(): Promise<void> {
    try {
      await this.updateState({ status: 'syncing' });

      // Nobody else is syncing, so a change still marked as being sent was cut
      // off, by the app closing, say. Whether it arrived is unknowable from
      // here; a possible duplicate can be seen and deleted, a lost one cannot.
      await db.pendingOperations
        .where('status')
        .equals('processing')
        .modify({ status: 'pending' });

      const operations = await db.pendingOperations
        .where('status')
        .equals('pending')
        .filter((op) => this.isMine(op))
        .sortBy('created_at');

      for (const op of operations) {
        await this.processOperation(op);
      }

      // Refresh cached data after sync (includes exchange rates for offline expenses)
      await this.refreshCachedData();

      await this.updateState({
        status: this.state.conflicts.length > 0 ? 'conflict' : 'idle',
        lastSync: Date.now(),
        errors: []
      });
    } catch (error) {
      if (error instanceof SyncUnavailable) {
        await this.updateState({ status: 'idle' });
        return;
      }
      await this.updateState({
        status: 'error',
        errors: [...this.state.errors, (error as Error).message]
      });
    }
  }

  private async processOperation(op: PendingOperation): Promise<void> {
    await db.pendingOperations.update(op.id, { status: 'processing' });

    try {
      const result = await this.executeOperation(op);

      if (result.success) {
        // Map temp ID to server ID if applicable
        if (result.serverId && typeof op.entity_id === 'string') {
          await db.idMappings.add({
            temp_id: op.entity_id,
            server_id: result.serverId,
            entity_type: op.entity_type,
            created_at: Date.now()
          });

          // Update local entity with server ID
          await this.updateEntityId(
            op.entity_type,
            op.entity_id,
            result.serverId
          );
        }

        // Remove from queue
        await db.pendingOperations.delete(op.id);
      } else if (result.conflict) {
        await db.pendingOperations.update(op.id, { status: 'conflict' });
        this.state.conflicts.push(op);
      }
    } catch (error) {
      if (error instanceof SyncUnavailable) {
        await db.pendingOperations.update(op.id, { status: 'pending' });
        throw error;
      }

      const retryCount = op.retry_count + 1;
      const isFinal = error instanceof RequestRejected && !error.retryable;

      if (isFinal || retryCount >= MAX_ATTEMPTS) {
        await db.pendingOperations.update(op.id, {
          status: 'failed',
          retry_count: retryCount,
          last_error: (error as Error).message
        });
      } else {
        await db.pendingOperations.update(op.id, {
          status: 'pending',
          retry_count: retryCount,
          last_error: (error as Error).message
        });
      }
    }
  }

  /**
   * Send a request as the signed-in user, refreshing an expired access token
   * once. Access tokens last 30 minutes, so after any real spell offline the
   * stored one has expired.
   */
  private async request(url: string, init: RequestInit): Promise<Response> {
    const send = async (token: string | null) => {
      try {
        return await fetch(url, {
          ...init,
          headers: {
            'Content-Type': 'application/json',
            ...(token && { Authorization: `Bearer ${token}` })
          }
        });
      } catch (error) {
        throw new SyncUnavailable((error as Error).message);
      }
    };

    const response = await send(localStorage.getItem('token'));
    if (response.status !== 401) return response;

    const token = await refreshAccessToken();
    if (!token) throw new SyncUnavailable('Not signed in');

    const retried = await send(token);
    if (retried.status === 401) throw new SyncUnavailable('Not signed in');
    return retried;
  }

  private async executeOperation(
    op: PendingOperation
  ): Promise<{ success: boolean; serverId?: number; conflict?: boolean }> {
    // Resolve any temp IDs in payload to server IDs
    const resolvedPayload = await this.resolveTempIds(op.payload);

    switch (op.type) {
      case 'CREATE_EXPENSE': {
        const response = await this.request(`${API_BASE_URL}/expenses`, {
          method: 'POST',
          body: JSON.stringify(resolvedPayload)
        });

        if (response.ok) {
          const expense = await response.json();
          return { success: true, serverId: expense.id };
        } else if (response.status === 409) {
          return { success: false, conflict: true };
        }
        throw new RequestRejected(`Failed to create expense`, response.status);
      }

      case 'UPDATE_EXPENSE': {
        const resolvedId = await this.resolveId(op.entity_id, 'expense');
        const response = await this.request(
          `${API_BASE_URL}/expenses/${resolvedId}`,
          {
            method: 'PUT',
            body: JSON.stringify(resolvedPayload)
          }
        );

        if (response.ok) {
          return { success: true };
        } else if (response.status === 409) {
          return { success: false, conflict: true };
        }
        throw new RequestRejected(`Failed to update expense`, response.status);
      }

      case 'DELETE_EXPENSE': {
        const resolvedId = await this.resolveId(op.entity_id, 'expense');
        const response = await this.request(
          `${API_BASE_URL}/expenses/${resolvedId}`,
          {
            method: 'DELETE'
          }
        );

        if (response.ok || response.status === 404) {
          return { success: true };
        }
        throw new RequestRejected(`Failed to delete expense`, response.status);
      }

      case 'CREATE_GROUP': {
        const response = await this.request(`${API_BASE_URL}/groups`, {
          method: 'POST',
          body: JSON.stringify(resolvedPayload)
        });

        if (response.ok) {
          const group = await response.json();
          return { success: true, serverId: group.id };
        } else if (response.status === 409) {
          return { success: false, conflict: true };
        }
        throw new RequestRejected(`Failed to create group`, response.status);
      }

      case 'UPDATE_GROUP': {
        const resolvedId = await this.resolveId(op.entity_id, 'group');
        const response = await this.request(`${API_BASE_URL}/groups/${resolvedId}`, {
          method: 'PUT',
          body: JSON.stringify(resolvedPayload)
        });

        if (response.ok) {
          return { success: true };
        } else if (response.status === 409) {
          return { success: false, conflict: true };
        }
        throw new RequestRejected(`Failed to update group`, response.status);
      }

      case 'DELETE_GROUP': {
        const resolvedId = await this.resolveId(op.entity_id, 'group');
        const response = await this.request(`${API_BASE_URL}/groups/${resolvedId}`, {
          method: 'DELETE'
        });

        if (response.ok || response.status === 404) {
          return { success: true };
        }
        throw new RequestRejected(`Failed to delete group`, response.status);
      }

      default:
        throw new Error(`Unknown operation type: ${op.type}`);
    }
  }

  private async resolveTempIds(payload: unknown): Promise<unknown> {
    if (typeof payload !== 'object' || payload === null) return payload;

    // Indexed by string key for both shapes; for an array the numeric keys
    // still land in the right slots at runtime.
    const resolved = (Array.isArray(payload) ? [] : {}) as Record<string, unknown>;

    for (const [key, value] of Object.entries(payload)) {
      if (typeof value === 'string' && value.match(/^[0-9a-f-]{36}$/)) {
        // Looks like a UUID, try to resolve it
        const mapping = await db.idMappings.get(value);
        resolved[key] = mapping ? mapping.server_id : value;
      } else if (typeof value === 'object') {
        resolved[key] = await this.resolveTempIds(value);
      } else {
        resolved[key] = value;
      }
    }

    return resolved;
  }

  private async resolveId(
    id: number | string,
    entityType: string
  ): Promise<number> {
    if (typeof id === 'number') return id;

    const mapping = await db.idMappings.get(id);
    if (mapping) return mapping.server_id;

    throw new Error(`Cannot resolve temp ID ${id} for ${entityType}`);
  }

  private async updateEntityId(
    entityType: string,
    tempId: string,
    serverId: number
  ) {
    switch (entityType) {
      case 'expense': {
        const expense = await db.expenses.get(tempId);
        if (expense) {
          await db.expenses.delete(tempId);
          await db.expenses.add({ ...expense, id: serverId, is_temp: false });
        }
        break;
      }
      case 'group': {
        const group = await db.groups.get(tempId);
        if (group) {
          await db.groups.delete(tempId);
          await db.groups.add({ ...group, id: serverId, is_temp: false });
        }
        break;
      }
    }
  }

  private async refreshCachedData() {
    const token = localStorage.getItem('token');
    if (!token) return;

    const headers = {
      Authorization: `Bearer ${token}`
    };

    // Refresh groups
    try {
      const response = await fetch(`${API_BASE_URL}/groups`, { headers });
      if (response.ok) {
        const groups = await response.json();
        // Merge, don't replace: GET /groups carries no members or guests, so
        // deleting and re-adding would strip the roster off every cached group
        // — and the next offline read would report a full group as empty.
        const nonTempGroups = await db.groups.filter(g => !g.is_temp).toArray();
        const { upserts, staleIds } = mergeCachedGroups(nonTempGroups, groups, Date.now());
        await db.transaction('rw', db.groups, async () => {
          if (staleIds.length > 0) await db.groups.bulkDelete(staleIds);
          await db.groups.bulkPut(upserts);
        });
      }
    } catch (e) {
      console.warn('Failed to refresh groups:', e);
    }

    // Refresh expenses (includes exchange rates for offline-created expenses)
    try {
      const response = await fetch(`${API_BASE_URL}/expenses`, { headers });
      if (response.ok) {
        const expenses = await response.json();
        // Delete all non-temp expenses
        const nonTempExpenses = await db.expenses.filter(e => !e.is_temp).toArray();
        await db.expenses.bulkDelete(nonTempExpenses.map(e => e.id));
        await db.expenses.bulkAdd(
          expenses.map((e: Omit<CachedExpense, 'cached_at' | 'is_temp' | 'local_version'>) => ({
            ...e,
            cached_at: Date.now(),
            is_temp: false,
            local_version: 1
          }))
        );
      }
    } catch (e) {
      console.warn('Failed to refresh expenses:', e);
    }

    // Refresh balances
    try {
      const response = await fetch(`${API_BASE_URL}/balances`, { headers });
      if (response.ok) {
        const data = await response.json();
        await db.balances.clear();
        await db.balances.bulkAdd(
          data.balances.map((b: Omit<CachedBalance, 'key' | 'cached_at'>) => ({
            ...b,
            key: `${b.user_id}_${b.currency}_${b.is_guest}`,
            cached_at: Date.now()
          }))
        );
      }
    } catch (e) {
      console.warn('Failed to refresh balances:', e);
    }
  }

  // Retry failed operations
  async retryFailed() {
    const failed = await db.pendingOperations
      .where('status')
      .equals('failed')
      .filter((op) => this.isMine(op))
      .toArray();

    for (const op of failed) {
      await db.pendingOperations.update(op.id, {
        status: 'pending',
        retry_count: 0
      });
    }

    await this.sync();
  }

  // Drop every change sync has given up on, and show what the server has
  async discardFailed() {
    const failed = await db.pendingOperations
      .where('status')
      .equals('failed')
      .filter((op) => this.isMine(op))
      .toArray();

    for (const op of failed) {
      await this.discardOperation(op.id);
    }

    await this.refreshCachedData();
  }

  // Discard a conflicted or failed operation
  async discardOperation(operationId: string) {
    const op = await db.pendingOperations.get(operationId);
    if (op) {
      await db.pendingOperations.delete(operationId);

      // Also remove the optimistic local data if it was a create
      if (op.type.startsWith('CREATE_') && typeof op.entity_id === 'string') {
        switch (op.entity_type) {
          case 'expense':
            await db.expenses.delete(op.entity_id);
            break;
          case 'group':
            await db.groups.delete(op.entity_id);
            break;
        }
      }

      this.state.conflicts = this.state.conflicts.filter(
        (c) => c.id !== operationId
      );
      await this.updateState({});
    }
  }
}

export const syncManager = new SyncManager();

// Auto-sync when coming online
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    syncManager.sync();
  });
}

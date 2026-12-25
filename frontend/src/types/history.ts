import type { ExpenseKind } from '../utils/expenseKind';

/** An amount in an expense's history, in the currency it had at the time. */
export interface HistoryMoney {
    cents: number;
    currency: string;
}

/** One thing an edit changed. Null means there was nothing on that side. */
export interface ExpenseChange {
    field: string;
    /** Whose share, or which item. */
    name?: string | null;
    /** On a share, when it belongs to an account rather than a guest. */
    user_id?: number | null;
    before: HistoryMoney | string | null;
    after: HistoryMoney | string | null;
}

export interface ExpenseEvent {
    action: 'created' | 'updated' | 'deleted' | 'restored';
    actor_id: number | null;
    actor_name: string;
    /** Null when the expense was added before history was kept. */
    created_at: string | null;
    changes: ExpenseChange[];
}

export interface DeletedExpense {
    id: number;
    description: string;
    amount: number;
    currency: string;
    date: string;
    group_id: number | null;
    icon?: string | null;
    kind?: ExpenseKind;
    is_settlement?: boolean;
    deleted_at: string;
    deleted_by_id: number | null;
    deleted_by_name: string;
    can_restore: boolean;
}

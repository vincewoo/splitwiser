import type { ExpenseSplitInput, SplitType } from './expense';
import type { EntryKind } from '../utils/expenseKind';

export type Frequency = 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'yearly';

/** An expense that adds itself on a schedule. */
export interface RecurringExpense {
    id: number;
    created_by_id: number;
    group_id: number | null;
    group_name: string | null;
    description: string;
    amount: number;
    currency: string;
    payer_id: number;
    payer_is_guest: boolean;
    payer_name: string;
    split_type: SplitType;
    splits: { user_id: number; is_guest: boolean; amount_owed: number; user_name: string }[];
    icon: string | null;
    notes: string | null;
    kind: EntryKind;
    frequency: Frequency;
    /** YYYY-MM-DD. Out of date while paused; resuming works out a new one. */
    next_date: string;
    last_date: string | null;
    active: boolean;
    /** Paused by the app: somebody on it can no longer be charged. */
    needs_attention: boolean;
}

/** Body of POST /recurring. `date` is the first one's date. */
export interface RecurringExpensePayload {
    description: string;
    amount: number;
    currency: string;
    date: string;
    payer_id: number;
    payer_is_guest: boolean;
    group_id: number | null;
    split_type: SplitType;
    splits: ExpenseSplitInput[];
    icon: string | null;
    notes: string;
    kind: EntryKind;
    frequency: Frequency;
    timezone: string;
}

/** Body of PATCH /recurring/{id}. Only future expenses change. */
export interface RecurringExpenseChanges {
    description?: string;
    amount?: number;
    frequency?: Frequency;
    next_date?: string;
}

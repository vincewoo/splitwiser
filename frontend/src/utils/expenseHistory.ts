import { formatDate, formatMoney, splitMethodLabel } from './formatters';
import type { ExpenseChange, ExpenseEvent, HistoryMoney } from '../types/history';

/**
 * An expense's history, in words. The server records what changed as fields
 * and values (backend/utils/expense_history.py); this is the one place they
 * become sentences.
 */

const KIND_LABEL: Record<string, string> = {
    expense: 'expense',
    settlement: 'settlement',
    income: 'money received',
};

const VERB: Record<ExpenseEvent['action'], string> = {
    created: 'added',
    updated: 'changed',
    deleted: 'deleted',
    restored: 'restored',
};

const isMoney = (value: ExpenseChange['before']): value is HistoryMoney =>
    typeof value === 'object' && value !== null;

/** A recorded value as it reads on screen. */
function valueText(field: string, value: ExpenseChange['before']): string {
    if (value === null || value === undefined) return 'nothing';
    if (isMoney(value)) return formatMoney(value.cents, value.currency);
    switch (field) {
        case 'date':
            return formatDate(value, { year: 'numeric', month: 'short', day: 'numeric' });
        case 'kind':
            return KIND_LABEL[value] ?? value;
        case 'split_type':
            return splitMethodLabel(value).toLowerCase();
        case 'description':
        case 'notes':
            return `“${value}”`;
        default:
            return value;
    }
}

/** "You" for the viewer, otherwise the name the server gave. */
export const actorName = (id: number | null, name: string, currentUserId?: number): string =>
    id !== null && id === currentUserId ? 'You' : name;

/** "Carol deleted this". */
export const eventTitle = (event: ExpenseEvent, currentUserId?: number): string =>
    `${actorName(event.actor_id, event.actor_name, currentUserId)} ${VERB[event.action] ?? 'changed'} this`;

/** When something happened, to the minute, in the viewer's own time zone. */
export const formatEventTime = (iso: string): string =>
    formatDate(iso, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
    });

/** One change as a sentence: "Amount changed from $30.00 to $45.00". */
export function describeChange(change: ExpenseChange, currentUserId?: number): string {
    const { field, before, after } = change;
    const was = valueText(field, before);
    const now = valueText(field, after);
    const name = change.name ?? '';

    /** For a thing that can be there or not. */
    const presence = (label: string) =>
        before === null
            ? `${label} added: ${now}`
            : after === null
              ? `${label} removed: ${was}`
              : `${label} changed from ${was} to ${now}`;

    switch (field) {
        case 'description':
            return `Renamed from ${was} to ${now}`;
        case 'share': {
            const mine = change.user_id != null && change.user_id === currentUserId;
            if (before === null) return `${mine ? 'You were' : `${name} was`} added, with a share of ${now}`;
            if (after === null) return `${mine ? 'You were' : `${name} was`} taken off, with a share of ${was}`;
            return `${mine ? 'Your' : `${name}’s`} share changed from ${was} to ${now}`;
        }
        case 'item':
            return presence(`Item “${name}”`);
        case 'item_people':
            return `“${name}” is now for ${after ?? 'nobody'}, was for ${before ?? 'nobody'}`;
        case 'receipt':
            return before === null ? 'Receipt added' : after === null ? 'Receipt removed' : 'Receipt replaced';
        case 'notes':
            return presence('Notes');
        case 'icon':
            return presence('Icon');
        default: {
            const label = { amount: 'Amount', date: 'Date', payer: 'Payer', kind: 'Type', split_type: 'Split' }[field];
            return `${label ?? 'Details'} changed from ${was} to ${now}`;
        }
    }
}

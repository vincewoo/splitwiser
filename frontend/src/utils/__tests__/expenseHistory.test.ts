import { describe, expect, it } from 'vitest';
import { describeChange, eventTitle } from '../expenseHistory';
import type { ExpenseChange } from '../../types/history';

const usd = (cents: number) => ({ cents, currency: 'USD' });
const say = (change: ExpenseChange) => describeChange(change, 1);

describe('describeChange', () => {
    it.each<[string, ExpenseChange]>([
        ['Amount changed from $30.00 to €45.00',
            { field: 'amount', before: usd(3000), after: { cents: 4500, currency: 'EUR' } }],
        ['Renamed from “Pizza” to “Pizza night”',
            { field: 'description', before: 'Pizza', after: 'Pizza night' }],
        ['Date changed from Dec 1, 2026 to Dec 3, 2026',
            { field: 'date', before: '2026-12-01', after: '2026-12-03' }],
        ['Payer changed from Ann to Bob', { field: 'payer', before: 'Ann', after: 'Bob' }],
        ['Type changed from expense to settlement', { field: 'kind', before: 'expense', after: 'settlement' }],
        ['Split changed from equally to by percentage', { field: 'split_type', before: 'EQUAL', after: 'PERCENT' }],
        ['Notes added: “From the corner place”', { field: 'notes', before: null, after: 'From the corner place' }],
        ['Notes removed: “Old”', { field: 'notes', before: 'Old', after: null }],
        ['Receipt replaced', { field: 'receipt', before: '/a.jpg', after: '/b.jpg' }],
        ['Your share changed from $15.00 to $20.00',
            { field: 'share', name: 'Vince', user_id: 1, before: usd(1500), after: usd(2000) }],
        ['Bob’s share changed from $15.00 to $20.00',
            { field: 'share', name: 'Bob', user_id: 2, before: usd(1500), after: usd(2000) }],
        // A guest has no user id, so is never mistaken for the viewer.
        ['Gus was added, with a share of $5.00',
            { field: 'share', name: 'Gus', user_id: null, before: null, after: usd(500) }],
        ['You were taken off, with a share of $5.00',
            { field: 'share', name: 'Vince', user_id: 1, before: usd(500), after: null }],
        ['Item “Fries” added: $6.00', { field: 'item', name: 'Fries', before: null, after: usd(600) }],
        ['“Fries” is now for Bob, was for nobody',
            { field: 'item_people', name: 'Fries', before: null, after: 'Bob' }],
        // A field a newer server knows about and this build does not.
        ['Details changed from a to b', { field: 'mystery', before: 'a', after: 'b' }],
    ])('%s', (sentence, change) => {
        expect(say(change)).toBe(sentence);
    });
});

describe('eventTitle', () => {
    it('says You for the viewer and names anybody else', () => {
        const event = { action: 'deleted', actor_name: 'Bob', created_at: null, changes: [] } as const;
        expect(eventTitle({ ...event, actor_id: 1, changes: [] }, 1)).toBe('You deleted this');
        expect(eventTitle({ ...event, actor_id: 2, changes: [] }, 1)).toBe('Bob deleted this');
    });
});

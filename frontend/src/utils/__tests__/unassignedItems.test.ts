// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { ExpenseItem } from '../../types/expense';
import { getUnassignedItemsWarning } from '../unassignedItems';

const item = (description: string, price: number, assigned = false, is_tax_tip = false): ExpenseItem => ({
    description,
    price,
    is_tax_tip,
    assignments: assigned ? [{ user_id: 1, is_guest: false }] : [],
});

describe('getUnassignedItemsWarning', () => {
    it('says nothing when every line has somebody', () => {
        expect(getUnassignedItemsWarning('ITEMIZED', [item('Beer', 800, true)], 'USD', 'You')).toBeNull();
    });

    it('says nothing for a split that is not by item', () => {
        expect(getUnassignedItemsWarning('EQUAL', [item('Beer', 800)], 'USD', 'You')).toBeNull();
    });

    it('never counts tax or tip, which follow the items rather than being assigned', () => {
        const items = [item('Beer', 800, true), item('Tax', 80, false, true), item('Tip', 160, false, true)];
        expect(getUnassignedItemsWarning('ITEMIZED', items, 'USD', 'You')).toBeNull();
    });

    it('names the line, its price and who would carry it', () => {
        const warning = getUnassignedItemsWarning(
            'ITEMIZED', [item('Nachos', 1200), item('Beer', 800, true)], 'USD', 'You',
        );
        expect(warning).not.toBeNull();
        expect(warning!.items.map(i => i.description)).toEqual(['Nachos']);
        expect(warning!.title).toBe('Nobody had Nachos');
        expect(warning!.message).toContain("Nachos ($12.00) isn't assigned to anyone, so you would cover it.");
        expect(warning!.message).toContain('or save with you covering it');
        expect(warning!.confirmText).toBe('Save anyway');
        expect(warning!.cancelText).toBe('Go back');
    });

    it('lists several lines and their total', () => {
        const warning = getUnassignedItemsWarning(
            'ITEMIZED', [item('Nachos', 1200), item('Fries', 500), item('Wings', 900)], 'USD', 'Carol',
        );
        expect(warning!.title).toBe('Nobody had 3 items');
        expect(warning!.message).toContain(
            "Nachos ($12.00), Fries ($5.00) and Wings ($9.00) aren't assigned to anyone, " +
            'so Carol would cover them, $26.00 in all.',
        );
    });

    it('falls back to "the payer" when the payer cannot be named', () => {
        const warning = getUnassignedItemsWarning('ITEMIZED', [item('Nachos', 1200)], 'USD', null);
        expect(warning!.message).toContain('so the payer would cover it');
    });

    it('uses the expense currency', () => {
        const warning = getUnassignedItemsWarning('ITEMIZED', [item('Wurst', 650)], 'EUR', 'You');
        expect(warning!.message).toContain('Wurst (€6.50)');
    });
});

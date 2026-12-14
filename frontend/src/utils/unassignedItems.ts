import type { ExpenseItem } from '../types/expense';
import { formatMoney } from './formatters';

/**
 * The confirm shown when an itemized expense is saved with lines nobody had.
 * Shaped here rather than in the modals so the add and edit flows say exactly
 * the same thing (the same pattern as exactTotalAdjustment.ts).
 */
export interface UnassignedItemsWarning {
    /** The lines nobody is on, in list order. */
    items: ExpenseItem[];
    title: string;
    message: string;
    confirmText: string;
    cancelText: string;
}

/**
 * An itemized line with nobody on it is not split at all: no share is built
 * for it, so its whole cost stays with whoever paid. The server allows that
 * on purpose (it flags such an expense `has_unknown_assignments`), and it is
 * occasionally what is meant — a line the payer had alone without ticking
 * themselves. But far more often a line was simply missed, and the form used
 * to save it without a word, moving money onto the payer nobody had agreed to.
 *
 * So the save stops and says which lines, for how much, and who would carry
 * them; the person either goes back to assign them or saves knowingly.
 *
 * Tax and tip lines carry no assignments of their own (they follow the items
 * in proportion), so they never count. Returns null when there is nothing to
 * warn about: another split type, or every line has somebody.
 *
 * `payerName` is the payer as the form names them: "You" for the signed-in
 * user, otherwise their name. Null when the payer cannot be named.
 */
/** What either flow needs of a line: the editor's and the stored shape both fit. */
type ItemLine = Pick<ExpenseItem, 'description' | 'price' | 'is_tax_tip'> & { assignments: unknown[] };

/** The lines nobody had, and the phrases both the confirm and the note use. */
function describeUnassigned<T extends ItemLine>(items: T[], currency: string, payerName: string | null) {
    const unassigned = items.filter(item => !item.is_tax_tip && item.assignments.length === 0);
    if (unassigned.length === 0) return null;

    const line = (item: T) => `${item.description || 'An unnamed item'} (${formatMoney(item.price, currency)})`;
    const one = unassigned.length === 1;
    const listed = one
        ? line(unassigned[0])
        : `${unassigned.slice(0, -1).map(line).join(', ')} and ${line(unassigned[unassigned.length - 1])}`;
    const totalCents = unassigned.reduce((sum, item) => sum + item.price, 0);

    const who = payerName === null ? 'the payer' : payerName === 'You' ? 'you' : payerName;
    const cost = one ? 'it' : `them, ${formatMoney(totalCents, currency)} in all`;
    return { unassigned, one, listed, who, cost };
}

export const getUnassignedItemsWarning = (
    splitType: string,
    items: ExpenseItem[],
    currency: string,
    payerName: string | null,
): UnassignedItemsWarning | null => {
    if (splitType !== 'ITEMIZED') return null;
    const described = describeUnassigned(items, currency, payerName);
    if (!described) return null;
    const { unassigned, one, listed, who, cost } = described;

    return {
        items: unassigned,
        title: one ? `Nobody had ${unassigned[0].description || 'this item'}` : `Nobody had ${unassigned.length} items`,
        message:
            `${listed} ${one ? "isn't" : "aren't"} assigned to anyone, so ${who} would cover ${cost}.\n\n` +
            `Go back and choose who had ${one ? 'it' : 'them'}, or save with ${who} covering ${one ? 'it' : 'them'}.`,
        confirmText: 'Save anyway',
        cancelText: 'Go back',
    };
};

/**
 * The same fact, stated on a saved expense: the server flags one saved with
 * lines nobody had (`has_unknown_assignments`), and the expense's details
 * say which lines and who is carrying them, so a missed line can be noticed
 * after the fact and not only at save time.
 *
 * Present tense, since it has already happened: "so Mia covers it".
 */
export const unassignedItemsNote = (
    splitType: string,
    items: ItemLine[],
    currency: string,
    payerName: string | null,
): string | null => {
    if (splitType !== 'ITEMIZED') return null;
    const described = describeUnassigned(items, currency, payerName);
    if (!described) return null;
    const { one, listed, who, cost } = described;
    const covers = who === 'you' ? 'cover' : 'covers';
    return `${listed} ${one ? "isn't" : "aren't"} assigned to anyone, so ${who} ${covers} ${cost}. ` +
        `Edit the expense to choose who had ${one ? 'it' : 'them'}.`;
};

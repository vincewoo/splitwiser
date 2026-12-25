import type { ReceiptLine } from './receiptReconciliation';

export interface DescribedLine extends ReceiptLine {
    description: string;
}

/** The figures printed once per receipt, however many photos it takes. */
export interface ReceiptAmounts {
    tax: number | null;
    tip: number | null;
    total: number | null;
    receiptPath: string;
}

/** What is already in hand when another part of the same receipt is scanned. */
export interface ReceiptPart<Line extends DescribedLine = DescribedLine> extends ReceiptAmounts {
    items: Line[];
}

const printed = (amount: number | null): boolean => amount !== null && amount > 0;

/**
 * Tax, tip and total across two photos of one receipt.
 *
 * They are printed once, usually on the last part, so whichever photo shows a
 * figure supplies it, the newer one if both do. Never summed: a figure caught
 * in two overlapping photos is still one figure. A zero only counts when
 * nothing else was read, since the scan can report one for a line it can't see.
 *
 * An expense keeps a single receipt image, so it is the photo showing the
 * total, or the first until one does.
 */
export function mergeReceiptAmounts(
    before: ReceiptAmounts | null,
    next: ReceiptAmounts
): ReceiptAmounts {
    if (!before) return next;
    const pick = (older: number | null, newer: number | null) =>
        printed(newer) ? newer : older ?? newer;
    return {
        tax: pick(before.tax, next.tax),
        tip: pick(before.tip, next.tip),
        total: pick(before.total, next.total),
        receiptPath:
            printed(next.total) || !before.receiptPath ? next.receiptPath : before.receiptPath,
    };
}

const lineKey = (line: DescribedLine) =>
    `${line.description.trim().replace(/\s+/g, ' ').toLowerCase()}|${line.price}`;

/**
 * How many lines at the start of `next` repeat the end of `before`: the strip
 * two overlapping photos both caught.
 *
 * Only a run joining the two is counted, so the same dish ordered twice
 * elsewhere on the bill is left alone. It can still be a real second order
 * that fell on the join, so callers ask rather than drop the lines.
 */
export function countRepeatedLines(before: DescribedLine[], next: DescribedLine[]): number {
    const tail = before.map(lineKey);
    const head = next.map(lineKey);
    for (let length = Math.min(tail.length, head.length); length > 0; length--) {
        const start = tail.length - length;
        if (head.slice(0, length).every((key, i) => key === tail[start + i])) return length;
    }
    return 0;
}

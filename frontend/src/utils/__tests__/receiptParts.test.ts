import { describe, it, expect } from 'vitest';
import { countRepeatedLines, mergeReceiptAmounts } from '../receiptParts';

const line = (description: string, price: number) => ({ description, price });
const amounts = (tax: number | null, tip: number | null, total: number | null, receiptPath: string) =>
    ({ tax, tip, total, receiptPath });

describe('mergeReceiptAmounts', () => {
    it('takes a first scan as it is', () => {
        const scan = amounts(0, null, 500, '/a.jpg');
        expect(mergeReceiptAmounts(null, scan)).toEqual(scan);
    });

    it('takes the totals from the last part, and its photo', () => {
        expect(mergeReceiptAmounts(amounts(null, null, null, '/a.jpg'), amounts(320, 500, 4000, '/b.jpg')))
            .toEqual(amounts(320, 500, 4000, '/b.jpg'));
    });

    it('keeps figures the new part does not show', () => {
        expect(mergeReceiptAmounts(amounts(320, 500, 4000, '/a.jpg'), amounts(null, 0, null, '/b.jpg')))
            .toEqual(amounts(320, 500, 4000, '/a.jpg'));
    });

    it('never sums a figure both photos show', () => {
        const both = mergeReceiptAmounts(amounts(320, null, 4000, '/a.jpg'), amounts(320, null, 4000, '/b.jpg'));
        expect([both.tax, both.total]).toEqual([320, 4000]);
    });

    it('takes the new photo when there was none', () => {
        expect(mergeReceiptAmounts(amounts(null, null, null, ''), amounts(null, null, null, '/b.jpg')).receiptPath)
            .toBe('/b.jpg');
    });
});

describe('countRepeatedLines', () => {
    const before = [line('Burger', 1500), line('Fries', 500), line('Salad', 1200)];

    it('counts the run shared by the end of one part and the start of the next', () => {
        expect(countRepeatedLines(before, [line('fries ', 500), line('SALAD', 1200), line('Tea', 300)])).toBe(2);
    });

    it('ignores a repeat that is not at the join', () => {
        expect(countRepeatedLines(before, [line('Tea', 300), line('Salad', 1200)])).toBe(0);
        expect(countRepeatedLines(before, [line('Burger', 1500)])).toBe(0);
    });

    it('needs the price to match too', () => {
        expect(countRepeatedLines(before, [line('Salad', 900)])).toBe(0);
    });

    it('is zero with nothing on either side', () => {
        expect(countRepeatedLines([], before)).toBe(0);
        expect(countRepeatedLines(before, [])).toBe(0);
    });
});

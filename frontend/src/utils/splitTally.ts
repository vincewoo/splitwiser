import { formatMoney } from './formatters';
import { parseSplitValue } from './expenseCalculations';

/**
 * The running total under an Exact or Percent split: how much of the bill is
 * still to hand out, or how far past it the figures have gone.
 *
 * The tolerances match the checks Save makes (a cent under Exact, a tenth of
 * a percent under Percent), so the line says "adds up" exactly when Save
 * would accept the figures.
 */
export type SplitTallyState = 'left' | 'over' | 'done' | 'untotalled';

export interface SplitTally {
    state: SplitTallyState;
    text: string;
}

const formatPercent = (value: number): string =>
    `${Number(value.toFixed(2))}%`;

export function splitTally(
    splitType: string,
    totalCents: number | null,
    keys: string[],
    splitDetails: { [key: string]: string | number },
    currency: string,
): SplitTally | null {
    if (splitType === 'EXACT') {
        const sum = keys.reduce((acc, key) => acc + Math.round(parseSplitValue(splitDetails[key]) * 100), 0);
        if (totalCents == null || totalCents <= 0) {
            return { state: 'untotalled', text: `${formatMoney(sum, currency)} assigned` };
        }
        const gap = totalCents - sum;
        if (Math.abs(gap) <= 1) return { state: 'done', text: `Adds up to ${formatMoney(totalCents, currency)}` };
        return gap > 0
            ? { state: 'left', text: `${formatMoney(gap, currency)} left of ${formatMoney(totalCents, currency)}` }
            : { state: 'over', text: `${formatMoney(-gap, currency)} over ${formatMoney(totalCents, currency)}` };
    }
    if (splitType === 'PERCENT') {
        const sum = keys.reduce((acc, key) => acc + parseSplitValue(splitDetails[key]), 0);
        const gap = 100 - sum;
        if (Math.abs(gap) <= 0.1) return { state: 'done', text: 'Adds up to 100%' };
        return gap > 0
            ? { state: 'left', text: `${formatPercent(gap)} left` }
            : { state: 'over', text: `${formatPercent(-gap)} over 100%` };
    }
    return null;
}

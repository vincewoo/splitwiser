import type { Frequency } from '../types/recurring';
import { formatDate } from './formatters';

/** Every frequency, in the order the pickers offer them. */
export const FREQUENCY_OPTIONS: { value: Frequency; label: string }[] = [
    { value: 'weekly', label: 'Every week' },
    { value: 'biweekly', label: 'Every 2 weeks' },
    { value: 'monthly', label: 'Every month' },
    { value: 'quarterly', label: 'Every 3 months' },
    { value: 'yearly', label: 'Every year' },
];

export const frequencyLabel = (frequency: Frequency): string =>
    FREQUENCY_OPTIONS.find((option) => option.value === frequency)?.label ?? 'Repeats';

const STEP: Record<Frequency, { unit: 'days' | 'months'; count: number }> = {
    weekly: { unit: 'days', count: 7 },
    biweekly: { unit: 'days', count: 14 },
    monthly: { unit: 'months', count: 1 },
    quarterly: { unit: 'months', count: 3 },
    yearly: { unit: 'months', count: 12 },
};

const DAY_MS = 86_400_000;

// Dates are read and written as UTC midnight throughout, so a daylight-saving
// change can never shift one by a day.
const parse = (iso: string): number => Date.parse(`${iso}T00:00:00Z`);
const format = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

const addDays = (iso: string, days: number): string => format(parse(iso) + days * DAY_MS);

/** Moved by whole months, held to the last day of a short one. */
const addMonths = (iso: string, months: number): string => {
    const [year, month, day] = iso.split('-').map(Number);
    const lastDay = new Date(Date.UTC(year, month + months, 0)).getUTCDate();
    return format(Date.UTC(year, month - 1 + months, Math.min(day, lastDay)));
};

/**
 * The first date in the pattern later than `after`, always counted from
 * `start` so the 31st survives a February. Port of
 * backend/utils/recurring.py::next_occurrence; the server decides what is
 * added, this only says so before saving.
 */
export const nextOccurrence = (start: string, frequency: Frequency, after: string): string => {
    if (start > after) return start;
    const { unit, count } = STEP[frequency];
    if (unit === 'days') {
        const steps = Math.floor((parse(after) - parse(start)) / DAY_MS / count) + 1;
        return addDays(start, steps * count);
    }
    const [startYear, startMonth] = start.split('-').map(Number);
    const [afterYear, afterMonth] = after.split('-').map(Number);
    const months = (afterYear - startYear) * 12 + afterMonth - startMonth;
    let steps = Math.floor(months / count);
    while (addMonths(start, steps * count) <= after) steps += 1;
    return addMonths(start, steps * count);
};

/** What saving a repeating expense will do, said before it is saved. */
export const repeatPreview = (start: string, frequency: Frequency, today: string): string => {
    const every = frequencyLabel(frequency).toLowerCase();
    if (start > today) return `The first one is added on ${formatDate(start)}, then ${every}.`;
    const yesterday = addDays(today, -1);
    const next = nextOccurrence(start, frequency, start > yesterday ? start : yesterday);
    return `Added now and again on ${formatDate(next)}, then ${every}.`;
};

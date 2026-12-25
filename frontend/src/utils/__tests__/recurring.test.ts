import { describe, expect, it } from 'vitest';
import { nextOccurrence, repeatPreview } from '../recurring';
import type { Frequency } from '../../types/recurring';

describe('nextOccurrence', () => {
    // The same cases as backend/tests/test_utils_recurring.py: the preview
    // must name the date the server will use.
    const cases: [string, Frequency, string, string][] = [
        ['2027-01-15', 'monthly', '2027-01-01', '2027-01-15'],
        ['2027-01-01', 'weekly', '2027-01-01', '2027-01-08'],
        ['2027-01-01', 'weekly', '2027-01-07', '2027-01-08'],
        ['2027-01-01', 'biweekly', '2027-01-08', '2027-01-15'],
        ['2027-01-15', 'monthly', '2027-01-15', '2027-02-15'],
        ['2027-01-15', 'monthly', '2027-03-14', '2027-03-15'],
        ['2026-12-01', 'monthly', '2026-12-01', '2027-01-01'],
        ['2026-11-30', 'quarterly', '2026-11-30', '2027-02-28'],
        ['2026-11-30', 'quarterly', '2027-02-28', '2027-05-30'],
        ['2027-01-31', 'monthly', '2027-01-31', '2027-02-28'],
        ['2027-01-31', 'monthly', '2027-02-28', '2027-03-31'],
        ['2024-02-29', 'yearly', '2024-02-29', '2025-02-28'],
        ['2024-02-29', 'yearly', '2027-02-28', '2028-02-29'],
    ];
    it.each(cases)('%s %s after %s is %s', (start, frequency, after, expected) => {
        expect(nextOccurrence(start, frequency, after)).toBe(expected);
    });
});

describe('repeatPreview', () => {
    it('says today’s is added now, and when the next one comes', () => {
        expect(repeatPreview('2027-01-31', 'monthly', '2027-01-31')).toBe(
            'Added now and again on February 28, 2027, then every month.'
        );
    });

    it('says a future one waits', () => {
        expect(repeatPreview('2027-02-01', 'weekly', '2027-01-15')).toBe(
            'The first one is added on February 1, 2027, then every week.'
        );
    });

    it('skips the dates between a past start and today', () => {
        expect(repeatPreview('2026-09-20', 'monthly', '2027-01-15')).toBe(
            'Added now and again on January 20, 2027, then every month.'
        );
    });
});

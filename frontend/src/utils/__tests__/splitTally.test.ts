import { describe, expect, it } from 'vitest';
import { splitTally } from '../splitTally';

const keys = ['user_1', 'user_2', 'guest_3'];

describe('splitTally', () => {
    it('says how much of an Exact total is left', () => {
        expect(splitTally('EXACT', 10000, keys, { user_1: '50', user_2: '20' }, 'USD'))
            .toEqual({ state: 'left', text: '$30.00 left of $100.00' });
    });

    it('says how far an Exact split runs over', () => {
        expect(splitTally('EXACT', 10000, keys, { user_1: '50', user_2: '20', guest_3: '40.5' }, 'USD'))
            .toEqual({ state: 'over', text: '$10.50 over $100.00' });
    });

    it('calls an Exact split done within the cent Save allows', () => {
        expect(splitTally('EXACT', 10000, keys, { user_1: '33.33', user_2: '33.33', guest_3: '33.33' }, 'USD'))
            .toEqual({ state: 'done', text: 'Adds up to $100.00' });
    });

    it('counts only the people on the split, and treats junk as zero', () => {
        expect(splitTally('EXACT', 10000, ['user_1'], { user_1: '60', user_9: '40', guest_3: 'abc' }, 'USD'))
            .toEqual({ state: 'left', text: '$40.00 left of $100.00' });
    });

    it('reports what is assigned before a total is typed', () => {
        expect(splitTally('EXACT', null, keys, { user_1: '12.5' }, 'EUR'))
            .toEqual({ state: 'untotalled', text: '€12.50 assigned' });
    });

    it('says how many percent are left, without float noise', () => {
        expect(splitTally('PERCENT', null, keys, { user_1: '33.33', user_2: '33.33' }, 'USD'))
            .toEqual({ state: 'left', text: '33.34% left' });
    });

    it('says how far Percent runs over, and when it adds up', () => {
        expect(splitTally('PERCENT', 10000, keys, { user_1: '60', user_2: '50' }, 'USD'))
            .toEqual({ state: 'over', text: '10% over 100%' });
        expect(splitTally('PERCENT', 10000, keys, { user_1: '33.33', user_2: '33.33', guest_3: '33.34' }, 'USD'))
            .toEqual({ state: 'done', text: 'Adds up to 100%' });
    });

    it('has nothing to say about Shares', () => {
        expect(splitTally('SHARES', 10000, keys, { user_1: '2' }, 'USD')).toBeNull();
    });
});

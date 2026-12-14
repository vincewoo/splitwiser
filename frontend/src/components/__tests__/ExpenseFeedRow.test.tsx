import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import ExpenseFeedRow from '../ExpenseFeedRow';
import type { FeedExpense } from '../../hooks/useExpenseFeed';

const bar: FeedExpense = {
    id: 1,
    description: 'Bar',
    amount: 2000,
    currency: 'USD',
    date: '2026-04-17',
    payer_id: 1,
    group_id: 1,
};

describe('ExpenseFeedRow', () => {
    it('flags an expense saved with a line nobody had', () => {
        render(<ExpenseFeedRow expense={{ ...bar, has_unknown_assignments: true }} payerName={() => 'You paid'} onClick={() => {}} />);
        expect(screen.getByRole('button', { name: /Bar unassigned items/ })).toBeInTheDocument();
    });

    it('says nothing when every line has somebody', () => {
        render(<ExpenseFeedRow expense={bar} payerName={() => 'You paid'} onClick={() => {}} />);
        expect(screen.queryByText('unassigned')).toBeNull();
    });
});

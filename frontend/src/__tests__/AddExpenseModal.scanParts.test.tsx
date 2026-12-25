import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import AddExpenseModal from '../AddExpenseModal';
import { offlineExpensesApi } from '../services/offlineApi';

// A second scan from the expense form joins the lines already there, with the
// people already put on them.

vi.mock('../services/offlineApi', () => ({
    offlineGroupsApi: { getById: vi.fn() },
    offlineExpensesApi: { create: vi.fn(async () => ({ success: true })) },
}));
vi.mock('../AuthContext', () => ({
    useAuth: () => ({ user: { id: 1, email: 'you@example.com', full_name: 'You' }, loading: false }),
}));
vi.mock('../contexts/SyncContext', () => ({ useSync: () => ({ isOnline: true }) }));
vi.mock('../hooks/useCurrencyPreferences', () => ({
    useCurrencyPreferences: () => ({
        sortedCurrencies: [{ code: 'USD', name: 'US Dollar', flag: '🇺🇸' }],
        recordCurrencyUsage: vi.fn(),
        hasRecentCurrencies: false,
    }),
}));

let scannerProps: { existing: unknown };
let result: unknown[];
vi.mock('../ReceiptScanner', () => ({
    default: (props: { existing: unknown; onItemsDetected: (...args: unknown[]) => void }) => {
        scannerProps = props;
        return <button type="button" onClick={() => props.onItemsDetected(...result)}>Finish scan</button>;
    },
}));

const scan = (...args: unknown[]) => {
    result = args;
    fireEvent.click(screen.getByRole('button', { name: 'Scan a receipt' }));
    fireEvent.click(screen.getByRole('button', { name: 'Finish scan' }));
};
const wings = { description: 'Wings', price: 1000 };
const beer = { description: 'Beer', price: 700 };

describe('AddExpenseModal, scanning a second part', () => {
    beforeEach(() => {
        vi.mocked(offlineExpensesApi.create).mockClear();
        render(
            <AddExpenseModal isOpen onClose={vi.fn()} onExpenseAdded={vi.fn()} friends={[]} groups={[]} />
        );
        scan([wings], '/1.jpg', null, 200, null, false);
        fireEvent.click(screen.getByRole('button', { name: 'You' }));
    });

    it('keeps the first lines and who is on them', async () => {
        scan([beer], '/2.jpg', 100, 200, 2000, true);
        expect(scannerProps.existing).toMatchObject({
            items: [wings], tax: null, tip: 200, total: null, receiptPath: '/1.jpg',
        });

        // Wings is still assigned; only Beer is left to give out.
        fireEvent.click(screen.getAllByRole('button', { name: 'You' })[1]);
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(offlineExpensesApi.create).toHaveBeenCalledTimes(1));
        const payload = vi.mocked(offlineExpensesApi.create).mock.calls[0][0];
        expect(payload).toMatchObject({ amount: 2000, receipt_image_path: '/2.jpg' });
        const lines = payload.items!.filter(item => !item.is_tax_tip);
        expect(lines.map(item => [item.description, item.assignments.length])).toEqual([
            ['Wings', 1],
            ['Beer', 1],
        ]);
    });

    it('replaces them when the scan starts over', () => {
        scan([beer], '/2.jpg', null, null, 700, false);
        expect(screen.queryByText(/Wings/)).not.toBeInTheDocument();
        expect(screen.getAllByText(/Beer/).length).toBeGreaterThan(0);
    });
});

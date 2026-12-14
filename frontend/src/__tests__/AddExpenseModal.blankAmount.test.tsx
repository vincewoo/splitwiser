import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import AddExpenseModal from '../AddExpenseModal';
import { offlineGroupsApi, offlineExpensesApi } from '../services/offlineApi';

// GET /groups omits members and guests, so the modal has to fetch the picked
// group before it can offer anyone. These tests pin that down: they hand the
// modal exactly the members-less shape the list endpoint returns.
vi.mock('../services/offlineApi', () => ({
    offlineGroupsApi: { getById: vi.fn() },
    offlineExpensesApi: { create: vi.fn() },
}));

vi.mock('../AuthContext', () => ({
    useAuth: () => ({ user: { id: 1, email: 'you@example.com', full_name: 'You' }, loading: false }),
}));

vi.mock('../contexts/SyncContext', () => ({ useSync: () => ({ isOnline: true }) }));

vi.mock('../hooks/useCurrencyPreferences', () => ({
    useCurrencyPreferences: () => ({
        sortedCurrencies: [
            { code: 'USD', name: 'US Dollar', flag: '🇺🇸' },
            { code: 'EUR', name: 'Euro', flag: '🇪🇺' },
            { code: 'JPY', name: 'Japanese Yen', flag: '🇯🇵' },
        ],
        recordCurrencyUsage: vi.fn(),
        hasRecentCurrencies: false,
    }),
}));

vi.mock('../ReceiptScanner', () => ({ default: () => null }));


// A blank amount used to save a $0.00 expense without a word (found by the
// e2e suite: e2e/expenses.spec.ts, "an expense needs an amount").
/** What GET /groups lists (no roster), and what GET /groups/10 returns. */
const listed = { id: 10, name: 'Flat', created_by_id: 1, default_currency: 'USD' };
const group = {
    ...listed,
    members: [{ id: 1, user_id: 1, full_name: 'You', email: 'you@example.com' }],
    guests: [],
};

const renderModal = () =>
    render(
        <AddExpenseModal
            isOpen
            onClose={vi.fn()}
            onExpenseAdded={vi.fn()}
            friends={[]}
            groups={[listed]}
            preselectedGroupId={10}
        />
    );

describe('AddExpenseModal amount', () => {
    beforeEach(() => {
        vi.mocked(offlineGroupsApi.getById).mockReset().mockResolvedValue(group);
        vi.mocked(offlineExpensesApi.create).mockReset()
            .mockResolvedValue({ success: true, data: {}, offline: false });
    });

    it('refuses to save with the amount left blank, and says why', async () => {
        renderModal();
        await waitFor(() => expect(offlineGroupsApi.getById).toHaveBeenCalled());
        fireEvent.change(screen.getByLabelText(/Description/i), { target: { value: 'Mystery' } });
        fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));

        expect(await screen.findByText('Enter an amount greater than zero.')).toBeInTheDocument();
        expect(offlineExpensesApi.create).not.toHaveBeenCalled();
    });

    it('still saves once an amount is entered', async () => {
        renderModal();
        await waitFor(() => expect(offlineGroupsApi.getById).toHaveBeenCalled());
        fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '12.50' } });
        fireEvent.change(screen.getByLabelText(/Description/i), { target: { value: 'Lunch' } });
        fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));

        await waitFor(() => expect(offlineExpensesApi.create).toHaveBeenCalledTimes(1));
        expect(vi.mocked(offlineExpensesApi.create).mock.calls[0][0]).toMatchObject({ amount: 1250 });
    });
});

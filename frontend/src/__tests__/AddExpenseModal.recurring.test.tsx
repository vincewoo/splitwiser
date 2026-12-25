import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import AddExpenseModal from '../AddExpenseModal';
import { offlineGroupsApi, offlineExpensesApi } from '../services/offlineApi';
import { recurringApi } from '../services/api';

vi.mock('../services/offlineApi', () => ({
    offlineGroupsApi: { getById: vi.fn() },
    offlineExpensesApi: { create: vi.fn() },
}));

vi.mock('../services/api', () => ({ recurringApi: { create: vi.fn() } }));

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

const group = {
    id: 10,
    name: 'Flat',
    created_by_id: 1,
    default_currency: 'USD',
    members: [{ id: 1, user_id: 1, full_name: 'You', email: 'you@example.com' }],
    guests: [],
};

const onClose = vi.fn();

const renderModal = async (groupId: number | null = 10) => {
    render(
        <AddExpenseModal
            isOpen
            onClose={onClose}
            onExpenseAdded={vi.fn()}
            friends={[]}
            groups={[{ id: 10, name: 'Flat', created_by_id: 1, default_currency: 'USD' }]}
            preselectedGroupId={groupId}
        />
    );
    if (groupId) await waitFor(() => expect(offlineGroupsApi.getById).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '1200' } });
    fireEvent.change(screen.getByLabelText(/Description/i), { target: { value: 'Rent' } });
};

const repeats = () => screen.getByLabelText<HTMLSelectElement>('Repeats:');
const save = () => fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));

describe('AddExpenseModal repeating', () => {
    beforeEach(() => {
        onClose.mockReset();
        vi.mocked(offlineGroupsApi.getById).mockReset().mockResolvedValue(group);
        vi.mocked(offlineExpensesApi.create).mockReset()
            .mockResolvedValue({ success: true, data: {}, offline: false });
        vi.mocked(recurringApi.create).mockReset();
    });

    it('sets up a schedule instead of a one-off', async () => {
        await renderModal();
        fireEvent.change(screen.getByLabelText('Date:'), { target: { value: '2027-02-01' } });
        fireEvent.change(repeats(), { target: { value: 'monthly' } });
        expect(screen.getByText(/then every month/)).toBeInTheDocument();
        save();

        await waitFor(() => expect(onClose).toHaveBeenCalled());
        expect(vi.mocked(recurringApi.create).mock.calls[0][0]).toMatchObject({
            description: 'Rent', amount: 120000, date: '2027-02-01', group_id: 10,
            frequency: 'monthly', splits: [{ user_id: 1, amount_owed: 120000 }],
        });
        expect(offlineExpensesApi.create).not.toHaveBeenCalled();
    });

    it('keeps the form open and says why when the server refuses', async () => {
        vi.mocked(recurringApi.create).mockRejectedValue(new Error('No can do'));
        await renderModal();
        fireEvent.change(repeats(), { target: { value: 'weekly' } });
        save();
        expect(await screen.findByText('No can do')).toBeInTheDocument();
        expect(onClose).not.toHaveBeenCalled();
    });

    it('does not repeat a settlement, even if chosen before it was ticked', async () => {
        await renderModal();
        fireEvent.change(repeats(), { target: { value: 'monthly' } });
        fireEvent.click(screen.getByLabelText(/This is a settlement/));
        expect(screen.queryByLabelText('Repeats:')).not.toBeInTheDocument();
        save();
        await waitFor(() => expect(offlineExpensesApi.create).toHaveBeenCalledTimes(1));
        expect(recurringApi.create).not.toHaveBeenCalled();
    });

    it('explains that an expense with added guests cannot repeat', async () => {
        await renderModal(null);
        fireEvent.change(repeats(), { target: { value: 'monthly' } });
        fireEvent.change(screen.getByPlaceholderText('Guest name'), { target: { value: 'Sam' } });
        fireEvent.click(screen.getByRole('button', { name: 'Add' }));
        expect(repeats()).toBeDisabled();
        expect(repeats().value).toBe('');
        expect(screen.getByText(/with added guests can't repeat/)).toBeInTheDocument();
    });
});

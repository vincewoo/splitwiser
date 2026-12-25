import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ExpenseDetailModal, { type ExpenseDetailMode } from '../ExpenseDetailModal';
import { expensesApi } from '../services/api';
import { offlineExpensesApi } from '../services/offlineApi';
import type { ExpenseWithSplits } from '../types/expense';

// The desktop expense pane's Edit and Delete buttons both used to open this
// dialog on its read-only details, so each took a second press of a button
// with the same name. They now open it on the mode they name.

vi.mock('../services/api', () => ({
    expensesApi: {
        getById: vi.fn(),
        getHistory: vi.fn().mockResolvedValue([]),
        getPublicById: vi.fn(),
        toggleExpenseGuestPaid: vi.fn(),
    },
    tabsApi: { getById: vi.fn() },
}));

vi.mock('../services/offlineApi', () => ({
    offlineExpensesApi: { update: vi.fn(), delete: vi.fn() },
}));

vi.mock('../contexts/SyncContext', () => ({ useSync: () => ({ isOnline: true }) }));

const split = (id: number, user_id: number, user_name: string, amount_owed: number) => ({
    id, expense_id: 7, user_id, is_guest: false, amount_owed, percentage: null, shares: null, user_name,
});

const expense = (id: number, description: string): ExpenseWithSplits => ({
    id,
    description,
    amount: 6000,
    currency: 'USD',
    date: '2026-10-23T00:00:00',
    payer_id: 1,
    payer_is_guest: false,
    group_id: 3,
    created_by_id: 1,
    split_type: 'EQUAL',
    splits: [split(71, 1, 'You', 3000), split(72, 2, 'Carol', 3000)],
    expense_guests: [],
    kind: 'expense',
    is_settlement: false,
});

const members = [
    { id: 1, user_id: 1, full_name: 'You', email: 'you@example.com', managed_by_id: null, managed_by_type: null, managed_by_name: null },
    { id: 2, user_id: 2, full_name: 'Carol', email: 'carol@example.com', managed_by_id: null, managed_by_type: null, managed_by_name: null },
];

function renderDialog(props: { initialMode?: ExpenseDetailMode; readOnly?: boolean; expenseId?: number } = {}) {
    const onClose = vi.fn();
    const ui = (p: typeof props) => (
        <MemoryRouter>
            <ExpenseDetailModal
                isOpen
                onClose={onClose}
                expenseId={p.expenseId ?? 7}
                onExpenseUpdated={vi.fn()}
                onExpenseDeleted={vi.fn()}
                groupMembers={members}
                groupGuests={[]}
                currentUserId={1}
                initialMode={p.initialMode}
                readOnly={p.readOnly}
            />
        </MemoryRouter>
    );
    const utils = render(ui(props));
    return { ...utils, onClose, rerenderWith: (p: typeof props) => utils.rerender(ui(p)) };
}

describe('ExpenseDetailModal initialMode', () => {
    beforeEach(() => {
        vi.mocked(expensesApi.getById).mockReset().mockImplementation(async (id: number) =>
            expense(id, id === 7 ? 'Golf' : 'Cabin'));
        vi.mocked(offlineExpensesApi.delete).mockReset().mockResolvedValue({ success: true, offline: false });
    });

    it('opens on the details by default', async () => {
        renderDialog();
        expect(await screen.findByRole('dialog', { name: 'Expense details' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    });

    it('opens straight into the edit form when asked', async () => {
        renderDialog({ initialMode: 'edit' });
        expect(await screen.findByRole('dialog', { name: 'Edit expense' })).toBeInTheDocument();
        await waitFor(() => expect(screen.getByLabelText('Description')).toHaveValue('Golf'));
    });

    it('opens straight onto the delete confirmation, and one more press deletes', async () => {
        renderDialog({ initialMode: 'delete' });
        expect(await screen.findByText(/restore it later/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
        await waitFor(() => expect(offlineExpensesApi.delete).toHaveBeenCalledWith(7));
    });

    it.each(['edit', 'delete'] as const)('closes on Cancel when opened into %s, rather than showing the details', async (mode) => {
        const { onClose } = renderDialog({ initialMode: mode });
        await screen.findByRole('dialog', { name: mode === 'edit' ? 'Edit expense' : 'Expense details' });
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(onClose).toHaveBeenCalled();
    });

    it('still returns to the details on Cancel when editing began from them', async () => {
        const { onClose } = renderDialog();
        fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(await screen.findByRole('dialog', { name: 'Expense details' })).toBeInTheDocument();
        expect(onClose).not.toHaveBeenCalled();
    });

    it('never opens a read-only viewer into editing', async () => {
        renderDialog({ initialMode: 'edit', readOnly: true });
        expect(await screen.findByRole('dialog', { name: 'Expense details' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    });

    it('does not show the previous expense while the next one loads', async () => {
        const { rerenderWith } = renderDialog({ initialMode: 'edit' });
        await waitFor(() => expect(screen.getByLabelText('Description')).toHaveValue('Golf'));

        let release!: () => void;
        vi.mocked(expensesApi.getById).mockImplementationOnce(
            (id: number) => new Promise(resolve => { release = () => resolve(expense(id, 'Cabin')); }),
        );
        rerenderWith({ initialMode: 'edit', expenseId: 8 });
        expect(screen.queryByDisplayValue('Golf')).not.toBeInTheDocument();

        release();
        expect(await screen.findByDisplayValue('Cabin')).toBeInTheDocument();
    });
});

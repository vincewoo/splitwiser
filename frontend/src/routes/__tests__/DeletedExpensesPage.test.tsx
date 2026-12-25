import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import DeletedExpensesPage from '../DeletedExpensesPage';
import { expensesApi } from '../../services/api';
import type { DeletedExpense } from '../../types/history';

const { refreshAll } = vi.hoisted(() => ({ refreshAll: vi.fn() }));

vi.mock('../../services/api', () => ({
    expensesApi: { getDeleted: vi.fn(), restore: vi.fn(), getHistory: vi.fn() },
}));
vi.mock('../../AuthContext', () => ({ useAuth: () => ({ user: { id: 1 } }) }));
vi.mock('../../contexts/AppDataContext', () => ({
    useAppData: () => ({ groups: [{ id: 7, name: 'Flat' }], refreshAll, refreshGeneration: 0 }),
}));

const deleted = (overrides: Partial<DeletedExpense> = {}): DeletedExpense => ({
    id: 5,
    description: 'Pizza',
    amount: 3000,
    currency: 'USD',
    date: '2026-12-01',
    group_id: 7,
    deleted_at: '2026-12-03T10:00:00Z',
    deleted_by_id: 2,
    deleted_by_name: 'Carol',
    can_restore: true,
    ...overrides,
});

const renderAt = (path: string) =>
    render(
        <MemoryRouter initialEntries={[path]}>
            <Routes>
                <Route path="/groups/groupless/deleted" element={<DeletedExpensesPage />} />
                <Route path="/groups/:groupId/deleted" element={<DeletedExpensesPage />} />
            </Routes>
        </MemoryRouter>
    );

describe('DeletedExpensesPage', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(expensesApi.getDeleted).mockResolvedValue([deleted()]);
    });

    it('asks for the group in the address, or for group-less expenses', async () => {
        renderAt('/groups/7/deleted');
        await screen.findByText('Pizza', { selector: 'div' });
        expect(expensesApi.getDeleted).toHaveBeenLastCalledWith(7);

        renderAt('/groups/groupless/deleted');
        await screen.findByRole('link', { name: 'Back to group-less expenses' });
        expect(expensesApi.getDeleted).toHaveBeenLastCalledWith(undefined);
    });

    it('says who deleted it, and restoring takes it off the list and refreshes the app', async () => {
        vi.mocked(expensesApi.restore).mockResolvedValue({});
        renderAt('/groups/7/deleted');
        expect(await screen.findByText(/Deleted by Carol/)).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Restore Pizza' }));

        expect(await screen.findByText(/“Pizza” is back/)).toBeInTheDocument();
        expect(expensesApi.restore).toHaveBeenCalledWith(5);
        expect(screen.getByText('No deleted expenses')).toBeInTheDocument();
        expect(refreshAll).toHaveBeenCalledTimes(1);
    });

    it('keeps the expense listed and says why when restoring fails', async () => {
        vi.mocked(expensesApi.restore).mockRejectedValue(new Error('Restoring needs a connection.'));
        renderAt('/groups/7/deleted');
        fireEvent.click(await screen.findByRole('button', { name: 'Restore Pizza' }));

        expect(await screen.findByRole('alert')).toHaveTextContent('Restoring needs a connection.');
        expect(screen.getByText('Pizza', { selector: 'div' })).toBeInTheDocument();
        expect(refreshAll).not.toHaveBeenCalled();
    });

    it('offers no restore to somebody who may not', async () => {
        vi.mocked(expensesApi.getDeleted).mockResolvedValue([deleted({ can_restore: false })]);
        renderAt('/groups/groupless/deleted');
        expect(await screen.findByText('Only whoever added it can restore it')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Restore/ })).not.toBeInTheDocument();
    });

    it('says so when the list cannot be loaded', async () => {
        vi.mocked(expensesApi.getDeleted).mockRejectedValue(new Error('offline'));
        renderAt('/groups/7/deleted');
        expect(await screen.findByText(/Couldn’t load deleted expenses/)).toBeInTheDocument();
    });
});

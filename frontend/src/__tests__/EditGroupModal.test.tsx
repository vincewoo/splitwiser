import { describe, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import EditGroupModal from '../EditGroupModal';
import type { Group } from '../types/group';

vi.mock('../services/api', () => ({ api: { groups: { update: vi.fn() } } }));

const cabin = { id: 7, name: 'Cabin', default_currency: 'USD', created_by_id: 1 } as Group;

const modal = (group: Group, isOpen = true) => (
    <EditGroupModal isOpen={isOpen} onClose={() => {}} onDelete={() => {}} group={group} onGroupUpdated={() => {}} />
);

describe('EditGroupModal', () => {
    it('keeps a half-typed name when the group is fetched again behind it', () => {
        const { rerender } = render(modal(cabin));
        fireEvent.change(screen.getByDisplayValue('Cabin'), { target: { value: 'Lake house' } });
        rerender(modal({ ...cabin }));
        screen.getByDisplayValue('Lake house');
    });

    it('starts from the current name each time it opens', () => {
        const { rerender } = render(modal(cabin, false));
        rerender(modal({ ...cabin, name: 'Chalet' }, false));
        rerender(modal({ ...cabin, name: 'Chalet' }));
        screen.getByDisplayValue('Chalet');
    });
});

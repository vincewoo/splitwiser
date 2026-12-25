import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import GroupShareSheet from '../GroupShareSheet';
import type { Group } from '../../../types/group';

const share = vi.fn();
const unshare = vi.fn();

vi.mock('../../../services/api', () => ({
    api: {
        groups: {
            share: (id: number) => share(id),
            unshare: (id: number) => unshare(id),
        },
    },
}));

const off: Group = {
    id: 1,
    name: 'Beach House',
    created_by_id: 1,
    default_currency: 'USD',
    is_public: false,
    share_link_id: 'old-link',
};
const on: Group = { ...off, is_public: true, share_link_id: 'live-link' };

const answers = (group: Group) =>
    Promise.resolve(new Response(JSON.stringify(group), { status: 200 }));

const sheet = (group: Group, onChanged = vi.fn()) => (
    <GroupShareSheet open onClose={vi.fn()} group={group} onChanged={onChanged} />
);

beforeEach(() => {
    share.mockReset();
    unshare.mockReset();
});

describe('GroupShareSheet', () => {
    it('does not make the group public, or show a dead link, just by opening', () => {
        render(sheet(off));
        expect(share).not.toHaveBeenCalled();
        expect(screen.queryByLabelText('Share link')).toBeNull();
    });

    it('turns the link on and shows it', async () => {
        share.mockReturnValue(answers(on));
        const onChanged = vi.fn();
        render(sheet(off, onChanged));
        fireEvent.click(screen.getByRole('button', { name: 'Turn on share link' }));
        const field = await screen.findByLabelText<HTMLInputElement>('Share link');
        expect(field.value).toMatch(/\/share\/live-link$/);
        expect(onChanged).toHaveBeenCalled();
    });

    it('asks before turning the link off', async () => {
        unshare.mockReturnValue(answers({ ...on, is_public: false }));
        render(sheet(on));
        fireEvent.click(screen.getByRole('button', { name: 'Turn off share link' }));
        expect(unshare).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Turn it off' }));
        expect(await screen.findByText(/no longer opens this group/)).toBeTruthy();
        expect(screen.queryByLabelText('Share link')).toBeNull();
    });

    it('keeps showing the link when turning it off fails', async () => {
        unshare.mockReturnValue(Promise.resolve(new Response('{}', { status: 500 })));
        render(sheet(on));
        fireEvent.click(screen.getByRole('button', { name: 'Turn off share link' }));
        fireEvent.click(screen.getByRole('button', { name: 'Turn it off' }));
        expect(await screen.findByRole('alert')).toBeTruthy();
        expect(screen.getByLabelText('Share link')).toBeTruthy();
    });

    it('follows a newer group from the page over its own last answer', async () => {
        share.mockReturnValue(answers(on));
        const { rerender } = render(sheet(off));
        fireEvent.click(screen.getByRole('button', { name: 'Turn on share link' }));
        await screen.findByLabelText('Share link');
        // Somebody else turned it off in the meantime.
        rerender(sheet({ ...off }));
        expect(screen.queryByLabelText('Share link')).toBeNull();
    });
});

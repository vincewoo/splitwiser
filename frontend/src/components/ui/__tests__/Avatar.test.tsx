import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import Avatar from '../Avatar';
import { initialsOf } from '../../../utils/initials';

describe('initialsOf', () => {
    it('takes the first and last word initials', () => {
        expect(initialsOf('Maya Chen')).toBe('MC');
        expect(initialsOf('Vince Woo')).toBe('VW');
    });

    it('skips middle names', () => {
        expect(initialsOf('Priya Anand Raman')).toBe('PR');
    });

    it('returns a single letter for a mononym', () => {
        expect(initialsOf('Prince')).toBe('P');
    });

    it('tolerates stray whitespace', () => {
        expect(initialsOf('  Dani   Park  ')).toBe('DP');
    });

    it('falls back to ? for an empty name', () => {
        // Guests can exist before they have given a name.
        expect(initialsOf('')).toBe('?');
        expect(initialsOf('   ')).toBe('?');
    });

    it('uppercases lowercase input', () => {
        expect(initialsOf('ben ortiz')).toBe('BO');
    });
});

describe('Avatar', () => {
    const avatarOf = (container: HTMLElement) =>
        container.querySelector<HTMLElement>('[data-initials]')!;

    it('draws initials at the requested size', () => {
        const { container } = render(<Avatar name="Maya Chen" size={32} />);
        const el = avatarOf(container);
        expect(el).toHaveAttribute('data-initials', 'MC');
        expect(el).toHaveStyle({ width: '32px', height: '32px' });
    });

    it('puts no text in the page, so it never changes a control\'s visible name', () => {
        const { container } = render(<Avatar name="Maya Chen" />);
        expect(container.textContent).toBe('');
        expect(screen.queryByText('MC')).toBeNull();
    });

    it('uses the accent tone when selected', () => {
        const { container } = render(<Avatar name="Maya Chen" variant="accent" />);
        expect(avatarOf(container)).toHaveClass('bg-sw-accent-soft');
    });
});

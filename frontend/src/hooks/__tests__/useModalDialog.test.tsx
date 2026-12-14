import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { _resetModalDialogsForTests, useModalDialog } from '../useModalDialog';

// jsdom lays nothing out, so every element has no client rects and would be
// skipped as hidden. Give them one.
Object.defineProperty(HTMLElement.prototype, 'getClientRects', {
    configurable: true,
    value: () => [{ width: 1, height: 1 }],
});

afterEach(() => _resetModalDialogsForTests());

function Dialog({
    label,
    onClose,
    autoFocus = false,
    children,
}: {
    label: string;
    onClose: () => void;
    autoFocus?: boolean;
    children?: React.ReactNode;
}) {
    const ref = useModalDialog<HTMLDivElement>(onClose);
    return (
        <div ref={ref} role="dialog" aria-label={label}>
            <input aria-label={`${label} first`} autoFocus={autoFocus} />
            <button>{label} last</button>
            {children}
        </div>
    );
}

function Harness({ onClose = () => {}, autoFocus = false }: { onClose?: () => void; autoFocus?: boolean }) {
    const [open, setOpen] = useState(false);
    return (
        <>
            <button onClick={() => setOpen(true)}>Open</button>
            <button>Behind</button>
            {open && (
                <Dialog
                    label="Outer"
                    autoFocus={autoFocus}
                    onClose={() => {
                        onClose();
                        setOpen(false);
                    }}
                />
            )}
        </>
    );
}

const tab = (shiftKey = false) => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Tab', shiftKey });

describe('useModalDialog', () => {
    it('moves focus into the dialog when it opens', () => {
        render(<Harness />);
        const opener = screen.getByRole('button', { name: 'Open' });
        opener.focus();
        fireEvent.click(opener);
        expect(screen.getByRole('dialog')).toHaveFocus();
    });

    it('leaves an autoFocus field focused, and still returns focus to the opener', () => {
        render(<Harness autoFocus />);
        const opener = screen.getByRole('button', { name: 'Open' });
        opener.focus();
        fireEvent.click(opener);
        expect(screen.getByLabelText('Outer first')).toHaveFocus();

        fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(opener).toHaveFocus();
    });

    it('closes on Escape and returns focus to the opener', () => {
        const onClose = vi.fn();
        render(<Harness onClose={onClose} />);
        const opener = screen.getByRole('button', { name: 'Open' });
        opener.focus();
        fireEvent.click(opener);

        fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(opener).toHaveFocus();
    });

    it('wraps Tab and Shift+Tab inside the dialog', () => {
        render(<Harness />);
        fireEvent.click(screen.getByRole('button', { name: 'Open' }));
        const first = screen.getByLabelText('Outer first');
        const last = screen.getByRole('button', { name: 'Outer last' });

        last.focus();
        tab();
        expect(first).toHaveFocus();

        tab(true);
        expect(last).toHaveFocus();
    });

    it('pulls focus back in when it has escaped onto the page', () => {
        render(<Harness />);
        fireEvent.click(screen.getByRole('button', { name: 'Open' }));
        screen.getByRole('button', { name: 'Behind' }).focus();
        tab();
        expect(screen.getByLabelText('Outer first')).toHaveFocus();
    });

    it('leaves Escape alone when an inner control has handled it', () => {
        const onClose = vi.fn();
        render(<Dialog label="Solo" onClose={onClose} />);
        const input = screen.getByLabelText('Solo first');
        input.addEventListener('keydown', e => e.preventDefault());
        fireEvent.keyDown(input, { key: 'Escape' });
        expect(onClose).not.toHaveBeenCalled();
    });

    it('answers only for the topmost of stacked dialogs', () => {
        const outerClose = vi.fn();
        const innerClose = vi.fn();
        function Stacked() {
            const [inner, setInner] = useState(false);
            return (
                <Dialog label="Outer" onClose={outerClose}>
                    <button onClick={() => setInner(true)}>More</button>
                    {inner && (
                        <Dialog
                            label="Inner"
                            onClose={() => {
                                innerClose();
                                setInner(false);
                            }}
                        />
                    )}
                </Dialog>
            );
        }
        render(<Stacked />);
        const more = screen.getByRole('button', { name: 'More' });
        more.focus();
        fireEvent.click(more);

        const innerLast = screen.getByRole('button', { name: 'Inner last' });
        innerLast.focus();
        tab();
        expect(screen.getByLabelText('Inner first')).toHaveFocus();

        act(() => {
            fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
        });
        expect(innerClose).toHaveBeenCalledTimes(1);
        expect(outerClose).not.toHaveBeenCalled();
        expect(more).toHaveFocus();

        fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
        expect(outerClose).toHaveBeenCalledTimes(1);
    });
});

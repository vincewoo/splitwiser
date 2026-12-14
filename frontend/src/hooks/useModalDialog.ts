import { useCallback, useEffect, useRef } from 'react';

/**
 * Every dialog here sets role="dialog" and aria-modal="true", which tells a
 * screen reader the page behind is unreachable. This hook makes that true for
 * the keyboard as well:
 *
 * - focus moves into the dialog when it opens (unless something inside, such
 *   as an autoFocus field, already has it);
 * - Tab and Shift+Tab cycle through the dialog's controls instead of walking
 *   out onto the page behind it;
 * - Escape closes it;
 * - when it closes, focus goes back to whatever opened it.
 *
 * Dialogs stack (an alert over a form, an item picker over an expense), so
 * only the topmost one answers Tab and Escape: one Escape closes one dialog.
 *
 * Returns a callback ref for the element with role="dialog". Its lifecycle is
 * the element's, so it works however the dialog is shown — an `if (!isOpen)
 * return null` inside the component or a parent that mounts it conditionally —
 * and the hook can be called above any early return.
 *
 * An inner control that uses Escape itself (an inline editor cancelling an
 * edit) should call `event.preventDefault()`; the dialog then stays open.
 */

/** Open dialogs, oldest first. Only the last one handles keys. */
const openDialogs: HTMLElement[] = [];

/**
 * The element that last lost focus. A dialog whose field has autoFocus has
 * already taken focus by the time it registers, so the opener can no longer
 * be read from document.activeElement; it is the element that just let go.
 */
let lastBlurred: HTMLElement | null = null;
if (typeof document !== 'undefined') {
    document.addEventListener(
        'focusout',
        event => {
            if (event.target instanceof HTMLElement) lastBlurred = event.target;
        },
        true,
    );
}

/** Test-only: dialogs left registered by an unmounted test tree. */
export function _resetModalDialogsForTests() {
    openDialogs.length = 0;
}

const FOCUSABLE = [
    'a[href]',
    'area[href]',
    'button:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    'iframe',
    'audio[controls]',
    'video[controls]',
    '[contenteditable]:not([contenteditable="false"])',
    '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * The controls Tab can actually land on, in order. A radio group is one tab
 * stop: only its checked radio (or its first, when none is checked) counts,
 * otherwise an unchecked radio at the end would be taken for the last stop
 * and Tab would slip out past the real one.
 */
export function tabbableIn(root: HTMLElement): HTMLElement[] {
    const candidates = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        el => el.tabIndex >= 0 && !el.closest('[inert]') && el.getClientRects().length > 0,
    );
    return candidates.filter(el => {
        if (!(el instanceof HTMLInputElement) || el.type !== 'radio' || !el.name) return true;
        const group = candidates.filter(
            (other): other is HTMLInputElement =>
                other instanceof HTMLInputElement && other.type === 'radio' && other.name === el.name,
        );
        const checked = group.find(radio => radio.checked);
        return checked ? el === checked : el === group[0];
    });
}

export function useModalDialog<T extends HTMLElement = HTMLDivElement>(onClose: () => void) {
    // Read at key time, so a parent passing a fresh closure each render
    // neither re-registers the dialog nor closes with a stale handler.
    const onCloseRef = useRef(onClose);
    useEffect(() => {
        onCloseRef.current = onClose;
    }, [onClose]);

    return useCallback((panel: T | null) => {
        if (!panel) return;

        const active = document.activeElement;
        const opener =
            active instanceof HTMLElement && active !== document.body && !panel.contains(active)
                ? active
                : lastBlurred && !panel.contains(lastBlurred)
                  ? lastBlurred
                  : null;
        openDialogs.push(panel);

        // The panel itself must be focusable to receive focus when nothing
        // inside asks for it. It is a container, not a control, so no ring.
        if (!panel.hasAttribute('tabindex')) {
            panel.setAttribute('tabindex', '-1');
            panel.style.outline = 'none';
        }
        if (!panel.contains(document.activeElement)) panel.focus({ preventScroll: true });

        const onKeyDown = (event: KeyboardEvent) => {
            if (openDialogs[openDialogs.length - 1] !== panel) return;
            if (event.defaultPrevented || event.isComposing) return;

            if (event.key === 'Escape') {
                event.preventDefault();
                onCloseRef.current();
                return;
            }

            if (event.key !== 'Tab') return;
            const stops = tabbableIn(panel);
            const active = document.activeElement;
            if (stops.length === 0) {
                event.preventDefault();
                panel.focus({ preventScroll: true });
                return;
            }
            const first = stops[0];
            const last = stops[stops.length - 1];
            if (!panel.contains(active)) {
                event.preventDefault();
                (event.shiftKey ? last : first).focus();
            } else if (event.shiftKey && (active === first || active === panel)) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && active === last) {
                event.preventDefault();
                first.focus();
            }
        };
        document.addEventListener('keydown', onKeyDown);

        return () => {
            document.removeEventListener('keydown', onKeyDown);
            const index = openDialogs.lastIndexOf(panel);
            if (index !== -1) openDialogs.splice(index, 1);

            // Hand focus back, unless the user has already put it somewhere
            // else that still exists (say, a dialog that opened as this one
            // closed). An opener that went away with this dialog is skipped.
            const active = document.activeElement;
            const focusLost = !active || active === document.body || panel.contains(active);
            if (focusLost && opener?.isConnected) opener.focus({ preventScroll: true });
        };
    }, []);
}

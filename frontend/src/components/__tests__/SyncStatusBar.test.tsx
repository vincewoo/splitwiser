import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SyncStatusBar from '../SyncStatusBar';

const sync = {
  isOnline: true,
  syncStatus: 'idle',
  pendingCount: 0,
  failedCount: 0,
  conflicts: [] as unknown[],
  sync: vi.fn(),
  retryFailed: vi.fn(),
  discardFailed: vi.fn(),
};

vi.mock('../../contexts/SyncContext', () => ({ useSync: () => sync }));

describe('SyncStatusBar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(sync, { pendingCount: 0, failedCount: 0 });
  });

  it('stays out of the way when everything is saved', () => {
    const { container } = render(<SyncStatusBar />);
    expect(container).toBeEmptyDOMElement();
  });

  it('says so when a change could not be saved, and offers to try again', () => {
    sync.failedCount = 1;
    render(<SyncStatusBar />);
    expect(screen.getByRole('status')).toHaveTextContent("1 change couldn't be saved");
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(sync.retryFailed).toHaveBeenCalled();
  });

  it('asks before discarding', () => {
    sync.failedCount = 2;
    render(<SyncStatusBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(sync.discardFailed).not.toHaveBeenCalled();

    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('2 changes made while offline will be lost.');
    fireEvent.click(Array.from(dialog.querySelectorAll('button')).at(-1)!);
    expect(sync.discardFailed).toHaveBeenCalled();
  });

  it('lets a waiting change be sent by hand', () => {
    sync.pendingCount = 1;
    render(<SyncStatusBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }));
    expect(sync.sync).toHaveBeenCalled();
  });
});

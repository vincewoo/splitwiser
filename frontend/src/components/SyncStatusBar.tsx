import React, { useState } from 'react';
import { useSync } from '../contexts/SyncContext';
import AlertDialog from './AlertDialog';

const actionClass = 'min-h-[24px] px-2 font-semibold underline underline-offset-2';

const changes = (count: number) => `${count} change${count !== 1 ? 's' : ''}`;

const SyncStatusBar: React.FC = () => {
  const {
    isOnline,
    syncStatus,
    pendingCount,
    failedCount,
    conflicts,
    sync,
    retryFailed,
    discardFailed
  } = useSync();
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);

  // Hide when online and everything is synced
  if (isOnline && syncStatus === 'idle' && pendingCount === 0 && failedCount === 0) {
    return null;
  }

  return (
    <>
    <div
      role="status"
      className={`fixed bottom-0 left-0 right-0 p-2 text-[12.5px] text-center z-40 font-sans border-t border-sw-line ${
        // Offline and "still pending" are states, not failures, so they take the
        // neutral raise; only a real error reaches for the negative ramp.
        syncStatus === 'error' || conflicts.length > 0 || failedCount > 0
          ? 'bg-sw-neg-soft text-sw-neg'
          : syncStatus === 'syncing'
          ? 'bg-sw-accent-ghost text-sw-accent'
          : 'bg-sw-raise text-sw-muted'
      }`}
    >
      {!isOnline && (
        <span className="flex items-center justify-center gap-2">
          <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
            <path
              fillRule="evenodd"
              d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z"
              clipRule="evenodd"
            />
          </svg>
          Offline - {changes(pendingCount)} pending
        </span>
      )}

      {isOnline && syncStatus === 'syncing' && (
        <span className="flex items-center justify-center gap-2">
          <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
            <circle
              className="opacity-25"
              cx="12"
              cy="12"
              r="10"
              stroke="currentColor"
              strokeWidth="4"
            />
            <path
              className="opacity-75"
              fill="currentColor"
              d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
            />
          </svg>
          Syncing changes...
        </span>
      )}

      {isOnline && conflicts.length > 0 && (
        <span>
          {conflicts.length} sync conflict{conflicts.length !== 1 ? 's' : ''}{' '}
          detected
        </span>
      )}

      {isOnline && syncStatus === 'idle' && pendingCount > 0 && (
        <span>
          {changes(pendingCount)} pending sync
          <button type="button" className={actionClass} onClick={sync}>
            Sync now
          </button>
        </span>
      )}

      {isOnline && syncStatus !== 'syncing' && failedCount > 0 && (
        <span className="block">
          {changes(failedCount)} couldn't be saved
          <button type="button" className={actionClass} onClick={retryFailed}>
            Try again
          </button>
          <button
            type="button"
            className={actionClass}
            onClick={() => setConfirmingDiscard(true)}
          >
            Discard
          </button>
        </span>
      )}
    </div>

    {confirmingDiscard && (
      <AlertDialog
        isOpen
        type="confirm"
        title="Discard unsaved changes?"
        message={`${changes(failedCount)} made while offline will be lost.`}
        confirmText="Discard"
        onConfirm={discardFailed}
        onClose={() => setConfirmingDiscard(false)}
      />
    )}
    </>
  );
};

export default SyncStatusBar;

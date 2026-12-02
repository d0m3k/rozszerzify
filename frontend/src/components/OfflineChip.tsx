import type { OfflineStatus } from '../offline/status';

interface Props {
  status: OfflineStatus;
  onRetry: () => void;
}

/**
 * Top-bar state of the offline queue. Three states, one chip:
 *   📴 offline        — no connection; taps are being queued
 *   ⏳ N              — N changes waiting, connection is (probably) back
 *   nothing           — everything is on the server
 */
export function OfflineChip({ status, onRetry }: Props) {
  const { pending, flushing, online, problems } = status;

  if (problems.length > 0) {
    return (
      <span class="offline-chip offline-chip-warn" title={problems.join('\n')}>
        ⚠️ {problems.length}
      </span>
    );
  }
  if (!online) {
    return (
      <span class="offline-chip offline-chip-off" title="Brak internetu — zmiany zapisują się na telefonie">
        📴{pending > 0 ? ` ${pending}` : ''}
      </span>
    );
  }
  if (pending > 0) {
    return (
      <button
        class="offline-chip offline-chip-wait"
        title={flushing ? 'Wysyłanie…' : 'Tapnij, żeby wysłać teraz'}
        onClick={onRetry}
        disabled={flushing}
      >
        {flushing ? '⏳' : '☁️'} {pending}
      </button>
    );
  }
  return null;
}

import React from 'react';
import { Cloud, CloudOff, RefreshCw } from 'lucide-react';
import { SyncHealthState } from '../../types/brewos';

interface SyncStatusBadgeProps {
  syncHealth: SyncHealthState;
  theme?: 'light' | 'dark';
  compact?: boolean;
}

/**
 * Explicit real-time connectivity & Firestore pending-writes indicator for counter/kitchen tablets.
 * Pairs semantic colors with explicit icons and labels (never hue-only).
 */
export function SyncStatusBadge({
  syncHealth,
  theme = 'light',
  compact = false,
}: SyncStatusBadgeProps) {
  const isDark = theme === 'dark';
  const isOffline = !syncHealth.online;
  const isQueued = syncHealth.hasPendingWrites;

  if (isOffline) {
    return (
      <div
        role="status"
        aria-live="polite"
        title="Device is offline. Orders and settlements are cached locally and will sync automatically when internet returns."
        className={`inline-flex items-center gap-1.5 rounded-lg border font-semibold whitespace-nowrap shrink-0 ${
          compact ? 'px-2 py-1 text-xs' : 'px-2.5 py-1.5 text-xs'
        } ${
          isDark
            ? 'bg-amber-500/15 border-amber-500/40 text-amber-200'
            : 'bg-amber-50 border-amber-300 text-amber-800'
        }`}
      >
        <CloudOff className="w-3.5 h-3.5 shrink-0" />
        <span>Offline · Changes Queued</span>
      </div>
    );
  }

  if (isQueued) {
    return (
      <div
        role="status"
        aria-live="polite"
        title="Pending local changes are syncing with the cloud."
        className={`inline-flex items-center gap-1.5 rounded-lg border font-semibold whitespace-nowrap shrink-0 ${
          compact ? 'px-2 py-1 text-xs' : 'px-2.5 py-1.5 text-xs'
        } ${
          isDark
            ? 'bg-amber-500/15 border-amber-500/40 text-amber-200'
            : 'bg-amber-50 border-amber-300 text-amber-800'
        }`}
      >
        <RefreshCw className="w-3.5 h-3.5 shrink-0 animate-spin" />
        <span>Syncing Queued Changes</span>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      title={
        syncHealth.fromCache
          ? 'Connected — serving cached snapshot while verifying latest cloud state.'
          : 'Connected and synced with live database.'
      }
      className={`inline-flex items-center gap-1.5 rounded-lg border font-semibold whitespace-nowrap shrink-0 ${
        compact ? 'px-2 py-1 text-xs' : 'px-2.5 py-1.5 text-xs'
      } ${
        isDark
          ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
          : 'bg-emerald-50 border-emerald-200 text-emerald-800'
      }`}
    >
      <Cloud className="w-3.5 h-3.5 shrink-0" />
      <span>Online · Synced</span>
    </div>
  );
}

import React, { useEffect, useState } from 'react';
import { RefreshCw, WifiOff } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error): void {
    console.error('BrewOS runtime error:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#F7F5F0] text-[#1C1613] flex items-center justify-center p-6">
          <div className="w-full max-w-sm bg-white rounded-2xl border border-[#E7E2D8] p-6 text-center space-y-4">
            <h1 className="text-xl font-bold">Something went wrong</h1>
            <p className="text-sm text-[#6E6359]">
              Your saved order details are safe. Reload to resume smoothly.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full min-h-[48px] rounded-xl bg-[#1C1613] text-white text-sm font-semibold flex items-center justify-center gap-2"
            >
              <RefreshCw className="w-4 h-4" />
              <span>Reload BrewOS</span>
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export function OfflineBanner() {
  const [offline, setOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );

  useEffect(() => {
    const goOffline = () => setOffline(true);
    const goOnline = () => setOffline(false);
    window.addEventListener('offline', goOffline);
    window.addEventListener('online', goOnline);
    return () => {
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('online', goOnline);
    };
  }, []);

  if (!offline) return null;

  return (
    <div
      role="status"
      className="no-print bg-[#9A4D1A] text-white px-4 py-2 text-xs font-medium flex items-center justify-center gap-2 text-center"
    >
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>You are offline — menu is cached and orders will sync when Wi-Fi returns.</span>
    </div>
  );
}

export function CafeUninitializedState({
  theme = 'light',
}: {
  theme?: 'light' | 'dark';
}) {
  const isDark = theme === 'dark';
  return (
    <div
      className={`min-h-screen flex items-center justify-center p-6 ${
        isDark ? 'bg-[#0E1013] text-[#F4F5F7]' : 'bg-[#F7F5F0] text-[#1C1613]'
      }`}
    >
      <div
        className={`w-full max-w-md rounded-2xl border p-7 text-center space-y-4 ${
          isDark
            ? 'bg-[#171A20] border-[#272B33]'
            : 'bg-white border-[#E7E2D8]'
        }`}
      >
        <p className="font-display text-2xl font-bold tracking-tight">BrewOS</p>
        <div className="space-y-1.5">
          <h1 className="text-lg font-bold">Cafe Setup Not Initialized</h1>
          <p
            className={`text-sm leading-relaxed ${
              isDark ? 'text-[#9DA3AE]' : 'text-[#6E6359]'
            }`}
          >
            This cafe database is currently empty. Ask the cafe administrator to
            initialize the menu and storefront settings before taking orders.
          </p>
        </div>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className={`w-full min-h-[46px] rounded-xl text-sm font-semibold flex items-center justify-center gap-2 transition-colors ${
            isDark
              ? 'bg-white text-[#0E1013] hover:bg-[#E7E2D8]'
              : 'bg-[#1C1613] text-white hover:bg-[#322721]'
          }`}
        >
          <RefreshCw className="w-4 h-4" />
          <span>Check Again</span>
        </button>
      </div>
    </div>
  );
}

import React, { lazy, Suspense, useEffect, useState } from 'react';
import { Flame, LayoutDashboard, Smartphone } from 'lucide-react';
import { PortalDataProvider } from './context/PortalDataProvider';
import { ErrorBoundary, OfflineBanner } from './components/shared/ErrorBoundary';
import { PortalType } from './types/brewos';

// Portal-level code splitting: Customer phones never download Admin or KDS bundles
const CustomerPortal = lazy(() =>
  import('./components/customer/CustomerPortal').then((m) => ({
    default: m.CustomerPortal,
  }))
);

const OrderPortal = lazy(() =>
  import('./components/order/OrderPortal').then((m) => ({
    default: m.OrderPortal,
  }))
);

const AdminPortal = lazy(() =>
  import('./components/admin/AdminPortal').then((m) => ({
    default: m.AdminPortal,
  }))
);

function PortalLoadingFallback({ portal }: { portal: PortalType }) {
  const isDark = portal === 'order';
  const label =
    portal === 'order'
      ? 'Loading Kitchen Display...'
      : portal === 'admin'
      ? 'Loading Counter POS...'
      : 'Loading Menu...';

  return (
    <div
      className={`min-h-screen flex items-center justify-center p-6 ${
        isDark ? 'bg-[#0E1013] text-[#F4F5F7]' : 'bg-[#F7F5F0] text-[#1C1613]'
      }`}
    >
      <div className="flex flex-col items-center gap-3 text-center">
        <span className="font-display text-2xl font-bold tracking-tight">
          BrewOS
        </span>
        <div
          className={`w-6 h-6 rounded-full border-2 animate-spin ${
            isDark
              ? 'border-[#272B33] border-t-[#EA580C]'
              : 'border-[#E7E2D8] border-t-[#9A4D1A]'
          }`}
          aria-hidden="true"
        />
        <p
          className={`text-xs font-medium ${
            isDark ? 'text-[#9DA3AE]' : 'text-[#6E6359]'
          }`}
        >
          {label}
        </p>
      </div>
    </div>
  );
}

function parseUrlParams(): {
  portal: PortalType;
  table: string;
  tableLockedByQr: boolean;
  demoParamEnabled: boolean;
} {
  if (typeof window === 'undefined') {
    return {
      portal: 'customer',
      table: 'T1',
      tableLockedByQr: false,
      demoParamEnabled: false,
    };
  }
  const params = new URLSearchParams(window.location.search);
  const rawPortal = params.get('portal');
  const portal: PortalType =
    rawPortal === 'order' || rawPortal === 'admin' || rawPortal === 'customer'
      ? rawPortal
      : 'customer';
  const rawTable = params.get('table');
  const tableLockedByQr = Boolean(rawTable && rawTable.trim().length > 0);
  const table = tableLockedByQr ? rawTable!.trim().toUpperCase() : 'T1';
  const demoParamEnabled = params.get('demo') === '1';

  return { portal, table, tableLockedByQr, demoParamEnabled };
}

export default function App() {
  const initial = parseUrlParams();
  const [portal, setPortal] = useState<PortalType>(initial.portal);
  const [tableId, setTableId] = useState<string>(initial.table);
  const [tableLockedByQr, setTableLockedByQr] = useState<boolean>(
    initial.tableLockedByQr
  );
  const [switcherUnlocked, setSwitcherUnlocked] = useState<boolean>(
    initial.demoParamEnabled
  );

  // Keep state synced with browser back/forward navigation
  useEffect(() => {
    const onPopState = () => {
      const next = parseUrlParams();
      setPortal(next.portal);
      setTableId(next.table);
      setTableLockedByQr(next.tableLockedByQr);
      if (next.demoParamEnabled) setSwitcherUnlocked(true);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const handleSwitchPortal = (nextPortal: PortalType) => {
    setPortal(nextPortal);
  };

  return (
    <ErrorBoundary>
      <PortalDataProvider portal={portal}>
        <div className="min-h-screen flex flex-col">
          <OfflineBanner />

          {/* Optional Workspace Switcher — hidden by default in production so / opens clean Customer Menu directly */}
          {switcherUnlocked && (
            <div className="no-print bg-[#1C1613] text-[#F7F5F0] border-b border-[#322721]">
              <div className="max-w-7xl mx-auto px-3 h-12 flex items-center justify-between gap-3">
                <span className="font-display text-sm font-bold tracking-tight whitespace-nowrap shrink-0">
                  BrewOS
                </span>

                <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
                  <button
                    type="button"
                    onClick={() => handleSwitchPortal('customer')}
                    className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                      portal === 'customer'
                        ? 'bg-[#9A4D1A] text-white'
                        : 'text-[#CFC7B9] hover:text-white'
                    }`}
                  >
                    <Smartphone className="w-3.5 h-3.5" />
                    <span>Customer ({tableId})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwitchPortal('order')}
                    className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                      portal === 'order'
                        ? 'bg-[#EA580C] text-white'
                        : 'text-[#CFC7B9] hover:text-white'
                    }`}
                  >
                    <Flame className="w-3.5 h-3.5" />
                    <span>Order KDS</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwitchPortal('admin')}
                    className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                      portal === 'admin'
                        ? 'bg-white text-[#1C1613]'
                        : 'text-[#CFC7B9] hover:text-white'
                    }`}
                  >
                    <LayoutDashboard className="w-3.5 h-3.5" />
                    <span>Admin POS</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Active Portal View (Lazy-Loaded Per Portal) */}
          <div className="flex-1">
            <Suspense fallback={<PortalLoadingFallback portal={portal} />}>
              {portal === 'customer' && (
                <CustomerPortal
                  tableId={tableId}
                  tableLockedByQr={tableLockedByQr}
                  onChangeTable={setTableId}
                />
              )}
              {portal === 'order' && <OrderPortal />}
              {portal === 'admin' && (
                <AdminPortal
                  demoSwitcherHiddenByUrl={!switcherUnlocked}
                  onUnlockDemoSwitcher={() => setSwitcherUnlocked(true)}
                />
              )}
            </Suspense>
          </div>
        </div>
      </PortalDataProvider>
    </ErrorBoundary>
  );
}

import React, { lazy, Suspense, useEffect, useState } from 'react';
import {
  Flame,
  LayoutDashboard,
  Lock,
  Smartphone,
  X,
} from 'lucide-react';
import { PortalDataProvider, usePortalData } from './context/PortalDataProvider';
import { IS_FIREBASE_LIVE } from './services/db';
import { ErrorBoundary, OfflineBanner } from './components/shared/ErrorBoundary';
import { PinGateModal } from './components/shared/PinGateModal';
import { PortalType } from './types/brewos';
import {
  saveRememberedDeviceSession,
  verifyAdminPortalPin,
  verifyOrderPortalPin,
} from './utils/pinAuth';

// Strict portal-level code splitting:
// Guest phones only download CustomerPortal; Admin POS, KDS, and Super-Admin load on demand.
const SuperAdminPortal = lazy(() =>
  import('./components/superadmin/SuperAdminPortal').then((m) => ({
    default: m.SuperAdminPortal,
  }))
);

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

type LoadingViewType = 'superadmin' | PortalType;

interface SingleCafeRoute {
  view: 'superadmin' | 'portal';
  portal: PortalType;
  table: string;
  tableLockedByQr: boolean;
  takeawayMode: boolean;
  demoSwitcherUnlocked: boolean;
}

function parseSingleCafeRoute(): SingleCafeRoute {
  if (typeof window === 'undefined') {
    return {
      view: 'portal',
      portal: 'customer',
      table: 'T1',
      tableLockedByQr: false,
      takeawayMode: true,
      demoSwitcherUnlocked: false,
    };
  }

  const normalizedPath = window.location.pathname.replace(/\/+$/, '') || '/';
  const params = new URLSearchParams(window.location.search);
  const rawPortal = (params.get('portal') || '').toLowerCase();

  // Check Super-Admin FIRST before any removed-route redirect or customer/takeaway fallback
  if (normalizedPath === '/superadmin' || rawPortal === 'superadmin') {
    return {
      view: 'superadmin',
      portal: 'admin',
      table: 'T1',
      tableLockedByQr: false,
      takeawayMode: false,
      demoSwitcherUnlocked: false,
    };
  }

  // Any removed or unknown path (e.g. /demo, /c/*) redirects cleanly to root / Takeaway Menu
  if (normalizedPath !== '/') {
    window.history.replaceState({}, '', '/');
    return {
      view: 'portal',
      portal: 'customer',
      table: 'T1',
      tableLockedByQr: false,
      takeawayMode: true,
      demoSwitcherUnlocked: false,
    };
  }

  const rawTable = (params.get('table') || '').trim();
  const demoParamEnabled =
    params.get('demo') === '1' || params.get('demo') === 'true';

  const portal: PortalType =
    rawPortal === 'order' || rawPortal === 'admin' || rawPortal === 'customer'
      ? rawPortal
      : 'customer';

  const tableLockedByQr = Boolean(rawTable);
  const takeawayMode =
    portal === 'customer' && !tableLockedByQr;

  return {
    view: 'portal',
    portal,
    table: rawTable || 'T1',
    tableLockedByQr,
    takeawayMode,
    demoSwitcherUnlocked: demoParamEnabled,
  };
}

function navigateSingleCafeUrl(url: string) {
  window.history.pushState({}, '', url);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

function PortalLoadingFallback({ view }: { view: LoadingViewType }) {
  const isDark = view === 'order' || view === 'superadmin';
  const label =
    view === 'order'
      ? 'Loading Kitchen Display...'
      : view === 'admin'
      ? 'Loading Counter POS...'
      : view === 'superadmin'
      ? 'Loading Maintenance Console...'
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

function SingleCafeShell({ route }: { route: SingleCafeRoute }) {
  const { cafe } = usePortalData();
  const [switcherUnlocked, setSwitcherUnlocked] = useState<boolean>(
    route.demoSwitcherUnlocked
  );
  const [showStaffGate, setShowStaffGate] = useState(false);
  const [staffTarget, setStaffTarget] = useState<'order' | 'admin'>('admin');

  useEffect(() => {
    if (route.demoSwitcherUnlocked) {
      setSwitcherUnlocked(true);
    }
  }, [route.demoSwitcherUnlocked]);

  const navigatePortal = (nextPortal: PortalType) => {
    if (nextPortal === 'customer') {
      navigateSingleCafeUrl(
        route.tableLockedByQr
          ? `/?portal=customer&table=${encodeURIComponent(route.table)}`
          : '/'
      );
      return;
    }
    navigateSingleCafeUrl(`/?portal=${nextPortal}`);
  };

  const handleChangeTable = (nextTable: string) => {
    navigateSingleCafeUrl(
      `/?portal=customer&table=${encodeURIComponent(nextTable)}`
    );
  };

  const openStaffGate = () => {
    setStaffTarget('admin');
    setShowStaffGate(true);
  };

  useEffect(() => {
    if (!showStaffGate || !IS_FIREBASE_LIVE) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowStaffGate(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showStaffGate]);

  const handleStaffVerify = async (
    pin: string,
    remember: boolean
  ): Promise<string | null> => {
    if (staffTarget === 'order') {
      const res = await verifyOrderPortalPin(pin, cafe?.settings);
      if (!res.matched || !res.role) {
        return 'Incorrect Order KDS or Owner PIN.';
      }
      if (remember) {
        saveRememberedDeviceSession('order', {
          role: res.role,
          pinHash: res.pinHash,
          authVersion: res.authVersion,
        });
      }
      setShowStaffGate(false);
      navigatePortal('order');
      return null;
    }

    const res = await verifyAdminPortalPin(pin, cafe?.settings);
    if (!res.matched || !res.role) {
      return 'Incorrect Cashier or Owner PIN.';
    }
    if (remember) {
      saveRememberedDeviceSession('admin', {
        role: res.role,
        pinHash: res.pinHash,
        authVersion: res.authVersion,
      });
    }
    setShowStaffGate(false);
    navigatePortal('admin');
    return null;
  };

  return (
    <div className="min-h-screen flex flex-col">
      <OfflineBanner />

      {/* Optional Workspace Switcher — hidden by default so root / opens clean Takeaway Menu */}
      {switcherUnlocked && (
        <div className="no-print bg-[#1C1613] text-[#F7F5F0] border-b border-[#322721]">
          <div className="max-w-7xl mx-auto px-3 h-12 flex items-center justify-between gap-3">
            <span className="font-display text-sm font-bold tracking-tight whitespace-nowrap shrink-0">
              {cafe?.settings.cafeName || 'BrewOS'}
            </span>

            <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
              <button
                type="button"
                onClick={() => navigatePortal('customer')}
                className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                  route.portal === 'customer'
                    ? 'bg-brand-accent text-white'
                    : 'text-[#CFC7B9] hover:text-white'
                }`}
              >
                <Smartphone className="w-3.5 h-3.5" />
                <span>
                  {route.takeawayMode
                    ? 'Takeaway Menu'
                    : `Customer (${route.table})`}
                </span>
              </button>
              <button
                type="button"
                onClick={() => navigatePortal('order')}
                className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                  route.portal === 'order'
                    ? 'bg-[#EA580C] text-white'
                    : 'text-[#CFC7B9] hover:text-white'
                }`}
              >
                <Flame className="w-3.5 h-3.5" />
                <span>Order KDS</span>
              </button>
              <button
                type="button"
                onClick={() => navigatePortal('admin')}
                className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                  route.portal === 'admin'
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
        <Suspense fallback={<PortalLoadingFallback view={route.portal} />}>
          {route.portal === 'customer' && (
            <CustomerPortal
              tableId={route.table}
              tableLockedByQr={route.tableLockedByQr}
              takeawayMode={route.takeawayMode}
              onOpenStaffGate={openStaffGate}
              onChangeTable={handleChangeTable}
            />
          )}
          {route.portal === 'order' && <OrderPortal />}
          {route.portal === 'admin' && (
            <AdminPortal
              demoSwitcherHiddenByUrl={!switcherUnlocked}
              onUnlockDemoSwitcher={() => setSwitcherUnlocked(true)}
            />
          )}
        </Suspense>
      </div>

      {/* Staff Access Modal (Opened from discreet "Staff" footer link on public menu) */}
      {showStaffGate && IS_FIREBASE_LIVE && (
        <div
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowStaffGate(false)}
        >
          <div
            className="w-full max-w-sm rounded-3xl bg-white border border-[#E7E2D8] shadow-2xl p-6 space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-brand-accent-soft text-brand-accent flex items-center justify-center shrink-0">
                  <Lock className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-[#1C1613]">
                    Staff Portal Access
                  </h2>
                  <p className="text-xs text-[#6E6359]">
                    Choose a workspace to authorize this device
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowStaffGate(false)}
                aria-label="Close staff access modal"
                className="min-h-[44px] min-w-[44px] -mt-2 -mr-2 rounded-xl hover:bg-[#F3EFE8] flex items-center justify-center text-[#6E6359]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-2.5">
              <button
                type="button"
                onClick={() => {
                  setShowStaffGate(false);
                  navigatePortal('admin');
                }}
                className="w-full min-h-[52px] px-4 rounded-xl bg-[#1C1613] hover:bg-[#322721] text-white text-sm font-bold flex items-center justify-center gap-2.5 transition-colors"
              >
                <LayoutDashboard className="w-4 h-4" />
                <span>Open Admin POS</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowStaffGate(false);
                  navigatePortal('order');
                }}
                className="w-full min-h-[52px] px-4 rounded-xl border border-[#D8D0C3] bg-[#FBF9F5] hover:bg-[#F3EFE8] text-[#1C1613] text-sm font-bold flex items-center justify-center gap-2.5 transition-colors"
              >
                <Flame className="w-4 h-4 text-[#EA580C]" />
                <span>Open Order KDS</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {showStaffGate && !IS_FIREBASE_LIVE && (
        <PinGateModal
          variant="modal"
          theme="light"
          cafeName={cafe?.settings.cafeName}
          title="Staff Portal Access"
          subtitle={
            staffTarget === 'order'
              ? 'Enter your Order KDS or Owner PIN'
              : 'Enter your Cashier or Owner PIN'
          }
          defaultRemember={true}
          onVerify={handleStaffVerify}
          onCancel={() => setShowStaffGate(false)}
          headerSlot={
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#F3EFE8] border border-[#E7E2D8]">
              <button
                type="button"
                onClick={() => setStaffTarget('order')}
                className={`min-h-[44px] rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
                  staffTarget === 'order'
                    ? 'bg-[#1C1613] text-white'
                    : 'text-[#6E6359] hover:text-[#1C1613]'
                }`}
              >
                <Flame className="w-3.5 h-3.5" />
                <span>Order KDS</span>
              </button>
              <button
                type="button"
                onClick={() => setStaffTarget('admin')}
                className={`min-h-[44px] rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
                  staffTarget === 'admin'
                    ? 'bg-[#1C1613] text-white'
                    : 'text-[#6E6359] hover:text-[#1C1613]'
                }`}
              >
                <LayoutDashboard className="w-3.5 h-3.5" />
                <span>Admin POS</span>
              </button>
            </div>
          }
        />
      )}
    </div>
  );
}

export default function App() {
  const [route, setRoute] = useState<SingleCafeRoute>(() =>
    parseSingleCafeRoute()
  );

  useEffect(() => {
    const onPopState = () => {
      setRoute(parseSingleCafeRoute());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  if (route.view === 'superadmin') {
    return (
      <ErrorBoundary>
        <Suspense fallback={<PortalLoadingFallback view="superadmin" />}>
          <SuperAdminPortal />
        </Suspense>
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <PortalDataProvider portal={route.portal}>
        <SingleCafeShell route={route} />
      </PortalDataProvider>
    </ErrorBoundary>
  );
}

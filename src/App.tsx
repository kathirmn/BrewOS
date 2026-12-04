import React, { lazy, Suspense, useEffect, useState } from 'react';
import { Flame, LayoutDashboard, Lock, Smartphone, X } from 'lucide-react';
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
  isPublicTakeawayRoot: boolean;
} {
  if (typeof window === 'undefined') {
    return {
      portal: 'customer',
      table: 'T1',
      tableLockedByQr: false,
      demoParamEnabled: false,
      isPublicTakeawayRoot: true,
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
  // Root URL (no ?portal=, no ?table=, no ?demo=1) opens the Public Takeaway Self-Ordering Portal
  const isPublicTakeawayRoot = !rawPortal && !tableLockedByQr && !demoParamEnabled;

  return { portal, table, tableLockedByQr, demoParamEnabled, isPublicTakeawayRoot };
}

interface AppShellProps {
  portal: PortalType;
  setPortal: (portal: PortalType) => void;
  tableId: string;
  setTableId: (tableId: string) => void;
  tableLockedByQr: boolean;
  isPublicTakeawayRoot: boolean;
  switcherUnlocked: boolean;
  setSwitcherUnlocked: (v: boolean) => void;
}

function AppShell({
  portal,
  setPortal,
  tableId,
  setTableId,
  tableLockedByQr,
  isPublicTakeawayRoot,
  switcherUnlocked,
  setSwitcherUnlocked,
}: AppShellProps) {
  const { cafe } = usePortalData();
  const [showStaffGate, setShowStaffGate] = useState(false);
  const [staffTarget, setStaffTarget] = useState<'order' | 'admin'>('admin');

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
      setPortal('order');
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
    setPortal('admin');
    return null;
  };

  return (
    <div className="min-h-screen flex flex-col">
      <OfflineBanner />

      {/* Optional Workspace Switcher — hidden by default in production so / opens clean Public Takeaway Menu */}
      {switcherUnlocked && (
        <div className="no-print bg-[#1C1613] text-[#F7F5F0] border-b border-[#322721]">
          <div className="max-w-7xl mx-auto px-3 h-12 flex items-center justify-between gap-3">
            <span className="font-display text-sm font-bold tracking-tight whitespace-nowrap shrink-0">
              BrewOS
            </span>

            <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
              <button
                type="button"
                onClick={() => setPortal('customer')}
                className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                  portal === 'customer'
                    ? 'bg-brand-accent text-white'
                    : 'text-[#CFC7B9] hover:text-white'
                }`}
              >
                <Smartphone className="w-3.5 h-3.5" />
                <span>
                  {isPublicTakeawayRoot ? 'Takeaway Menu' : `Customer (${tableId})`}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setPortal('order')}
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
                onClick={() => setPortal('admin')}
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
              takeawayMode={isPublicTakeawayRoot}
              onOpenStaffGate={openStaffGate}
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
                  setPortal('admin');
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
                  setPortal('order');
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
  const initial = parseUrlParams();
  const [portal, setPortal] = useState<PortalType>(initial.portal);
  const [tableId, setTableId] = useState<string>(initial.table);
  const [tableLockedByQr, setTableLockedByQr] = useState<boolean>(
    initial.tableLockedByQr
  );
  const [isPublicTakeawayRoot, setIsPublicTakeawayRoot] = useState<boolean>(
    initial.isPublicTakeawayRoot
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
      setIsPublicTakeawayRoot(next.isPublicTakeawayRoot);
      if (next.demoParamEnabled) setSwitcherUnlocked(true);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  return (
    <ErrorBoundary>
      <PortalDataProvider portal={portal}>
        <AppShell
          portal={portal}
          setPortal={setPortal}
          tableId={tableId}
          setTableId={setTableId}
          tableLockedByQr={tableLockedByQr}
          isPublicTakeawayRoot={isPublicTakeawayRoot}
          switcherUnlocked={switcherUnlocked}
          setSwitcherUnlocked={setSwitcherUnlocked}
        />
      </PortalDataProvider>
    </ErrorBoundary>
  );
}

import React, { useEffect, useState } from 'react';
import { Flame, LayoutDashboard, Smartphone } from 'lucide-react';
import { PortalDataProvider } from './context/PortalDataProvider';
import { CustomerPortal } from './components/customer/CustomerPortal';
import { OrderPortal } from './components/order/OrderPortal';
import { AdminPortal } from './components/admin/AdminPortal';
import { PortalType } from './types/brewos';

function parseUrlParams(): {
  portal: PortalType;
  table: string;
  explicitPortalInUrl: boolean;
} {
  if (typeof window === 'undefined') {
    return { portal: 'customer', table: 'T4', explicitPortalInUrl: false };
  }
  const params = new URLSearchParams(window.location.search);
  const rawPortal = params.get('portal');
  const explicitPortalInUrl =
    rawPortal === 'customer' || rawPortal === 'order' || rawPortal === 'admin';
  const portal: PortalType = explicitPortalInUrl ? rawPortal : 'customer';
  const table = (params.get('table') || 'T4').toUpperCase();
  return { portal, table, explicitPortalInUrl };
}

export default function App() {
  const initial = parseUrlParams();
  const [portal, setPortal] = useState<PortalType>(initial.portal);
  const [tableId, setTableId] = useState<string>(initial.table);
  const [explicitPortalInUrl, setExplicitPortalInUrl] = useState<boolean>(
    initial.explicitPortalInUrl
  );
  const [switcherUnlocked, setSwitcherUnlocked] = useState<boolean>(false);

  // Keep state synced with browser back/forward navigation
  useEffect(() => {
    const onPopState = () => {
      const next = parseUrlParams();
      setPortal(next.portal);
      setTableId(next.table);
      setExplicitPortalInUrl(next.explicitPortalInUrl);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const showDemoSwitcher = !explicitPortalInUrl || switcherUnlocked;

  const handleSwitchPortal = (nextPortal: PortalType) => {
    setPortal(nextPortal);
  };

  const handleUnlockSwitcher = () => {
    setSwitcherUnlocked(true);
  };

  return (
    <PortalDataProvider portal={portal}>
      <div className="min-h-screen flex flex-col">
        {/* Top Demo Workspace Switcher Bar — Auto-hidden whenever ?portal= is explicitly in the URL */}
        {showDemoSwitcher && (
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

        {/* Active Portal View */}
        <div className="flex-1">
          {portal === 'customer' && (
            <CustomerPortal
              tableId={tableId}
              onChangeTable={setTableId}
              showDemoControls={showDemoSwitcher}
            />
          )}
          {portal === 'order' && <OrderPortal />}
          {portal === 'admin' && (
            <AdminPortal
              demoSwitcherHiddenByUrl={explicitPortalInUrl && !switcherUnlocked}
              onUnlockDemoSwitcher={handleUnlockSwitcher}
            />
          )}
        </div>
      </div>
    </PortalDataProvider>
  );
}

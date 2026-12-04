import React, { useMemo, useState } from 'react';
import {
  Archive,
  BarChart3,
  BellRing,
  Check,
  Droplets,
  FileSpreadsheet,
  LayoutGrid,
  Lock,
  Minus,
  Package,
  Plus,
  QrCode,
  Receipt,
  Search,
  Shield,
  ShoppingBag,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { usePortalData } from '../../context/PortalDataProvider';
import { placeOrderAtomic, resolveServiceRequest } from '../../services/db';
import { AdminRole, Bill, CartItem, MenuItem, OrderType } from '../../types/brewos';
import { useScreenWakeLock } from '../../utils/audioAndWakeLock';
import {
  calculateParcelCharge,
  formatINR,
  isTakeawayOrder,
  roundMoney,
} from '../../utils/billing';
import {
  getEffectiveItemPricing,
  getResolvedCategories,
} from '../../utils/menuSchedule';
import { DietaryMark } from '../shared/DietaryMark';
import { ItemCustomizerSheet } from '../shared/ItemCustomizerSheet';
import { BillDetailDrawer } from './BillDetailDrawer';
import {
  AnalyticsCrmAuditTab,
  BillArchiveTab,
  MenuManagerTab,
  TablesSecurityQrTab,
} from './OwnerTabs';
import { ZReportModal } from './ZReportModal';

type AdminTab = 'LIVE' | 'ARCHIVE' | 'MENU' | 'TABLES_QR' | 'ANALYTICS';

interface AdminPortalProps {
  demoSwitcherHiddenByUrl: boolean;
  onUnlockDemoSwitcher: () => void;
}

export function AdminPortal({
  demoSwitcherHiddenByUrl,
  onUnlockDemoSwitcher,
}: AdminPortalProps) {
  const { cafe, openBills, serviceRequests, telemetry } = usePortalData();

  // Keep Admin tablet awake mid-shift
  useScreenWakeLock(true);

  const [role, setRole] = useState<AdminRole>('CASHIER');
  const [activeTab, setActiveTab] = useState<AdminTab>('LIVE');
  const [selectedBillId, setSelectedBillId] = useState<string | null>(null);

  // 4-Digit Owner PIN Gate Modal
  const [showPinModal, setShowPinModal] = useState(false);
  const [pendingOwnerTab, setPendingOwnerTab] = useState<AdminTab | null>(null);
  const [pinEntry, setPinEntry] = useState('');
  const [pinError, setPinError] = useState('');

  // Day-End Z-Report Modal (accessible to both Cashier & Owner)
  const [showZReport, setShowZReport] = useState(false);

  // Manual Counter Order POS Drawer
  const [showCounterPos, setShowCounterPos] = useState(false);
  const [posOrderType, setPosOrderType] = useState<OrderType>('DINE_IN');
  const [posTableId, setPosTableId] = useState('T1');
  const [posTargetBillId, setPosTargetBillId] = useState<string>('NEW');
  const [posWaiveParcel, setPosWaiveParcel] = useState(false);
  const [posName, setPosName] = useState('');
  const [posPhone, setPosPhone] = useState('');
  const [posSearch, setPosSearch] = useState('');
  const [posCategory, setPosCategory] = useState('ALL');
  const [posCart, setPosCart] = useState<CartItem[]>([]);
  const [posCustomItem, setPosCustomItem] = useState<MenuItem | null>(null);
  const [submittingPos, setSubmittingPos] = useState(false);

  const requestOwnerAccess = (targetTab?: AdminTab) => {
    if (role === 'OWNER') {
      if (targetTab) setActiveTab(targetTab);
      return;
    }
    setPendingOwnerTab(targetTab ?? null);
    setPinEntry('');
    setPinError('');
    setShowPinModal(true);
  };

  const handlePinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const expected = cafe?.settings.ownerPin || '1234';
    if (pinEntry.trim() === expected) {
      setRole('OWNER');
      setShowPinModal(false);
      if (pendingOwnerTab) {
        setActiveTab(pendingOwnerTab);
      }
      setPendingOwnerTab(null);
      setPinEntry('');
      setPinError('');
    } else {
      setPinError('Incorrect 4-digit Owner PIN.');
    }
  };

  const handleSwitchToCashier = () => {
    setRole('CASHIER');
    setActiveTab('LIVE');
  };

  // Separate active OPEN Takeaway/Parcel bills from Dine-In table bills
  const openTakeawayBills = useMemo(
    () =>
      openBills
        .filter((b) => isTakeawayOrder(b))
        .sort((a, b) => b.created_at - a.created_at),
    [openBills]
  );

  // Group OPEN Dine-In bills cleanly by Table Card
  const groupedTableCards = useMemo(() => {
    const map = new Map<string, Bill[]>();
    for (const b of openBills) {
      if (isTakeawayOrder(b)) continue;
      const list = map.get(b.table_id) || [];
      list.push(b);
      map.set(b.table_id, list);
    }

    const orderedTableIds = cafe
      ? cafe.tables.map((t) => t.id)
      : Array.from(map.keys());

    // Include any extra table IDs that have open bills
    for (const id of map.keys()) {
      if (!orderedTableIds.includes(id)) orderedTableIds.push(id);
    }

    return orderedTableIds.map((id) => {
      const bills = map.get(id) || [];
      const total = bills.reduce((sum, b) => sum + b.total, 0);
      const label =
        cafe?.tables.find((t) => t.id === id)?.label || `Table ${id}`;
      return { id, label, bills, total };
    });
  }, [openBills, cafe]);

  const activeTables = groupedTableCards.filter((t) => t.bills.length > 0);
  const emptyTables = groupedTableCards.filter((t) => t.bills.length === 0);

  const selectedBill = useMemo(
    () => openBills.find((b) => b.bill_id === selectedBillId) || null,
    [openBills, selectedBillId]
  );

  const siblingBillsForSelected = useMemo(() => {
    if (!selectedBill) return [];
    return openBills.filter((b) => b.table_id === selectedBill.table_id);
  }, [openBills, selectedBill]);

  const resolvedCategories = useMemo(
    () => getResolvedCategories(cafe),
    [cafe]
  );

  const categoryMap = useMemo(
    () => new Map(resolvedCategories.map((c) => [c.name, c])),
    [resolvedCategories]
  );

  const allCategories = useMemo(
    () => resolvedCategories.map((c) => c.name),
    [resolvedCategories]
  );

  const posFilteredItems = useMemo(() => {
    if (!cafe) return [];
    const q = posSearch.trim().toLowerCase();
    return cafe.menuItems.filter((item) => {
      if (!item.inStock) return false;
      if (posCategory !== 'ALL' && item.category !== posCategory) return false;
      if (q) {
        return (
          item.name.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [cafe, posSearch, posCategory]);

  const addPosItem = (ci: CartItem) => {
    setPosCart((prev) => {
      const idx = prev.findIndex((p) => p.cartKey === ci.cartKey);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], quantity: next[idx].quantity + ci.quantity };
        return next;
      }
      return [...prev, ci];
    });
  };

  const quickAddPos = (item: MenuItem) => {
    const pricing = getEffectiveItemPricing(item, categoryMap, new Date());
    if (item.modifierGroups.length > 0) {
      setPosCustomItem(item);
      return;
    }
    addPosItem({
      cartKey: `${item.id}____${pricing.effectivePrice}`,
      menuItem: item,
      quantity: 1,
      modifiers: [],
      unitPrice: pricing.effectivePrice,
      ...(pricing.isDiscounted
        ? { originalUnitPrice: pricing.originalPrice, promoLabel: pricing.promoLabel }
        : {}),
      effectiveDietary: item.dietary,
      note: '',
    });
  };

  const updatePosQty = (cartKey: string, delta: number) => {
    setPosCart((prev) =>
      prev
        .map((c) =>
          c.cartKey === cartKey ? { ...c, quantity: c.quantity + delta } : c
        )
        .filter((c) => c.quantity > 0)
    );
  };

  const openCounterDrawer = (mode: OrderType, presetTable?: string) => {
    setPosOrderType(mode);
    setPosTargetBillId('NEW');
    setPosWaiveParcel(false);
    if (mode === 'DINE_IN') {
      setPosTableId(presetTable || cafe?.tables[0]?.id || 'T1');
    } else {
      setPosTableId('Takeaway');
    }
    setShowCounterPos(true);
  };

  const posItemsSubtotal = useMemo(
    () =>
      roundMoney(posCart.reduce((s, c) => s + c.unitPrice * c.quantity, 0)),
    [posCart]
  );

  const posSelectedExistingBill = useMemo(
    () =>
      posTargetBillId !== 'NEW'
        ? openBills.find((b) => b.bill_id === posTargetBillId) || null
        : null,
    [openBills, posTargetBillId]
  );

  const posParcelCharge = useMemo(() => {
    if (posOrderType !== 'TAKEAWAY' || !cafe) return 0;
    const isWaived = posSelectedExistingBill
      ? Boolean(posSelectedExistingBill.parcel_charge_waived)
      : posWaiveParcel;
    if (posSelectedExistingBill && cafe.settings.parcelChargeMode === 'FLAT') {
      return 0; // Already charged flat once on the open takeaway bill
    }
    return calculateParcelCharge(
      posCart.map((c) => ({ quantity: c.quantity })),
      'TAKEAWAY',
      cafe.settings,
      isWaived
    );
  }, [posOrderType, cafe, posCart, posWaiveParcel, posSelectedExistingBill]);

  const posTotal = useMemo(
    () => roundMoney((posItemsSubtotal + posParcelCharge) * 1.05),
    [posItemsSubtotal, posParcelCharge]
  );

  const handleSubmitCounterPos = async () => {
    if (posCart.length === 0 || !cafe) return;
    setSubmittingPos(true);
    try {
      const { bill } = await placeOrderAtomic({
        tableId: posOrderType === 'TAKEAWAY' ? 'Takeaway' : posTableId,
        customerName:
          posName.trim() ||
          (posOrderType === 'TAKEAWAY' ? '' : 'Counter Guest'),
        customerPhone: posPhone.replace(/\D/g, ''),
        source: 'ADMIN_POS',
        cartItems: posCart,
        existingBillId: posTargetBillId !== 'NEW' ? posTargetBillId : null,
        orderType: posOrderType,
        parcelChargeWaived: posWaiveParcel,
        cafeSettings: cafe.settings,
      });
      setPosCart([]);
      setPosName('');
      setPosPhone('');
      setPosTargetBillId('NEW');
      setPosWaiveParcel(false);
      setShowCounterPos(false);
      setSelectedBillId(bill.bill_id);
    } finally {
      setSubmittingPos(false);
    }
  };

  if (!cafe) {
    return (
      <div className="min-h-[80vh] flex items-center justify-center bg-[#F7F5F0]">
        <div className="w-8 h-8 rounded-full border-2 border-[#9A4D1A] border-t-transparent animate-spin" />
      </div>
    );
  }

  const navItems: Array<{
    id: AdminTab;
    label: string;
    icon: React.ReactNode;
    ownerOnly: boolean;
  }> = [
    {
      id: 'LIVE',
      label: 'Live Tables',
      icon: <LayoutGrid className="w-4 h-4" />,
      ownerOnly: false,
    },
    {
      id: 'ARCHIVE',
      label: 'Bill Archive',
      icon: <Archive className="w-4 h-4" />,
      ownerOnly: true,
    },
    {
      id: 'MENU',
      label: 'Menu & Pricing',
      icon: <UtensilsCrossed className="w-4 h-4" />,
      ownerOnly: true,
    },
    {
      id: 'TABLES_QR',
      label: 'Tables & QR',
      icon: <QrCode className="w-4 h-4" />,
      ownerOnly: true,
    },
    {
      id: 'ANALYTICS',
      label: 'Analytics & CRM',
      icon: <BarChart3 className="w-4 h-4" />,
      ownerOnly: true,
    },
  ];

  const liveOpenRevenue = openBills.reduce((sum, b) => sum + b.total, 0);

  return (
    <div className="min-h-[calc(100vh-48px)] bg-[#F7F5F0] text-[#1C1613] flex flex-col lg:flex-row">
      {/* Tablet/Desktop Left Navigation Rail */}
      <aside className="no-print lg:w-64 lg:shrink-0 bg-white border-b lg:border-b-0 lg:border-r border-[#E7E2D8] flex flex-col">
        <div className="px-4 py-4 border-b border-[#EAE4D9] flex items-center justify-between lg:block">
          <div>
            <h1 className="text-lg font-bold text-[#1C1613] leading-tight">
              {cafe.settings.cafeName}
            </h1>
            <p className="text-xs text-[#6E6359]">Billing &amp; Operations</p>
          </div>

          {/* Role Switcher */}
          <div className="lg:mt-3 inline-flex items-center gap-1 p-1 rounded-xl bg-[#F3EFE8] border border-[#E7E2D8]">
            <button
              type="button"
              onClick={handleSwitchToCashier}
              className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold transition-colors ${
                role === 'CASHIER'
                  ? 'bg-white text-[#1C1613] shadow-xs'
                  : 'text-[#6E6359]'
              }`}
            >
              Cashier
            </button>
            <button
              type="button"
              onClick={() => requestOwnerAccess()}
              className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold flex items-center gap-1 transition-colors ${
                role === 'OWNER'
                  ? 'bg-[#1C1613] text-white shadow-xs'
                  : 'text-[#6E6359]'
              }`}
            >
              {role === 'CASHIER' && <Lock className="w-3 h-3" />}
              <span>Owner</span>
            </button>
          </div>
        </div>

        {/* Navigation Links */}
        <nav className="flex lg:flex-col gap-1 p-2.5 overflow-x-auto no-scrollbar">
          {navItems.map((item) => {
            const isActive = activeTab === item.id;
            const locked = item.ownerOnly && role !== 'OWNER';
            return (
              <button
                key={item.id}
                type="button"
                onClick={() =>
                  locked ? requestOwnerAccess(item.id) : setActiveTab(item.id)
                }
                className={`min-h-[44px] px-3.5 rounded-xl flex items-center justify-between gap-2.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                  isActive
                    ? 'bg-[#1C1613] text-white'
                    : 'text-[#6E6359] hover:bg-[#F3EFE8] hover:text-[#1C1613]'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  {item.icon}
                  <span>{item.label}</span>
                </span>
                {locked && <Lock className="w-3 h-3 opacity-60" />}
              </button>
            );
          })}

          {/* 1-Tap Day-End Z-Report (Available to both Cashier & Owner) */}
          <button
            type="button"
            onClick={() => setShowZReport(true)}
            className="min-h-[44px] px-3.5 rounded-xl border border-[#EBD8C3] bg-[#FAF3EC] hover:bg-[#F3E6D6] text-[#9A4D1A] flex items-center gap-2.5 text-xs font-bold whitespace-nowrap shrink-0 lg:mt-2 transition-colors"
          >
            <FileSpreadsheet className="w-4 h-4 shrink-0" />
            <span>Day-End Z-Report</span>
          </button>
        </nav>

        {/* Subtle Quota Health Footer inside Sidebar */}
        <div className="hidden lg:block mt-auto p-4 border-t border-[#EAE4D9] text-[11px] text-[#6E6359] space-y-1">
          <div className="flex items-center justify-between">
            <span>Sync Mode</span>
            <span className="font-semibold text-[#1C1613]">
              {telemetry.mode === 'FIRESTORE_LIVE' ? 'Firestore Live' : 'Local Preview'}
            </span>
          </div>
          <div className="flex items-center justify-between font-mono tabular-nums">
            <span>Session Reads</span>
            <span className="text-[#15803D] font-semibold">{telemetry.sessionReads}</span>
          </div>
        </div>
      </aside>

      {/* Main Content Canvas */}
      <main className="flex-1 min-w-0 p-4 sm:p-6 max-w-6xl w-full mx-auto">
        {activeTab === 'LIVE' && (
          <div className="space-y-6">
            {/* Top Action Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-2xl font-bold text-[#1C1613]">
                  Live Tables Dashboard
                </h2>
                <p className="text-xs text-[#6E6359] mt-0.5 tabular-nums">
                  {openBills.length} open {openBills.length === 1 ? 'bill' : 'bills'} ·{' '}
                  {formatINR(liveOpenRevenue)} active floor value
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowZReport(true)}
                  className="min-h-[46px] px-3.5 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-[#1C1613] text-xs font-bold flex items-center gap-2 whitespace-nowrap"
                >
                  <FileSpreadsheet className="w-4 h-4 text-[#9A4D1A]" />
                  <span>Day-End Z-Report</span>
                </button>
                <button
                  type="button"
                  onClick={() => openCounterDrawer('TAKEAWAY')}
                  className="min-h-[46px] px-3.5 rounded-xl bg-[#6D28D9] hover:bg-[#5B21B6] text-white text-xs font-bold flex items-center gap-2 whitespace-nowrap"
                >
                  <Package className="w-4 h-4" />
                  <span>+ New Takeaway</span>
                </button>
                <button
                  type="button"
                  onClick={() => openCounterDrawer('DINE_IN')}
                  className="min-h-[46px] px-4 rounded-xl bg-[#9A4D1A] hover:bg-[#7F3D13] text-white text-xs font-bold flex items-center gap-2 whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" />
                  <span>Manual Counter Order</span>
                </button>
              </div>
            </div>

            {/* Live Service Request Alerts */}
            {serviceRequests.length > 0 && (
              <section className="space-y-2">
                <h3 className="text-xs font-bold text-[#9A4D1A] uppercase tracking-wide">
                  Table Service Alerts ({serviceRequests.length})
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {serviceRequests.map((req) => {
                    const meta = {
                      WATER: {
                        label: 'Needs Water',
                        icon: <Droplets className="w-4 h-4 text-[#0369A1]" />,
                      },
                      WAITER: {
                        label: 'Calling Waiter',
                        icon: <BellRing className="w-4 h-4 text-[#9A4D1A]" />,
                      },
                      BILL: {
                        label: 'Asked for Bill',
                        icon: <Receipt className="w-4 h-4 text-[#15803D]" />,
                      },
                    }[req.type];
                    return (
                      <div
                        key={req.req_id}
                        className="bg-white rounded-xl border border-[#EBD8C3] p-3.5 flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-9 h-9 rounded-xl bg-[#FAF3EC] flex items-center justify-center shrink-0">
                            {meta.icon}
                          </div>
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-[#1C1613] truncate">
                              {req.table_id} · {meta.label}
                            </p>
                            <p className="text-xs text-[#6E6359] truncate">
                              {req.customer_name} ·{' '}
                              {new Date(req.created_at).toLocaleTimeString('en-IN', {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void resolveServiceRequest(req.req_id)}
                          className="min-h-[40px] px-3.5 rounded-xl bg-[#1C1613] hover:bg-[#322721] text-white text-xs font-semibold flex items-center gap-1.5 shrink-0"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Dismiss</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Active Takeaways / Parcels Strip */}
            {openTakeawayBills.length > 0 && (
              <section className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-[#1C1613] flex items-center gap-2">
                    <Package className="w-4 h-4 text-[#6D28D9]" />
                    <span>Active Takeaways / Parcels ({openTakeawayBills.length})</span>
                  </h3>
                  <button
                    type="button"
                    onClick={() => openCounterDrawer('TAKEAWAY')}
                    className="text-xs font-bold text-[#6D28D9] hover:underline"
                  >
                    + New Parcel
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {openTakeawayBills.map((bill) => {
                    const itemCount = bill.items
                      .filter((i) => !i.voided)
                      .reduce((s, i) => s + i.quantity, 0);
                    return (
                      <button
                        key={bill.bill_id}
                        type="button"
                        onClick={() => setSelectedBillId(bill.bill_id)}
                        className="bg-white rounded-2xl border border-[#DDD6FE] hover:border-[#6D28D9] p-4 text-left flex items-center justify-between gap-3 transition-colors shadow-xs"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="inline-flex items-center px-2 py-0.5 rounded-lg bg-[#6D28D9] text-white font-mono text-xs font-bold tabular-nums">
                              {bill.token_number || 'PARCEL'}
                            </span>
                            <span className="text-xs text-[#6E6359] font-mono">
                              {bill.bill_id}
                            </span>
                          </div>
                          <p className="text-sm font-bold text-[#1C1613] truncate">
                            {bill.customer_name}
                          </p>
                          <p className="text-xs text-[#6E6359] tabular-nums">
                            {itemCount} {itemCount === 1 ? 'item' : 'items'}
                            {(bill.parcel_charge || 0) > 0
                              ? ` · Parcel ${formatINR(bill.parcel_charge || 0)}`
                              : ''}
                          </p>
                        </div>
                        <div className="text-right shrink-0">
                          <span className="block font-mono text-base font-bold text-[#1C1613] tabular-nums">
                            {formatINR(bill.total)}
                          </span>
                          <span className="text-[11px] font-semibold text-[#6D28D9]">
                            Settle →
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Active Occupied Table Cards */}
            <section className="space-y-3">
              <h3 className="text-sm font-bold text-[#1C1613]">
                Active Tables ({activeTables.length})
              </h3>

              {activeTables.length === 0 ? (
                <div className="bg-white rounded-2xl border border-[#E7E2D8] p-10 text-center space-y-2">
                  <p className="text-base font-bold text-[#1C1613]">
                    No open dine-in bills right now
                  </p>
                  <p className="text-xs text-[#6E6359]">
                    Orders placed via Table QR, Staff KDS, or Manual Counter POS appear
                    here automatically.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                  {activeTables.map((table) => (
                    <div
                      key={table.id}
                      className="bg-white rounded-2xl border border-[#E7E2D8] overflow-hidden"
                    >
                      <div className="px-4 py-3.5 bg-[#FAF8F4] border-b border-[#EAE4D9] flex items-center justify-between gap-2">
                        <div>
                          <h4 className="text-base font-bold text-[#1C1613]">
                            {table.label}
                          </h4>
                          <p className="text-xs text-[#6E6359] tabular-nums">
                            {table.bills.length}{' '}
                            {table.bills.length === 1 ? 'Active Bill' : 'Active Bills'}
                          </p>
                        </div>
                        <span className="font-mono text-lg font-bold text-[#9A4D1A] tabular-nums">
                          {formatINR(table.total)}
                        </span>
                      </div>

                      <div className="divide-y divide-[#F0EBE2]">
                        {table.bills.map((bill) => {
                          const itemCount = bill.items
                            .filter((i) => !i.voided)
                            .reduce((s, i) => s + i.quantity, 0);
                          return (
                            <button
                              key={bill.bill_id}
                              type="button"
                              onClick={() => setSelectedBillId(bill.bill_id)}
                              className="w-full min-h-[60px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[#FAF8F4] transition-colors"
                            >
                              <div className="min-w-0">
                                <p className="text-sm font-semibold text-[#1C1613] truncate">
                                  {bill.customer_name}
                                </p>
                                <p className="text-xs text-[#6E6359] font-mono truncate">
                                  {bill.bill_id} · {itemCount} items ·{' '}
                                  {bill.source === 'QR'
                                    ? 'QR'
                                    : bill.source === 'ORDER_PORTAL'
                                    ? 'Staff'
                                    : 'Counter'}
                                </p>
                              </div>
                              <div className="text-right shrink-0">
                                <span className="block font-mono text-sm font-bold text-[#1C1613] tabular-nums">
                                  {formatINR(bill.total)}
                                </span>
                                <span className="text-[11px] font-semibold text-[#9A4D1A]">
                                  Settle →
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Available Tables Overview */}
            {emptyTables.length > 0 && (
              <section className="space-y-2.5 pt-2">
                <h3 className="text-xs font-semibold text-[#6E6359]">
                  Available Tables ({emptyTables.length})
                </h3>
                <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2.5">
                  {emptyTables.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => openCounterDrawer('DINE_IN', t.id)}
                      className="min-h-[56px] rounded-xl bg-white border border-[#E7E2D8] hover:border-[#9A4D1A] p-2.5 text-left transition-colors"
                    >
                      <span className="block font-mono text-sm font-bold text-[#1C1613]">
                        {t.id}
                      </span>
                      <span className="block text-[11px] text-[#6E6359]">Open</span>
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}

        {activeTab === 'ARCHIVE' && role === 'OWNER' && <BillArchiveTab cafe={cafe} />}
        {activeTab === 'MENU' && role === 'OWNER' && <MenuManagerTab cafe={cafe} />}
        {activeTab === 'TABLES_QR' && role === 'OWNER' && (
          <TablesSecurityQrTab
            cafe={cafe}
            telemetry={telemetry}
            demoSwitcherHiddenByUrl={demoSwitcherHiddenByUrl}
            onUnlockDemoSwitcher={onUnlockDemoSwitcher}
          />
        )}
        {activeTab === 'ANALYTICS' && role === 'OWNER' && (
          <AnalyticsCrmAuditTab
            cafe={cafe}
            onNavigateSettings={() => setActiveTab('TABLES_QR')}
          />
        )}
      </main>

      {/* Bill Detail & Settlement Drawer */}
      {selectedBill && (
        <BillDetailDrawer
          bill={selectedBill}
          siblingTableBills={siblingBillsForSelected}
          cafe={cafe}
          role={role}
          onClose={() => setSelectedBillId(null)}
          onOpenUpiSettings={() => {
            setSelectedBillId(null);
            requestOwnerAccess('TABLES_QR');
          }}
        />
      )}

      {/* 4-Digit Owner PIN Gate Modal */}
      {showPinModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Enter Owner PIN"
        >
          <form
            onSubmit={handlePinSubmit}
            className="w-full max-w-sm bg-white rounded-2xl border border-[#E7E2D8] p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Shield className="w-5 h-5 text-[#9A4D1A]" />
                <h3 className="text-base font-bold text-[#1C1613]">Owner Access PIN</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowPinModal(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl hover:bg-[#F3EFE8]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#6E6359]">
              Enter your 4-digit Owner PIN to unlock Menu Management, Archive, QR Setup,
              unlimited discounts, and Analytics.
              {cafe.settings.ownerPin === '1234' && (
                <span className="block mt-1 font-mono text-[#9A4D1A]">
                  Default PIN: 1234 (editable in Tables &amp; QR Settings)
                </span>
              )}
            </p>
            <input
              type="password"
              inputMode="numeric"
              maxLength={4}
              autoFocus
              required
              value={pinEntry}
              onChange={(e) => {
                setPinEntry(e.target.value.replace(/\D/g, '').slice(0, 4));
                setPinError('');
              }}
              placeholder="••••"
              className="w-full min-h-[52px] text-center font-mono text-2xl tracking-[0.4em] rounded-xl border border-[#E2DACD] bg-[#FBF9F5] outline-none focus:border-[#9A4D1A]"
            />
            {pinError && (
              <p className="text-xs font-semibold text-[#B91C1C]">{pinError}</p>
            )}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setShowPinModal(false)}
                className="min-h-[46px] rounded-xl border border-[#D8D0C3] text-sm font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="min-h-[46px] rounded-xl bg-[#1C1613] text-white text-sm font-bold"
              >
                Unlock Owner
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Manual Counter Order POS Drawer */}
      {showCounterPos && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/55"
          role="dialog"
          aria-modal="true"
          aria-label="Manual Counter Order"
        >
          <div className="w-full max-w-4xl bg-white h-full flex flex-col border-l border-[#E7E2D8] shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#EAE4D9] flex items-center justify-between bg-[#FAF8F4]">
              <div>
                <h3 className="text-lg font-bold text-[#1C1613]">
                  Manual Counter POS Order
                </h3>
                <p className="text-xs text-[#6E6359]">
                  Creates an open bill and routes Kitchen / Barista KOTs immediately
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCounterPos(false)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-[#EAE4D9]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-hidden grid grid-cols-1 lg:grid-cols-12">
              {/* Left Menu Picker */}
              <div className="lg:col-span-7 flex flex-col overflow-hidden border-b lg:border-b-0 lg:border-r border-[#EAE4D9]">
                <div className="p-4 space-y-3 border-b border-[#EAE4D9] bg-[#FAF8F4]">
                  {/* Segmented Dine-In | Takeaway / Parcel Toggle */}
                  <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#EAE4D9]">
                    <button
                      type="button"
                      onClick={() => {
                        setPosOrderType('DINE_IN');
                        setPosTargetBillId('NEW');
                        if (posTableId === 'Takeaway') {
                          setPosTableId(cafe.tables[0]?.id || 'T1');
                        }
                      }}
                      className={`min-h-[40px] rounded-lg text-xs font-bold transition-colors ${
                        posOrderType === 'DINE_IN'
                          ? 'bg-white text-[#1C1613] shadow-xs'
                          : 'text-[#6E6359] hover:text-[#1C1613]'
                      }`}
                    >
                      Dine-In Table
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPosOrderType('TAKEAWAY');
                        setPosTableId('Takeaway');
                        setPosTargetBillId('NEW');
                      }}
                      className={`min-h-[40px] rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
                        posOrderType === 'TAKEAWAY'
                          ? 'bg-[#6D28D9] text-white shadow-xs'
                          : 'text-[#6E6359] hover:text-[#1C1613]'
                      }`}
                    >
                      <Package className="w-3.5 h-3.5" />
                      <span>Takeaway / Parcel</span>
                    </button>
                  </div>

                  {/* Table Selector (Dine-In only) OR Existing Takeaway Add-On Selector */}
                  {posOrderType === 'DINE_IN' ? (
                    <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
                      {cafe.tables.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => {
                            setPosTableId(t.id);
                            setPosTargetBillId('NEW');
                          }}
                          className={`min-h-[38px] px-3 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 border ${
                            posTableId === t.id
                              ? 'bg-[#1C1613] border-[#1C1613] text-white'
                              : 'bg-white border-[#E2DACD] text-[#1C1613]'
                          }`}
                        >
                          {t.id}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      <p className="text-[11px] font-semibold text-[#6E6359]">
                        Takeaway Token Destination:
                      </p>
                      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
                        <button
                          type="button"
                          onClick={() => setPosTargetBillId('NEW')}
                          className={`min-h-[38px] px-3 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 border ${
                            posTargetBillId === 'NEW'
                              ? 'bg-[#6D28D9] border-[#6D28D9] text-white'
                              : 'bg-white border-[#E2DACD] text-[#1C1613]'
                          }`}
                        >
                          + New Token (Auto)
                        </button>
                        {openTakeawayBills.map((tb) => (
                          <button
                            key={tb.bill_id}
                            type="button"
                            onClick={() => setPosTargetBillId(tb.bill_id)}
                            className={`min-h-[38px] px-3 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 border ${
                              posTargetBillId === tb.bill_id
                                ? 'bg-[#6D28D9] border-[#6D28D9] text-white'
                                : 'bg-white border-[#E2DACD] text-[#1C1613]'
                            }`}
                          >
                            Add-On {tb.token_number || 'Parcel'} · {tb.customer_name}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {posTargetBillId === 'NEW' && (
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={posName}
                        onChange={(e) => setPosName(e.target.value)}
                        placeholder={
                          posOrderType === 'TAKEAWAY'
                            ? 'Guest Name (Optional · Auto Token)'
                            : 'Guest Name (Counter Guest)'
                        }
                        className="min-h-[42px] px-3 rounded-xl bg-white border border-[#E2DACD] text-xs"
                      />
                      <input
                        type="tel"
                        value={posPhone}
                        onChange={(e) =>
                          setPosPhone(e.target.value.replace(/\D/g, '').slice(0, 10))
                        }
                        placeholder="Phone (Optional · WhatsApp)"
                        className="min-h-[42px] px-3 rounded-xl bg-white border border-[#E2DACD] font-mono text-xs"
                      />
                    </div>
                  )}

                  <div className="flex gap-2">
                    <div className="relative flex-1">
                      <Search className="w-4 h-4 text-[#6E6359] absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="search"
                        value={posSearch}
                        onChange={(e) => setPosSearch(e.target.value)}
                        placeholder="Search 170+ items..."
                        className="w-full min-h-[42px] pl-9 pr-3 rounded-xl bg-white border border-[#E2DACD] text-xs"
                      />
                    </div>
                    <select
                      value={posCategory}
                      onChange={(e) => setPosCategory(e.target.value)}
                      className="min-h-[42px] max-w-[155px] px-2.5 rounded-xl bg-white border border-[#E2DACD] text-xs"
                    >
                      <option value="ALL">All Categories</option>
                      {allCategories.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto p-3 grid grid-cols-2 sm:grid-cols-3 gap-2 content-start bg-[#F7F5F0]">
                  {(() => {
                    const nowPos = new Date();
                    return posFilteredItems.map((item) => {
                      const pricing = getEffectiveItemPricing(item, categoryMap, nowPos);
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => quickAddPos(item)}
                          className="min-h-[84px] p-2.5 rounded-xl bg-white hover:border-[#9A4D1A] border border-[#E7E2D8] text-left flex flex-col justify-between"
                        >
                          <div className="flex items-start justify-between gap-1">
                            <span className="text-xs font-semibold text-[#1C1613] line-clamp-2">
                              {item.name}
                            </span>
                            <DietaryMark dietary={item.dietary} />
                          </div>
                          <div className="mt-2 space-y-0.5">
                            <div className="flex items-baseline gap-1.5 font-mono text-xs tabular-nums">
                              {pricing.isDiscounted && (
                                <span className="line-through text-[#8C8277] text-[11px]">
                                  {formatINR(pricing.originalPrice)}
                                </span>
                              )}
                              <span className="font-bold text-[#9A4D1A]">
                                {formatINR(pricing.effectivePrice)}
                              </span>
                            </div>
                            {pricing.isDiscounted && (
                              <span className="block text-[10px] font-bold text-[#15803D] truncate">
                                Happy Hour -{pricing.discountPercent}%
                              </span>
                            )}
                            {!pricing.isAvailable && pricing.scheduleWindowText && (
                              <span className="block text-[10px] text-[#6E6359] truncate">
                                Scheduled: {pricing.scheduleWindowText}
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    });
                  })()}
                </div>
              </div>

              {/* Right Cart */}
              <div className="lg:col-span-5 flex flex-col bg-white overflow-hidden">
                <div className="px-4 py-3 border-b border-[#EAE4D9] flex items-center justify-between">
                  <span className="text-sm font-bold flex items-center gap-2">
                    <ShoppingBag className="w-4 h-4 text-[#9A4D1A]" />
                    Counter Cart ({posCart.reduce((s, c) => s + c.quantity, 0)})
                  </span>
                  {posCart.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setPosCart([])}
                      className="text-xs text-[#B91C1C]"
                    >
                      Clear
                    </button>
                  )}
                </div>

                <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
                  {posCart.length === 0 ? (
                    <p className="text-xs text-[#6E6359] text-center py-10">
                      Tap menu items on the left to add them to this counter order.
                    </p>
                  ) : (
                    posCart.map((ci) => (
                      <div
                        key={ci.cartKey}
                        className="p-3 rounded-xl bg-[#FAF8F4] border border-[#EAE4D9] flex items-start justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-[#1C1613]">
                            {ci.menuItem.name}
                          </p>
                          {ci.modifiers.length > 0 && (
                            <p className="text-[11px] text-[#6E6359]">
                              {ci.modifiers.map((m) => m.optionLabel).join(' · ')}
                            </p>
                          )}
                          <p className="font-mono text-xs font-bold text-[#9A4D1A] mt-1 tabular-nums">
                            {formatINR(ci.unitPrice * ci.quantity)}
                          </p>
                        </div>
                        <div className="flex items-center rounded-lg border border-[#E2DACD] bg-white shrink-0">
                          <button
                            type="button"
                            onClick={() => updatePosQty(ci.cartKey, -1)}
                            className="w-8 h-8 flex items-center justify-center"
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <span className="w-6 text-center font-mono text-xs font-bold tabular-nums">
                            {ci.quantity}
                          </span>
                          <button
                            type="button"
                            onClick={() => updatePosQty(ci.cartKey, 1)}
                            className="w-8 h-8 flex items-center justify-center"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>

                <div className="p-4 border-t border-[#EAE4D9] space-y-2.5 bg-[#FAF8F4]">
                  {posOrderType === 'TAKEAWAY' && (
                    <div className="rounded-xl border border-[#DDD6FE] bg-[#F5F3FF] px-3 py-2 flex items-center justify-between gap-2 text-xs">
                      <div>
                        <span className="font-semibold text-[#1C1613]">
                          Parcel Packaging Charge
                        </span>
                        <span className="block text-[11px] text-[#6E6359] font-mono tabular-nums">
                          {posSelectedExistingBill?.parcel_charge_waived || posWaiveParcel
                            ? 'Waived (₹0)'
                            : cafe.settings.parcelChargeMode === 'NONE'
                            ? 'Disabled in Settings'
                            : cafe.settings.parcelChargeMode === 'FLAT'
                            ? `Flat ₹${cafe.settings.parcelChargeAmount ?? 15}/bill`
                            : `₹${cafe.settings.parcelChargeAmount ?? 15} × item qty`}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-mono font-bold text-[#6D28D9] tabular-nums">
                          {formatINR(posParcelCharge)}
                        </span>
                        {posTargetBillId === 'NEW' &&
                          cafe.settings.parcelChargeMode !== 'NONE' && (
                            <button
                              type="button"
                              onClick={() => setPosWaiveParcel((w) => !w)}
                              className={`min-h-[32px] px-2.5 rounded-lg text-[11px] font-bold border ${
                                posWaiveParcel
                                  ? 'bg-[#6D28D9] border-[#6D28D9] text-white'
                                  : 'bg-white border-[#D8D0C3] text-[#1C1613]'
                              }`}
                            >
                              {posWaiveParcel ? 'Waived ✓' : 'Waive'}
                            </button>
                          )}
                      </div>
                    </div>
                  )}

                  <div className="flex justify-between text-sm font-bold text-[#1C1613]">
                    <span>Est. Total (incl. 5% GST)</span>
                    <span className="font-mono tabular-nums">{formatINR(posTotal)}</span>
                  </div>
                  <button
                    type="button"
                    disabled={posCart.length === 0 || submittingPos}
                    onClick={handleSubmitCounterPos}
                    className={`w-full min-h-[50px] rounded-xl disabled:opacity-40 text-white font-bold text-sm ${
                      posOrderType === 'TAKEAWAY'
                        ? 'bg-[#6D28D9] hover:bg-[#5B21B6]'
                        : 'bg-[#1C1613] hover:bg-[#322721]'
                    }`}
                  >
                    {submittingPos
                      ? 'Dispatching...'
                      : posOrderType === 'TAKEAWAY'
                      ? posTargetBillId !== 'NEW'
                        ? 'Add Items to Parcel & Send KOT'
                        : 'Generate Parcel Token & Send KOT'
                      : 'Create Bill & Send KOT'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {showZReport && (
        <ZReportModal
          settings={cafe.settings}
          openBills={openBills}
          onClose={() => setShowZReport(false)}
        />
      )}

      {posCustomItem && (() => {
        const pricing = getEffectiveItemPricing(posCustomItem, categoryMap, new Date());
        return (
          <ItemCustomizerSheet
            item={posCustomItem}
            effectiveBasePrice={pricing.effectivePrice}
            promoLabel={pricing.promoLabel}
            onClose={() => setPosCustomItem(null)}
            onConfirm={addPosItem}
          />
        );
      })()}
    </div>
  );
}

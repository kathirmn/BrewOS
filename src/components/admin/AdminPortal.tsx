import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  BarChart3,
  BellRing,
  Bike,
  Boxes,
  Check,
  Clock,
  Droplets,
  FileSpreadsheet,
  GitMerge,
  LayoutGrid,
  Lock,
  LogOut,
  MessageCircle,
  Minus,
  Package,
  Phone,
  Plus,
  QrCode,
  Receipt,
  Search,
  Settings,
  ShoppingBag,
  UtensilsCrossed,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import { usePortalData } from '../../context/PortalDataProvider';
import {
  approvePendingTakeawayAtomic,
  cancelTakeawayBillAtomic,
  mergeBillsAtomic,
  placeOrderAtomic,
  resolveServiceRequest,
  settleBillAtomic,
  updateCafeDoc,
} from '../../services/db';
import {
  AdminRole,
  Bill,
  CartItem,
  MenuItem,
  OrderChannel,
} from '../../types/brewos';
import {
  playOrderChime,
  unlockOrderAudio,
  useScreenWakeLock,
} from '../../utils/audioAndWakeLock';
import {
  buildTakeawayReadyWhatsAppUrl,
  calculateParcelCharge,
  formatAggregatorLabel,
  formatBillNumber,
  formatINR,
  formatShortPickupBadge,
  getBillKdsPrepStatus,
  getOrderChannel,
  isAggregatorChannel,
  isAggregatorOrder,
  isOnlineTakeawayOrder,
  isTakeawayOrder,
  resolveAggregatorConfig,
  resolveDishChannelPrice,
  roundMoney,
  sanitizeTelHref,
} from '../../utils/billing';
import { getStockHealth } from '../../utils/inventoryMath';
import {
  getEffectiveItemPricing,
  getResolvedCategories,
} from '../../utils/menuSchedule';
import {
  clearRememberedDeviceSession,
  saveRememberedDeviceSession,
  validateRememberedDeviceSession,
  verifyAdminPortalPin,
  verifyOwnerOnlyPin,
} from '../../utils/pinAuth';
import { calculateGstTotals, resolveTaxConfig } from '../../utils/taxMath';
import { BrewOSWatermark } from '../BrewOSWatermark';
import { DietaryMark } from '../shared/DietaryMark';
import { CafeUninitializedState } from '../shared/ErrorBoundary';
import { ItemCustomizerSheet } from '../shared/ItemCustomizerSheet';
import { PinGateModal } from '../shared/PinGateModal';
import { StaffAuthScreen } from '../shared/StaffAuthScreen';
import { SyncStatusBadge } from '../shared/SyncStatusBadge';
import { BillDetailDrawer } from './BillDetailDrawer';
import {
  AnalyticsCrmAuditTab,
  BillArchiveTab,
  FloorAndQrTab,
  MenuManagerTab,
  SettingsSubTab,
  SettingsTab,
} from './OwnerTabs';
import { InventoryTab } from './InventoryTab';
import { PettyCashModal } from './PettyCashModal';
import { ZReportModal } from './ZReportModal';

type AdminTab =
  | 'LIVE'
  | 'ARCHIVE'
  | 'MENU'
  | 'INVENTORY'
  | 'FLOOR_QR'
  | 'SETTINGS'
  | 'ANALYTICS';

function formatDwellTime(oldestCreatedAt: number, now: number): string {
  const mins = Math.max(0, Math.floor((now - oldestCreatedAt) / 60_000));
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`;
}

function formatGuestPreview(bills: Bill[]): string {
  if (bills.length === 0) return '';
  const first = bills[0].customer_name || 'Guest';
  if (bills.length === 1) return first;
  const shortFirst = first.split(' ')[0] || first;
  return `${shortFirst} +${bills.length - 1}`;
}

interface AdminPortalProps {
  demoSwitcherHiddenByUrl: boolean;
  onUnlockDemoSwitcher: () => void;
}

export function AdminPortal({
  demoSwitcherHiddenByUrl,
  onUnlockDemoSwitcher,
}: AdminPortalProps) {
  const {
    cafe,
    cafeMissing,
    cafePrivateLoaded,
    staffAuthState,
    syncHealth,
    openBills,
    pendingTakeawayBills,
    newPendingTakeawayPulse,
    serviceRequests,
    cafeInventory,
    cafeInventoryLoaded,
    latestAuto86Alert,
    dismissAuto86Alert,
    telemetry,
  } = usePortalData();

  const lowStockAlertCount = useMemo(() => {
    if (!cafeInventory?.items) return 0;
    return Object.values(cafeInventory.items).filter(
      (item) => getStockHealth(item) !== 'HEALTHY'
    ).length;
  }, [cafeInventory]);

  // Keep Admin tablet awake mid-shift
  useScreenWakeLock(true);

  // Device-remembered Role PIN Gate state
  const [authReady, setAuthReady] = useState(false);
  const [unlockedRole, setUnlockedRole] = useState<AdminRole | null>(null);
  const [role, setRole] = useState<AdminRole>('CASHIER');
  const [elevatedTempOwner, setElevatedTempOwner] = useState(false);
  const lastAuthSigRef = useRef<string>('');
  const lastPulseTsRef = useRef<number>(0);

  const [activeTab, setActiveTab] = useState<AdminTab>('LIVE');
  const [settingsSubTab, setSettingsSubTab] = useState<SettingsSubTab>('GENERAL');
  const [selectedBillId, setSelectedBillId] = useState<string | null>(null);
  const [multiBillTableId, setMultiBillTableId] = useState<string | null>(null);
  const [mergingTable, setMergingTable] = useState(false);

  // Pending Online Takeaway actions & Store Status toggle
  const [togglingOnlineTakeaway, setTogglingOnlineTakeaway] = useState(false);
  const [busyPendingBillId, setBusyPendingBillId] = useState<string | null>(null);
  const [rejectingBill, setRejectingBill] = useState<Bill | null>(null);
  const [rejectReason, setRejectReason] = useState('Out of stock');

  // Pure client-side 30s tick for live table dwell-time badges (0 Firestore reads)
  const [floorNow, setFloorNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setFloorNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  // Silently unlock Web Audio on first tap inside Admin so pending takeaway chimes play cleanly
  useEffect(() => {
    const onFirstGesture = () => {
      void unlockOrderAudio();
    };
    window.addEventListener('pointerdown', onFirstGesture, { once: true });
    return () => window.removeEventListener('pointerdown', onFirstGesture);
  }, []);

  // Play subtle alert chime when a genuinely new PENDING_APPROVAL online takeaway arrives
  useEffect(() => {
    if (
      unlockedRole &&
      newPendingTakeawayPulse.timestamp > 0 &&
      newPendingTakeawayPulse.timestamp !== lastPulseTsRef.current
    ) {
      lastPulseTsRef.current = newPendingTakeawayPulse.timestamp;
      playOrderChime(false);
    }
  }, [unlockedRole, newPendingTakeawayPulse]);

  // Zero-read device PIN check + live instant revocation when staffAuth or authVersion changes
  const authConfigSignature = cafe
    ? JSON.stringify({
        v: cafe.settings.staffAuth?.authVersion || 1,
        o: cafe.settings.staffAuth?.ownerPinHash || '',
        c: cafe.settings.staffAuth?.cashierPinHash || '',
        lo: cafe.settings.ownerPin || '',
        lc: cafe.settings.cashierPin || '',
      })
    : '';

  useEffect(() => {
    if (!cafe || !staffAuthState.isStaffAuthorized || !cafePrivateLoaded) return;
    if (authConfigSignature === lastAuthSigRef.current && authReady) return;
    const isConfigMutation = Boolean(lastAuthSigRef.current);
    lastAuthSigRef.current = authConfigSignature;

    let cancelled = false;
    void validateRememberedDeviceSession('admin', cafe.settings).then((res) => {
      if (cancelled) return;
      if (res.valid && (res.role === 'OWNER' || res.role === 'CASHIER')) {
        setUnlockedRole(res.role);
        setRole(res.role);
        if (isConfigMutation) setElevatedTempOwner(false);
      } else if (isConfigMutation || !unlockedRole) {
        setUnlockedRole(null);
        setRole('CASHIER');
        setElevatedTempOwner(false);
        setActiveTab('LIVE');
      }
      setAuthReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [
    cafe,
    staffAuthState.isStaffAuthorized,
    cafePrivateLoaded,
    authConfigSignature,
    authReady,
    unlockedRole,
  ]);

  // Owner Elevation Modal (Cashier → Owner)
  const [showPinModal, setShowPinModal] = useState(false);
  const [pendingOwnerTab, setPendingOwnerTab] = useState<AdminTab | null>(null);
  const [pendingSettingsSubTab, setPendingSettingsSubTab] = useState<SettingsSubTab | null>(null);

  // Day-End Z-Report & Petty Cash Modals (accessible to both Cashier & Owner)
  const [showZReport, setShowZReport] = useState(false);
  const [showPettyCash, setShowPettyCash] = useState(false);

  // Manual Counter, Takeaway & Aggregator Order POS Drawer
  const [showCounterPos, setShowCounterPos] = useState(false);
  const [posChannel, setPosChannel] = useState<OrderChannel>('DINE_IN');
  const [posTableId, setPosTableId] = useState('T1');
  const [posTargetBillId, setPosTargetBillId] = useState<string>('NEW');
  const [posWaiveParcel, setPosWaiveParcel] = useState(false);
  const [posAggOrderId, setPosAggOrderId] = useState('');
  const [posRiderOtp, setPosRiderOtp] = useState('');
  const [posName, setPosName] = useState('');
  const [posPhone, setPosPhone] = useState('');
  const [posSearch, setPosSearch] = useState('');
  const [posCategory, setPosCategory] = useState('ALL');
  const [posCart, setPosCart] = useState<CartItem[]>([]);
  const [posCustomItem, setPosCustomItem] = useState<MenuItem | null>(null);
  const [submittingPos, setSubmittingPos] = useState(false);
  const [busyAggBillId, setBusyAggBillId] = useState<string | null>(null);

  // Escape dismisses local Admin modals/drawers when child modals aren't handling it
  useEffect(() => {
    if (
      (!showCounterPos && !multiBillTableId && !rejectingBill) ||
      showPinModal ||
      Boolean(posCustomItem) ||
      Boolean(selectedBillId) ||
      showZReport ||
      showPettyCash
    ) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (rejectingBill) setRejectingBill(null);
      else if (multiBillTableId) setMultiBillTableId(null);
      else if (showCounterPos) setShowCounterPos(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    showPinModal,
    showCounterPos,
    multiBillTableId,
    rejectingBill,
    posCustomItem,
    selectedBillId,
    showZReport,
    showPettyCash,
  ]);

  const handlePrimaryAdminUnlock = async (
    pin: string,
    remember: boolean
  ): Promise<string | null> => {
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
    } else {
      clearRememberedDeviceSession('admin');
    }
    setUnlockedRole(res.role);
    setRole(res.role);
    setElevatedTempOwner(false);
    return null;
  };

  const handleLockDevice = () => {
    clearRememberedDeviceSession('admin');
    setUnlockedRole(null);
    setRole('CASHIER');
    setElevatedTempOwner(false);
    setActiveTab('LIVE');
    setSelectedBillId(null);
    setShowPinModal(false);
  };

  const requestOwnerAccess = (
    targetTab?: AdminTab,
    targetSettingsSubTab?: SettingsSubTab
  ) => {
    if (role === 'OWNER') {
      if (targetSettingsSubTab) setSettingsSubTab(targetSettingsSubTab);
      if (targetTab) setActiveTab(targetTab);
      return;
    }
    setPendingOwnerTab(targetTab ?? null);
    setPendingSettingsSubTab(targetSettingsSubTab ?? null);
    setShowPinModal(true);
  };

  const handleOwnerElevationVerify = async (
    pin: string,
    remember: boolean
  ): Promise<string | null> => {
    const res = await verifyOwnerOnlyPin(pin, cafe?.settings);
    if (!res.matched) {
      return 'Incorrect Owner PIN.';
    }
    if (remember) {
      saveRememberedDeviceSession('admin', {
        role: 'OWNER',
        pinHash: res.pinHash,
        authVersion: res.authVersion,
      });
      setUnlockedRole('OWNER');
      setElevatedTempOwner(false);
    } else {
      setElevatedTempOwner(true);
    }
    setRole('OWNER');
    setShowPinModal(false);
    if (pendingSettingsSubTab) {
      setSettingsSubTab(pendingSettingsSubTab);
    }
    if (pendingOwnerTab) {
      setActiveTab(pendingOwnerTab);
    }
    setPendingOwnerTab(null);
    setPendingSettingsSubTab(null);
    return null;
  };

  const handleSwitchToCashier = () => {
    setRole('CASHIER');
    setElevatedTempOwner(false);
    setActiveTab((prev) => (prev === 'INVENTORY' ? 'INVENTORY' : 'LIVE'));
  };

  const handleToggleOnlineTakeaway = async () => {
    if (!cafe || togglingOnlineTakeaway) return;
    setTogglingOnlineTakeaway(true);
    try {
      const nextEnabled = cafe.settings.onlineTakeawayEnabled === false;
      await updateCafeDoc({
        settings: {
          ...cafe.settings,
          onlineTakeawayEnabled: nextEnabled,
        },
      });
    } finally {
      setTogglingOnlineTakeaway(false);
    }
  };

  const handleApprovePendingTakeaway = async (bill: Bill) => {
    setBusyPendingBillId(bill.bill_id);
    try {
      await approvePendingTakeawayAtomic(bill);
    } finally {
      setBusyPendingBillId(null);
    }
  };

  const handleConfirmRejectPending = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectingBill) return;
    const reason = rejectReason.trim() || 'Declined by cafe';
    setBusyPendingBillId(rejectingBill.bill_id);
    try {
      await cancelTakeawayBillAtomic(rejectingBill, reason, role);
      setRejectingBill(null);
      setRejectReason('Out of stock');
    } finally {
      setBusyPendingBillId(null);
    }
  };

  const aggConfig = useMemo(
    () => resolveAggregatorConfig(cafe?.settings),
    [cafe?.settings]
  );
  const anyAggEnabled =
    aggConfig.enabled && (aggConfig.zomatoEnabled || aggConfig.swiggyEnabled);
  const isPosAgg = isAggregatorChannel(posChannel);

  const handleHandedToRiderClose = async (bill: Bill) => {
    const ch = getOrderChannel(bill);
    if (!isAggregatorChannel(ch) || !cafe) return;
    setBusyAggBillId(bill.bill_id);
    try {
      await settleBillAtomic(
        bill,
        ch,
        bill.discount_type,
        bill.discount_value,
        null,
        cafe.settings
      );
    } finally {
      setBusyAggBillId(null);
    }
  };

  // Separate active OPEN Aggregator (Zomato/Swiggy) and Direct Takeaway/Parcel bills from Dine-In table bills
  const openAggregatorBills = useMemo(
    () =>
      openBills
        .filter((b) => isAggregatorOrder(b))
        .sort((a, b) => b.created_at - a.created_at),
    [openBills]
  );

  const openTakeawayBills = useMemo(
    () =>
      openBills
        .filter((b) => isTakeawayOrder(b))
        .sort((a, b) => b.created_at - a.created_at),
    [openBills]
  );

  // Unified floor tiles for every configured table (plus any ad-hoc table with open bills)
  const groupedTableCards = useMemo(() => {
    const map = new Map<string, Bill[]>();
    for (const b of openBills) {
      if (isTakeawayOrder(b) || isAggregatorOrder(b)) continue;
      const list = map.get(b.table_id) || [];
      list.push(b);
      map.set(b.table_id, list);
    }

    const orderedTableIds = cafe
      ? cafe.tables.map((t) => t.id)
      : Array.from(map.keys());

    for (const id of map.keys()) {
      if (!orderedTableIds.includes(id)) orderedTableIds.push(id);
    }

    return orderedTableIds.map((id) => {
      const bills = (map.get(id) || []).sort((a, b) => a.created_at - b.created_at);
      const total = bills.reduce((sum, b) => sum + b.total, 0);
      const oldestCreatedAt = bills.length > 0 ? bills[0].created_at : null;
      const meta = cafe?.tables.find((t) => t.id === id);
      const label = meta?.label || `Table ${id}`;
      const seats = meta?.seats || 4;
      const zone = meta?.zone?.trim() || '';
      return { id, label, seats, zone, bills, total, oldestCreatedAt };
    });
  }, [openBills, cafe]);

  // Subtle optional zone grouping (only shown when at least one table has a zone assigned)
  const floorZoneGroups = useMemo(() => {
    const hasAnyZone = groupedTableCards.some((t) => t.zone.length > 0);
    if (!hasAnyZone) {
      return [{ zoneName: '', tables: groupedTableCards }];
    }
    const order: string[] = [];
    const byZone = new Map<string, typeof groupedTableCards>();
    for (const t of groupedTableCards) {
      const key = t.zone || 'Main Floor';
      if (!byZone.has(key)) {
        order.push(key);
        byZone.set(key, []);
      }
      byZone.get(key)!.push(t);
    }
    return order.map((zoneName) => ({
      zoneName,
      tables: byZone.get(zoneName)!,
    }));
  }, [groupedTableCards]);

  const occupiedCount = groupedTableCards.filter((t) => t.bills.length > 0).length;

  const multiBillTable = useMemo(
    () => groupedTableCards.find((t) => t.id === multiBillTableId) || null,
    [groupedTableCards, multiBillTableId]
  );

  // Auto-close multi-bill modal if bills drop below 1 (e.g. settled elsewhere)
  useEffect(() => {
    if (multiBillTableId && (!multiBillTable || multiBillTable.bills.length === 0)) {
      setMultiBillTableId(null);
    }
  }, [multiBillTableId, multiBillTable]);

  const handleMergeAllOnTable = async (tableBills: Bill[]) => {
    if (tableBills.length < 2) return;
    setMergingTable(true);
    try {
      const sorted = [...tableBills].sort((a, b) => a.created_at - b.created_at);
      const [primary, ...secondary] = sorted;
      const merged = await mergeBillsAtomic(primary, secondary);
      setMultiBillTableId(null);
      setSelectedBillId(merged.bill_id);
    } finally {
      setMergingTable(false);
    }
  };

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

  const switchPosChannel = (nextChannel: OrderChannel) => {
    setPosChannel(nextChannel);
    setPosTargetBillId('NEW');
    setPosWaiveParcel(false);
    const nowDt = new Date();
    setPosCart((prev) =>
      prev.map((ci) => {
        const pricing = getEffectiveItemPricing(ci.menuItem, categoryMap, nowDt);
        const basePrice = resolveDishChannelPrice(
          ci.menuItem,
          nextChannel,
          cafe?.settings,
          pricing.effectivePrice
        );
        const modDelta = ci.modifiers.reduce((s, m) => s + m.priceDelta, 0);
        const nextUnitPrice = roundMoney(basePrice + modDelta);
        const nextIsAgg = isAggregatorChannel(nextChannel);
        return {
          ...ci,
          unitPrice: nextUnitPrice,
          originalUnitPrice:
            !nextIsAgg && pricing.isDiscounted ? pricing.originalPrice : undefined,
          promoLabel:
            !nextIsAgg && pricing.isDiscounted ? pricing.promoLabel : undefined,
        };
      })
    );
    if (nextChannel === 'DINE_IN') {
      if (
        posTableId === 'Takeaway' ||
        posTableId === 'Zomato' ||
        posTableId === 'Swiggy' ||
        !posTableId
      ) {
        setPosTableId(cafe?.tables[0]?.id || 'T1');
      }
    } else if (nextChannel === 'TAKEAWAY') {
      setPosTableId('Takeaway');
    } else {
      setPosTableId(nextChannel === 'ZOMATO' ? 'Zomato' : 'Swiggy');
    }
  };

  const quickAddPos = (item: MenuItem) => {
    const pricing = getEffectiveItemPricing(item, categoryMap, new Date());
    if (item.modifierGroups.length > 0) {
      setPosCustomItem(item);
      return;
    }
    const channelPrice = resolveDishChannelPrice(
      item,
      posChannel,
      cafe?.settings,
      pricing.effectivePrice
    );
    addPosItem({
      cartKey: `${item.id}____${channelPrice}`,
      menuItem: item,
      quantity: 1,
      modifiers: [],
      unitPrice: channelPrice,
      ...(!isPosAgg && pricing.isDiscounted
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

  const openCounterDrawer = (mode: OrderChannel, presetTable?: string) => {
    setPosChannel(mode);
    setPosTargetBillId('NEW');
    setPosWaiveParcel(false);
    setPosAggOrderId('');
    setPosRiderOtp('');
    if (mode === 'DINE_IN') {
      setPosTableId(presetTable || cafe?.tables[0]?.id || 'T1');
    } else if (mode === 'TAKEAWAY') {
      setPosTableId('Takeaway');
    } else {
      setPosTableId(mode === 'ZOMATO' ? 'Zomato' : 'Swiggy');
    }
    if (posCart.length > 0) {
      const nowDt = new Date();
      setPosCart((prev) =>
        prev.map((ci) => {
          const pricing = getEffectiveItemPricing(ci.menuItem, categoryMap, nowDt);
          const basePrice = resolveDishChannelPrice(
            ci.menuItem,
            mode,
            cafe?.settings,
            pricing.effectivePrice
          );
          const modDelta = ci.modifiers.reduce((s, m) => s + m.priceDelta, 0);
          const nextIsAgg = isAggregatorChannel(mode);
          return {
            ...ci,
            unitPrice: roundMoney(basePrice + modDelta),
            originalUnitPrice:
              !nextIsAgg && pricing.isDiscounted ? pricing.originalPrice : undefined,
            promoLabel:
              !nextIsAgg && pricing.isDiscounted ? pricing.promoLabel : undefined,
          };
        })
      );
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
    if ((posChannel !== 'TAKEAWAY' && !isPosAgg) || !cafe) return 0;
    const isWaived = posSelectedExistingBill
      ? Boolean(posSelectedExistingBill.parcel_charge_waived)
      : posWaiveParcel;
    if (posSelectedExistingBill && cafe.settings.parcelChargeMode === 'FLAT') {
      return 0; // Already charged flat once on the open takeaway bill
    }
    return calculateParcelCharge(
      posCart.map((c) => ({ quantity: c.quantity })),
      posChannel,
      cafe.settings,
      isWaived
    );
  }, [posChannel, isPosAgg, cafe, posCart, posWaiveParcel, posSelectedExistingBill]);

  const posTaxConfig = useMemo(
    () =>
      isPosAgg
        ? { taxMode: 'NONE' as const, gstRatePercent: 0 }
        : resolveTaxConfig(cafe?.settings),
    [cafe?.settings, isPosAgg]
  );

  const posTaxSummary = useMemo(
    () =>
      calculateGstTotals(
        posCart.map((c) => ({
          unit_price: c.unitPrice,
          quantity: c.quantity,
          taxExempt: Boolean(c.menuItem.taxExempt),
        })),
        'NONE',
        0,
        posParcelCharge,
        posTaxConfig
      ),
    [posCart, posParcelCharge, posTaxConfig]
  );

  const posTotal = posTaxSummary.total;

  const handleSubmitCounterPos = async () => {
    if (posCart.length === 0 || !cafe) return;
    setSubmittingPos(true);
    try {
      const resolvedTableId = isPosAgg
        ? posChannel === 'ZOMATO'
          ? 'Zomato'
          : 'Swiggy'
        : posChannel === 'TAKEAWAY'
        ? 'Takeaway'
        : posTableId;
      const { bill } = await placeOrderAtomic({
        tableId: resolvedTableId,
        customerName:
          posName.trim() ||
          (isPosAgg
            ? posChannel === 'ZOMATO'
              ? 'Zomato Delivery'
              : 'Swiggy Delivery'
            : posChannel === 'TAKEAWAY'
            ? ''
            : 'Counter Guest'),
        customerPhone: posPhone.replace(/\D/g, ''),
        source: isPosAgg ? posChannel : 'ADMIN_POS',
        channel: posChannel,
        aggregatorOrderId: isPosAgg ? posAggOrderId.trim() || undefined : undefined,
        riderOtp: isPosAgg ? posRiderOtp.trim() || undefined : undefined,
        cartItems: posCart,
        existingBillId: !isPosAgg && posTargetBillId !== 'NEW' ? posTargetBillId : null,
        orderType: isPosAgg || posChannel === 'TAKEAWAY' ? 'TAKEAWAY' : 'DINE_IN',
        parcelChargeWaived: posWaiveParcel,
        cafeSettings: cafe.settings,
      });
      setPosCart([]);
      setPosName('');
      setPosPhone('');
      setPosAggOrderId('');
      setPosRiderOtp('');
      setPosTargetBillId('NEW');
      setPosWaiveParcel(false);
      setShowCounterPos(false);
      // Aggregator orders land directly in the Active Delivery strip for KDS & rider handoff
      if (!isPosAgg) {
        setSelectedBillId(bill.bill_id);
      }
    } finally {
      setSubmittingPos(false);
    }
  };

  if (cafeMissing) {
    return <CafeUninitializedState theme="light" />;
  }

  // Tier 1: Real Firebase Staff Device Authorization
  if (!staffAuthState.ready) {
    return (
      <div className="min-h-[80vh] flex items-center justify-center bg-[#F7F5F0]">
        <div className="w-8 h-8 rounded-full border-2 border-brand-accent border-t-transparent animate-spin" />
      </div>
    );
  }

  if (!staffAuthState.isStaffAuthorized) {
    return (
      <StaffAuthScreen
        portalLabel="Admin POS"
        cafeName={cafe?.settings.cafeName}
        theme="light"
      />
    );
  }

  if (!cafe || !cafePrivateLoaded || !authReady) {
    return (
      <div className="min-h-[80vh] flex items-center justify-center bg-[#F7F5F0]">
        <div className="w-8 h-8 rounded-full border-2 border-brand-accent border-t-transparent animate-spin" />
      </div>
    );
  }

  // Tier 2: Full-Screen Admin POS Role PIN Lock Gate (Cashier or Owner PIN)
  if (!unlockedRole) {
    return (
      <PinGateModal
        variant="screen"
        theme="light"
        cafeName={cafe.settings.cafeName}
        title="Admin POS Access"
        subtitle="Enter your Cashier or Owner numeric PIN to open Counter POS."
        defaultRemember={true}
        onVerify={handlePrimaryAdminUnlock}
      />
    );
  }

  const navItems: Array<{
    id: AdminTab;
    label: string;
    icon: React.ReactNode;
    ownerOnly: boolean;
    badgeCount?: number;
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
      id: 'INVENTORY',
      label: 'Inventory',
      icon: <Boxes className="w-4 h-4" />,
      ownerOnly: false,
      badgeCount: lowStockAlertCount > 0 ? lowStockAlertCount : undefined,
    },
    {
      id: 'FLOOR_QR',
      label: 'Floor & QR',
      icon: <QrCode className="w-4 h-4" />,
      ownerOnly: true,
    },
    {
      id: 'SETTINGS',
      label: 'Settings',
      icon: <Settings className="w-4 h-4" />,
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
    <div className="min-h-[calc(100vh-48px)] bg-[#F7F5F0] text-[#1C1613] flex flex-col">
      <div className="flex-1 flex flex-col lg:flex-row">
      {/* Tablet/Desktop Left Navigation Rail */}
      <aside className="no-print lg:w-64 lg:shrink-0 bg-white border-b lg:border-b-0 lg:border-r border-[#E7E2D8] flex flex-col">
        <div className="px-4 py-4 border-b border-[#EAE4D9] flex items-center justify-between lg:block">
          <div>
            <h1 className="text-lg font-bold text-[#1C1613] leading-tight">
              {cafe.settings.cafeName}
            </h1>
            <p className="text-xs text-[#6E6359]">Billing &amp; Operations</p>
            <div className="mt-2">
              <SyncStatusBadge syncHealth={syncHealth} theme="light" compact />
            </div>
          </div>

          {/* Role Switcher + Mobile Lock Button */}
          <div className="lg:mt-3 flex items-center gap-1.5">
            <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#F3EFE8] border border-[#E7E2D8]">
              <button
                type="button"
                onClick={handleSwitchToCashier}
                className={`min-h-[44px] px-3 rounded-lg text-xs font-semibold transition-colors ${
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
                className={`min-h-[44px] px-3 rounded-lg text-xs font-semibold flex items-center gap-1 transition-colors ${
                  role === 'OWNER'
                    ? 'bg-[#1C1613] text-white shadow-xs'
                    : 'text-[#6E6359]'
                }`}
              >
                {role === 'CASHIER' && <Lock className="w-3 h-3" />}
                <span>Owner</span>
              </button>
            </div>
            <button
              type="button"
              onClick={handleLockDevice}
              title="Lock / Switch Device"
              aria-label="Lock or switch device"
              className="lg:hidden min-h-[44px] min-w-[44px] rounded-xl border border-[#E2DACD] bg-[#FBF9F5] hover:bg-[#F3EFE8] text-[#6E6359] flex items-center justify-center shrink-0"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
          {elevatedTempOwner && role === 'OWNER' && (
            <button
              type="button"
              onClick={handleSwitchToCashier}
              className="mt-2 w-full min-h-[38px] px-3 rounded-xl bg-[#FAF3EC] border border-[#EBD8C3] text-xs font-bold text-[#9A4D1A] flex items-center justify-center gap-1.5"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Lock Owner (Back to Cashier)</span>
            </button>
          )}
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
                <span className="flex items-center gap-1.5 shrink-0">
                  {typeof item.badgeCount === 'number' && item.badgeCount > 0 && (
                    <span
                      className={`px-1.5 py-0.5 rounded-md font-mono text-[11px] font-bold tabular-nums leading-none ${
                        isActive
                          ? 'bg-amber-400 text-[#1C1613]'
                          : 'bg-amber-100 text-[#92400E] border border-amber-300'
                      }`}
                    >
                      {item.badgeCount}
                    </span>
                  )}
                  {locked && <Lock className="w-3 h-3 opacity-60" />}
                </span>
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

        {/* Lock Device & Subtle Quota Health Footer inside Sidebar */}
        <div className="hidden lg:block mt-auto p-4 border-t border-[#EAE4D9] text-xs text-[#6E6359] space-y-3">
          <button
            type="button"
            onClick={handleLockDevice}
            className="w-full min-h-[44px] px-3 rounded-xl border border-[#D8D0C3] bg-[#FBF9F5] hover:bg-[#F3EFE8] text-[#1C1613] text-xs font-semibold flex items-center justify-center gap-2"
          >
            <LogOut className="w-3.5 h-3.5 text-[#9A4D1A]" />
            <span>Lock / Switch Device</span>
          </button>
          <div className="space-y-1">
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
          <div className="pt-2.5 border-t border-[#EAE4D9] flex justify-center">
            <BrewOSWatermark variant="light" />
          </div>
        </div>
      </aside>

      {/* Main Content Canvas */}
      <main className="flex-1 min-w-0 p-4 sm:p-6 max-w-6xl w-full mx-auto">
        {latestAuto86Alert && (
          <div
            role="status"
            className="mb-4 rounded-2xl border border-amber-300 bg-[#FFFBEB] px-4 py-3 flex items-start justify-between gap-3 shadow-2xs"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertTriangle className="w-4 h-4 text-[#B45309] shrink-0 mt-0.5" />
              <div className="min-w-0 text-xs text-[#92400E] space-y-0.5">
                <p className="font-bold text-[#78350F]">
                  Auto-86 Triggered: {latestAuto86Alert.disabledMenuItemNames.join(', ')} marked Out of Stock
                </p>
                <p>
                  Depleted ingredient{latestAuto86Alert.ingredientNames.length === 1 ? '' : 's'}:{' '}
                  <span className="font-semibold">
                    {latestAuto86Alert.ingredientNames.join(', ')}
                  </span>
                  . Restock in Inventory to re-enable dishes.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {activeTab !== 'INVENTORY' && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('INVENTORY');
                    dismissAuto86Alert();
                  }}
                  className="min-h-[36px] px-2.5 rounded-lg bg-[#92400E] text-white text-xs font-bold whitespace-nowrap"
                >
                  Restock
                </button>
              )}
              <button
                type="button"
                onClick={dismissAuto86Alert}
                aria-label="Dismiss Auto-86 alert"
                className="min-h-[36px] min-w-[36px] rounded-lg hover:bg-amber-200/60 text-[#78350F] flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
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
                  disabled={togglingOnlineTakeaway}
                  onClick={() => void handleToggleOnlineTakeaway()}
                  className={`min-h-[46px] px-3.5 rounded-xl border text-xs font-bold flex items-center gap-2 whitespace-nowrap transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
                    cafe.settings.onlineTakeawayEnabled === false
                      ? 'bg-[#FFFBEB] border-amber-300 text-[#92400E] hover:bg-amber-100'
                      : 'bg-[#ECFDF5] border-emerald-300 text-[#15803D] hover:bg-emerald-100'
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      cafe.settings.onlineTakeawayEnabled === false
                        ? 'bg-[#D97706]'
                        : 'bg-[#15803D]'
                    }`}
                  />
                  <span>
                    Online Takeaways:{' '}
                    {cafe.settings.onlineTakeawayEnabled === false ? 'Paused' : 'Open'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowPettyCash(true)}
                  className="min-h-[46px] px-3.5 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-[#1C1613] text-xs font-bold flex items-center gap-2 whitespace-nowrap"
                >
                  <Wallet className="w-4 h-4 text-brand-accent" />
                  <span>Petty Cash</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowZReport(true)}
                  className="min-h-[46px] px-3.5 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-[#1C1613] text-xs font-bold flex items-center gap-2 whitespace-nowrap"
                >
                  <FileSpreadsheet className="w-4 h-4 text-brand-accent" />
                  <span>Day-End Z-Report</span>
                </button>
                {anyAggEnabled && (
                  <button
                    type="button"
                    onClick={() =>
                      openCounterDrawer(aggConfig.zomatoEnabled ? 'ZOMATO' : 'SWIGGY')
                    }
                    className="min-h-[46px] px-3.5 rounded-xl bg-[#E23744] hover:bg-[#C81E2B] text-white text-xs font-bold flex items-center gap-2 whitespace-nowrap shrink-0"
                  >
                    <Bike className="w-4 h-4 shrink-0" />
                    <span>+ Zomato / Swiggy</span>
                  </button>
                )}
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
                  className="min-h-[46px] px-4 rounded-xl bg-brand-accent text-white text-xs font-bold flex items-center gap-2 whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" />
                  <span>Manual Counter Order</span>
                </button>
              </div>
            </div>

            {/* Pending Online Takeaways Approval Queue */}
            {pendingTakeawayBills.length > 0 && (
              <section className="rounded-2xl border-2 border-amber-300 bg-[#FFFBEB] p-4 space-y-3 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-[#92400E] flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-[#D97706] shrink-0" />
                    <span>
                      Pending Online Takeaways ({pendingTakeawayBills.length}) — Confirmation Needed
                    </span>
                  </h3>
                  <span className="text-xs font-medium text-[#92400E]">
                    Verify phone &amp; dispatch to Kitchen/Bar
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {pendingTakeawayBills.map((bill) => {
                    const activeItems = bill.items.filter((i) => !i.voided);
                    const telHref = sanitizeTelHref(bill.customer_phone);
                    const isBusy = busyPendingBillId === bill.bill_id;
                    return (
                      <div
                        key={bill.bill_id}
                        className="bg-white rounded-2xl border border-amber-200 p-4 space-y-3 shadow-2xs"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 space-y-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="inline-flex items-center px-2 py-0.5 rounded-lg bg-[#9A4D1A] text-white text-[11px] font-bold">
                                ONLINE
                              </span>
                              <span className="inline-flex items-center px-2 py-0.5 rounded-lg bg-[#6D28D9] text-white font-mono text-xs font-bold tabular-nums whitespace-nowrap">
                                {`TOKEN ${bill.token_number || ''}`.trim()}
                              </span>
                              {bill.pickup_time_label && (
                                <span className="inline-flex items-center px-2 py-0.5 rounded-lg bg-[#FAF3EC] border border-[#EBD8C3] text-[11px] font-bold text-[#9A4D1A] whitespace-nowrap">
                                  {bill.pickup_time_label}
                                </span>
                              )}
                            </div>
                            <p className="text-sm font-bold text-[#1C1613] truncate">
                              {bill.customer_name}
                            </p>
                            {telHref ? (
                              <a
                                href={telHref}
                                className="inline-flex items-center gap-1 text-xs font-mono font-semibold text-[#0369A1] hover:underline"
                              >
                                <Phone className="w-3 h-3" />
                                <span>{bill.customer_phone}</span>
                              </a>
                            ) : (
                              <p className="text-xs text-[#6E6359] font-mono">
                                {bill.customer_phone || 'No phone'}
                              </p>
                            )}
                          </div>

                          <div className="text-right shrink-0">
                            <span className="block font-mono text-base font-bold text-[#1C1613] tabular-nums">
                              {formatINR(bill.total)}
                            </span>
                            <span className="text-[11px] font-mono text-[#6E6359] tabular-nums">
                              {formatBillNumber(bill)}
                            </span>
                          </div>
                        </div>

                        <ul className="pt-2 border-t border-[#F0EBE2] space-y-1 text-xs text-[#1C1613]">
                          {activeItems.map((it) => (
                            <li key={it.uid} className="flex justify-between gap-2">
                              <span className="truncate">
                                <span className="font-mono font-bold mr-1 text-[#6E6359]">
                                  {it.quantity}×
                                </span>
                                {it.name}
                              </span>
                              <span className="font-mono text-[#6E6359] tabular-nums shrink-0">
                                {formatINR(it.unit_price * it.quantity)}
                              </span>
                            </li>
                          ))}
                        </ul>

                        <div className="grid grid-cols-12 gap-2 pt-1">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleApprovePendingTakeaway(bill)}
                            className="col-span-8 min-h-[44px] px-3 rounded-xl bg-[#15803D] hover:bg-[#166534] disabled:opacity-45 text-white text-xs font-bold flex items-center justify-center gap-1.5"
                          >
                            <Check className="w-4 h-4 shrink-0" />
                            <span>
                              {isBusy ? 'Sending...' : 'Accept & Send to Kitchen'}
                            </span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => {
                              setRejectReason('Out of stock');
                              setRejectingBill(bill);
                            }}
                            className="col-span-4 min-h-[44px] px-2 rounded-xl border border-rose-300 bg-rose-50 hover:bg-rose-100 disabled:opacity-45 text-[#B91C1C] text-xs font-bold flex items-center justify-center gap-1"
                          >
                            <XCircle className="w-3.5 h-3.5 shrink-0" />
                            <span>Reject</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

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
                          className="min-h-[44px] px-3.5 rounded-xl bg-[#1C1613] hover:bg-[#322721] text-white text-xs font-semibold flex items-center gap-1.5 shrink-0"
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
                    className="min-h-[44px] px-2 text-xs font-bold text-[#6D28D9] hover:underline"
                  >
                    + New Parcel
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {openTakeawayBills.map((bill) => {
                    const itemCount = bill.items
                      .filter((i) => !i.voided)
                      .reduce((s, i) => s + i.quantity, 0);
                    const isOnline = isOnlineTakeawayOrder(bill);
                    const waReadyUrl =
                      bill.customer_phone && bill.customer_phone.replace(/\D/g, '').length >= 10
                        ? buildTakeawayReadyWhatsAppUrl(bill, cafe.settings)
                        : null;
                    return (
                      <div
                        key={bill.bill_id}
                        className="bg-white rounded-2xl border border-[#DDD6FE] hover:border-[#6D28D9] p-4 flex flex-col justify-between gap-3 transition-colors shadow-xs"
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedBillId(bill.bill_id)}
                          className="text-left flex items-start justify-between gap-3 w-full"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {isOnline && (
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded-md bg-[#9A4D1A] text-white text-[10px] font-bold">
                                  ONLINE
                                </span>
                              )}
                              <span className="inline-flex items-center px-2 py-0.5 rounded-lg bg-[#6D28D9] text-white font-mono text-xs font-bold tabular-nums whitespace-nowrap">
                                {`PARCEL ${bill.token_number || ''}`.trim()}
                              </span>
                              {bill.pickup_time_label && (
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded-md bg-[#FAF3EC] border border-[#EBD8C3] text-[10px] font-bold text-[#9A4D1A] whitespace-nowrap">
                                  {formatShortPickupBadge(bill.pickup_time_label)}
                                </span>
                              )}
                              <span className="text-xs text-[#6E6359] font-mono tabular-nums whitespace-nowrap">
                                {formatBillNumber(bill)}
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
                            <span className="text-xs font-semibold text-[#6D28D9]">
                              Settle →
                            </span>
                          </div>
                        </button>

                        {waReadyUrl && (
                          <a
                            href={waReadyUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="min-h-[40px] px-3 rounded-xl border border-emerald-300 bg-[#ECFDF5] hover:bg-emerald-100 text-[#15803D] text-xs font-bold flex items-center justify-center gap-1.5"
                          >
                            <MessageCircle className="w-3.5 h-3.5 shrink-0" />
                            <span>WhatsApp: Order Ready</span>
                          </a>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Active Delivery Orders Strip (Zomato / Swiggy) */}
            {openAggregatorBills.length > 0 && (
              <section className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-[#1C1613] flex items-center gap-2">
                    <Bike className="w-4 h-4 text-[#E23744]" />
                    <span>
                      Active Delivery Orders (Zomato / Swiggy) ({openAggregatorBills.length})
                    </span>
                  </h3>
                  {anyAggEnabled && (
                    <button
                      type="button"
                      onClick={() =>
                        openCounterDrawer(aggConfig.zomatoEnabled ? 'ZOMATO' : 'SWIGGY')
                      }
                      className="min-h-[44px] px-2 text-xs font-bold text-[#E23744] hover:underline whitespace-nowrap"
                    >
                      + Punch Delivery Order
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {openAggregatorBills.map((bill) => {
                    const ch = getOrderChannel(bill);
                    const isZomato = ch === 'ZOMATO';
                    const itemCount = bill.items
                      .filter((i) => !i.voided)
                      .reduce((s, i) => s + i.quantity, 0);
                    const kdsStatus = getBillKdsPrepStatus(bill);
                    const isBusy = busyAggBillId === bill.bill_id;
                    return (
                      <div
                        key={bill.bill_id}
                        className="bg-white rounded-2xl border border-[#E7E2D8] hover:border-[#D4C7B8] p-4 flex flex-col justify-between gap-3 transition-colors"
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedBillId(bill.bill_id)}
                          className="text-left flex items-start justify-between gap-3 w-full"
                        >
                          <div className="min-w-0 space-y-1.5">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-white font-mono text-xs font-bold whitespace-nowrap ${
                                  isZomato ? 'bg-[#E23744]' : 'bg-[#FC8019]'
                                }`}
                              >
                                <Bike className="w-3 h-3 shrink-0" />
                                <span>
                                  {formatAggregatorLabel(
                                    isZomato ? 'ZOMATO' : 'SWIGGY',
                                    bill.aggregatorOrderId,
                                    formatBillNumber(bill)
                                  )}
                                </span>
                              </span>
                              <span className="text-xs text-[#6E6359] font-mono tabular-nums whitespace-nowrap">
                                {formatBillNumber(bill)}
                              </span>
                            </div>

                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold border whitespace-nowrap ${
                                  kdsStatus.state === 'READY'
                                    ? 'bg-[#ECFDF5] border-emerald-300 text-[#15803D]'
                                    : kdsStatus.state === 'PREPARING'
                                    ? 'bg-[#FFFBEB] border-amber-300 text-[#B45309]'
                                    : 'bg-[#F7F5F0] border-[#E2DACD] text-[#6E6359]'
                                }`}
                              >
                                {kdsStatus.label}
                              </span>
                              {bill.riderOtp && (
                                <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#1C1613] text-white font-mono text-[11px] font-bold tabular-nums whitespace-nowrap">
                                  OTP {bill.riderOtp}
                                </span>
                              )}
                            </div>

                            <p className="text-sm font-bold text-[#1C1613] truncate">
                              {bill.customer_name}
                            </p>
                            <p className="text-xs text-[#6E6359] tabular-nums">
                              {itemCount} {itemCount === 1 ? 'item' : 'items'}
                              {(bill.parcel_charge || 0) > 0
                                ? ` · Pack ${formatINR(bill.parcel_charge || 0)}`
                                : ''}
                              {' · '}Sec 9(5)
                            </p>
                          </div>

                          <div className="text-right shrink-0">
                            <span className="block font-mono text-base font-bold text-[#1C1613] tabular-nums">
                              {formatINR(bill.total)}
                            </span>
                            <span className="text-xs font-semibold text-[#6E6359]">
                              Details →
                            </span>
                          </div>
                        </button>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleHandedToRiderClose(bill)}
                          className={`w-full min-h-[44px] px-3 rounded-xl text-white text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-50 transition-colors ${
                            kdsStatus.state === 'READY'
                              ? 'bg-[#15803D] hover:bg-[#166534]'
                              : 'bg-[#1C1613] hover:bg-[#322721]'
                          }`}
                        >
                          <Check className="w-4 h-4 shrink-0" />
                          <span>
                            {isBusy ? 'Closing...' : 'Handed to Rider & Close'}
                          </span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Unified Color-Coded Visual Floor Grid */}
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-[#1C1613]">
                    Floor Plan ({occupiedCount} of {groupedTableCards.length} occupied)
                  </h3>
                  <p className="text-xs text-[#6E6359]">
                    Tap an occupied table to settle or merge · Tap an available table to start an order
                  </p>
                </div>
                <div className="flex items-center gap-4 text-xs text-[#6E6359]">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-[#FFF3E0] border border-[#E5A967]" />
                    <span>Occupied</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-white border border-[#D8D0C3]" />
                    <span>Available</span>
                  </span>
                </div>
              </div>

              <div className="space-y-5">
                {floorZoneGroups.map((group) => {
                  const zoneOccupied = group.tables.filter((t) => t.bills.length > 0).length;
                  return (
                    <div key={group.zoneName || 'ALL'} className="space-y-2.5">
                      {group.zoneName && (
                        <div className="flex items-center justify-between gap-2">
                          <h4 className="text-xs font-bold uppercase tracking-wider text-[#6E6359]">
                            {group.zoneName}
                          </h4>
                          <span className="text-xs font-mono text-[#6E6359] tabular-nums">
                            {zoneOccupied}/{group.tables.length} occupied
                          </span>
                        </div>
                      )}

                      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
                        {group.tables.map((table) => {
                          const isOccupied = table.bills.length > 0;
                          if (!isOccupied) {
                            return (
                              <button
                                key={table.id}
                                type="button"
                                onClick={() => openCounterDrawer('DINE_IN', table.id)}
                                className="min-h-[124px] rounded-2xl bg-white border border-[#E7E2D8] hover:border-[#9A4D1A] p-4 text-left flex flex-col justify-between transition-colors group"
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div>
                                    <span className="block font-display text-xl font-bold text-[#1C1613] leading-none">
                                      {table.id}
                                    </span>
                                    <span className="block text-xs text-[#6E6359] mt-1">
                                      Available · {table.seats} seats
                                    </span>
                                  </div>
                                </div>
                                <div className="pt-3 border-t border-[#F3EFE8] flex items-center justify-between text-xs font-semibold text-[#6E6359] group-hover:text-[#9A4D1A]">
                                  <span>Start bill</span>
                                  <span className="whitespace-nowrap">+ Order</span>
                                </div>
                              </button>
                            );
                          }

                          const dwellLabel = table.oldestCreatedAt
                            ? formatDwellTime(table.oldestCreatedAt, floorNow)
                            : '0m';

                          return (
                            <button
                              key={table.id}
                              type="button"
                              onClick={() => {
                                if (table.bills.length === 1) {
                                  setSelectedBillId(table.bills[0].bill_id);
                                } else {
                                  setMultiBillTableId(table.id);
                                }
                              }}
                              className="min-h-[124px] rounded-2xl bg-[#FFF9F2] border border-[#E5A967] hover:border-[#9A4D1A] p-4 text-left flex flex-col justify-between transition-colors shadow-xs"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <span className="font-display text-xl font-bold text-[#1C1613] leading-none">
                                  {table.id}
                                </span>
                                <span className="inline-flex items-center gap-1 text-xs font-mono font-bold text-[#9A4D1A] tabular-nums whitespace-nowrap">
                                  <Clock className="w-3.5 h-3.5" />
                                  {dwellLabel}
                                </span>
                              </div>

                              <div className="my-2 min-w-0">
                                <p className="text-xs font-semibold text-[#1C1613] truncate">
                                  {formatGuestPreview(table.bills)}
                                </p>
                                <p className="text-xs text-[#6E6359] tabular-nums mt-0.5">
                                  {table.bills.length}{' '}
                                  {table.bills.length === 1 ? 'Bill' : 'Bills'}
                                  {table.bills.length === 1
                                    ? ` · ${formatBillNumber(table.bills[0])}`
                                    : ' · Tap to view'}
                                </p>
                              </div>

                              <div className="pt-2.5 border-t border-[#F0DEC7] flex items-center justify-between gap-2">
                                <span className="font-mono text-base font-bold text-[#9A4D1A] tabular-nums whitespace-nowrap">
                                  {formatINR(table.total)}
                                </span>
                                <span className="text-xs font-semibold text-[#9A4D1A] whitespace-nowrap">
                                  {table.bills.length === 1 ? 'Settle →' : 'Bills →'}
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        )}

        {activeTab === 'ARCHIVE' && role === 'OWNER' && <BillArchiveTab cafe={cafe} />}
        {activeTab === 'MENU' && role === 'OWNER' && <MenuManagerTab cafe={cafe} />}
        {activeTab === 'INVENTORY' && (
          <InventoryTab
            cafe={cafe}
            inventory={cafeInventory}
            inventoryLoaded={cafeInventoryLoaded}
            role={role}
            onRequestOwnerAccess={() => requestOwnerAccess()}
          />
        )}
        {activeTab === 'FLOOR_QR' && role === 'OWNER' && <FloorAndQrTab cafe={cafe} />}
        {activeTab === 'SETTINGS' && role === 'OWNER' && (
          <SettingsTab
            cafe={cafe}
            telemetry={telemetry}
            initialSubTab={settingsSubTab}
            demoSwitcherHiddenByUrl={demoSwitcherHiddenByUrl}
            onUnlockDemoSwitcher={onUnlockDemoSwitcher}
          />
        )}
        {activeTab === 'ANALYTICS' && role === 'OWNER' && (
          <AnalyticsCrmAuditTab
            cafe={cafe}
            onNavigateSettings={() => {
              setSettingsSubTab('AUTOMATION');
              setActiveTab('SETTINGS');
            }}
          />
        )}
        <footer className="no-print lg:hidden pt-8 pb-4 flex justify-center">
          <BrewOSWatermark variant="light" />
        </footer>
      </main>
      </div>

      {/* Multi-Bill Table Selector Modal (2+ open bills on one table) */}
      {multiBillTable && multiBillTable.bills.length > 0 && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Open bills on ${multiBillTable.label}`}
          onClick={(e) => {
            if (e.target === e.currentTarget) setMultiBillTableId(null);
          }}
        >
          <div className="w-full max-w-md bg-white rounded-2xl border border-[#E7E2D8] shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
            <div className="px-5 py-4 border-b border-[#EAE4D9] bg-[#FAF8F4] flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="font-display text-xl font-bold text-[#1C1613]">
                    {multiBillTable.label}
                  </h3>
                  {multiBillTable.zone && (
                    <span className="text-xs text-[#6E6359]">
                      · {multiBillTable.zone}
                    </span>
                  )}
                  {multiBillTable.oldestCreatedAt && (
                    <span className="text-xs font-mono font-semibold text-[#9A4D1A] tabular-nums">
                      · {formatDwellTime(multiBillTable.oldestCreatedAt, floorNow)} dwell
                    </span>
                  )}
                </div>
                <p className="text-xs text-[#6E6359] mt-0.5 tabular-nums">
                  {multiBillTable.bills.length} open bills · Combined total{' '}
                  <strong className="font-mono text-[#1C1613]">
                    {formatINR(multiBillTable.total)}
                  </strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMultiBillTableId(null)}
                aria-label="Close table bills selector"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-[#EAE4D9] text-[#6E6359]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
              {multiBillTable.bills.map((bill) => {
                const itemCount = bill.items
                  .filter((i) => !i.voided)
                  .reduce((s, i) => s + i.quantity, 0);
                return (
                  <button
                    key={bill.bill_id}
                    type="button"
                    onClick={() => {
                      setMultiBillTableId(null);
                      setSelectedBillId(bill.bill_id);
                    }}
                    className="w-full min-h-[64px] px-4 py-3 rounded-xl border border-[#E7E2D8] bg-[#FBF9F5] hover:border-[#9A4D1A] hover:bg-[#FFF9F2] flex items-center justify-between gap-3 text-left transition-colors"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-[#1C1613] truncate">
                        <span className="font-mono text-xs text-[#9A4D1A] tabular-nums whitespace-nowrap mr-1.5">
                          {formatBillNumber(bill)}
                        </span>
                        {bill.customer_name}
                      </p>
                      <p className="text-xs text-[#6E6359] tabular-nums mt-0.5">
                        {itemCount} {itemCount === 1 ? 'item' : 'items'} ·{' '}
                        {formatDwellTime(bill.created_at, floorNow)} ago ·{' '}
                        {bill.source === 'QR'
                          ? 'QR Order'
                          : bill.source === 'ORDER_PORTAL'
                          ? 'Staff KDS'
                          : 'Counter'}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <span className="block font-mono text-sm font-bold text-[#1C1613] tabular-nums whitespace-nowrap">
                        {formatINR(bill.total)}
                      </span>
                      <span className="text-xs font-semibold text-[#9A4D1A]">
                        Settle →
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="p-4 border-t border-[#EAE4D9] bg-[#FAF8F4] space-y-2">
              {multiBillTable.bills.length >= 2 && (
                <button
                  type="button"
                  disabled={mergingTable}
                  onClick={() => void handleMergeAllOnTable(multiBillTable.bills)}
                  className="w-full min-h-[46px] px-4 rounded-xl bg-[#1C1613] hover:bg-[#322721] disabled:opacity-45 text-white text-xs font-bold flex items-center justify-center gap-2"
                >
                  <GitMerge className="w-4 h-4" />
                  <span>
                    {mergingTable
                      ? 'Merging Bills...'
                      : `Merge All ${multiBillTable.bills.length} Bills on ${multiBillTable.id}`}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const tId = multiBillTable.id;
                  setMultiBillTableId(null);
                  openCounterDrawer('DINE_IN', tId);
                }}
                className="w-full min-h-[44px] px-4 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-xs font-semibold text-[#1C1613] flex items-center justify-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Counter Order on {multiBillTable.id}</span>
              </button>
            </div>
          </div>
        </div>
      )}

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
            requestOwnerAccess('SETTINGS', 'PAYMENTS');
          }}
        />
      )}

      {/* Owner Elevation PIN Modal (Cashier → Owner) */}
      {showPinModal && (
        <PinGateModal
          variant="modal"
          theme="light"
          cafeName={cafe.settings.cafeName}
          title="Owner Access PIN"
          subtitle="Unlock Menu Management, Floor & QR, Settings, Archive, unlimited discounts, and Analytics."
          defaultRemember={false}
          rememberLabel="Remember Owner on this device"
          submitLabel="Unlock Owner"
          onVerify={handleOwnerElevationVerify}
          onCancel={() => setShowPinModal(false)}
        />
      )}

      {/* Reject Pending Online Takeaway Reason Modal */}
      {rejectingBill && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Reject online takeaway order"
        >
          <form
            onSubmit={handleConfirmRejectPending}
            className="w-full max-w-sm bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-[#B91C1C]">
                  Reject {rejectingBill.token_number ? `Token ${rejectingBill.token_number}` : 'Order'}
                </h3>
                <p className="text-xs text-[#6E6359] mt-0.5">
                  The customer&apos;s Pickup Pass will show this reason immediately.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRejectingBill(null)}
                aria-label="Close reject dialog"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-[#F3EFE8]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {['Out of stock', 'Kitchen too busy', 'Could not verify phone'].map(
                (preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setRejectReason(preset)}
                    className={`min-h-[40px] px-3 rounded-xl border text-xs font-semibold ${
                      rejectReason === preset
                        ? 'bg-[#B91C1C] border-[#B91C1C] text-white'
                        : 'bg-[#FAF8F4] border-[#E2DACD] text-[#1C1613]'
                    }`}
                  >
                    {preset}
                  </button>
                )
              )}
            </div>

            <input
              type="text"
              required
              minLength={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Reason shown to customer..."
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-sm outline-none focus:border-[#B91C1C]"
            />

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setRejectingBill(null)}
                className="min-h-[46px] rounded-xl border border-[#D8D0C3] text-sm font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyPendingBillId === rejectingBill.bill_id || rejectReason.trim().length < 3}
                className="min-h-[46px] rounded-xl bg-[#B91C1C] hover:bg-[#991B1B] disabled:opacity-45 text-white text-sm font-bold"
              >
                Confirm Reject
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
                aria-label="Close counter order drawer"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-[#EAE4D9]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-hidden grid grid-cols-1 lg:grid-cols-12">
              {/* Left Menu Picker */}
              <div className="lg:col-span-7 flex flex-col overflow-hidden border-b lg:border-b-0 lg:border-r border-[#EAE4D9]">
                <div className="p-4 space-y-3 border-b border-[#EAE4D9] bg-[#FAF8F4]">
                  {/* Channel Selector: Dine-In | Takeaway | Zomato | Swiggy */}
                  <div className="flex flex-wrap gap-1.5 p-1 rounded-xl bg-[#EAE4D9]">
                    <button
                      type="button"
                      onClick={() => switchPosChannel('DINE_IN')}
                      className={`flex-1 min-w-[92px] min-h-[44px] px-2.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors ${
                        posChannel === 'DINE_IN'
                          ? 'bg-white text-[#1C1613] shadow-xs'
                          : 'text-[#6E6359] hover:text-[#1C1613]'
                      }`}
                    >
                      Dine-In
                    </button>
                    <button
                      type="button"
                      onClick={() => switchPosChannel('TAKEAWAY')}
                      className={`flex-1 min-w-[92px] min-h-[44px] px-2.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors ${
                        posChannel === 'TAKEAWAY'
                          ? 'bg-[#6D28D9] text-white shadow-xs'
                          : 'text-[#6E6359] hover:text-[#1C1613]'
                      }`}
                    >
                      <Package className="w-3.5 h-3.5 shrink-0" />
                      <span>Takeaway</span>
                    </button>
                    {aggConfig.enabled && aggConfig.zomatoEnabled && (
                      <button
                        type="button"
                        onClick={() => switchPosChannel('ZOMATO')}
                        className={`flex-1 min-w-[92px] min-h-[44px] px-2.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors ${
                          posChannel === 'ZOMATO'
                            ? 'bg-[#E23744] text-white shadow-xs'
                            : 'text-[#6E6359] hover:text-[#1C1613]'
                        }`}
                      >
                        <Bike className="w-3.5 h-3.5 shrink-0" />
                        <span>Zomato</span>
                      </button>
                    )}
                    {aggConfig.enabled && aggConfig.swiggyEnabled && (
                      <button
                        type="button"
                        onClick={() => switchPosChannel('SWIGGY')}
                        className={`flex-1 min-w-[92px] min-h-[44px] px-2.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors ${
                          posChannel === 'SWIGGY'
                            ? 'bg-[#FC8019] text-white shadow-xs'
                            : 'text-[#6E6359] hover:text-[#1C1613]'
                        }`}
                      >
                        <Bike className="w-3.5 h-3.5 shrink-0" />
                        <span>Swiggy</span>
                      </button>
                    )}
                  </div>

                  {/* Table Selector (Dine-In) OR Existing Takeaway Selector OR Aggregator Fields */}
                  {posChannel === 'DINE_IN' ? (
                    <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
                      {cafe.tables.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => {
                            setPosTableId(t.id);
                            setPosTargetBillId('NEW');
                          }}
                          className={`min-h-[44px] px-3 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 border ${
                            posTableId === t.id
                              ? 'bg-[#1C1613] border-[#1C1613] text-white'
                              : 'bg-white border-[#E2DACD] text-[#1C1613]'
                          }`}
                        >
                          {t.id}
                        </button>
                      ))}
                    </div>
                  ) : posChannel === 'TAKEAWAY' ? (
                    <div className="space-y-1.5">
                      <p className="text-xs font-semibold text-[#6E6359]">
                        Takeaway Token Destination:
                      </p>
                      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
                        <button
                          type="button"
                          onClick={() => setPosTargetBillId('NEW')}
                          className={`min-h-[44px] px-3 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 border ${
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
                            className={`min-h-[44px] px-3 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 border ${
                              posTargetBillId === tb.bill_id
                                ? 'bg-[#6D28D9] border-[#6D28D9] text-white'
                                : 'bg-white border-[#E2DACD] text-[#1C1613]'
                            }`}
                          >
                            Add-On {tb.token_number ? `PARCEL ${tb.token_number}` : 'Parcel'} · {tb.customer_name}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          type="text"
                          maxLength={12}
                          value={posAggOrderId}
                          onChange={(e) => setPosAggOrderId(e.target.value)}
                          placeholder={
                            posChannel === 'ZOMATO'
                              ? 'Zomato Order ID (Opt · Auto ZOM-01)'
                              : 'Swiggy Order ID (Opt · Auto SWG-01)'
                          }
                          className="min-h-[44px] px-3 rounded-xl bg-white border border-[#E2DACD] font-mono text-xs"
                        />
                        <input
                          type="text"
                          inputMode="numeric"
                          maxLength={6}
                          value={posRiderOtp}
                          onChange={(e) =>
                            setPosRiderOtp(e.target.value.replace(/\D/g, '').slice(0, 6))
                          }
                          placeholder="Rider Pickup OTP (Opt)"
                          className="min-h-[44px] px-3 rounded-xl bg-white border border-[#E2DACD] font-mono text-xs"
                        />
                      </div>
                      <input
                        type="text"
                        value={posName}
                        onChange={(e) => setPosName(e.target.value)}
                        placeholder="Customer Name / Delivery Note (Optional)"
                        className="w-full min-h-[44px] px-3 rounded-xl bg-white border border-[#E2DACD] text-xs"
                      />
                    </div>
                  )}

                  {!isPosAgg && posTargetBillId === 'NEW' && (
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={posName}
                        onChange={(e) => setPosName(e.target.value)}
                        placeholder={
                          posChannel === 'TAKEAWAY'
                            ? 'Guest Name (Optional · Auto Token)'
                            : 'Guest Name (Counter Guest)'
                        }
                        className="min-h-[44px] px-3 rounded-xl bg-white border border-[#E2DACD] text-xs"
                      />
                      <input
                        type="tel"
                        value={posPhone}
                        onChange={(e) =>
                          setPosPhone(e.target.value.replace(/\D/g, '').slice(0, 10))
                        }
                        placeholder="Phone (Optional · WhatsApp)"
                        className="min-h-[44px] px-3 rounded-xl bg-white border border-[#E2DACD] font-mono text-xs"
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
                        className="w-full min-h-[44px] pl-9 pr-3 rounded-xl bg-white border border-[#E2DACD] text-xs"
                      />
                    </div>
                    <select
                      value={posCategory}
                      onChange={(e) => setPosCategory(e.target.value)}
                      className="min-h-[44px] max-w-[155px] px-2.5 rounded-xl bg-white border border-[#E2DACD] text-xs"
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
                      const channelPrice = resolveDishChannelPrice(
                        item,
                        posChannel,
                        cafe.settings,
                        pricing.effectivePrice
                      );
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
                              {!isPosAgg && pricing.isDiscounted && (
                                <span className="line-through text-[#8C8277] text-xs">
                                  {formatINR(pricing.originalPrice)}
                                </span>
                              )}
                              <span className="font-bold text-[#9A4D1A]">
                                {formatINR(channelPrice)}
                              </span>
                            </div>
                            {!isPosAgg && pricing.isDiscounted && (
                              <span className="block text-xs font-bold text-[#15803D] truncate">
                                Happy Hour -{pricing.discountPercent}%
                              </span>
                            )}
                            {!pricing.isAvailable && pricing.scheduleWindowText && (
                              <span className="block text-xs text-[#6E6359] truncate">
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
                      className="min-h-[44px] px-2 text-xs text-[#B91C1C]"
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
                            <p className="text-xs text-[#6E6359]">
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
                            aria-label={`Decrease quantity of ${ci.menuItem.name}`}
                            className="min-h-[44px] min-w-[44px] flex items-center justify-center"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <span className="w-6 text-center font-mono text-xs font-bold tabular-nums">
                            {ci.quantity}
                          </span>
                          <button
                            type="button"
                            onClick={() => updatePosQty(ci.cartKey, 1)}
                            aria-label={`Increase quantity of ${ci.menuItem.name}`}
                            className="min-h-[44px] min-w-[44px] flex items-center justify-center"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>

                <div className="p-4 border-t border-[#EAE4D9] space-y-2.5 bg-[#FAF8F4]">
                  {(posChannel === 'TAKEAWAY' || isPosAgg) && (
                    <div className="rounded-xl border border-[#DDD6FE] bg-[#F5F3FF] px-3 py-2 flex items-center justify-between gap-2 text-xs">
                      <div>
                        <span className="font-semibold text-[#1C1613]">
                          Parcel Packaging Charge
                        </span>
                        <span className="block text-xs text-[#6E6359] font-mono tabular-nums">
                          {isPosAgg && !aggConfig.applyParcelCharge
                            ? 'Disabled for Aggregators'
                            : posSelectedExistingBill?.parcel_charge_waived || posWaiveParcel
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
                        {(isPosAgg || posTargetBillId === 'NEW') &&
                          cafe.settings.parcelChargeMode !== 'NONE' &&
                          (!isPosAgg || aggConfig.applyParcelCharge) && (
                            <button
                              type="button"
                              onClick={() => setPosWaiveParcel((w) => !w)}
                              className={`min-h-[44px] px-3 rounded-lg text-xs font-bold border ${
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

                  {isPosAgg && (
                    <p className="rounded-lg border border-amber-300 bg-[#FFFBEB] px-2.5 py-1.5 text-[11px] font-medium text-[#92400E]">
                      GST paid by Aggregator u/s 9(5) — ₹0 direct cafe GST
                    </p>
                  )}

                  <div className="flex justify-between text-sm font-bold text-[#1C1613]">
                    <span>
                      {isPosAgg
                        ? 'Gross Order Total'
                        : posTaxConfig.taxMode === 'NONE'
                        ? 'Est. Total'
                        : posTaxConfig.taxMode === 'INCLUSIVE'
                        ? `Est. Total (incl. ${posTaxConfig.gstRatePercent}% GST)`
                        : `Est. Total (+ ${posTaxConfig.gstRatePercent}% GST)`}
                    </span>
                    <span className="font-mono tabular-nums">{formatINR(posTotal)}</span>
                  </div>
                  <button
                    type="button"
                    disabled={posCart.length === 0 || submittingPos}
                    onClick={handleSubmitCounterPos}
                    className={`w-full min-h-[50px] rounded-xl disabled:opacity-40 text-white font-bold text-sm ${
                      posChannel === 'ZOMATO'
                        ? 'bg-[#E23744] hover:bg-[#C81E2B]'
                        : posChannel === 'SWIGGY'
                        ? 'bg-[#FC8019] hover:bg-[#E06B08]'
                        : posChannel === 'TAKEAWAY'
                        ? 'bg-[#6D28D9] hover:bg-[#5B21B6]'
                        : 'bg-[#1C1613] hover:bg-[#322721]'
                    }`}
                  >
                    {submittingPos
                      ? 'Dispatching...'
                      : posChannel === 'ZOMATO'
                      ? 'Punch Zomato Order & Send KOT'
                      : posChannel === 'SWIGGY'
                      ? 'Punch Swiggy Order & Send KOT'
                      : posChannel === 'TAKEAWAY'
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
          actorRole={role}
          onClose={() => setShowZReport(false)}
        />
      )}

      {showPettyCash && (
        <PettyCashModal
          actorRole={role}
          onClose={() => setShowPettyCash(false)}
        />
      )}

      {posCustomItem && (() => {
        const pricing = getEffectiveItemPricing(posCustomItem, categoryMap, new Date());
        const channelBasePrice = resolveDishChannelPrice(
          posCustomItem,
          posChannel,
          cafe.settings,
          pricing.effectivePrice
        );
        return (
          <ItemCustomizerSheet
            item={posCustomItem}
            effectiveBasePrice={channelBasePrice}
            promoLabel={isPosAgg ? undefined : pricing.promoLabel}
            onClose={() => setPosCustomItem(null)}
            onConfirm={addPosItem}
          />
        );
      })()}
    </div>
  );
}

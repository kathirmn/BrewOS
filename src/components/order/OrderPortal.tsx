import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bike,
  Check,
  ChefHat,
  Clock,
  Coffee,
  Lock,
  Minus,
  Package,
  PackageX,
  Phone,
  Plus,
  RotateCcw,
  Search,
  ShoppingBag,
  UtensilsCrossed,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { usePortalData } from '../../context/PortalDataProvider';
import {
  clearStalePaidKotsOnce,
  fetchOpenBillsForTableOnce,
  placeOrderAtomic,
  toggleMenuItemStock,
  updateKotStatus,
} from '../../services/db';
import {
  Bill,
  CartItem,
  KOT,
  MenuItem,
  OrderChannel,
  OrderType,
  Station,
} from '../../types/brewos';
import {
  playOrderChime,
  unlockOrderAudio,
  useScreenWakeLock,
} from '../../utils/audioAndWakeLock';
import {
  calculateParcelCharge,
  formatAggregatorLabel,
  formatAgingTimer,
  formatBillNumber,
  formatINR,
  formatShortPickupBadge,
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
import {
  getEffectiveItemPricing,
  getResolvedCategories,
} from '../../utils/menuSchedule';
import {
  clearRememberedDeviceSession,
  saveRememberedDeviceSession,
  validateRememberedDeviceSession,
  verifyOrderPortalPin,
} from '../../utils/pinAuth';
import { calculateGstTotals, resolveTaxConfig } from '../../utils/taxMath';
import { BrewOSWatermark } from '../BrewOSWatermark';
import { DietaryMark } from '../shared/DietaryMark';
import { CafeUninitializedState } from '../shared/ErrorBoundary';
import { ItemCustomizerSheet } from '../shared/ItemCustomizerSheet';
import { PinGateModal } from '../shared/PinGateModal';
import { StaffAuthScreen } from '../shared/StaffAuthScreen';
import { SyncStatusBadge } from '../shared/SyncStatusBadge';

const RECALL_STORAGE_KEY = 'brewos_kds_recall_v1';

function getPlatedStorageKey(kotId: string): string {
  return `brewos_kds_plated_${kotId}`;
}

function readPlatedItems(kotId: string): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(getPlatedStorageKey(kotId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

function writePlatedItems(kotId: string, map: Record<string, boolean>): void {
  try {
    const key = getPlatedStorageKey(kotId);
    const hasAny = Object.values(map).some(Boolean);
    if (!hasAny) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(map));
    }
  } catch {
    // Ignore storage quota errors
  }
}

function removePlatedItems(kotId: string): void {
  try {
    window.localStorage.removeItem(getPlatedStorageKey(kotId));
  } catch {
    // Ignore storage errors
  }
}

interface RecalledKotMeta {
  kot_id: string;
  table_id: string;
  token_number?: string | null;
  order_type?: OrderType;
  channel?: OrderChannel;
  aggregatorOrderId?: string | null;
  customer_name: string;
  station: Station;
  itemCount: number;
  finishedAt: number;
}

export function OrderPortal() {
  const {
    cafe,
    cafeMissing,
    openKots,
    newKotPulse,
    staffAuthState,
    cafePrivateLoaded,
    syncHealth,
    latestAuto86Alert,
    dismissAuto86Alert,
  } = usePortalData();

  // Keep tablet screen awake mid-shift
  useScreenWakeLock(true);

  // Device-remembered Order KDS PIN authentication + live zero-read revocation
  const [kdsUnlocked, setKdsUnlocked] = useState(false);
  const [kdsSessionRemembered, setKdsSessionRemembered] = useState(false);
  const [kdsAuthReady, setKdsAuthReady] = useState(false);

  const authConfigSignature = useMemo(() => {
    const s = cafe?.settings;
    if (!s) return '';
    return JSON.stringify({
      v: s.staffAuth?.authVersion ?? 1,
      o: s.staffAuth?.ownerPinHash || '',
      k: s.staffAuth?.orderPinHash || '',
      lo: s.ownerPin || '',
    });
  }, [cafe?.settings]);

  const [lastAuthSignature, setLastAuthSignature] = useState('');

  useEffect(() => {
    if (!cafe?.settings || !staffAuthState.isStaffAuthorized || !cafePrivateLoaded) {
      return;
    }
    let active = true;

    const syncAuth = async () => {
      const sigChanged = Boolean(lastAuthSignature && lastAuthSignature !== authConfigSignature);
      if (sigChanged && !kdsSessionRemembered) {
        if (active) {
          setKdsUnlocked(false);
          setLastAuthSignature(authConfigSignature);
          setKdsAuthReady(true);
        }
        return;
      }

      const res = await validateRememberedDeviceSession('order', cafe.settings);
      if (!active) return;

      if (res.valid) {
        setKdsUnlocked(true);
        setKdsSessionRemembered(true);
      } else if (kdsSessionRemembered || sigChanged) {
        setKdsUnlocked(false);
        setKdsSessionRemembered(false);
      }
      setLastAuthSignature(authConfigSignature);
      setKdsAuthReady(true);
    };

    void syncAuth();
    return () => {
      active = false;
    };
  }, [
    cafe?.settings,
    staffAuthState.isStaffAuthorized,
    cafePrivateLoaded,
    authConfigSignature,
    lastAuthSignature,
    kdsSessionRemembered,
  ]);

  const [stationFilter, setStationFilter] = useState<'ALL' | Station>('ALL');
  const [now, setNow] = useState(() => Date.now());

  // Audio Chime State
  const [audioUnlocked, setAudioUnlocked] = useState(false);
  const [muted, setMuted] = useState(false);

  // Recall Last 5 Finished KOTs (stored locally on this KDS tablet)
  const [recallHistory, setRecallHistory] = useState<RecalledKotMeta[]>(() => {
    try {
      const raw = window.localStorage.getItem(RECALL_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as RecalledKotMeta[]) : [];
    } catch {
      return [];
    }
  });
  const [showRecallModal, setShowRecallModal] = useState(false);

  // One-Tap 86 Stock Drawer
  const [showStockDrawer, setShowStockDrawer] = useState(false);
  const [stockSearch, setStockSearch] = useState('');
  const [stockCategory, setStockCategory] = useState('ALL');

  // Assisted Table, Takeaway & Aggregator Ordering Drawer
  const [showAssistedDrawer, setShowAssistedDrawer] = useState(false);
  const [assistChannel, setAssistChannel] = useState<OrderChannel>('DINE_IN');
  const [assistTableId, setAssistTableId] = useState('T1');
  const [assistWaiveParcel, setAssistWaiveParcel] = useState(false);
  const [assistAggOrderId, setAssistAggOrderId] = useState('');
  const [assistRiderOtp, setAssistRiderOtp] = useState('');
  const [tableOpenBills, setTableOpenBills] = useState<Bill[]>([]);
  const [loadingTableBills, setLoadingTableBills] = useState(false);
  const [targetBillId, setTargetBillId] = useState<string>('NEW');
  const [assistName, setAssistName] = useState('');
  const [assistPhone, setAssistPhone] = useState('');
  const [assistSearch, setAssistSearch] = useState('');
  const [assistCategory, setAssistCategory] = useState('ALL');
  const [assistCart, setAssistCart] = useState<CartItem[]>([]);
  const [assistCustomItem, setAssistCustomItem] = useState<MenuItem | null>(null);
  const [submittingAssist, setSubmittingAssist] = useState(false);
  const [clearingStale, setClearingStale] = useState(false);

  // Per-dish local plating checklist state (localStorage only — 0 Firestore writes)
  const [platedByKot, setPlatedByKot] = useState<Record<string, Record<string, boolean>>>({});

  useEffect(() => {
    setPlatedByKot((prev) => {
      const next: Record<string, Record<string, boolean>> = {};
      for (const kot of openKots) {
        next[kot.kot_id] = prev[kot.kot_id] ?? readPlatedItems(kot.kot_id);
      }
      return next;
    });
  }, [openKots]);

  const toggleDishPlated = (kotId: string, itemUid: string) => {
    setPlatedByKot((prev) => {
      const current = prev[kotId] ?? readPlatedItems(kotId);
      const updated = { ...current, [itemUid]: !current[itemUid] };
      writePlatedItems(kotId, updated);
      return { ...prev, [kotId]: updated };
    });
  };

  // Pure client-side 1s tick for KOT aging clocks (Rule 5: ZERO Firestore polling)
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Trigger synthesized chime ONLY when genuinely new KOTs arrive post-initial hydration & KDS is unlocked
  useEffect(() => {
    if (kdsUnlocked && newKotPulse.timestamp > 0 && audioUnlocked && !muted) {
      playOrderChime(false);
    }
  }, [kdsUnlocked, newKotPulse, audioUnlocked, muted]);

  // Escape closes open drawers/modals (ItemCustomizerSheet handles its own Escape)
  useEffect(() => {
    if ((!showStockDrawer && !showAssistedDrawer && !showRecallModal) || assistCustomItem) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (showAssistedDrawer) setShowAssistedDrawer(false);
      else if (showStockDrawer) setShowStockDrawer(false);
      else if (showRecallModal) setShowRecallModal(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showStockDrawer, showAssistedDrawer, showRecallModal, assistCustomItem]);

  const handleVerifyKdsPin = async (
    pin: string,
    remember: boolean
  ): Promise<string | null> => {
    if (!cafe?.settings) return 'Loading cafe settings...';
    const result = await verifyOrderPortalPin(pin, cafe.settings);
    if (!result.matched || !result.role) {
      return 'Incorrect KDS or Owner PIN. Please try again.';
    }
    if (remember) {
      saveRememberedDeviceSession('order', {
        role: result.role,
        pinHash: result.pinHash,
        authVersion: result.authVersion,
      });
      setKdsSessionRemembered(true);
    } else {
      clearRememberedDeviceSession('order');
      setKdsSessionRemembered(false);
    }
    setKdsUnlocked(true);
    // Opportunistically unlock tablet audio on the unlock tap
    const audioOk = await unlockOrderAudio();
    if (audioOk) setAudioUnlocked(true);
    return null;
  };

  const handleLockKds = () => {
    clearRememberedDeviceSession('order');
    setKdsSessionRemembered(false);
    setKdsUnlocked(false);
  };

  const handleEnableAudio = async () => {
    const ok = await unlockOrderAudio();
    if (ok) setAudioUnlocked(true);
  };

  const handleStartPreparing = async (kot: KOT) => {
    await updateKotStatus(kot.kot_id, 'PREPARING', {
      bill_id: kot.bill_id,
      station: kot.station,
      created_at: kot.created_at,
      status: kot.status,
      inventory_deducted: kot.inventory_deducted,
      order_type: kot.order_type,
      channel: kot.channel,
      is_addon: kot.is_addon,
      skip_packaging_deduction: kot.skip_packaging_deduction,
    });
  };

  const handleMarkFinished = async (kot: KOT) => {
    await updateKotStatus(kot.kot_id, 'FINISHED', {
      bill_id: kot.bill_id,
      station: kot.station,
      created_at: kot.created_at,
      status: kot.status,
      inventory_deducted: kot.inventory_deducted,
      order_type: kot.order_type,
      channel: kot.channel,
      is_addon: kot.is_addon,
      skip_packaging_deduction: kot.skip_packaging_deduction,
    });
    removePlatedItems(kot.kot_id);
    setPlatedByKot((prev) => {
      if (!(kot.kot_id in prev)) return prev;
      const next = { ...prev };
      delete next[kot.kot_id];
      return next;
    });
    const entry: RecalledKotMeta = {
      kot_id: kot.kot_id,
      table_id: kot.table_id,
      token_number: kot.token_number ?? null,
      order_type: kot.order_type,
      channel: getOrderChannel(kot),
      aggregatorOrderId: kot.aggregatorOrderId ?? null,
      customer_name: kot.customer_name,
      station: kot.station,
      itemCount: kot.items.reduce((s, i) => s + i.quantity, 0),
      finishedAt: Date.now(),
    };
    setRecallHistory((prev) => {
      const next = [entry, ...prev.filter((r) => r.kot_id !== kot.kot_id)].slice(0, 5);
      window.localStorage.setItem(RECALL_STORAGE_KEY, JSON.stringify(next));
      return next;
    });
  };

  const handleRecallKot = async (kotId: string) => {
    await updateKotStatus(kotId, 'PREPARING');
    setRecallHistory((prev) => {
      const next = prev.filter((r) => r.kot_id !== kotId);
      window.localStorage.setItem(RECALL_STORAGE_KEY, JSON.stringify(next));
      return next;
    });
    setShowRecallModal(false);
  };

  // On-demand fetch of open bills whenever staff picks a table or Takeaway in Assisted Ordering
  const loadTableBills = async (tId: string) => {
    setAssistTableId(tId);
    setTargetBillId('NEW');
    setLoadingTableBills(true);
    try {
      const bills = await fetchOpenBillsForTableOnce(tId);
      setTableOpenBills(bills);
    } finally {
      setLoadingTableBills(false);
    }
  };

  const aggConfig = useMemo(
    () => resolveAggregatorConfig(cafe?.settings),
    [cafe?.settings]
  );
  const isAssistAgg = isAggregatorChannel(assistChannel);

  const openAssistedDrawer = (initialChannel: OrderChannel = 'DINE_IN') => {
    setAssistChannel(initialChannel);
    setAssistWaiveParcel(false);
    setAssistAggOrderId('');
    setAssistRiderOtp('');
    setTargetBillId('NEW');
    setShowAssistedDrawer(true);
    if (initialChannel === 'DINE_IN') {
      const defaultTable = cafe?.tables[0]?.id || 'T1';
      void loadTableBills(defaultTable);
    } else if (initialChannel === 'TAKEAWAY') {
      void loadTableBills('Takeaway');
    } else {
      setTableOpenBills([]);
    }
  };

  const addAssistCartItem = (ci: CartItem) => {
    setAssistCart((prev) => {
      const idx = prev.findIndex((p) => p.cartKey === ci.cartKey);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], quantity: next[idx].quantity + ci.quantity };
        return next;
      }
      return [...prev, ci];
    });
  };

  const resolvedCategories = useMemo(
    () => getResolvedCategories(cafe),
    [cafe]
  );

  const categoryMap = useMemo(
    () => new Map(resolvedCategories.map((c) => [c.name, c])),
    [resolvedCategories]
  );

  const switchAssistChannel = (nextChannel: OrderChannel) => {
    setAssistChannel(nextChannel);
    setAssistWaiveParcel(false);
    const nowDt = new Date();
    setAssistCart((prev) =>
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
      const nextTable =
        assistTableId === 'Takeaway' || !assistTableId
          ? cafe?.tables[0]?.id || 'T1'
          : assistTableId;
      void loadTableBills(nextTable);
    } else if (nextChannel === 'TAKEAWAY') {
      void loadTableBills('Takeaway');
    } else {
      setTargetBillId('NEW');
      setTableOpenBills([]);
    }
  };

  const quickAddAssist = (item: MenuItem) => {
    const pricing = getEffectiveItemPricing(item, categoryMap, new Date());
    if (item.modifierGroups.length > 0) {
      setAssistCustomItem(item);
      return;
    }
    const channelPrice = resolveDishChannelPrice(
      item,
      assistChannel,
      cafe?.settings,
      pricing.effectivePrice
    );
    addAssistCartItem({
      cartKey: `${item.id}____${channelPrice}`,
      menuItem: item,
      quantity: 1,
      modifiers: [],
      unitPrice: channelPrice,
      ...(!isAssistAgg && pricing.isDiscounted
        ? { originalUnitPrice: pricing.originalPrice, promoLabel: pricing.promoLabel }
        : {}),
      effectiveDietary: item.dietary,
      note: '',
    });
  };

  const updateAssistQty = (cartKey: string, delta: number) => {
    setAssistCart((prev) =>
      prev
        .map((c) =>
          c.cartKey === cartKey ? { ...c, quantity: c.quantity + delta } : c
        )
        .filter((c) => c.quantity > 0)
    );
  };

  const handleSubmitAssistedOrder = async () => {
    if (assistCart.length === 0 || !cafe) return;
    setSubmittingAssist(true);
    try {
      const isAddon = !isAssistAgg && targetBillId !== 'NEW';
      const resolvedTableId = isAssistAgg
        ? assistChannel === 'ZOMATO'
          ? 'Zomato'
          : 'Swiggy'
        : assistChannel === 'TAKEAWAY'
        ? 'Takeaway'
        : assistTableId;
      await placeOrderAtomic({
        tableId: resolvedTableId,
        customerName:
          assistName.trim() ||
          (isAssistAgg
            ? assistChannel === 'ZOMATO'
              ? 'Zomato Delivery'
              : 'Swiggy Delivery'
            : assistChannel === 'TAKEAWAY'
            ? ''
            : 'Walk-in Guest'),
        customerPhone: assistPhone.replace(/\D/g, ''),
        source: isAssistAgg ? assistChannel : 'ORDER_PORTAL',
        channel: assistChannel,
        aggregatorOrderId: isAssistAgg ? assistAggOrderId.trim() || undefined : undefined,
        riderOtp: isAssistAgg ? assistRiderOtp.trim() || undefined : undefined,
        cartItems: assistCart,
        existingBillId: isAddon ? targetBillId : null,
        orderType: isAssistAgg || assistChannel === 'TAKEAWAY' ? 'TAKEAWAY' : 'DINE_IN',
        parcelChargeWaived: assistWaiveParcel,
        cafeSettings: cafe.settings,
      });
      setAssistCart([]);
      setAssistName('');
      setAssistPhone('');
      setAssistAggOrderId('');
      setAssistRiderOtp('');
      setAssistWaiveParcel(false);
      setShowAssistedDrawer(false);
    } finally {
      setSubmittingAssist(false);
    }
  };

  const filteredKots = useMemo(() => {
    if (stationFilter === 'ALL') return openKots;
    return openKots.filter((k) => k.station === stationFilter);
  }, [openKots, stationFilter]);

  const counts = useMemo(
    () => ({
      all: openKots.length,
      barista: openKots.filter((k) => k.station === 'BARISTA').length,
      kitchen: openKots.filter((k) => k.station === 'KITCHEN').length,
    }),
    [openKots]
  );

  const stalePaidKots = useMemo(
    () =>
      openKots.filter(
        (k) => k.bill_paid_early && now - k.created_at > 2 * 60 * 60 * 1000
      ),
    [openKots, now]
  );

  const handleClearStalePaidKots = async () => {
    if (stalePaidKots.length === 0 || clearingStale) return;
    setClearingStale(true);
    try {
      const ids = stalePaidKots.map((k) => k.kot_id);
      await clearStalePaidKotsOnce(ids);
      ids.forEach((id) => removePlatedItems(id));
    } finally {
      setClearingStale(false);
    }
  };

  const allCategories = useMemo(
    () => resolvedCategories.map((c) => c.name),
    [resolvedCategories]
  );

  const stockFilteredItems = useMemo(() => {
    if (!cafe) return [];
    const q = stockSearch.trim().toLowerCase();
    return cafe.menuItems.filter((item) => {
      if (stockCategory !== 'ALL' && item.category !== stockCategory) return false;
      if (q) {
        return (
          item.name.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [cafe, stockSearch, stockCategory]);

  const assistFilteredItems = useMemo(() => {
    if (!cafe) return [];
    const q = assistSearch.trim().toLowerCase();
    return cafe.menuItems.filter((item) => {
      if (!item.inStock) return false;
      if (assistCategory !== 'ALL' && item.category !== assistCategory) return false;
      if (q) {
        return (
          item.name.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [cafe, assistSearch, assistCategory]);

  const assistSelectedExistingBill = useMemo(
    () =>
      targetBillId !== 'NEW'
        ? tableOpenBills.find((b) => b.bill_id === targetBillId) || null
        : null,
    [tableOpenBills, targetBillId]
  );

  const assistItemsSubtotal = useMemo(
    () =>
      roundMoney(assistCart.reduce((sum, c) => sum + c.unitPrice * c.quantity, 0)),
    [assistCart]
  );

  const assistParcelCharge = useMemo(() => {
    if ((assistChannel !== 'TAKEAWAY' && !isAssistAgg) || !cafe) return 0;
    const isWaived = assistSelectedExistingBill
      ? Boolean(assistSelectedExistingBill.parcel_charge_waived)
      : assistWaiveParcel;
    if (assistSelectedExistingBill && cafe.settings.parcelChargeMode === 'FLAT') {
      return 0;
    }
    return calculateParcelCharge(
      assistCart.map((c) => ({ quantity: c.quantity })),
      assistChannel,
      cafe.settings,
      isWaived
    );
  }, [assistChannel, isAssistAgg, cafe, assistCart, assistWaiveParcel, assistSelectedExistingBill]);

  const assistTaxConfig = useMemo(
    () =>
      isAssistAgg
        ? { taxMode: 'NONE' as const, gstRatePercent: 0 }
        : resolveTaxConfig(cafe?.settings),
    [cafe?.settings, isAssistAgg]
  );

  const assistTaxSummary = useMemo(
    () =>
      calculateGstTotals(
        assistCart.map((c) => ({
          unit_price: c.unitPrice,
          quantity: c.quantity,
          taxExempt: Boolean(c.menuItem.taxExempt),
        })),
        'NONE',
        0,
        assistParcelCharge,
        assistTaxConfig
      ),
    [assistCart, assistParcelCharge, assistTaxConfig]
  );

  const assistTotal = assistTaxSummary.total;

  if (cafeMissing) {
    return <CafeUninitializedState theme="dark" />;
  }

  // Tier 1: Real Firebase Staff Device Authorization
  if (!staffAuthState.ready) {
    return (
      <div className="min-h-screen bg-[#0E1013] flex items-center justify-center">
        <div className="w-8 h-8 border-2 border-[#EA580C] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!staffAuthState.isStaffAuthorized) {
    return (
      <StaffAuthScreen
        portalLabel="Order KDS"
        cafeName={cafe?.settings.cafeName}
        theme="dark"
      />
    );
  }

  if (!cafe || !cafePrivateLoaded || !kdsAuthReady) {
    return (
      <div className="min-h-screen bg-[#0E1013] flex items-center justify-center">
        <div className="w-8 h-8 border-2 border-[#EA580C] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!kdsUnlocked) {
    return (
      <PinGateModal
        variant="screen"
        theme="dark"
        cafeName={cafe.settings.cafeName}
        title="Kitchen & Barista KDS"
        subtitle="Enter your 4–6 digit Order KDS or Owner PIN to view live tickets."
        submitLabel="Unlock KDS"
        showRemember
        defaultRemember
        onVerify={handleVerifyKdsPin}
      />
    );
  }

  return (
    <div className="min-h-[calc(100vh-48px)] bg-[#0E1013] text-[#F4F5F7] flex flex-col">
      {/* Mobile Audio Unlock Banner */}
      {!audioUnlocked && (
        <div className="bg-[#EA580C] text-white px-4 py-2.5">
          <div className="max-w-7xl mx-auto flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-sm font-medium">
              <Volume2 className="w-4 h-4 shrink-0" />
              <span>Tablet audio is muted until tapped. Enable live order chime.</span>
            </div>
            <button
              type="button"
              onClick={handleEnableAudio}
              className="min-h-[44px] px-4 rounded-xl bg-white text-[#9A3412] font-bold text-xs whitespace-nowrap shrink-0"
            >
              Tap to Enable Order Chime
            </button>
          </div>
        </div>
      )}

      {/* Auto-86 Stock Depletion Alert Banner */}
      {latestAuto86Alert && (
        <div
          role="status"
          className="bg-amber-950/90 border-b border-amber-500/40 text-amber-100 px-4 py-2.5"
        >
          <div className="max-w-7xl mx-auto flex items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 text-xs sm:text-sm min-w-0">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <span className="font-bold text-amber-200">
                  Auto-86: {latestAuto86Alert.disabledMenuItemNames.join(', ')} marked Out of Stock
                </span>
                <span className="text-amber-300/90 ml-2">
                  ({latestAuto86Alert.ingredientNames.join(', ')} reached 0)
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={dismissAuto86Alert}
              aria-label="Dismiss Auto-86 alert"
              className="min-h-[36px] min-w-[36px] rounded-lg hover:bg-amber-900/70 text-amber-200 flex items-center justify-center shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* KDS Top Command Bar */}
      <header className="sticky top-0 z-30 bg-[#14171C]/95 backdrop-blur-md border-b border-[#262B33]">
        <div className="max-w-7xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-4 flex-wrap">
            <div className="flex items-center gap-2.5 flex-wrap">
              <span className="text-lg font-bold tracking-tight text-white whitespace-nowrap">
                BrewOS KDS
              </span>
              <span className="text-xs text-[#9CA3AF] font-mono tabular-nums">
                · {counts.all} Open
              </span>
              <SyncStatusBadge syncHealth={syncHealth} theme="dark" compact />
            </div>

            {/* Station Filter Tabs */}
            <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#0E1013] border border-[#262B33]">
              {(
                [
                  ['ALL', `All (${counts.all})`],
                  ['KITCHEN', `Kitchen (${counts.kitchen})`],
                  ['BARISTA', `Barista (${counts.barista})`],
                ] as const
              ).map(([st, label]) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStationFilter(st)}
                  className={`min-h-[44px] px-3.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                    stationFilter === st
                      ? 'bg-[#EA580C] text-white'
                      : 'text-[#9CA3AF] hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {audioUnlocked && (
              <button
                type="button"
                onClick={() => setMuted((m) => !m)}
                aria-label={muted ? 'Unmute chime' : 'Mute chime'}
                className="min-h-[44px] min-w-[44px] rounded-xl border border-[#2B3038] bg-[#181B20] hover:bg-[#22272F] flex items-center justify-center text-[#D1D5DB]"
              >
                {muted ? <VolumeX className="w-4 h-4 text-rose-400" /> : <Volume2 className="w-4 h-4 text-emerald-400" />}
              </button>
            )}

            {stalePaidKots.length > 0 && (
              <button
                type="button"
                disabled={clearingStale}
                onClick={() => void handleClearStalePaidKots()}
                className="min-h-[44px] px-3.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 disabled:opacity-50 text-xs font-semibold text-emerald-300 flex items-center gap-1.5 whitespace-nowrap"
              >
                <Check className="w-3.5 h-3.5" />
                <span>
                  {clearingStale
                    ? 'Clearing...'
                    : `Clear Old Paid (${stalePaidKots.length})`}
                </span>
              </button>
            )}

            <button
              type="button"
              disabled={recallHistory.length === 0}
              onClick={() => setShowRecallModal(true)}
              className="min-h-[44px] px-3.5 rounded-xl border border-[#2B3038] bg-[#181B20] hover:bg-[#22272F] disabled:opacity-40 text-xs font-semibold text-[#F4F5F7] flex items-center gap-2 whitespace-nowrap"
            >
              <RotateCcw className="w-4 h-4 text-amber-400" />
              <span>Recall ({recallHistory.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setShowStockDrawer(true)}
              className="min-h-[44px] px-3.5 rounded-xl border border-[#2B3038] bg-[#181B20] hover:bg-[#22272F] text-xs font-semibold text-[#F4F5F7] flex items-center gap-2 whitespace-nowrap"
            >
              <PackageX className="w-4 h-4 text-rose-400" />
              <span>86 Stock</span>
            </button>

            <button
              type="button"
              onClick={() => openAssistedDrawer('DINE_IN')}
              className="min-h-[44px] px-4 rounded-xl bg-[#0891B2] hover:bg-[#0E7490] text-white text-xs font-bold flex items-center gap-2 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              <span>Take Table Order</span>
            </button>

            <button
              type="button"
              onClick={handleLockKds}
              title="Lock KDS screen"
              className="min-h-[44px] px-3 rounded-xl border border-[#2B3038] bg-[#181B20] hover:bg-[#22272F] text-xs font-semibold text-[#D1D5DB] hover:text-white flex items-center gap-1.5 whitespace-nowrap"
            >
              <Lock className="w-3.5 h-3.5 text-[#9CA3AF]" />
              <span>Lock</span>
            </button>
          </div>
        </div>
      </header>

      {/* Live KOT Grid */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 py-5">
        {filteredKots.length === 0 ? (
          <div className="h-[60vh] flex flex-col items-center justify-center text-center space-y-3 border border-dashed border-[#2B3038] rounded-2xl p-8">
            <UtensilsCrossed className="w-9 h-9 text-[#4B5563]" />
            <h2 className="text-xl font-bold text-white">All caught up!</h2>
            <p className="text-sm text-[#9CA3AF] max-w-sm">
              No pending or preparing tickets in this queue. New QR or staff orders will
              appear here instantly.
            </p>
            <button
              type="button"
              onClick={() => openAssistedDrawer('DINE_IN')}
              className="mt-2 min-h-[46px] px-5 rounded-xl bg-[#0891B2] hover:bg-[#0E7490] text-white text-sm font-semibold"
            >
              + Take Table Order
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 items-start">
            {filteredKots.map((kot) => {
              const aging = formatAgingTimer(kot.created_at, now);
              const timerClasses =
                aging.severity === 'overdue'
                  ? 'bg-rose-500/20 text-rose-300 border-rose-500/50'
                  : aging.severity === 'warning'
                  ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                  : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40';

              const cardBorder =
                aging.severity === 'overdue'
                  ? 'border-rose-500/60'
                  : kot.status === 'PREPARING'
                  ? 'border-amber-500/50'
                  : 'border-[#2B3038]';

              return (
                <article
                  key={kot.kot_id}
                  className={`rounded-2xl bg-[#181B20] border ${cardBorder} overflow-hidden flex flex-col`}
                >
                  {/* Ticket Header */}
                  <div className="px-4 py-3.5 bg-[#1E2229] border-b border-[#2B3038] space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          {(() => {
                            const kotChannel = getOrderChannel(kot);
                            if (isAggregatorChannel(kotChannel)) {
                              const isZomato = kotChannel === 'ZOMATO';
                              return (
                                <>
                                  <span
                                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-white font-mono text-sm font-bold tracking-wide whitespace-nowrap ${
                                      isZomato ? 'bg-[#E23744]' : 'bg-[#FC8019]'
                                    }`}
                                  >
                                    <Bike className="w-3.5 h-3.5 shrink-0" />
                                    <span>
                                      {formatAggregatorLabel(
                                        kotChannel,
                                        kot.aggregatorOrderId,
                                        formatBillNumber(kot)
                                      )}
                                    </span>
                                  </span>
                                  {kot.riderOtp && (
                                    <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-white/10 text-white border border-white/25 font-mono text-xs font-bold tabular-nums whitespace-nowrap">
                                      Rider OTP: {kot.riderOtp}
                                    </span>
                                  )}
                                </>
                              );
                            }
                            if (isOnlineTakeawayOrder(kot)) {
                              return (
                                <>
                                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#EA580C] text-white font-mono text-sm font-bold tracking-wide shadow-xs whitespace-nowrap">
                                    <Package className="w-3.5 h-3.5 shrink-0" />
                                    <span>{`ONLINE PARCEL ${kot.token_number || ''}`.trim()}</span>
                                  </span>
                                  {formatShortPickupBadge(kot.pickup_time_label) && (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/20 text-amber-200 border border-amber-500/40 font-mono text-xs font-bold whitespace-nowrap">
                                      <Clock className="w-3 h-3 shrink-0" />
                                      <span>{formatShortPickupBadge(kot.pickup_time_label)}</span>
                                    </span>
                                  )}
                                </>
                              );
                            }
                            if (isTakeawayOrder(kot)) {
                              return (
                                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#7C3AED] text-white font-mono text-sm font-bold tracking-wide shadow-xs whitespace-nowrap">
                                  <Package className="w-3.5 h-3.5 shrink-0" />
                                  <span>{`PARCEL ${kot.token_number || ''}`.trim()}</span>
                                </span>
                              );
                            }
                            return (
                              <span className="font-display text-2xl font-bold text-white tracking-tight">
                                {kot.table_id}
                              </span>
                            );
                          })()}
                          <span className="font-mono text-xs text-[#9CA3AF]">
                            {kot.kot_id}
                          </span>
                        </div>
                        <p className="text-xs text-[#D1D5DB] mt-1 truncate">
                          {kot.customer_name} ·{' '}
                          <span className="font-mono text-[#9CA3AF] whitespace-nowrap tabular-nums">
                            {formatBillNumber(kot)}
                          </span>
                        </p>
                        {(() => {
                          const phoneHref = isOnlineTakeawayOrder(kot)
                            ? sanitizeTelHref(kot.customer_phone)
                            : null;
                          if (!phoneHref) return null;
                          return (
                            <a
                              href={phoneHref}
                              className="mt-1 inline-flex items-center gap-1 text-xs font-mono text-amber-300 hover:text-amber-200 underline underline-offset-2"
                            >
                              <Phone className="w-3 h-3 shrink-0" />
                              <span>{kot.customer_phone}</span>
                            </a>
                          );
                        })()}
                      </div>

                      {/* Aging Timer */}
                      <div
                        className={`px-2.5 py-1.5 rounded-xl border text-right shrink-0 ${timerClasses}`}
                      >
                        <span className="block font-mono text-sm font-bold tabular-nums leading-none">
                          {aging.label}
                        </span>
                        <span className="block text-xs font-semibold mt-0.5">
                          {aging.severity === 'overdue'
                            ? 'Overdue'
                            : aging.severity === 'warning'
                            ? '10m+ Warn'
                            : 'On Time'}
                        </span>
                      </div>
                    </div>

                    {/* Operational Signal Row */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex items-center gap-1 text-xs font-bold px-2 py-0.5 rounded-md ${
                          kot.station === 'BARISTA'
                            ? 'bg-purple-500/20 text-purple-200 border border-purple-500/40'
                            : 'bg-slate-700/70 text-slate-200 border border-slate-600'
                        }`}
                      >
                        {kot.station === 'BARISTA' ? (
                          <Coffee className="w-3 h-3" />
                        ) : (
                          <ChefHat className="w-3 h-3" />
                        )}
                        {kot.station}
                      </span>

                      {kot.is_addon ? (
                        <span className="text-xs font-bold px-2 py-0.5 rounded-md bg-[#EA580C] text-white">
                          ADD-ON
                        </span>
                      ) : (
                        <span className="text-xs font-bold px-2 py-0.5 rounded-md bg-slate-800 text-slate-200 border border-slate-600">
                          NEW ORDER
                        </span>
                      )}

                      {isAggregatorOrder(kot) ? (
                        <span
                          className={`text-xs font-bold px-2 py-0.5 rounded-md border ${
                            getOrderChannel(kot) === 'ZOMATO'
                              ? 'bg-[#E23744]/25 text-rose-200 border-[#E23744]/50'
                              : 'bg-[#FC8019]/25 text-orange-200 border-[#FC8019]/50'
                          }`}
                        >
                          {getOrderChannel(kot) === 'ZOMATO'
                            ? 'ZOMATO DELIVERY'
                            : 'SWIGGY DELIVERY'}
                        </span>
                      ) : kot.source === 'ONLINE_TAKEAWAY' ? (
                        <span className="text-xs font-bold px-2 py-0.5 rounded-md bg-amber-500/25 text-amber-200 border border-amber-500/40">
                          ONLINE TAKEAWAY
                        </span>
                      ) : kot.source !== 'QR' ? (
                        <span className="text-xs font-bold px-2 py-0.5 rounded-md bg-[#0891B2] text-white">
                          STAFF ORDER
                        </span>
                      ) : null}

                      {kot.bill_paid_early && (
                        <span className="text-xs font-bold px-2 py-0.5 rounded-md bg-[#16A34A] text-white">
                          PAID
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Ticket Line Items with Local Plating Checkboxes (0 Firestore writes) */}
                  {(() => {
                    const kotPlated = platedByKot[kot.kot_id] || {};
                    const totalLines = kot.items.length;
                    const platedLines = kot.items.filter((it) => Boolean(kotPlated[it.uid])).length;
                    const allPlated = totalLines > 0 && platedLines === totalLines;

                    return (
                      <div className="px-3 py-3 space-y-2 flex-1">
                        <div className="px-1.5 flex items-center justify-between gap-2 text-xs">
                          <span className="text-[#9CA3AF]">Tap dish to mark plated</span>
                          <span
                            className={`font-mono font-semibold tabular-nums whitespace-nowrap ${
                              allPlated
                                ? 'text-emerald-400'
                                : platedLines > 0
                                ? 'text-amber-300'
                                : 'text-[#6B7280]'
                            }`}
                          >
                            {platedLines}/{totalLines} plated
                          </span>
                        </div>

                        <ul className="space-y-1.5">
                          {kot.items.map((item) => {
                            const isPlated = Boolean(kotPlated[item.uid]);
                            return (
                              <li key={item.uid}>
                                <button
                                  type="button"
                                  aria-pressed={isPlated}
                                  onClick={() => toggleDishPlated(kot.kot_id, item.uid)}
                                  className={`w-full min-h-[44px] px-2.5 py-2 rounded-xl text-left flex items-start gap-2.5 transition-colors border ${
                                    isPlated
                                      ? 'bg-emerald-500/10 border-emerald-500/30'
                                      : 'bg-transparent border-transparent hover:bg-[#1E2229] active:bg-[#22272F]'
                                  }`}
                                >
                                  <span
                                    className={`mt-0.5 w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                                      isPlated
                                        ? 'bg-emerald-500 border-emerald-500 text-white'
                                        : 'bg-[#0E1013] border-[#4B5563] text-transparent'
                                    }`}
                                  >
                                    <Check className="w-3.5 h-3.5 stroke-[3]" />
                                  </span>

                                  <span
                                    className={`font-mono text-base font-bold tabular-nums shrink-0 min-w-[26px] ${
                                      isPlated
                                        ? 'text-emerald-400/70 line-through'
                                        : 'text-amber-400'
                                    }`}
                                  >
                                    {item.quantity}×
                                  </span>

                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-2">
                                      <DietaryMark dietary={item.dietary} dark />
                                      <span
                                        className={`text-[15px] font-semibold leading-snug ${
                                          isPlated
                                            ? 'line-through text-[#6B7280]'
                                            : 'text-white'
                                        }`}
                                      >
                                        {item.name}
                                      </span>
                                    </div>
                                    {item.modifiers.length > 0 && (
                                      <p
                                        className={`text-xs mt-1 ${
                                          isPlated ? 'text-[#6B7280] line-through' : 'text-[#D1D5DB]'
                                        }`}
                                      >
                                        {item.modifiers.map((m) => m.optionLabel).join(' · ')}
                                      </p>
                                    )}
                                    {item.note && (
                                      <p
                                        className={`text-xs font-semibold rounded-lg px-2.5 py-1.5 mt-1.5 border ${
                                          isPlated
                                            ? 'text-[#6B7280] bg-[#14171C] border-[#262B33] line-through'
                                            : 'text-amber-300 bg-amber-500/15 border-amber-500/30'
                                        }`}
                                      >
                                        Note: {item.note}
                                      </p>
                                    )}
                                  </div>
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    );
                  })()}

                  {/* Ticket Actions */}
                  <div className="p-3.5 border-t border-[#2B3038] bg-[#14171C]">
                    {kot.status === 'PENDING' ? (
                      <button
                        type="button"
                        onClick={() => handleStartPreparing(kot)}
                        className="w-full min-h-[48px] rounded-xl bg-amber-500 hover:bg-amber-600 text-[#111317] font-bold text-sm transition-transform active:scale-[0.98]"
                      >
                        Start Preparing
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleMarkFinished(kot)}
                        className="w-full min-h-[48px] rounded-xl bg-[#16A34A] hover:bg-[#15803D] text-white font-bold text-sm flex items-center justify-center gap-2 transition-transform active:scale-[0.98]"
                      >
                        <Check className="w-4 h-4" />
                        <span>Mark Finished</span>
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>

      <footer className="border-t border-[#20242C] px-4 py-3 flex items-center justify-center">
        <BrewOSWatermark variant="dark" />
      </footer>

      {/* Recall Last 5 Finished KOTs Modal */}
      {showRecallModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Recall finished tickets"
        >
          <div className="w-full max-w-md bg-[#181B20] border border-[#2B3038] rounded-2xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-[#2B3038]">
              <div>
                <h3 className="text-base font-bold text-white">Recall Finished Ticket</h3>
                <p className="text-xs text-[#9CA3AF]">
                  Tap to return a ticket back to Preparing on this KDS
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowRecallModal(false)}
                aria-label="Close recall modal"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-white/10"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 space-y-2.5">
              {recallHistory.map((item) => (
                <button
                  key={item.kot_id}
                  type="button"
                  onClick={() => handleRecallKot(item.kot_id)}
                  className="w-full min-h-[56px] px-4 py-3 rounded-xl bg-[#121519] hover:bg-[#22272F] border border-[#2B3038] flex items-center justify-between text-left"
                >
                  <div>
                    <p className="text-sm font-bold text-white">
                      {isAggregatorChannel(item.channel)
                        ? formatAggregatorLabel(item.channel, item.aggregatorOrderId)
                        : isTakeawayOrder(item)
                        ? `PARCEL ${item.token_number || ''}`.trim()
                        : item.table_id}{' '}
                      · {item.customer_name}
                    </p>
                    <p className="text-xs text-[#9CA3AF] font-mono">
                      {item.kot_id} · {item.station} · {item.itemCount} items
                    </p>
                  </div>
                  <span className="text-xs font-bold text-amber-400">Recall →</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* One-Tap 86 Stock Drawer */}
      {showStockDrawer && cafe && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/70"
          role="dialog"
          aria-modal="true"
          aria-label="One-Tap 86 Stock Drawer"
        >
          <div className="w-full max-w-lg bg-[#14171C] border-l border-[#2B3038] flex flex-col h-full">
            <div className="px-5 py-4 border-b border-[#2B3038] flex items-center justify-between">
              <div>
                <h3 className="text-lg font-bold text-white">One-Tap Stock (86)</h3>
                <p className="text-xs text-[#9CA3AF]">
                  Updates all customer phones &amp; tablets immediately (1 doc write)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowStockDrawer(false)}
                aria-label="Close 86 stock drawer"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-white/10"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 border-b border-[#2B3038] space-y-2.5">
              <div className="relative">
                <Search className="w-4 h-4 text-[#9CA3AF] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={stockSearch}
                  onChange={(e) => setStockSearch(e.target.value)}
                  placeholder="Search menu item to 86..."
                  className="w-full min-h-[44px] pl-10 pr-4 rounded-xl bg-[#0E1013] border border-[#2B3038] text-sm text-white placeholder-[#6B7280] outline-none focus:border-[#EA580C]"
                />
              </div>
              <select
                value={stockCategory}
                onChange={(e) => setStockCategory(e.target.value)}
                aria-label="Filter stock by category"
                className="w-full min-h-[44px] px-3 rounded-xl bg-[#0E1013] border border-[#2B3038] text-xs text-white"
              >
                <option value="ALL">All Categories ({cafe.menuItems.length})</option>
                {allCategories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-[#22272F] px-4">
              {stockFilteredItems.map((item) => (
                <div
                  key={item.id}
                  className="py-3 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <DietaryMark dietary={item.dietary} dark />
                      <p
                        className={`text-sm font-semibold truncate ${
                          item.inStock ? 'text-white' : 'text-[#6B7280] line-through'
                        }`}
                      >
                        {item.name}
                      </p>
                    </div>
                    <p className="text-xs text-[#9CA3AF] mt-0.5">
                      {item.category} · {formatINR(item.price)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => toggleMenuItemStock(cafe, item.id, !item.inStock)}
                    className={`min-h-[44px] px-3.5 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 transition-colors ${
                      item.inStock
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 hover:bg-rose-500/20 hover:text-rose-300'
                        : 'bg-rose-500/20 text-rose-300 border border-rose-500/40 hover:bg-emerald-500/20 hover:text-emerald-300'
                    }`}
                  >
                    {item.inStock ? 'In Stock' : 'Out (86)'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Assisted Table Ordering Drawer (For Guests Without Smartphones) */}
      {showAssistedDrawer && cafe && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/75"
          role="dialog"
          aria-modal="true"
          aria-label="Assisted Table Ordering"
        >
          <div className="w-full max-w-4xl bg-[#14171C] border-l border-[#2B3038] flex flex-col h-full">
            <div className="px-5 py-4 border-b border-[#2B3038] flex items-center justify-between">
              <div>
                <h3 className="text-lg font-bold text-white">
                  Assisted Table Ordering
                </h3>
                <p className="text-xs text-[#9CA3AF]">
                  Take orders for guests without phones · Auto-splits Kitchen &amp; Barista KOTs
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAssistedDrawer(false)}
                aria-label="Close assisted ordering drawer"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-white/10"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-hidden grid grid-cols-1 lg:grid-cols-12">
              {/* Left 7 cols: Table + Bill target + Menu Picker */}
              <div className="lg:col-span-7 flex flex-col overflow-hidden border-b lg:border-b-0 lg:border-r border-[#2B3038]">
                <div className="p-4 space-y-3 border-b border-[#2B3038] bg-[#181B20]">
                  {/* Channel Selector: Dine-In | Takeaway | Zomato | Swiggy */}
                  <div className="flex flex-wrap gap-1.5 p-1 rounded-xl bg-[#0E1013] border border-[#2B3038]">
                    <button
                      type="button"
                      onClick={() => switchAssistChannel('DINE_IN')}
                      className={`flex-1 min-w-[96px] min-h-[44px] px-2.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors ${
                        assistChannel === 'DINE_IN'
                          ? 'bg-[#0891B2] text-white'
                          : 'text-[#9CA3AF] hover:text-white'
                      }`}
                    >
                      Dine-In
                    </button>
                    <button
                      type="button"
                      onClick={() => switchAssistChannel('TAKEAWAY')}
                      className={`flex-1 min-w-[96px] min-h-[44px] px-2.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors ${
                        assistChannel === 'TAKEAWAY'
                          ? 'bg-[#7C3AED] text-white'
                          : 'text-[#9CA3AF] hover:text-white'
                      }`}
                    >
                      <Package className="w-3.5 h-3.5 shrink-0" />
                      <span>Takeaway</span>
                    </button>
                    {aggConfig.enabled && aggConfig.zomatoEnabled && (
                      <button
                        type="button"
                        onClick={() => switchAssistChannel('ZOMATO')}
                        className={`flex-1 min-w-[96px] min-h-[44px] px-2.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors ${
                          assistChannel === 'ZOMATO'
                            ? 'bg-[#E23744] text-white'
                            : 'text-[#9CA3AF] hover:text-white'
                        }`}
                      >
                        <Bike className="w-3.5 h-3.5 shrink-0" />
                        <span>Zomato</span>
                      </button>
                    )}
                    {aggConfig.enabled && aggConfig.swiggyEnabled && (
                      <button
                        type="button"
                        onClick={() => switchAssistChannel('SWIGGY')}
                        className={`flex-1 min-w-[96px] min-h-[44px] px-2.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors ${
                          assistChannel === 'SWIGGY'
                            ? 'bg-[#FC8019] text-white'
                            : 'text-[#9CA3AF] hover:text-white'
                        }`}
                      >
                        <Bike className="w-3.5 h-3.5 shrink-0" />
                        <span>Swiggy</span>
                      </button>
                    )}
                  </div>

                  {/* Table Selector (Dine-In Only) */}
                  {assistChannel === 'DINE_IN' && (
                    <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
                      {cafe.tables.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => void loadTableBills(t.id)}
                          className={`min-h-[44px] px-3.5 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 border transition-colors ${
                            assistTableId === t.id
                              ? 'bg-[#0891B2] border-[#0891B2] text-white'
                              : 'bg-[#0E1013] border-[#2B3038] text-[#D1D5DB]'
                          }`}
                        >
                          {t.id}
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Aggregator Metadata Inputs OR Bill Target Selector */}
                  {isAssistAgg ? (
                    <div className="space-y-2">
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          type="text"
                          maxLength={12}
                          value={assistAggOrderId}
                          onChange={(e) => setAssistAggOrderId(e.target.value)}
                          placeholder={
                            assistChannel === 'ZOMATO'
                              ? 'Zomato Order ID (Opt · Auto ZOM-01)'
                              : 'Swiggy Order ID (Opt · Auto SWG-01)'
                          }
                          className="min-h-[44px] px-3 rounded-xl bg-[#0E1013] border border-[#2B3038] font-mono text-xs text-white placeholder-[#6B7280] outline-none focus:border-[#E23744]"
                        />
                        <input
                          type="text"
                          inputMode="numeric"
                          maxLength={6}
                          value={assistRiderOtp}
                          onChange={(e) =>
                            setAssistRiderOtp(e.target.value.replace(/\D/g, '').slice(0, 6))
                          }
                          placeholder="Rider Pickup OTP (Opt)"
                          className="min-h-[44px] px-3 rounded-xl bg-[#0E1013] border border-[#2B3038] font-mono text-xs text-white placeholder-[#6B7280] outline-none focus:border-[#FC8019]"
                        />
                      </div>
                      <input
                        type="text"
                        value={assistName}
                        onChange={(e) => setAssistName(e.target.value)}
                        placeholder="Customer Name / Delivery Note (Optional)"
                        className="w-full min-h-[44px] px-3 rounded-xl bg-[#0E1013] border border-[#2B3038] text-xs text-white placeholder-[#6B7280] outline-none focus:border-[#0891B2]"
                      />
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <p className="text-xs font-semibold text-[#9CA3AF]">
                        {assistChannel === 'TAKEAWAY'
                          ? 'Takeaway Parcel Destination:'
                          : `Destination Bill on ${assistTableId}:`}
                      </p>
                      {loadingTableBills ? (
                        <p className="text-xs text-[#9CA3AF]">Checking open bills...</p>
                      ) : (
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => setTargetBillId('NEW')}
                            className={`min-h-[44px] px-3 rounded-xl text-xs font-semibold border ${
                              targetBillId === 'NEW'
                                ? assistChannel === 'TAKEAWAY'
                                  ? 'bg-[#7C3AED] border-[#7C3AED] text-white'
                                  : 'bg-[#EA580C] border-[#EA580C] text-white'
                                : 'bg-[#0E1013] border-[#2B3038] text-[#D1D5DB]'
                            }`}
                          >
                            {assistChannel === 'TAKEAWAY'
                              ? '+ New Parcel Token (Auto)'
                              : '+ Start New Bill'}
                          </button>
                          {tableOpenBills.map((b) => (
                            <button
                              key={b.bill_id}
                              type="button"
                              onClick={() => setTargetBillId(b.bill_id)}
                              className={`min-h-[44px] px-3 rounded-xl text-xs font-semibold border ${
                                targetBillId === b.bill_id
                                  ? assistChannel === 'TAKEAWAY'
                                    ? 'bg-[#7C3AED] border-[#7C3AED] text-white'
                                    : 'bg-[#EA580C] border-[#EA580C] text-white'
                                  : 'bg-[#0E1013] border-[#2B3038] text-[#D1D5DB]'
                              }`}
                            >
                              Add-On:{' '}
                              {b.token_number ? `PARCEL ${b.token_number} · ` : ''}
                              <span className="font-mono tabular-nums whitespace-nowrap">
                                {formatBillNumber(b)}
                              </span>{' '}
                              · {b.customer_name} ({formatINR(b.total)})
                            </button>
                          ))}
                        </div>
                      )}

                      {targetBillId === 'NEW' && (
                        <div className="grid grid-cols-2 gap-2 pt-1">
                          <input
                            type="text"
                            value={assistName}
                            onChange={(e) => setAssistName(e.target.value)}
                            placeholder={
                              assistChannel === 'TAKEAWAY'
                                ? 'Guest Name (Optional · Auto Token)'
                                : 'Guest Name (Walk-in Guest)'
                            }
                            className="min-h-[44px] px-3 rounded-xl bg-[#0E1013] border border-[#2B3038] text-xs text-white placeholder-[#6B7280] outline-none focus:border-[#0891B2]"
                          />
                          <input
                            type="tel"
                            value={assistPhone}
                            onChange={(e) =>
                              setAssistPhone(e.target.value.replace(/\D/g, '').slice(0, 10))
                            }
                            placeholder="Phone (Optional)"
                            className="min-h-[44px] px-3 rounded-xl bg-[#0E1013] border border-[#2B3038] font-mono text-xs text-white placeholder-[#6B7280] outline-none focus:border-[#0891B2]"
                          />
                        </div>
                      )}
                    </div>
                  )}

                  {/* Fast Search + Touch-Scrollable Category Pill Chips */}
                  <div className="space-y-2">
                    <div className="relative">
                      <Search className="w-4 h-4 text-[#9CA3AF] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="search"
                        value={assistSearch}
                        onChange={(e) => setAssistSearch(e.target.value)}
                        placeholder="Quick search dishes..."
                        className="w-full min-h-[44px] pl-9 pr-3 rounded-xl bg-[#0E1013] border border-[#2B3038] text-xs text-white placeholder-[#6B7280] outline-none focus:border-[#0891B2]"
                      />
                    </div>
                    <div
                      className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5"
                      role="tablist"
                      aria-label="Filter menu categories"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={assistCategory === 'ALL'}
                        onClick={() => setAssistCategory('ALL')}
                        className={`min-h-[44px] px-3.5 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 border transition-colors ${
                          assistCategory === 'ALL'
                            ? 'bg-[#EA580C] border-[#EA580C] text-white'
                            : 'bg-[#0E1013] border-[#2B3038] text-[#D1D5DB] hover:text-white'
                        }`}
                      >
                        All
                      </button>
                      {allCategories.map((c) => (
                        <button
                          key={c}
                          type="button"
                          role="tab"
                          aria-selected={assistCategory === c}
                          onClick={() => setAssistCategory(c)}
                          className={`min-h-[44px] px-3.5 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 border transition-colors ${
                            assistCategory === c
                              ? 'bg-[#EA580C] border-[#EA580C] text-white'
                              : 'bg-[#0E1013] border-[#2B3038] text-[#D1D5DB] hover:text-white'
                          }`}
                        >
                          {c}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Fast Touch Menu Grid */}
                <div className="flex-1 overflow-y-auto p-3 grid grid-cols-2 sm:grid-cols-3 gap-2 content-start">
                  {(() => {
                    const nowAssist = new Date();
                    return assistFilteredItems.map((item) => {
                      const pricing = getEffectiveItemPricing(
                        item,
                        categoryMap,
                        nowAssist
                      );
                      const channelPrice = resolveDishChannelPrice(
                        item,
                        assistChannel,
                        cafe.settings,
                        pricing.effectivePrice
                      );
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => quickAddAssist(item)}
                          className="min-h-[86px] p-3 rounded-xl bg-[#181B20] hover:bg-[#22272F] border border-[#2B3038] text-left flex flex-col justify-between transition-colors active:scale-[0.98]"
                        >
                          <div className="flex items-start justify-between gap-1.5">
                            <span className="text-xs font-semibold text-white line-clamp-2 leading-snug">
                              {item.name}
                            </span>
                            <DietaryMark dietary={item.dietary} dark />
                          </div>
                          <div className="mt-2 space-y-0.5">
                            <div className="flex items-center justify-between gap-1">
                              <div className="flex items-baseline gap-1.5 font-mono text-xs tabular-nums">
                                {!isAssistAgg && pricing.isDiscounted && (
                                  <span className="line-through text-[#9CA3AF] text-xs">
                                    {formatINR(pricing.originalPrice)}
                                  </span>
                                )}
                                <span className="font-bold text-amber-400">
                                  {formatINR(channelPrice)}
                                </span>
                              </div>
                              <span className="text-xs text-[#9CA3AF]">
                                {item.station === 'BARISTA' ? 'Bar' : 'Kit'}
                              </span>
                            </div>
                            {!isAssistAgg && pricing.isDiscounted && (
                              <span className="block text-xs font-bold text-emerald-400 truncate">
                                Happy Hour -{pricing.discountPercent}%
                              </span>
                            )}
                            {!pricing.isAvailable && pricing.scheduleWindowText && (
                              <span className="block text-xs text-amber-300/80 truncate">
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

              {/* Right 5 cols: Order Cart & Dispatch */}
              <div className="lg:col-span-5 flex flex-col bg-[#181B20] overflow-hidden">
                <div className="px-4 py-3 border-b border-[#2B3038] flex items-center justify-between">
                  <div className="flex items-center gap-2 text-sm font-bold text-white">
                    <ShoppingBag className="w-4 h-4 text-[#0891B2]" />
                    <span>Order Cart ({assistCart.reduce((s, c) => s + c.quantity, 0)})</span>
                  </div>
                  {assistCart.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setAssistCart([])}
                      className="min-h-[44px] px-2 text-xs text-rose-400 hover:underline"
                    >
                      Clear
                    </button>
                  )}
                </div>

                <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
                  {assistCart.length === 0 ? (
                    <p className="text-xs text-[#9CA3AF] text-center py-10">
                      Tap items on the left to build the table order.
                    </p>
                  ) : (
                    assistCart.map((ci) => (
                      <div
                        key={ci.cartKey}
                        className="p-3 rounded-xl bg-[#121519] border border-[#2B3038] flex items-start justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-white">{ci.menuItem.name}</p>
                          {ci.modifiers.length > 0 && (
                            <p className="text-xs text-[#9CA3AF] mt-0.5">
                              {ci.modifiers.map((m) => m.optionLabel).join(' · ')}
                            </p>
                          )}
                          {ci.note && (
                            <p className="text-xs text-amber-400 mt-0.5">Note: {ci.note}</p>
                          )}
                          <p className="font-mono text-xs text-amber-400 mt-1 tabular-nums">
                            {formatINR(ci.unitPrice * ci.quantity)}
                          </p>
                        </div>
                        <div className="flex items-center rounded-lg bg-[#1E2229] border border-[#2B3038] shrink-0">
                          <button
                            type="button"
                            onClick={() => updateAssistQty(ci.cartKey, -1)}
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
                            onClick={() => updateAssistQty(ci.cartKey, 1)}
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

                <div className="p-4 border-t border-[#2B3038] space-y-2.5 bg-[#14171C]">
                  {(assistChannel === 'TAKEAWAY' || isAssistAgg) && (
                    <div className="rounded-xl border border-purple-500/40 bg-purple-500/10 px-3 py-2 flex items-center justify-between gap-2 text-xs">
                      <div>
                        <span className="font-semibold text-white">
                          Parcel Packaging Charge
                        </span>
                        <span className="block text-xs text-[#9CA3AF] font-mono tabular-nums">
                          {isAssistAgg && !aggConfig.applyParcelCharge
                            ? 'Disabled for Aggregators'
                            : assistSelectedExistingBill?.parcel_charge_waived || assistWaiveParcel
                            ? 'Waived (₹0)'
                            : cafe.settings.parcelChargeMode === 'NONE'
                            ? 'Disabled in Settings'
                            : cafe.settings.parcelChargeMode === 'FLAT'
                            ? `Flat ₹${cafe.settings.parcelChargeAmount ?? 15}/bill`
                            : `₹${cafe.settings.parcelChargeAmount ?? 15} × item qty`}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-mono font-bold text-purple-300 tabular-nums">
                          {formatINR(assistParcelCharge)}
                        </span>
                        {(isAssistAgg || targetBillId === 'NEW') &&
                          cafe.settings.parcelChargeMode !== 'NONE' &&
                          (!isAssistAgg || aggConfig.applyParcelCharge) && (
                            <button
                              type="button"
                              onClick={() => setAssistWaiveParcel((w) => !w)}
                              className={`min-h-[44px] px-3 rounded-lg text-xs font-bold border ${
                                assistWaiveParcel
                                  ? 'bg-[#7C3AED] border-[#7C3AED] text-white'
                                  : 'bg-[#181B20] border-[#2B3038] text-[#D1D5DB]'
                              }`}
                            >
                              {assistWaiveParcel ? 'Waived ✓' : 'Waive'}
                            </button>
                          )}
                      </div>
                    </div>
                  )}

                  {isAssistAgg && (
                    <p className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] font-medium text-amber-200">
                      GST paid by Aggregator u/s 9(5) — ₹0 direct cafe GST
                    </p>
                  )}

                  <div className="flex justify-between text-sm font-bold text-white">
                    <span>
                      {isAssistAgg
                        ? 'Gross Order Total'
                        : assistTaxConfig.taxMode === 'NONE'
                        ? 'Est. Total'
                        : assistTaxConfig.taxMode === 'INCLUSIVE'
                        ? `Est. Total (incl. ${assistTaxConfig.gstRatePercent}% GST)`
                        : `Est. Total (+ ${assistTaxConfig.gstRatePercent}% GST)`}
                    </span>
                    <span className="font-mono tabular-nums">{formatINR(assistTotal)}</span>
                  </div>
                  <button
                    type="button"
                    disabled={assistCart.length === 0 || submittingAssist}
                    onClick={handleSubmitAssistedOrder}
                    className={`w-full min-h-[50px] rounded-xl disabled:opacity-40 text-white font-bold text-sm transition-transform active:scale-[0.98] ${
                      assistChannel === 'ZOMATO'
                        ? 'bg-[#E23744] hover:bg-[#C81E2B]'
                        : assistChannel === 'SWIGGY'
                        ? 'bg-[#FC8019] hover:bg-[#E06B08]'
                        : assistChannel === 'TAKEAWAY'
                        ? 'bg-[#7C3AED] hover:bg-[#6D28D9]'
                        : 'bg-[#0891B2] hover:bg-[#0E7490]'
                    }`}
                  >
                    {submittingAssist
                      ? 'Dispatching...'
                      : assistChannel === 'ZOMATO'
                      ? 'Punch Zomato Order & Send KOT'
                      : assistChannel === 'SWIGGY'
                      ? 'Punch Swiggy Order & Send KOT'
                      : assistChannel === 'TAKEAWAY'
                      ? targetBillId !== 'NEW'
                        ? 'Add to Parcel & Send KOT'
                        : 'Generate Parcel Token & Send KOT'
                      : 'Send to Kitchen & Bill'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {assistCustomItem && (() => {
        const pricing = getEffectiveItemPricing(
          assistCustomItem,
          categoryMap,
          new Date()
        );
        const channelBasePrice = resolveDishChannelPrice(
          assistCustomItem,
          assistChannel,
          cafe.settings,
          pricing.effectivePrice
        );
        return (
          <ItemCustomizerSheet
            item={assistCustomItem}
            effectiveBasePrice={channelBasePrice}
            promoLabel={isAssistAgg ? undefined : pricing.promoLabel}
            dark
            onClose={() => setAssistCustomItem(null)}
            onConfirm={addAssistCartItem}
          />
        );
      })()}
    </div>
  );
}

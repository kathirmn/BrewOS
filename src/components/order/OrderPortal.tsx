import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChefHat,
  Coffee,
  Minus,
  Package,
  PackageX,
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
  fetchOpenBillsForTableOnce,
  placeOrderAtomic,
  toggleMenuItemStock,
  updateKotStatus,
} from '../../services/db';
import { Bill, CartItem, KOT, MenuItem, OrderType, Station } from '../../types/brewos';
import {
  playOrderChime,
  unlockOrderAudio,
  useScreenWakeLock,
} from '../../utils/audioAndWakeLock';
import {
  calculateParcelCharge,
  formatAgingTimer,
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

const RECALL_STORAGE_KEY = 'brewos_kds_recall_v1';

interface RecalledKotMeta {
  kot_id: string;
  table_id: string;
  token_number?: string | null;
  order_type?: OrderType;
  customer_name: string;
  station: Station;
  itemCount: number;
  finishedAt: number;
}

export function OrderPortal() {
  const { cafe, openKots, newKotPulse } = usePortalData();

  // Keep tablet screen awake mid-shift
  useScreenWakeLock(true);

  const [stationFilter, setStationFilter] = useState<'ALL' | Station>('ALL');
  const [now, setNow] = useState(() => Date.now());

  // Audio Chime State
  const [audioUnlocked, setAudioUnlocked] = useState(false);
  const [muted, setMuted] = useState(false);

  // Recall Last 5 Finished KOTs (stored locally)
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

  // Assisted Table & Takeaway Ordering Drawer
  const [showAssistedDrawer, setShowAssistedDrawer] = useState(false);
  const [assistOrderType, setAssistOrderType] = useState<OrderType>('DINE_IN');
  const [assistTableId, setAssistTableId] = useState('T1');
  const [assistWaiveParcel, setAssistWaiveParcel] = useState(false);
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

  // Pure client-side 1s tick for KOT aging clocks (Rule 5: ZERO Firestore polling)
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Trigger synthesized chime ONLY when genuinely new KOTs arrive post-initial hydration
  useEffect(() => {
    if (newKotPulse.timestamp > 0 && audioUnlocked && !muted) {
      playOrderChime(false);
    }
  }, [newKotPulse, audioUnlocked, muted]);

  const handleEnableAudio = async () => {
    const ok = await unlockOrderAudio();
    if (ok) setAudioUnlocked(true);
  };

  const handleStartPreparing = async (kot: KOT) => {
    await updateKotStatus(kot.kot_id, 'PREPARING');
  };

  const handleMarkFinished = async (kot: KOT) => {
    await updateKotStatus(kot.kot_id, 'FINISHED', {
      station: kot.station,
      created_at: kot.created_at,
      status: kot.status,
    });
    const entry: RecalledKotMeta = {
      kot_id: kot.kot_id,
      table_id: kot.table_id,
      token_number: kot.token_number ?? null,
      order_type: kot.order_type,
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

  const openAssistedDrawer = () => {
    setAssistOrderType('DINE_IN');
    setAssistWaiveParcel(false);
    setShowAssistedDrawer(true);
    const defaultTable = cafe?.tables[0]?.id || 'T1';
    void loadTableBills(defaultTable);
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

  const quickAddAssist = (item: MenuItem) => {
    const pricing = getEffectiveItemPricing(item, categoryMap, new Date());
    if (item.modifierGroups.length > 0) {
      setAssistCustomItem(item);
      return;
    }
    addAssistCartItem({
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
      const isAddon = targetBillId !== 'NEW';
      await placeOrderAtomic({
        tableId: assistOrderType === 'TAKEAWAY' ? 'Takeaway' : assistTableId,
        customerName:
          assistName.trim() ||
          (assistOrderType === 'TAKEAWAY' ? '' : 'Walk-in Guest'),
        customerPhone: assistPhone.replace(/\D/g, ''),
        source: 'ORDER_PORTAL',
        cartItems: assistCart,
        existingBillId: isAddon ? targetBillId : null,
        orderType: assistOrderType,
        parcelChargeWaived: assistWaiveParcel,
        cafeSettings: cafe.settings,
      });
      setAssistCart([]);
      setAssistName('');
      setAssistPhone('');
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
    if (assistOrderType !== 'TAKEAWAY' || !cafe) return 0;
    const isWaived = assistSelectedExistingBill
      ? Boolean(assistSelectedExistingBill.parcel_charge_waived)
      : assistWaiveParcel;
    if (assistSelectedExistingBill && cafe.settings.parcelChargeMode === 'FLAT') {
      return 0;
    }
    return calculateParcelCharge(
      assistCart.map((c) => ({ quantity: c.quantity })),
      'TAKEAWAY',
      cafe.settings,
      isWaived
    );
  }, [assistOrderType, cafe, assistCart, assistWaiveParcel, assistSelectedExistingBill]);

  const assistTotal = useMemo(
    () => roundMoney((assistItemsSubtotal + assistParcelCharge) * 1.05),
    [assistItemsSubtotal, assistParcelCharge]
  );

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
              className="min-h-[40px] px-4 rounded-xl bg-white text-[#9A3412] font-bold text-xs whitespace-nowrap shrink-0"
            >
              Tap to Enable Order Chime
            </button>
          </div>
        </div>
      )}

      {/* KDS Top Command Bar */}
      <header className="sticky top-0 z-30 bg-[#14171C]/95 backdrop-blur-md border-b border-[#262B33]">
        <div className="max-w-7xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-4 flex-wrap">
            <div className="flex items-center gap-2">
              <span className="text-lg font-bold tracking-tight text-white whitespace-nowrap">
                BrewOS KDS
              </span>
              <span className="text-xs text-[#9CA3AF] font-mono tabular-nums">
                · {counts.all} Open
              </span>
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
                  className={`min-h-[38px] px-3.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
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
              onClick={openAssistedDrawer}
              className="min-h-[44px] px-4 rounded-xl bg-[#0891B2] hover:bg-[#0E7490] text-white text-xs font-bold flex items-center gap-2 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              <span>Take Table Order</span>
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
              onClick={openAssistedDrawer}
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
                      <div>
                        <div className="flex items-center gap-2.5 flex-wrap">
                          {isTakeawayOrder(kot) ? (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#7C3AED] text-white font-mono text-sm font-bold tracking-wide shadow-xs">
                              <Package className="w-3.5 h-3.5" />
                              <span>PARCEL {kot.token_number || ''}</span>
                            </span>
                          ) : (
                            <span className="font-display text-2xl font-bold text-white tracking-tight">
                              {kot.table_id}
                            </span>
                          )}
                          <span className="font-mono text-xs text-[#9CA3AF]">
                            {kot.kot_id}
                          </span>
                        </div>
                        <p className="text-xs text-[#D1D5DB] mt-1 truncate">
                          {kot.customer_name} ·{' '}
                          <span className="font-mono text-[#9CA3AF]">{kot.bill_id}</span>
                        </p>
                      </div>

                      {/* Aging Timer */}
                      <div
                        className={`px-2.5 py-1.5 rounded-xl border text-right shrink-0 ${timerClasses}`}
                      >
                        <span className="block font-mono text-sm font-bold tabular-nums leading-none">
                          {aging.label}
                        </span>
                        <span className="block text-[10px] font-semibold mt-0.5">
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
                        className={`inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-md ${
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
                        <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-[#EA580C] text-white">
                          ADD-ON
                        </span>
                      ) : (
                        <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-slate-800 text-slate-200 border border-slate-600">
                          NEW ORDER
                        </span>
                      )}

                      {kot.source !== 'QR' && (
                        <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-[#0891B2] text-white">
                          STAFF ORDER
                        </span>
                      )}

                      {kot.bill_paid_early && (
                        <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-[#16A34A] text-white">
                          PAID
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Ticket Line Items */}
                  <ul className="px-4 py-3.5 space-y-3 flex-1">
                    {kot.items.map((item) => (
                      <li key={item.uid} className="space-y-1">
                        <div className="flex items-start gap-2.5">
                          <span className="font-mono text-base font-bold text-amber-400 tabular-nums shrink-0 min-w-[26px]">
                            {item.quantity}×
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <DietaryMark dietary={item.dietary} dark />
                              <span className="text-[15px] font-semibold text-white leading-snug">
                                {item.name}
                              </span>
                            </div>
                            {item.modifiers.length > 0 && (
                              <p className="text-xs text-[#D1D5DB] mt-1">
                                {item.modifiers.map((m) => m.optionLabel).join(' · ')}
                              </p>
                            )}
                            {item.note && (
                              <p className="text-xs font-semibold text-amber-300 bg-amber-500/15 border border-amber-500/30 rounded-lg px-2.5 py-1.5 mt-1.5">
                                Note: {item.note}
                              </p>
                            )}
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>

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
                      {isTakeawayOrder(item)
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
                className="w-full min-h-[42px] px-3 rounded-xl bg-[#0E1013] border border-[#2B3038] text-xs text-white"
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
                    className={`min-h-[40px] px-3.5 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 transition-colors ${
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
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-white/10"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-hidden grid grid-cols-1 lg:grid-cols-12">
              {/* Left 7 cols: Table + Bill target + Menu Picker */}
              <div className="lg:col-span-7 flex flex-col overflow-hidden border-b lg:border-b-0 lg:border-r border-[#2B3038]">
                <div className="p-4 space-y-3 border-b border-[#2B3038] bg-[#181B20]">
                  {/* Segmented Dine-In | Takeaway / Parcel Toggle */}
                  <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#0E1013] border border-[#2B3038]">
                    <button
                      type="button"
                      onClick={() => {
                        setAssistOrderType('DINE_IN');
                        setAssistWaiveParcel(false);
                        const nextTable =
                          assistTableId === 'Takeaway'
                            ? cafe.tables[0]?.id || 'T1'
                            : assistTableId;
                        void loadTableBills(nextTable);
                      }}
                      className={`min-h-[40px] rounded-lg text-xs font-bold transition-colors ${
                        assistOrderType === 'DINE_IN'
                          ? 'bg-[#0891B2] text-white'
                          : 'text-[#9CA3AF] hover:text-white'
                      }`}
                    >
                      Dine-In Table
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAssistOrderType('TAKEAWAY');
                        setAssistWaiveParcel(false);
                        void loadTableBills('Takeaway');
                      }}
                      className={`min-h-[40px] rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
                        assistOrderType === 'TAKEAWAY'
                          ? 'bg-[#7C3AED] text-white'
                          : 'text-[#9CA3AF] hover:text-white'
                      }`}
                    >
                      <Package className="w-3.5 h-3.5" />
                      <span>Takeaway / Parcel</span>
                    </button>
                  </div>

                  {/* Table Selector (Dine-In Only) */}
                  {assistOrderType === 'DINE_IN' && (
                    <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
                      {cafe.tables.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => void loadTableBills(t.id)}
                          className={`min-h-[40px] px-3.5 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 border transition-colors ${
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

                  {/* Bill Target (Add-On to Existing OR Start New Bill / Token) */}
                  <div className="space-y-2">
                    <p className="text-xs font-semibold text-[#9CA3AF]">
                      {assistOrderType === 'TAKEAWAY'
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
                          className={`min-h-[38px] px-3 rounded-xl text-xs font-semibold border ${
                            targetBillId === 'NEW'
                              ? assistOrderType === 'TAKEAWAY'
                                ? 'bg-[#7C3AED] border-[#7C3AED] text-white'
                                : 'bg-[#EA580C] border-[#EA580C] text-white'
                              : 'bg-[#0E1013] border-[#2B3038] text-[#D1D5DB]'
                          }`}
                        >
                          {assistOrderType === 'TAKEAWAY'
                            ? '+ New Parcel Token (Auto)'
                            : '+ Start New Bill'}
                        </button>
                        {tableOpenBills.map((b) => (
                          <button
                            key={b.bill_id}
                            type="button"
                            onClick={() => setTargetBillId(b.bill_id)}
                            className={`min-h-[38px] px-3 rounded-xl text-xs font-semibold border ${
                              targetBillId === b.bill_id
                                ? assistOrderType === 'TAKEAWAY'
                                  ? 'bg-[#7C3AED] border-[#7C3AED] text-white'
                                  : 'bg-[#EA580C] border-[#EA580C] text-white'
                                : 'bg-[#0E1013] border-[#2B3038] text-[#D1D5DB]'
                            }`}
                          >
                            Add-On:{' '}
                            {b.token_number ? `${b.token_number} · ` : ''}
                            {b.customer_name} ({formatINR(b.total)})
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
                            assistOrderType === 'TAKEAWAY'
                              ? 'Guest Name (Optional · Auto Token)'
                              : 'Guest Name (Walk-in Guest)'
                          }
                          className="min-h-[42px] px-3 rounded-xl bg-[#0E1013] border border-[#2B3038] text-xs text-white placeholder-[#6B7280] outline-none focus:border-[#0891B2]"
                        />
                        <input
                          type="tel"
                          value={assistPhone}
                          onChange={(e) =>
                            setAssistPhone(e.target.value.replace(/\D/g, '').slice(0, 10))
                          }
                          placeholder="Phone (Optional)"
                          className="min-h-[42px] px-3 rounded-xl bg-[#0E1013] border border-[#2B3038] font-mono text-xs text-white placeholder-[#6B7280] outline-none focus:border-[#0891B2]"
                        />
                      </div>
                    )}
                  </div>

                  {/* Fast Search & Category Filter */}
                  <div className="flex gap-2">
                    <div className="relative flex-1">
                      <Search className="w-4 h-4 text-[#9CA3AF] absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="search"
                        value={assistSearch}
                        onChange={(e) => setAssistSearch(e.target.value)}
                        placeholder="Quick search dishes..."
                        className="w-full min-h-[42px] pl-9 pr-3 rounded-xl bg-[#0E1013] border border-[#2B3038] text-xs text-white placeholder-[#6B7280] outline-none focus:border-[#0891B2]"
                      />
                    </div>
                    <select
                      value={assistCategory}
                      onChange={(e) => setAssistCategory(e.target.value)}
                      aria-label="Filter menu category"
                      className="min-h-[42px] max-w-[160px] px-2.5 rounded-xl bg-[#0E1013] border border-[#2B3038] text-xs text-white"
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
                                {pricing.isDiscounted && (
                                  <span className="line-through text-[#9CA3AF] text-[10px]">
                                    {formatINR(pricing.originalPrice)}
                                  </span>
                                )}
                                <span className="font-bold text-amber-400">
                                  {formatINR(pricing.effectivePrice)}
                                </span>
                              </div>
                              <span className="text-[10px] text-[#9CA3AF]">
                                {item.station === 'BARISTA' ? 'Bar' : 'Kit'}
                              </span>
                            </div>
                            {pricing.isDiscounted && (
                              <span className="block text-[10px] font-bold text-emerald-400 truncate">
                                Happy Hour -{pricing.discountPercent}%
                              </span>
                            )}
                            {!pricing.isAvailable && pricing.scheduleWindowText && (
                              <span className="block text-[10px] text-amber-300/80 truncate">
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
                      className="text-xs text-rose-400 hover:underline"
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
                            <p className="text-[11px] text-[#9CA3AF] mt-0.5">
                              {ci.modifiers.map((m) => m.optionLabel).join(' · ')}
                            </p>
                          )}
                          {ci.note && (
                            <p className="text-[11px] text-amber-400 mt-0.5">Note: {ci.note}</p>
                          )}
                          <p className="font-mono text-xs text-amber-400 mt-1 tabular-nums">
                            {formatINR(ci.unitPrice * ci.quantity)}
                          </p>
                        </div>
                        <div className="flex items-center rounded-lg bg-[#1E2229] border border-[#2B3038] shrink-0">
                          <button
                            type="button"
                            onClick={() => updateAssistQty(ci.cartKey, -1)}
                            className="w-8 h-8 flex items-center justify-center"
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <span className="w-6 text-center font-mono text-xs font-bold tabular-nums">
                            {ci.quantity}
                          </span>
                          <button
                            type="button"
                            onClick={() => updateAssistQty(ci.cartKey, 1)}
                            className="w-8 h-8 flex items-center justify-center"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>

                <div className="p-4 border-t border-[#2B3038] space-y-2.5 bg-[#14171C]">
                  {assistOrderType === 'TAKEAWAY' && (
                    <div className="rounded-xl border border-purple-500/40 bg-purple-500/10 px-3 py-2 flex items-center justify-between gap-2 text-xs">
                      <div>
                        <span className="font-semibold text-white">
                          Parcel Packaging Charge
                        </span>
                        <span className="block text-[11px] text-[#9CA3AF] font-mono tabular-nums">
                          {assistSelectedExistingBill?.parcel_charge_waived || assistWaiveParcel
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
                        {targetBillId === 'NEW' &&
                          cafe.settings.parcelChargeMode !== 'NONE' && (
                            <button
                              type="button"
                              onClick={() => setAssistWaiveParcel((w) => !w)}
                              className={`min-h-[32px] px-2.5 rounded-lg text-[11px] font-bold border ${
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

                  <div className="flex justify-between text-sm font-bold text-white">
                    <span>Est. Total (incl. 5% GST)</span>
                    <span className="font-mono tabular-nums">{formatINR(assistTotal)}</span>
                  </div>
                  <button
                    type="button"
                    disabled={assistCart.length === 0 || submittingAssist}
                    onClick={handleSubmitAssistedOrder}
                    className={`w-full min-h-[50px] rounded-xl disabled:opacity-40 text-white font-bold text-sm transition-transform active:scale-[0.98] ${
                      assistOrderType === 'TAKEAWAY'
                        ? 'bg-[#7C3AED] hover:bg-[#6D28D9]'
                        : 'bg-[#0891B2] hover:bg-[#0E7490]'
                    }`}
                  >
                    {submittingAssist
                      ? 'Dispatching...'
                      : assistOrderType === 'TAKEAWAY'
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
        return (
          <ItemCustomizerSheet
            item={assistCustomItem}
            effectiveBasePrice={pricing.effectivePrice}
            promoLabel={pricing.promoLabel}
            dark
            onClose={() => setAssistCustomItem(null)}
            onConfirm={addAssistCartItem}
          />
        );
      })()}
    </div>
  );
}

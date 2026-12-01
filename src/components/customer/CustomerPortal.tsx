import React, { useEffect, useMemo, useState } from 'react';
import {
  BellRing,
  CheckCircle2,
  ChefHat,
  Coffee,
  Droplets,
  ListFilter,
  Minus,
  Plus,
  Receipt,
  Search,
  ShoppingBag,
  Smartphone,
  Sparkles,
  Utensils,
  X,
} from 'lucide-react';
import { usePortalData } from '../../context/PortalDataProvider';
import {
  createServiceRequest,
  getSavedTableBillId,
  placeOrderAtomic,
  recoverCustomerSession,
  setSavedTableBillId,
} from '../../services/db';
import {
  CartItem,
  MenuItem,
  ServiceRequestType,
} from '../../types/brewos';
import { formatINR, roundMoney } from '../../utils/billing';
import { DietaryMark, DishThumbnail } from '../shared/DietaryMark';
import { ItemCustomizerSheet } from '../shared/ItemCustomizerSheet';

interface CustomerPortalProps {
  tableId: string;
  onChangeTable?: (nextTableId: string) => void;
  showDemoControls: boolean;
}

type CustomerView = 'ENTRY' | 'MENU' | 'TRACKER';

export function CustomerPortal({
  tableId,
  onChangeTable,
  showDemoControls,
}: CustomerPortalProps) {
  const { cafe, myBill, myKots, setMyBillId, myBillId } = usePortalData();

  const [view, setView] = useState<CustomerView>('ENTRY');
  const [guestName, setGuestName] = useState('');
  const [guestPhone, setGuestPhone] = useState('');
  const [pinInput, setPinInput] = useState('');
  const [entryError, setEntryError] = useState('');
  const [recovering, setRecovering] = useState(true);

  // Menu & Filtering
  const [searchQuery, setSearchQuery] = useState('');
  const [vegOnly, setVegOnly] = useState(false);
  const [menuGroupFilter, setMenuGroupFilter] = useState<'ALL' | 'LATEST' | 'ARCHIVE'>('ALL');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [showCategoryDrawer, setShowCategoryDrawer] = useState(false);
  const [customizingItem, setCustomizingItem] = useState<MenuItem | null>(null);

  // Cart & Checkout
  const [cart, setCart] = useState<CartItem[]>([]);
  const [showCartSheet, setShowCartSheet] = useState(false);
  const [showUpiConfirm, setShowUpiConfirm] = useState(false);
  const [placingOrder, setPlacingOrder] = useState(false);
  const [orderError, setOrderError] = useState('');

  // Service Requests feedback
  const [serviceToast, setServiceToast] = useState<string | null>(null);
  const [sendingService, setSendingService] = useState<ServiceRequestType | null>(null);

  // Rule 6: On QR entry / table change, check localStorage brewos_bill_{tableId} via single getDoc
  useEffect(() => {
    let cancelled = false;
    setRecovering(true);
    setEntryError('');

    const runRecovery = async () => {
      const savedId = getSavedTableBillId(tableId);
      if (!savedId) {
        if (!cancelled) {
          setMyBillId(null);
          setView('ENTRY');
          setRecovering(false);
        }
        return;
      }

      const existing = await recoverCustomerSession(tableId);
      if (!cancelled) {
        if (existing) {
          setMyBillId(existing.bill_id);
          setGuestName(existing.customer_name);
          setGuestPhone(existing.customer_phone);
          setView('TRACKER');
        } else {
          setMyBillId(null);
          setView('ENTRY');
        }
        setRecovering(false);
      }
    };

    void runRecovery();
    return () => {
      cancelled = true;
    };
  }, [tableId, setMyBillId]);

  const handleEntrySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setEntryError('');
    const cleanName = guestName.trim();
    const cleanPhone = guestPhone.replace(/\D/g, '');

    if (cleanName.length < 2) {
      setEntryError('Please enter your name (at least 2 characters).');
      return;
    }
    if (cleanPhone.length !== 10) {
      setEntryError('Please enter a valid 10-digit mobile number.');
      return;
    }
    if (cafe?.settings.dailyPinEnabled) {
      if (pinInput.trim() !== cafe.settings.dailyPin) {
        setEntryError('Incorrect 4-digit Table PIN. Ask your server for today’s PIN.');
        return;
      }
    }

    setRecovering(true);
    try {
      // Targeted lookup on tableId + OPEN bills, matches phone client-side
      const matched = await recoverCustomerSession(tableId, cleanPhone);
      if (matched) {
        setMyBillId(matched.bill_id);
        setGuestName(matched.customer_name);
        setGuestPhone(matched.customer_phone);
        setView('TRACKER');
      } else {
        setMyBillId(null);
        setGuestName(cleanName);
        setGuestPhone(cleanPhone);
        setView('MENU');
      }
    } finally {
      setRecovering(false);
    }
  };

  const handleSimulateNewPhone = () => {
    setSavedTableBillId(tableId, null);
    setMyBillId(null);
    setGuestName('');
    setGuestPhone('');
    setPinInput('');
    setCart([]);
    setShowCartSheet(false);
    setView('ENTRY');
  };

  // Categories & Filtered Menu
  const menuItems = cafe?.menuItems ?? [];

  const categoriesWithCounts = useMemo(() => {
    const map = new Map<string, { name: string; count: number; group: 'LATEST' | 'ARCHIVE' }>();
    for (const item of menuItems) {
      if (vegOnly && item.dietary !== 'VEG') continue;
      if (menuGroupFilter !== 'ALL' && item.menuGroup !== menuGroupFilter) continue;
      const existing = map.get(item.category);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(item.category, {
          name: item.category,
          count: 1,
          group: item.menuGroup,
        });
      }
    }
    return Array.from(map.values());
  }, [menuItems, vegOnly, menuGroupFilter]);

  const filteredMenu = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return menuItems.filter((item) => {
      if (vegOnly && item.dietary !== 'VEG') return false;
      if (menuGroupFilter !== 'ALL' && item.menuGroup !== menuGroupFilter) return false;
      if (selectedCategory !== 'ALL' && item.category !== selectedCategory) return false;
      if (q) {
        return (
          item.name.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q) ||
          item.description.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [menuItems, vegOnly, menuGroupFilter, selectedCategory, searchQuery]);

  const groupedFilteredMenu = useMemo(() => {
    const map = new Map<string, MenuItem[]>();
    for (const item of filteredMenu) {
      const list = map.get(item.category) || [];
      list.push(item);
      map.set(item.category, list);
    }
    return Array.from(map.entries());
  }, [filteredMenu]);

  // Cart helpers
  const addToCart = (newCartItem: CartItem) => {
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.cartKey === newCartItem.cartKey);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = {
          ...next[idx],
          quantity: next[idx].quantity + newCartItem.quantity,
        };
        return next;
      }
      return [...prev, newCartItem];
    });
  };

  const quickAddItem = (item: MenuItem) => {
    const hasRequiredMods = item.modifierGroups.some((g) => g.required);
    if (hasRequiredMods || item.modifierGroups.length > 0) {
      setCustomizingItem(item);
      return;
    }
    addToCart({
      cartKey: `${item.id}____`,
      menuItem: item,
      quantity: 1,
      modifiers: [],
      unitPrice: item.price,
      effectiveDietary: item.dietary,
      note: '',
    });
  };

  const updateCartQty = (cartKey: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((c) =>
          c.cartKey === cartKey ? { ...c, quantity: c.quantity + delta } : c
        )
        .filter((c) => c.quantity > 0)
    );
  };

  const getItemCartCount = (itemId: string) =>
    cart
      .filter((c) => c.menuItem.id === itemId)
      .reduce((sum, c) => sum + c.quantity, 0);

  const cartSummary = useMemo(() => {
    const count = cart.reduce((sum, c) => sum + c.quantity, 0);
    const subtotal = roundMoney(
      cart.reduce((sum, c) => sum + c.unitPrice * c.quantity, 0)
    );
    const cgst = roundMoney(subtotal * 0.025);
    const sgst = roundMoney(subtotal * 0.025);
    const total = roundMoney(subtotal + cgst + sgst);
    return { count, subtotal, cgst, sgst, total };
  }, [cart]);

  // Upsell items ("Pairs well with")
  const upsellItems = useMemo(() => {
    const inCartIds = new Set(cart.map((c) => c.menuItem.id));
    const suggestedIds = new Set<string>();
    for (const c of cart) {
      c.menuItem.upsellIds?.forEach((id) => suggestedIds.add(id));
    }
    const defaults = [
      'starter_peri_fries',
      'mocktail_mint_mojito',
      'coffee_hazelnut_frappe',
      'rotti_butter_naan',
      'shake_oreo',
    ];
    defaults.forEach((id) => suggestedIds.add(id));

    return menuItems
      .filter((m) => m.inStock && suggestedIds.has(m.id) && !inCartIds.has(m.id))
      .slice(0, 4);
  }, [cart, menuItems]);

  const executeOrderPlacement = async (prepaidUpi: boolean) => {
    if (cart.length === 0 || !cafe) return;
    setPlacingOrder(true);
    setOrderError('');

    try {
      const existingOpenBillId =
        myBill && myBill.status === 'OPEN' ? myBill.bill_id : null;

      const { bill } = await placeOrderAtomic({
        tableId,
        customerName: guestName || 'Guest',
        customerPhone: guestPhone,
        source: 'QR',
        cartItems: cart,
        existingBillId: existingOpenBillId,
        prepaidUpi,
      });

      setSavedTableBillId(tableId, bill.bill_id);
      setMyBillId(bill.bill_id);
      setCart([]);
      setShowCartSheet(false);
      setShowUpiConfirm(false);
      setView('TRACKER');
    } catch {
      setOrderError('Could not place order. Please check your connection and try again.');
    } finally {
      setPlacingOrder(false);
    }
  };

  const handlePlaceOrderClick = () => {
    if (!cafe || cart.length === 0) return;
    const isAddon = Boolean(myBill && myBill.status === 'OPEN');
    if (cafe.settings.paymentMode === 'PREPAID_UPI_DEMO' && !isAddon) {
      setShowUpiConfirm(true);
    } else {
      void executeOrderPlacement(false);
    }
  };

  const handleServiceRequest = async (type: ServiceRequestType, label: string) => {
    setSendingService(type);
    try {
      await createServiceRequest({
        tableId,
        billId: myBillId,
        customerName: myBill?.customer_name || guestName || 'Guest',
        type,
      });
      setServiceToast(`${label} request sent to staff.`);
      window.setTimeout(() => setServiceToast(null), 3500);
    } finally {
      setSendingService(null);
    }
  };

  if (!cafe || recovering) {
    return (
      <div className="min-h-[80vh] flex items-center justify-center bg-[#F7F5F0] px-4">
        <div className="text-center space-y-2">
          <div className="w-8 h-8 rounded-full border-2 border-[#9A4D1A] border-t-transparent animate-spin mx-auto" />
          <p className="text-sm text-[#6E6359]">Loading menu for {tableId}...</p>
        </div>
      </div>
    );
  }

  // =========================================================================
  // VIEW 1: QR ENTRY & SMART RECONNECT
  // =========================================================================
  if (view === 'ENTRY') {
    return (
      <div className="min-h-[calc(100vh-48px)] bg-[#F7F5F0] flex flex-col justify-center items-center px-4 py-8">
        <div className="w-full max-w-md bg-white rounded-2xl border border-[#E7E2D8] p-6 sm:p-8 shadow-sm">
          <div className="flex items-center justify-between gap-3 pb-5 border-b border-[#EAE4D9]">
            <div>
              <p className="text-xs font-medium text-[#9A4D1A]">Table Ordering</p>
              <h1 className="text-2xl font-bold text-[#1C1613] mt-0.5">
                {cafe.settings.cafeName}
              </h1>
              <p className="text-xs text-[#6E6359] mt-1">{cafe.settings.tagline}</p>
            </div>
            <div className="px-3.5 py-2 rounded-xl bg-[#FAF3EC] border border-[#EBD8C3] text-center shrink-0">
              <span className="block text-[10px] font-medium text-[#9A4D1A]">
                Table
              </span>
              <span className="block font-mono text-lg font-bold text-[#1C1613] tabular-nums">
                {tableId}
              </span>
            </div>
          </div>

          {showDemoControls && onChangeTable && (
            <div className="mt-4 flex items-center justify-between gap-2 text-xs text-[#6E6359] bg-[#F7F5F0] px-3 py-2 rounded-xl">
              <span>Switch preview table:</span>
              <select
                value={tableId}
                onChange={(e) => onChangeTable(e.target.value)}
                aria-label="Select preview table"
                className="bg-white border border-[#E2DACD] rounded-lg px-2 py-1 font-mono text-xs text-[#1C1613]"
              >
                {cafe.tables.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.id} ({t.label})
                  </option>
                ))}
              </select>
            </div>
          )}

          <form onSubmit={handleEntrySubmit} className="mt-6 space-y-4">
            <div>
              <label
                htmlFor="guest-name"
                className="block text-sm font-medium text-[#1C1613] mb-1.5"
              >
                Your Name
              </label>
              <input
                id="guest-name"
                type="text"
                required
                value={guestName}
                onChange={(e) => setGuestName(e.target.value)}
                placeholder="e.g., Arjun Nair"
                className="w-full min-h-[48px] px-4 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-sm text-[#1C1613] placeholder-[#9B9084] focus:border-[#9A4D1A] focus:bg-white outline-none transition-colors"
              />
            </div>

            <div>
              <label
                htmlFor="guest-phone"
                className="block text-sm font-medium text-[#1C1613] mb-1.5"
              >
                10-Digit Mobile Number
              </label>
              <input
                id="guest-phone"
                type="tel"
                inputMode="numeric"
                maxLength={10}
                required
                value={guestPhone}
                onChange={(e) => setGuestPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                placeholder="98450 11223"
                className="w-full min-h-[48px] px-4 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-sm text-[#1C1613] placeholder-[#9B9084] focus:border-[#9A4D1A] focus:bg-white outline-none transition-colors tabular-nums"
              />
              <p className="text-[11px] text-[#6E6359] mt-1">
                Used to reconnect your open bill on {tableId} and send your receipt.
              </p>
            </div>

            {cafe.settings.dailyPinEnabled && (
              <div>
                <label
                  htmlFor="table-pin"
                  className="block text-sm font-medium text-[#1C1613] mb-1.5"
                >
                  4-Digit Daily Table PIN
                </label>
                <input
                  id="table-pin"
                  type="tel"
                  inputMode="numeric"
                  maxLength={4}
                  required
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="Enter table PIN"
                  className="w-full min-h-[48px] px-4 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-base tracking-[0.25em] text-[#1C1613] focus:border-[#9A4D1A] focus:bg-white outline-none tabular-nums"
                />
              </div>
            )}

            {entryError && (
              <p className="text-xs font-medium text-[#B91C1C] bg-rose-50 border border-rose-200 rounded-xl px-3 py-2.5">
                {entryError}
              </p>
            )}

            <button
              type="submit"
              className="w-full min-h-[50px] rounded-xl bg-[#1C1613] hover:bg-[#322721] text-white font-semibold text-sm transition-transform active:scale-[0.98]"
            >
              Browse Menu &amp; Order
            </button>
          </form>

          {showDemoControls && (
            <div className="mt-5 pt-4 border-t border-[#EAE4D9] text-xs text-[#6E6359] space-y-1.5">
              <p className="font-medium text-[#1C1613]">Multi-Phone Demo Tip</p>
              <p>
                Enter phone <span className="font-mono text-[#1C1613]">9845011223</span> on{' '}
                <span className="font-mono">T4</span> to reconnect Aarav’s open bill, or enter any
                other 10-digit number to open a separate bill on the same table.
              </p>
            </div>
          )}
        </div>
      </div>
    );
  }

  // =========================================================================
  // VIEW 2: POST-ORDER LIVE TRACKER
  // =========================================================================
  if (view === 'TRACKER' && myBill) {
    const isPaid = myBill.status === 'PAID';
    const activeItems = myBill.items.filter((i) => !i.voided);

    return (
      <div className="min-h-[calc(100vh-48px)] bg-[#F7F5F0] pb-28">
        {/* Compact Sticky Header */}
        <header className="sticky top-0 z-30 bg-[#F7F5F0]/95 backdrop-blur-md border-b border-[#E7E2D8]">
          <div className="max-w-3xl mx-auto px-4 h-14 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h1 className="text-base font-bold text-[#1C1613] truncate">
                {cafe.settings.cafeName}
              </h1>
              <p className="text-xs text-[#6E6359] truncate">
                Table {myBill.table_id} · {myBill.customer_name} ·{' '}
                <span className="font-mono">{myBill.bill_id}</span>
              </p>
            </div>
            {showDemoControls && (
              <button
                type="button"
                onClick={handleSimulateNewPhone}
                className="min-h-[40px] px-3 rounded-xl border border-[#D8D0C3] bg-white text-xs font-medium text-[#1C1613] hover:bg-[#F3EFE8] flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Smartphone className="w-3.5 h-3.5 text-[#9A4D1A]" />
                <span>New Phone</span>
              </button>
            )}
          </div>
        </header>

        <main className="max-w-3xl mx-auto px-4 py-5 space-y-5">
          {serviceToast && (
            <div className="bg-[#1C1613] text-white text-sm px-4 py-3 rounded-xl flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>{serviceToast}</span>
            </div>
          )}

          {/* Bill Status Banner */}
          <div className="bg-white rounded-2xl border border-[#E7E2D8] p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs font-medium text-[#6E6359]">
                  {isPaid ? 'Bill Settled' : 'Active Table Bill'}
                </p>
                <h2 className="text-xl font-bold text-[#1C1613] mt-0.5">
                  {isPaid
                    ? 'Thank you for dining with us!'
                    : 'Your kitchen & bar updates live'}
                </h2>
              </div>
              <div className="text-right">
                <span className="block text-xs text-[#6E6359]">
                  {isPaid ? `Paid via ${myBill.payment_method || 'UPI'}` : 'Current Total'}
                </span>
                <span className="font-mono text-2xl font-bold text-[#1C1613] tabular-nums">
                  {formatINR(myBill.total)}
                </span>
              </div>
            </div>

            {isPaid ? (
              <div className="mt-4 pt-4 border-t border-[#EAE4D9] flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={handleSimulateNewPhone}
                  className="min-h-[46px] px-5 rounded-xl bg-[#1C1613] text-white text-sm font-semibold"
                >
                  Start a New Order
                </button>
              </div>
            ) : (
              <div className="mt-4 pt-4 border-t border-[#EAE4D9] grid grid-cols-3 gap-2">
                <button
                  type="button"
                  disabled={sendingService !== null}
                  onClick={() => handleServiceRequest('WATER', 'Water')}
                  className="min-h-[46px] px-2.5 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] hover:bg-[#F3EFE8] text-xs font-medium text-[#1C1613] flex items-center justify-center gap-1.5"
                >
                  <Droplets className="w-4 h-4 text-[#0369A1] shrink-0" />
                  <span className="truncate">Need Water</span>
                </button>
                <button
                  type="button"
                  disabled={sendingService !== null}
                  onClick={() => handleServiceRequest('WAITER', 'Call Waiter')}
                  className="min-h-[46px] px-2.5 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] hover:bg-[#F3EFE8] text-xs font-medium text-[#1C1613] flex items-center justify-center gap-1.5"
                >
                  <BellRing className="w-4 h-4 text-[#9A4D1A] shrink-0" />
                  <span className="truncate">Call Waiter</span>
                </button>
                <button
                  type="button"
                  disabled={sendingService !== null}
                  onClick={() => handleServiceRequest('BILL', 'Ask for Bill')}
                  className="min-h-[46px] px-2.5 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] hover:bg-[#F3EFE8] text-xs font-medium text-[#1C1613] flex items-center justify-center gap-1.5"
                >
                  <Receipt className="w-4 h-4 text-[#15803D] shrink-0" />
                  <span className="truncate">Ask for Bill</span>
                </button>
              </div>
            )}
          </div>

          {/* Live KOT Batch Trackers */}
          <section className="space-y-3">
            <h3 className="text-base font-bold text-[#1C1613]">
              Live Kitchen &amp; Bar Progress
            </h3>
            {myKots.length === 0 ? (
              <div className="bg-white rounded-2xl border border-[#E7E2D8] p-5 text-sm text-[#6E6359]">
                Your order tickets will appear here once dispatched.
              </div>
            ) : (
              myKots.map((kot) => {
                const stepIdx =
                  kot.status === 'PENDING' ? 0 : kot.status === 'PREPARING' ? 1 : 2;
                const steps = ['Order Received', 'Preparing', 'Ready'];
                return (
                  <div
                    key={kot.kot_id}
                    className="bg-white rounded-2xl border border-[#E7E2D8] p-4 space-y-3.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        {kot.station === 'BARISTA' ? (
                          <Coffee className="w-4 h-4 text-[#9A4D1A] shrink-0" />
                        ) : (
                          <ChefHat className="w-4 h-4 text-[#1C1613] shrink-0" />
                        )}
                        <span className="text-sm font-semibold text-[#1C1613]">
                          {kot.station === 'BARISTA' ? 'Beverage Bar' : 'Hot Kitchen'}
                        </span>
                        <span className="text-xs text-[#6E6359] font-mono">
                          · {kot.kot_id}
                        </span>
                        {kot.is_addon && (
                          <span className="text-[11px] font-semibold text-[#C2410C] bg-orange-50 border border-orange-200 px-2 py-0.5 rounded-md">
                            Add-On
                          </span>
                        )}
                      </div>
                      <span
                        className={`text-xs font-semibold ${
                          stepIdx === 2
                            ? 'text-[#15803D]'
                            : stepIdx === 1
                            ? 'text-[#B45309]'
                            : 'text-[#6E6359]'
                        }`}
                      >
                        {steps[stepIdx]}
                      </span>
                    </div>

                    {/* 3-Step Progress Bar */}
                    <div className="grid grid-cols-3 gap-2">
                      {steps.map((label, idx) => {
                        const done = idx <= stepIdx;
                        return (
                          <div key={label} className="space-y-1">
                            <div
                              className={`h-1.5 rounded-full transition-colors ${
                                done
                                  ? stepIdx === 2
                                    ? 'bg-[#15803D]'
                                    : 'bg-[#9A4D1A]'
                                  : 'bg-[#E7E2D8]'
                              }`}
                            />
                            <span
                              className={`block text-[11px] ${
                                done
                                  ? 'font-semibold text-[#1C1613]'
                                  : 'text-[#8C8277]'
                              }`}
                            >
                              {label}
                            </span>
                          </div>
                        );
                      })}
                    </div>

                    {/* KOT Items */}
                    <ul className="pt-2 border-t border-[#F0EBE2] space-y-1.5">
                      {kot.items.map((item) => (
                        <li
                          key={item.uid}
                          className="flex items-start justify-between gap-2 text-sm"
                        >
                          <div className="flex items-start gap-2 min-w-0">
                            <DietaryMark dietary={item.dietary} />
                            <div className="min-w-0">
                              <p className="font-medium text-[#1C1613]">
                                <span className="font-mono tabular-nums mr-1">
                                  {item.quantity}×
                                </span>
                                {item.name}
                              </p>
                              {item.modifiers.length > 0 && (
                                <p className="text-xs text-[#6E6359]">
                                  {item.modifiers.map((m) => m.optionLabel).join(' · ')}
                                </p>
                              )}
                              {item.note && (
                                <p className="text-xs italic text-[#9A4D1A]">
                                  Note: {item.note}
                                </p>
                              )}
                            </div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })
            )}
          </section>

          {/* Bill Breakdown */}
          <section className="bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-3">
            <h3 className="text-base font-bold text-[#1C1613]">Bill Summary</h3>
            <div className="space-y-2 text-sm">
              {activeItems.map((item) => (
                <div key={item.uid} className="flex justify-between gap-3">
                  <span className="text-[#1C1613]">
                    <span className="font-mono tabular-nums mr-1.5 text-[#6E6359]">
                      {item.quantity}×
                    </span>
                    {item.name}
                  </span>
                  <span className="font-mono tabular-nums text-[#1C1613] shrink-0">
                    {formatINR(item.unit_price * item.quantity)}
                  </span>
                </div>
              ))}
            </div>
            <div className="pt-3 border-t border-[#EAE4D9] space-y-1.5 text-xs text-[#6E6359]">
              <div className="flex justify-between">
                <span>Subtotal</span>
                <span className="font-mono tabular-nums">{formatINR(myBill.subtotal)}</span>
              </div>
              {myBill.discount_amount > 0 && (
                <div className="flex justify-between text-[#15803D]">
                  <span>Discount</span>
                  <span className="font-mono tabular-nums">
                    -{formatINR(myBill.discount_amount)}
                  </span>
                </div>
              )}
              <div className="flex justify-between">
                <span>CGST (2.5%)</span>
                <span className="font-mono tabular-nums">{formatINR(myBill.cgst_amount)}</span>
              </div>
              <div className="flex justify-between">
                <span>SGST (2.5%)</span>
                <span className="font-mono tabular-nums">{formatINR(myBill.sgst_amount)}</span>
              </div>
              <div className="flex justify-between text-base font-bold text-[#1C1613] pt-2 border-t border-[#EAE4D9]">
                <span>Total</span>
                <span className="font-mono tabular-nums">{formatINR(myBill.total)}</span>
              </div>
            </div>
          </section>
        </main>

        {/* Sticky Add-On CTA */}
        {!isPaid && (
          <div className="fixed bottom-0 left-0 right-0 z-30 bg-[#F7F5F0]/95 backdrop-blur-md border-t border-[#E7E2D8] p-3">
            <div className="max-w-3xl mx-auto">
              <button
                type="button"
                onClick={() => setView('MENU')}
                className="w-full min-h-[50px] rounded-xl bg-[#9A4D1A] hover:bg-[#7F3D13] text-white font-semibold text-sm flex items-center justify-center gap-2 shadow-md transition-transform active:scale-[0.98]"
              >
                <Plus className="w-4 h-4" />
                <span>Order Add-Ons (Same Bill)</span>
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // VIEW 3: SWIGGY / ZOMATO STYLE 25-CATEGORY MENU
  // =========================================================================
  return (
    <div className="min-h-[calc(100vh-48px)] bg-[#F7F5F0] pb-24">
      {/* Compact Sticky Top Bar (<= 56px) */}
      <header className="sticky top-0 z-30 bg-[#F7F5F0]/95 backdrop-blur-md border-b border-[#E7E2D8]">
        <div className="max-w-5xl mx-auto px-4 h-14 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-base font-bold text-[#1C1613] truncate">
                {cafe.settings.cafeName}
              </h1>
              <span className="font-mono text-xs font-semibold text-[#9A4D1A] shrink-0">
                · {tableId}
              </span>
            </div>
            <p className="text-[11px] text-[#6E6359] truncate">
              {guestName}
              {myBill && myBill.status === 'OPEN'
                ? ` · Adding to ${myBill.bill_id}`
                : ' · Fresh Order'}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {myBill && (
              <button
                type="button"
                onClick={() => setView('TRACKER')}
                className="min-h-[40px] px-3 rounded-xl bg-[#1C1613] text-white text-xs font-semibold whitespace-nowrap"
              >
                Live Tracker
              </button>
            )}
            {showDemoControls && (
              <button
                type="button"
                onClick={handleSimulateNewPhone}
                title="Simulate a second customer scanning this same table QR"
                className="min-h-[40px] px-2.5 rounded-xl border border-[#D8D0C3] bg-white text-xs font-medium text-[#1C1613] hover:bg-[#F3EFE8] flex items-center gap-1.5 whitespace-nowrap"
              >
                <Smartphone className="w-3.5 h-3.5 text-[#9A4D1A]" />
                <span className="hidden sm:inline">Simulate New Phone</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Search, Dietary & Category Bar */}
      <div className="max-w-5xl mx-auto px-4 pt-4 space-y-3">
        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-[#6E6359] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search biriyani, shawarma, fried rice, shakes..."
              className="w-full min-h-[46px] pl-10 pr-4 rounded-xl bg-white border border-[#E7E2D8] text-sm text-[#1C1613] placeholder-[#8C8277] focus:border-[#9A4D1A] outline-none"
            />
          </div>

          <div className="flex items-center gap-2">
            {/* Veg-Only Toggle */}
            <button
              type="button"
              onClick={() => setVegOnly((v) => !v)}
              className={`min-h-[46px] px-3.5 rounded-xl border text-xs font-semibold flex items-center gap-2 whitespace-nowrap transition-colors ${
                vegOnly
                  ? 'bg-[#ECFDF5] border-[#15803D] text-[#15803D]'
                  : 'bg-white border-[#E7E2D8] text-[#1C1613]'
              }`}
            >
              <DietaryMark dietary="VEG" />
              <span>Veg Only</span>
            </button>

            {/* 25-Category Quick Jump Button */}
            <button
              type="button"
              onClick={() => setShowCategoryDrawer(true)}
              className="min-h-[46px] px-3.5 rounded-xl border border-[#1C1613] bg-[#1C1613] text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
            >
              <ListFilter className="w-3.5 h-3.5" />
              <span>Categories ({categoriesWithCounts.length})</span>
            </button>
          </div>
        </div>

        {/* Menu Group Segmented Switcher */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#EAE4D9]">
            {(
              [
                ['ALL', 'Full Menu'],
                ['LATEST', 'Latest Kitchen'],
                ['ARCHIVE', 'Tandoori, Juices & Shakes'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => {
                  setMenuGroupFilter(val);
                  setSelectedCategory('ALL');
                }}
                className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                  menuGroupFilter === val
                    ? 'bg-white text-[#1C1613] shadow-xs'
                    : 'text-[#6E6359] hover:text-[#1C1613]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <span className="text-xs text-[#6E6359] tabular-nums">
            Showing {filteredMenu.length} dishes
          </span>
        </div>

        {/* Horizontal Category Scroller */}
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
          <button
            type="button"
            onClick={() => setSelectedCategory('ALL')}
            className={`min-h-[40px] px-3.5 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 border transition-colors ${
              selectedCategory === 'ALL'
                ? 'bg-[#9A4D1A] border-[#9A4D1A] text-white'
                : 'bg-white border-[#E7E2D8] text-[#1C1613]'
            }`}
          >
            All Categories
          </button>
          {categoriesWithCounts.map((cat) => (
            <button
              key={cat.name}
              type="button"
              onClick={() => setSelectedCategory(cat.name)}
              className={`min-h-[40px] px-3.5 rounded-xl text-xs font-medium whitespace-nowrap shrink-0 border transition-colors ${
                selectedCategory === cat.name
                  ? 'bg-[#9A4D1A] border-[#9A4D1A] text-white font-semibold'
                  : 'bg-white border-[#E7E2D8] text-[#1C1613] hover:border-[#CFC7B9]'
              }`}
            >
              {cat.name}{' '}
              <span className="opacity-70 font-mono tabular-nums">({cat.count})</span>
            </button>
          ))}
        </div>
      </div>

      {/* Menu Grid Grouped by Category */}
      <main className="max-w-5xl mx-auto px-4 py-5 space-y-8">
        {groupedFilteredMenu.length === 0 ? (
          <div className="bg-white rounded-2xl border border-[#E7E2D8] p-10 text-center space-y-2">
            <Utensils className="w-7 h-7 text-[#8C8277] mx-auto" />
            <p className="text-base font-semibold text-[#1C1613]">No matching dishes found</p>
            <p className="text-xs text-[#6E6359]">
              Try clearing your search or turning off the Veg Only filter.
            </p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setVegOnly(false);
                setSelectedCategory('ALL');
                setMenuGroupFilter('ALL');
              }}
              className="mt-2 min-h-[42px] px-4 rounded-xl bg-[#1C1613] text-white text-xs font-semibold"
            >
              Reset Filters
            </button>
          </div>
        ) : (
          groupedFilteredMenu.map(([categoryName, items]) => (
            <section key={categoryName} className="space-y-3">
              <div className="flex items-baseline justify-between border-b border-[#E7E2D8] pb-2">
                <h2 className="text-lg font-bold text-[#1C1613]">{categoryName}</h2>
                <span className="text-xs text-[#6E6359] tabular-nums">
                  {items.length} {items.length === 1 ? 'item' : 'items'}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                {items.map((item) => {
                  const qtyInCart = getItemCartCount(item.id);
                  const hasMods = item.modifierGroups.length > 0;
                  const firstSimpleCartEntry = cart.find((c) => c.menuItem.id === item.id);

                  return (
                    <article
                      key={item.id}
                      className={`bg-white rounded-2xl border border-[#E7E2D8] p-3.5 flex items-start justify-between gap-3.5 transition-colors ${
                        !item.inStock ? 'opacity-65 bg-[#FAF8F4]' : ''
                      }`}
                    >
                      <div className="flex-1 min-w-0 flex flex-col justify-between">
                        <div>
                          <div className="flex items-center gap-2 text-xs text-[#6E6359]">
                            <DietaryMark dietary={item.dietary} />
                            <span>
                              {item.station === 'BARISTA' ? 'Beverage Bar' : 'Kitchen'}
                            </span>
                            {item.popular && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-semibold text-[#9A4D1A]">
                                  Bestseller
                                </span>
                              </>
                            )}
                          </div>

                          <h3 className="text-[15px] font-bold text-[#1C1613] mt-1 leading-snug">
                            {item.name}
                          </h3>

                          <p className="text-xs text-[#6E6359] mt-1 line-clamp-2 leading-relaxed">
                            {item.description}
                          </p>
                        </div>

                        <div className="mt-3 flex items-center gap-2">
                          <span className="font-mono text-sm font-bold text-[#1C1613] tabular-nums">
                            {formatINR(item.price)}
                          </span>
                          {hasMods && (
                            <span className="text-[11px] text-[#8C8277]">
                              · Customisable
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-col items-center gap-2 shrink-0">
                        <DishThumbnail
                          src={item.imageUrl}
                          alt={item.name}
                          outOfStock={!item.inStock}
                          className="w-24 h-20"
                        />

                        {!item.inStock ? (
                          <span className="min-h-[36px] w-24 flex items-center justify-center rounded-xl bg-[#EAE4D9] text-[11px] font-semibold text-[#6E6359]">
                            Out of Stock
                          </span>
                        ) : qtyInCart === 0 ? (
                          <button
                            type="button"
                            onClick={() => quickAddItem(item)}
                            className="min-h-[40px] w-24 rounded-xl border border-[#9A4D1A] bg-[#FAF3EC] hover:bg-[#9A4D1A] text-[#9A4D1A] hover:text-white font-bold text-xs transition-colors"
                          >
                            ADD
                          </button>
                        ) : (
                          <div className="min-h-[40px] w-24 rounded-xl bg-[#1C1613] text-white flex items-center justify-between px-1">
                            <button
                              type="button"
                              aria-label={`Remove one ${item.name}`}
                              onClick={() =>
                                firstSimpleCartEntry &&
                                updateCartQty(firstSimpleCartEntry.cartKey, -1)
                              }
                              className="w-8 h-9 flex items-center justify-center"
                            >
                              <Minus className="w-3.5 h-3.5" />
                            </button>
                            <span className="font-mono text-xs font-bold tabular-nums">
                              {qtyInCart}
                            </span>
                            <button
                              type="button"
                              aria-label={`Add one more ${item.name}`}
                              onClick={() =>
                                hasMods
                                  ? setCustomizingItem(item)
                                  : firstSimpleCartEntry &&
                                    updateCartQty(firstSimpleCartEntry.cartKey, 1)
                              }
                              className="w-8 h-9 flex items-center justify-center"
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          ))
        )}
      </main>

      {/* Compact Sticky Bottom Cart Bar (<= 15% mobile height) */}
      {cartSummary.count > 0 && (
        <div className="fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-md border-t border-[#E7E2D8] px-4 py-2.5 shadow-lg">
          <div className="max-w-5xl mx-auto">
            <button
              type="button"
              onClick={() => setShowCartSheet(true)}
              className="w-full min-h-[48px] px-4 rounded-xl bg-[#9A4D1A] hover:bg-[#7F3D13] text-white flex items-center justify-between gap-3 transition-transform active:scale-[0.99]"
            >
              <div className="flex items-center gap-2.5">
                <ShoppingBag className="w-4 h-4" />
                <span className="text-sm font-semibold tabular-nums">
                  {cartSummary.count} {cartSummary.count === 1 ? 'item' : 'items'}
                </span>
                <span className="text-white/70">·</span>
                <span className="font-mono text-sm font-bold tabular-nums">
                  {formatINR(cartSummary.total)}
                </span>
              </div>
              <span className="text-sm font-bold whitespace-nowrap">
                View Cart →
              </span>
            </button>
          </div>
        </div>
      )}

      {/* 25-Category Quick Jump Sheet */}
      {showCategoryDrawer && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50"
          role="dialog"
          aria-modal="true"
          aria-label="Browse all categories"
        >
          <div className="w-full sm:max-w-md max-h-[82vh] bg-white rounded-t-3xl sm:rounded-2xl border border-[#E7E2D8] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-[#EAE4D9]">
              <div>
                <h3 className="text-base font-bold text-[#1C1613]">Jump to Category</h3>
                <p className="text-xs text-[#6E6359]">
                  {categoriesWithCounts.length} categories · {menuItems.length} total items
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCategoryDrawer(false)}
                aria-label="Close categories"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-[#F3EFE8]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-[#F0EBE2] px-2 py-2">
              <button
                type="button"
                onClick={() => {
                  setSelectedCategory('ALL');
                  setShowCategoryDrawer(false);
                }}
                className={`w-full min-h-[46px] px-3.5 rounded-xl flex items-center justify-between text-sm ${
                  selectedCategory === 'ALL'
                    ? 'bg-[#FAF3EC] font-bold text-[#9A4D1A]'
                    : 'text-[#1C1613] hover:bg-[#F7F5F0]'
                }`}
              >
                <span>All Categories</span>
                <span className="font-mono text-xs tabular-nums">{filteredMenu.length}</span>
              </button>
              {categoriesWithCounts.map((cat) => (
                <button
                  key={cat.name}
                  type="button"
                  onClick={() => {
                    setSelectedCategory(cat.name);
                    setShowCategoryDrawer(false);
                  }}
                  className={`w-full min-h-[46px] px-3.5 rounded-xl flex items-center justify-between text-sm ${
                    selectedCategory === cat.name
                      ? 'bg-[#FAF3EC] font-bold text-[#9A4D1A]'
                      : 'text-[#1C1613] hover:bg-[#F7F5F0]'
                  }`}
                >
                  <span className="truncate">{cat.name}</span>
                  <span className="font-mono text-xs text-[#6E6359] tabular-nums">
                    {cat.count}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Customization Bottom Sheet */}
      {customizingItem && (
        <ItemCustomizerSheet
          item={customizingItem}
          onClose={() => setCustomizingItem(null)}
          onConfirm={addToCart}
        />
      )}

      {/* Cart & Checkout Bottom Sheet */}
      {showCartSheet && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55"
          role="dialog"
          aria-modal="true"
          aria-label="Order Cart and Checkout"
        >
          <div className="w-full sm:max-w-lg max-h-[90vh] bg-white rounded-t-3xl sm:rounded-2xl border border-[#E7E2D8] flex flex-col overflow-hidden">
            <div className="sm:hidden pt-3 pb-1 flex justify-center">
              <div className="w-10 h-1.5 rounded-full bg-[#D6CFC3]" />
            </div>

            <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#EAE4D9]">
              <div>
                <h3 className="text-lg font-bold text-[#1C1613]">
                  {myBill && myBill.status === 'OPEN'
                    ? 'Add-On Cart'
                    : `Your Order · ${tableId}`}
                </h3>
                <p className="text-xs text-[#6E6359]">
                  {cafe.settings.paymentMode === 'PREPAID_UPI_DEMO' &&
                  !(myBill && myBill.status === 'OPEN')
                    ? 'Prepaid UPI checkout enabled'
                    : 'Pay at Counter after your meal'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCartSheet(false)}
                aria-label="Close cart"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-[#F3EFE8]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
              {/* Cart Items */}
              <div className="divide-y divide-[#F0EBE2]">
                {cart.map((ci) => (
                  <div
                    key={ci.cartKey}
                    className="py-3 first:pt-0 flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <DietaryMark dietary={ci.effectiveDietary} />
                        <p className="text-sm font-semibold text-[#1C1613] truncate">
                          {ci.menuItem.name}
                        </p>
                      </div>
                      {ci.modifiers.length > 0 && (
                        <p className="text-xs text-[#6E6359] mt-0.5">
                          {ci.modifiers.map((m) => m.optionLabel).join(' · ')}
                        </p>
                      )}
                      {ci.note && (
                        <p className="text-xs italic text-[#9A4D1A] mt-0.5">
                          Note: {ci.note}
                        </p>
                      )}
                      <p className="font-mono text-xs font-semibold text-[#1C1613] mt-1 tabular-nums">
                        {formatINR(ci.unitPrice * ci.quantity)}
                      </p>
                    </div>

                    <div className="flex items-center rounded-xl border border-[#E2DACD] bg-[#FBF9F5] shrink-0">
                      <button
                        type="button"
                        onClick={() => updateCartQty(ci.cartKey, -1)}
                        aria-label="Decrease quantity"
                        className="min-h-[40px] min-w-[36px] flex items-center justify-center"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <span className="w-7 text-center font-mono text-xs font-bold tabular-nums">
                        {ci.quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => updateCartQty(ci.cartKey, 1)}
                        aria-label="Increase quantity"
                        className="min-h-[40px] min-w-[36px] flex items-center justify-center"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Pairs Well With Upsell Strip */}
              {upsellItems.length > 0 && (
                <div className="space-y-2.5 pt-2 border-t border-[#EAE4D9]">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#9A4D1A]">
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Pairs well with</span>
                  </div>
                  <div className="flex gap-2.5 overflow-x-auto no-scrollbar pb-1">
                    {upsellItems.map((up) => (
                      <div
                        key={up.id}
                        className="w-44 shrink-0 rounded-xl border border-[#E7E2D8] bg-[#FBF9F5] p-2.5 flex flex-col justify-between gap-2"
                      >
                        <div>
                          <div className="flex items-center gap-1.5">
                            <DietaryMark dietary={up.dietary} />
                            <p className="text-xs font-semibold text-[#1C1613] truncate">
                              {up.name}
                            </p>
                          </div>
                          <p className="font-mono text-xs text-[#6E6359] mt-1 tabular-nums">
                            {formatINR(up.price)}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => quickAddItem(up)}
                          className="min-h-[36px] w-full rounded-lg border border-[#9A4D1A] text-[#9A4D1A] hover:bg-[#9A4D1A] hover:text-white text-xs font-semibold transition-colors"
                        >
                          + Add
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Tax Calculation */}
              <div className="rounded-xl bg-[#F7F5F0] border border-[#EAE4D9] p-4 space-y-1.5 text-xs text-[#6E6359]">
                <div className="flex justify-between">
                  <span>Item Subtotal</span>
                  <span className="font-mono tabular-nums text-[#1C1613]">
                    {formatINR(cartSummary.subtotal)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>CGST (2.5%)</span>
                  <span className="font-mono tabular-nums">
                    {formatINR(cartSummary.cgst)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>SGST (2.5%)</span>
                  <span className="font-mono tabular-nums">
                    {formatINR(cartSummary.sgst)}
                  </span>
                </div>
                <div className="flex justify-between text-base font-bold text-[#1C1613] pt-2 border-t border-[#E2DACD]">
                  <span>To Pay</span>
                  <span className="font-mono tabular-nums">
                    {formatINR(cartSummary.total)}
                  </span>
                </div>
              </div>

              {orderError && (
                <p className="text-xs text-[#B91C1C] bg-rose-50 border border-rose-200 rounded-xl px-3 py-2.5">
                  {orderError}
                </p>
              )}
            </div>

            <div className="p-4 border-t border-[#EAE4D9] bg-white">
              {showUpiConfirm ? (
                <div className="space-y-3">
                  <div className="rounded-xl bg-[#FAF3EC] border border-[#EBD8C3] p-3.5 text-xs text-[#1C1613] space-y-1">
                    <p className="font-bold">Prepaid UPI Demo Confirmation</p>
                    <p className="text-[#6E6359]">
                      Confirm simulated UPI payment of{' '}
                      <span className="font-mono font-bold text-[#1C1613]">
                        {formatINR(cartSummary.total)}
                      </span>{' '}
                      to dispatch your order with a green PAID badge to the kitchen.
                    </p>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => setShowUpiConfirm(false)}
                      className="min-h-[48px] rounded-xl border border-[#D8D0C3] text-sm font-semibold text-[#1C1613]"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={placingOrder}
                      onClick={() => executeOrderPlacement(true)}
                      className="min-h-[48px] rounded-xl bg-[#15803D] hover:bg-[#166534] text-white text-sm font-semibold"
                    >
                      {placingOrder ? 'Confirming...' : 'Pay via UPI Demo'}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={placingOrder || cart.length === 0}
                  onClick={handlePlaceOrderClick}
                  className="w-full min-h-[50px] px-5 rounded-xl bg-[#1C1613] hover:bg-[#322721] disabled:opacity-50 text-white font-semibold text-sm flex items-center justify-between transition-transform active:scale-[0.99]"
                >
                  <span>
                    {placingOrder
                      ? 'Sending to Kitchen...'
                      : myBill && myBill.status === 'OPEN'
                      ? 'Send Add-On to Kitchen'
                      : cafe.settings.paymentMode === 'PREPAID_UPI_DEMO'
                      ? 'Proceed to Prepaid UPI'
                      : 'Place Order (Pay at Counter)'}
                  </span>
                  <span className="font-mono tabular-nums">
                    {formatINR(cartSummary.total)}
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

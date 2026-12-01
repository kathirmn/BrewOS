import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BellRing,
  BookOpen,
  CheckCircle2,
  ChefHat,
  ChevronDown,
  ChevronUp,
  Coffee,
  Droplets,
  Minus,
  Plus,
  Receipt,
  Search,
  ShoppingBag,
  Sparkles,
  User,
  Utensils,
  X,
} from 'lucide-react';
import { usePortalData } from '../../context/PortalDataProvider';
import {
  createServiceRequest,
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
import {
  clearCachedCart,
  getCachedCart,
  getCachedCustomerProfile,
  getTodayDateStamp,
  saveCachedCart,
  saveCachedCustomerProfile,
} from '../../utils/customerCache';
import { DietaryMark } from '../shared/DietaryMark';
import { ItemCustomizerSheet } from '../shared/ItemCustomizerSheet';

interface CustomerPortalProps {
  tableId: string;
  tableLockedByQr: boolean;
  onChangeTable?: (nextTableId: string) => void;
}

type CustomerView = 'ENTRY' | 'MENU' | 'TRACKER';

function slugifyCategory(name: string): string {
  return `cat-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
}

function CategoryPhotoBanner({
  name,
  count,
  imageUrl,
  collapsed,
  onToggle,
}: {
  name: string;
  count: number;
  imageUrl: string;
  collapsed: boolean;
  onToggle: () => void;
}) {
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <button
      type="button"
      onClick={onToggle}
      className="relative w-full h-24 sm:h-28 rounded-t-2xl overflow-hidden text-left group block focus-visible:outline-2 focus-visible:outline-[#9A4D1A]"
    >
      {!imgFailed && imageUrl ? (
        <img
          src={imageUrl}
          alt={name}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
        />
      ) : (
        <div className="w-full h-full bg-gradient-to-r from-[#2A1E19] to-[#4A352A]" />
      )}

      {/* Measured contrast scrim (>= 4.5:1 text legibility) */}
      <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/40 to-black/15" />

      <div className="absolute inset-x-0 bottom-0 px-4 py-3 flex items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg sm:text-xl font-bold text-white leading-tight truncate">
            {name}
          </h2>
          <p className="text-xs text-white/80 font-mono tabular-nums mt-0.5">
            {count} {count === 1 ? 'dish' : 'dishes'}
          </p>
        </div>
        <span className="w-8 h-8 rounded-full bg-black/40 backdrop-blur-xs border border-white/20 text-white flex items-center justify-center shrink-0">
          {collapsed ? (
            <ChevronDown className="w-4 h-4" />
          ) : (
            <ChevronUp className="w-4 h-4" />
          )}
        </span>
      </div>
    </button>
  );
}

export function CustomerPortal({
  tableId,
  tableLockedByQr,
  onChangeTable,
}: CustomerPortalProps) {
  const { cafe, myBill, myKots, setMyBillId, myBillId } = usePortalData();

  const [view, setView] = useState<CustomerView>('ENTRY');
  const [guestName, setGuestName] = useState('');
  const [guestPhone, setGuestPhone] = useState('');
  const [pinInput, setPinInput] = useState('');
  const [entryError, setEntryError] = useState('');
  const [booting, setBooting] = useState(true);

  // Quick Profile Edit & Table Switcher sheets
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [profileError, setProfileError] = useState('');
  const [showTablePicker, setShowTablePicker] = useState(false);

  // Menu & Filtering
  const [searchQuery, setSearchQuery] = useState('');
  const [vegOnly, setVegOnly] = useState(false);
  const [collapsedCategories, setCollapsedCategories] = useState<Record<string, boolean>>({});
  const [showMenuJumpSheet, setShowMenuJumpSheet] = useState(false);
  const [customizingItem, setCustomizingItem] = useState<MenuItem | null>(null);

  // Persistent Cart & Checkout
  const [cart, setCart] = useState<CartItem[]>(() => getCachedCart(tableId));
  const [showCartSheet, setShowCartSheet] = useState(false);
  const [showUpiConfirm, setShowUpiConfirm] = useState(false);
  const [placingOrder, setPlacingOrder] = useState(false);
  const [orderError, setOrderError] = useState('');

  // Service Requests feedback
  const [serviceToast, setServiceToast] = useState<string | null>(null);
  const [sendingService, setSendingService] = useState<ServiceRequestType | null>(null);

  const cafeReady = Boolean(cafe);
  const dailyPinEnabled = Boolean(cafe?.settings.dailyPinEnabled);
  const dailyPinCode = cafe?.settings.dailyPin || '';
  const cartHydratedTableRef = useRef<string>(tableId);

  // Keep per-table cart persisted in mobile localStorage across reloads
  useEffect(() => {
    if (cartHydratedTableRef.current !== tableId) {
      cartHydratedTableRef.current = tableId;
      setCart(getCachedCart(tableId));
      return;
    }
    saveCachedCart(tableId, cart);
  }, [cart, tableId]);

  // Smart Mobile Cache Boot & Post-Paid Recovery
  useEffect(() => {
    if (!cafeReady) return;
    let cancelled = false;
    setBooting(true);
    setEntryError('');

    const hydrateSession = async () => {
      const cachedProfile = getCachedCustomerProfile();
      const restoredCart = getCachedCart(tableId);
      if (!cancelled) {
        setCart(restoredCart);
        if (cachedProfile) {
          setGuestName(cachedProfile.name);
          setGuestPhone(cachedProfile.phone);
        }
      }

      // Check for an active OPEN bill on this table (1 getDoc first; phone match fallback)
      const activeBill = await recoverCustomerSession(tableId, cachedProfile?.phone);
      if (cancelled) return;

      if (activeBill && activeBill.status === 'OPEN') {
        setMyBillId(activeBill.bill_id);
        setGuestName(activeBill.customer_name);
        setGuestPhone(activeBill.customer_phone);
        if (!cachedProfile && activeBill.customer_phone.replace(/\D/g, '').length === 10) {
          saveCachedCustomerProfile({
            name: activeBill.customer_name,
            phone: activeBill.customer_phone,
          });
        }
        // Confirmed preference: active unpaid order reloads straight to Live Order Tracker
        setView('TRACKER');
        setBooting(false);
        return;
      }

      // No active open bill (first visit, reload before ordering, OR previous bill was marked PAID)
      setMyBillId(null);

      const pinSatisfied =
        !dailyPinEnabled ||
        (cachedProfile?.verifiedPin === dailyPinCode &&
          cachedProfile?.verifiedPinDate === getTodayDateStamp());

      if (cachedProfile && pinSatisfied) {
        // Returning guest (including after order was marked PAID) goes DIRECTLY to Menu!
        setView('MENU');
      } else {
        setView('ENTRY');
      }
      setBooting(false);
    };

    void hydrateSession();
    return () => {
      cancelled = true;
    };
  }, [cafeReady, tableId, dailyPinEnabled, dailyPinCode, setMyBillId]);

  // If the guest's active bill is marked PAID in real time, clear the stale table bill pointer
  // while keeping their cached Name & Phone intact for immediate repeat ordering.
  useEffect(() => {
    if (myBill && myBill.status === 'PAID') {
      setSavedTableBillId(tableId, null);
    }
  }, [myBill, tableId]);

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
    if (dailyPinEnabled && pinInput.trim() !== dailyPinCode) {
      setEntryError('Incorrect 4-digit Table PIN. Ask your server for today’s PIN.');
      return;
    }

    // Persist profile immediately in mobile localStorage so reloads never ask again
    saveCachedCustomerProfile({
      name: cleanName,
      phone: cleanPhone,
      verifiedPin: dailyPinEnabled ? pinInput.trim() : undefined,
      verifiedPinDate: dailyPinEnabled ? getTodayDateStamp() : undefined,
    });

    setBooting(true);
    try {
      const matched = await recoverCustomerSession(tableId, cleanPhone);
      if (matched && matched.status === 'OPEN') {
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
      setBooting(false);
    }
  };

  const handleSaveProfileEdit = (e: React.FormEvent) => {
    e.preventDefault();
    setProfileError('');
    const cleanName = editName.trim();
    const cleanPhone = editPhone.replace(/\D/g, '');
    if (cleanName.length < 2) {
      setProfileError('Enter a name with at least 2 characters.');
      return;
    }
    if (cleanPhone.length !== 10) {
      setProfileError('Enter a valid 10-digit mobile number.');
      return;
    }
    const prev = getCachedCustomerProfile();
    saveCachedCustomerProfile({
      name: cleanName,
      phone: cleanPhone,
      verifiedPin: prev?.verifiedPin,
      verifiedPinDate: prev?.verifiedPinDate,
    });
    setGuestName(cleanName);
    setGuestPhone(cleanPhone);
    setShowProfileModal(false);
  };

  const handleStartFreshOrderAfterPaid = () => {
    setSavedTableBillId(tableId, null);
    setMyBillId(null);
    setView('MENU');
  };

  // Menu Filtering & Grouping
  const menuItems = cafe?.menuItems ?? [];

  const filteredMenu = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return menuItems.filter((item) => {
      if (vegOnly && item.dietary !== 'VEG') return false;
      if (q) {
        return (
          item.name.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q) ||
          item.description.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [menuItems, vegOnly, searchQuery]);

  const groupedCategories = useMemo(() => {
    const map = new Map<
      string,
      { name: string; menuGroup: 'LATEST' | 'ARCHIVE'; imageUrl: string; items: MenuItem[] }
    >();
    for (const item of filteredMenu) {
      const existing = map.get(item.category);
      if (existing) {
        existing.items.push(item);
      } else {
        map.set(item.category, {
          name: item.category,
          menuGroup: item.menuGroup,
          imageUrl: item.imageUrl,
          items: [item],
        });
      }
    }
    return Array.from(map.values());
  }, [filteredMenu]);

  const jumpCategoriesLatest = useMemo(
    () => groupedCategories.filter((c) => c.menuGroup === 'LATEST'),
    [groupedCategories]
  );
  const jumpCategoriesArchive = useMemo(
    () => groupedCategories.filter((c) => c.menuGroup === 'ARCHIVE'),
    [groupedCategories]
  );

  const jumpToCategory = (categoryName: string) => {
    setCollapsedCategories((prev) => ({ ...prev, [categoryName]: false }));
    setShowMenuJumpSheet(false);
    window.requestAnimationFrame(() => {
      const el = document.getElementById(slugifyCategory(categoryName));
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  };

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
    if (item.modifierGroups.length > 0) {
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

      if (bill.status === 'OPEN') {
        setSavedTableBillId(tableId, bill.bill_id);
      } else {
        setSavedTableBillId(tableId, null);
      }
      setMyBillId(bill.bill_id);
      setCart([]);
      clearCachedCart(tableId);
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

  if (!cafe || booting) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F7F5F0] px-4">
        <div className="text-center space-y-2.5">
          <div className="w-8 h-8 rounded-full border-2 border-[#9A4D1A] border-t-transparent animate-spin mx-auto" />
          <p className="text-sm font-medium text-[#6E6359]">
            Loading menu for {tableId}...
          </p>
        </div>
      </div>
    );
  }

  // =========================================================================
  // VIEW 1: FIRST-TIME MOBILE WELCOME GATE (Saved permanently in mobile cache)
  // =========================================================================
  if (view === 'ENTRY') {
    const cachedExists = Boolean(getCachedCustomerProfile());
    return (
      <div className="min-h-screen bg-[#F7F5F0] flex flex-col justify-center items-center px-4 py-8">
        <div className="w-full max-w-md bg-white rounded-2xl border border-[#E7E2D8] p-6 sm:p-7 shadow-xs">
          <div className="flex items-start justify-between gap-3 pb-5 border-b border-[#EAE4D9]">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-[#9A4D1A]">
                {cachedExists ? 'Daily Table Verification' : 'Welcome'}
              </p>
              <h1 className="text-2xl font-bold text-[#1C1613] mt-0.5 leading-tight">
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

          <form onSubmit={handleEntrySubmit} className="mt-5 space-y-4">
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
                autoComplete="name"
                required
                value={guestName}
                onChange={(e) => setGuestName(e.target.value)}
                placeholder="Enter your name"
                className="w-full min-h-[48px] px-4 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-base text-[#1C1613] placeholder-[#9B9084] focus:border-[#9A4D1A] focus:bg-white outline-none transition-colors"
              />
            </div>

            <div>
              <label
                htmlFor="guest-phone"
                className="block text-sm font-medium text-[#1C1613] mb-1.5"
              >
                Mobile Number
              </label>
              <input
                id="guest-phone"
                type="tel"
                inputMode="numeric"
                autoComplete="tel-national"
                maxLength={10}
                required
                value={guestPhone}
                onChange={(e) =>
                  setGuestPhone(e.target.value.replace(/\D/g, '').slice(0, 10))
                }
                placeholder="10-digit mobile number"
                className="w-full min-h-[48px] px-4 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-base text-[#1C1613] placeholder-[#9B9084] focus:border-[#9A4D1A] focus:bg-white outline-none transition-colors tabular-nums"
              />
              <p className="text-[11px] text-[#6E6359] mt-1">
                Saved on your phone so you won’t be asked again on future visits.
              </p>
            </div>

            {dailyPinEnabled && (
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
                  onChange={(e) =>
                    setPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))
                  }
                  placeholder="Enter today’s PIN"
                  className="w-full min-h-[48px] px-4 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-base tracking-[0.25em] text-[#1C1613] focus:border-[#9A4D1A] focus:bg-white outline-none tabular-nums"
                />
              </div>
            )}

            {entryError && (
              <p className="text-xs font-medium text-[#B91C1C] bg-rose-50 border border-rose-200 rounded-xl px-3.5 py-2.5">
                {entryError}
              </p>
            )}

            <button
              type="submit"
              className="w-full min-h-[50px] rounded-xl bg-[#1C1613] hover:bg-[#322721] text-white font-semibold text-sm transition-transform active:scale-[0.98]"
            >
              Continue to Menu
            </button>
          </form>
        </div>
      </div>
    );
  }

  // =========================================================================
  // VIEW 2: LIVE ORDER TRACKER (Resumes here automatically on reload if OPEN)
  // =========================================================================
  if (view === 'TRACKER' && myBill) {
    const isPaid = myBill.status === 'PAID';
    const activeItems = myBill.items.filter((i) => !i.voided);

    return (
      <div className="min-h-screen bg-[#F7F5F0] pb-24">
        <header className="sticky top-0 z-30 bg-[#F7F5F0]/95 backdrop-blur-md border-b border-[#E7E2D8]">
          <div className="max-w-3xl mx-auto px-4 h-[52px] flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h1 className="text-sm font-bold text-[#1C1613] truncate">
                {cafe.settings.cafeName}
              </h1>
              <p className="text-[11px] text-[#6E6359] truncate">
                Table {myBill.table_id} · {myBill.customer_name} ·{' '}
                <span className="font-mono">{myBill.bill_id}</span>
              </p>
            </div>
            {!isPaid && (
              <button
                type="button"
                onClick={() => setView('MENU')}
                className="min-h-[38px] px-3 rounded-xl bg-[#FAF3EC] border border-[#EBD8C3] text-xs font-semibold text-[#9A4D1A] whitespace-nowrap shrink-0"
              >
                View Menu
              </button>
            )}
          </div>
        </header>

        <main className="max-w-3xl mx-auto px-4 py-4 space-y-4">
          {serviceToast && (
            <div className="bg-[#1C1613] text-white text-xs font-medium px-4 py-3 rounded-xl flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>{serviceToast}</span>
            </div>
          )}

          {/* Status Summary Card */}
          <div className="bg-white rounded-2xl border border-[#E7E2D8] p-4 sm:p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-medium text-[#6E6359]">
                  {isPaid ? 'Payment Complete' : 'Active Table Bill'}
                </p>
                <h2 className="text-lg sm:text-xl font-bold text-[#1C1613] mt-0.5">
                  {isPaid
                    ? 'Thank you for dining with us!'
                    : 'Your order is in progress'}
                </h2>
              </div>
              <div className="text-right shrink-0">
                <span className="block text-[11px] text-[#6E6359]">
                  {isPaid ? `Paid · ${myBill.payment_method || 'UPI'}` : 'Bill Total'}
                </span>
                <span className="font-mono text-xl font-bold text-[#1C1613] tabular-nums">
                  {formatINR(myBill.total)}
                </span>
              </div>
            </div>

            {isPaid ? (
              <div className="mt-4 pt-4 border-t border-[#EAE4D9]">
                <button
                  type="button"
                  onClick={handleStartFreshOrderAfterPaid}
                  className="w-full min-h-[48px] rounded-xl bg-[#1C1613] hover:bg-[#322721] text-white text-sm font-semibold"
                >
                  Order Again (Open Menu)
                </button>
              </div>
            ) : (
              <div className="mt-4 pt-4 border-t border-[#EAE4D9] grid grid-cols-3 gap-2">
                <button
                  type="button"
                  disabled={sendingService !== null}
                  onClick={() => handleServiceRequest('WATER', 'Water')}
                  className="min-h-[44px] px-2 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] active:bg-[#F3EFE8] text-xs font-medium text-[#1C1613] flex items-center justify-center gap-1.5"
                >
                  <Droplets className="w-3.5 h-3.5 text-[#0369A1] shrink-0" />
                  <span className="truncate">Water</span>
                </button>
                <button
                  type="button"
                  disabled={sendingService !== null}
                  onClick={() => handleServiceRequest('WAITER', 'Call Waiter')}
                  className="min-h-[44px] px-2 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] active:bg-[#F3EFE8] text-xs font-medium text-[#1C1613] flex items-center justify-center gap-1.5"
                >
                  <BellRing className="w-3.5 h-3.5 text-[#9A4D1A] shrink-0" />
                  <span className="truncate">Waiter</span>
                </button>
                <button
                  type="button"
                  disabled={sendingService !== null}
                  onClick={() => handleServiceRequest('BILL', 'Ask for Bill')}
                  className="min-h-[44px] px-2 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] active:bg-[#F3EFE8] text-xs font-medium text-[#1C1613] flex items-center justify-center gap-1.5"
                >
                  <Receipt className="w-3.5 h-3.5 text-[#15803D] shrink-0" />
                  <span className="truncate">Bill</span>
                </button>
              </div>
            )}
          </div>

          {/* Live KOT Progress */}
          <section className="space-y-3">
            <h3 className="text-sm font-bold text-[#1C1613]">
              Kitchen &amp; Bar Status
            </h3>
            {myKots.map((kot) => {
              const stepIdx =
                kot.status === 'PENDING' ? 0 : kot.status === 'PREPARING' ? 1 : 2;
              const steps = ['Received', 'Preparing', 'Ready'];
              return (
                <div
                  key={kot.kot_id}
                  className="bg-white rounded-2xl border border-[#E7E2D8] p-4 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      {kot.station === 'BARISTA' ? (
                        <Coffee className="w-4 h-4 text-[#9A4D1A] shrink-0" />
                      ) : (
                        <ChefHat className="w-4 h-4 text-[#1C1613] shrink-0" />
                      )}
                      <span className="text-sm font-semibold text-[#1C1613]">
                        {kot.station === 'BARISTA' ? 'Beverage Bar' : 'Kitchen'}
                      </span>
                      <span className="text-xs text-[#6E6359] font-mono">
                        · {kot.kot_id}
                      </span>
                      {kot.is_addon && (
                        <span className="text-[11px] font-semibold text-[#C2410C]">
                          · Add-On
                        </span>
                      )}
                    </div>
                    <span
                      className={`text-xs font-bold ${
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

                  <div className="grid grid-cols-3 gap-2">
                    {steps.map((label, idx) => {
                      const done = idx <= stepIdx;
                      return (
                        <div key={label} className="space-y-1">
                          <div
                            className={`h-1.5 rounded-full ${
                              done
                                ? stepIdx === 2
                                  ? 'bg-[#15803D]'
                                  : 'bg-[#9A4D1A]'
                                : 'bg-[#EAE4D9]'
                            }`}
                          />
                          <span
                            className={`block text-[11px] ${
                              done ? 'font-semibold text-[#1C1613]' : 'text-[#8C8277]'
                            }`}
                          >
                            {label}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  <ul className="pt-2 border-t border-[#F0EBE2] space-y-1.5">
                    {kot.items.map((item) => (
                      <li key={item.uid} className="flex items-start gap-2 text-sm">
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
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </section>

          {/* Bill Breakdown */}
          <section className="bg-white rounded-2xl border border-[#E7E2D8] p-4 space-y-2.5">
            <h3 className="text-sm font-bold text-[#1C1613]">Bill Details</h3>
            <div className="space-y-1.5 text-sm">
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
            <div className="pt-2.5 border-t border-[#EAE4D9] space-y-1 text-xs text-[#6E6359]">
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

        {/* Sticky 1-Tap Order Add-Ons CTA */}
        {!isPaid && (
          <div className="fixed bottom-0 left-0 right-0 z-30 bg-[#F7F5F0]/95 backdrop-blur-md border-t border-[#E7E2D8] p-3">
            <div className="max-w-3xl mx-auto">
              <button
                type="button"
                onClick={() => setView('MENU')}
                className="w-full min-h-[48px] rounded-xl bg-[#9A4D1A] hover:bg-[#7F3D13] text-white font-semibold text-sm flex items-center justify-center gap-2 shadow-md transition-transform active:scale-[0.98]"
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
  // VIEW 3: MOBILE-OPTIMIZED MENU (Category Photo Banners + Compact Rows + Menu FAB)
  // =========================================================================
  const hasOpenBill = Boolean(myBill && myBill.status === 'OPEN');

  return (
    <div className="min-h-screen bg-[#F7F5F0] pb-28">
      {/* Row 1: Slim Sticky Top Header (52px) */}
      <header className="sticky top-0 z-30 bg-[#F7F5F0]/95 backdrop-blur-md border-b border-[#E7E2D8]">
        <div className="max-w-4xl mx-auto px-3.5 h-[52px] flex items-center justify-between gap-2">
          <div className="min-w-0 flex items-center gap-2">
            <h1 className="text-sm sm:text-base font-bold text-[#1C1613] truncate">
              {cafe.settings.cafeName}
            </h1>
            {!tableLockedByQr && onChangeTable && !hasOpenBill ? (
              <button
                type="button"
                onClick={() => setShowTablePicker(true)}
                className="min-h-[30px] px-2 rounded-lg bg-[#FAF3EC] border border-[#EBD8C3] font-mono text-xs font-bold text-[#9A4D1A] shrink-0"
              >
                {tableId} ▾
              </button>
            ) : (
              <span className="font-mono text-xs font-bold text-[#9A4D1A] shrink-0">
                · {tableId}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {hasOpenBill && (
              <button
                type="button"
                onClick={() => setView('TRACKER')}
                className="min-h-[36px] px-3 rounded-xl bg-[#1C1613] text-white text-xs font-semibold whitespace-nowrap"
              >
                Live Order
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setEditName(guestName);
                setEditPhone(guestPhone);
                setProfileError('');
                setShowProfileModal(true);
              }}
              aria-label="Edit guest details"
              className="min-h-[36px] px-2.5 rounded-xl border border-[#E2DACD] bg-white text-xs font-medium text-[#1C1613] flex items-center gap-1.5 max-w-[120px]"
            >
              <User className="w-3.5 h-3.5 text-[#9A4D1A] shrink-0" />
              <span className="truncate">{guestName.split(' ')[0] || 'Guest'}</span>
            </button>
          </div>
        </div>

        {/* Row 2: Single Streamlined Search + Veg Filter Bar */}
        <div className="max-w-4xl mx-auto px-3.5 pb-2.5 pt-1 flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-[#6E6359] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search dishes, biriyani, shakes..."
              className="w-full min-h-[42px] pl-9 pr-3 rounded-xl bg-white border border-[#E2DACD] text-sm text-[#1C1613] placeholder-[#8C8277] focus:border-[#9A4D1A] outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => setVegOnly((v) => !v)}
            className={`min-h-[42px] px-3 rounded-xl border text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
              vegOnly
                ? 'bg-[#ECFDF5] border-[#15803D] text-[#15803D]'
                : 'bg-white border-[#E2DACD] text-[#1C1613]'
            }`}
          >
            <DietaryMark dietary="VEG" />
            <span>Veg</span>
          </button>
        </div>
      </header>

      {/* Active Open Bill Slim Reminder (when adding on) */}
      {hasOpenBill && myBill && (
        <div className="max-w-4xl mx-auto px-3.5 pt-3">
          <div className="rounded-xl bg-[#FAF3EC] border border-[#EBD8C3] px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
            <span className="text-[#1C1613] truncate">
              Ordering add-ons for bill <strong className="font-mono">{myBill.bill_id}</strong>
            </span>
            <button
              type="button"
              onClick={() => setView('TRACKER')}
              className="font-bold text-[#9A4D1A] whitespace-nowrap shrink-0"
            >
              Track Order →
            </button>
          </div>
        </div>
      )}

      {/* Main Category Photo Banners + Compact Dish Rows */}
      <main className="max-w-4xl mx-auto px-3.5 py-4 space-y-5">
        {groupedCategories.length === 0 ? (
          <div className="bg-white rounded-2xl border border-[#E7E2D8] p-8 text-center space-y-2.5">
            <Utensils className="w-7 h-7 text-[#8C8277] mx-auto" />
            <p className="text-base font-bold text-[#1C1613]">No matching dishes</p>
            <p className="text-xs text-[#6E6359]">
              Try a different keyword or turn off the Veg filter.
            </p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setVegOnly(false);
              }}
              className="mt-1 min-h-[42px] px-4 rounded-xl bg-[#1C1613] text-white text-xs font-semibold"
            >
              Show Full Menu
            </button>
          </div>
        ) : (
          groupedCategories.map((cat) => {
            const isCollapsed = Boolean(collapsedCategories[cat.name]) && !searchQuery.trim();
            return (
              <section
                key={cat.name}
                id={slugifyCategory(cat.name)}
                className="scroll-mt-[112px] bg-white rounded-2xl border border-[#E7E2D8] overflow-hidden"
              >
                <CategoryPhotoBanner
                  name={cat.name}
                  count={cat.items.length}
                  imageUrl={cat.imageUrl}
                  collapsed={isCollapsed}
                  onToggle={() =>
                    setCollapsedCategories((prev) => ({
                      ...prev,
                      [cat.name]: !prev[cat.name],
                    }))
                  }
                />

                {!isCollapsed && (
                  <div className="divide-y divide-[#F0EBE2] md:grid md:grid-cols-2 md:divide-y-0">
                    {cat.items.map((item, idx) => {
                      const qtyInCart = getItemCartCount(item.id);
                      const hasMods = item.modifierGroups.length > 0;
                      const firstEntry = cart.find((c) => c.menuItem.id === item.id);

                      return (
                        <article
                          key={item.id}
                          className={`px-3.5 py-3 flex items-center justify-between gap-3 md:border-b md:border-[#F0EBE2] ${
                            idx % 2 === 0 ? 'md:border-r md:border-[#F0EBE2]' : ''
                          } ${!item.inStock ? 'opacity-55 bg-[#FAF8F4]' : ''}`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <DietaryMark dietary={item.dietary} />
                              <h3 className="text-[15px] font-semibold text-[#1C1613] leading-snug truncate">
                                {item.name}
                              </h3>
                              {item.popular && (
                                <span className="text-[11px] font-semibold text-[#9A4D1A] shrink-0">
                                  · Popular
                                </span>
                              )}
                            </div>

                            <p className="text-xs text-[#6E6359] mt-0.5 line-clamp-1">
                              {item.description}
                            </p>

                            <div className="mt-1.5 flex items-center gap-1.5">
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

                          <div className="shrink-0">
                            {!item.inStock ? (
                              <span className="min-h-[38px] w-[88px] inline-flex items-center justify-center rounded-xl bg-[#EAE4D9] text-[11px] font-semibold text-[#6E6359]">
                                Sold Out
                              </span>
                            ) : qtyInCart === 0 ? (
                              <button
                                type="button"
                                onClick={() => quickAddItem(item)}
                                className="min-h-[42px] w-[88px] rounded-xl border border-[#9A4D1A] bg-[#FAF3EC] active:bg-[#9A4D1A] hover:bg-[#9A4D1A] text-[#9A4D1A] hover:text-white active:text-white font-bold text-xs transition-colors"
                              >
                                ADD
                              </button>
                            ) : (
                              <div className="min-h-[42px] w-[88px] rounded-xl bg-[#1C1613] text-white flex items-center justify-between px-1">
                                <button
                                  type="button"
                                  aria-label={`Remove one ${item.name}`}
                                  onClick={() =>
                                    firstEntry && updateCartQty(firstEntry.cartKey, -1)
                                  }
                                  className="w-7 h-9 flex items-center justify-center"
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
                                      : firstEntry &&
                                        updateCartQty(firstEntry.cartKey, 1)
                                  }
                                  className="w-7 h-9 flex items-center justify-center"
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
                )}
              </section>
            );
          })
        )}
      </main>

      {/* Floating Bottom-Right "Menu" Quick-Jump Button (Swiggy/Zomato Signature) */}
      <button
        type="button"
        onClick={() => setShowMenuJumpSheet(true)}
        style={{ bottom: cartSummary.count > 0 ? '82px' : '20px' }}
        className="fixed right-4 z-30 min-h-[48px] px-4 rounded-full bg-[#1C1613] hover:bg-[#322721] text-white shadow-xl flex items-center gap-2 text-xs font-bold tracking-wide transition-transform active:scale-95"
      >
        <BookOpen className="w-4 h-4 text-[#F3B079]" />
        <span>Menu</span>
      </button>

      {/* Compact Sticky Bottom Cart Bar (<= 15% mobile height) */}
      {cartSummary.count > 0 && (
        <div className="fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-md border-t border-[#E7E2D8] px-3.5 py-2.5 shadow-lg">
          <div className="max-w-4xl mx-auto">
            <button
              type="button"
              onClick={() => setShowCartSheet(true)}
              className="w-full min-h-[48px] px-4 rounded-xl bg-[#9A4D1A] hover:bg-[#7F3D13] text-white flex items-center justify-between gap-3 transition-transform active:scale-[0.99]"
            >
              <div className="flex items-center gap-2">
                <ShoppingBag className="w-4 h-4" />
                <span className="text-sm font-semibold tabular-nums">
                  {cartSummary.count} {cartSummary.count === 1 ? 'item' : 'items'}
                </span>
                <span className="text-white/65">·</span>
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

      {/* 25-Category Quick-Jump Sheet (Triggered by Floating Menu Button) */}
      {showMenuJumpSheet && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55"
          role="dialog"
          aria-modal="true"
          aria-label="Browse menu categories"
        >
          <div className="w-full sm:max-w-md max-h-[80vh] bg-white rounded-t-3xl sm:rounded-2xl border border-[#E7E2D8] flex flex-col overflow-hidden">
            <div className="sm:hidden pt-3 pb-1 flex justify-center">
              <div className="w-10 h-1.5 rounded-full bg-[#D6CFC3]" />
            </div>

            <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#EAE4D9]">
              <div>
                <h3 className="text-base font-bold text-[#1C1613]">Browse Menu</h3>
                <p className="text-xs text-[#6E6359] tabular-nums">
                  {groupedCategories.length} categories · {filteredMenu.length} dishes
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowMenuJumpSheet(false)}
                aria-label="Close menu index"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-[#F3EFE8]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-3 py-3 space-y-4">
              {jumpCategoriesLatest.length > 0 && (
                <div className="space-y-1">
                  <p className="px-3 text-[11px] font-bold text-[#9A4D1A]">
                    Kitchen &amp; Classics
                  </p>
                  {jumpCategoriesLatest.map((c) => (
                    <button
                      key={c.name}
                      type="button"
                      onClick={() => jumpToCategory(c.name)}
                      className="w-full min-h-[44px] px-3 rounded-xl hover:bg-[#F7F5F0] active:bg-[#FAF3EC] flex items-center justify-between text-sm text-[#1C1613]"
                    >
                      <span className="font-medium truncate">{c.name}</span>
                      <span className="font-mono text-xs text-[#6E6359] tabular-nums">
                        {c.items.length}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {jumpCategoriesArchive.length > 0 && (
                <div className="space-y-1 pt-2 border-t border-[#EAE4D9]">
                  <p className="px-3 text-[11px] font-bold text-[#9A4D1A]">
                    Tandoori, Rotti, Juices &amp; Shakes
                  </p>
                  {jumpCategoriesArchive.map((c) => (
                    <button
                      key={c.name}
                      type="button"
                      onClick={() => jumpToCategory(c.name)}
                      className="w-full min-h-[44px] px-3 rounded-xl hover:bg-[#F7F5F0] active:bg-[#FAF3EC] flex items-center justify-between text-sm text-[#1C1613]"
                    >
                      <span className="font-medium truncate">{c.name}</span>
                      <span className="font-mono text-xs text-[#6E6359] tabular-nums">
                        {c.items.length}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Edit Guest Profile Sheet */}
      {showProfileModal && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55"
          role="dialog"
          aria-modal="true"
          aria-label="Edit guest details"
        >
          <form
            onSubmit={handleSaveProfileEdit}
            className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-2xl border border-[#E7E2D8] p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[#1C1613]">Guest Details</h3>
              <button
                type="button"
                onClick={() => setShowProfileModal(false)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-[#F3EFE8]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                  Name
                </label>
                <input
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full min-h-[46px] px-3.5 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                  10-Digit Mobile Number
                </label>
                <input
                  type="tel"
                  inputMode="numeric"
                  maxLength={10}
                  required
                  value={editPhone}
                  onChange={(e) =>
                    setEditPhone(e.target.value.replace(/\D/g, '').slice(0, 10))
                  }
                  className="w-full min-h-[46px] px-3.5 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-sm tabular-nums"
                />
              </div>
              {profileError && (
                <p className="text-xs text-[#B91C1C] font-medium">{profileError}</p>
              )}
            </div>
            <button
              type="submit"
              className="w-full min-h-[48px] rounded-xl bg-[#1C1613] text-white text-sm font-semibold"
            >
              Save Details
            </button>
          </form>
        </div>
      )}

      {/* Optional Table Picker Sheet (Only when opened at root / without a QR ?table=) */}
      {showTablePicker && onChangeTable && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55"
          role="dialog"
          aria-modal="true"
          aria-label="Choose your table"
        >
          <div className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-2xl border border-[#E7E2D8] p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[#1C1613]">Select Your Table</h3>
              <button
                type="button"
                onClick={() => setShowTablePicker(false)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-[#F3EFE8]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="grid grid-cols-4 gap-2">
              {[...cafe.tables.map((t) => t.id), 'Takeaway'].map((tId) => (
                <button
                  key={tId}
                  type="button"
                  onClick={() => {
                    onChangeTable(tId);
                    setShowTablePicker(false);
                  }}
                  className={`min-h-[44px] rounded-xl border text-xs font-bold ${
                    tableId === tId
                      ? 'bg-[#9A4D1A] border-[#9A4D1A] text-white'
                      : 'bg-[#FBF9F5] border-[#E2DACD] text-[#1C1613]'
                  }`}
                >
                  {tId}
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
                  {hasOpenBill ? 'Add-On Cart' : `Your Order · ${tableId}`}
                </h3>
                <p className="text-xs text-[#6E6359]">
                  {cafe.settings.paymentMode === 'PREPAID_UPI_DEMO' && !hasOpenBill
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
                    <p className="font-bold">Prepaid UPI Confirmation</p>
                    <p className="text-[#6E6359]">
                      Confirm payment of{' '}
                      <span className="font-mono font-bold text-[#1C1613]">
                        {formatINR(cartSummary.total)}
                      </span>{' '}
                      to send your order straight to the kitchen.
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
                      {placingOrder ? 'Confirming...' : 'Pay via UPI'}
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
                      : hasOpenBill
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

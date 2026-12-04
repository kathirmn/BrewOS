import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BellRing,
  BookOpen,
  CheckCircle2,
  ChefHat,
  ChevronDown,
  ChevronUp,
  Clock,
  Coffee,
  Droplets,
  ExternalLink,
  MapPin,
  Minus,
  PackageCheck,
  Phone,
  Plus,
  QrCode,
  Receipt,
  Search,
  ShoppingBag,
  Sparkles,
  Star,
  User,
  Utensils,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { usePortalData } from '../../context/PortalDataProvider';
import { CATEGORY_IMAGE_MAP } from '../../data/seedMenu';
import {
  createServiceRequest,
  fetchTodayDailySummaryOnce,
  findActiveOnlineTakeawayForPhoneOnce,
  getBillOnce,
  placeOrderAtomic,
  recoverCustomerSession,
  setSavedTableBillId,
} from '../../services/db';
import {
  CartItem,
  CategoryConfig,
  DailySummaryDoc,
  MenuItem,
  PickupTimeOption,
  ServiceRequestType,
} from '../../types/brewos';
import {
  calculateParcelCharge,
  formatBillNumber,
  formatINR,
  formatPaymentLabel,
  formatPrimaryInvoiceNumber,
  getCafeInitials,
  getStationPrepEstimateMins,
  isOnlineTakeawayOrder,
  PICKUP_TIME_OPTIONS,
  roundMoney,
  sanitizeHttpUrl,
  sanitizeTelHref,
} from '../../utils/billing';
import {
  calculateGstTotals,
  formatHalfGstRate,
  getBillTaxableValue,
  getInclusiveTaxBannerText,
  resolveBillTaxConfig,
  resolveTaxConfig,
} from '../../utils/taxMath';
import {
  clearCachedCart,
  getActiveTakeawayBillId,
  getCachedCart,
  getCachedCustomerProfile,
  getTodayDateStamp,
  saveCachedCart,
  saveCachedCustomerProfile,
  setActiveTakeawayBillId,
} from '../../utils/customerCache';
import {
  CategoryEvaluation,
  evaluateCategoryStatus,
  formatDaysSummary,
  getEffectiveItemPricing,
  getResolvedCategories,
} from '../../utils/menuSchedule';
import { getEffectiveUpiPayeeName, isValidUpiId } from '../../utils/upi';
import { DietaryMark } from '../shared/DietaryMark';
import { ItemCustomizerSheet } from '../shared/ItemCustomizerSheet';
import { UpiQrCard } from '../shared/UpiQrCard';

interface CustomerPortalProps {
  tableId: string;
  tableLockedByQr: boolean;
  takeawayMode?: boolean;
  onOpenStaffGate?: () => void;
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
  evaluation,
  onToggle,
}: {
  name: string;
  count: number;
  imageUrl: string;
  collapsed: boolean;
  evaluation?: CategoryEvaluation;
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
      <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/35 to-transparent" />

      {evaluation?.isHappyHourActive && (
        <div className="absolute top-2.5 left-3 right-3 flex items-center">
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-brand-accent text-white text-xs font-bold shadow-sm max-w-full truncate">
            <Zap className="w-3 h-3 fill-amber-200 text-amber-200 shrink-0" />
            <span className="truncate">
              {evaluation.happyHourLabel} · {evaluation.happyHourDiscountPercent}% OFF
              {evaluation.happyHourEndsText ? ` until ${evaluation.happyHourEndsText}` : ''}
            </span>
          </span>
        </div>
      )}

      <div className="absolute inset-x-0 bottom-0 px-4 py-3 flex items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg sm:text-xl font-bold text-white leading-tight truncate">
            {name}
          </h2>
          <p className="text-xs text-white/80 font-mono tabular-nums mt-0.5 truncate">
            {count} {count === 1 ? 'dish' : 'dishes'}
            {evaluation?.hasSchedule && evaluation.isAvailable && evaluation.scheduleWindowText
              ? ` · ${evaluation.scheduleWindowText}`
              : ''}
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
  takeawayMode = false,
  onOpenStaffGate,
  onChangeTable,
}: CustomerPortalProps) {
  const { cafe, myBill, myKots, setMyBillId, myBillId, guestUid } = usePortalData();
  const cartStorageKey = takeawayMode ? 'ONLINE_TAKEAWAY' : tableId;

  const [view, setView] = useState<CustomerView>(takeawayMode ? 'MENU' : 'ENTRY');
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

  // Public Takeaway Checkout state
  const [pickupTimeLabel, setPickupTimeLabel] = useState<PickupTimeOption>('ASAP (~15m)');
  const [editingTakeawayProfile, setEditingTakeawayProfile] = useState(false);
  const [takeawayNotice, setTakeawayNotice] = useState<string | null>(null);

  // Menu, Device-Clock Scheduling & Filtering
  const [searchQuery, setSearchQuery] = useState('');
  const [vegOnly, setVegOnly] = useState(false);
  const [collapsedCategories, setCollapsedCategories] = useState<Record<string, boolean>>({});
  const [showScheduledAccordion, setShowScheduledAccordion] = useState(false);
  const [showMenuJumpSheet, setShowMenuJumpSheet] = useState(false);
  const [customizingItem, setCustomizingItem] = useState<MenuItem | null>(null);
  const [nowClock, setNowClock] = useState<Date>(() => new Date());

  // Re-evaluate schedules & Happy Hours every 60 seconds using device local clock (0 backend calls)
  useEffect(() => {
    const timer = window.setInterval(() => setNowClock(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // Persistent Cart & Checkout
  const [cart, setCart] = useState<CartItem[]>(() => getCachedCart(cartStorageKey));
  const [showCartSheet, setShowCartSheet] = useState(false);
  const [showUpiConfirm, setShowUpiConfirm] = useState(false);
  const [placingOrder, setPlacingOrder] = useState(false);
  const [orderError, setOrderError] = useState('');

  // Service Requests, UPI Pay card, Paid Receipt accordion & 1-read Prep Estimate Summary
  const [serviceToast, setServiceToast] = useState<string | null>(null);
  const [sendingService, setSendingService] = useState<ServiceRequestType | null>(null);
  const [showTrackerUpiCard, setShowTrackerUpiCard] = useState(false);
  const [showPaidReceipt, setShowPaidReceipt] = useState(false);
  const [todaySummary, setTodaySummary] = useState<DailySummaryDoc | null>(null);
  const [logoFailed, setLogoFailed] = useState(false);
  const paidAutoSwitchedBillRef = useRef<string | null>(null);

  const cafeReady = Boolean(cafe);
  const dailyPinEnabled = Boolean(cafe?.settings.dailyPinEnabled);
  const dailyPinCode = cafe?.settings.dailyPin || '';
  const takeawayPaused = takeawayMode && cafe?.settings.onlineTakeawayEnabled === false;
  const cartHydratedKeyRef = useRef<string>(cartStorageKey);

  useEffect(() => {
    setLogoFailed(false);
  }, [cafe?.settings.logoUrl]);

  // Quota-safe: max 1 on-demand getDoc on dailySummaries/{today} when an OPEN bill is tracked
  useEffect(() => {
    if (view !== 'TRACKER' || !myBill || myBill.status !== 'OPEN') return;
    let cancelled = false;
    void fetchTodayDailySummaryOnce().then((doc) => {
      if (!cancelled) setTodaySummary(doc);
    });
    return () => {
      cancelled = true;
    };
  }, [view, myBill?.bill_id, myBill?.status]);

  // Escape key dismissal for all modals and bottom sheets
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (customizingItem) return; // ItemCustomizerSheet handles its own Escape key
      if (showCartSheet) {
        if (showUpiConfirm) setShowUpiConfirm(false);
        else setShowCartSheet(false);
      } else if (showMenuJumpSheet) {
        setShowMenuJumpSheet(false);
      } else if (showProfileModal) {
        setShowProfileModal(false);
      } else if (showTablePicker) {
        setShowTablePicker(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    customizingItem,
    showCartSheet,
    showUpiConfirm,
    showMenuJumpSheet,
    showProfileModal,
    showTablePicker,
  ]);

  // Keep per-context cart persisted in mobile localStorage across reloads
  useEffect(() => {
    if (cartHydratedKeyRef.current !== cartStorageKey) {
      cartHydratedKeyRef.current = cartStorageKey;
      setCart(getCachedCart(cartStorageKey));
      return;
    }
    saveCachedCart(cartStorageKey, cart);
  }, [cart, cartStorageKey]);

  // Smart Mobile Cache Boot & Post-Paid Recovery (handles both Root Takeaway and Dine-In QR)
  useEffect(() => {
    if (!cafeReady) return;
    let cancelled = false;
    setBooting(true);
    setEntryError('');

    const hydrateSession = async () => {
      const cachedProfile = getCachedCustomerProfile();
      const restoredCart = getCachedCart(cartStorageKey);
      if (!cancelled) {
        setCart(restoredCart);
        if (cachedProfile) {
          setGuestName(cachedProfile.name);
          setGuestPhone(cachedProfile.phone);
        }
      }

      if (takeawayMode) {
        // Check for an active online takeaway order saved on this phone (1 getDoc max)
        const savedTakeawayId = getActiveTakeawayBillId();
        if (savedTakeawayId) {
          const activeTakeaway = await getBillOnce(savedTakeawayId);
          if (cancelled) return;
          if (
            activeTakeaway &&
            (activeTakeaway.status === 'PENDING_APPROVAL' ||
              activeTakeaway.status === 'OPEN')
          ) {
            setMyBillId(activeTakeaway.bill_id);
            if (activeTakeaway.customer_name) setGuestName(activeTakeaway.customer_name);
            if (activeTakeaway.customer_phone) setGuestPhone(activeTakeaway.customer_phone);
            setView('TRACKER');
            setBooting(false);
            return;
          }
          setActiveTakeawayBillId(null);
        }
        if (!cancelled) {
          setMyBillId(null);
          setView('MENU');
          setBooting(false);
        }
        return;
      }

      // Dine-In QR Flow: Check for an active OPEN bill on this table (1 getDoc first; guestUid match fallback)
      const activeBill = await recoverCustomerSession(
        tableId,
        cachedProfile?.phone,
        guestUid
      );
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
  }, [
    cafeReady,
    takeawayMode,
    cartStorageKey,
    tableId,
    dailyPinEnabled,
    dailyPinCode,
    guestUid,
    setMyBillId,
  ]);

  // When Admin settles the customer's active bill live, automatically transition them to the
  // celebratory Thank You & Google Review screen and clear the saved active bill session token
  // while keeping their cached Name & Phone intact for immediate repeat ordering.
  useEffect(() => {
    if (myBill && myBill.status === 'PAID') {
      if (takeawayMode || isOnlineTakeawayOrder(myBill)) {
        setActiveTakeawayBillId(null);
      } else {
        setSavedTableBillId(tableId, null);
      }
      if (paidAutoSwitchedBillRef.current !== myBill.bill_id) {
        paidAutoSwitchedBillRef.current = myBill.bill_id;
        setShowCartSheet(false);
        setShowUpiConfirm(false);
        setShowTrackerUpiCard(false);
        setView('TRACKER');
      }
    }
  }, [myBill, tableId, takeawayMode]);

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
      const matched = await recoverCustomerSession(tableId, cleanPhone, guestUid);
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
    setActiveTakeawayBillId(null);
    setMyBillId(null);
    setShowPaidReceipt(false);
    setTakeawayNotice(null);
    paidAutoSwitchedBillRef.current = null;
    setView('MENU');
  };

  // Menu Filtering, Category Ordering & Device-Clock Schedule Evaluation
  const menuItems = cafe?.menuItems ?? [];

  const resolvedCategories = useMemo(
    () => getResolvedCategories(cafe, CATEGORY_IMAGE_MAP),
    [cafe]
  );

  const categoryByName = useMemo(() => {
    const map = new Map<string, CategoryConfig>();
    for (const c of resolvedCategories) {
      map.set(c.name, c);
    }
    return map;
  }, [resolvedCategories]);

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
      {
        name: string;
        menuGroup: 'LATEST' | 'ARCHIVE';
        imageUrl: string;
        items: MenuItem[];
        sortOrder: number;
        config?: CategoryConfig;
        evaluation: CategoryEvaluation;
      }
    >();
    for (const item of filteredMenu) {
      const existing = map.get(item.category);
      if (existing) {
        existing.items.push(item);
      } else {
        const cfg = categoryByName.get(item.category);
        map.set(item.category, {
          name: item.category,
          menuGroup: item.menuGroup,
          imageUrl: cfg?.bannerUrl || item.imageUrl,
          items: [item],
          sortOrder: cfg?.sortOrder ?? 9999,
          config: cfg,
          evaluation: evaluateCategoryStatus(cfg, nowClock),
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.sortOrder - b.sortOrder);
  }, [filteredMenu, categoryByName, nowClock]);

  const activeCategories = useMemo(
    () => groupedCategories.filter((c) => c.evaluation.isAvailable),
    [groupedCategories]
  );

  const scheduledCategories = useMemo(
    () => groupedCategories.filter((c) => !c.evaluation.isAvailable),
    [groupedCategories]
  );

  const activeDishesCount = useMemo(
    () => activeCategories.reduce((sum, c) => sum + c.items.length, 0),
    [activeCategories]
  );

  const bestsellerItems = useMemo(() => {
    return menuItems
      .filter((item) => {
        if (!item.inStock) return false;
        if (!(item.popular || item.isFeatured || item.isUpsell)) return false;
        if (vegOnly && item.dietary !== 'VEG') return false;
        return getEffectiveItemPricing(item, categoryByName, nowClock).isAvailable;
      })
      .sort((a, b) => {
        const aScore = (a.isFeatured || a.popular ? 2 : 0) + (a.isUpsell ? 1 : 0);
        const bScore = (b.isFeatured || b.popular ? 2 : 0) + (b.isUpsell ? 1 : 0);
        return bScore - aScore;
      })
      .slice(0, 10);
  }, [menuItems, vegOnly, categoryByName, nowClock]);

  const jumpCategoriesLatest = useMemo(
    () => activeCategories.filter((c) => c.menuGroup === 'LATEST'),
    [activeCategories]
  );
  const jumpCategoriesArchive = useMemo(
    () => activeCategories.filter((c) => c.menuGroup === 'ARCHIVE'),
    [activeCategories]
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

  const jumpToScheduledSection = () => {
    setShowScheduledAccordion(true);
    setShowMenuJumpSheet(false);
    window.requestAnimationFrame(() => {
      const el = document.getElementById('scheduled-categories-section');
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
    const pricing = getEffectiveItemPricing(item, categoryByName, nowClock);
    if (!pricing.isAvailable) return;
    if (item.modifierGroups.length > 0) {
      setCustomizingItem(item);
      return;
    }
    addToCart({
      cartKey: `${item.id}____`,
      menuItem: item,
      quantity: 1,
      modifiers: [],
      unitPrice: pricing.effectivePrice,
      originalUnitPrice: pricing.isDiscounted ? pricing.originalPrice : undefined,
      promoLabel: pricing.promoLabel,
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

  const cartTaxConfig = useMemo(
    () => resolveTaxConfig(cafe?.settings),
    [cafe?.settings]
  );

  const cartSummary = useMemo(() => {
    const count = cart.reduce((sum, c) => sum + c.quantity, 0);
    const parcelCharge =
      takeawayMode && cafe
        ? calculateParcelCharge(
            cart.map((c) => ({ quantity: c.quantity })),
            'TAKEAWAY',
            cafe.settings,
            false
          )
        : 0;
    const promoSavings = roundMoney(
      cart.reduce(
        (sum, c) =>
          sum +
          Math.max(0, (c.originalUnitPrice ?? c.unitPrice) - c.unitPrice) *
            c.quantity,
        0
      )
    );
    const gst = calculateGstTotals(
      cart.map((c) => ({
        unit_price: c.unitPrice,
        quantity: c.quantity,
        taxExempt: Boolean(c.menuItem.taxExempt),
      })),
      'NONE',
      0,
      parcelCharge,
      cartTaxConfig
    );
    return {
      count,
      subtotal: gst.subtotal,
      parcelCharge,
      promoSavings,
      taxableValue: gst.taxable_value,
      cgst: gst.cgst_amount,
      sgst: gst.sgst_amount,
      total: gst.total,
      taxMode: gst.tax_mode,
      gstRatePercent: gst.gst_rate_percent,
    };
  }, [cart, takeawayMode, cafe, cartTaxConfig]);

  const upsellItems = useMemo(() => {
    const inCartIds = new Set(cart.map((c) => c.menuItem.id));
    const isOrderable = (m: MenuItem) =>
      m.inStock &&
      !inCartIds.has(m.id) &&
      getEffectiveItemPricing(m, categoryByName, nowClock).isAvailable;

    // 1. Prioritize Owner-flagged Cart Upsells (toggled from Analytics → Pairing Finder)
    const ownerFlagged = menuItems.filter((m) => m.isUpsell && isOrderable(m));

    // 2. Complement with item-specific pairings & cafe defaults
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

    const ownerFlaggedIds = new Set(ownerFlagged.map((m) => m.id));
    const contextual = menuItems.filter(
      (m) => suggestedIds.has(m.id) && !ownerFlaggedIds.has(m.id) && isOrderable(m)
    );

    return [...ownerFlagged, ...contextual].slice(0, 5);
  }, [cart, menuItems, categoryByName, nowClock]);

  const hasValidTakeawayProfile =
    guestName.trim().length >= 2 && guestPhone.replace(/\D/g, '').length === 10;

  const executeOrderPlacement = async (prepaidUpi: boolean) => {
    if (cart.length === 0 || !cafe) return;
    setOrderError('');

    if (takeawayMode) {
      if (cafe.settings.onlineTakeawayEnabled === false) {
        setOrderError(
          'Online takeaway ordering is currently paused — please order at the counter.'
        );
        return;
      }
      const cleanName = guestName.trim();
      const cleanPhone = guestPhone.replace(/\D/g, '');
      if (cleanName.length < 2) {
        setEditingTakeawayProfile(true);
        setOrderError('Please enter your name (at least 2 characters) for pickup.');
        return;
      }
      if (cleanPhone.length !== 10) {
        setEditingTakeawayProfile(true);
        setOrderError('Please enter a valid 10-digit mobile number for pickup.');
        return;
      }

      // Cache Name + Phone in localStorage for instant 1-tap future takeaways
      const prev = getCachedCustomerProfile();
      saveCachedCustomerProfile({
        name: cleanName,
        phone: cleanPhone,
        verifiedPin: prev?.verifiedPin,
        verifiedPinDate: prev?.verifiedPinDate,
      });
      setGuestName(cleanName);
      setGuestPhone(cleanPhone);
      setEditingTakeawayProfile(false);

      setPlacingOrder(true);
      try {
        // Anti-spam guard: max 1 active unpaid online takeaway per phone/device
        const existingActive = await findActiveOnlineTakeawayForPhoneOnce(
          cleanPhone,
          guestUid
        );
        if (existingActive) {
          setActiveTakeawayBillId(existingActive.bill_id);
          setMyBillId(existingActive.bill_id);
          setTakeawayNotice(
            `You already have an active takeaway order (${existingActive.token_number || formatBillNumber(existingActive)}). Showing your live Pickup Pass.`
          );
          setShowCartSheet(false);
          setView('TRACKER');
          return;
        }

        const requireAdminApproval =
          (cafe.settings.onlineTakeawayApprovalMode ?? 'ADMIN_APPROVAL') ===
          'ADMIN_APPROVAL';

        const { bill } = await placeOrderAtomic({
          tableId: 'Takeaway',
          customerName: cleanName,
          customerPhone: cleanPhone,
          source: 'ONLINE_TAKEAWAY',
          cartItems: cart,
          existingBillId: null,
          prepaidUpi: false,
          orderType: 'TAKEAWAY',
          pickupTimeLabel,
          pendingApproval: requireAdminApproval,
          cafeSettings: cafe.settings,
          guestUid,
        });

        setActiveTakeawayBillId(bill.bill_id);
        setMyBillId(bill.bill_id);
        setTakeawayNotice(null);
        setCart([]);
        clearCachedCart(cartStorageKey);
        setShowCartSheet(false);
        setShowUpiConfirm(false);
        setView('TRACKER');
      } catch {
        setOrderError(
          'Could not place takeaway order. Please check your connection and try again.'
        );
      } finally {
        setPlacingOrder(false);
      }
      return;
    }

    setPlacingOrder(true);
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
        cafeSettings: cafe.settings,
        guestUid,
      });

      if (bill.status === 'OPEN') {
        setSavedTableBillId(tableId, bill.bill_id);
      } else {
        setSavedTableBillId(tableId, null);
      }
      setMyBillId(bill.bill_id);
      setCart([]);
      clearCachedCart(cartStorageKey);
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
    if (takeawayMode) {
      // Pay at counter only for public online takeaways
      void executeOrderPlacement(false);
      return;
    }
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
      const { alreadyPending } = await createServiceRequest({
        tableId,
        billId: myBillId,
        customerName: myBill?.customer_name || guestName || 'Guest',
        type,
        guestUid,
      });
      setServiceToast(
        alreadyPending
          ? 'Already sent — staff have been notified'
          : `${label} request sent to staff.`
      );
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
            {takeawayMode ? 'Loading takeaway menu...' : `Loading menu for ${tableId}...`}
          </p>
        </div>
      </div>
    );
  }

  // =========================================================================
  // VIEW 1: FIRST-TIME MOBILE WELCOME GATE (Dine-In QR only)
  // =========================================================================
  if (view === 'ENTRY' && !takeawayMode) {
    const cachedExists = Boolean(getCachedCustomerProfile());
    const logoUrl = cafe.settings.logoUrl?.trim() || '';
    const showLogoImg = Boolean(logoUrl) && !logoFailed;
    const cafeInitials = getCafeInitials(cafe.settings.cafeName);

    return (
      <div className="min-h-screen bg-[#F7F5F0] flex flex-col justify-center items-center px-4 py-5 sm:py-8">
        <div className="w-full max-w-md bg-white rounded-3xl border border-[#E7E2D8] overflow-hidden shadow-sm">
          {/* Warm Branded Coffee Hospitality Header Strip */}
          <div className="bg-[#241A15] text-white px-5 py-4 sm:px-6 sm:py-5 space-y-3.5">
            <div className="flex items-center gap-3.5">
              {showLogoImg ? (
                <img
                  src={logoUrl}
                  alt={cafe.settings.cafeName}
                  onError={() => setLogoFailed(true)}
                  className="w-12 h-12 rounded-2xl object-cover border border-white/15 bg-white/10 shrink-0"
                />
              ) : (
                <div className="w-12 h-12 rounded-full bg-brand-accent border border-white/25 text-white font-display font-bold text-base tracking-wide flex items-center justify-center shrink-0">
                  {cafeInitials}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <h1 className="font-display text-xl sm:text-2xl font-bold text-white leading-tight truncate">
                  {cafe.settings.cafeName}
                </h1>
                {cafe.settings.tagline && (
                  <p className="text-xs text-[#E4D8CC] mt-0.5 line-clamp-1">
                    {cafe.settings.tagline}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-white/10">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-[#9A4D1A]/35 border border-[#E6A774]/40 text-xs font-semibold text-[#FDE8D5] whitespace-nowrap tabular-nums">
                Seated at Table {tableId}
              </span>
              <span className="text-xs font-medium text-[#D6C6B8] truncate">
                {cachedExists ? 'Daily PIN Verification' : 'Quick Table Check-In'}
              </span>
            </div>
          </div>

          <form onSubmit={handleEntrySubmit} className="p-5 sm:p-6 space-y-3.5">
            <div>
              <label
                htmlFor="guest-name"
                className="block text-sm font-medium text-[#1C1613] mb-1"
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
                className="w-full min-h-[46px] px-4 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-base text-[#1C1613] placeholder-[#9B9084] focus:border-[#9A4D1A] focus:bg-white outline-none transition-colors"
              />
            </div>

            <div>
              <label
                htmlFor="guest-phone"
                className="block text-sm font-medium text-[#1C1613] mb-1"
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
                className="w-full min-h-[46px] px-4 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-base text-[#1C1613] placeholder-[#9B9084] focus:border-[#9A4D1A] focus:bg-white outline-none transition-colors tabular-nums"
              />
              <p className="text-xs text-[#6E6359] mt-1">
                Saved on your phone so you won’t be asked again on future visits.
              </p>
            </div>

            {dailyPinEnabled && (
              <div>
                <label
                  htmlFor="table-pin"
                  className="block text-sm font-medium text-[#1C1613] mb-1"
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
                  className="w-full min-h-[46px] px-4 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-base tracking-[0.25em] text-[#1C1613] focus:border-[#9A4D1A] focus:bg-white outline-none tabular-nums"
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
              className="w-full min-h-[48px] rounded-xl bg-brand-accent text-white font-semibold text-sm transition-transform active:scale-[0.98]"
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
  // VIEW 2: LIVE ORDER TRACKER & CELEBRATORY PAID THANK YOU SCREEN
  // =========================================================================
  if (view === 'TRACKER' && myBill) {
    const isPaid = myBill.status === 'PAID';
    const activeItems = myBill.items.filter((i) => !i.voided);
    const reviewUrl = cafe.settings.googleReviewUrl?.trim() || '';
    const hasReviewUrl =
      reviewUrl.startsWith('https://') || reviewUrl.startsWith('http://');
    const parcelCharge = roundMoney(Math.max(0, myBill.parcel_charge || 0));
    const billTaxCfg = resolveBillTaxConfig(myBill, cafe.settings);
    const halfGstLabel = formatHalfGstRate(billTaxCfg.gstRatePercent);
    const primaryInvoiceLabel = formatPrimaryInvoiceNumber(myBill);
    const billTaxableVal = getBillTaxableValue(myBill);

    // Celebratory Post-Payment "Thank You for Visiting!" Screen + Google Review Nudge
    if (isPaid) {
      return (
        <div className="min-h-screen bg-[#F7F5F0] pb-16">
          <header className="sticky top-0 z-30 bg-[#F7F5F0]/95 backdrop-blur-md border-b border-[#E7E2D8]">
            <div className="max-w-xl mx-auto px-4 h-[52px] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h1 className="text-sm font-bold text-[#1C1613] truncate">
                  {cafe.settings.cafeName}
                </h1>
                <p className="text-xs text-[#6E6359] truncate">
                  {myBill.token_number
                    ? `PARCEL ${myBill.token_number}`
                    : `Table ${myBill.table_id}`}{' '}
                  ·{' '}
                  <span className="font-mono whitespace-nowrap tabular-nums">
                    {primaryInvoiceLabel}
                  </span>
                </p>
              </div>
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#ECFDF5] border border-emerald-200 text-xs font-bold text-[#15803D] shrink-0">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>PAID</span>
              </span>
            </div>
          </header>

          <main className="max-w-xl mx-auto px-4 py-6 space-y-4">
            {/* Hero Celebratory Confirmation Card */}
            <section className="bg-white rounded-3xl border border-[#E7E2D8] p-6 text-center space-y-4 shadow-sm">
              <div className="w-14 h-14 rounded-2xl bg-[#ECFDF5] border border-emerald-200 flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-8 h-8 text-[#15803D]" />
              </div>

              <div className="space-y-1">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#15803D] text-white text-xs font-bold tracking-wide">
                  PAID · CONFIRMED
                </span>
                <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#1C1613] pt-1">
                  Thank You for Visiting!
                </h2>
                <p className="text-sm text-[#6E6359]">
                  We hope you loved your meal at{' '}
                  <strong className="text-[#1C1613]">{cafe.settings.cafeName}</strong>,{' '}
                  {myBill.customer_name.split(' ')[0] || 'Guest'}.
                </p>
              </div>

              {/* Payment Summary Strip */}
              <div className="rounded-2xl bg-[#FAF8F4] border border-[#EAE4D9] p-4 grid grid-cols-2 gap-3 text-left">
                <div>
                  <span className="block text-xs font-medium text-[#6E6359]">
                    Final Paid Amount
                  </span>
                  <span className="font-mono text-xl font-bold text-[#1C1613] tabular-nums">
                    {formatINR(myBill.total)}
                  </span>
                </div>
                <div className="text-right">
                  <span className="block text-xs font-medium text-[#6E6359]">
                    Payment Mode
                  </span>
                  <span className="text-xs sm:text-sm font-bold text-[#15803D] break-words">
                    {formatPaymentLabel(myBill, 'compact') || 'Paid'}
                  </span>
                </div>
                <div className="col-span-2 pt-2.5 border-t border-[#EAE4D9] flex items-center justify-between text-xs text-[#6E6359]">
                  <span>
                    {myBill.token_number
                      ? `Token ${myBill.token_number}`
                      : `Table ${myBill.table_id}`}
                  </span>
                  <span className="font-mono font-semibold text-[#1C1613] whitespace-nowrap tabular-nums">
                    {myBill.invoice_number ? primaryInvoiceLabel : `Bill ${primaryInvoiceLabel}`}
                  </span>
                </div>
              </div>

              {/* High-Conversion 1-Tap Google Review Nudge */}
              {hasReviewUrl && (
                <a
                  href={reviewUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full min-h-[54px] px-5 rounded-2xl bg-brand-accent active:scale-[0.99] text-white font-bold text-sm sm:text-base flex items-center justify-center gap-2.5 shadow-md transition-transform"
                >
                  <Star className="w-5 h-5 fill-amber-300 text-amber-300 shrink-0" />
                  <span>Loved it? Rate us on Google ⭐</span>
                  <ExternalLink className="w-4 h-4 shrink-0 opacity-90" />
                </a>
              )}
            </section>

            {/* Expandable Paid Receipt Summary */}
            <section className="bg-white rounded-2xl border border-[#E7E2D8] overflow-hidden">
              <button
                type="button"
                onClick={() => setShowPaidReceipt((v) => !v)}
                aria-expanded={showPaidReceipt}
                className="w-full min-h-[52px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[#FAF8F4] transition-colors"
              >
                <div className="flex items-center gap-2.5">
                  <Receipt className="w-4 h-4 text-brand-accent" />
                  <span className="text-sm font-bold text-[#1C1613]">
                    View Paid Receipt ({activeItems.reduce((s, i) => s + i.quantity, 0)} items)
                  </span>
                </div>
                {showPaidReceipt ? (
                  <ChevronUp className="w-4 h-4 text-[#6E6359]" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-[#6E6359]" />
                )}
              </button>

              {showPaidReceipt && (
                <div className="px-4 pb-4 pt-2 border-t border-[#F0EBE2] space-y-2.5">
                  <div className="space-y-1.5 text-sm">
                    {activeItems.map((item) => (
                      <div key={item.uid} className="flex justify-between gap-3">
                        <span className="text-[#1C1613]">
                          <span className="font-mono tabular-nums mr-1.5 text-[#6E6359]">
                            {item.quantity}×
                          </span>
                          {item.name}
                          {item.taxExempt && billTaxCfg.taxMode !== 'NONE' && (
                            <span className="ml-1.5 text-[11px] font-medium text-[#6E6359]">
                              (0% GST)
                            </span>
                          )}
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
                      <span className="font-mono tabular-nums">
                        {formatINR(myBill.subtotal)}
                      </span>
                    </div>
                    {parcelCharge > 0 && (
                      <div className="flex justify-between">
                        <span>Parcel Packaging Charge</span>
                        <span className="font-mono tabular-nums">
                          {formatINR(parcelCharge)}
                        </span>
                      </div>
                    )}
                    {myBill.discount_amount > 0 && (
                      <div className="flex justify-between text-[#15803D]">
                        <span>Discount</span>
                        <span className="font-mono tabular-nums">
                          -{formatINR(myBill.discount_amount)}
                        </span>
                      </div>
                    )}
                    {billTaxCfg.taxMode === 'INCLUSIVE' && (
                      <div className="flex justify-between">
                        <span>Taxable Value</span>
                        <span className="font-mono tabular-nums">
                          {formatINR(billTaxableVal)}
                        </span>
                      </div>
                    )}
                    {billTaxCfg.taxMode !== 'NONE' && (
                      <>
                        <div className="flex justify-between">
                          <span>CGST ({halfGstLabel})</span>
                          <span className="font-mono tabular-nums">
                            {formatINR(myBill.cgst_amount)}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span>SGST ({halfGstLabel})</span>
                          <span className="font-mono tabular-nums">
                            {formatINR(myBill.sgst_amount)}
                          </span>
                        </div>
                      </>
                    )}
                    {billTaxCfg.taxMode === 'INCLUSIVE' && (
                      <p className="text-[11px] text-[#6E6359] pt-0.5">
                        {getInclusiveTaxBannerText(billTaxCfg)}
                      </p>
                    )}
                    <div className="flex justify-between text-base font-bold text-[#1C1613] pt-2 border-t border-[#EAE4D9]">
                      <span>Total Paid</span>
                      <span className="font-mono tabular-nums">
                        {formatINR(myBill.total)}
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </section>

            {/* Start a Fresh Order Button */}
            <button
              type="button"
              onClick={handleStartFreshOrderAfterPaid}
              className="w-full min-h-[50px] px-5 rounded-2xl bg-[#1C1613] hover:bg-[#322721] text-white text-sm font-bold transition-transform active:scale-[0.99]"
            >
              Start a Fresh Order
            </button>
          </main>
        </div>
      );
    }

    // Dedicated Public Takeaway Pickup Pass Tracker (PENDING_APPROVAL / OPEN / CANCELLED)
    if (takeawayMode || isOnlineTakeawayOrder(myBill)) {
      const isPendingApproval = myBill.status === 'PENDING_APPROVAL';
      const isCancelled = myBill.status === 'CANCELLED';
      const allKotsReady =
        myBill.status === 'OPEN' &&
        myKots.length > 0 &&
        myKots.every((k) => k.status === 'FINISHED');
      const tokenText = myBill.token_number
        ? `TOKEN ${myBill.token_number}`
        : formatBillNumber(myBill);
      const callHref = sanitizeTelHref(cafe.settings.storePhone || cafe.settings.phone);
      const mapsHref = sanitizeHttpUrl(cafe.settings.googleMapsUrl);

      return (
        <div className="min-h-screen bg-[#F7F5F0] pb-16">
          <header className="sticky top-0 z-30 bg-[#F7F5F0]/95 backdrop-blur-md border-b border-[#E7E2D8]">
            <div className="max-w-xl mx-auto px-4 min-h-[56px] py-1.5 flex items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <h1 className="text-sm font-bold text-[#1C1613] truncate">
                  {cafe.settings.cafeName}
                </h1>
                <p className="text-xs text-[#6E6359] truncate">
                  Takeaway Pickup Pass ·{' '}
                  <span className="font-mono tabular-nums whitespace-nowrap">
                    {formatBillNumber(myBill)}
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setView('MENU')}
                className="min-h-[44px] px-3.5 rounded-xl bg-[#FAF3EC] border border-[#EBD8C3] text-xs font-semibold text-[#9A4D1A] whitespace-nowrap shrink-0"
              >
                View Menu
              </button>
            </div>
          </header>

          <main className="max-w-xl mx-auto px-4 py-5 space-y-4">
            {takeawayNotice && (
              <div className="rounded-xl bg-[#FFFBEB] border border-amber-300 px-4 py-3 text-xs font-medium text-[#92400E]">
                {takeawayNotice}
              </div>
            )}

            {/* High-Contrast Takeaway Pickup Pass Hero */}
            <section className="bg-white rounded-3xl border border-[#E7E2D8] overflow-hidden shadow-sm">
              <div
                className={`px-5 py-5 text-white ${
                  isCancelled
                    ? 'bg-[#3F3A36]'
                    : allKotsReady
                    ? 'bg-[#15803D]'
                    : isPendingApproval
                    ? 'bg-[#92400E]'
                    : 'bg-[#241A15]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-white/80">
                    Takeaway Pickup Pass
                  </span>
                  <span className="font-mono text-xs font-bold px-2.5 py-1 rounded-lg bg-white/15 tabular-nums whitespace-nowrap">
                    {formatBillNumber(myBill)}
                  </span>
                </div>

                <div className="mt-3 flex items-end justify-between gap-3">
                  <div>
                    <p className="font-mono text-3xl sm:text-4xl font-bold tracking-tight tabular-nums whitespace-nowrap">
                      {tokenText}
                    </p>
                    <p className="text-xs text-white/85 mt-1">
                      {myBill.customer_name}
                      {myBill.pickup_time_label ? ` · Pickup: ${myBill.pickup_time_label}` : ''}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <span className="block text-[11px] text-white/75">Pay at Counter</span>
                    <span className="font-mono text-xl font-bold tabular-nums">
                      {formatINR(myBill.total)}
                    </span>
                  </div>
                </div>
              </div>

              {/* State-Aware Live Status Strip */}
              <div className="p-4 sm:p-5 space-y-3">
                {isPendingApproval && (
                  <div className="rounded-2xl bg-[#FFFBEB] border border-amber-200 p-4 flex items-start gap-3">
                    <Clock className="w-5 h-5 text-[#B45309] shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p className="text-sm font-bold text-[#92400E]">
                        Waiting for Cafe Confirmation
                      </p>
                      <p className="text-xs text-[#78350F] leading-relaxed">
                        The cafe is confirming your takeaway order. Keep this page open — your token status updates automatically.
                      </p>
                    </div>
                  </div>
                )}

                {allKotsReady && (
                  <div className="rounded-2xl bg-[#ECFDF5] border border-emerald-200 p-4 flex items-start gap-3">
                    <PackageCheck className="w-5 h-5 text-[#15803D] shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p className="text-sm font-bold text-[#14532D]">
                        Ready for Pickup!
                      </p>
                      <p className="text-xs text-[#166534] leading-relaxed">
                        Show <strong className="font-mono">{tokenText}</strong> at the counter and pay{' '}
                        <strong className="font-mono">{formatINR(myBill.total)}</strong> to collect your parcel.
                      </p>
                    </div>
                  </div>
                )}

                {myBill.status === 'OPEN' && !allKotsReady && (
                  <div className="rounded-2xl bg-[#FAF3EC] border border-[#EBD8C3] p-4 flex items-start gap-3">
                    <ChefHat className="w-5 h-5 text-[#9A4D1A] shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p className="text-sm font-bold text-[#1C1613]">
                        Order Confirmed — Being Prepared
                      </p>
                      <p className="text-xs text-[#6E6359] leading-relaxed">
                        Pay <strong className="font-mono text-[#1C1613]">{formatINR(myBill.total)}</strong> at the counter upon pickup and show{' '}
                        <strong className="font-mono text-[#1C1613]">{tokenText}</strong>.
                      </p>
                    </div>
                  </div>
                )}

                {isCancelled && (
                  <div className="rounded-2xl bg-rose-50 border border-rose-200 p-4 space-y-3">
                    <div className="flex items-start gap-3">
                      <XCircle className="w-5 h-5 text-[#B91C1C] shrink-0 mt-0.5" />
                      <div className="space-y-1">
                        <p className="text-sm font-bold text-[#991B1B]">
                          Order Cancelled
                        </p>
                        <p className="text-xs text-[#7F1D1D] leading-relaxed">
                          {myBill.cancel_reason ||
                            'This takeaway order was cancelled by the cafe.'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleStartFreshOrderAfterPaid}
                      className="w-full min-h-[46px] rounded-xl bg-[#1C1613] hover:bg-[#322721] text-white text-sm font-bold"
                    >
                      Start a New Order
                    </button>
                  </div>
                )}

                {/* Optional Call Cafe & Get Directions actions */}
                {(callHref || mapsHref) && (
                  <div
                    className={`grid gap-2 pt-1 ${
                      callHref && mapsHref ? 'grid-cols-2' : 'grid-cols-1'
                    }`}
                  >
                    {callHref && (
                      <a
                        href={callHref}
                        className="min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] hover:bg-[#F3EFE8] text-xs font-semibold text-[#1C1613] flex items-center justify-center gap-1.5"
                      >
                        <Phone className="w-3.5 h-3.5 text-[#9A4D1A]" />
                        <span>Call Cafe</span>
                      </a>
                    )}
                    {mapsHref && (
                      <a
                        href={mapsHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] hover:bg-[#F3EFE8] text-xs font-semibold text-[#1C1613] flex items-center justify-center gap-1.5"
                      >
                        <MapPin className="w-3.5 h-3.5 text-[#9A4D1A]" />
                        <span>Get Directions</span>
                      </a>
                    )}
                  </div>
                )}
              </div>
            </section>

            {/* Live KOT Progress Cards (only when OPEN & dispatched to Kitchen/Bar) */}
            {myBill.status === 'OPEN' && myKots.length > 0 && (
              <section className="space-y-3">
                <h3 className="text-sm font-bold text-[#1C1613]">
                  Preparation Status
                </h3>
                {myKots.map((kot) => {
                  const stepIdx =
                    kot.status === 'PENDING' ? 0 : kot.status === 'PREPARING' ? 1 : 2;
                  const steps = ['Received', 'Preparing', 'Ready'];
                  const estMins = getStationPrepEstimateMins(
                    kot.station,
                    todaySummary,
                    cafe.settings
                  );
                  return (
                    <div
                      key={kot.kot_id}
                      className="bg-white rounded-2xl border border-[#E7E2D8] p-4 space-y-3"
                    >
                      <div className="space-y-1">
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
                          </div>
                          <span
                            className={`text-xs font-bold shrink-0 ${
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
                        {kot.status === 'FINISHED' ? (
                          <p className="text-xs font-semibold text-[#15803D] flex items-center gap-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            <span>Packed &amp; ready for pickup</span>
                          </p>
                        ) : (
                          <p className="text-xs text-[#6E6359] flex items-center gap-1.5 tabular-nums">
                            <Clock className="w-3.5 h-3.5 text-[#9A4D1A] shrink-0" />
                            <span>
                              {kot.station === 'BARISTA' ? 'Barista' : 'Kitchen'} · Usually
                              ready in ~{estMins} mins
                            </span>
                          </p>
                        )}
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
                                className={`block text-xs ${
                                  done ? 'font-semibold text-[#1C1613]' : 'text-[#8C8277]'
                                }`}
                              >
                                {label}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </section>
            )}

            {/* Order Summary & Pay-at-Counter Breakdown */}
            <section className="bg-white rounded-2xl border border-[#E7E2D8] p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-[#1C1613]">Order Summary</h3>
                <span className="text-xs font-semibold text-[#6E6359]">
                  Pay at counter upon pickup
                </span>
              </div>
              <div className="space-y-1.5 text-sm">
                {activeItems.map((item) => (
                  <div key={item.uid} className="flex justify-between gap-3">
                    <span className="text-[#1C1613]">
                      <span className="font-mono tabular-nums mr-1.5 text-[#6E6359]">
                        {item.quantity}×
                      </span>
                      {item.name}
                      {item.taxExempt && billTaxCfg.taxMode !== 'NONE' && (
                        <span className="ml-1.5 text-[11px] font-medium text-[#6E6359]">
                          (0% GST)
                        </span>
                      )}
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
                {parcelCharge > 0 && (
                  <div className="flex justify-between">
                    <span>Parcel Packaging Charge</span>
                    <span className="font-mono tabular-nums">{formatINR(parcelCharge)}</span>
                  </div>
                )}
                {billTaxCfg.taxMode === 'INCLUSIVE' && (
                  <p className="text-[11px] text-[#6E6359] pt-0.5">
                    {getInclusiveTaxBannerText(billTaxCfg)}
                  </p>
                )}
                {billTaxCfg.taxMode === 'EXCLUSIVE' && (
                  <>
                    <div className="flex justify-between">
                      <span>CGST ({halfGstLabel})</span>
                      <span className="font-mono tabular-nums">{formatINR(myBill.cgst_amount)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>SGST ({halfGstLabel})</span>
                      <span className="font-mono tabular-nums">{formatINR(myBill.sgst_amount)}</span>
                    </div>
                  </>
                )}
                <div className="flex justify-between text-base font-bold text-[#1C1613] pt-2 border-t border-[#EAE4D9]">
                  <span>Total Payable at Counter</span>
                  <span className="font-mono tabular-nums">{formatINR(myBill.total)}</span>
                </div>
              </div>
            </section>
          </main>
        </div>
      );
    }

    return (
      <div className="min-h-screen bg-[#F7F5F0] pb-24">
        <header className="sticky top-0 z-30 bg-[#F7F5F0]/95 backdrop-blur-md border-b border-[#E7E2D8]">
          <div className="max-w-3xl mx-auto px-4 min-h-[56px] py-1.5 flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h1 className="text-sm font-bold text-[#1C1613] truncate">
                {cafe.settings.cafeName}
              </h1>
              <p className="text-xs text-[#6E6359] truncate">
                Table {myBill.table_id} · {myBill.customer_name} ·{' '}
                <span className="font-mono whitespace-nowrap tabular-nums">
                  {formatBillNumber(myBill)}
                </span>
              </p>
            </div>
            <button
              type="button"
              onClick={() => setView('MENU')}
              className="min-h-[44px] px-3.5 rounded-xl bg-[#FAF3EC] border border-[#EBD8C3] text-xs font-semibold text-[#9A4D1A] whitespace-nowrap shrink-0"
            >
              View Menu
            </button>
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
                <p className="text-xs font-medium text-[#6E6359]">Active Table Bill</p>
                <h2 className="text-lg sm:text-xl font-bold text-[#1C1613] mt-0.5">
                  Your order is in progress
                </h2>
              </div>
              <div className="text-right shrink-0">
                <span className="block text-xs text-[#6E6359]">Bill Total</span>
                <span className="font-mono text-xl font-bold text-[#1C1613] tabular-nums">
                  {formatINR(myBill.total)}
                </span>
              </div>
            </div>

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
          </div>

          {/* Collapsible Dynamic UPI Payment Card (0% Gateway Fee — Customers never mark bill paid) */}
          {isValidUpiId(cafe.settings.upiId) && myBill.total > 0 && (
            <section className="bg-white rounded-2xl border border-[#E7E2D8] overflow-hidden shadow-xs">
              <button
                type="button"
                onClick={() => setShowTrackerUpiCard((prev) => !prev)}
                aria-expanded={showTrackerUpiCard}
                className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[#FAF8F4] transition-colors"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-[#FAF3EC] border border-[#EBD8C3] flex items-center justify-center shrink-0">
                    <QrCode className="w-4 h-4 text-[#9A4D1A]" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-[#1C1613] truncate">
                      Pay via UPI ({formatINR(myBill.total)})
                    </p>
                    <p className="text-xs text-[#6E6359] truncate">
                      1-tap GPay / PhonePe / Paytm or tablemate QR scan
                    </p>
                  </div>
                </div>
                {showTrackerUpiCard ? (
                  <ChevronUp className="w-4 h-4 text-[#6E6359] shrink-0" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-[#6E6359] shrink-0" />
                )}
              </button>

              {showTrackerUpiCard && (
                <div className="px-4 pb-4 pt-1 border-t border-[#F0EBE2]">
                  <UpiQrCard
                    upiId={cafe.settings.upiId!}
                    payeeName={getEffectiveUpiPayeeName(cafe.settings)}
                    amount={myBill.total}
                    billId={formatBillNumber(myBill)}
                    heading="Dynamic UPI Payment QR"
                    showDeepLinkButton
                    helperNote="After paying, show the UPI confirmation screen at the counter to close your bill."
                  />
                </div>
              )}
            </section>
          )}

          {/* Live KOT Progress */}
          <section className="space-y-3">
            <h3 className="text-sm font-bold text-[#1C1613]">
              Kitchen &amp; Bar Status
            </h3>
            {myKots.map((kot) => {
              const stepIdx =
                kot.status === 'PENDING' ? 0 : kot.status === 'PREPARING' ? 1 : 2;
              const steps = ['Received', 'Preparing', 'Ready'];
              const estMins = getStationPrepEstimateMins(
                kot.station,
                todaySummary,
                cafe.settings
              );
              return (
                <div
                  key={kot.kot_id}
                  className="bg-white rounded-2xl border border-[#E7E2D8] p-4 space-y-3"
                >
                  <div className="space-y-1">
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
                          <span className="text-xs font-semibold text-[#C2410C]">
                            · Add-On
                          </span>
                        )}
                      </div>
                      <span
                        className={`text-xs font-bold shrink-0 ${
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

                    {kot.status === 'FINISHED' ? (
                      <p className="text-xs font-semibold text-[#15803D] flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        <span>Ready to serve</span>
                      </p>
                    ) : (
                      <p className="text-xs text-[#6E6359] flex items-center gap-1.5 tabular-nums">
                        <Clock className="w-3.5 h-3.5 text-[#9A4D1A] shrink-0" />
                        <span>
                          {kot.station === 'BARISTA' ? 'Barista' : 'Kitchen'} · Usually
                          ready in ~{estMins} mins
                        </span>
                      </p>
                    )}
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
                            className={`block text-xs ${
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
                    {item.taxExempt && billTaxCfg.taxMode !== 'NONE' && (
                      <span className="ml-1.5 text-[11px] font-medium text-[#6E6359]">
                        (0% GST)
                      </span>
                    )}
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
              {parcelCharge > 0 && (
                <div className="flex justify-between">
                  <span>Parcel Packaging Charge</span>
                  <span className="font-mono tabular-nums">{formatINR(parcelCharge)}</span>
                </div>
              )}
              {myBill.discount_amount > 0 && (
                <div className="flex justify-between text-[#15803D]">
                  <span>Discount</span>
                  <span className="font-mono tabular-nums">
                    -{formatINR(myBill.discount_amount)}
                  </span>
                </div>
              )}
              {billTaxCfg.taxMode === 'INCLUSIVE' && (
                <p className="text-[11px] text-[#6E6359] pt-0.5">
                  {getInclusiveTaxBannerText(billTaxCfg)}
                </p>
              )}
              {billTaxCfg.taxMode === 'EXCLUSIVE' && (
                <>
                  <div className="flex justify-between">
                    <span>CGST ({halfGstLabel})</span>
                    <span className="font-mono tabular-nums">{formatINR(myBill.cgst_amount)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>SGST ({halfGstLabel})</span>
                    <span className="font-mono tabular-nums">{formatINR(myBill.sgst_amount)}</span>
                  </div>
                </>
              )}
              <div className="flex justify-between text-base font-bold text-[#1C1613] pt-2 border-t border-[#EAE4D9]">
                <span>Total</span>
                <span className="font-mono tabular-nums">{formatINR(myBill.total)}</span>
              </div>
            </div>
          </section>
        </main>

        {/* Sticky 1-Tap Order Add-Ons CTA */}
        <div className="fixed bottom-0 left-0 right-0 z-30 bg-[#F7F5F0]/95 backdrop-blur-md border-t border-[#E7E2D8] p-3">
          <div className="max-w-3xl mx-auto">
            <button
              type="button"
              onClick={() => setView('MENU')}
              className="w-full min-h-[48px] rounded-xl bg-brand-accent text-white font-semibold text-sm flex items-center justify-center gap-2 shadow-md transition-transform active:scale-[0.98]"
            >
              <Plus className="w-4 h-4" />
              <span>Order Add-Ons (Same Bill)</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // VIEW 3: MOBILE-OPTIMIZED MENU (Category Photo Banners + Compact Rows + Menu FAB)
  // =========================================================================
  const hasOpenBill = !takeawayMode && Boolean(myBill && myBill.status === 'OPEN');
  const hasActiveTakeaway =
    takeawayMode &&
    Boolean(
      myBill &&
        (myBill.status === 'PENDING_APPROVAL' || myBill.status === 'OPEN')
    );
  const orderingDisabled = takeawayPaused;
  const hasBottomStickyBar = (!orderingDisabled && cartSummary.count > 0) || takeawayPaused;

  return (
    <div className={`min-h-screen bg-[#F7F5F0] ${hasBottomStickyBar ? 'pb-36' : 'pb-28'}`}>
      {/* Row 1: Slim Sticky Top Header */}
      <header className="sticky top-0 z-30 bg-[#F7F5F0]/95 backdrop-blur-md border-b border-[#E7E2D8]">
        <div className="max-w-4xl mx-auto px-3.5 min-h-[56px] py-1.5 flex items-center justify-between gap-2">
          <div className="min-w-0 flex-1 flex items-center gap-2">
            <h1 className="text-sm sm:text-base font-bold text-[#1C1613] truncate">
              {cafe.settings.cafeName}
            </h1>
            {takeawayMode ? (
              <span className="text-xs font-semibold text-brand-accent bg-brand-accent-soft border border-brand-accent-soft px-2 py-0.5 rounded-lg whitespace-nowrap shrink-0">
                Takeaway
              </span>
            ) : !tableLockedByQr && onChangeTable && !hasOpenBill ? (
              <button
                type="button"
                onClick={() => setShowTablePicker(true)}
                className="min-h-[44px] px-2.5 rounded-lg bg-brand-accent-soft border border-brand-accent-soft font-mono text-xs font-bold text-brand-accent shrink-0"
              >
                {tableId} ▾
              </button>
            ) : (
              <span className="font-mono text-xs font-bold text-brand-accent shrink-0">
                · {tableId}
              </span>
            )}
          </div>

          {takeawayMode ? (
            hasActiveTakeaway && myBill && (
              <button
                type="button"
                onClick={() => setView('TRACKER')}
                className="min-h-[44px] px-3 rounded-xl bg-[#1C1613] text-white text-xs font-semibold whitespace-nowrap shrink-0"
              >
                {myBill.token_number ? `Pass ${myBill.token_number}` : 'Pickup Pass'}
              </button>
            )
          ) : (
            <div className="flex items-center gap-1.5 shrink-0">
              {hasOpenBill && (
                <button
                  type="button"
                  onClick={() => setView('TRACKER')}
                  className="min-h-[44px] px-3 rounded-xl bg-[#1C1613] text-white text-xs font-semibold whitespace-nowrap shrink-0"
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
                className="min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-white text-xs font-medium text-[#1C1613] flex items-center gap-1.5 shrink-0 max-w-[120px]"
              >
                <User className="w-3.5 h-3.5 text-[#9A4D1A] shrink-0" />
                <span className="truncate">{guestName.split(' ')[0] || 'Guest'}</span>
              </button>
            </div>
          )}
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
              className="w-full min-h-[44px] pl-9 pr-3 rounded-xl bg-white border border-[#E2DACD] text-sm text-[#1C1613] placeholder-[#8C8277] focus:border-[#9A4D1A] outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => setVegOnly((v) => !v)}
            className={`min-h-[44px] px-3.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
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

      {/* Store Status Guard Banner when Online Takeaway is Paused */}
      {takeawayPaused && (
        <div className="max-w-4xl mx-auto px-3.5 pt-3">
          <div className="rounded-xl bg-[#FFFBEB] border border-amber-300 px-3.5 py-3 flex items-start gap-2.5 text-xs text-[#92400E]">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#B45309]" />
            <p className="font-medium leading-snug">
              Online takeaway ordering is currently paused — please order at the counter.
            </p>
          </div>
        </div>
      )}

      {/* Active Takeaway Pass Reminder */}
      {hasActiveTakeaway && myBill && (
        <div className="max-w-4xl mx-auto px-3.5 pt-3">
          <div className="rounded-xl bg-[#FAF3EC] border border-[#EBD8C3] px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
            <span className="text-[#1C1613] truncate">
              Active takeaway{' '}
              <strong className="font-mono whitespace-nowrap tabular-nums">
                {myBill.token_number ? `TOKEN ${myBill.token_number}` : formatBillNumber(myBill)}
              </strong>{' '}
              · {myBill.status === 'PENDING_APPROVAL' ? 'Awaiting confirmation' : 'In kitchen'}
            </span>
            <button
              type="button"
              onClick={() => setView('TRACKER')}
              className="font-bold text-[#9A4D1A] whitespace-nowrap shrink-0"
            >
              View Pass →
            </button>
          </div>
        </div>
      )}

      {/* Active Open Bill Slim Reminder (when adding on in Dine-In QR) */}
      {hasOpenBill && myBill && (
        <div className="max-w-4xl mx-auto px-3.5 pt-3">
          <div className="rounded-xl bg-[#FAF3EC] border border-[#EBD8C3] px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
            <span className="text-[#1C1613] truncate">
              Ordering add-ons for bill{' '}
              <strong className="font-mono whitespace-nowrap tabular-nums">
                {formatBillNumber(myBill)}
              </strong>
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

      {/* Main Bestsellers Strip + Category Photo Banners + Compact Dish Rows */}
      <main className="max-w-4xl mx-auto px-3.5 py-4 space-y-5">
        {!searchQuery.trim() && bestsellerItems.length > 0 && (
          <section aria-label="Bestsellers and Chef's Specials" className="space-y-2.5">
            <div className="flex items-center justify-between gap-2 px-0.5">
              <div className="flex items-center gap-1.5 min-w-0">
                <Star className="w-4 h-4 text-[#9A4D1A] fill-[#9A4D1A] shrink-0" />
                <h2 className="text-base font-bold text-[#1C1613] truncate">
                  Bestsellers
                </h2>
              </div>
              <span className="text-xs text-[#6E6359] whitespace-nowrap tabular-nums">
                {bestsellerItems.length} chef&apos;s picks
              </span>
            </div>

            <div className="flex gap-3 overflow-x-auto no-scrollbar pb-1 -mx-3.5 px-3.5 snap-x">
              {bestsellerItems.map((item) => {
                const qtyInCart = getItemCartCount(item.id);
                const hasMods = item.modifierGroups.length > 0;
                const firstEntry = cart.find((c) => c.menuItem.id === item.id);
                const pricing = getEffectiveItemPricing(item, categoryByName, nowClock);

                return (
                  <article
                    key={`best-${item.id}`}
                    className="w-52 sm:w-56 shrink-0 snap-start bg-white rounded-2xl border border-[#E7E2D8] p-3.5 flex flex-col justify-between gap-3 shadow-2xs"
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <DietaryMark dietary={item.dietary} />
                          <span className="text-xs text-[#6E6359] truncate">
                            {item.category}
                          </span>
                        </div>
                        {pricing.isDiscounted && (
                          <span className="text-xs font-bold px-1.5 py-0.5 rounded bg-[#FAF3EC] border border-[#EBD8C3] text-[#9A4D1A] shrink-0">
                            -{pricing.discountPercent}%
                          </span>
                        )}
                      </div>
                      <h3 className="text-sm font-bold text-[#1C1613] leading-snug line-clamp-2">
                        {item.name}
                      </h3>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#F0EBE2]">
                      <div className="flex items-baseline gap-1.5 min-w-0">
                        {pricing.isDiscounted ? (
                          <>
                            <span className="font-mono text-xs text-[#8C8277] line-through tabular-nums whitespace-nowrap">
                              {formatINR(pricing.originalPrice)}
                            </span>
                            <span className="font-mono text-sm font-bold text-[#9A4D1A] tabular-nums whitespace-nowrap">
                              {formatINR(pricing.effectivePrice)}
                            </span>
                          </>
                        ) : (
                          <span className="font-mono text-sm font-bold text-[#1C1613] tabular-nums whitespace-nowrap">
                            {formatINR(item.price)}
                          </span>
                        )}
                      </div>

                      {!orderingDisabled &&
                        (qtyInCart === 0 ? (
                          <button
                            type="button"
                            onClick={() => quickAddItem(item)}
                            className="min-h-[44px] px-4 rounded-xl border border-brand-accent bg-brand-accent-soft text-brand-accent hover:opacity-90 font-bold text-xs whitespace-nowrap shrink-0 transition-opacity"
                          >
                            ADD
                          </button>
                        ) : (
                          <div className="min-h-[44px] w-[86px] rounded-xl bg-[#1C1613] text-white flex items-center justify-between px-1 shrink-0">
                            <button
                              type="button"
                              aria-label={`Remove one ${item.name}`}
                              onClick={() =>
                                firstEntry && updateCartQty(firstEntry.cartKey, -1)
                              }
                              className="w-7 h-10 flex items-center justify-center"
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
                                  : firstEntry && updateCartQty(firstEntry.cartKey, 1)
                              }
                              className="w-7 h-10 flex items-center justify-center"
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        )}

        {activeCategories.length === 0 && scheduledCategories.length === 0 ? (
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
          <>
            {activeCategories.map((cat) => {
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
                    evaluation={cat.evaluation}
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
                        const pricing = getEffectiveItemPricing(item, categoryByName, nowClock);

                        return (
                          <article
                            key={item.id}
                            className={`px-3.5 py-3 flex items-center justify-between gap-3 md:border-b md:border-[#F0EBE2] ${
                              idx % 2 === 0 ? 'md:border-r md:border-[#F0EBE2]' : ''
                            } ${!item.inStock ? 'opacity-55 bg-[#FAF8F4]' : ''}`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-start gap-2">
                                <span className="mt-1 shrink-0">
                                  <DietaryMark dietary={item.dietary} />
                                </span>
                                <h3 className="text-[15px] font-semibold text-[#1C1613] leading-snug line-clamp-2 min-w-0">
                                  {item.name}
                                </h3>
                                {item.popular && (
                                  <span className="text-xs font-semibold text-[#9A4D1A] shrink-0 mt-0.5">
                                    · Popular
                                  </span>
                                )}
                              </div>

                              <p className="text-xs text-[#6E6359] mt-0.5 line-clamp-1">
                                {item.description}
                              </p>

                              <div className="mt-1.5 flex items-center flex-wrap gap-1.5">
                                {pricing.isDiscounted ? (
                                  <>
                                    <span className="font-mono text-xs text-[#8C8277] line-through tabular-nums">
                                      {formatINR(pricing.originalPrice)}
                                    </span>
                                    <span className="font-mono text-sm font-bold text-[#9A4D1A] tabular-nums">
                                      {formatINR(pricing.effectivePrice)}
                                    </span>
                                    <span className="text-xs font-bold px-1.5 py-0.5 rounded bg-[#FAF3EC] border border-[#EBD8C3] text-[#9A4D1A]">
                                      -{pricing.discountPercent}%
                                    </span>
                                  </>
                                ) : (
                                  <span className="font-mono text-sm font-bold text-[#1C1613] tabular-nums">
                                    {formatINR(item.price)}
                                  </span>
                                )}
                                {!orderingDisabled && hasMods && (
                                  <span className="text-xs text-[#8C8277]">
                                    · Customisable
                                  </span>
                                )}
                              </div>
                            </div>

                            {orderingDisabled ? (
                              !item.inStock && (
                                <div className="shrink-0">
                                  <span className="min-h-[36px] px-2.5 inline-flex items-center justify-center rounded-xl bg-[#EAE4D9] text-xs font-semibold text-[#6E6359]">
                                    Sold Out
                                  </span>
                                </div>
                              )
                            ) : (
                              <div className="shrink-0">
                                {!item.inStock ? (
                                  <span className="min-h-[38px] w-[88px] inline-flex items-center justify-center rounded-xl bg-[#EAE4D9] text-xs font-semibold text-[#6E6359]">
                                    Sold Out
                                  </span>
                                ) : qtyInCart === 0 ? (
                                  <button
                                    type="button"
                                    onClick={() => quickAddItem(item)}
                                    className="min-h-[44px] w-[88px] rounded-xl border border-brand-accent bg-brand-accent-soft text-brand-accent hover:opacity-90 font-bold text-xs transition-opacity"
                                  >
                                    ADD
                                  </button>
                                ) : (
                                  <div className="min-h-[44px] w-[88px] rounded-xl bg-[#1C1613] text-white flex items-center justify-between px-1">
                                    <button
                                      type="button"
                                      aria-label={`Remove one ${item.name}`}
                                      onClick={() =>
                                        firstEntry && updateCartQty(firstEntry.cartKey, -1)
                                      }
                                      className="w-7 h-10 flex items-center justify-center"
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
                                      className="w-7 h-10 flex items-center justify-center"
                                    >
                                      <Plus className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                )}
                              </div>
                            )}
                          </article>
                        );
                      })}
                    </div>
                  )}
                </section>
              );
            })}

            {/* Collapsed Out-of-Hours Footer Accordion (Scheduled for later today) */}
            {scheduledCategories.length > 0 && (
              <section
                id="scheduled-categories-section"
                className="scroll-mt-[112px] bg-white rounded-2xl border border-[#E7E2D8] overflow-hidden"
              >
                <button
                  type="button"
                  onClick={() => setShowScheduledAccordion((prev) => !prev)}
                  aria-expanded={showScheduledAccordion}
                  className="w-full min-h-[54px] px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-[#FAF8F4] transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-[#F3EFE8] border border-[#E2DACD] flex items-center justify-center shrink-0">
                      <Clock className="w-4 h-4 text-[#6E6359]" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-[#1C1613] truncate">
                        Scheduled for later today ({scheduledCategories.length}{' '}
                        {scheduledCategories.length === 1 ? 'category' : 'categories'})
                      </p>
                      <p className="text-xs text-[#6E6359] truncate">
                        Tap to preview upcoming menu hours
                      </p>
                    </div>
                  </div>
                  {showScheduledAccordion ? (
                    <ChevronUp className="w-4 h-4 text-[#6E6359] shrink-0" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-[#6E6359] shrink-0" />
                  )}
                </button>

                {showScheduledAccordion && (
                  <div className="border-t border-[#EAE4D9] divide-y divide-[#EAE4D9]">
                    {scheduledCategories.map((cat) => (
                      <div key={cat.name} className="bg-[#FAF8F4]">
                        <div className="px-4 py-3 flex items-center justify-between gap-2 border-b border-[#EFEAE0]">
                          <div className="min-w-0">
                            <h3 className="text-sm font-bold text-[#1C1613] truncate">
                              {cat.name}
                            </h3>
                            <p className="text-xs text-[#6E6359] mt-0.5">
                              Available {cat.evaluation.scheduleWindowText}
                              {cat.config?.schedule?.days
                                ? ` · ${formatDaysSummary(cat.config.schedule.days)}`
                                : ''}
                            </p>
                          </div>
                          <span className="text-xs font-semibold px-2 py-0.5 rounded-lg bg-[#EAE4D9] text-[#6E6359] shrink-0">
                            {cat.items.length} {cat.items.length === 1 ? 'dish' : 'dishes'}
                          </span>
                        </div>
                        <div className="divide-y divide-[#EFEAE0]">
                          {cat.items.map((item) => (
                            <div
                              key={item.id}
                              className="px-4 py-2.5 flex items-center justify-between gap-3 opacity-70"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-start gap-2">
                                  <span className="mt-1 shrink-0">
                                    <DietaryMark dietary={item.dietary} />
                                  </span>
                                  <p className="text-sm font-semibold text-[#1C1613] leading-snug line-clamp-2">
                                    {item.name}
                                  </p>
                                </div>
                                <p className="font-mono text-xs text-[#6E6359] mt-0.5 tabular-nums">
                                  {formatINR(item.price)}
                                </p>
                              </div>
                              <button
                                type="button"
                                disabled
                                className="min-h-[36px] px-2.5 rounded-xl bg-[#EAE4D9] text-xs font-semibold text-[#6E6359] cursor-not-allowed shrink-0"
                              >
                                Unavailable now
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}
          </>
        )}

        {/* Discreet Staff Login Link in Public Takeaway Footer */}
        {takeawayMode && (
          <footer className="pt-4 pb-2 space-y-2 border-t border-[#E7E2D8]">
            <p className="text-xs text-[#6E6359] flex items-center gap-1.5">
              <QrCode className="w-3.5 h-3.5 text-[#9A4D1A] shrink-0" />
              <span>Dining in? Scan the QR code on your table to order at your seat.</span>
            </p>
            <div className="flex items-center justify-between gap-3 text-xs text-[#6E6359]">
              <span className="truncate">{cafe.settings.address || cafe.settings.cafeName}</span>
              {onOpenStaffGate && (
                <button
                  type="button"
                  onClick={onOpenStaffGate}
                  className="min-h-[44px] px-3 text-xs font-medium text-[#6E6359] hover:text-[#1C1613] underline-offset-4 hover:underline shrink-0"
                >
                  Staff
                </button>
              )}
            </div>
          </footer>
        )}
      </main>

      {/* Floating Bottom-Right "Menu" Quick-Jump Button (Swiggy/Zomato Signature) */}
      <button
        type="button"
        onClick={() => setShowMenuJumpSheet(true)}
        style={{ bottom: hasBottomStickyBar ? '84px' : '20px' }}
        className="fixed right-4 z-30 min-h-[48px] px-4 rounded-full bg-[#1C1613] hover:bg-[#322721] text-white shadow-xl flex items-center gap-2 text-xs font-bold tracking-wide transition-transform active:scale-95"
      >
        <BookOpen className="w-4 h-4 text-[#F3B079]" />
        <span>Menu</span>
      </button>

      {/* Paused Online Takeaway Banner OR Sticky Bottom Cart Bar */}
      {takeawayPaused ? (
        <div className="fixed bottom-0 left-0 right-0 z-30 bg-[#FFFBEB]/95 backdrop-blur-md border-t border-amber-200 px-4 py-3 shadow-lg">
          <div className="max-w-4xl mx-auto min-h-[44px] flex items-center justify-center gap-2 text-center">
            <AlertTriangle className="w-4 h-4 text-[#B45309] shrink-0" />
            <p className="text-xs sm:text-sm font-semibold text-[#92400E]">
              Online takeaway ordering is currently paused — please order at the counter
            </p>
          </div>
        </div>
      ) : (
        cartSummary.count > 0 && (
          <div className="fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-md border-t border-[#E7E2D8] px-3.5 py-2.5 shadow-lg">
            <div className="max-w-4xl mx-auto">
              <button
                type="button"
                onClick={() => {
                  setOrderError('');
                  setShowCartSheet(true);
                }}
                className="w-full min-h-[48px] px-4 rounded-xl bg-brand-accent text-white flex items-center justify-between gap-3 transition-transform active:scale-[0.99]"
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
                  {takeawayMode ? 'Takeaway Cart →' : 'View Cart →'}
                </span>
              </button>
            </div>
          </div>
        )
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
                  {activeCategories.length} orderable{' '}
                  {activeCategories.length === 1 ? 'category' : 'categories'} · {activeDishesCount} dishes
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
                  <p className="px-3 text-xs font-bold text-[#9A4D1A]">
                    Kitchen &amp; Classics
                  </p>
                  {jumpCategoriesLatest.map((c) => (
                    <button
                      key={c.name}
                      type="button"
                      onClick={() => jumpToCategory(c.name)}
                      className="w-full min-h-[44px] px-3 rounded-xl hover:bg-[#F7F5F0] active:bg-[#FAF3EC] flex items-center justify-between gap-2 text-sm text-[#1C1613]"
                    >
                      <span className="font-medium truncate flex items-center gap-1.5 min-w-0">
                        <span className="truncate">{c.name}</span>
                        {c.evaluation.isHappyHourActive && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[#FAF3EC] border border-[#EBD8C3] text-xs font-bold text-[#9A4D1A] shrink-0">
                            <Zap className="w-2.5 h-2.5" />
                            {c.evaluation.happyHourDiscountPercent}% OFF
                          </span>
                        )}
                      </span>
                      <span className="font-mono text-xs text-[#6E6359] tabular-nums shrink-0">
                        {c.items.length}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {jumpCategoriesArchive.length > 0 && (
                <div className="space-y-1 pt-2 border-t border-[#EAE4D9]">
                  <p className="px-3 text-xs font-bold text-[#9A4D1A]">
                    Tandoori, Rotti, Juices &amp; Shakes
                  </p>
                  {jumpCategoriesArchive.map((c) => (
                    <button
                      key={c.name}
                      type="button"
                      onClick={() => jumpToCategory(c.name)}
                      className="w-full min-h-[44px] px-3 rounded-xl hover:bg-[#F7F5F0] active:bg-[#FAF3EC] flex items-center justify-between gap-2 text-sm text-[#1C1613]"
                    >
                      <span className="font-medium truncate flex items-center gap-1.5 min-w-0">
                        <span className="truncate">{c.name}</span>
                        {c.evaluation.isHappyHourActive && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[#FAF3EC] border border-[#EBD8C3] text-xs font-bold text-[#9A4D1A] shrink-0">
                            <Zap className="w-2.5 h-2.5" />
                            {c.evaluation.happyHourDiscountPercent}% OFF
                          </span>
                        )}
                      </span>
                      <span className="font-mono text-xs text-[#6E6359] tabular-nums shrink-0">
                        {c.items.length}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {scheduledCategories.length > 0 && (
                <div className="pt-2 border-t border-[#EAE4D9]">
                  <button
                    type="button"
                    onClick={jumpToScheduledSection}
                    className="w-full min-h-[44px] px-3 rounded-xl bg-[#FAF8F4] hover:bg-[#F3EFE8] flex items-center justify-between gap-2 text-xs text-[#6E6359]"
                  >
                    <span className="flex items-center gap-1.5 font-semibold">
                      <Clock className="w-3.5 h-3.5" />
                      Scheduled for later today
                    </span>
                    <span className="font-mono font-bold tabular-nums">
                      {scheduledCategories.length}
                    </span>
                  </button>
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
                aria-label="Close guest details"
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
                aria-label="Close table selector"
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
      {customizingItem && (() => {
        const pricing = getEffectiveItemPricing(customizingItem, categoryByName, nowClock);
        return (
          <ItemCustomizerSheet
            item={customizingItem}
            effectiveBasePrice={pricing.effectivePrice}
            promoLabel={pricing.promoLabel}
            onClose={() => setCustomizingItem(null)}
            onConfirm={addToCart}
          />
        );
      })()}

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
                  {takeawayMode
                    ? 'Takeaway Order'
                    : hasOpenBill
                    ? 'Add-On Cart'
                    : `Your Order · ${tableId}`}
                </h3>
                <p className="text-xs text-[#6E6359]">
                  {takeawayMode
                    ? 'Pay at counter upon pickup'
                    : cafe.settings.paymentMode === 'PREPAID_UPI_DEMO' && !hasOpenBill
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
                        {ci.menuItem.taxExempt && cartSummary.taxMode !== 'NONE' && (
                          <span className="text-[11px] font-medium text-[#6E6359] whitespace-nowrap shrink-0">
                            (0% GST)
                          </span>
                        )}
                      </div>
                      {ci.modifiers.length > 0 && (
                        <p className="text-xs text-[#6E6359] mt-0.5">
                          {ci.modifiers.map((m) => m.optionLabel).join(' · ')}
                        </p>
                      )}
                      {ci.promoLabel && (
                        <p className="text-xs font-semibold text-[#9A4D1A] mt-0.5">
                          ⚡ {ci.promoLabel}
                        </p>
                      )}
                      {ci.note && (
                        <p className="text-xs italic text-[#9A4D1A] mt-0.5">
                          Note: {ci.note}
                        </p>
                      )}
                      <div className="flex items-center gap-1.5 mt-1">
                        {ci.originalUnitPrice && ci.originalUnitPrice > ci.unitPrice && (
                          <span className="font-mono text-xs text-[#8C8277] line-through tabular-nums">
                            {formatINR(ci.originalUnitPrice * ci.quantity)}
                          </span>
                        )}
                        <p className="font-mono text-xs font-semibold text-[#1C1613] tabular-nums">
                          {formatINR(ci.unitPrice * ci.quantity)}
                        </p>
                      </div>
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
                    {upsellItems.map((up) => {
                      const upPricing = getEffectiveItemPricing(up, categoryByName, nowClock);
                      return (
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
                            <div className="flex items-center gap-1.5 mt-1">
                              {upPricing.isDiscounted ? (
                                <>
                                  <span className="font-mono text-xs text-[#8C8277] line-through tabular-nums">
                                    {formatINR(upPricing.originalPrice)}
                                  </span>
                                  <span className="font-mono text-xs font-bold text-[#9A4D1A] tabular-nums">
                                    {formatINR(upPricing.effectivePrice)}
                                  </span>
                                </>
                              ) : (
                                <p className="font-mono text-xs text-[#6E6359] tabular-nums">
                                  {formatINR(up.price)}
                                </p>
                              )}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => quickAddItem(up)}
                            className="min-h-[36px] w-full rounded-lg border border-[#9A4D1A] text-[#9A4D1A] hover:bg-[#9A4D1A] hover:text-white text-xs font-semibold transition-colors"
                          >
                            + Add
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Pickup Time Selector & Guest Pickup Details (Takeaway Mode Only) */}
              {takeawayMode && (
                <div className="space-y-4 pt-2 border-t border-[#EAE4D9]">
                  <div className="space-y-2">
                    <label className="block text-xs font-bold text-[#1C1613]">
                      When would you like to pick up?
                    </label>
                    <div className="grid grid-cols-3 gap-2">
                      {PICKUP_TIME_OPTIONS.map((option) => (
                        <button
                          key={option}
                          type="button"
                          onClick={() => setPickupTimeLabel(option)}
                          className={`min-h-[44px] px-2 rounded-xl border text-xs font-semibold transition-colors ${
                            pickupTimeLabel === option
                              ? 'bg-[#1C1613] border-[#1C1613] text-white'
                              : 'bg-[#FBF9F5] border-[#E2DACD] text-[#1C1613] hover:bg-[#F3EFE8]'
                          }`}
                        >
                          {option}
                        </button>
                      ))}
                    </div>
                  </div>

                  {hasValidTakeawayProfile && !editingTakeawayProfile ? (
                    <div className="rounded-xl bg-[#FAF8F4] border border-[#E7E2D8] px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                      <span className="text-[#1C1613] truncate">
                        Ordering as <strong>{guestName}</strong> ·{' '}
                        <span className="font-mono tabular-nums">{guestPhone}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setEditingTakeawayProfile(true)}
                        className="font-bold text-[#9A4D1A] hover:underline whitespace-nowrap shrink-0"
                      >
                        Change
                      </button>
                    </div>
                  ) : (
                    <div className="rounded-xl bg-[#FAF8F4] border border-[#E7E2D8] p-3.5 space-y-2.5">
                      <p className="text-xs font-bold text-[#1C1613]">
                        Pickup Details (saved on your phone for next time)
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <input
                          type="text"
                          autoComplete="name"
                          value={guestName}
                          onChange={(e) => {
                            setGuestName(e.target.value);
                            setOrderError('');
                          }}
                          placeholder="Your Name"
                          aria-label="Your Name"
                          className="w-full min-h-[44px] px-3.5 rounded-xl border border-[#E2DACD] bg-white text-sm text-[#1C1613] placeholder-[#9B9084] outline-none focus:border-[#9A4D1A]"
                        />
                        <input
                          type="tel"
                          inputMode="numeric"
                          autoComplete="tel-national"
                          maxLength={10}
                          value={guestPhone}
                          onChange={(e) => {
                            setGuestPhone(e.target.value.replace(/\D/g, '').slice(0, 10));
                            setOrderError('');
                          }}
                          placeholder="10-digit Mobile Number"
                          aria-label="10-digit Mobile Number"
                          className="w-full min-h-[44px] px-3.5 rounded-xl border border-[#E2DACD] bg-white font-mono text-sm text-[#1C1613] placeholder-[#9B9084] outline-none focus:border-[#9A4D1A] tabular-nums"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="rounded-xl bg-[#F7F5F0] border border-[#EAE4D9] p-4 space-y-1.5 text-xs text-[#6E6359]">
                {cartSummary.promoSavings > 0 && (
                  <div className="flex justify-between text-[#15803D] font-semibold">
                    <span>Happy Hour Savings</span>
                    <span className="font-mono tabular-nums">
                      -{formatINR(cartSummary.promoSavings)}
                    </span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span>Item Subtotal</span>
                  <span className="font-mono tabular-nums text-[#1C1613]">
                    {formatINR(cartSummary.subtotal)}
                  </span>
                </div>
                {takeawayMode && cartSummary.parcelCharge > 0 && (
                  <div className="flex justify-between">
                    <span>Parcel Packaging Charge</span>
                    <span className="font-mono tabular-nums text-[#1C1613]">
                      {formatINR(cartSummary.parcelCharge)}
                    </span>
                  </div>
                )}
                {cartSummary.taxMode === 'EXCLUSIVE' && (
                  <>
                    <div className="flex justify-between">
                      <span>CGST ({formatHalfGstRate(cartSummary.gstRatePercent)})</span>
                      <span className="font-mono tabular-nums">
                        {formatINR(cartSummary.cgst)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span>SGST ({formatHalfGstRate(cartSummary.gstRatePercent)})</span>
                      <span className="font-mono tabular-nums">
                        {formatINR(cartSummary.sgst)}
                      </span>
                    </div>
                  </>
                )}
                {cartSummary.taxMode === 'INCLUSIVE' && (
                  <p className="text-[11px] text-[#6E6359] pt-0.5">
                    {getInclusiveTaxBannerText({
                      taxMode: cartSummary.taxMode,
                      gstRatePercent: cartSummary.gstRatePercent,
                    })}
                  </p>
                )}
                <div className="flex justify-between text-base font-bold text-[#1C1613] pt-2 border-t border-[#E2DACD]">
                  <span>{takeawayMode ? 'Pay at Counter' : 'To Pay'}</span>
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
              {showUpiConfirm && !takeawayMode ? (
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
                  disabled={placingOrder || cart.length === 0 || takeawayPaused}
                  onClick={handlePlaceOrderClick}
                  className="w-full min-h-[50px] px-5 rounded-xl bg-[#1C1613] hover:bg-[#322721] disabled:opacity-50 text-white font-semibold text-sm flex items-center justify-between transition-transform active:scale-[0.99]"
                >
                  <span>
                    {placingOrder
                      ? 'Placing Order...'
                      : takeawayMode
                      ? 'Place Takeaway Order'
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

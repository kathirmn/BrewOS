import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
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
  Loader2,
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
  fetchBillOnceStrict,
  fetchTodayDailySummaryOnce,
  findActiveOnlineTakeawayForPhoneOnce,
  IS_FIREBASE_LIVE,
  placeOrderAtomic,
  recoverCustomerSession,
  setSavedTableBillId,
} from '../../services/db';
import { ensureGuestAnonymousAuth } from '../../services/auth';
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
import { BrewOSWatermark } from '../BrewOSWatermark';
import { DietaryMark } from '../shared/DietaryMark';
import { CafeUninitializedState } from '../shared/ErrorBoundary';
import { ItemCustomizerSheet } from '../shared/ItemCustomizerSheet';
import { UpiQrCard } from '../shared/UpiQrCard';
import {
  CartUpsellMiniCard,
  OrderProgressRail,
  SwiggyBestsellersCarousel,
  SwiggyDishRow,
} from './SwiggyMenuElements';

interface CustomerPortalProps {
  tableId: string;
  tableLockedByQr: boolean;
  takeawayMode?: boolean;
  onOpenStaffGate?: () => void;
  onChangeTable?: (nextTableId: string) => void;
}

type CustomerView = 'ENTRY' | 'MENU' | 'TRACKER';
type DietFilter = 'ALL' | 'VEG' | 'NON_VEG';

function slugifyCategory(name: string): string {
  return `cat-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
}

export function CustomerPortal({
  tableId,
  tableLockedByQr,
  takeawayMode = false,
  onOpenStaffGate,
  onChangeTable,
}: CustomerPortalProps) {
  const {
    cafe,
    cafeMissing,
    myBill,
    myKots,
    setMyBillId,
    seedMyBill,
    myBillId,
    guestUid,
    guestAuthReady,
  } = usePortalData();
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

  // Menu, Device-Clock Scheduling & Quick Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [dietFilter, setDietFilter] = useState<DietFilter>('ALL');
  const [bestsellersOnly, setBestsellersOnly] = useState(false);
  const [happyHourOnly, setHappyHourOnly] = useState(false);
  const [collapsedCategories, setCollapsedCategories] = useState<Record<string, boolean>>({});
  const [activeCategoryName, setActiveCategoryName] = useState<string>('');
  const [showScheduledAccordion, setShowScheduledAccordion] = useState(false);
  const [showMenuJumpSheet, setShowMenuJumpSheet] = useState(false);
  const [customizingItem, setCustomizingItem] = useState<MenuItem | null>(null);
  const [cartBumpKey, setCartBumpKey] = useState(0);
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
    if (!cafeReady || !guestAuthReady) return;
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

      // Ensure Firebase Anonymous Auth UID is initialized before reading protected bill docs
      const effectiveUid =
        guestUid || (IS_FIREBASE_LIVE ? await ensureGuestAnonymousAuth() : null);
      if (cancelled) return;

      if (takeawayMode) {
        // Check for an active online takeaway order saved on this phone (1 getDoc max)
        const savedTakeawayId = getActiveTakeawayBillId();
        if (savedTakeawayId) {
          if (!IS_FIREBASE_LIVE || effectiveUid) {
            const lookup = await fetchBillOnceStrict(savedTakeawayId);
            if (cancelled) return;
            if (
              lookup.status === 'FOUND' &&
              (lookup.bill.status === 'PENDING_APPROVAL' ||
                lookup.bill.status === 'OPEN')
            ) {
              seedMyBill(lookup.bill);
              if (lookup.bill.customer_name) setGuestName(lookup.bill.customer_name);
              if (lookup.bill.customer_phone) setGuestPhone(lookup.bill.customer_phone);
              setView('TRACKER');
              setBooting(false);
              return;
            }
            // Only clear cached activeTakeawayBillId when missing, PAID, or CANCELLED
            if (
              lookup.status === 'NOT_FOUND' ||
              (lookup.status === 'FOUND' &&
                (lookup.bill.status === 'PAID' ||
                  lookup.bill.status === 'CANCELLED'))
            ) {
              setActiveTakeawayBillId(null);
            }
          }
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
        effectiveUid
      );
      if (cancelled) return;

      if (activeBill && activeBill.status === 'OPEN') {
        seedMyBill(activeBill);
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
    guestAuthReady,
    takeawayMode,
    cartStorageKey,
    tableId,
    dailyPinEnabled,
    dailyPinCode,
    guestUid,
    setMyBillId,
    seedMyBill,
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

  const hasNonVegItems = useMemo(
    () => menuItems.some((item) => item.dietary === 'NON_VEG' || item.dietary === 'EGG'),
    [menuItems]
  );

  const hasActiveHappyHour = useMemo(
    () =>
      resolvedCategories.some(
        (cfg) => evaluateCategoryStatus(cfg, nowClock).isHappyHourActive
      ),
    [resolvedCategories, nowClock]
  );

  const hasAnyBestseller = useMemo(
    () => menuItems.some((item) => item.inStock && (item.popular || item.isFeatured)),
    [menuItems]
  );

  const filteredMenu = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return menuItems.filter((item) => {
      if (dietFilter === 'VEG' && item.dietary !== 'VEG') return false;
      if (dietFilter === 'NON_VEG' && item.dietary === 'VEG') return false;
      if (bestsellersOnly && !(item.popular || item.isFeatured)) return false;
      if (happyHourOnly) {
        const pricing = getEffectiveItemPricing(item, categoryByName, nowClock);
        if (!pricing.isDiscounted) return false;
      }
      if (q) {
        return (
          item.name.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q) ||
          item.description.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [menuItems, dietFilter, bestsellersOnly, happyHourOnly, searchQuery, categoryByName, nowClock]);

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

  // Track currently visible category section for active highlight in Menu Book sheet
  useEffect(() => {
    if (view !== 'MENU' || activeCategories.length === 0) return;
    setActiveCategoryName((prev) =>
      prev && activeCategories.some((c) => c.name === prev)
        ? prev
        : activeCategories[0].name
    );

    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible.length > 0) {
          const catName = visible[0].target.getAttribute('data-category-name');
          if (catName) setActiveCategoryName(catName);
        }
      },
      { rootMargin: '-120px 0px -65% 0px', threshold: 0.05 }
    );

    for (const cat of activeCategories) {
      const el = document.getElementById(slugifyCategory(cat.name));
      if (el) observer.observe(el);
    }

    return () => observer.disconnect();
  }, [view, activeCategories]);

  const bestsellerItems = useMemo(() => {
    return menuItems
      .filter((item) => {
        if (!item.inStock) return false;
        if (!(item.popular || item.isFeatured || item.isUpsell)) return false;
        if (dietFilter === 'VEG' && item.dietary !== 'VEG') return false;
        if (dietFilter === 'NON_VEG' && item.dietary === 'VEG') return false;
        return getEffectiveItemPricing(item, categoryByName, nowClock).isAvailable;
      })
      .sort((a, b) => {
        const aScore = (a.isFeatured || a.popular ? 2 : 0) + (a.isUpsell ? 1 : 0);
        const bScore = (b.isFeatured || b.popular ? 2 : 0) + (b.isUpsell ? 1 : 0);
        return bScore - aScore;
      })
      .slice(0, 10);
  }, [menuItems, dietFilter, categoryByName, nowClock]);

  const storePrepEtaLabel = useMemo(() => {
    if (!cafe) return '~12–15 mins';
    const baristaEst = getStationPrepEstimateMins('BARISTA', todaySummary, cafe.settings);
    const kitchenEst = getStationPrepEstimateMins('KITCHEN', todaySummary, cafe.settings);
    const low = Math.min(baristaEst, kitchenEst);
    const high = Math.max(baristaEst, kitchenEst);
    return low === high ? `~${low} mins` : `~${low}–${high} mins`;
  }, [cafe, todaySummary]);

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
    setActiveCategoryName(categoryName);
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
    setCartBumpKey((k) => k + 1);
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
    if (delta > 0) {
      setCartBumpKey((k) => k + 1);
    }
    setCart((prev) =>
      prev
        .map((c) =>
          c.cartKey === cartKey ? { ...c, quantity: c.quantity + delta } : c
        )
        .filter((c) => c.quantity > 0)
    );
  };

  const handleDecrementMenuItem = (item: MenuItem) => {
    const matches = cart.filter((c) => c.menuItem.id === item.id);
    if (matches.length === 0) return;
    if (matches.length > 1) {
      setShowCartSheet(true);
      return;
    }
    updateCartQty(matches[0].cartKey, -1);
  };

  const handleIncrementMenuItem = (item: MenuItem) => {
    if (item.modifierGroups.length > 0) {
      setCustomizingItem(item);
      return;
    }
    const match = cart.find((c) => c.menuItem.id === item.id);
    if (match) {
      updateCartQty(match.cartKey, 1);
    } else {
      quickAddItem(item);
    }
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
        const activeGuestUid =
          guestUid || (IS_FIREBASE_LIVE ? await ensureGuestAnonymousAuth() : undefined);
        // Anti-spam guard: max 1 active unpaid online takeaway per phone/device
        const existingActive = await findActiveOnlineTakeawayForPhoneOnce(
          cleanPhone,
          activeGuestUid
        );
        if (existingActive) {
          setActiveTakeawayBillId(existingActive.bill_id);
          seedMyBill(existingActive);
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
          guestUid: activeGuestUid,
        });

        setActiveTakeawayBillId(bill.bill_id);
        seedMyBill(bill);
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

  if (cafeMissing) {
    return <CafeUninitializedState theme="light" />;
  }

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
      <div className="min-h-screen bg-[#F7F5F0] flex flex-col justify-center items-center px-4 py-6 sm:py-10 gap-5">
        <div className="brewos-card-enter w-full max-w-md bg-white rounded-3xl border border-[#EAE4D9] overflow-hidden shadow-[0_12px_36px_rgba(28,22,19,0.08)]">
          {/* Airy Hospitality Arrival Header */}
          <div className="bg-[#241A15] text-white px-5 py-5 sm:px-6 sm:py-6 space-y-4">
            <div className="flex items-start gap-3.5">
              {showLogoImg ? (
                <img
                  src={logoUrl}
                  alt={cafe.settings.cafeName}
                  referrerPolicy="no-referrer"
                  onError={() => setLogoFailed(true)}
                  className="w-13 h-13 rounded-2xl object-cover border border-white/15 bg-white/10 shrink-0"
                />
              ) : (
                <div className="w-13 h-13 rounded-2xl bg-brand-accent border border-white/20 text-white font-display font-bold text-lg tracking-wide flex items-center justify-center shrink-0 shadow-sm">
                  {cafeInitials}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <h1 className="font-display text-xl sm:text-2xl font-bold text-white leading-tight line-clamp-2">
                  {cafe.settings.cafeName}
                </h1>
                {cafe.settings.tagline && (
                  <p className="text-xs text-[#E4D8CC] mt-1 line-clamp-2 leading-relaxed">
                    {cafe.settings.tagline}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 pt-3 border-t border-white/10">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-brand-accent text-white text-xs font-bold whitespace-nowrap tabular-nums shadow-xs">
                <Utensils className="w-3 h-3 shrink-0" />
                <span>Seated at Table {tableId}</span>
              </span>
              <span className="text-xs font-medium text-[#D6C6B8] truncate">
                {cachedExists ? 'Daily PIN Verification' : 'Welcome to your table'}
              </span>
            </div>
          </div>

          <form onSubmit={handleEntrySubmit} className="p-5 sm:p-6 space-y-4">
            <div>
              <label
                htmlFor="guest-name"
                className="block text-xs font-semibold text-[#3F362E] mb-1.5"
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
                className="w-full min-h-[46px] px-4 rounded-xl border border-[#E2DACD] bg-[#FAF8F4] text-sm text-[#1C1613] placeholder-[#9B9084] focus:border-brand-accent focus:bg-white outline-none transition-colors"
              />
            </div>

            <div>
              <label
                htmlFor="guest-phone"
                className="block text-xs font-semibold text-[#3F362E] mb-1.5"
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
                className="w-full min-h-[46px] px-4 rounded-xl border border-[#E2DACD] bg-[#FAF8F4] font-mono text-sm text-[#1C1613] placeholder-[#9B9084] focus:border-brand-accent focus:bg-white outline-none transition-colors tabular-nums"
              />
              <p className="text-xs text-[#6E6359] mt-1.5 leading-relaxed">
                Saved on your phone so you won&apos;t be asked again on future visits.
              </p>
            </div>

            {dailyPinEnabled && (
              <div>
                <label
                  htmlFor="table-pin"
                  className="block text-xs font-semibold text-[#3F362E] mb-1.5"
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
                  className="w-full min-h-[46px] px-4 rounded-xl border border-[#E2DACD] bg-[#FAF8F4] font-mono text-base tracking-[0.25em] text-[#1C1613] focus:border-brand-accent focus:bg-white outline-none tabular-nums"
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
              className="w-full min-h-[50px] px-5 rounded-2xl bg-brand-accent text-white font-bold text-sm flex items-center justify-center gap-2 shadow-md transition-transform active:scale-[0.98]"
            >
              <span>Explore Menu</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        </div>

        <BrewOSWatermark variant="light" />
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

            <div className="pt-3 flex justify-center">
              <BrewOSWatermark variant="light" />
            </div>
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
            <section className="brewos-card-enter bg-white rounded-3xl border border-[#E7E2D8] overflow-hidden shadow-sm">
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
                  <span className="inline-flex items-center gap-2 text-xs font-semibold tracking-wide text-white/90">
                    {!isCancelled && (
                      <span
                        className={`w-2 h-2 rounded-full ${
                          allKotsReady
                            ? 'bg-emerald-200 animate-pulse'
                            : isPendingApproval
                            ? 'bg-amber-300 animate-pulse'
                            : 'bg-orange-400 animate-pulse'
                        }`}
                        aria-hidden="true"
                      />
                    )}
                    <span>
                      {isCancelled
                        ? 'Order Cancelled'
                        : allKotsReady
                        ? 'Live · Ready for Pickup'
                        : isPendingApproval
                        ? 'Live · Awaiting Confirmation'
                        : 'Live · Kitchen Preparing'}
                    </span>
                  </span>
                  <span className="font-mono text-xs font-bold px-2.5 py-1 rounded-lg bg-white/15 tabular-nums whitespace-nowrap">
                    {formatBillNumber(myBill)}
                  </span>
                </div>

                <div className="mt-3.5 flex items-end justify-between gap-3">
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
                    <span className="block text-xs text-white/75">Pay at Counter</span>
                    <span className="font-mono text-xl font-bold tabular-nums">
                      {formatINR(myBill.total)}
                    </span>
                  </div>
                </div>

                {!isCancelled && !allKotsReady && (
                  <div className="mt-3.5 pt-3 border-t border-white/15 flex items-center justify-between gap-2 text-xs text-white/85">
                    <span className="inline-flex items-center gap-1.5 font-medium tabular-nums">
                      <Clock className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                      <span>Est. prep {storePrepEtaLabel}</span>
                    </span>
                    <span className="text-white/70">Updates live</span>
                  </div>
                )}
              </div>

              {/* Smooth 3-Step Visual Progress Rail + State-Aware Status Strip */}
              <div className="p-4 sm:p-5 space-y-4">
                {!isCancelled && (
                  <OrderProgressRail
                    activeStep={
                      isPendingApproval
                        ? 0
                        : allKotsReady
                        ? 2
                        : myKots.some((k) => k.status === 'PREPARING' || k.status === 'FINISHED')
                        ? 1
                        : 1
                    }
                    receivedLabel={isPendingApproval ? 'Awaiting' : 'Received'}
                  />
                )}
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

            <div className="pt-3 flex justify-center">
              <BrewOSWatermark variant="light" />
            </div>
          </main>
        </div>
      );
    }

    const dineInAllReady =
      myKots.length > 0 && myKots.every((k) => k.status === 'FINISHED');
    const dineInPreparing =
      !dineInAllReady &&
      myKots.some((k) => k.status === 'PREPARING' || k.status === 'FINISHED');
    const dineInRailStep: 0 | 1 | 2 = dineInAllReady
      ? 2
      : dineInPreparing
      ? 1
      : 0;

    return (
      <div className="min-h-screen bg-[#F7F5F0] pb-28">
        <header className="sticky top-0 z-30 bg-white/90 backdrop-blur-md border-b border-[#EAE4D9]">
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
              className="min-h-[44px] px-3.5 rounded-xl bg-brand-accent-soft border border-brand-accent-soft text-xs font-semibold text-brand-accent whitespace-nowrap shrink-0"
            >
              View Menu
            </button>
          </div>
        </header>

        <main className="max-w-3xl mx-auto px-4 py-4 space-y-4">
          {serviceToast && (
            <div className="brewos-fade-in bg-[#1C1613] text-white text-xs font-medium px-4 py-3 rounded-xl flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>{serviceToast}</span>
            </div>
          )}

          {/* High-Contrast Live Dine-In Hero Status Card */}
          <div className="brewos-card-enter bg-white rounded-3xl border border-[#EAE4D9] overflow-hidden shadow-sm">
            <div
              className={`px-5 py-4 text-white ${
                dineInAllReady ? 'bg-[#15803D]' : 'bg-[#241A15]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-xs font-semibold text-white/90">
                  <span
                    className={`w-2 h-2 rounded-full animate-pulse ${
                      dineInAllReady ? 'bg-emerald-200' : 'bg-orange-400'
                    }`}
                    aria-hidden="true"
                  />
                  <span>
                    {dineInAllReady
                      ? 'Live · Ready to Serve'
                      : dineInPreparing
                      ? 'Live · Preparing at Station'
                      : 'Live · Order Received'}
                  </span>
                </span>
                <span className="font-mono text-xs font-bold px-2.5 py-1 rounded-lg bg-white/15 tabular-nums whitespace-nowrap">
                  Table {myBill.table_id} · {formatBillNumber(myBill)}
                </span>
              </div>

              <div className="mt-3 flex items-end justify-between gap-3">
                <div>
                  <h2 className="font-display text-xl sm:text-2xl font-bold leading-tight">
                    {dineInAllReady
                      ? 'Your order is ready!'
                      : 'Preparing your order'}
                  </h2>
                  <p className="text-xs text-white/80 mt-1 inline-flex items-center gap-1.5 tabular-nums">
                    <Clock className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                    <span>
                      {dineInAllReady
                        ? 'Being brought to your table shortly'
                        : `Est. prep ${storePrepEtaLabel}`}
                    </span>
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <span className="block text-xs text-white/75">Bill Total</span>
                  <span className="font-mono text-xl font-bold tabular-nums">
                    {formatINR(myBill.total)}
                  </span>
                </div>
              </div>
            </div>

            <div className="p-4 sm:p-5 space-y-4">
              <OrderProgressRail activeStep={dineInRailStep} />

              <div className="pt-3 border-t border-[#EAE4D9] grid grid-cols-3 gap-2">
                <button
                  type="button"
                  disabled={sendingService !== null}
                  onClick={() => handleServiceRequest('WATER', 'Water')}
                  className="min-h-[44px] px-2 rounded-xl border border-[#E2DACD] bg-[#FAF8F4] hover:bg-[#F3EFE8] active:scale-[0.98] text-xs font-semibold text-[#1C1613] flex items-center justify-center gap-1.5 transition-all"
                >
                  <Droplets className="w-3.5 h-3.5 text-[#0369A1] shrink-0" />
                  <span className="truncate">Water</span>
                </button>
                <button
                  type="button"
                  disabled={sendingService !== null}
                  onClick={() => handleServiceRequest('WAITER', 'Call Waiter')}
                  className="min-h-[44px] px-2 rounded-xl border border-[#E2DACD] bg-[#FAF8F4] hover:bg-[#F3EFE8] active:scale-[0.98] text-xs font-semibold text-[#1C1613] flex items-center justify-center gap-1.5 transition-all"
                >
                  <BellRing className="w-3.5 h-3.5 text-brand-accent shrink-0" />
                  <span className="truncate">Waiter</span>
                </button>
                <button
                  type="button"
                  disabled={sendingService !== null}
                  onClick={() => handleServiceRequest('BILL', 'Ask for Bill')}
                  className="min-h-[44px] px-2 rounded-xl border border-[#E2DACD] bg-[#FAF8F4] hover:bg-[#F3EFE8] active:scale-[0.98] text-xs font-semibold text-[#1C1613] flex items-center justify-center gap-1.5 transition-all"
                >
                  <Receipt className="w-3.5 h-3.5 text-[#15803D] shrink-0" />
                  <span className="truncate">Bill</span>
                </button>
              </div>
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

          <div className="pt-3 flex justify-center">
            <BrewOSWatermark variant="light" />
          </div>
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
  // VIEW 3: SWIGGY-INSPIRED CUSTOMER MENU (Store Identity + Frosted Bar + Carousel + Editorial Rows)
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
  const anyQuickFilterActive =
    dietFilter !== 'ALL' || bestsellersOnly || happyHourOnly || Boolean(searchQuery.trim());
  const logoUrl = cafe.settings.logoUrl?.trim() || '';
  const showLogoImg = Boolean(logoUrl) && !logoFailed;
  const cafeInitials = getCafeInitials(cafe.settings.cafeName);

  const resetAllFilters = () => {
    setSearchQuery('');
    setDietFilter('ALL');
    setBestsellersOnly(false);
    setHappyHourOnly(false);
  };

  return (
    <div className="min-h-screen bg-[#F7F5F0] pb-36">
      {/* Top Store Identity Card (Scrolls Away Cleanly) */}
      <div className="bg-white border-b border-[#EFEAE0]">
        <div className="max-w-5xl mx-auto px-4 pt-4 pb-3.5 space-y-3">
          <div className="flex items-start justify-between gap-3">
            {/* Cafe Crest + 2-line-safe Name & Tagline */}
            <div className="flex items-start gap-3 min-w-0 flex-1">
              {showLogoImg ? (
                <img
                  src={logoUrl}
                  alt={cafe.settings.cafeName}
                  referrerPolicy="no-referrer"
                  onError={() => setLogoFailed(true)}
                  className="w-12 h-12 rounded-2xl object-cover border border-[#EAE4D9] bg-[#FAF8F4] shrink-0"
                />
              ) : (
                <div className="w-12 h-12 rounded-2xl bg-brand-accent text-white font-display font-bold text-base tracking-wide flex items-center justify-center shrink-0 shadow-xs">
                  {cafeInitials}
                </div>
              )}

              <div className="min-w-0 flex-1">
                <h1 className="font-display text-lg sm:text-2xl font-bold text-[#1C1613] leading-tight line-clamp-2">
                  {cafe.settings.cafeName}
                </h1>
                {(cafe.settings.tagline || cafe.settings.address) && (
                  <p className="text-xs text-[#6E6359] mt-0.5 line-clamp-1">
                    {cafe.settings.tagline || cafe.settings.address}
                  </p>
                )}
              </div>
            </div>

            {/* Right Action: Active Pass / Live Order / Dine-In Guest Profile */}
            <div className="flex items-center gap-1.5 shrink-0">
              {takeawayMode ? (
                hasActiveTakeaway && myBill && (
                  <button
                    type="button"
                    onClick={() => setView('TRACKER')}
                    className="min-h-[44px] px-3.5 rounded-xl bg-[#1C1613] hover:bg-[#322721] text-white text-xs font-bold whitespace-nowrap shrink-0 transition-colors"
                  >
                    {myBill.token_number ? `Pass ${myBill.token_number}` : 'Pickup Pass'}
                  </button>
                )
              ) : (
                <>
                  {hasOpenBill && (
                    <button
                      type="button"
                      onClick={() => setView('TRACKER')}
                      className="min-h-[44px] px-3 rounded-xl bg-[#1C1613] text-white text-xs font-bold whitespace-nowrap shrink-0"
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
                    className="min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FAF8F4] hover:bg-[#F3EFE8] text-xs font-semibold text-[#1C1613] flex items-center gap-1.5 shrink-0 transition-colors"
                  >
                    <User className="w-3.5 h-3.5 text-brand-accent shrink-0" />
                    <span className="max-w-[120px] truncate">
                      {guestName.trim() || 'Guest'}
                    </span>
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Live Mode Pill & 1-Read Prep ETA Pill */}
          <div className="flex items-center flex-wrap gap-2">
            {takeawayMode ? (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-brand-accent-soft border border-brand-accent-soft text-xs font-semibold text-brand-accent">
                <ShoppingBag className="w-3.5 h-3.5 shrink-0" />
                <span>Takeaway · Pickup</span>
              </span>
            ) : !tableLockedByQr && onChangeTable && !hasOpenBill ? (
              <button
                type="button"
                onClick={() => setShowTablePicker(true)}
                className="min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-brand-accent-soft border border-brand-accent-soft text-xs font-bold text-brand-accent"
              >
                <Utensils className="w-3.5 h-3.5 shrink-0" />
                <span>Dine-In · Table {tableId} ▾</span>
              </button>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-brand-accent-soft border border-brand-accent-soft text-xs font-semibold text-brand-accent">
                <Utensils className="w-3.5 h-3.5 shrink-0" />
                <span>Dine-In · Table {tableId}</span>
              </span>
            )}

            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#FAF8F4] border border-[#EAE4D9] text-xs font-medium text-[#5B4F45] tabular-nums">
              <Clock className="w-3.5 h-3.5 text-brand-accent shrink-0" />
              <span>{storePrepEtaLabel}</span>
            </span>
          </div>
        </div>
      </div>

      {/* Sticky Frosted Command Bar (Search + Horizontal Quick-Filter Strip) */}
      <header className="sticky top-0 z-30 bg-white/92 backdrop-blur-md border-b border-[#EAE4D9] shadow-[0_2px_12px_rgba(28,22,19,0.05)]">
        <div className="max-w-5xl mx-auto px-4 pt-2.5 pb-2.5 space-y-2.5">
          {/* Pill-Shaped Search Input w/ Instant Clear Button */}
          <div className="relative">
            <Search className="w-4 h-4 text-[#6E6359] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search for dishes, coffee, biryani..."
              aria-label="Search menu dishes"
              className="w-full min-h-[44px] pl-10 pr-11 rounded-full bg-[#F5F2EC] border border-[#E7E2D8] focus:bg-white focus:border-brand-accent text-sm text-[#1C1613] placeholder-[#7C7166] outline-none transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center text-[#6E6359] hover:text-[#1C1613] hover:bg-black/5"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {/* Horizontal Scrollable Quick-Filter Strip */}
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
            {/* Tactile Pure Veg Toggle Switch (Emerald Sliding Knob) */}
            <button
              type="button"
              role="switch"
              aria-checked={dietFilter === 'VEG'}
              onClick={() =>
                setDietFilter((prev) => (prev === 'VEG' ? 'ALL' : 'VEG'))
              }
              className={`min-h-[40px] px-3 rounded-full border text-xs font-semibold flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors ${
                dietFilter === 'VEG'
                  ? 'bg-[#ECFDF5] border-[#15803D] text-[#15803D]'
                  : 'bg-white border-[#E2DACD] text-[#1C1613] hover:border-[#CFC7B9]'
              }`}
            >
              <span
                className={`relative w-8 h-4.5 rounded-full transition-colors duration-200 flex items-center px-0.5 ${
                  dietFilter === 'VEG' ? 'bg-[#15803D]' : 'bg-[#D6CFC3]'
                }`}
                aria-hidden="true"
              >
                <span
                  className={`w-3.5 h-3.5 rounded-full bg-white shadow-xs transition-transform duration-200 ${
                    dietFilter === 'VEG' ? 'translate-x-3.5' : 'translate-x-0'
                  }`}
                />
              </span>
              <span>Pure Veg</span>
            </button>

            {/* Non-Veg Pill (only if non-veg items exist) */}
            {hasNonVegItems && (
              <button
                type="button"
                onClick={() =>
                  setDietFilter((prev) =>
                    prev === 'NON_VEG' ? 'ALL' : 'NON_VEG'
                  )
                }
                className={`min-h-[40px] px-3.5 rounded-full border text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                  dietFilter === 'NON_VEG'
                    ? 'bg-rose-50 border-[#B91C1C] text-[#B91C1C]'
                    : 'bg-white border-[#E2DACD] text-[#1C1613] hover:border-[#CFC7B9]'
                }`}
              >
                <DietaryMark dietary="NON_VEG" />
                <span>Non-Veg</span>
              </button>
            )}

            {/* ★ Bestsellers Filter Pill */}
            {hasAnyBestseller && (
              <button
                type="button"
                onClick={() => setBestsellersOnly((v) => !v)}
                className={`min-h-[40px] px-3.5 rounded-full border text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                  bestsellersOnly
                    ? 'bg-amber-50 border-amber-500 text-amber-800'
                    : 'bg-white border-[#E2DACD] text-[#1C1613] hover:border-[#CFC7B9]'
                }`}
              >
                <Star
                  className={`w-3.5 h-3.5 shrink-0 ${
                    bestsellersOnly
                      ? 'fill-amber-500 text-amber-500'
                      : 'text-amber-600'
                  }`}
                />
                <span>Bestsellers</span>
              </button>
            )}

            {/* Happy Hour Filter Chip (only when active promos exist) */}
            {hasActiveHappyHour && (
              <button
                type="button"
                onClick={() => setHappyHourOnly((v) => !v)}
                className={`min-h-[40px] px-3.5 rounded-full border text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                  happyHourOnly
                    ? 'bg-brand-accent border-brand-accent text-white'
                    : 'bg-brand-accent-soft border-brand-accent-soft text-brand-accent'
                }`}
              >
                <Zap className="w-3.5 h-3.5 shrink-0" />
                <span>Happy Hour</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Store Status Guard Banner when Online Takeaway is Paused */}
      {takeawayPaused && (
        <div className="bg-white border-b border-[#EFEAE0]">
          <div className="max-w-5xl mx-auto px-4 py-3">
            <div className="rounded-xl bg-[#FFFBEB] border border-amber-300 px-3.5 py-3 flex items-start gap-2.5 text-xs text-[#92400E]">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#B45309]" />
              <p className="font-medium leading-snug">
                Online takeaway ordering is currently paused — please order at the counter.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Active Takeaway Pass Reminder */}
      {hasActiveTakeaway && myBill && (
        <div className="bg-white border-b border-[#EFEAE0]">
          <div className="max-w-5xl mx-auto px-4 py-2.5">
            <div className="rounded-xl bg-brand-accent-soft border border-brand-accent-soft px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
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
                className="font-bold text-brand-accent whitespace-nowrap shrink-0"
              >
                View Pass →
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Active Open Bill Slim Reminder (when adding on in Dine-In QR) */}
      {hasOpenBill && myBill && (
        <div className="bg-white border-b border-[#EFEAE0]">
          <div className="max-w-5xl mx-auto px-4 py-2.5">
            <div className="rounded-xl bg-brand-accent-soft border border-brand-accent-soft px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
              <span className="text-[#1C1613] truncate">
                Ordering add-ons for bill{' '}
                <strong className="font-mono whitespace-nowrap tabular-nums">
                  {formatBillNumber(myBill)}
                </strong>
              </span>
              <button
                type="button"
                onClick={() => setView('TRACKER')}
                className="font-bold text-brand-accent whitespace-nowrap shrink-0"
              >
                Track Order →
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Visual Bestsellers Carousel */}
      {!searchQuery.trim() && !happyHourOnly && bestsellerItems.length > 0 && (
        <SwiggyBestsellersCarousel
          items={bestsellerItems}
          getPricing={(item) => getEffectiveItemPricing(item, categoryByName, nowClock)}
          getQtyInCart={getItemCartCount}
          orderingDisabled={orderingDisabled}
          onQuickAdd={quickAddItem}
          onDecrement={handleDecrementMenuItem}
          onIncrement={handleIncrementMenuItem}
        />
      )}

      {/* Swiggy Editorial Category Feed */}
      <main className="bg-white">
        {activeCategories.length === 0 && scheduledCategories.length === 0 ? (
          <div className="max-w-5xl mx-auto px-4 py-12 text-center space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-[#F7F5F0] border border-[#EAE4D9] flex items-center justify-center mx-auto">
              <Utensils className="w-6 h-6 text-[#8C8277]" />
            </div>
            <p className="font-display text-lg font-bold text-[#1C1613]">
              No matching dishes found
            </p>
            <p className="text-xs text-[#6E6359]">
              Try a different keyword or clear your active menu filters.
            </p>
            {anyQuickFilterActive && (
              <button
                type="button"
                onClick={resetAllFilters}
                className="mt-1 min-h-[44px] px-5 rounded-xl bg-brand-accent text-white text-xs font-bold shadow-xs"
              >
                Show Full Menu
              </button>
            )}
          </div>
        ) : (
          <>
            {activeCategories.map((cat) => {
              const isCollapsed =
                Boolean(collapsedCategories[cat.name]) && !searchQuery.trim();
              return (
                <section
                  key={cat.name}
                  id={slugifyCategory(cat.name)}
                  data-category-name={cat.name}
                  className="scroll-mt-[126px] bg-white border-b-[8px] border-[#EFECE6]"
                >
                  <div className="max-w-5xl mx-auto px-4">
                    {/* Clean Editorial Category Accordion Header */}
                    <button
                      type="button"
                      onClick={() =>
                        setCollapsedCategories((prev) => ({
                          ...prev,
                          [cat.name]: !prev[cat.name],
                        }))
                      }
                      aria-expanded={!isCollapsed}
                      className="w-full min-h-[58px] py-3.5 flex items-center justify-between gap-3 text-left group"
                    >
                      <div className="min-w-0 flex-1 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        <h2 className="font-display text-lg sm:text-xl font-bold text-[#1C1613] tracking-tight">
                          {cat.name}{' '}
                          <span className="font-mono text-sm font-semibold text-[#6E6359] tabular-nums">
                            ({cat.items.length})
                          </span>
                        </h2>

                        {cat.evaluation.isHappyHourActive && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-brand-accent-soft border border-brand-accent-soft text-[11px] font-bold text-brand-accent">
                            <Zap className="w-3 h-3 shrink-0" />
                            <span>
                              {cat.evaluation.happyHourLabel} · {cat.evaluation.happyHourDiscountPercent}% OFF
                            </span>
                          </span>
                        )}

                        {cat.evaluation.hasSchedule &&
                          cat.evaluation.isAvailable &&
                          cat.evaluation.scheduleWindowText && (
                            <span className="inline-flex items-center gap-1 text-xs font-medium text-[#6E6359]">
                              <Clock className="w-3 h-3 shrink-0" />
                              <span>{cat.evaluation.scheduleWindowText}</span>
                            </span>
                          )}
                      </div>

                      <span className="w-8 h-8 rounded-full bg-[#F7F5F0] group-hover:bg-[#EFEAE0] flex items-center justify-center text-[#1C1613] shrink-0 transition-colors">
                        <ChevronDown
                          className={`w-4 h-4 transition-transform duration-200 ${
                            isCollapsed ? 'rotate-0' : 'rotate-180'
                          }`}
                        />
                      </span>
                    </button>

                    {/* Swiggy Split Dish Rows (1-col Mobile, Spacious 2-col Tablet/Desktop w/ Hairline Dividers) */}
                    {!isCollapsed && (
                      <div className="border-t border-[#EFEAE0] divide-y divide-[#EFEAE0] md:grid md:grid-cols-2 md:gap-x-8 md:divide-y-0">
                        {cat.items.map((item) => {
                          const qtyInCart = getItemCartCount(item.id);
                          const pricing = getEffectiveItemPricing(
                            item,
                            categoryByName,
                            nowClock
                          );

                          return (
                            <div
                              key={item.id}
                              className="md:border-b md:border-[#EFEAE0]"
                            >
                              <SwiggyDishRow
                                item={item}
                                pricing={pricing}
                                taxMode={cartTaxConfig.taxMode}
                                qtyInCart={qtyInCart}
                                orderingDisabled={orderingDisabled}
                                onQuickAdd={quickAddItem}
                                onDecrement={handleDecrementMenuItem}
                                onIncrement={handleIncrementMenuItem}
                              />
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </section>
              );
            })}

            {/* Collapsed Out-of-Hours Footer Accordion (Scheduled for later today) */}
            {scheduledCategories.length > 0 && (
              <section
                id="scheduled-categories-section"
                className="scroll-mt-[126px] bg-white border-b-[8px] border-[#EFECE6]"
              >
                <div className="max-w-5xl mx-auto px-4">
                  <button
                    type="button"
                    onClick={() => setShowScheduledAccordion((prev) => !prev)}
                    aria-expanded={showScheduledAccordion}
                    className="w-full min-h-[58px] py-3.5 flex items-center justify-between gap-3 text-left"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-9 h-9 rounded-xl bg-[#F7F5F0] border border-[#E7E2D8] flex items-center justify-center shrink-0">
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
                    <ChevronDown
                      className={`w-4 h-4 text-[#6E6359] shrink-0 transition-transform duration-200 ${
                        showScheduledAccordion ? 'rotate-180' : 'rotate-0'
                      }`}
                    />
                  </button>

                  {showScheduledAccordion && (
                    <div className="border-t border-[#EFEAE0] divide-y divide-[#EFEAE0] pb-3">
                      {scheduledCategories.map((cat) => (
                        <div key={cat.name} className="py-3">
                          <div className="flex items-center justify-between gap-2 mb-2">
                            <div className="min-w-0">
                              <h3 className="text-sm font-bold text-[#1C1613] truncate">
                                {cat.name}
                              </h3>
                              <p className="text-xs text-[#6E6359]">
                                Available {cat.evaluation.scheduleWindowText}
                                {cat.config?.schedule?.days
                                  ? ` · ${formatDaysSummary(cat.config.schedule.days)}`
                                  : ''}
                              </p>
                            </div>
                            <span className="text-xs font-semibold px-2 py-0.5 rounded-lg bg-[#F7F5F0] text-[#6E6359] shrink-0">
                              {cat.items.length} {cat.items.length === 1 ? 'dish' : 'dishes'}
                            </span>
                          </div>
                          <div className="divide-y divide-[#F3EFE8]">
                            {cat.items.map((item) => (
                              <div
                                key={item.id}
                                className="py-2.5 flex items-center justify-between gap-3 opacity-65"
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
                                <span className="min-h-[34px] px-2.5 inline-flex items-center rounded-xl bg-[#F3EFE8] text-xs font-semibold text-[#6E6359] shrink-0">
                                  Unavailable now
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </section>
            )}
          </>
        )}

        {/* Store Footer + Discreet Staff Link + Powered by BrewOS Watermark */}
        <footer className="bg-[#F7F5F0]">
          <div className="max-w-5xl mx-auto px-4 pt-6 pb-4 space-y-4">
            {takeawayMode && (
              <div className="space-y-2 pb-4 border-b border-[#E7E2D8]">
                <p className="text-xs text-[#6E6359] flex items-center gap-1.5">
                  <QrCode className="w-3.5 h-3.5 text-brand-accent shrink-0" />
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
              </div>
            )}

            <div className="flex justify-center pt-1">
              <BrewOSWatermark variant="light" />
            </div>
          </div>
        </footer>
      </main>

      {/* Floating Bottom-Right "Menu" Book FAB (Zero-Overlap Geometry: shifts to bottom-24 when Cart Dock visible) */}
      <button
        type="button"
        onClick={() => setShowMenuJumpSheet(true)}
        className={`fixed right-4 z-30 min-h-[48px] px-4 rounded-full bg-[#1C1613] hover:bg-[#322721] text-white shadow-[0_8px_24px_rgba(28,22,19,0.28)] flex items-center gap-2 text-xs font-bold tracking-wide transition-all duration-200 active:scale-95 ${
          hasBottomStickyBar ? 'bottom-24' : 'bottom-6'
        }`}
      >
        <BookOpen className="w-4 h-4 text-[#FDBA74]" />
        <span>Menu</span>
      </button>

      {/* Paused Online Takeaway Banner OR Floating Swiggy Solid Brand-Accent "View Cart" Dock */}
      {takeawayPaused ? (
        <div className="fixed bottom-0 left-0 right-0 z-30 bg-[#FFFBEB]/95 backdrop-blur-md border-t border-amber-200 px-4 py-3 shadow-lg">
          <div className="max-w-5xl mx-auto min-h-[44px] flex items-center justify-center gap-2 text-center">
            <AlertTriangle className="w-4 h-4 text-[#B45309] shrink-0" />
            <p className="text-xs sm:text-sm font-semibold text-[#92400E]">
              Online takeaway ordering is currently paused — please order at the counter
            </p>
          </div>
        </div>
      ) : (
        cartSummary.count > 0 && (
          <div className="fixed bottom-4 inset-x-3.5 z-30 pointer-events-none">
            <div className="max-w-lg mx-auto pointer-events-auto brewos-dock-up">
              <button
                type="button"
                onClick={() => {
                  setOrderError('');
                  setShowCartSheet(true);
                }}
                className="w-full min-h-[56px] px-4 rounded-2xl bg-brand-accent text-white shadow-[0_12px_28px_rgba(28,22,19,0.26)] flex items-center justify-between gap-3 transition-transform active:scale-[0.98]"
              >
                <div
                  key={`cart-dock-count-${cartBumpKey}`}
                  className="brewos-pop flex items-center gap-2 min-w-0"
                >
                  <ShoppingBag className="w-4 h-4 shrink-0" />
                  <span className="text-sm font-bold tabular-nums whitespace-nowrap">
                    {cartSummary.count} {cartSummary.count === 1 ? 'item' : 'items'}
                  </span>
                  <span className="text-white/55" aria-hidden="true">|</span>
                  <span className="font-mono text-sm font-bold tabular-nums whitespace-nowrap">
                    {formatINR(cartSummary.total)}
                  </span>
                </div>
                <span className="inline-flex items-center gap-1 text-sm font-bold whitespace-nowrap shrink-0">
                  <span>{takeawayMode ? 'View Cart' : 'View Cart'}</span>
                  <ArrowRight className="w-4 h-4" />
                </span>
              </button>
            </div>
          </div>
        )
      )}

      {/* Animated Spring "Menu" Book Category Index Bottom Sheet */}
      {showMenuJumpSheet && (
        <div
          className="brewos-fade-in fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-xs sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Browse menu categories"
          onClick={() => setShowMenuJumpSheet(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="brewos-sheet-up w-full sm:max-w-md max-h-[80vh] bg-white rounded-t-3xl sm:rounded-3xl border border-[#E7E2D8] shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="sm:hidden pt-3 pb-1 flex justify-center">
              <div className="w-10 h-1.5 rounded-full bg-[#D6CFC3]" />
            </div>

            <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#EAE4D9]">
              <div>
                <h3 className="font-display text-base font-bold text-[#1C1613]">Menu</h3>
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
                  <p className="px-3 text-xs font-bold text-brand-accent">
                    Kitchen &amp; Classics
                  </p>
                  {jumpCategoriesLatest.map((c) => {
                    const isActiveCat = activeCategoryName === c.name;
                    return (
                      <button
                        key={c.name}
                        type="button"
                        onClick={() => jumpToCategory(c.name)}
                        className={`w-full min-h-[44px] px-3 rounded-xl flex items-center justify-between gap-2 text-sm transition-colors ${
                          isActiveCat
                            ? 'bg-brand-accent-soft text-brand-accent font-bold'
                            : 'text-[#1C1613] hover:bg-[#F7F5F0] font-medium'
                        }`}
                      >
                        <span className="truncate flex items-center gap-1.5 min-w-0">
                          <span className="truncate">{c.name}</span>
                          {c.evaluation.isHappyHourActive && (
                            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-brand-accent-soft border border-brand-accent-soft text-[11px] font-bold text-brand-accent shrink-0">
                              <Zap className="w-2.5 h-2.5" />
                              {c.evaluation.happyHourDiscountPercent}% OFF
                            </span>
                          )}
                        </span>
                        <span
                          className={`font-mono text-xs tabular-nums shrink-0 ${
                            isActiveCat ? 'text-brand-accent font-bold' : 'text-[#6E6359]'
                          }`}
                        >
                          {c.items.length}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {jumpCategoriesArchive.length > 0 && (
                <div className="space-y-1 pt-2 border-t border-[#EAE4D9]">
                  <p className="px-3 text-xs font-bold text-brand-accent">
                    Tandoori, Rotti, Juices &amp; Shakes
                  </p>
                  {jumpCategoriesArchive.map((c) => {
                    const isActiveCat = activeCategoryName === c.name;
                    return (
                      <button
                        key={c.name}
                        type="button"
                        onClick={() => jumpToCategory(c.name)}
                        className={`w-full min-h-[44px] px-3 rounded-xl flex items-center justify-between gap-2 text-sm transition-colors ${
                          isActiveCat
                            ? 'bg-brand-accent-soft text-brand-accent font-bold'
                            : 'text-[#1C1613] hover:bg-[#F7F5F0] font-medium'
                        }`}
                      >
                        <span className="truncate flex items-center gap-1.5 min-w-0">
                          <span className="truncate">{c.name}</span>
                          {c.evaluation.isHappyHourActive && (
                            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-brand-accent-soft border border-brand-accent-soft text-[11px] font-bold text-brand-accent shrink-0">
                              <Zap className="w-2.5 h-2.5" />
                              {c.evaluation.happyHourDiscountPercent}% OFF
                            </span>
                          )}
                        </span>
                        <span
                          className={`font-mono text-xs tabular-nums shrink-0 ${
                            isActiveCat ? 'text-brand-accent font-bold' : 'text-[#6E6359]'
                          }`}
                        >
                          {c.items.length}
                        </span>
                      </button>
                    );
                  })}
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
          className="brewos-fade-in fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-xs sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Edit guest details"
          onClick={() => setShowProfileModal(false)}
        >
          <form
            onSubmit={handleSaveProfileEdit}
            onClick={(e) => e.stopPropagation()}
            className="brewos-sheet-up w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl border border-[#E7E2D8] shadow-2xl p-5 space-y-4"
          >
            <div className="sm:hidden pb-1 flex justify-center">
              <div className="w-10 h-1.5 rounded-full bg-[#D6CFC3]" />
            </div>
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-[#1C1613]">Guest Details</h3>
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
                  className="w-full min-h-[46px] px-3.5 rounded-xl border border-[#E2DACD] bg-[#FAF8F4] text-sm outline-none focus:border-brand-accent focus:bg-white"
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
                  className="w-full min-h-[46px] px-3.5 rounded-xl border border-[#E2DACD] bg-[#FAF8F4] font-mono text-sm tabular-nums outline-none focus:border-brand-accent focus:bg-white"
                />
              </div>
              {profileError && (
                <p className="text-xs text-[#B91C1C] font-medium">{profileError}</p>
              )}
            </div>
            <button
              type="submit"
              className="w-full min-h-[48px] rounded-xl bg-brand-accent text-white text-sm font-bold shadow-sm active:scale-[0.99] transition-transform"
            >
              Save Details
            </button>
          </form>
        </div>
      )}

      {/* Optional Table Picker Sheet */}
      {showTablePicker && onChangeTable && (
        <div
          className="brewos-fade-in fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-xs sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Choose your table"
          onClick={() => setShowTablePicker(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="brewos-sheet-up w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl border border-[#E7E2D8] shadow-2xl p-5 space-y-4"
          >
            <div className="sm:hidden pb-1 flex justify-center">
              <div className="w-10 h-1.5 rounded-full bg-[#D6CFC3]" />
            </div>
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-[#1C1613]">Select Your Table</h3>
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
                  className={`min-h-[44px] rounded-xl border text-xs font-bold transition-colors ${
                    tableId === tId
                      ? 'bg-brand-accent border-brand-accent text-white'
                      : 'bg-[#FAF8F4] border-[#E2DACD] text-[#1C1613] hover:bg-[#F3EFE8]'
                  }`}
                >
                  {tId}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Spring Cart & Checkout Bottom Sheet */}
      {showCartSheet && (
        <div
          className="brewos-fade-in fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-xs sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Order Cart and Checkout"
          onClick={() => !placingOrder && setShowCartSheet(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="brewos-sheet-up w-full sm:max-w-lg max-h-[90vh] bg-white rounded-t-3xl sm:rounded-3xl border border-[#E7E2D8] shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="sm:hidden pt-3 pb-1 flex justify-center">
              <div className="w-10 h-1.5 rounded-full bg-[#D6CFC3]" />
            </div>

            <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#EAE4D9]">
              <div>
                <h3 className="font-display text-lg font-bold text-[#1C1613]">
                  {takeawayMode
                    ? 'Takeaway Cart'
                    : hasOpenBill
                    ? 'Add-On Cart'
                    : `Your Order · Table ${tableId}`}
                </h3>
                <p className="text-xs text-[#6E6359]">
                  {takeawayMode
                    ? 'Pay at counter upon pickup'
                    : cafe.settings.paymentMode === 'PREPAID_UPI_DEMO' && !hasOpenBill
                    ? 'Prepaid UPI checkout enabled'
                    : 'Pay at counter after your meal'}
                </p>
              </div>
              <button
                type="button"
                disabled={placingOrder}
                onClick={() => setShowCartSheet(false)}
                aria-label="Close cart"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-[#F3EFE8] disabled:opacity-40"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
              {/* Grouped Cart Items */}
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
                        <p className="text-xs font-semibold text-brand-accent mt-0.5">
                          ⚡ {ci.promoLabel}
                        </p>
                      )}
                      {ci.note && (
                        <p className="text-xs italic text-brand-accent mt-0.5">
                          Note: {ci.note}
                        </p>
                      )}
                      <div className="flex items-center gap-1.5 mt-1">
                        {ci.originalUnitPrice && ci.originalUnitPrice > ci.unitPrice && (
                          <span className="font-mono text-xs text-[#8C8277] line-through tabular-nums">
                            {formatINR(ci.originalUnitPrice * ci.quantity)}
                          </span>
                        )}
                        <p className="font-mono text-xs font-bold text-[#1C1613] tabular-nums">
                          {formatINR(ci.unitPrice * ci.quantity)}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center rounded-xl bg-brand-accent text-white shrink-0 shadow-xs">
                      <button
                        type="button"
                        onClick={() => updateCartQty(ci.cartKey, -1)}
                        aria-label="Decrease quantity"
                        className="min-h-[40px] min-w-[34px] flex items-center justify-center rounded-l-xl hover:bg-black/10 active:scale-90 transition-transform"
                      >
                        <Minus className="w-3.5 h-3.5 stroke-[2.5]" />
                      </button>
                      <span
                        key={`ci-qty-${ci.cartKey}-${ci.quantity}`}
                        className="brewos-pop w-7 text-center font-mono text-xs font-bold tabular-nums"
                      >
                        {ci.quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => updateCartQty(ci.cartKey, 1)}
                        aria-label="Increase quantity"
                        className="min-h-[40px] min-w-[34px] flex items-center justify-center rounded-r-xl hover:bg-black/10 active:scale-90 transition-transform"
                      >
                        <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Swipeable "Pairs well with" Upsell Mini-Cards w/ Thumbnails */}
              {upsellItems.length > 0 && (
                <div className="space-y-2.5 pt-3 border-t border-[#EAE4D9]">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-brand-accent">
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Pairs well with</span>
                  </div>
                  <div
                    className="flex gap-2.5 overflow-x-auto no-scrollbar pb-1 -mx-1 px-1"
                    style={{ scrollSnapType: 'x mandatory' }}
                  >
                    {upsellItems.map((up) => (
                      <CartUpsellMiniCard
                        key={up.id}
                        item={up}
                        pricing={getEffectiveItemPricing(up, categoryByName, nowClock)}
                        onAdd={quickAddItem}
                      />
                    ))}
                  </div>
                </div>
              )}

              {/* Pickup Time Segmented Pills & Guest Confirmation Strip (Takeaway Mode Only) */}
              {takeawayMode && (
                <div className="space-y-4 pt-3 border-t border-[#EAE4D9]">
                  <div className="space-y-2">
                    <label className="block text-xs font-bold text-[#1C1613]">
                      When would you like to pick up?
                    </label>
                    <div className="grid grid-cols-3 gap-1.5 p-1 rounded-2xl bg-[#F5F2EC] border border-[#E7E2D8]">
                      {PICKUP_TIME_OPTIONS.map((option) => (
                        <button
                          key={option}
                          type="button"
                          onClick={() => setPickupTimeLabel(option)}
                          className={`min-h-[42px] px-2 rounded-xl text-xs font-bold transition-all ${
                            pickupTimeLabel === option
                              ? 'bg-[#1C1613] text-white shadow-xs'
                              : 'text-[#5B4F45] hover:text-[#1C1613]'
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
                        className="font-bold text-brand-accent hover:underline whitespace-nowrap shrink-0"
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
                          className="w-full min-h-[44px] px-3.5 rounded-xl border border-[#E2DACD] bg-white text-sm text-[#1C1613] placeholder-[#9B9084] outline-none focus:border-brand-accent"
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
                          className="w-full min-h-[44px] px-3.5 rounded-xl border border-[#E2DACD] bg-white font-mono text-sm text-[#1C1613] placeholder-[#9B9084] outline-none focus:border-brand-accent tabular-nums"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Transparent Itemized Bill Card */}
              <div className="rounded-2xl bg-[#FAF8F4] border border-[#EAE4D9] p-4 space-y-1.5 text-xs text-[#6E6359]">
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
                  <p className="text-xs text-[#6E6359] pt-0.5">
                    {getInclusiveTaxBannerText({
                      taxMode: cartSummary.taxMode,
                      gstRatePercent: cartSummary.gstRatePercent,
                    })}
                  </p>
                )}
                <div className="flex justify-between text-base font-bold text-[#1C1613] pt-2.5 border-t border-[#E2DACD]">
                  <span>{takeawayMode ? 'Pay at Counter' : 'To Pay'}</span>
                  <span className="font-mono tabular-nums">
                    {formatINR(cartSummary.total)}
                  </span>
                </div>
              </div>

              {orderError && (
                <p className="text-xs text-[#B91C1C] bg-rose-50 border border-rose-200 rounded-xl px-3.5 py-2.5 font-medium">
                  {orderError}
                </p>
              )}
            </div>

            <div className="p-4 border-t border-[#EAE4D9] bg-white">
              {showUpiConfirm && !takeawayMode ? (
                <div className="space-y-3">
                  <div className="rounded-xl bg-brand-accent-soft border border-brand-accent-soft p-3.5 text-xs text-[#1C1613] space-y-1">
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
                      className="min-h-[48px] rounded-xl bg-[#15803D] hover:bg-[#166534] text-white text-sm font-bold flex items-center justify-center gap-2"
                    >
                      {placingOrder && <Loader2 className="w-4 h-4 animate-spin" />}
                      <span>{placingOrder ? 'Confirming...' : 'Pay via UPI'}</span>
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={placingOrder || cart.length === 0 || takeawayPaused}
                  onClick={handlePlaceOrderClick}
                  className="w-full min-h-[52px] px-5 rounded-2xl bg-brand-accent disabled:opacity-50 text-white font-bold text-sm flex items-center justify-between shadow-md transition-transform active:scale-[0.98]"
                >
                  <span className="inline-flex items-center gap-2">
                    {placingOrder && <Loader2 className="w-4 h-4 animate-spin shrink-0" />}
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

      {/* Customization Bottom Sheet (rendered above Cart & Checkout sheet) */}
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
    </div>
  );
}

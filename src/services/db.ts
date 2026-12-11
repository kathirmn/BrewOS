import {
  collection,
  deleteField,
  doc,
  DocumentData,
  Firestore,
  getDoc,
  getDocs,
  increment,
  initializeFirestore,
  limit,
  onSnapshot,
  orderBy,
  persistentLocalCache,
  persistentMultipleTabManager,
  query,
  QueryDocumentSnapshot,
  runTransaction,
  setDoc,
  startAfter,
  Unsubscribe,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  AdminRole,
  AggregatorChannel,
  AuditLog,
  Auto86AlertEvent,
  Bill,
  BillItem,
  BillSource,
  CafeDoc,
  CafeInventoryDoc,
  CafePrivateDoc,
  CafeSettings,
  CartItem,
  CustomerProfileDoc,
  DailySummaryDoc,
  DbTelemetry,
  DiscountType,
  DishRecipe,
  ExpenseCategory,
  ExpenseDoc,
  ExpensePaymentMode,
  InventoryDisplayUnit,
  InventoryItem,
  KOT,
  KOTItem,
  KOTStatus,
  MenuItem,
  OrderChannel,
  OrderType,
  PaymentMethod,
  PaymentSplits,
  ServiceRequest,
  ServiceRequestType,
  Station,
  StockLogDoc,
  StockLogPaymentMode,
  TakeawayPackagingLine,
} from '../types/brewos';
import {
  buildSevenDayDemoDataset,
  createInitialCafeDoc,
  createInitialLocalPreviewStore,
  LocalStoreSnapshot,
} from '../data/seedMenu';
import {
  calculateParcelCharge,
  computeAggregatorPayout,
  computeBillTotals,
  formatBillNumber,
  getLocalDateKey,
  getNormalizedBillSplits,
  getOrderChannel,
  isAggregatorChannel,
  isAggregatorOrder,
  isOnlineTakeawayOrder,
  isTakeawayOrder,
  roundMoney,
} from '../utils/billing';
import {
  applyBillToDailySummary,
  applyExpenseToDailySummary,
  applyKotFinishToDailySummary,
  applyVoidToDailySummary,
  clampKotPrepMs,
  createEmptyDailySummary,
  extractCappedBillPairs,
  getDayOfWeekFromDateKey,
  getHourBucketKey,
  getLocalMonthKey,
  normalize10DigitPhone,
  sanitizeSummaryMapKey,
  SLA_BREACH_THRESHOLD_MS,
} from '../utils/analytics';
import {
  buildStarterCafeInventory,
  computeKotInventoryDeltas,
  computeWeightedAvgCostPerDisplayUnit,
  createEmptyInventoryDoc,
  formatSignedStockDelta,
  getCostPerBaseUnit,
  mapInventoryCategoryToExpenseCategory,
  resolveOrderLineRecipeDeltas,
  toBaseUnits,
} from '../utils/inventoryMath';
import {
  formatInvoiceNumber,
  getBillTaxableValue,
  getIndianFinancialYearKey,
  resolveBillTaxConfig,
  resolveTaxConfig,
} from '../utils/taxMath';
import {
  ensureGuestAnonymousAuth,
  FIREBASE_CONFIG,
  getCurrentAuthUid,
  getFirebaseAppSingleton,
  IS_FIREBASE_LIVE,
} from './auth';

import { clearAllBrewOsBrowserCaches } from '../utils/customerCache';

export { FIREBASE_CONFIG, IS_FIREBASE_LIVE };

export const CAFE_DOC_ID = 'default_cafe';
export const CAFE_PRIVATE_DOC_ID = 'default_cafe_private';
export const CAFE_COUNTERS_DOC_ID = 'default_cafe_counters';
export const CAFE_INVENTORY_DOC_ID = 'default_cafe_inventory';
export const LOCAL_STORE_KEY = 'brewos_local_db_v2';
export const LOCAL_WIPED_FLAG_KEY = 'brewos_local_wiped_v1';
const BROADCAST_CHANNEL_NAME = 'brewos_sync_channel_v2';

export type RootCollectionName =
  | 'bills'
  | 'kots'
  | 'serviceRequests'
  | 'dailySummaries'
  | 'customers'
  | 'expenses'
  | 'auditLogs'
  | 'stockLogs';

export function isEffectiveFirebaseLive(): boolean {
  return IS_FIREBASE_LIVE;
}

export function tenantCafeDocRef(db: Firestore) {
  return doc(db, 'cafes', CAFE_DOC_ID);
}

export function tenantPrivateDocRef(db: Firestore) {
  return doc(db, 'cafes', CAFE_PRIVATE_DOC_ID);
}

export function tenantCountersDocRef(db: Firestore) {
  return doc(db, 'cafes', CAFE_COUNTERS_DOC_ID);
}

export function tenantInventoryDocRef(db: Firestore) {
  return doc(db, 'cafes', CAFE_INVENTORY_DOC_ID);
}

export function tenantColRef(db: Firestore, name: RootCollectionName) {
  return collection(db, name);
}

export function tenantDocRef(db: Firestore, name: RootCollectionName, docId: string) {
  return doc(db, name, docId);
}

// ============================================================================
// Telemetry (Rule 7: Live Read/Write Diagnostics Counter)
// ============================================================================
const telemetryState: DbTelemetry = {
  mode: IS_FIREBASE_LIVE ? 'FIRESTORE_LIVE' : 'LOCAL_PREVIEW',
  sessionReads: 0,
  sessionWrites: 0,
  activeListeners: 0,
  lastEventAt: Date.now(),
};

const telemetryListeners = new Set<(t: DbTelemetry) => void>();

function emitTelemetry() {
  telemetryState.lastEventAt = Date.now();
  const snapshot = { ...telemetryState };
  telemetryListeners.forEach((cb) => cb(snapshot));
}

function trackReads(count: number) {
  if (count <= 0) return;
  telemetryState.sessionReads += count;
  emitTelemetry();
}

function trackWrites(count: number) {
  if (count <= 0) return;
  telemetryState.sessionWrites += count;
  emitTelemetry();
}

function trackListenerDelta(delta: number) {
  telemetryState.activeListeners = Math.max(0, telemetryState.activeListeners + delta);
  emitTelemetry();
}

export function subscribeTelemetry(cb: (t: DbTelemetry) => void): () => void {
  telemetryListeners.add(cb);
  cb({ ...telemetryState });
  return () => {
    telemetryListeners.delete(cb);
  };
}

export function getTelemetrySnapshot(): DbTelemetry {
  return { ...telemetryState };
}

// ============================================================================
// Firebase Firestore Singleton (Persistent Multi-Tab Offline Cache)
// ============================================================================
let firestoreInstance: Firestore | null = null;

export function getFirestoreDb(): Firestore {
  if (firestoreInstance) return firestoreInstance;
  const app = getFirebaseAppSingleton();
  firestoreInstance = initializeFirestore(app, {
    localCache: persistentLocalCache({
      tabManager: persistentMultipleTabManager(),
    }),
  });
  return firestoreInstance;
}

// ============================================================================
// Local Preview Mode Engine (localStorage + BroadcastChannel, Single Cafe)
// ============================================================================
const localSubscribers = new Set<() => void>();
let broadcastChannel: BroadcastChannel | null = null;

if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
  broadcastChannel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
  broadcastChannel.onmessage = () => {
    localSubscribers.forEach((cb) => cb());
  };
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === LOCAL_STORE_KEY || event.key === LOCAL_WIPED_FLAG_KEY) {
      localSubscribers.forEach((cb) => cb());
    }
  });
}

export function isLocalStoreWiped(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(LOCAL_WIPED_FLAG_KEY) === '1';
  } catch {
    return false;
  }
}

export function markLocalStoreWiped(): void {
  if (typeof window === 'undefined') return;
  try {
    clearAllBrewOsBrowserCaches();
    window.localStorage.removeItem(LOCAL_STORE_KEY);
    window.localStorage.setItem(LOCAL_WIPED_FLAG_KEY, '1');
    localSubscribers.forEach((cb) => cb());
    broadcastChannel?.postMessage({ type: 'SYNC', ts: Date.now() });
  } catch {
    // Ignore storage errors
  }
}

export function readLocalStore(): LocalStoreSnapshot {
  if (typeof window === 'undefined') return createInitialLocalPreviewStore(CAFE_DOC_ID);
  try {
    const raw = window.localStorage.getItem(LOCAL_STORE_KEY);
    if (!raw) {
      const seeded = createInitialLocalPreviewStore(CAFE_DOC_ID);
      window.localStorage.setItem(LOCAL_STORE_KEY, JSON.stringify(seeded));
      return seeded;
    }
    const parsed = JSON.parse(raw) as LocalStoreSnapshot;
    if (!parsed.cafe || !Array.isArray(parsed.cafe.menuItems)) {
      const seeded = createInitialLocalPreviewStore(CAFE_DOC_ID);
      window.localStorage.setItem(LOCAL_STORE_KEY, JSON.stringify(seeded));
      return seeded;
    }
    if (!Array.isArray(parsed.bills)) parsed.bills = [];
    if (!Array.isArray(parsed.auditLogs)) parsed.auditLogs = [];
    if (!Array.isArray(parsed.expenses)) parsed.expenses = [];
    if (!Array.isArray(parsed.stockLogs)) parsed.stockLogs = [];
    if (!parsed.cafeInventory || typeof parsed.cafeInventory !== 'object') {
      parsed.cafeInventory = createEmptyInventoryDoc();
    }
    if (!parsed.cafePrivate || typeof parsed.cafePrivate !== 'object') {
      parsed.cafePrivate = {
        staffAuth: parsed.cafe.settings?.staffAuth || { authVersion: 1 },
        ownerWhatsappNumber: parsed.cafe.settings?.ownerWhatsappNumber || '',
        updated_at: Date.now(),
      };
    }
    if (!parsed.dailySummaries || typeof parsed.dailySummaries !== 'object') {
      parsed.dailySummaries = {};
    }
    if (!parsed.customers || typeof parsed.customers !== 'object') {
      parsed.customers = {};
    }

    // Hydrate 7-day preview dataset if absent on initial preview store
    if (
      !parsed.bills.some((b) => b.bill_id.startsWith('BOS-DEMO-')) &&
      parsed.cafe.menuItems.length > 0 &&
      parsed.lastBillNumber !== 1000
    ) {
      const demo = buildSevenDayDemoDataset(parsed.cafe.menuItems);
      const existingBillIds = new Set(parsed.bills.map((b) => b.bill_id));
      for (const b of demo.bills) {
        if (!existingBillIds.has(b.bill_id)) parsed.bills.push({ ...b, cafe_id: CAFE_DOC_ID });
      }
      const existingLogIds = new Set(parsed.auditLogs.map((l) => l.log_id));
      for (const l of demo.auditLogs) {
        if (!existingLogIds.has(l.log_id)) parsed.auditLogs.push(l);
      }
      for (const [dk, sum] of Object.entries(demo.dailySummaries)) {
        if (!parsed.dailySummaries[dk]) {
          parsed.dailySummaries[dk] = sum;
        }
      }
      for (const [phone, cust] of Object.entries(demo.customers)) {
        if (!parsed.customers[phone]) {
          parsed.customers[phone] = cust;
        }
      }
      window.localStorage.setItem(LOCAL_STORE_KEY, JSON.stringify(parsed));
    }

    return parsed;
  } catch {
    return createInitialLocalPreviewStore(CAFE_DOC_ID);
  }
}

export function writeLocalStore(next: LocalStoreSnapshot): void {
  if (typeof window === 'undefined') return;
  window.localStorage.removeItem(LOCAL_WIPED_FLAG_KEY);
  window.localStorage.setItem(LOCAL_STORE_KEY, JSON.stringify(next));
  localSubscribers.forEach((cb) => cb());
  broadcastChannel?.postMessage({ type: 'SYNC', ts: Date.now() });
}

function subscribeLocalChannel(listener: () => void): Unsubscribe {
  localSubscribers.add(listener);
  trackListenerDelta(1);
  return () => {
    localSubscribers.delete(listener);
    trackListenerDelta(-1);
  };
}

export function resetLocalPreviewData(): void {
  if (IS_FIREBASE_LIVE) return;
  const fresh = createInitialLocalPreviewStore(CAFE_DOC_ID);
  writeLocalStore(fresh);
}

// ============================================================================
// ID Helpers
// ============================================================================
function generateShortId(prefix: string): string {
  const num = Math.floor(1000 + Math.random() * 9000);
  const rand = Math.random().toString(36).slice(2, 5).toUpperCase();
  return `${prefix}-${num}${rand}`;
}

function generateSessionToken(): string {
  return `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Recursively strips any object keys with `undefined` values so Firestore
 * setDoc/updateDoc/writeBatch calls never fail with "Unsupported field value: undefined".
 */
function sanitizeForFirestore<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForFirestore(item)) as unknown as T;
  }
  if (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = sanitizeForFirestore(v);
      }
    }
    return out as T;
  }
  return value;
}

/**
 * Builds a recursive merge payload with Firestore `increment(...)` sentinels
 * for `dailySummaries/{YYYY-MM-DD}` when a Bill is marked PAID.
 */
function buildFirestoreBillSummaryMergePayload(
  dateKey: string,
  bill: Bill,
  customerKind: 'NEW' | 'REPEAT' | 'WALKIN'
): Record<string, unknown> {
  const ts = bill.paid_at || bill.created_at || Date.now();
  const channel = getOrderChannel(bill);
  const isAgg = isAggregatorChannel(channel);
  const takeaway = !isAgg && isTakeawayOrder(bill);
  const onlineTakeaway = !isAgg && isOnlineTakeawayOrder(bill);
  const splits = getNormalizedBillSplits(bill);
  const parcel = roundMoney(bill.parcel_charge || 0);
  const discount = roundMoney(bill.discount_amount || 0);
  const gross = roundMoney(bill.total || 0);
  const taxable = isAgg ? 0 : getBillTaxableValue(bill);
  const cgst = isAgg ? 0 : roundMoney(bill.cgst_amount || 0);
  const sgst = isAgg ? 0 : roundMoney(bill.sgst_amount || 0);
  const hourKey = getHourBucketKey(bill.created_at || ts);

  const categoryRevenue: Record<string, unknown> = {};
  const categoryQty: Record<string, unknown> = {};
  const itemCounts: Record<string, unknown> = {};
  const pairCounts: Record<string, unknown> = {};

  const activeItems = (bill.items || []).filter((i) => !i.voided);
  const catRevAccum = new Map<string, number>();
  const catQtyAccum = new Map<string, number>();
  const itemAccum = new Map<
    string,
    { name: string; category: string; qty: number; revenue: number }
  >();

  for (const item of activeItems) {
    const catKey = sanitizeSummaryMapKey(item.category || 'Uncategorized');
    const lineRev = roundMoney(item.unit_price * item.quantity);
    catRevAccum.set(catKey, roundMoney((catRevAccum.get(catKey) || 0) + lineRev));
    catQtyAccum.set(catKey, (catQtyAccum.get(catKey) || 0) + item.quantity);

    const itemId = sanitizeSummaryMapKey(item.menu_item_id || item.name);
    const prev = itemAccum.get(itemId);
    if (prev) {
      prev.qty += item.quantity;
      prev.revenue = roundMoney(prev.revenue + lineRev);
    } else {
      itemAccum.set(itemId, {
        name: item.name,
        category: item.category || 'Uncategorized',
        qty: item.quantity,
        revenue: lineRev,
      });
    }
  }

  for (const [catKey, rev] of catRevAccum.entries()) {
    categoryRevenue[catKey] = increment(rev);
  }
  for (const [catKey, qty] of catQtyAccum.entries()) {
    categoryQty[catKey] = increment(qty);
  }
  for (const [itemId, stat] of itemAccum.entries()) {
    itemCounts[itemId] = {
      name: stat.name,
      category: stat.category,
      qty: increment(stat.qty),
      revenue: increment(stat.revenue),
      billCount: increment(1),
    };
  }
  for (const pairKey of extractCappedBillPairs(bill)) {
    pairCounts[pairKey] = increment(1);
  }

  const payload: Record<string, unknown> = {
    date: dateKey,
    dayOfWeek: getDayOfWeekFromDateKey(dateKey),
    paidBillsCount: increment(1),
    dineInCount: increment(!isAgg && !takeaway ? 1 : 0),
    takeawayCount: increment(takeaway ? 1 : 0),
    onlineTakeawayCount: increment(onlineTakeaway ? 1 : 0),
    grossRevenue: increment(gross),
    taxableSubtotal: increment(taxable),
    cgstTotal: increment(cgst),
    sgstTotal: increment(sgst),
    parcelTotal: increment(parcel),
    discountTotal: increment(discount),
    cashTotal: increment(splits.cash),
    upiTotal: increment(splits.upi),
    cardTotal: increment(splits.card),
    hourlyOrders: { [hourKey]: increment(1) },
    updated_at: Date.now(),
  };

  if (isAgg) {
    const payout =
      bill.estimatedCommissionInr !== undefined &&
      bill.estimatedNetPayoutInr !== undefined
        ? {
            estimatedCommissionInr: roundMoney(bill.estimatedCommissionInr),
            estimatedNetPayoutInr: roundMoney(bill.estimatedNetPayoutInr),
          }
        : computeAggregatorPayout(gross, channel);

    if (channel === 'ZOMATO') {
      payload.zomatoOrders = increment(1);
      payload.zomatoRevenue = increment(gross);
      payload.zomatoEstPayout = increment(payout.estimatedNetPayoutInr);
    } else {
      payload.swiggyOrders = increment(1);
      payload.swiggyRevenue = increment(gross);
      payload.swiggyEstPayout = increment(payout.estimatedNetPayoutInr);
    }
    payload.aggregatorCommissionEst = increment(payout.estimatedCommissionInr);
  }

  if (customerKind === 'NEW') {
    payload.newCustomerVisits = increment(1);
  } else if (customerKind === 'REPEAT') {
    payload.repeatCustomerVisits = increment(1);
  }
  if (Object.keys(categoryRevenue).length > 0) {
    payload.categoryRevenue = categoryRevenue;
  }
  if (Object.keys(categoryQty).length > 0) {
    payload.categoryQty = categoryQty;
  }
  if (Object.keys(itemCounts).length > 0) {
    payload.itemCounts = itemCounts;
  }
  if (Object.keys(pairCounts).length > 0) {
    payload.pairCounts = pairCounts;
  }

  return payload;
}

// ============================================================================
// RULE 1: Single-Document Public Storefront vs. Isolated Private Staff Config
// ============================================================================
export function subscribeCafeDoc(
  onData: (cafe: CafeDoc) => void,
  onMeta?: (meta: { fromCache: boolean; hasPendingWrites: boolean }) => void,
  onMissing?: () => void
): Unsubscribe {
  if (!IS_FIREBASE_LIVE) {
    let lastUpdatedAt = -1;
    let lastWiped = false;
    const notify = () => {
      if (isLocalStoreWiped()) {
        if (!lastWiped) {
          lastWiped = true;
          lastUpdatedAt = -1;
          onMissing?.();
          onMeta?.({ fromCache: false, hasPendingWrites: false });
        }
        return;
      }
      lastWiped = false;
      const store = readLocalStore();
      if (store.cafe.updated_at !== lastUpdatedAt) {
        lastUpdatedAt = store.cafe.updated_at;
        trackReads(1);
        onData(store.cafe);
        onMeta?.({ fromCache: false, hasPendingWrites: false });
      }
    };
    notify();
    return subscribeLocalChannel(notify);
  }

  const db = getFirestoreDb();
  const ref = tenantCafeDocRef(db);
  trackListenerDelta(1);
  let lastDataHash = '';

  const unsub = onSnapshot(
    ref,
    { includeMetadataChanges: true },
    (snap) => {
      onMeta?.({
        fromCache: snap.metadata.fromCache,
        hasPendingWrites: snap.metadata.hasPendingWrites,
      });

      if (!snap.exists()) {
        // Confirmed behavior: keep DB empty after Complete Wipe until re-seeded in /superadmin
        if (lastDataHash !== '__missing__') {
          lastDataHash = '__missing__';
          onMissing?.();
        }
        return;
      }

      const data = snap.data() as CafeDoc;
      const sig = `${data.updated_at ?? ''}_${data.menuItems?.length ?? 0}_${data.tables?.length ?? 0}`;
      if (sig !== lastDataHash) {
        lastDataHash = sig;
        trackReads(1);
        onData(data);
      }
    },
    (err) => {
      console.warn('[BrewOS] subscribeCafeDoc error:', err);
    }
  );

  return () => {
    unsub();
    trackListenerDelta(-1);
  };
}

/**
 * Staff-Only Private Configuration (`cafes/default_cafe_private`):
 * Stores hashed staff PINs (`staffAuth`) and `ownerWhatsappNumber`.
 * NEVER subscribed inside Customer Portal.
 */
export function subscribeCafePrivateDoc(
  onData: (priv: CafePrivateDoc | null) => void
): Unsubscribe {
  if (!IS_FIREBASE_LIVE) {
    let lastHash = '';
    const notify = () => {
      if (isLocalStoreWiped()) {
        if (lastHash !== '__wiped__') {
          lastHash = '__wiped__';
          onData(null);
        }
        return;
      }
      const store = readLocalStore();
      const priv = store.cafePrivate ?? {
        staffAuth: store.cafe.settings?.staffAuth || { authVersion: 1 },
        ownerWhatsappNumber: store.cafe.settings?.ownerWhatsappNumber || '',
      };
      const hash = JSON.stringify(priv);
      if (hash !== lastHash) {
        lastHash = hash;
        trackReads(1);
        onData(priv);
      }
    };
    notify();
    return subscribeLocalChannel(notify);
  }

  const db = getFirestoreDb();
  const ref = tenantPrivateDocRef(db);
  trackListenerDelta(1);

  const unsub = onSnapshot(
    ref,
    (snap) => {
      trackReads(1);
      onData(snap.exists() ? (snap.data() as CafePrivateDoc) : null);
    },
    (err) => {
      console.warn('[BrewOS] subscribeCafePrivateDoc error:', err);
      onData(null);
    }
  );

  return () => {
    unsub();
    trackListenerDelta(-1);
  };
}

export async function updateCafePrivateDoc(
  partial: Partial<CafePrivateDoc>
): Promise<void> {
  const updated_at = Date.now();

  if (!IS_FIREBASE_LIVE) {
    const store = readLocalStore();
    store.cafePrivate = {
      ...(store.cafePrivate || {}),
      ...partial,
      updated_at,
    };
    writeLocalStore(store);
    trackWrites(1);
    return;
  }

  const db = getFirestoreDb();
  const ref = tenantPrivateDocRef(db);
  await setDoc(ref, sanitizeForFirestore({ ...partial, updated_at }), {
    merge: true,
  });
  trackWrites(1);
}

/**
 * Automatic One-Time Migration:
 * When an authenticated Staff/Owner opens Admin after Stage 2, migrates any legacy
 * `staffAuth` / `ownerWhatsappNumber` / `ownerPin` / `cashierPin` off public `cafes/default_cafe`
 * into staff-only `cafes/default_cafe_private` and strips them from `cafes/default_cafe`.
 */
export async function migrateLegacyPrivateConfigIfNeeded(
  publicCafe: CafeDoc,
  existingPrivate: CafePrivateDoc | null
): Promise<boolean> {
  const s = publicCafe.settings;
  if (!s) return false;

  const hasLegacyStaffAuth = Boolean(
    s.staffAuth &&
      (s.staffAuth.ownerPinHash ||
        s.staffAuth.cashierPinHash ||
        s.staffAuth.orderPinHash ||
        (s.staffAuth.authVersion && s.staffAuth.authVersion > 1))
  );
  const hasLegacyWhatsapp = Boolean(s.ownerWhatsappNumber?.trim());
  const hasLegacyPlaintext = Boolean(s.ownerPin?.trim() || s.cashierPin?.trim());

  if (!hasLegacyStaffAuth && !hasLegacyWhatsapp && !hasLegacyPlaintext && existingPrivate) {
    return false;
  }

  const nextStaffAuth = {
    authVersion: Math.max(
      1,
      existingPrivate?.staffAuth?.authVersion || 1,
      s.staffAuth?.authVersion || 1
    ),
    ...(s.staffAuth?.ownerPinHash ? { ownerPinHash: s.staffAuth.ownerPinHash } : {}),
    ...(s.staffAuth?.cashierPinHash ? { cashierPinHash: s.staffAuth.cashierPinHash } : {}),
    ...(s.staffAuth?.orderPinHash ? { orderPinHash: s.staffAuth.orderPinHash } : {}),
    ...(existingPrivate?.staffAuth?.ownerPinHash
      ? { ownerPinHash: existingPrivate.staffAuth.ownerPinHash }
      : {}),
    ...(existingPrivate?.staffAuth?.cashierPinHash
      ? { cashierPinHash: existingPrivate.staffAuth.cashierPinHash }
      : {}),
    ...(existingPrivate?.staffAuth?.orderPinHash
      ? { orderPinHash: existingPrivate.staffAuth.orderPinHash }
      : {}),
    updatedAt: existingPrivate?.staffAuth?.updatedAt || s.staffAuth?.updatedAt || Date.now(),
  };

  const nextOwnerWhatsapp =
    existingPrivate?.ownerWhatsappNumber?.trim() ||
    s.ownerWhatsappNumber?.trim() ||
    '';

  const now = Date.now();

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    store.cafePrivate = {
      staffAuth: nextStaffAuth,
      ownerWhatsappNumber: nextOwnerWhatsapp,
      updated_at: now,
    };
    const cleanedSettings = { ...store.cafe.settings };
    delete cleanedSettings.staffAuth;
    cleanedSettings.ownerWhatsappNumber = '';
    cleanedSettings.ownerPin = '';
    cleanedSettings.cashierPin = '';
    store.cafe = {
      ...store.cafe,
      settings: cleanedSettings,
      updated_at: now,
    };
    writeLocalStore(store);
    trackWrites(2);
    return true;
  }

  const db = getFirestoreDb();
  const batch = writeBatch(db);
  batch.set(
    tenantPrivateDocRef(db),
    sanitizeForFirestore({
      staffAuth: nextStaffAuth,
      ownerWhatsappNumber: nextOwnerWhatsapp,
      updated_at: now,
    }),
    { merge: true }
  );

  // Strip sensitive fields from public cafes/default_cafe
  batch.update(tenantCafeDocRef(db), {
    'settings.staffAuth': deleteField(),
    'settings.ownerWhatsappNumber': deleteField(),
    'settings.ownerPin': '',
    'settings.cashierPin': '',
    updated_at: now,
  });

  await batch.commit();
  trackWrites(2);
  return true;
}

export async function updateCafeDoc(partial: Partial<CafeDoc>): Promise<void> {
  const updated_at = Date.now();

  // Never allow sensitive private fields to leak back onto public cafes/default_cafe
  let safePartial: Partial<CafeDoc> = partial;
  if (partial.settings) {
    const cleanedSettings: CafeSettings = {
      ...partial.settings,
      ownerPin: '',
      cashierPin: '',
    };
    delete cleanedSettings.staffAuth;
    delete cleanedSettings.ownerWhatsappNumber;
    safePartial = { ...partial, settings: cleanedSettings };
  }

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    store.cafe = {
      ...store.cafe,
      ...safePartial,
      updated_at,
    };
    writeLocalStore(store);
    trackWrites(1);
    return;
  }

  const db = getFirestoreDb();
  const ref = tenantCafeDocRef(db);
  await updateDoc(ref, sanitizeForFirestore({ ...safePartial, updated_at }));
  trackWrites(1);
}

export async function toggleMenuItemStock(
  currentCafe: CafeDoc,
  itemId: string,
  inStock: boolean
): Promise<void> {
  const nextMenu = currentCafe.menuItems.map((item) =>
    item.id === itemId ? { ...item, inStock } : item
  );
  await updateCafeDoc({ menuItems: nextMenu });
}

// ============================================================================
// RULE 2: Portal-Scoped Live Listeners ONLY
// ============================================================================

/** Customer Portal (b): Subscribe to ONLY their single Bill doc (1 doc) */
export function subscribeBillById(
  billId: string,
  onData: (bill: Bill | null) => void
): Unsubscribe {
  if (!isEffectiveFirebaseLive()) {
    let lastHash = '';
    const notify = () => {
      const store = readLocalStore();
      const found = store.bills.find((b) => b.bill_id === billId) ?? null;
      const hash = JSON.stringify(found);
      if (hash !== lastHash) {
        lastHash = hash;
        trackReads(1);
        onData(found);
      }
    };
    notify();
    return subscribeLocalChannel(notify);
  }

  const db = getFirestoreDb();
  const ref = tenantDocRef(db, 'bills', billId);
  trackListenerDelta(1);
  const unsub = onSnapshot(
    ref,
    (snap) => {
      trackReads(1);
      onData(snap.exists() ? (snap.data() as Bill) : null);
    },
    () => {
      // Permission denied on stale bill from another device -> gracefully clear
      onData(null);
    }
  );
  return () => {
    unsub();
    trackListenerDelta(-1);
  };
}

/**
 * Customer Portal (c): Subscribe ONLY to KOTs belonging to myBillId.
 * Locked-in Rule: In Live Firebase Mode, queries strictly by `where('guest_uid', '==', guestUid)`
 * and filters `bill_id` client-side so `resource.data.guest_uid == request.auth.uid` passes
 * with ZERO composite indexes.
 */
export function subscribeKotsByBillId(
  billId: string,
  onData: (kots: KOT[]) => void,
  guestUid?: string | null
): Unsubscribe {
  if (!isEffectiveFirebaseLive()) {
    let lastHash = '';
    const notify = () => {
      const store = readLocalStore();
      const filtered = store.kots
        .filter((k) => k.bill_id === billId)
        .sort((a, b) => a.created_at - b.created_at);
      const hash = JSON.stringify(filtered);
      if (hash !== lastHash) {
        lastHash = hash;
        trackReads(Math.max(1, filtered.length));
        onData(filtered);
      }
    };
    notify();
    return subscribeLocalChannel(notify);
  }

  const db = getFirestoreDb();
  const effectiveUid = guestUid || getCurrentAuthUid();
  if (!effectiveUid) {
    onData([]);
    return () => {};
  }

  const q = query(
    tenantColRef(db, 'kots'),
    where('guest_uid', '==', effectiveUid)
  );
  trackListenerDelta(1);
  const unsub = onSnapshot(
    q,
    (snap) => {
      trackReads(Math.max(1, snap.size));
      const list = snap.docs
        .map((d) => d.data() as KOT)
        .filter((k) => k.bill_id === billId)
        .sort((a, b) => a.created_at - b.created_at);
      onData(list);
    },
    () => {
      onData([]);
    }
  );
  return () => {
    unsub();
    trackListenerDelta(-1);
  };
}

/** Order Portal (KDS): Subscribe ONLY to PENDING & PREPARING KOTs */
export function subscribeOpenKots(
  onData: (kots: KOT[], addedIds: string[], isInitial: boolean) => void
): Unsubscribe {
  if (!isEffectiveFirebaseLive()) {
    let isInitial = true;
    let knownIds = new Set<string>();
    let lastHash = '';
    const notify = () => {
      const store = readLocalStore();
      const open = store.kots
        .filter((k) => k.status === 'PENDING' || k.status === 'PREPARING')
        .sort((a, b) => a.created_at - b.created_at);
      const hash = JSON.stringify(open);
      if (hash !== lastHash || isInitial) {
        lastHash = hash;
        const addedIds = open
          .filter((k) => !knownIds.has(k.kot_id))
          .map((k) => k.kot_id);
        knownIds = new Set(open.map((k) => k.kot_id));
        trackReads(Math.max(1, open.length));
        onData(open, addedIds, isInitial);
        isInitial = false;
      }
    };
    notify();
    return subscribeLocalChannel(notify);
  }

  const db = getFirestoreDb();
  const q = query(
    tenantColRef(db, 'kots'),
    where('status', 'in', ['PENDING', 'PREPARING'])
  );
  let isInitial = true;
  trackListenerDelta(1);
  const unsub = onSnapshot(q, (snap) => {
    trackReads(Math.max(1, snap.size));
    const addedIds = snap
      .docChanges()
      .filter((c) => c.type === 'added')
      .map((c) => (c.doc.data() as KOT).kot_id);
    const list = snap.docs
      .map((d) => d.data() as KOT)
      .sort((a, b) => a.created_at - b.created_at);
    onData(list, addedIds, isInitial);
    isInitial = false;
  });
  return () => {
    unsub();
    trackListenerDelta(-1);
  };
}

/**
 * Admin Live Dashboard: Single live listener for BOTH `OPEN` and `PENDING_APPROVAL` bills
 * (0 extra listeners, 0 composite indexes). Also tracks genuinely new PENDING_APPROVAL arrivals
 * post-initial hydration so Admin can play a subtle arrival chime.
 */
export function subscribeOpenBills(
  onData: (bills: Bill[], addedPendingIds: string[], isInitial: boolean) => void
): Unsubscribe {
  if (!isEffectiveFirebaseLive()) {
    let isInitial = true;
    let knownPendingIds = new Set<string>();
    let lastHash = '';
    const notify = () => {
      const store = readLocalStore();
      const active = store.bills
        .filter((b) => b.status === 'OPEN' || b.status === 'PENDING_APPROVAL')
        .sort((a, b) => b.created_at - a.created_at);
      const hash = JSON.stringify(active);
      if (hash !== lastHash || isInitial) {
        lastHash = hash;
        const pendingNow = active.filter((b) => b.status === 'PENDING_APPROVAL');
        const addedPendingIds = pendingNow
          .filter((b) => !knownPendingIds.has(b.bill_id))
          .map((b) => b.bill_id);
        knownPendingIds = new Set(pendingNow.map((b) => b.bill_id));
        trackReads(Math.max(1, active.length));
        onData(active, addedPendingIds, isInitial);
        isInitial = false;
      }
    };
    notify();
    return subscribeLocalChannel(notify);
  }

  const db = getFirestoreDb();
  const q = query(
    tenantColRef(db, 'bills'),
    where('status', 'in', ['OPEN', 'PENDING_APPROVAL'])
  );
  let isInitial = true;
  let knownPendingIds = new Set<string>();
  trackListenerDelta(1);
  const unsub = onSnapshot(q, (snap) => {
    trackReads(Math.max(1, snap.size));
    const list = snap.docs
      .map((d) => d.data() as Bill)
      .sort((a, b) => b.created_at - a.created_at);
    const pendingNow = list.filter((b) => b.status === 'PENDING_APPROVAL');
    const addedPendingIds = pendingNow
      .filter((b) => !knownPendingIds.has(b.bill_id))
      .map((b) => b.bill_id);
    knownPendingIds = new Set(pendingNow.map((b) => b.bill_id));
    onData(list, addedPendingIds, isInitial);
    isInitial = false;
  });
  return () => {
    unsub();
    trackListenerDelta(-1);
  };
}

/** Admin Live Dashboard: Subscribe ONLY to unresolved Service Requests */
export function subscribeUnresolvedServiceRequests(
  onData: (requests: ServiceRequest[]) => void
): Unsubscribe {
  if (!isEffectiveFirebaseLive()) {
    let lastHash = '';
    const notify = () => {
      const store = readLocalStore();
      const unresolved = store.serviceRequests
        .filter((r) => !r.resolved)
        .sort((a, b) => b.created_at - a.created_at);
      const hash = JSON.stringify(unresolved);
      if (hash !== lastHash) {
        lastHash = hash;
        trackReads(Math.max(1, unresolved.length));
        onData(unresolved);
      }
    };
    notify();
    return subscribeLocalChannel(notify);
  }

  const db = getFirestoreDb();
  const q = query(
    tenantColRef(db, 'serviceRequests'),
    where('resolved', '==', false)
  );
  trackListenerDelta(1);
  const unsub = onSnapshot(q, (snap) => {
    trackReads(Math.max(1, snap.size));
    const list = snap.docs
      .map((d) => d.data() as ServiceRequest)
      .sort((a, b) => b.created_at - a.created_at);
    onData(list);
  });
  return () => {
    unsub();
    trackListenerDelta(-1);
  };
}

// ============================================================================
// RULE 6: Targeted Customer Session Recovery (No Full Scans)
// ============================================================================
export function getSavedTableBillId(tableId: string): string | null {
  if (typeof window === 'undefined') return null;
  return (
    window.localStorage.getItem(`brewos_bill_${tableId}`) ||
    window.localStorage.getItem(`brewos_default_cafe_bill_${tableId}`)
  );
}

export function setSavedTableBillId(tableId: string, billId: string | null): void {
  if (typeof window === 'undefined') return;
  const key = `brewos_bill_${tableId}`;
  if (billId) {
    window.localStorage.setItem(key, billId);
  } else {
    window.localStorage.removeItem(key);
    window.localStorage.removeItem(`brewos_default_cafe_bill_${tableId}`);
  }
}

export async function getBillOnce(billId: string): Promise<Bill | null> {
  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    trackReads(1);
    return store.bills.find((b) => b.bill_id === billId) ?? null;
  }
  try {
    const db = getFirestoreDb();
    const snap = await getDoc(tenantDocRef(db, 'bills', billId));
    trackReads(1);
    return snap.exists() ? (snap.data() as Bill) : null;
  } catch {
    return null;
  }
}

export async function fetchBillOnceStrict(
  billId: string
): Promise<
  | { status: 'FOUND'; bill: Bill }
  | { status: 'NOT_FOUND' }
  | { status: 'ERROR' }
> {
  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    trackReads(1);
    const found = store.bills.find((b) => b.bill_id === billId);
    return found ? { status: 'FOUND', bill: found } : { status: 'NOT_FOUND' };
  }
  try {
    const db = getFirestoreDb();
    const snap = await getDoc(tenantDocRef(db, 'bills', billId));
    trackReads(1);
    return snap.exists()
      ? { status: 'FOUND', bill: snap.data() as Bill }
      : { status: 'NOT_FOUND' };
  } catch {
    return { status: 'ERROR' };
  }
}

/**
 * Targeted Session Recovery (Guest-Safe):
 * 1. Check localStorage brewos_bill_{tableId} and do a single getDoc.
 * 2. Only if absent/paid, run ONE single-field query `where('guest_uid', '==', currentUid)`
 *    and filter table_id / status / phone client-side (zero composite indexes, passes guest rules).
 */
export async function recoverCustomerSession(
  tableId: string,
  customerPhone?: string,
  guestUid?: string | null
): Promise<Bill | null> {
  const savedBillId = getSavedTableBillId(tableId);
  if (savedBillId) {
    const existing = await getBillOnce(savedBillId);
    if (existing && existing.status === 'OPEN' && existing.table_id === tableId) {
      return existing;
    }
    setSavedTableBillId(tableId, null);
  }

  if (!customerPhone) return null;
  const normalizedPhone = customerPhone.replace(/\D/g, '');
  if (!normalizedPhone) return null;

  if (!isEffectiveFirebaseLive()) {
    const openOnTable = await fetchOpenBillsForTableOnce(tableId);
    const matched = openOnTable.find(
      (b) => b.customer_phone.replace(/\D/g, '') === normalizedPhone
    );
    if (matched) {
      setSavedTableBillId(tableId, matched.bill_id);
      return matched;
    }
    return null;
  }

  const uid = guestUid || (await ensureGuestAnonymousAuth());
  if (!uid) return null;

  try {
    const db = getFirestoreDb();
    const q = query(tenantColRef(db, 'bills'), where('guest_uid', '==', uid));
    const snap = await getDocs(q);
    trackReads(Math.max(1, snap.size));
    const matched = snap.docs
      .map((d) => d.data() as Bill)
      .filter((b) => b.table_id === tableId && b.status === 'OPEN')
      .sort((a, b) => b.created_at - a.created_at)
      .find((b) => b.customer_phone.replace(/\D/g, '') === normalizedPhone);
    if (matched) {
      setSavedTableBillId(tableId, matched.bill_id);
      return matched;
    }
    return null;
  } catch {
    return null;
  }
}

/** On-Demand Fetch for Staff Order Portal Assisted Ordering */
export async function fetchOpenBillsForTableOnce(tableId: string): Promise<Bill[]> {
  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const list = store.bills
      .filter((b) => b.table_id === tableId && b.status === 'OPEN')
      .sort((a, b) => b.created_at - a.created_at);
    trackReads(Math.max(1, list.length));
    return list;
  }

  const db = getFirestoreDb();
  const q = query(
    tenantColRef(db, 'bills'),
    where('table_id', '==', tableId),
    where('status', '==', 'OPEN')
  );
  const snap = await getDocs(q);
  trackReads(Math.max(1, snap.size));
  return snap.docs
    .map((d) => d.data() as Bill)
    .sort((a, b) => b.created_at - a.created_at);
}

/**
 * Anti-spam guard for Public Online Takeaways:
 * Locked-in Rule: Queries strictly by `where('guest_uid', '==', currentUid)` and filters
 * source/status/phone client-side so Firestore guest ownership rules pass with ZERO composite indexes.
 */
export async function findActiveOnlineTakeawayForPhoneOnce(
  phoneRaw: string,
  guestUid?: string | null
): Promise<Bill | null> {
  const phone10 = normalize10DigitPhone(phoneRaw);
  if (!phone10) return null;

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const matched = store.bills.find(
      (b) =>
        b.source === 'ONLINE_TAKEAWAY' &&
        (b.status === 'PENDING_APPROVAL' || b.status === 'OPEN') &&
        normalize10DigitPhone(b.customer_phone) === phone10
    );
    trackReads(1);
    return matched ?? null;
  }

  const uid = guestUid || (await ensureGuestAnonymousAuth());
  if (!uid) return null;

  try {
    const db = getFirestoreDb();
    const q = query(tenantColRef(db, 'bills'), where('guest_uid', '==', uid));
    const snap = await getDocs(q);
    trackReads(Math.max(1, snap.size));
    const matched = snap.docs
      .map((d) => d.data() as Bill)
      .find(
        (b) =>
          b.source === 'ONLINE_TAKEAWAY' &&
          (b.status === 'OPEN' || b.status === 'PENDING_APPROVAL') &&
          normalize10DigitPhone(b.customer_phone) === phone10
      );
    return matched ?? null;
  } catch {
    return null;
  }
}

// ============================================================================
// RULE 3: On-Demand Historical Reads ONLY (Zero onSnapshot, limit(50) + Cursor)
// ============================================================================
export interface PaginatedResult<T> {
  items: T[];
  hasMore: boolean;
  cursor: QueryDocumentSnapshot<DocumentData> | number | null;
}

export async function fetchArchivedBillsPage(
  pageSize = 50,
  cursor: QueryDocumentSnapshot<DocumentData> | number | null = null
): Promise<PaginatedResult<Bill>> {
  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const paid = store.bills
      .filter((b) => b.status === 'PAID')
      .sort((a, b) => (b.paid_at || b.created_at) - (a.paid_at || a.created_at));
    const offset = typeof cursor === 'number' ? cursor : 0;
    const slice = paid.slice(offset, offset + pageSize);
    trackReads(Math.max(1, slice.length));
    return {
      items: slice,
      hasMore: offset + pageSize < paid.length,
      cursor: offset + slice.length,
    };
  }

  const db = getFirestoreDb();
  const baseQuery =
    cursor && typeof cursor !== 'number'
      ? query(
          tenantColRef(db, 'bills'),
          where('status', '==', 'PAID'),
          startAfter(cursor),
          limit(pageSize)
        )
      : query(
          tenantColRef(db, 'bills'),
          where('status', '==', 'PAID'),
          limit(pageSize)
        );
  const snap = await getDocs(baseQuery);
  trackReads(Math.max(1, snap.size));
  const items = snap.docs
    .map((d) => d.data() as Bill)
    .sort((a, b) => (b.paid_at || b.created_at) - (a.paid_at || a.created_at));
  return {
    items,
    hasMore: snap.docs.length === pageSize,
    cursor: snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null,
  };
}

export async function fetchAuditLogsPage(
  pageSize = 50,
  cursor: QueryDocumentSnapshot<DocumentData> | number | null = null
): Promise<PaginatedResult<AuditLog>> {
  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const sorted = [...store.auditLogs].sort((a, b) => b.created_at - a.created_at);
    const offset = typeof cursor === 'number' ? cursor : 0;
    const slice = sorted.slice(offset, offset + pageSize);
    trackReads(Math.max(1, slice.length));
    return {
      items: slice,
      hasMore: offset + pageSize < sorted.length,
      cursor: offset + slice.length,
    };
  }

  const db = getFirestoreDb();
  const baseQuery =
    cursor && typeof cursor !== 'number'
      ? query(tenantColRef(db, 'auditLogs'), startAfter(cursor), limit(pageSize))
      : query(tenantColRef(db, 'auditLogs'), limit(pageSize));
  const snap = await getDocs(baseQuery);
  trackReads(Math.max(1, snap.size));
  const items = snap.docs
    .map((d) => d.data() as AuditLog)
    .sort((a, b) => b.created_at - a.created_at);
  return {
    items,
    hasMore: snap.docs.length === pageSize,
    cursor: snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null,
  };
}

/**
 * On-demand Z-Report fetchers (ZERO onSnapshot, single-field queries only — no composite indexes required).
 * Filters by local calendar day client-side so IST midnight resets accurately.
 */
export async function fetchAllPaidBillsForReportOnce(maxLimit = 500): Promise<Bill[]> {
  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const paid = store.bills
      .filter((b) => b.status === 'PAID')
      .sort((a, b) => (b.paid_at || b.created_at) - (a.paid_at || a.created_at));
    trackReads(Math.max(1, paid.length));
    return paid;
  }

  const db = getFirestoreDb();
  const q = query(
    tenantColRef(db, 'bills'),
    where('status', '==', 'PAID'),
    limit(maxLimit)
  );
  const snap = await getDocs(q);
  trackReads(Math.max(1, snap.size));
  return snap.docs
    .map((d) => d.data() as Bill)
    .sort((a, b) => (b.paid_at || b.created_at) - (a.paid_at || a.created_at));
}

export async function fetchAuditLogsForReportOnce(maxLimit = 250): Promise<AuditLog[]> {
  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const logs = [...store.auditLogs].sort((a, b) => b.created_at - a.created_at);
    trackReads(Math.max(1, logs.length));
    return logs;
  }

  const db = getFirestoreDb();
  const q = query(tenantColRef(db, 'auditLogs'), limit(maxLimit));
  const snap = await getDocs(q);
  trackReads(Math.max(1, snap.size));
  return snap.docs
    .map((d) => d.data() as AuditLog)
    .sort((a, b) => b.created_at - a.created_at);
}

// ============================================================================
// BATCH 3: Quota-Safe Analytics & CRM On-Demand Queries (ZERO onSnapshot / ZERO Composite Indexes)
// ============================================================================

/** Single-field range query on dailySummaries: 7D <= 7 reads, 30D <= 30 reads */
export async function fetchDailySummariesRangeOnce(
  startDate: string,
  endDate: string
): Promise<DailySummaryDoc[]> {
  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const list = Object.values(store.dailySummaries || {})
      .filter((d) => d.date >= startDate && d.date <= endDate)
      .sort((a, b) => a.date.localeCompare(b.date));
    trackReads(Math.max(1, list.length));
    return list;
  }

  const db = getFirestoreDb();
  const q = query(
    tenantColRef(db, 'dailySummaries'),
    where('date', '>=', startDate),
    where('date', '<=', endDate)
  );
  const snap = await getDocs(q);
  trackReads(Math.max(1, snap.size));
  return snap.docs
    .map((d) => d.data() as DailySummaryDoc)
    .sort((a, b) => a.date.localeCompare(b.date));
}

// In-memory session cache for Customer Live Tracker prep-time estimate (max 1 getDoc per local day)
let cachedTodaySummaryDate: string | null = null;
let cachedTodaySummaryDoc: DailySummaryDoc | null = null;
let cachedTodaySummaryLoaded = false;

/**
 * Performs AT MOST ONE on-demand getDoc on `dailySummaries/{todayLocalDate}` per browser session
 * (NEVER onSnapshot). Used by Customer Live Tracker to show live Barista/Kitchen prep estimates.
 */
export async function fetchTodayDailySummaryOnce(): Promise<DailySummaryDoc | null> {
  const today = getLocalDateKey();
  if (cachedTodaySummaryLoaded && cachedTodaySummaryDate === today) {
    return cachedTodaySummaryDoc;
  }

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const docData = store.dailySummaries?.[today] ?? null;
    trackReads(1);
    cachedTodaySummaryDate = today;
    cachedTodaySummaryDoc = docData;
    cachedTodaySummaryLoaded = true;
    return docData;
  }

  try {
    const db = getFirestoreDb();
    const snap = await getDoc(tenantDocRef(db, 'dailySummaries', today));
    trackReads(1);
    const docData = snap.exists() ? (snap.data() as DailySummaryDoc) : null;
    cachedTodaySummaryDate = today;
    cachedTodaySummaryDoc = docData;
    cachedTodaySummaryLoaded = true;
    return docData;
  } catch {
    cachedTodaySummaryDate = today;
    cachedTodaySummaryDoc = null;
    cachedTodaySummaryLoaded = true;
    return null;
  }
}

/** Single-field orderBy query on customers — loaded strictly when VIP & Retention tab opens */
export async function fetchTopCustomersOnce(
  maxLimit = 150
): Promise<CustomerProfileDoc[]> {
  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const list = Object.values(store.customers || {})
      .sort((a, b) => b.totalSpend - a.totalSpend)
      .slice(0, maxLimit);
    trackReads(Math.max(1, list.length));
    return list;
  }

  const db = getFirestoreDb();
  const q = query(
    tenantColRef(db, 'customers'),
    orderBy('totalSpend', 'desc'),
    limit(maxLimit)
  );
  const snap = await getDocs(q);
  trackReads(Math.max(1, snap.size));
  return snap.docs.map((d) => d.data() as CustomerProfileDoc);
}

/**
 * On-demand CA / GST Export fetch strictly on Download click.
 * Uses single-field query `where('paid_month', '==', monthKey)`.
 * Automatically falls back to legacy `status == 'PAID'` scan filtered client-side if no bills have `paid_month` yet.
 */
export async function fetchPaidBillsForMonthOnce(monthKey: string): Promise<Bill[]> {
  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const matched = store.bills
      .filter((b) => {
        if (b.status !== 'PAID') return false;
        const m = b.paid_month || getLocalMonthKey(b.paid_at || b.created_at);
        return m === monthKey;
      })
      .sort((a, b) => (a.paid_at || a.created_at) - (b.paid_at || b.created_at));
    trackReads(Math.max(1, matched.length));
    return matched;
  }

  const db = getFirestoreDb();
  const primarySnap = await getDocs(
    query(tenantColRef(db, 'bills'), where('paid_month', '==', monthKey))
  );
  trackReads(Math.max(1, primarySnap.size));
  const byId = new Map<string, Bill>();
  primarySnap.docs.forEach((d) => {
    const b = d.data() as Bill;
    if (b.status === 'PAID') byId.set(b.bill_id, b);
  });

  // Fallback for pre-Batch-3 historical bills lacking `paid_month`
  if (byId.size === 0) {
    const fallbackSnap = await getDocs(
      query(tenantColRef(db, 'bills'), where('status', '==', 'PAID'), limit(500))
    );
    trackReads(Math.max(1, fallbackSnap.size));
    fallbackSnap.docs.forEach((d) => {
      const b = d.data() as Bill;
      const m = b.paid_month || getLocalMonthKey(b.paid_at || b.created_at);
      if (m === monthKey) byId.set(b.bill_id, b);
    });
  }

  return Array.from(byId.values()).sort(
    (a, b) => (a.paid_at || a.created_at) - (b.paid_at || b.created_at)
  );
}

/**
 * Owner-triggered Backfill Utility:
 * Scans up to 500 historical PAID bills + up to 250 auditLogs + finished KOTs (optional)
 * and deterministically rebuilds `dailySummaries` & `customers`, while stamping `paid_month`
 * on legacy paid bills so GST exports and Analytics work immediately on pre-Batch-3 history.
 */
export async function backfillPastBillsIntoSummariesOnce(maxBills = 500): Promise<{
  billsScanned: number;
  daysUpdated: number;
  customersUpdated: number;
  voidsScanned: number;
}> {
  const [paidBills, auditLogs] = await Promise.all([
    fetchAllPaidBillsForReportOnce(maxBills),
    fetchAuditLogsForReportOnce(250),
  ]);

  // Process bills chronologically so firstVisitAt / lastVisitAt / new vs repeat counts are exact
  const chronological = [...paidBills].sort(
    (a, b) => (a.paid_at || a.created_at) - (b.paid_at || b.created_at)
  );

  const summaryMap = new Map<string, DailySummaryDoc>();
  const customerMap = new Map<string, CustomerProfileDoc>();
  const billsMissingMonth: Bill[] = [];

  for (const bill of chronological) {
    const ts = bill.paid_at || bill.created_at || Date.now();
    const dateKey = getLocalDateKey(ts);
    const monthKey = getLocalMonthKey(ts);
    if (!bill.paid_month) {
      billsMissingMonth.push({ ...bill, paid_month: monthKey });
    }

    let summary = summaryMap.get(dateKey);
    if (!summary) {
      summary = createEmptyDailySummary(dateKey);
      summaryMap.set(dateKey, summary);
    }

    const phone10 = normalize10DigitPhone(bill.customer_phone);
    let customerKind: 'NEW' | 'REPEAT' | 'WALKIN' = 'WALKIN';

    if (phone10) {
      const existing = customerMap.get(phone10);
      if (existing) {
        customerKind = 'REPEAT';
        existing.name = bill.customer_name?.trim() || existing.name;
        existing.visits += 1;
        existing.totalSpend = roundMoney(existing.totalSpend + (bill.total || 0));
        existing.firstVisitAt = Math.min(existing.firstVisitAt, ts);
        existing.lastVisitAt = Math.max(existing.lastVisitAt, ts);
      } else {
        customerKind = 'NEW';
        customerMap.set(phone10, {
          phone: phone10,
          name: bill.customer_name?.trim() || 'Guest',
          visits: 1,
          totalSpend: roundMoney(bill.total || 0),
          firstVisitAt: ts,
          lastVisitAt: ts,
        });
      }
    }

    applyBillToDailySummary(summary, bill, customerKind);
  }

  for (const log of auditLogs) {
    if (log.action !== 'VOID_ITEM') continue;
    const dateKey = getLocalDateKey(log.created_at);
    let summary = summaryMap.get(dateKey);
    if (!summary) {
      summary = createEmptyDailySummary(dateKey);
      summaryMap.set(dateKey, summary);
    }
    applyVoidToDailySummary(summary, log.item_amount || 0);
  }

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    for (const [dk, docData] of summaryMap.entries()) {
      // Preserve existing kotStats if present locally so SLA isn't zeroed out on re-sync
      const prevKotStats = store.dailySummaries?.[dk]?.kotStats;
      if (prevKotStats) {
        docData.kotStats = { ...prevKotStats };
      }
      store.dailySummaries[dk] = docData;
    }
    for (const [phone10, cust] of customerMap.entries()) {
      store.customers[phone10] = cust;
    }
    if (billsMissingMonth.length > 0) {
      const monthById = new Map(billsMissingMonth.map((b) => [b.bill_id, b.paid_month]));
      store.bills = store.bills.map((b) =>
        monthById.has(b.bill_id) ? { ...b, paid_month: monthById.get(b.bill_id) } : b
      );
    }
    writeLocalStore(store);
    trackWrites(summaryMap.size + customerMap.size + billsMissingMonth.length);
    return {
      billsScanned: chronological.length,
      daysUpdated: summaryMap.size,
      customersUpdated: customerMap.size,
      voidsScanned: auditLogs.length,
    };
  }

  // Live Firestore: chunk writes safely under Firestore's 500-op batch ceiling
  const db = getFirestoreDb();
  type PendingOp = () => void;
  let currentBatch = writeBatch(db);
  let opsInBatch = 0;
  let totalWrites = 0;

  const commitIfNeeded = async (force = false) => {
    if (opsInBatch >= 400 || (force && opsInBatch > 0)) {
      await currentBatch.commit();
      totalWrites += opsInBatch;
      currentBatch = writeBatch(db);
      opsInBatch = 0;
    }
  };

  for (const [dk, docData] of summaryMap.entries()) {
    // Exclude zeroed kotStats on merge so existing live KOT SLA metrics are preserved
    const { kotStats: _unusedKotStats, ...restSummary } = docData;
    void _unusedKotStats;
    currentBatch.set(
      tenantDocRef(db, 'dailySummaries', dk),
      sanitizeForFirestore(restSummary),
      { merge: true }
    );
    opsInBatch += 1;
    await commitIfNeeded();
  }

  for (const [phone10, cust] of customerMap.entries()) {
    currentBatch.set(
      tenantDocRef(db, 'customers', phone10),
      sanitizeForFirestore(cust),
      { merge: true }
    );
    opsInBatch += 1;
    await commitIfNeeded();
  }

  for (const legacyBill of billsMissingMonth) {
    currentBatch.update(tenantDocRef(db, 'bills', legacyBill.bill_id), {
      paid_month: legacyBill.paid_month,
    });
    opsInBatch += 1;
    await commitIfNeeded();
  }

  await commitIfNeeded(true);
  trackWrites(totalWrites);
  void (null as PendingOp | null);

  return {
    billsScanned: chronological.length,
    daysUpdated: summaryMap.size,
    customersUpdated: customerMap.size,
    voidsScanned: auditLogs.length,
  };
}

/**
 * Seeds (or idempotently refreshes) a realistic 7-day fake order dataset (today + past 6 days)
 * into either Local Preview Mode or Live Firestore, including PAID bills, void audit logs,
 * dailySummaries with KOT SLA metrics, and VIP / Missing Regular customer profiles.
 */
export async function seedSevenDaySampleOrdersOnce(menuItems?: MenuItem[]): Promise<{
  billsSeeded: number;
  daysSeeded: number;
  customersSeeded: number;
  voidsSeeded: number;
}> {
  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const demo = buildSevenDayDemoDataset(menuItems || store.cafe.menuItems);

    const demoBillMap = new Map(demo.bills.map((b) => [b.bill_id, b]));
    const nonDemoBills = store.bills.filter((b) => !b.bill_id.startsWith('BOS-DEMO-'));
    store.bills = [...nonDemoBills, ...Array.from(demoBillMap.values())];

    const demoLogMap = new Map(demo.auditLogs.map((l) => [l.log_id, l]));
    const nonDemoLogs = store.auditLogs.filter((l) => !l.log_id.startsWith('AUD-DEMO-'));
    store.auditLogs = [...nonDemoLogs, ...Array.from(demoLogMap.values())];

    writeLocalStore(store);

    const backfillRes = await backfillPastBillsIntoSummariesOnce(500);
    const updatedStore = readLocalStore();
    for (const [dk, demoSum] of Object.entries(demo.dailySummaries)) {
      const target = updatedStore.dailySummaries[dk];
      if (
        target &&
        target.kotStats.baristaCount === 0 &&
        target.kotStats.kitchenCount === 0
      ) {
        target.kotStats = { ...demoSum.kotStats };
      }
    }
    for (const [phone, missingCust] of Object.entries(demo.missingRegularCustomers)) {
      updatedStore.customers[phone] = missingCust;
    }
    writeLocalStore(updatedStore);
    trackWrites(Object.keys(demo.dailySummaries).length + Object.keys(demo.missingRegularCustomers).length);

    return {
      billsSeeded: demo.bills.length,
      daysSeeded: Math.max(backfillRes.daysUpdated, Object.keys(demo.dailySummaries).length),
      customersSeeded: Object.keys(updatedStore.customers).length,
      voidsSeeded: demo.auditLogs.length,
    };
  }

  // Live Firestore Mode: idempotent deterministic IDs via writeBatch
  const db = getFirestoreDb();
  let activeMenu = menuItems;
  if (!activeMenu) {
    const cafeSnap = await getDoc(tenantCafeDocRef(db));
    trackReads(1);
    activeMenu = cafeSnap.exists() ? (cafeSnap.data() as CafeDoc).menuItems : undefined;
  }
  const demo = buildSevenDayDemoDataset(activeMenu);

  let batch = writeBatch(db);
  let ops = 0;
  let totalWrites = 0;

  const commitIfNeeded = async (force = false) => {
    if (ops >= 400 || (force && ops > 0)) {
      await batch.commit();
      totalWrites += ops;
      batch = writeBatch(db);
      ops = 0;
    }
  };

  for (const bill of demo.bills) {
    batch.set(tenantDocRef(db, 'bills', bill.bill_id), sanitizeForFirestore(bill));
    ops += 1;
    await commitIfNeeded();
  }

  for (const log of demo.auditLogs) {
    batch.set(tenantDocRef(db, 'auditLogs', log.log_id), sanitizeForFirestore(log));
    ops += 1;
    await commitIfNeeded();
  }

  for (const [phone, cust] of Object.entries(demo.missingRegularCustomers)) {
    batch.set(tenantDocRef(db, 'customers', phone), sanitizeForFirestore(cust), { merge: true });
    ops += 1;
    await commitIfNeeded();
  }

  await commitIfNeeded(true);

  const backfillRes = await backfillPastBillsIntoSummariesOnce(500);

  // Merge KOT SLA stats & missing regulars so Overview SLA gauges + Retention work immediately
  let postBatch = writeBatch(db);
  let postOps = 0;
  for (const [dk, demoSum] of Object.entries(demo.dailySummaries)) {
    postBatch.set(
      tenantDocRef(db, 'dailySummaries', dk),
      { kotStats: sanitizeForFirestore(demoSum.kotStats) },
      { merge: true }
    );
    postOps += 1;
  }
  for (const [phone, cust] of Object.entries(demo.missingRegularCustomers)) {
    postBatch.set(tenantDocRef(db, 'customers', phone), sanitizeForFirestore(cust), { merge: true });
    postOps += 1;
  }
  if (postOps > 0) {
    await postBatch.commit();
    totalWrites += postOps;
  }

  trackWrites(totalWrites);

  return {
    billsSeeded: demo.bills.length,
    daysSeeded: Math.max(backfillRes.daysUpdated, Object.keys(demo.dailySummaries).length),
    customersSeeded:
      backfillRes.customersUpdated + Object.keys(demo.missingRegularCustomers).length,
    voidsSeeded: demo.auditLogs.length,
  };
}

/**
 * Zero-fanout, race-safe daily auto-incrementing Takeaway Token generator (#101, #102, ...).
 * Stored inside isolated `cafes/default_cafe_counters` (NEVER subscribed with onSnapshot,
 * and NEVER writes to `cafes/default_cafe`) so public takeaway bursts cause ZERO menu snapshot
 * fan-out reads across connected guest phones.
 * Seeds mid-day from `cafes/default_cafe` once if `takeawayTokenDate` is not yet on counters doc.
 */
export async function allocateTakeawayTokenAtomic(): Promise<string> {
  const today = getLocalDateKey();

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const baseDate = store.takeawayTokenDate ?? store.cafe.takeawayTokenDate;
    const baseNum =
      store.takeawayTokenDate !== undefined
        ? Number(store.lastTakeawayToken) || 100
        : Number(store.cafe.lastTakeawayToken) || 100;
    const sameDay = baseDate === today;
    const nextNum = sameDay ? Math.max(101, baseNum + 1) : 101;
    store.takeawayTokenDate = today;
    store.lastTakeawayToken = nextNum;
    writeLocalStore(store);
    trackWrites(1);
    return `#${nextNum}`;
  }

  const db = getFirestoreDb();
  const counterRef = tenantCountersDocRef(db);
  const cafeRef = tenantCafeDocRef(db);
  let extraSeedRead = 0;

  const nextNum = await runTransaction(db, async (tx) => {
    const counterSnap = await tx.get(counterRef);
    const counterData = counterSnap.exists()
      ? (counterSnap.data() as {
          takeawayTokenDate?: string;
          lastTakeawayToken?: number;
        })
      : {};

    let baseDate = counterData.takeawayTokenDate;
    let baseNum = Number(counterData.lastTakeawayToken) || 100;

    // One-time safe mid-day seed from cafes/default_cafe if counters doc lacks takeawayTokenDate
    if (!baseDate) {
      const cafeSnap = await tx.get(cafeRef);
      extraSeedRead = 1;
      if (cafeSnap.exists()) {
        const cafeData = cafeSnap.data() as CafeDoc;
        baseDate = cafeData.takeawayTokenDate;
        baseNum = Number(cafeData.lastTakeawayToken) || 100;
      }
    }

    const sameDay = baseDate === today;
    const allocated = sameDay ? Math.max(101, baseNum + 1) : 101;

    tx.set(
      counterRef,
      {
        takeawayTokenDate: today,
        lastTakeawayToken: allocated,
        updated_at: Date.now(),
      },
      { merge: true }
    );
    return allocated;
  });

  trackReads(1 + extraSeedRead);
  trackWrites(1);
  return `#${nextNum}`;
}

/**
 * Zero-fanout sequential humanized Bill Number allocator (#1001, #1002, ...).
 * Stored in isolated `cafes/default_cafe_counters` document (NEVER subscribed with onSnapshot)
 * so incrementing bill numbers causes ZERO fan-out reads to connected customers or tablets.
 */
export async function allocateSequentialBillNumberAtomic(): Promise<string> {
  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const prevNum = Math.max(1000, Number(store.lastBillNumber) || 1000);
    const nextNum = prevNum + 1;
    store.lastBillNumber = nextNum;
    writeLocalStore(store);
    trackWrites(1);
    return `#${nextNum}`;
  }

  const db = getFirestoreDb();
  const counterRef = tenantCountersDocRef(db);
  const nextNum = await runTransaction(db, async (tx) => {
    const snap = await tx.get(counterRef);
    const rawLast = snap.exists()
      ? Number((snap.data() as { lastBillNumber?: number }).lastBillNumber) || 1000
      : 1000;
    const allocated = Math.max(1001, rawLast + 1);
    tx.set(
      counterRef,
      {
        lastBillNumber: allocated,
        updated_at: Date.now(),
      },
      { merge: true }
    );
    return allocated;
  });

  trackReads(1);
  trackWrites(1);
  return `#${nextNum}`;
}

/**
 * Allocates a strictly consecutive, gap-free Indian Financial Year GST Invoice Number
 * (e.g., "INV/26-27/0001") stored in `cafes/default_cafe_counters` (`invoiceFy`, `lastInvoiceNumber`).
 * CRITICAL GST RULE: Called ONLY when a bill is settled (`PAID`) — NEVER on open/cancelled orders.
 */
export async function allocateGstInvoiceNumberAtomic(
  timestamp?: number
): Promise<string> {
  const fyKey = getIndianFinancialYearKey(timestamp);

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const nextSeq =
      store.invoiceFy === fyKey
        ? Math.max(0, Number(store.lastInvoiceNumber) || 0) + 1
        : 1;
    store.invoiceFy = fyKey;
    store.lastInvoiceNumber = nextSeq;
    writeLocalStore(store);
    trackWrites(1);
    return formatInvoiceNumber(fyKey, nextSeq);
  }

  const db = getFirestoreDb();
  const counterRef = tenantCountersDocRef(db);
  const allocated = await runTransaction(db, async (tx) => {
    const snap = await tx.get(counterRef);
    const data = snap.exists()
      ? (snap.data() as { invoiceFy?: string; lastInvoiceNumber?: number })
      : {};
    const nextSeq =
      data.invoiceFy === fyKey
        ? Math.max(0, Number(data.lastInvoiceNumber) || 0) + 1
        : 1;
    tx.set(
      counterRef,
      {
        invoiceFy: fyKey,
        lastInvoiceNumber: nextSeq,
        updated_at: Date.now(),
      },
      { merge: true }
    );
    return formatInvoiceNumber(fyKey, nextSeq);
  });

  trackReads(1);
  trackWrites(1);
  return allocated;
}

/**
 * Daily auto-fallback External Order ID allocator for peak-rush Zomato/Swiggy entry
 * (e.g. ZOM-01, ZOM-02 / SWG-01, SWG-02) stored inside isolated `cafes/default_cafe_counters`.
 */
export async function allocateAggregatorFallbackIdAtomic(
  channel: AggregatorChannel
): Promise<string> {
  const today = getLocalDateKey();
  const prefix = channel === 'ZOMATO' ? 'ZOM' : 'SWG';

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const sameDay = store.aggregatorCounterDate === today;
    const prevZom = sameDay ? Number(store.lastZomatoFallbackSeq) || 0 : 0;
    const prevSwg = sameDay ? Number(store.lastSwiggyFallbackSeq) || 0 : 0;
    const nextSeq = channel === 'ZOMATO' ? prevZom + 1 : prevSwg + 1;
    store.aggregatorCounterDate = today;
    store.lastZomatoFallbackSeq = channel === 'ZOMATO' ? nextSeq : prevZom;
    store.lastSwiggyFallbackSeq = channel === 'SWIGGY' ? nextSeq : prevSwg;
    writeLocalStore(store);
    trackWrites(1);
    return `${prefix}-${String(nextSeq).padStart(2, '0')}`;
  }

  const db = getFirestoreDb();
  const counterRef = tenantCountersDocRef(db);
  const nextSeq = await runTransaction(db, async (tx) => {
    const snap = await tx.get(counterRef);
    const data = snap.exists()
      ? (snap.data() as {
          aggregatorCounterDate?: string;
          lastZomatoFallbackSeq?: number;
          lastSwiggyFallbackSeq?: number;
        })
      : {};
    const sameDay = data.aggregatorCounterDate === today;
    const prevZom = sameDay ? Number(data.lastZomatoFallbackSeq) || 0 : 0;
    const prevSwg = sameDay ? Number(data.lastSwiggyFallbackSeq) || 0 : 0;
    const allocated = channel === 'ZOMATO' ? prevZom + 1 : prevSwg + 1;
    tx.set(
      counterRef,
      {
        aggregatorCounterDate: today,
        lastZomatoFallbackSeq: channel === 'ZOMATO' ? allocated : prevZom,
        lastSwiggyFallbackSeq: channel === 'SWIGGY' ? allocated : prevSwg,
        updated_at: Date.now(),
      },
      { merge: true }
    );
    return allocated;
  });

  trackReads(1);
  trackWrites(1);
  return `${prefix}-${String(nextSeq).padStart(2, '0')}`;
}

// ============================================================================
// ATOMIC MUTATIONS (Decoupled Bill vs. KOT Lifecycle & Station Auto-Splitting)
// ============================================================================
export interface PlaceOrderParams {
  tableId: string;
  customerName: string;
  customerPhone: string;
  source: BillSource;
  cartItems: CartItem[];
  existingBillId?: string | null;
  prepaidUpi?: boolean;
  orderType?: OrderType;
  channel?: OrderChannel;
  aggregatorOrderId?: string;
  riderOtp?: string;
  parcelChargeWaived?: boolean;
  cafeSettings?: CafeSettings;
  pickupTimeLabel?: string;
  pendingApproval?: boolean;
  guestUid?: string | null;
}

export async function placeOrderAtomic(
  params: PlaceOrderParams
): Promise<{ bill: Bill; createdKots: KOT[] }> {
  const now = Date.now();
  const isAddon = Boolean(params.existingBillId);
  const isPendingApproval = Boolean(params.pendingApproval && !params.existingBillId);

  // Ensure anonymous guest auth UID is stamped on guest orders & propagated to add-on KOTs
  const isGuestOrigin = params.source === 'QR' || params.source === 'ONLINE_TAKEAWAY';
  let resolvedGuestUid: string | undefined = params.guestUid || undefined;
  if (!resolvedGuestUid && isGuestOrigin) {
    resolvedGuestUid = (await ensureGuestAnonymousAuth()) || undefined;
  }

  // Split cart items by station (BARISTA vs KITCHEN)
  const groupedByStation: Record<Station, CartItem[]> = {
    BARISTA: [],
    KITCHEN: [],
  };
  for (const ci of params.cartItems) {
    groupedByStation[ci.menuItem.station].push(ci);
  }

  const stationsToDispatch = (['KITCHEN', 'BARISTA'] as Station[]).filter(
    (st) => groupedByStation[st].length > 0
  );

  // Load existing bill if adding on
  let existingBill: Bill | null = null;
  if (params.existingBillId) {
    existingBill = await getBillOnce(params.existingBillId);
  }

  // Always preserve existing guest_uid on add-ons (even when staff adds items to a guest's bill!)
  const billGuestUid = existingBill?.guest_uid || resolvedGuestUid;

  const requestedChannel: OrderChannel | null =
    params.channel && isAggregatorChannel(params.channel)
      ? params.channel
      : params.source === 'ZOMATO' || params.source === 'SWIGGY'
      ? params.source
      : null;

  const effectiveChannel: OrderChannel = existingBill
    ? getOrderChannel(existingBill)
    : requestedChannel
    ? requestedChannel
    : params.source === 'ONLINE_TAKEAWAY'
    ? 'ONLINE_TAKEAWAY'
    : params.orderType === 'TAKEAWAY' || params.tableId === 'Takeaway'
    ? 'TAKEAWAY'
    : 'DINE_IN';

  const isAgg = isAggregatorChannel(effectiveChannel);

  const effectiveOrderType: OrderType = isAgg
    ? 'TAKEAWAY'
    : existingBill
    ? isTakeawayOrder(existingBill)
      ? 'TAKEAWAY'
      : 'DINE_IN'
    : params.orderType ??
      (params.source === 'ONLINE_TAKEAWAY' || params.tableId === 'Takeaway'
        ? 'TAKEAWAY'
        : 'DINE_IN');

  const effectiveTableId = isAgg
    ? effectiveChannel === 'ZOMATO'
      ? 'Zomato'
      : 'Swiggy'
    : effectiveOrderType === 'TAKEAWAY'
    ? 'Takeaway'
    : existingBill
    ? existingBill.table_id
    : params.tableId;

  const effectiveSource: BillSource = isAgg
    ? effectiveChannel
    : existingBill
    ? existingBill.source
    : params.source;

  // Allocate race-safe daily Takeaway token ONLY for brand-new direct Takeaway bills
  let tokenNumber: string | null = existingBill?.token_number ?? null;
  if (!existingBill && !isAgg && effectiveOrderType === 'TAKEAWAY') {
    tokenNumber = await allocateTakeawayTokenAtomic();
  }

  // External Order ID for Zomato / Swiggy: optional with auto-fallback daily ID (ZOM-01 / SWG-01)
  let resolvedAggregatorOrderId: string | undefined =
    existingBill?.aggregatorOrderId;
  if (!existingBill && isAgg) {
    const cleaned = (params.aggregatorOrderId || '')
      .trim()
      .replace(/^#+/, '')
      .slice(0, 12);
    resolvedAggregatorOrderId =
      cleaned.length > 0
        ? cleaned
        : await allocateAggregatorFallbackIdAtomic(effectiveChannel);
  }

  const resolvedRiderOtp: string | undefined = existingBill
    ? existingBill.riderOtp
    : (params.riderOtp || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 6) ||
      undefined;

  const resolvedCustomerName = existingBill
    ? existingBill.customer_name
    : params.customerName.trim() ||
      (isAgg
        ? `${effectiveChannel === 'ZOMATO' ? 'Zomato' : 'Swiggy'} #${resolvedAggregatorOrderId}`
        : effectiveOrderType === 'TAKEAWAY'
        ? `Takeaway ${tokenNumber || ''}`.trim()
        : 'Walk-in Guest');

  const resolvedCustomerPhone = existingBill
    ? existingBill.customer_phone
    : params.customerPhone.trim();

  const billId = existingBill ? existingBill.bill_id : generateShortId('BOS');
  const displayNumber: string | undefined = existingBill
    ? existingBill.display_number
    : await allocateSequentialBillNumberAtomic();
  const newBillItems: BillItem[] = [];
  const createdKots: KOT[] = [];

  for (let stationIdx = 0; stationIdx < stationsToDispatch.length; stationIdx += 1) {
    const station = stationsToDispatch[stationIdx];
    const kotId = isPendingApproval ? '' : generateShortId('KOT');
    const stationCartItems = groupedByStation[station];
    const kotItems: KOTItem[] = [];

    for (const ci of stationCartItems) {
      const uid = `bi_${now}_${Math.random().toString(36).slice(2, 7)}`;
      newBillItems.push({
        uid,
        menu_item_id: ci.menuItem.id,
        name: ci.menuItem.name,
        category: ci.menuItem.category,
        dietary: ci.effectiveDietary,
        station,
        base_price: ci.menuItem.price,
        unit_price: ci.unitPrice,
        ...(ci.originalUnitPrice !== undefined
          ? { original_unit_price: ci.originalUnitPrice }
          : {}),
        ...(ci.promoLabel ? { promo_label: ci.promoLabel } : {}),
        ...(ci.menuItem.taxExempt ? { taxExempt: true } : {}),
        quantity: ci.quantity,
        modifiers: ci.modifiers,
        note: ci.note,
        kot_id: kotId,
        added_at: now,
      });

      kotItems.push({
        uid,
        menu_item_id: ci.menuItem.id,
        name: ci.menuItem.name,
        quantity: ci.quantity,
        modifiers: ci.modifiers,
        note: ci.note,
        dietary: ci.effectiveDietary,
      });
    }

    // 0 KOT writes while awaiting Admin approval
    if (!isPendingApproval) {
      createdKots.push({
        kot_id: kotId,
        bill_id: billId,
        ...(displayNumber ? { display_number: displayNumber } : {}),
        table_id: effectiveTableId,
        order_type: effectiveOrderType,
        channel: effectiveChannel,
        ...(resolvedAggregatorOrderId
          ? { aggregatorOrderId: resolvedAggregatorOrderId }
          : {}),
        ...(resolvedRiderOtp ? { riderOtp: resolvedRiderOtp } : {}),
        ...(stationIdx > 0 ? { skip_packaging_deduction: true } : {}),
        token_number: tokenNumber,
        ...(params.pickupTimeLabel ? { pickup_time_label: params.pickupTimeLabel } : {}),
        customer_name: resolvedCustomerName,
        ...(resolvedCustomerPhone ? { customer_phone: resolvedCustomerPhone } : {}),
        ...(billGuestUid ? { guest_uid: billGuestUid } : {}),
        is_addon: isAddon,
        source: effectiveSource,
        station,
        items: kotItems,
        status: 'PENDING',
        bill_paid_early: Boolean(params.prepaidUpi && !isAgg),
        inventory_deducted: false,
        created_at: now,
        finished_at: null,
      });
    }
  }

  const combinedItems = existingBill
    ? [...existingBill.items, ...newBillItems]
    : newBillItems;
  const discountType = existingBill ? existingBill.discount_type : 'NONE';
  const discountValue = existingBill ? existingBill.discount_value : 0;

  const parcelWaived = existingBill
    ? Boolean(existingBill.parcel_charge_waived)
    : Boolean(params.parcelChargeWaived);

  const parcelCharge =
    isAgg || effectiveOrderType === 'TAKEAWAY'
      ? params.cafeSettings
        ? calculateParcelCharge(
            combinedItems,
            isAgg ? effectiveChannel : 'TAKEAWAY',
            params.cafeSettings,
            parcelWaived
          )
        : existingBill?.parcel_charge ?? 0
      : 0;

  const activeTaxConfig = existingBill?.tax_mode
    ? resolveBillTaxConfig(existingBill, params.cafeSettings)
    : resolveTaxConfig(params.cafeSettings);

  const totals = computeBillTotals(
    combinedItems,
    discountType,
    discountValue,
    parcelCharge,
    activeTaxConfig,
    isAgg
  );

  const effectivePrepaid = Boolean(params.prepaidUpi && !isPendingApproval && !isAgg);
  const prepaidInvoiceNumber =
    effectivePrepaid && !existingBill
      ? await allocateGstInvoiceNumberAtomic(now)
      : existingBill?.invoice_number;

  // Compact KOT status map stored on Bill for zero-extra-listener KDS progress on Admin Live Tables
  const nextKotStatuses: Record<string, KOTStatus> = {
    ...(existingBill?.kds_kot_statuses || {}),
  };
  for (const kot of createdKots) {
    nextKotStatuses[kot.kot_id] = kot.status;
  }

  const bill: Bill = existingBill
    ? {
        ...existingBill,
        ...(billGuestUid ? { guest_uid: billGuestUid } : {}),
        order_type: effectiveOrderType,
        channel: effectiveChannel,
        ...(resolvedAggregatorOrderId
          ? { aggregatorOrderId: resolvedAggregatorOrderId }
          : {}),
        ...(resolvedRiderOtp ? { riderOtp: resolvedRiderOtp } : {}),
        ...(isAgg ? { gstPaidByAggregator: true } : {}),
        ...(Object.keys(nextKotStatuses).length > 0
          ? { kds_kot_statuses: nextKotStatuses }
          : {}),
        token_number: tokenNumber,
        parcel_charge_waived: parcelWaived,
        items: combinedItems,
        ...totals,
      }
    : {
        bill_id: billId,
        ...(displayNumber ? { display_number: displayNumber } : {}),
        ...(prepaidInvoiceNumber ? { invoice_number: prepaidInvoiceNumber } : {}),
        cafe_id: CAFE_DOC_ID,
        table_id: effectiveTableId,
        order_type: effectiveOrderType,
        channel: effectiveChannel,
        ...(resolvedAggregatorOrderId
          ? { aggregatorOrderId: resolvedAggregatorOrderId }
          : {}),
        ...(resolvedRiderOtp ? { riderOtp: resolvedRiderOtp } : {}),
        ...(isAgg ? { gstPaidByAggregator: true } : {}),
        ...(Object.keys(nextKotStatuses).length > 0
          ? { kds_kot_statuses: nextKotStatuses }
          : {}),
        token_number: tokenNumber,
        ...(params.pickupTimeLabel ? { pickup_time_label: params.pickupTimeLabel } : {}),
        parcel_charge_waived: parcelWaived,
        customer_name: resolvedCustomerName,
        customer_phone: resolvedCustomerPhone,
        ...(billGuestUid ? { guest_uid: billGuestUid } : {}),
        session_token: generateSessionToken(),
        source: effectiveSource,
        status: isPendingApproval
          ? 'PENDING_APPROVAL'
          : effectivePrepaid
          ? 'PAID'
          : 'OPEN',
        items: combinedItems,
        discount_type: discountType,
        discount_value: discountValue,
        ...totals,
        payment_method: effectivePrepaid ? 'UPI' : null,
        created_at: now,
        paid_at: effectivePrepaid ? now : null,
        ...(effectivePrepaid ? { paid_month: getLocalMonthKey(now) } : {}),
      };

  const prepaidDateKey = effectivePrepaid ? getLocalDateKey(now) : '';
  const prepaidPhone10 = effectivePrepaid
    ? normalize10DigitPhone(bill.customer_phone)
    : null;

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const idx = store.bills.findIndex((b) => b.bill_id === bill.bill_id);
    if (idx >= 0) {
      store.bills[idx] = bill;
    } else {
      store.bills.unshift(bill);
    }
    store.kots.push(...createdKots);

    let extraWrites = 0;
    if (effectivePrepaid && !existingBill) {
      let customerKind: 'NEW' | 'REPEAT' | 'WALKIN' = 'WALKIN';
      if (prepaidPhone10) {
        const existingCust = store.customers[prepaidPhone10];
        if (existingCust && existingCust.visits > 0) {
          customerKind = 'REPEAT';
          store.customers[prepaidPhone10] = {
            ...existingCust,
            name: bill.customer_name || existingCust.name,
            visits: existingCust.visits + 1,
            totalSpend: roundMoney(existingCust.totalSpend + bill.total),
            lastVisitAt: now,
          };
        } else {
          customerKind = 'NEW';
          store.customers[prepaidPhone10] = {
            phone: prepaidPhone10,
            name: bill.customer_name || 'Guest',
            visits: 1,
            totalSpend: roundMoney(bill.total),
            firstVisitAt: now,
            lastVisitAt: now,
          };
        }
        extraWrites += 1;
      }
      const sumDoc =
        store.dailySummaries[prepaidDateKey] ||
        createEmptyDailySummary(prepaidDateKey);
      applyBillToDailySummary(sumDoc, bill, customerKind);
      store.dailySummaries[prepaidDateKey] = sumDoc;
      extraWrites += 1;
    }

    writeLocalStore(store);
    trackWrites(1 + createdKots.length + extraWrites);

    // Staff-created orders deduct inventory atomically on creation (0 customer reads/writes)
    if (!isGuestOrigin && createdKots.length > 0) {
      try {
        await deductInventoryForKotsIdempotent({
          kotIds: createdKots.map((k) => k.kot_id),
          includeTakeawayPackaging: !isAddon && (effectiveOrderType === 'TAKEAWAY' || isAgg),
          sourceLabel: isAgg
            ? `${effectiveChannel === 'ZOMATO' ? 'Zomato' : 'Swiggy'} Order`
            : params.source === 'ADMIN_POS'
            ? 'Counter POS Order'
            : 'KDS Assisted Order',
        });
      } catch (err) {
        console.warn('[BrewOS] Staff order inventory deduction skipped:', err);
      }
    }

    return { bill, createdKots };
  }

  const db = getFirestoreDb();
  let prepaidCustomerKind: 'NEW' | 'REPEAT' | 'WALKIN' = 'WALKIN';
  if (effectivePrepaid && !existingBill && prepaidPhone10) {
    const custSnap = await getDoc(tenantDocRef(db, 'customers', prepaidPhone10));
    trackReads(1);
    const existingCust = custSnap.exists()
      ? (custSnap.data() as CustomerProfileDoc)
      : null;
    prepaidCustomerKind =
      existingCust && existingCust.visits > 0 ? 'REPEAT' : 'NEW';
  }

  const batch = writeBatch(db);
  batch.set(tenantDocRef(db, 'bills', bill.bill_id), sanitizeForFirestore(bill));
  for (const kot of createdKots) {
    batch.set(tenantDocRef(db, 'kots', kot.kot_id), sanitizeForFirestore(kot));
  }

  let extraWrites = 0;
  if (effectivePrepaid && !existingBill) {
    batch.set(
      tenantDocRef(db, 'dailySummaries', prepaidDateKey),
      buildFirestoreBillSummaryMergePayload(
        prepaidDateKey,
        bill,
        prepaidCustomerKind
      ),
      { merge: true }
    );
    extraWrites += 1;
    if (prepaidPhone10) {
      const custPayload: Record<string, unknown> = {
        phone: prepaidPhone10,
        name: bill.customer_name || 'Guest',
        visits: increment(1),
        totalSpend: increment(roundMoney(bill.total)),
        lastVisitAt: now,
      };
      if (prepaidCustomerKind === 'NEW') {
        custPayload.firstVisitAt = now;
      }
      batch.set(tenantDocRef(db, 'customers', prepaidPhone10), custPayload, {
        merge: true,
      });
      extraWrites += 1;
    }
  }

  await batch.commit();
  trackWrites(1 + createdKots.length + extraWrites);

  // Staff-created orders deduct inventory atomically on creation (0 customer reads/writes)
  if (!isGuestOrigin && createdKots.length > 0) {
    try {
      await deductInventoryForKotsIdempotent({
        kotIds: createdKots.map((k) => k.kot_id),
        includeTakeawayPackaging: !isAddon && (effectiveOrderType === 'TAKEAWAY' || isAgg),
        sourceLabel: isAgg
          ? `${effectiveChannel === 'ZOMATO' ? 'Zomato' : 'Swiggy'} Order`
          : params.source === 'ADMIN_POS'
          ? 'Counter POS Order'
          : 'KDS Assisted Order',
      });
    } catch (err) {
      console.warn('[BrewOS] Staff order inventory deduction skipped:', err);
    }
  }

  return { bill, createdKots };
}

export async function updateKotStatus(
  kotId: string,
  status: KOTStatus,
  kotMeta?: Pick<KOT, 'station' | 'created_at' | 'status'> & {
    bill_id?: string;
    inventory_deducted?: boolean;
    order_type?: OrderType;
    channel?: OrderChannel;
    is_addon?: boolean;
    skip_packaging_deduction?: boolean;
  }
): Promise<void> {
  const finished_at = status === 'FINISHED' ? Date.now() : null;
  const todayKey = getLocalDateKey(finished_at || Date.now());

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const targetKot = store.kots.find((k) => k.kot_id === kotId);
    const shouldRollup =
      status === 'FINISHED' && targetKot && targetKot.status !== 'FINISHED';

    store.kots = store.kots.map((k) =>
      k.kot_id === kotId ? { ...k, status, finished_at } : k
    );

    // Sync lightweight KDS prep status onto parent Bill (0 extra Admin listeners)
    const parentBillId = targetKot?.bill_id || kotMeta?.bill_id;
    let syncedBill = false;
    if (parentBillId) {
      store.bills = store.bills.map((b) => {
        if (b.bill_id !== parentBillId) return b;
        syncedBill = true;
        return {
          ...b,
          kds_kot_statuses: {
            ...(b.kds_kot_statuses || {}),
            [kotId]: status,
          },
        };
      });
    }

    if (shouldRollup && targetKot && finished_at) {
      const summary =
        store.dailySummaries[todayKey] || createEmptyDailySummary(todayKey);
      applyKotFinishToDailySummary(summary, targetKot, finished_at);
      store.dailySummaries[todayKey] = summary;
    }

    writeLocalStore(store);
    trackWrites(1 + (shouldRollup ? 1 : 0) + (syncedBill ? 1 : 0));

    // Idempotent KDS deduction when starting or finishing an undeducted ticket
    if (
      (status === 'PREPARING' || status === 'FINISHED') &&
      targetKot &&
      !targetKot.inventory_deducted
    ) {
      try {
        const siblingKots = store.kots.filter(
          (k) => k.bill_id === targetKot.bill_id && !k.is_addon
        );
        const alreadyDeductedSibling = siblingKots.some(
          (k) => k.kot_id !== targetKot.kot_id && k.inventory_deducted
        );
        const isPackagedOrder =
          targetKot.order_type === 'TAKEAWAY' ||
          isAggregatorChannel(targetKot.channel);
        await deductInventoryForKotsIdempotent({
          kotIds: [kotId],
          includeTakeawayPackaging:
            isPackagedOrder &&
            !targetKot.is_addon &&
            !targetKot.skip_packaging_deduction &&
            !alreadyDeductedSibling,
          sourceLabel:
            status === 'PREPARING' ? 'KDS Start Preparing' : 'KDS Mark Finished',
        });
      } catch (err) {
        console.warn('[BrewOS] KDS inventory deduction skipped:', err);
      }
    }
    return;
  }

  const db = getFirestoreDb();
  let billIdForSync = kotMeta?.bill_id;

  if (status === 'FINISHED' && finished_at) {
    let station = kotMeta?.station;
    let createdAt = kotMeta?.created_at;
    let alreadyFinished = kotMeta?.status === 'FINISHED';
    let alreadyDeducted = Boolean(kotMeta?.inventory_deducted);
    let orderType = kotMeta?.order_type;
    let channel = kotMeta?.channel;
    let isAddon = Boolean(kotMeta?.is_addon);
    let skipPkg = Boolean(kotMeta?.skip_packaging_deduction);

    if (!station || !createdAt || !billIdForSync) {
      const snap = await getDoc(tenantDocRef(db, 'kots', kotId));
      trackReads(1);
      if (snap.exists()) {
        const data = snap.data() as KOT;
        station = data.station;
        createdAt = data.created_at;
        billIdForSync = data.bill_id;
        alreadyFinished = data.status === 'FINISHED';
        alreadyDeducted = Boolean(data.inventory_deducted);
        orderType = data.order_type;
        channel = data.channel;
        isAddon = Boolean(data.is_addon);
        skipPkg = Boolean(data.skip_packaging_deduction);
      }
    }

    const batch = writeBatch(db);
    batch.update(tenantDocRef(db, 'kots', kotId), { status, finished_at });

    let writes = 1;
    if (!alreadyFinished && station && createdAt) {
      const prepMs = clampKotPrepMs(createdAt, finished_at);
      const breached = prepMs > SLA_BREACH_THRESHOLD_MS ? 1 : 0;
      const kotStatsPatch =
        station === 'BARISTA'
          ? {
              baristaCount: increment(1),
              baristaTotalMs: increment(prepMs),
              baristaBreaches: increment(breached),
            }
          : {
              kitchenCount: increment(1),
              kitchenTotalMs: increment(prepMs),
              kitchenBreaches: increment(breached),
            };
      batch.set(
        tenantDocRef(db, 'dailySummaries', todayKey),
        {
          date: todayKey,
          dayOfWeek: getDayOfWeekFromDateKey(todayKey),
          kotStats: kotStatsPatch,
          updated_at: finished_at,
        },
        { merge: true }
      );
      writes += 1;
    }
    await batch.commit();
    trackWrites(writes);

    if (billIdForSync) {
      try {
        await updateDoc(tenantDocRef(db, 'bills', billIdForSync), {
          [`kds_kot_statuses.${kotId}`]: status,
        });
        trackWrites(1);
      } catch {
        // Ignore if bill was already deleted/merged
      }
    }

    if (!alreadyDeducted) {
      try {
        await deductInventoryForKotsIdempotent({
          kotIds: [kotId],
          includeTakeawayPackaging:
            (orderType === 'TAKEAWAY' || isAggregatorChannel(channel)) &&
            !isAddon &&
            !skipPkg,
          sourceLabel: 'KDS Mark Finished',
        });
      } catch (err) {
        console.warn('[BrewOS] KDS finish inventory deduction skipped:', err);
      }
    }
    return;
  }

  await updateDoc(tenantDocRef(db, 'kots', kotId), { status, finished_at });
  trackWrites(1);

  if (billIdForSync) {
    try {
      await updateDoc(tenantDocRef(db, 'bills', billIdForSync), {
        [`kds_kot_statuses.${kotId}`]: status,
      });
      trackWrites(1);
    } catch {
      // Ignore if bill was already deleted/merged
    }
  }

  if (status === 'PREPARING' && !kotMeta?.inventory_deducted) {
    try {
      await deductInventoryForKotsIdempotent({
        kotIds: [kotId],
        includeTakeawayPackaging:
          (kotMeta?.order_type === 'TAKEAWAY' ||
            isAggregatorChannel(kotMeta?.channel)) &&
          !kotMeta?.is_addon &&
          !kotMeta?.skip_packaging_deduction,
        sourceLabel: 'KDS Start Preparing',
      });
    } catch (err) {
      console.warn('[BrewOS] KDS preparing inventory deduction skipped:', err);
    }
  }
}

/**
 * Decoupled Early Settlement:
 * Marks Bill PAID and moves it out of live dashboard, while stamping
 * `bill_paid_early: true` on any unfinished child KOTs so KDS keeps cooking them with green PAID badge.
 */
export async function settleBillAtomic(
  bill: Bill,
  paymentMethod: PaymentMethod,
  discountType: DiscountType,
  discountValue: number,
  paymentSplits?: PaymentSplits | null,
  cafeSettings?: CafeSettings
): Promise<Bill> {
  const now = Date.now();
  const channel = getOrderChannel(bill);
  const isAgg = isAggregatorChannel(channel);
  const billTaxCfg = resolveBillTaxConfig(bill, cafeSettings);
  const totals = computeBillTotals(
    bill.items,
    discountType,
    discountValue,
    bill.parcel_charge || 0,
    billTaxCfg,
    isAgg
  );
  const effectivePaymentMethod: PaymentMethod = isAgg ? channel : paymentMethod;
  const normalizedSplits: PaymentSplits | null =
    !isAgg && effectivePaymentMethod === 'Split' && paymentSplits
      ? {
          cash: roundMoney(Math.max(0, paymentSplits.cash)),
          upi: roundMoney(Math.max(0, paymentSplits.upi)),
          card: roundMoney(Math.max(0, paymentSplits.card)),
        }
      : null;

  const aggPayout = isAgg
    ? computeAggregatorPayout(totals.total, channel, cafeSettings)
    : null;

  const todayKey = getLocalDateKey(now);
  const paidMonth = getLocalMonthKey(now);
  const phone10 = normalize10DigitPhone(bill.customer_phone);

  // CRITICAL GST RULE: Allocate gap-free FY invoice_number ONLY on settlement (PAID)
  const invoiceNumber =
    bill.invoice_number || (await allocateGstInvoiceNumberAtomic(now));

  const updatedBill: Bill = {
    ...bill,
    invoice_number: invoiceNumber,
    channel,
    ...(isAgg ? { gstPaidByAggregator: true } : {}),
    ...(aggPayout
      ? {
          estimatedCommissionInr: aggPayout.estimatedCommissionInr,
          estimatedNetPayoutInr: aggPayout.estimatedNetPayoutInr,
        }
      : {}),
    discount_type: discountType,
    discount_value: discountValue,
    ...totals,
    status: 'PAID',
    payment_method: effectivePaymentMethod,
    payment_splits: normalizedSplits,
    paid_at: now,
    paid_month: paidMonth,
  };

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const wasAlreadyPaid =
      store.bills.find((b) => b.bill_id === bill.bill_id)?.status === 'PAID';
    store.bills = store.bills.map((b) =>
      b.bill_id === bill.bill_id ? updatedBill : b
    );
    let updatedKots = 0;
    store.kots = store.kots.map((k) => {
      if (k.bill_id === bill.bill_id && k.status !== 'FINISHED') {
        updatedKots += 1;
        return { ...k, bill_paid_early: true };
      }
      return k;
    });

    let rollupWrites = 0;
    if (!wasAlreadyPaid) {
      let customerKind: 'NEW' | 'REPEAT' | 'WALKIN' = 'WALKIN';
      if (phone10) {
        const existingCust = store.customers[phone10];
        if (existingCust && existingCust.visits > 0) {
          customerKind = 'REPEAT';
          store.customers[phone10] = {
            ...existingCust,
            name: updatedBill.customer_name || existingCust.name,
            visits: existingCust.visits + 1,
            totalSpend: roundMoney(existingCust.totalSpend + updatedBill.total),
            lastVisitAt: now,
          };
        } else {
          customerKind = 'NEW';
          store.customers[phone10] = {
            phone: phone10,
            name: updatedBill.customer_name || 'Guest',
            visits: 1,
            totalSpend: roundMoney(updatedBill.total),
            firstVisitAt: now,
            lastVisitAt: now,
          };
        }
        rollupWrites += 1;
      }

      const summary =
        store.dailySummaries[todayKey] || createEmptyDailySummary(todayKey);
      applyBillToDailySummary(summary, updatedBill, customerKind);
      store.dailySummaries[todayKey] = summary;
      rollupWrites += 1;
    }

    const undeductedKotIds = store.kots
      .filter((k) => k.bill_id === bill.bill_id && !k.inventory_deducted)
      .map((k) => k.kot_id);
    const anyAlreadyDeducted = store.kots.some(
      (k) => k.bill_id === bill.bill_id && !k.is_addon && k.inventory_deducted
    );

    writeLocalStore(store);
    trackWrites(1 + updatedKots + rollupWrites);

    // Fallback idempotent deduction for bills settled before KDS touched child KOTs
    if (undeductedKotIds.length > 0) {
      try {
        await deductInventoryForKotsIdempotent({
          kotIds: undeductedKotIds,
          includeTakeawayPackaging:
            (isTakeawayOrder(bill) || isAgg) && !anyAlreadyDeducted,
          sourceLabel: 'Bill Settlement Fallback',
        });
      } catch (err) {
        console.warn('[BrewOS] Settlement fallback deduction skipped:', err);
      }
    }

    return updatedBill;
  }

  const db = getFirestoreDb();
  const openKotsQuery = query(
    tenantColRef(db, 'kots'),
    where('bill_id', '==', bill.bill_id)
  );
  const [kotSnap, custSnap] = await Promise.all([
    getDocs(openKotsQuery),
    phone10 ? getDoc(tenantDocRef(db, 'customers', phone10)) : Promise.resolve(null),
  ]);
  trackReads(Math.max(1, kotSnap.size) + (phone10 ? 1 : 0));

  let customerKind: 'NEW' | 'REPEAT' | 'WALKIN' = 'WALKIN';
  if (phone10) {
    const existingCust =
      custSnap && custSnap.exists()
        ? (custSnap.data() as CustomerProfileDoc)
        : null;
    customerKind =
      existingCust && existingCust.visits > 0 ? 'REPEAT' : 'NEW';
  }

  const batch = writeBatch(db);
  batch.set(tenantDocRef(db, 'bills', bill.bill_id), sanitizeForFirestore(updatedBill));
  let kotWrites = 0;
  kotSnap.docs.forEach((kd) => {
    const kot = kd.data() as KOT;
    if (kot.status !== 'FINISHED') {
      batch.update(kd.ref, { bill_paid_early: true });
      kotWrites += 1;
    }
  });

  // Atomic rollup into dailySummaries/{YYYY-MM-DD}
  batch.set(
    tenantDocRef(db, 'dailySummaries', todayKey),
    buildFirestoreBillSummaryMergePayload(todayKey, updatedBill, customerKind),
    { merge: true }
  );
  let rollupWrites = 1;

  // Atomic CRM update into customers/{normalized10DigitPhone}
  if (phone10) {
    const custPayload: Record<string, unknown> = {
      phone: phone10,
      name: updatedBill.customer_name || 'Guest',
      visits: increment(1),
      totalSpend: increment(roundMoney(updatedBill.total)),
      lastVisitAt: now,
    };
    if (customerKind === 'NEW') {
      custPayload.firstVisitAt = now;
    }
    batch.set(tenantDocRef(db, 'customers', phone10), custPayload, { merge: true });
    rollupWrites += 1;
  }

  const undeductedKotIds: string[] = [];
  let anyNonAddonDeducted = false;
  kotSnap.docs.forEach((kd) => {
    const kot = kd.data() as KOT;
    if (!kot.inventory_deducted) {
      undeductedKotIds.push(kot.kot_id);
    } else if (!kot.is_addon) {
      anyNonAddonDeducted = true;
    }
  });

  await batch.commit();
  trackWrites(1 + kotWrites + rollupWrites);

  // Fallback idempotent deduction for bills settled before KDS touched child KOTs
  if (undeductedKotIds.length > 0) {
    try {
      await deductInventoryForKotsIdempotent({
        kotIds: undeductedKotIds,
        includeTakeawayPackaging:
          (isTakeawayOrder(bill) || isAgg) && !anyNonAddonDeducted,
        sourceLabel: 'Bill Settlement Fallback',
      });
    } catch (err) {
      console.warn('[BrewOS] Settlement fallback deduction skipped:', err);
    }
  }

  return updatedBill;
}

export async function updateBillDiscount(
  bill: Bill,
  discountType: DiscountType,
  discountValue: number
): Promise<void> {
  const isAgg = Boolean(bill.gstPaidByAggregator || isAggregatorOrder(bill));
  const totals = computeBillTotals(
    bill.items,
    discountType,
    discountValue,
    bill.parcel_charge || 0,
    resolveBillTaxConfig(bill),
    isAgg
  );
  const updated: Bill = {
    ...bill,
    discount_type: discountType,
    discount_value: discountValue,
    ...totals,
  };
  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    store.bills = store.bills.map((b) => (b.bill_id === bill.bill_id ? updated : b));
    writeLocalStore(store);
    trackWrites(1);
    return;
  }

  const db = getFirestoreDb();
  await updateDoc(tenantDocRef(db, 'bills', bill.bill_id), {
    discount_type: discountType,
    discount_value: discountValue,
    ...totals,
  });
  trackWrites(1);
}

/** Merge 2+ OPEN bills on the same table in one atomic batch */
export async function mergeBillsAtomic(
  primaryBill: Bill,
  secondaryBills: Bill[]
): Promise<Bill> {
  if (secondaryBills.length === 0) return primaryBill;
  const secondaryIds = new Set(secondaryBills.map((b) => b.bill_id));
  const mergedItems = [
    ...primaryBill.items,
    ...secondaryBills.flatMap((b) => b.items),
  ];
  const mergedName =
    secondaryBills.length > 0
      ? `${primaryBill.customer_name} + ${secondaryBills
          .map((b) => b.customer_name.split(' ')[0])
          .join(', ')}`
      : primaryBill.customer_name;
  const combinedParcel = roundMoney(
    (primaryBill.parcel_charge || 0) +
      secondaryBills.reduce((sum, b) => sum + (b.parcel_charge || 0), 0)
  );
  const totals = computeBillTotals(
    mergedItems,
    primaryBill.discount_type,
    primaryBill.discount_value,
    combinedParcel,
    resolveBillTaxConfig(primaryBill)
  );
  const updatedPrimary: Bill = {
    ...primaryBill,
    customer_name: mergedName,
    items: mergedItems,
    ...totals,
  };

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    store.bills = store.bills
      .filter((b) => !secondaryIds.has(b.bill_id))
      .map((b) => (b.bill_id === primaryBill.bill_id ? updatedPrimary : b));
    let kotUpdates = 0;
    store.kots = store.kots.map((k) => {
      if (secondaryIds.has(k.bill_id)) {
        kotUpdates += 1;
        return {
          ...k,
          bill_id: primaryBill.bill_id,
          ...(primaryBill.display_number
            ? { display_number: primaryBill.display_number }
            : {}),
          customer_name: mergedName,
        };
      }
      return k;
    });
    writeLocalStore(store);
    trackWrites(1 + secondaryBills.length + kotUpdates);
    return updatedPrimary;
  }

  const db = getFirestoreDb();
  const batch = writeBatch(db);
  batch.set(
    tenantDocRef(db, 'bills', primaryBill.bill_id),
    sanitizeForFirestore(updatedPrimary)
  );

  let extraWrites = 0;
  for (const sec of secondaryBills) {
    batch.delete(tenantDocRef(db, 'bills', sec.bill_id));
    extraWrites += 1;
    const kotSnap = await getDocs(
      query(tenantColRef(db, 'kots'), where('bill_id', '==', sec.bill_id))
    );
    trackReads(Math.max(1, kotSnap.size));
    kotSnap.docs.forEach((kd) => {
      batch.update(kd.ref, {
        bill_id: primaryBill.bill_id,
        ...(primaryBill.display_number
          ? { display_number: primaryBill.display_number }
          : {}),
        customer_name: mergedName,
      });
      extraWrites += 1;
    });
  }

  await batch.commit();
  trackWrites(1 + extraWrites);
  return updatedPrimary;
}

/** Transfer Bill + update active child KOTs' table_id atomically */
export async function transferBillTableAtomic(
  bill: Bill,
  newTableId: string
): Promise<void> {
  if (bill.table_id === newTableId) return;

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    store.bills = store.bills.map((b) =>
      b.bill_id === bill.bill_id ? { ...b, table_id: newTableId } : b
    );
    let kotUpdates = 0;
    store.kots = store.kots.map((k) => {
      if (k.bill_id === bill.bill_id && k.status !== 'FINISHED') {
        kotUpdates += 1;
        return { ...k, table_id: newTableId };
      }
      return k;
    });
    writeLocalStore(store);
    trackWrites(1 + kotUpdates);
    return;
  }

  const db = getFirestoreDb();
  const kotSnap = await getDocs(
    query(tenantColRef(db, 'kots'), where('bill_id', '==', bill.bill_id))
  );
  trackReads(Math.max(1, kotSnap.size));

  const batch = writeBatch(db);
  batch.update(tenantDocRef(db, 'bills', bill.bill_id), { table_id: newTableId });
  let kotWrites = 0;
  kotSnap.docs.forEach((kd) => {
    const kot = kd.data() as KOT;
    if (kot.status !== 'FINISHED') {
      batch.update(kd.ref, { table_id: newTableId });
      kotWrites += 1;
    }
  });
  await batch.commit();
  trackWrites(1 + kotWrites);
}

/**
 * Void Bill Item with mandatory reason → writes immutable auditLogs entry
 * + optional inventory reconciliation (`WASTAGE` vs `RETURN_TO_STOCK`) when KOT was already deducted.
 */
export async function voidBillItemAtomic(
  bill: Bill,
  itemUid: string,
  reason: string,
  actorRole: AdminRole,
  voidStockAction: 'NONE' | 'WASTAGE' | 'RETURN_TO_STOCK' = 'NONE'
): Promise<void> {
  const targetItem = bill.items.find((i) => i.uid === itemUid);
  if (!targetItem || targetItem.voided) return;

  const updatedItems = bill.items.map((i) =>
    i.uid === itemUid ? { ...i, voided: true, void_reason: reason.trim() } : i
  );
  const hasRemainingItems = updatedItems.some((i) => !i.voided);
  const isAgg = Boolean(bill.gstPaidByAggregator || isAggregatorOrder(bill));
  const totals = computeBillTotals(
    updatedItems,
    bill.discount_type,
    bill.discount_value,
    hasRemainingItems ? bill.parcel_charge || 0 : 0,
    resolveBillTaxConfig(bill),
    isAgg
  );
  const updatedBill: Bill = {
    ...bill,
    items: updatedItems,
    ...totals,
  };

  const now = Date.now();
  const auditEntry: AuditLog = {
    log_id: generateShortId('AUD'),
    action: 'VOID_ITEM',
    bill_id: bill.bill_id,
    table_id: bill.table_id,
    item_name: `${targetItem.quantity}x ${targetItem.name}`,
    item_amount: targetItem.unit_price * targetItem.quantity,
    reason: reason.trim(),
    actor_role: actorRole,
    created_at: now,
  };

  const voidTodayKey = getLocalDateKey(auditEntry.created_at);
  const recordedBy: 'Cashier' | 'Owner' = actorRole === 'OWNER' ? 'Owner' : 'Cashier';

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    store.bills = store.bills.map((b) =>
      b.bill_id === bill.bill_id ? updatedBill : b
    );
    store.auditLogs.unshift(auditEntry);
    const summary =
      store.dailySummaries[voidTodayKey] || createEmptyDailySummary(voidTodayKey);
    applyVoidToDailySummary(summary, auditEntry.item_amount);
    store.dailySummaries[voidTodayKey] = summary;

    let extraWrites = 0;
    if (voidStockAction !== 'NONE' && store.cafeInventory) {
      const deltas = resolveOrderLineRecipeDeltas(
        {
          menu_item_id: targetItem.menu_item_id,
          quantity: targetItem.quantity,
          modifiers: targetItem.modifiers,
        },
        store.cafeInventory
      );
      const entries = Object.entries(deltas).filter(([, q]) => q > 0);
      if (entries.length > 0) {
        const nextItems = { ...store.cafeInventory.items };
        const newLogs: StockLogDoc[] = [];
        for (const [ingId, baseQty] of entries) {
          const ing = nextItems[ingId];
          if (!ing) continue;
          const costInr = roundMoney(baseQty * getCostPerBaseUnit(ing));
          if (voidStockAction === 'RETURN_TO_STOCK') {
            nextItems[ingId] = {
              ...ing,
              currentStock: Math.round((ing.currentStock + baseQty) * 1000) / 1000,
              updatedAt: now,
            };
          }
          newLogs.push({
            id: generateShortId('STK'),
            date: voidTodayKey,
            inventoryItemId: ingId,
            itemName: ing.name,
            type: voidStockAction === 'RETURN_TO_STOCK' ? 'VOID_RETURN' : 'WASTAGE',
            deltaBaseUnits: voidStockAction === 'RETURN_TO_STOCK' ? baseQty : -baseQty,
            unitLabel: formatSignedStockDelta(
              voidStockAction === 'RETURN_TO_STOCK' ? baseQty : -baseQty,
              ing.displayUnit,
              ing.baseUnit
            ),
            totalCostInr: costInr > 0 ? costInr : undefined,
            note: `Void ${targetItem.quantity}× ${targetItem.name} (${formatBillNumber(bill)}): ${reason.trim()}`,
            recordedBy,
            createdAt: now,
          });
        }
        if (voidStockAction === 'RETURN_TO_STOCK') {
          store.cafeInventory = {
            ...store.cafeInventory,
            items: nextItems,
            updatedAt: now,
          };
          extraWrites += 1;
        }
        store.stockLogs = [...newLogs, ...(store.stockLogs || [])];
        extraWrites += newLogs.length;
      }
    }

    writeLocalStore(store);
    trackWrites(3 + extraWrites);
    return;
  }

  const db = getFirestoreDb();
  const batch = writeBatch(db);
  batch.set(tenantDocRef(db, 'bills', bill.bill_id), sanitizeForFirestore(updatedBill));
  batch.set(tenantDocRef(db, 'auditLogs', auditEntry.log_id), sanitizeForFirestore(auditEntry));
  batch.set(
    tenantDocRef(db, 'dailySummaries', voidTodayKey),
    {
      date: voidTodayKey,
      dayOfWeek: getDayOfWeekFromDateKey(voidTodayKey),
      voidCount: increment(1),
      voidValue: increment(roundMoney(auditEntry.item_amount)),
      updated_at: auditEntry.created_at,
    },
    { merge: true }
  );

  let extraWrites = 0;
  if (voidStockAction !== 'NONE') {
    const invSnap = await getDoc(tenantInventoryDocRef(db));
    trackReads(1);
    if (invSnap.exists()) {
      const invDoc = invSnap.data() as CafeInventoryDoc;
      const deltas = resolveOrderLineRecipeDeltas(
        {
          menu_item_id: targetItem.menu_item_id,
          quantity: targetItem.quantity,
          modifiers: targetItem.modifiers,
        },
        invDoc
      );
      const entries = Object.entries(deltas).filter(([, q]) => q > 0);
      if (entries.length > 0) {
        const invPatch: Record<string, unknown> = { updatedAt: now };
        let hasStockReturn = false;

        for (const [ingId, baseQty] of entries) {
          const ing = invDoc.items?.[ingId];
          if (!ing) continue;
          const costInr = roundMoney(baseQty * getCostPerBaseUnit(ing));
          if (voidStockAction === 'RETURN_TO_STOCK') {
            invPatch[`items.${ingId}.currentStock`] = increment(baseQty);
            invPatch[`items.${ingId}.updatedAt`] = now;
            hasStockReturn = true;
          }
          const logDoc: StockLogDoc = {
            id: generateShortId('STK'),
            date: voidTodayKey,
            inventoryItemId: ingId,
            itemName: ing.name,
            type: voidStockAction === 'RETURN_TO_STOCK' ? 'VOID_RETURN' : 'WASTAGE',
            deltaBaseUnits: voidStockAction === 'RETURN_TO_STOCK' ? baseQty : -baseQty,
            unitLabel: formatSignedStockDelta(
              voidStockAction === 'RETURN_TO_STOCK' ? baseQty : -baseQty,
              ing.displayUnit,
              ing.baseUnit
            ),
            ...(costInr > 0 ? { totalCostInr: costInr } : {}),
            note: `Void ${targetItem.quantity}× ${targetItem.name} (${formatBillNumber(bill)}): ${reason.trim()}`,
            recordedBy,
            createdAt: now,
          };
          batch.set(tenantDocRef(db, 'stockLogs', logDoc.id), sanitizeForFirestore(logDoc));
          extraWrites += 1;
        }

        if (hasStockReturn) {
          batch.update(tenantInventoryDocRef(db), invPatch);
          extraWrites += 1;
        }
      }
    }
  }

  await batch.commit();
  trackWrites(3 + extraWrites);
}

/**
 * Batch-clears stale early-paid KDS tickets (status !== 'FINISHED' && bill_paid_early)
 * WITHOUT modifying dailySummaries.kotStats SLA metrics.
 */
export async function clearStalePaidKotsOnce(kotIds: string[]): Promise<number> {
  if (kotIds.length === 0) return 0;
  const now = Date.now();
  const idSet = new Set(kotIds);

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    let updated = 0;
    store.kots = store.kots.map((k) => {
      if (idSet.has(k.kot_id) && k.status !== 'FINISHED') {
        updated += 1;
        return { ...k, status: 'FINISHED', finished_at: now };
      }
      return k;
    });
    if (updated > 0) {
      writeLocalStore(store);
      trackWrites(updated);
    }
    return updated;
  }

  const db = getFirestoreDb();
  const batch = writeBatch(db);
  for (const kotId of idSet) {
    batch.update(tenantDocRef(db, 'kots', kotId), {
      status: 'FINISHED',
      finished_at: now,
    });
  }
  await batch.commit();
  trackWrites(idSet.size);
  return idSet.size;
}

/**
 * Approves a `PENDING_APPROVAL` online takeaway:
 * Atomically flips Bill status to `OPEN` and writes Kitchen/Barista KOTs in one single batch.
 */
export async function approvePendingTakeawayAtomic(bill: Bill): Promise<KOT[]> {
  if (bill.status !== 'PENDING_APPROVAL') return [];
  const now = Date.now();
  const activeItems = (bill.items || []).filter((i) => !i.voided);

  const byStation: Record<Station, BillItem[]> = {
    KITCHEN: [],
    BARISTA: [],
  };
  for (const item of activeItems) {
    byStation[item.station].push(item);
  }

  const stationsToDispatch = (['KITCHEN', 'BARISTA'] as Station[]).filter(
    (st) => byStation[st].length > 0
  );

  const createdKots: KOT[] = [];
  const itemKotMap = new Map<string, string>();

  for (const station of stationsToDispatch) {
    const kotId = generateShortId('KOT');
    const kotItems: KOTItem[] = byStation[station].map((bi) => {
      itemKotMap.set(bi.uid, kotId);
      return {
        uid: bi.uid,
        menu_item_id: bi.menu_item_id,
        name: bi.name,
        quantity: bi.quantity,
        modifiers: bi.modifiers,
        note: bi.note,
        dietary: bi.dietary,
      };
    });

    createdKots.push({
      kot_id: kotId,
      bill_id: bill.bill_id,
      ...(bill.display_number ? { display_number: bill.display_number } : {}),
      table_id: bill.table_id || 'Takeaway',
      order_type: 'TAKEAWAY',
      token_number: bill.token_number ?? null,
      ...(bill.pickup_time_label ? { pickup_time_label: bill.pickup_time_label } : {}),
      customer_name: bill.customer_name,
      ...(bill.customer_phone ? { customer_phone: bill.customer_phone } : {}),
      ...(bill.guest_uid ? { guest_uid: bill.guest_uid } : {}),
      is_addon: false,
      source: bill.source,
      station,
      items: kotItems,
      status: 'PENDING',
      bill_paid_early: false,
      inventory_deducted: false,
      created_at: now,
      finished_at: null,
    });
  }

  const updatedBill: Bill = {
    ...bill,
    status: 'OPEN',
    items: bill.items.map((bi) =>
      itemKotMap.has(bi.uid) ? { ...bi, kot_id: itemKotMap.get(bi.uid)! } : bi
    ),
  };

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    store.bills = store.bills.map((b) =>
      b.bill_id === bill.bill_id ? updatedBill : b
    );
    store.kots.push(...createdKots);
    writeLocalStore(store);
    trackWrites(1 + createdKots.length);

    if (createdKots.length > 0) {
      try {
        await deductInventoryForKotsIdempotent({
          kotIds: createdKots.map((k) => k.kot_id),
          includeTakeawayPackaging: true,
          sourceLabel: 'Online Takeaway Approved',
        });
      } catch (err) {
        console.warn('[BrewOS] Approved takeaway deduction skipped:', err);
      }
    }
    return createdKots;
  }

  const db = getFirestoreDb();
  const batch = writeBatch(db);
  batch.set(tenantDocRef(db, 'bills', bill.bill_id), sanitizeForFirestore(updatedBill));
  for (const kot of createdKots) {
    batch.set(tenantDocRef(db, 'kots', kot.kot_id), sanitizeForFirestore(kot));
  }
  await batch.commit();
  trackWrites(1 + createdKots.length);

  if (createdKots.length > 0) {
    try {
      await deductInventoryForKotsIdempotent({
        kotIds: createdKots.map((k) => k.kot_id),
        includeTakeawayPackaging: true,
        sourceLabel: 'Online Takeaway Approved',
      });
    } catch (err) {
      console.warn('[BrewOS] Approved takeaway deduction skipped:', err);
    }
  }
  return createdKots;
}

/**
 * Rejects a `PENDING_APPROVAL` takeaway OR cancels an `OPEN` takeaway (e.g., No-Show).
 * Marks bill `CANCELLED` (excluded from revenue, Z-Report, and GST CSV), closes any active
 * child KOTs without distorting kitchen SLA stats, and writes an immutable audit log entry.
 */
export async function cancelTakeawayBillAtomic(
  bill: Bill,
  reason: string,
  actorRole: AdminRole
): Promise<void> {
  const now = Date.now();
  const cleanReason = reason.trim() || 'Cancelled by cafe';
  const updatedBill: Bill = {
    ...bill,
    status: 'CANCELLED',
    cancel_reason: cleanReason,
    cancelled_at: now,
  };

  const tokenLabel = bill.token_number
    ? `PARCEL ${bill.token_number}`
    : formatBillNumber(bill);

  const auditEntry: AuditLog = {
    log_id: generateShortId('AUD'),
    action: 'CANCEL_TAKEAWAY',
    bill_id: bill.bill_id,
    table_id: bill.table_id,
    item_name: `${tokenLabel} · ${bill.customer_name}`,
    item_amount: bill.total,
    reason: cleanReason,
    actor_role: actorRole,
    created_at: now,
  };

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    store.bills = store.bills.map((b) =>
      b.bill_id === bill.bill_id ? updatedBill : b
    );
    let closedKots = 0;
    store.kots = store.kots.map((k) => {
      if (k.bill_id === bill.bill_id && k.status !== 'FINISHED') {
        closedKots += 1;
        return { ...k, status: 'FINISHED', finished_at: now };
      }
      return k;
    });
    store.auditLogs.unshift(auditEntry);
    writeLocalStore(store);
    trackWrites(2 + closedKots);
    return;
  }

  const db = getFirestoreDb();
  const batch = writeBatch(db);
  batch.set(tenantDocRef(db, 'bills', bill.bill_id), sanitizeForFirestore(updatedBill));
  batch.set(tenantDocRef(db, 'auditLogs', auditEntry.log_id), sanitizeForFirestore(auditEntry));

  let closedKots = 0;
  // Pending approval bills never have KOTs yet, so skip the KOT read to save quota
  if (bill.status !== 'PENDING_APPROVAL') {
    const kotSnap = await getDocs(
      query(tenantColRef(db, 'kots'), where('bill_id', '==', bill.bill_id))
    );
    trackReads(Math.max(1, kotSnap.size));
    kotSnap.docs.forEach((kd) => {
      const k = kd.data() as KOT;
      if (k.status !== 'FINISHED') {
        batch.update(kd.ref, { status: 'FINISHED', finished_at: now });
        closedKots += 1;
      }
    });
  }

  await batch.commit();
  trackWrites(2 + closedKots);
}

// ============================================================================
// Service Requests (Need Water, Call Waiter, Ask for Bill) — Deduplicated
// ============================================================================
function buildDeterministicServiceReqId(
  tableId: string,
  billId: string | null,
  type: ServiceRequestType
): string {
  const cleanTable = tableId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const cleanBill = (billId || 'NONE').replace(/[^a-zA-Z0-9_-]/g, '_');
  return `REQ_${cleanTable}_${cleanBill}_${type}`;
}

export async function createServiceRequest(params: {
  tableId: string;
  billId: string | null;
  customerName: string;
  type: ServiceRequestType;
  guestUid?: string | null;
}): Promise<{ request: ServiceRequest; alreadyPending: boolean }> {
  const now = Date.now();
  const guestUid = params.guestUid || (await ensureGuestAnonymousAuth()) || undefined;
  const deterministicId = buildDeterministicServiceReqId(
    params.tableId,
    params.billId,
    params.type
  );

  const req: ServiceRequest = {
    req_id: deterministicId,
    table_id: params.tableId,
    bill_id: params.billId,
    ...(guestUid ? { guest_uid: guestUid } : {}),
    customer_name: params.customerName,
    type: params.type,
    resolved: false,
    created_at: now,
  };

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const existingIdx = store.serviceRequests.findIndex(
      (r) =>
        !r.resolved &&
        (r.req_id === deterministicId ||
          (r.table_id === params.tableId &&
            (r.bill_id || null) === (params.billId || null) &&
            r.type === params.type))
    );
    if (existingIdx >= 0) {
      const updatedReq: ServiceRequest = {
        ...store.serviceRequests[existingIdx],
        ...(guestUid ? { guest_uid: guestUid } : {}),
        customer_name: params.customerName,
        created_at: now,
      };
      store.serviceRequests[existingIdx] = updatedReq;
      writeLocalStore(store);
      trackWrites(1);
      return { request: updatedReq, alreadyPending: true };
    }

    // Replace resolved doc with same deterministic ID or unshift fresh alert
    store.serviceRequests = [
      req,
      ...store.serviceRequests.filter((r) => r.req_id !== deterministicId),
    ];
    writeLocalStore(store);
    trackWrites(1);
    return { request: req, alreadyPending: false };
  }

  const db = getFirestoreDb();
  const docRef = tenantDocRef(db, 'serviceRequests', deterministicId);
  try {
    const existingSnap = await getDoc(docRef);
    trackReads(1);

    if (existingSnap.exists()) {
      const existingData = existingSnap.data() as ServiceRequest;
      if (!existingData.resolved) {
        const updatedReq: ServiceRequest = {
          ...existingData,
          ...(guestUid ? { guest_uid: guestUid } : {}),
          customer_name: params.customerName,
          created_at: now,
        };
        await updateDoc(docRef, {
          ...(guestUid ? { guest_uid: guestUid } : {}),
          customer_name: params.customerName,
          created_at: now,
        });
        trackWrites(1);
        return { request: updatedReq, alreadyPending: true };
      }
    }
  } catch {
    // If previous resolved alert had another guest_uid, create a fresh guest-scoped ID
    const fallbackId = `${deterministicId}_${(guestUid || 'g').slice(0, 6)}`;
    const fallbackReq: ServiceRequest = { ...req, req_id: fallbackId };
    await setDoc(tenantDocRef(db, 'serviceRequests', fallbackId), sanitizeForFirestore(fallbackReq));
    trackWrites(1);
    return { request: fallbackReq, alreadyPending: false };
  }

  await setDoc(docRef, sanitizeForFirestore(req));
  trackWrites(1);
  return { request: req, alreadyPending: false };
}

export async function resolveServiceRequest(reqId: string): Promise<void> {
  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    store.serviceRequests = store.serviceRequests.map((r) =>
      r.req_id === reqId ? { ...r, resolved: true } : r
    );
    writeLocalStore(store);
    trackWrites(1);
    return;
  }

  const db = getFirestoreDb();
  await updateDoc(tenantDocRef(db, 'serviceRequests', reqId), { resolved: true });
  trackWrites(1);
}

// ============================================================================
// Petty Cash / Daily Expense Register (Staff-Only, Strictly On-Demand — 0 onSnapshot)
// ============================================================================

/** On-demand single-field query for expenses on a specific YYYY-MM-DD local date */
export async function fetchExpensesByDateOnce(
  dateKey: string
): Promise<ExpenseDoc[]> {
  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const list = (store.expenses || [])
      .filter((e) => (e.date || getLocalDateKey(e.created_at)) === dateKey)
      .sort((a, b) => b.created_at - a.created_at);
    trackReads(Math.max(1, list.length));
    return list;
  }

  const db = getFirestoreDb();
  const q = query(tenantColRef(db, 'expenses'), where('date', '==', dateKey));
  const snap = await getDocs(q);
  trackReads(Math.max(1, snap.size));
  return snap.docs
    .map((d) => d.data() as ExpenseDoc)
    .sort((a, b) => b.created_at - a.created_at);
}

/**
 * Logs a petty cash / counter expense and atomically increments `cashExpensesTotal` (if Cash)
 * or `otherExpensesTotal` (if UPI) on `dailySummaries/{date}` in the same writeBatch.
 */
export async function logExpenseAtomic(params: {
  date?: string;
  amount: number;
  category: ExpenseCategory;
  payment_mode: ExpensePaymentMode;
  note: string;
  recorded_by: 'Cashier' | 'Owner';
}): Promise<ExpenseDoc> {
  const now = Date.now();
  const dateKey = params.date || getLocalDateKey(now);
  const amount = roundMoney(Math.max(0, Number(params.amount) || 0));
  if (amount <= 0) {
    throw new Error('Expense amount must be greater than ₹0.');
  }

  const entry: ExpenseDoc = {
    id: generateShortId('EXP'),
    date: dateKey,
    amount,
    category: params.category,
    payment_mode: params.payment_mode,
    note: params.note.trim().slice(0, 140),
    recorded_by: params.recorded_by,
    created_at: now,
  };

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    store.expenses = [entry, ...(store.expenses || [])];
    const summary =
      store.dailySummaries[dateKey] || createEmptyDailySummary(dateKey);
    applyExpenseToDailySummary(summary, entry, 1);
    store.dailySummaries[dateKey] = summary;
    writeLocalStore(store);
    trackWrites(2);
    return entry;
  }

  const db = getFirestoreDb();
  const batch = writeBatch(db);
  batch.set(tenantDocRef(db, 'expenses', entry.id), sanitizeForFirestore(entry));
  batch.set(
    tenantDocRef(db, 'dailySummaries', dateKey),
    {
      date: dateKey,
      dayOfWeek: getDayOfWeekFromDateKey(dateKey),
      ...(entry.payment_mode === 'Cash'
        ? { cashExpensesTotal: increment(amount) }
        : { otherExpensesTotal: increment(amount) }),
      expensesCount: increment(1),
      updated_at: now,
    },
    { merge: true }
  );
  await batch.commit();
  trackWrites(2);
  return entry;
}

/**
 * Owner-only delete: removes an expense doc and atomically reverses the dailySummaries rollup
 * in the same writeBatch.
 */
export async function deleteExpenseAtomic(expense: ExpenseDoc): Promise<void> {
  const now = Date.now();
  const dateKey = expense.date || getLocalDateKey(expense.created_at);
  const amount = roundMoney(Math.max(0, Number(expense.amount) || 0));

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const exists = (store.expenses || []).some((e) => e.id === expense.id);
    if (!exists) return;
    store.expenses = (store.expenses || []).filter((e) => e.id !== expense.id);
    const summary =
      store.dailySummaries[dateKey] || createEmptyDailySummary(dateKey);
    applyExpenseToDailySummary(summary, expense, -1);
    store.dailySummaries[dateKey] = summary;
    writeLocalStore(store);
    trackWrites(2);
    return;
  }

  const db = getFirestoreDb();
  const batch = writeBatch(db);
  batch.delete(tenantDocRef(db, 'expenses', expense.id));
  batch.set(
    tenantDocRef(db, 'dailySummaries', dateKey),
    {
      date: dateKey,
      dayOfWeek: getDayOfWeekFromDateKey(dateKey),
      ...(expense.payment_mode === 'Cash'
        ? { cashExpensesTotal: increment(-amount) }
        : { otherExpensesTotal: increment(-amount) }),
      expensesCount: increment(-1),
      updated_at: now,
    },
    { merge: true }
  );
  await batch.commit();
  trackWrites(2);
}

// ============================================================================
// Sprint A: Staff-Only Single-Doc Inventory, Auto-86, Idempotent Deduction & Stock Logs
// (ZERO Customer Reads — NEVER subscribed in Customer Portal)
// ============================================================================

const auto86Listeners = new Set<(ev: Auto86AlertEvent) => void>();

export function subscribeAuto86Alerts(
  cb: (ev: Auto86AlertEvent) => void
): () => void {
  auto86Listeners.add(cb);
  return () => {
    auto86Listeners.delete(cb);
  };
}

function emitAuto86Alert(ev: Auto86AlertEvent) {
  auto86Listeners.forEach((cb) => cb(ev));
}

function normalizeInventoryDoc(raw: unknown): CafeInventoryDoc {
  if (!raw || typeof raw !== 'object') return createEmptyInventoryDoc();
  const docObj = raw as Partial<CafeInventoryDoc>;
  return {
    items:
      docObj.items && typeof docObj.items === 'object' ? docObj.items : {},
    recipes:
      docObj.recipes && typeof docObj.recipes === 'object' ? docObj.recipes : {},
    takeawayPackagingRecipe: Array.isArray(docObj.takeawayPackagingRecipe)
      ? docObj.takeawayPackagingRecipe
      : [],
    updatedAt:
      typeof docObj.updatedAt === 'number' ? docObj.updatedAt : Date.now(),
  };
}

/**
 * Staff-Only Single-Document Inventory Listener (`cafes/default_cafe_inventory`):
 * Subscribed ONLY inside authenticated Admin & Order KDS portals (1 read on load).
 */
export function subscribeCafeInventoryDoc(
  onData: (inventory: CafeInventoryDoc) => void
): Unsubscribe {
  if (!isEffectiveFirebaseLive()) {
    let lastHash = '';
    const notify = () => {
      if (isLocalStoreWiped()) {
        const empty = createEmptyInventoryDoc();
        const h = '__wiped__';
        if (lastHash !== h) {
          lastHash = h;
          onData(empty);
        }
        return;
      }
      const store = readLocalStore();
      const inv = normalizeInventoryDoc(store.cafeInventory);
      const hash = JSON.stringify(inv);
      if (hash !== lastHash) {
        lastHash = hash;
        trackReads(1);
        onData(inv);
      }
    };
    notify();
    return subscribeLocalChannel(notify);
  }

  const db = getFirestoreDb();
  const ref = tenantInventoryDocRef(db);
  trackListenerDelta(1);
  const unsub = onSnapshot(
    ref,
    (snap) => {
      trackReads(1);
      onData(
        snap.exists()
          ? normalizeInventoryDoc(snap.data())
          : createEmptyInventoryDoc()
      );
    },
    (err) => {
      console.warn('[BrewOS] subscribeCafeInventoryDoc error:', err);
      onData(createEmptyInventoryDoc());
    }
  );
  return () => {
    unsub();
    trackListenerDelta(-1);
  };
}

/** Checks whether a specific KOT has already had its inventory deducted (used by Void modal). */
export async function wasKotInventoryDeductedOnce(
  kotId: string
): Promise<boolean> {
  if (!kotId) return false;
  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    trackReads(1);
    const kot = store.kots.find((k) => k.kot_id === kotId);
    return Boolean(kot?.inventory_deducted);
  }
  try {
    const db = getFirestoreDb();
    const snap = await getDoc(tenantDocRef(db, 'kots', kotId));
    trackReads(1);
    if (!snap.exists()) return false;
    return Boolean((snap.data() as KOT).inventory_deducted);
  } catch {
    return false;
  }
}

/** Owner: Create or update a single ingredient inside `cafes/default_cafe_inventory.items`. */
export async function upsertInventoryItemAtomic(
  item: Omit<InventoryItem, 'updatedAt'>
): Promise<InventoryItem> {
  const now = Date.now();
  const fullItem: InventoryItem = {
    ...item,
    currentStock: Math.max(0, Math.round(item.currentStock * 1000) / 1000),
    minParLevel: Math.max(0, Math.round(item.minParLevel * 1000) / 1000),
    costPerDisplayUnit: roundMoney(Math.max(0, item.costPerDisplayUnit)),
    updatedAt: now,
  };

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const inv = normalizeInventoryDoc(store.cafeInventory);
    inv.items = { ...inv.items, [fullItem.id]: fullItem };
    inv.updatedAt = now;
    store.cafeInventory = inv;
    writeLocalStore(store);
    trackWrites(1);
    return fullItem;
  }

  const db = getFirestoreDb();
  const ref = tenantInventoryDocRef(db);
  await setDoc(
    ref,
    sanitizeForFirestore({
      items: { [fullItem.id]: fullItem },
      updatedAt: now,
    }),
    { merge: true }
  );
  trackWrites(1);
  return fullItem;
}

/** Owner: Delete an ingredient and clean up references in recipes & takeaway packaging. */
export async function deleteInventoryItemAtomic(itemId: string): Promise<void> {
  const now = Date.now();

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const inv = normalizeInventoryDoc(store.cafeInventory);
    const nextItems = { ...inv.items };
    delete nextItems[itemId];

    const nextRecipes: Record<string, DishRecipe> = {};
    for (const [menuId, rec] of Object.entries(inv.recipes)) {
      const cleanedIngredients = (rec.ingredients || []).filter(
        (l) => l.inventoryItemId !== itemId
      );
      const cleanedOverrides: Record<string, DishRecipe['ingredients']> = {};
      if (rec.variantOverrides) {
        for (const [vk, lines] of Object.entries(rec.variantOverrides)) {
          const kept = lines.filter((l) => l.inventoryItemId !== itemId);
          if (kept.length > 0) cleanedOverrides[vk] = kept;
        }
      }
      const nextDirect =
        rec.directStockItemId === itemId ? undefined : rec.directStockItemId;
      if (
        nextDirect ||
        cleanedIngredients.length > 0 ||
        Object.keys(cleanedOverrides).length > 0
      ) {
        nextRecipes[menuId] = {
          ...(nextDirect ? { directStockItemId: nextDirect, directStockQty: rec.directStockQty } : {}),
          ingredients: cleanedIngredients,
          ...(Object.keys(cleanedOverrides).length > 0
            ? { variantOverrides: cleanedOverrides }
            : {}),
        };
      }
    }

    const nextPkg = (inv.takeawayPackagingRecipe || []).filter(
      (p) => p.inventoryItemId !== itemId
    );

    store.cafeInventory = {
      items: nextItems,
      recipes: nextRecipes,
      takeawayPackagingRecipe: nextPkg,
      updatedAt: now,
    };
    writeLocalStore(store);
    trackWrites(1);
    return;
  }

  const db = getFirestoreDb();
  const ref = tenantInventoryDocRef(db);
  const snap = await getDoc(ref);
  trackReads(1);
  if (!snap.exists()) return;
  const inv = normalizeInventoryDoc(snap.data());
  const nextItems = { ...inv.items };
  delete nextItems[itemId];

  const nextRecipes: Record<string, DishRecipe> = {};
  for (const [menuId, rec] of Object.entries(inv.recipes)) {
    const cleanedIngredients = (rec.ingredients || []).filter(
      (l) => l.inventoryItemId !== itemId
    );
    const cleanedOverrides: Record<string, DishRecipe['ingredients']> = {};
    if (rec.variantOverrides) {
      for (const [vk, lines] of Object.entries(rec.variantOverrides)) {
        const kept = lines.filter((l) => l.inventoryItemId !== itemId);
        if (kept.length > 0) cleanedOverrides[vk] = kept;
      }
    }
    const nextDirect =
      rec.directStockItemId === itemId ? undefined : rec.directStockItemId;
    if (
      nextDirect ||
      cleanedIngredients.length > 0 ||
      Object.keys(cleanedOverrides).length > 0
    ) {
      nextRecipes[menuId] = {
        ...(nextDirect ? { directStockItemId: nextDirect, directStockQty: rec.directStockQty } : {}),
        ingredients: cleanedIngredients,
        ...(Object.keys(cleanedOverrides).length > 0
          ? { variantOverrides: cleanedOverrides }
          : {}),
      };
    }
  }
  const nextPkg = (inv.takeawayPackagingRecipe || []).filter(
    (p) => p.inventoryItemId !== itemId
  );

  await setDoc(
    ref,
    sanitizeForFirestore({
      items: nextItems,
      recipes: nextRecipes,
      takeawayPackagingRecipe: nextPkg,
      updatedAt: now,
    })
  );
  trackWrites(1);
}

/** Owner 1-Click Starter Pack: Seeds 10 cafe essentials + sample starter recipes + takeaway packaging. */
export async function seedStarterCafeInventoryAtomic(
  menuItems: MenuItem[]
): Promise<CafeInventoryDoc> {
  const starter = buildStarterCafeInventory(menuItems);

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    store.cafeInventory = starter;
    writeLocalStore(store);
    trackWrites(1);
    return starter;
  }

  const db = getFirestoreDb();
  await setDoc(tenantInventoryDocRef(db), sanitizeForFirestore(starter));
  trackWrites(1);
  return starter;
}

/** Owner: Save or clear a DishRecipe for a single menu item (1 write). */
export async function saveDishRecipeAtomic(
  menuItemId: string,
  recipe: DishRecipe | null
): Promise<void> {
  const now = Date.now();
  const hasContent =
    Boolean(recipe?.directStockItemId) ||
    Boolean(recipe?.ingredients && recipe.ingredients.length > 0) ||
    Boolean(
      recipe?.variantOverrides &&
        Object.values(recipe.variantOverrides).some((arr) => arr.length > 0)
    );

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const inv = normalizeInventoryDoc(store.cafeInventory);
    const nextRecipes = { ...inv.recipes };
    if (recipe && hasContent) {
      nextRecipes[menuItemId] = recipe;
    } else {
      delete nextRecipes[menuItemId];
    }
    store.cafeInventory = { ...inv, recipes: nextRecipes, updatedAt: now };
    writeLocalStore(store);
    trackWrites(1);
    return;
  }

  const db = getFirestoreDb();
  const ref = tenantInventoryDocRef(db);
  if (recipe && hasContent) {
    await setDoc(
      ref,
      sanitizeForFirestore({
        recipes: { [menuItemId]: recipe },
        updatedAt: now,
      }),
      { merge: true }
    );
  } else {
    try {
      await updateDoc(ref, {
        [`recipes.${menuItemId}`]: deleteField(),
        updatedAt: now,
      });
    } catch {
      // Document didn't exist yet — nothing to clear
    }
  }
  trackWrites(1);
}

/** Owner: Save default takeaway packaging deductions (1 write). */
export async function saveTakeawayPackagingRecipeAtomic(
  lines: TakeawayPackagingLine[]
): Promise<void> {
  const now = Date.now();
  const cleaned = lines.filter((l) => l.inventoryItemId && l.qty > 0);

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const inv = normalizeInventoryDoc(store.cafeInventory);
    store.cafeInventory = {
      ...inv,
      takeawayPackagingRecipe: cleaned,
      updatedAt: now,
    };
    writeLocalStore(store);
    trackWrites(1);
    return;
  }

  const db = getFirestoreDb();
  await setDoc(
    tenantInventoryDocRef(db),
    sanitizeForFirestore({
      takeawayPackagingRecipe: cleaned,
      updatedAt: now,
    }),
    { merge: true }
  );
  trackWrites(1);
}

/**
 * Cashier & Owner: Record Stock-In purchase.
 * - Updates stock & recalculates weighted-average `costPerDisplayUnit` (confirmed product rule).
 * - Optionally records matching Petty Cash expense + dailySummaries rollup in the SAME atomic batch.
 * - Optionally re-enables Auto-86'd menu dishes when stock returns above 0.
 */
export async function recordStockInAtomic(params: {
  itemId: string;
  qtyInUnit: number;
  unit: InventoryDisplayUnit;
  totalCostInr: number;
  paymentMode: StockLogPaymentMode;
  alsoRecordPettyCash: boolean;
  reenableAuto86Dishes: boolean;
  note: string;
  recordedBy: 'Cashier' | 'Owner';
}): Promise<{
  log: StockLogDoc;
  linkedExpense: ExpenseDoc | null;
  reenabledCount: number;
}> {
  const now = Date.now();
  const dateKey = getLocalDateKey(now);
  const addedBase = toBaseUnits(Math.max(0, params.qtyInUnit), params.unit);
  if (addedBase <= 0) {
    throw new Error('Stock-In quantity must be greater than 0.');
  }
  const totalCost = roundMoney(Math.max(0, Number(params.totalCostInr) || 0));
  const shouldLogExpense =
    params.alsoRecordPettyCash &&
    totalCost > 0 &&
    (params.paymentMode === 'Cash' || params.paymentMode === 'UPI');

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const inv = normalizeInventoryDoc(store.cafeInventory);
    const existing = inv.items[params.itemId];
    if (!existing) throw new Error('Ingredient not found.');

    const nextStock = Math.round((existing.currentStock + addedBase) * 1000) / 1000;
    const nextCostPerDisplayUnit = computeWeightedAvgCostPerDisplayUnit({
      currentStockBase: existing.currentStock,
      currentCostPerDisplayUnit: existing.costPerDisplayUnit,
      addedBaseUnits: addedBase,
      purchaseTotalCostInr: totalCost,
      displayUnit: existing.displayUnit,
    });

    let linkedExpense: ExpenseDoc | null = null;
    let writes = 2; // inventory + stockLog
    if (shouldLogExpense) {
      linkedExpense = {
        id: generateShortId('EXP'),
        date: dateKey,
        amount: totalCost,
        category: mapInventoryCategoryToExpenseCategory(existing.category),
        payment_mode: params.paymentMode as ExpensePaymentMode,
        note: `Stock-In: ${existing.name} (${formatSignedStockDelta(addedBase, existing.displayUnit, existing.baseUnit).replace(/^\+/, '')})${params.note.trim() ? ` · ${params.note.trim()}` : ''}`.slice(0, 140),
        recorded_by: params.recordedBy,
        created_at: now,
      };
      store.expenses = [linkedExpense, ...(store.expenses || [])];
      const summary =
        store.dailySummaries[dateKey] || createEmptyDailySummary(dateKey);
      applyExpenseToDailySummary(summary, linkedExpense, 1);
      store.dailySummaries[dateKey] = summary;
      writes += 2;
    }

    const logDoc: StockLogDoc = {
      id: generateShortId('STK'),
      date: dateKey,
      inventoryItemId: existing.id,
      itemName: existing.name,
      type: 'STOCK_IN',
      deltaBaseUnits: addedBase,
      unitLabel: formatSignedStockDelta(addedBase, existing.displayUnit, existing.baseUnit),
      ...(totalCost > 0 ? { totalCostInr: totalCost } : {}),
      paymentMode: params.paymentMode,
      ...(linkedExpense ? { linkedExpenseId: linkedExpense.id } : {}),
      note: params.note.trim() || 'Restock delivery',
      recordedBy: params.recordedBy,
      createdAt: now,
    };

    inv.items = {
      ...inv.items,
      [existing.id]: {
        ...existing,
        currentStock: nextStock,
        costPerDisplayUnit: nextCostPerDisplayUnit,
        updatedAt: now,
      },
    };
    inv.updatedAt = now;
    store.cafeInventory = inv;
    store.stockLogs = [logDoc, ...(store.stockLogs || [])];

    let reenabledCount = 0;
    if (
      params.reenableAuto86Dishes &&
      nextStock > 0 &&
      existing.auto86MenuItemIds.length > 0
    ) {
      const idSet = new Set(existing.auto86MenuItemIds);
      const nextMenu = store.cafe.menuItems.map((m) => {
        if (idSet.has(m.id) && !m.inStock) {
          reenabledCount += 1;
          return { ...m, inStock: true };
        }
        return m;
      });
      if (reenabledCount > 0) {
        store.cafe = { ...store.cafe, menuItems: nextMenu, updated_at: now };
        writes += 1;
      }
    }

    writeLocalStore(store);
    trackWrites(writes);
    return { log: logDoc, linkedExpense, reenabledCount };
  }

  const db = getFirestoreDb();
  const invRef = tenantInventoryDocRef(db);
  const invSnap = await getDoc(invRef);
  trackReads(1);
  if (!invSnap.exists()) throw new Error('Inventory not initialized.');
  const inv = normalizeInventoryDoc(invSnap.data());
  const existing = inv.items[params.itemId];
  if (!existing) throw new Error('Ingredient not found.');

  const nextStock = Math.round((existing.currentStock + addedBase) * 1000) / 1000;
  const nextCostPerDisplayUnit = computeWeightedAvgCostPerDisplayUnit({
    currentStockBase: existing.currentStock,
    currentCostPerDisplayUnit: existing.costPerDisplayUnit,
    addedBaseUnits: addedBase,
    purchaseTotalCostInr: totalCost,
    displayUnit: existing.displayUnit,
  });

  let linkedExpense: ExpenseDoc | null = null;
  if (shouldLogExpense) {
    linkedExpense = {
      id: generateShortId('EXP'),
      date: dateKey,
      amount: totalCost,
      category: mapInventoryCategoryToExpenseCategory(existing.category),
      payment_mode: params.paymentMode as ExpensePaymentMode,
      note: `Stock-In: ${existing.name} (${formatSignedStockDelta(addedBase, existing.displayUnit, existing.baseUnit).replace(/^\+/, '')})${params.note.trim() ? ` · ${params.note.trim()}` : ''}`.slice(0, 140),
      recorded_by: params.recordedBy,
      created_at: now,
    };
  }

  const logDoc: StockLogDoc = {
    id: generateShortId('STK'),
    date: dateKey,
    inventoryItemId: existing.id,
    itemName: existing.name,
    type: 'STOCK_IN',
    deltaBaseUnits: addedBase,
    unitLabel: formatSignedStockDelta(addedBase, existing.displayUnit, existing.baseUnit),
    ...(totalCost > 0 ? { totalCostInr: totalCost } : {}),
    paymentMode: params.paymentMode,
    ...(linkedExpense ? { linkedExpenseId: linkedExpense.id } : {}),
    note: params.note.trim() || 'Restock delivery',
    recordedBy: params.recordedBy,
    createdAt: now,
  };

  let reenabledCount = 0;
  let nextMenuItems: MenuItem[] | null = null;
  if (
    params.reenableAuto86Dishes &&
    nextStock > 0 &&
    existing.auto86MenuItemIds.length > 0
  ) {
    const cafeSnap = await getDoc(tenantCafeDocRef(db));
    trackReads(1);
    if (cafeSnap.exists()) {
      const cafeData = cafeSnap.data() as CafeDoc;
      const idSet = new Set(existing.auto86MenuItemIds);
      nextMenuItems = cafeData.menuItems.map((m) => {
        if (idSet.has(m.id) && !m.inStock) {
          reenabledCount += 1;
          return { ...m, inStock: true };
        }
        return m;
      });
    }
  }

  const batch = writeBatch(db);
  batch.update(invRef, {
    [`items.${existing.id}.currentStock`]: nextStock,
    [`items.${existing.id}.costPerDisplayUnit`]: nextCostPerDisplayUnit,
    [`items.${existing.id}.updatedAt`]: now,
    updatedAt: now,
  });
  batch.set(tenantDocRef(db, 'stockLogs', logDoc.id), sanitizeForFirestore(logDoc));
  let writes = 2;

  if (linkedExpense) {
    batch.set(
      tenantDocRef(db, 'expenses', linkedExpense.id),
      sanitizeForFirestore(linkedExpense)
    );
    batch.set(
      tenantDocRef(db, 'dailySummaries', dateKey),
      {
        date: dateKey,
        dayOfWeek: getDayOfWeekFromDateKey(dateKey),
        ...(linkedExpense.payment_mode === 'Cash'
          ? { cashExpensesTotal: increment(totalCost) }
          : { otherExpensesTotal: increment(totalCost) }),
        expensesCount: increment(1),
        updated_at: now,
      },
      { merge: true }
    );
    writes += 2;
  }

  if (reenabledCount > 0 && nextMenuItems) {
    batch.update(tenantCafeDocRef(db), {
      menuItems: sanitizeForFirestore(nextMenuItems),
      updated_at: now,
    });
    writes += 1;
  }

  await batch.commit();
  trackWrites(writes);
  return { log: logDoc, linkedExpense, reenabledCount };
}

/** Cashier & Owner: Record Wastage (clamps stock at 0, triggers Auto-86 if enabled). */
export async function recordStockWastageAtomic(params: {
  itemId: string;
  qtyInUnit: number;
  unit: InventoryDisplayUnit;
  reason: string;
  note?: string;
  recordedBy: 'Cashier' | 'Owner';
}): Promise<{ log: StockLogDoc; auto86Event: Auto86AlertEvent | null }> {
  const now = Date.now();
  const dateKey = getLocalDateKey(now);
  const wasteBase = toBaseUnits(Math.max(0, params.qtyInUnit), params.unit);
  if (wasteBase <= 0) {
    throw new Error('Wastage quantity must be greater than 0.');
  }
  const combinedNote = params.note?.trim()
    ? `${params.reason} — ${params.note.trim()}`
    : params.reason;

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const inv = normalizeInventoryDoc(store.cafeInventory);
    const existing = inv.items[params.itemId];
    if (!existing) throw new Error('Ingredient not found.');

    const nextStock = Math.max(
      0,
      Math.round((existing.currentStock - wasteBase) * 1000) / 1000
    );
    const costInr = roundMoney(wasteBase * getCostPerBaseUnit(existing));

    const logDoc: StockLogDoc = {
      id: generateShortId('STK'),
      date: dateKey,
      inventoryItemId: existing.id,
      itemName: existing.name,
      type: 'WASTAGE',
      deltaBaseUnits: -wasteBase,
      unitLabel: formatSignedStockDelta(-wasteBase, existing.displayUnit, existing.baseUnit),
      ...(costInr > 0 ? { totalCostInr: costInr } : {}),
      note: combinedNote,
      recordedBy: params.recordedBy,
      createdAt: now,
    };

    inv.items = {
      ...inv.items,
      [existing.id]: { ...existing, currentStock: nextStock, updatedAt: now },
    };
    inv.updatedAt = now;
    store.cafeInventory = inv;
    store.stockLogs = [logDoc, ...(store.stockLogs || [])];

    let auto86Event: Auto86AlertEvent | null = null;
    let writes = 2;
    if (
      nextStock <= 0 &&
      existing.auto86Enabled &&
      existing.auto86MenuItemIds.length > 0
    ) {
      const idSet = new Set(existing.auto86MenuItemIds);
      const disabledIds: string[] = [];
      const disabledNames: string[] = [];
      const nextMenu = store.cafe.menuItems.map((m) => {
        if (idSet.has(m.id) && m.inStock) {
          disabledIds.push(m.id);
          disabledNames.push(m.name);
          return { ...m, inStock: false };
        }
        return m;
      });
      if (disabledIds.length > 0) {
        store.cafe = { ...store.cafe, menuItems: nextMenu, updated_at: now };
        writes += 1;
        auto86Event = {
          id: generateShortId('A86'),
          triggeredAt: now,
          ingredientNames: [existing.name],
          disabledMenuItemIds: disabledIds,
          disabledMenuItemNames: disabledNames,
          sourceLabel: 'Wastage Entry',
        };
      }
    }

    writeLocalStore(store);
    trackWrites(writes);
    if (auto86Event) emitAuto86Alert(auto86Event);
    return { log: logDoc, auto86Event };
  }

  const db = getFirestoreDb();
  const invRef = tenantInventoryDocRef(db);
  const invSnap = await getDoc(invRef);
  trackReads(1);
  if (!invSnap.exists()) throw new Error('Inventory not initialized.');
  const inv = normalizeInventoryDoc(invSnap.data());
  const existing = inv.items[params.itemId];
  if (!existing) throw new Error('Ingredient not found.');

  const nextStock = Math.max(
    0,
    Math.round((existing.currentStock - wasteBase) * 1000) / 1000
  );
  const costInr = roundMoney(wasteBase * getCostPerBaseUnit(existing));

  const logDoc: StockLogDoc = {
    id: generateShortId('STK'),
    date: dateKey,
    inventoryItemId: existing.id,
    itemName: existing.name,
    type: 'WASTAGE',
    deltaBaseUnits: -wasteBase,
    unitLabel: formatSignedStockDelta(-wasteBase, existing.displayUnit, existing.baseUnit),
    ...(costInr > 0 ? { totalCostInr: costInr } : {}),
    note: combinedNote,
    recordedBy: params.recordedBy,
    createdAt: now,
  };

  let auto86Event: Auto86AlertEvent | null = null;
  let nextMenuItems: MenuItem[] | null = null;
  if (
    nextStock <= 0 &&
    existing.auto86Enabled &&
    existing.auto86MenuItemIds.length > 0
  ) {
    const cafeSnap = await getDoc(tenantCafeDocRef(db));
    trackReads(1);
    if (cafeSnap.exists()) {
      const cafeData = cafeSnap.data() as CafeDoc;
      const idSet = new Set(existing.auto86MenuItemIds);
      const disabledIds: string[] = [];
      const disabledNames: string[] = [];
      nextMenuItems = cafeData.menuItems.map((m) => {
        if (idSet.has(m.id) && m.inStock) {
          disabledIds.push(m.id);
          disabledNames.push(m.name);
          return { ...m, inStock: false };
        }
        return m;
      });
      if (disabledIds.length > 0) {
        auto86Event = {
          id: generateShortId('A86'),
          triggeredAt: now,
          ingredientNames: [existing.name],
          disabledMenuItemIds: disabledIds,
          disabledMenuItemNames: disabledNames,
          sourceLabel: 'Wastage Entry',
        };
      }
    }
  }

  const batch = writeBatch(db);
  batch.update(invRef, {
    [`items.${existing.id}.currentStock`]: nextStock,
    [`items.${existing.id}.updatedAt`]: now,
    updatedAt: now,
  });
  batch.set(tenantDocRef(db, 'stockLogs', logDoc.id), sanitizeForFirestore(logDoc));
  let writes = 2;
  if (auto86Event && nextMenuItems) {
    batch.update(tenantCafeDocRef(db), {
      menuItems: sanitizeForFirestore(nextMenuItems),
      updated_at: now,
    });
    writes += 1;
  }
  await batch.commit();
  trackWrites(writes);
  if (auto86Event) emitAuto86Alert(auto86Event);
  return { log: logDoc, auto86Event };
}

/** Owner Only: Physical Audit Count reconciliation (`AUDIT_ADJUST`). */
export async function recordStockAuditAtomic(params: {
  itemId: string;
  countedQtyInUnit: number;
  unit: InventoryDisplayUnit;
  note?: string;
}): Promise<{
  log: StockLogDoc;
  varianceBaseUnits: number;
  auto86Event: Auto86AlertEvent | null;
}> {
  const now = Date.now();
  const dateKey = getLocalDateKey(now);
  const countedBase = Math.max(
    0,
    toBaseUnits(Math.max(0, params.countedQtyInUnit), params.unit)
  );

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const inv = normalizeInventoryDoc(store.cafeInventory);
    const existing = inv.items[params.itemId];
    if (!existing) throw new Error('Ingredient not found.');

    const varianceBase =
      Math.round((countedBase - existing.currentStock) * 1000) / 1000;
    const costInr = roundMoney(Math.abs(varianceBase) * getCostPerBaseUnit(existing));

    const logDoc: StockLogDoc = {
      id: generateShortId('STK'),
      date: dateKey,
      inventoryItemId: existing.id,
      itemName: existing.name,
      type: 'AUDIT_ADJUST',
      deltaBaseUnits: varianceBase,
      unitLabel: formatSignedStockDelta(varianceBase, existing.displayUnit, existing.baseUnit),
      ...(costInr > 0 ? { totalCostInr: costInr } : {}),
      note: params.note?.trim() || 'Physical stock count adjustment',
      recordedBy: 'Owner',
      createdAt: now,
    };

    inv.items = {
      ...inv.items,
      [existing.id]: { ...existing, currentStock: countedBase, updatedAt: now },
    };
    inv.updatedAt = now;
    store.cafeInventory = inv;
    store.stockLogs = [logDoc, ...(store.stockLogs || [])];

    let auto86Event: Auto86AlertEvent | null = null;
    let writes = 2;
    if (
      countedBase <= 0 &&
      existing.auto86Enabled &&
      existing.auto86MenuItemIds.length > 0
    ) {
      const idSet = new Set(existing.auto86MenuItemIds);
      const disabledIds: string[] = [];
      const disabledNames: string[] = [];
      const nextMenu = store.cafe.menuItems.map((m) => {
        if (idSet.has(m.id) && m.inStock) {
          disabledIds.push(m.id);
          disabledNames.push(m.name);
          return { ...m, inStock: false };
        }
        return m;
      });
      if (disabledIds.length > 0) {
        store.cafe = { ...store.cafe, menuItems: nextMenu, updated_at: now };
        writes += 1;
        auto86Event = {
          id: generateShortId('A86'),
          triggeredAt: now,
          ingredientNames: [existing.name],
          disabledMenuItemIds: disabledIds,
          disabledMenuItemNames: disabledNames,
          sourceLabel: 'Physical Audit Count',
        };
      }
    }

    writeLocalStore(store);
    trackWrites(writes);
    if (auto86Event) emitAuto86Alert(auto86Event);
    return { log: logDoc, varianceBaseUnits: varianceBase, auto86Event };
  }

  const db = getFirestoreDb();
  const invRef = tenantInventoryDocRef(db);
  const invSnap = await getDoc(invRef);
  trackReads(1);
  if (!invSnap.exists()) throw new Error('Inventory not initialized.');
  const inv = normalizeInventoryDoc(invSnap.data());
  const existing = inv.items[params.itemId];
  if (!existing) throw new Error('Ingredient not found.');

  const varianceBase =
    Math.round((countedBase - existing.currentStock) * 1000) / 1000;
  const costInr = roundMoney(Math.abs(varianceBase) * getCostPerBaseUnit(existing));

  const logDoc: StockLogDoc = {
    id: generateShortId('STK'),
    date: dateKey,
    inventoryItemId: existing.id,
    itemName: existing.name,
    type: 'AUDIT_ADJUST',
    deltaBaseUnits: varianceBase,
    unitLabel: formatSignedStockDelta(varianceBase, existing.displayUnit, existing.baseUnit),
    ...(costInr > 0 ? { totalCostInr: costInr } : {}),
    note: params.note?.trim() || 'Physical stock count adjustment',
    recordedBy: 'Owner',
    createdAt: now,
  };

  let auto86Event: Auto86AlertEvent | null = null;
  let nextMenuItems: MenuItem[] | null = null;
  if (
    countedBase <= 0 &&
    existing.auto86Enabled &&
    existing.auto86MenuItemIds.length > 0
  ) {
    const cafeSnap = await getDoc(tenantCafeDocRef(db));
    trackReads(1);
    if (cafeSnap.exists()) {
      const cafeData = cafeSnap.data() as CafeDoc;
      const idSet = new Set(existing.auto86MenuItemIds);
      const disabledIds: string[] = [];
      const disabledNames: string[] = [];
      nextMenuItems = cafeData.menuItems.map((m) => {
        if (idSet.has(m.id) && m.inStock) {
          disabledIds.push(m.id);
          disabledNames.push(m.name);
          return { ...m, inStock: false };
        }
        return m;
      });
      if (disabledIds.length > 0) {
        auto86Event = {
          id: generateShortId('A86'),
          triggeredAt: now,
          ingredientNames: [existing.name],
          disabledMenuItemIds: disabledIds,
          disabledMenuItemNames: disabledNames,
          sourceLabel: 'Physical Audit Count',
        };
      }
    }
  }

  const batch = writeBatch(db);
  batch.update(invRef, {
    [`items.${existing.id}.currentStock`]: countedBase,
    [`items.${existing.id}.updatedAt`]: now,
    updatedAt: now,
  });
  batch.set(tenantDocRef(db, 'stockLogs', logDoc.id), sanitizeForFirestore(logDoc));
  let writes = 2;
  if (auto86Event && nextMenuItems) {
    batch.update(tenantCafeDocRef(db), {
      menuItems: sanitizeForFirestore(nextMenuItems),
      updated_at: now,
    });
    writes += 1;
  }
  await batch.commit();
  trackWrites(writes);
  if (auto86Event) emitAuto86Alert(auto86Event);
  return { log: logDoc, varianceBaseUnits: varianceBase, auto86Event };
}

/**
 * Staff-Triggered Idempotent KOT Deduction + Zero-Clamp + Auto-86 Transaction.
 * - Guarded by `!kot.inventory_deducted` inside a Firestore transaction (prevents double-deduction).
 * - Clamps `currentStock` at `0` (confirmed rule).
 * - Automatically flips `inStock: false` on `cafes/default_cafe` for linked Auto-86 dishes.
 * - Executes in 1 single `cafes/default_cafe_inventory` write per order batch.
 */
export async function deductInventoryForKotsIdempotent(params: {
  kotIds: string[];
  includeTakeawayPackaging?: boolean;
  sourceLabel: string;
}): Promise<{ deductedKotCount: number; auto86Event: Auto86AlertEvent | null }> {
  const uniqueKotIds = Array.from(new Set(params.kotIds.filter(Boolean)));
  if (uniqueKotIds.length === 0) {
    return { deductedKotCount: 0, auto86Event: null };
  }
  const now = Date.now();

  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const inv = normalizeInventoryDoc(store.cafeInventory);
    const hasTrackedItems = Object.keys(inv.items).length > 0;

    const targetKots = store.kots.filter(
      (k) => uniqueKotIds.includes(k.kot_id) && !k.inventory_deducted
    );
    if (targetKots.length === 0) {
      return { deductedKotCount: 0, auto86Event: null };
    }

    let combinedDeltas: Record<string, number> = {};
    if (hasTrackedItems) {
      let packagingApplied = false;
      for (const kot of targetKots) {
        const isPackagedOrder =
          kot.order_type === 'TAKEAWAY' || isAggregatorChannel(kot.channel);
        const applyPkg =
          Boolean(params.includeTakeawayPackaging) &&
          !packagingApplied &&
          isPackagedOrder &&
          !kot.is_addon &&
          !kot.skip_packaging_deduction;
        if (applyPkg) packagingApplied = true;
        const kotDeltas = computeKotInventoryDeltas(
          kot.items,
          kot.order_type,
          inv,
          applyPkg,
          kot.channel
        );
        for (const [ingId, delta] of Object.entries(kotDeltas)) {
          combinedDeltas[ingId] =
            Math.round(((combinedDeltas[ingId] || 0) + delta) * 1000) / 1000;
        }
      }
    }

    const impactedIds = Object.keys(combinedDeltas).filter(
      (id) => combinedDeltas[id] > 0 && inv.items[id]
    );

    const nextItems = { ...inv.items };
    const auto86MenuIdSet = new Set<string>();
    const auto86IngredientNames: string[] = [];

    for (const ingId of impactedIds) {
      const ing = nextItems[ingId];
      const nextStock = Math.max(
        0,
        Math.round((ing.currentStock - combinedDeltas[ingId]) * 1000) / 1000
      );
      nextItems[ingId] = { ...ing, currentStock: nextStock, updatedAt: now };
      if (
        nextStock <= 0 &&
        ing.auto86Enabled &&
        Array.isArray(ing.auto86MenuItemIds) &&
        ing.auto86MenuItemIds.length > 0
      ) {
        auto86IngredientNames.push(ing.name);
        ing.auto86MenuItemIds.forEach((mId) => auto86MenuIdSet.add(mId));
      }
    }

    const processedSet = new Set(targetKots.map((k) => k.kot_id));
    store.kots = store.kots.map((k) =>
      processedSet.has(k.kot_id) ? { ...k, inventory_deducted: true } : k
    );

    let writes = targetKots.length;
    if (impactedIds.length > 0) {
      store.cafeInventory = { ...inv, items: nextItems, updatedAt: now };
      writes += 1;
    }

    let auto86Event: Auto86AlertEvent | null = null;
    if (auto86MenuIdSet.size > 0) {
      const disabledIds: string[] = [];
      const disabledNames: string[] = [];
      const nextMenu = store.cafe.menuItems.map((m) => {
        if (auto86MenuIdSet.has(m.id) && m.inStock) {
          disabledIds.push(m.id);
          disabledNames.push(m.name);
          return { ...m, inStock: false };
        }
        return m;
      });
      if (disabledIds.length > 0) {
        store.cafe = { ...store.cafe, menuItems: nextMenu, updated_at: now };
        writes += 1;
        auto86Event = {
          id: generateShortId('A86'),
          triggeredAt: now,
          ingredientNames: auto86IngredientNames,
          disabledMenuItemIds: disabledIds,
          disabledMenuItemNames: disabledNames,
          sourceLabel: params.sourceLabel,
        };
      }
    }

    writeLocalStore(store);
    trackWrites(writes);
    if (auto86Event) emitAuto86Alert(auto86Event);
    return { deductedKotCount: targetKots.length, auto86Event };
  }

  const db = getFirestoreDb();
  const invRef = tenantInventoryDocRef(db);
  const cafeRef = tenantCafeDocRef(db);

  let deductedKotCount = 0;
  let auto86Event: Auto86AlertEvent | null = null;
  let txReads = 0;
  let txWrites = 0;

  await runTransaction(db, async (tx) => {
    // 1. ALL READS FIRST (Firestore transaction invariant)
    const invSnap = await tx.get(invRef);
    txReads += 1;
    const kotRefs = uniqueKotIds.map((id) => tenantDocRef(db, 'kots', id));
    const kotSnaps = await Promise.all(kotRefs.map((ref) => tx.get(ref)));
    txReads += kotSnaps.length;

    const undeductedEntries: Array<{
      ref: ReturnType<typeof tenantDocRef>;
      kot: KOT;
    }> = [];
    for (let i = 0; i < kotSnaps.length; i += 1) {
      const snap = kotSnaps[i];
      if (!snap.exists()) continue;
      const kot = snap.data() as KOT;
      if (!kot.inventory_deducted) {
        undeductedEntries.push({ ref: kotRefs[i], kot });
      }
    }

    if (undeductedEntries.length === 0) {
      deductedKotCount = 0;
      auto86Event = null;
      return;
    }

    const inv = invSnap.exists()
      ? normalizeInventoryDoc(invSnap.data())
      : createEmptyInventoryDoc();
    const hasTrackedItems = Object.keys(inv.items).length > 0;

    const combinedDeltas: Record<string, number> = {};
    if (hasTrackedItems) {
      let packagingApplied = false;
      for (const { kot } of undeductedEntries) {
        const isPackagedOrder =
          kot.order_type === 'TAKEAWAY' || isAggregatorChannel(kot.channel);
        const applyPkg =
          Boolean(params.includeTakeawayPackaging) &&
          !packagingApplied &&
          isPackagedOrder &&
          !kot.is_addon &&
          !kot.skip_packaging_deduction;
        if (applyPkg) packagingApplied = true;
        const kotDeltas = computeKotInventoryDeltas(
          kot.items,
          kot.order_type,
          inv,
          applyPkg,
          kot.channel
        );
        for (const [ingId, delta] of Object.entries(kotDeltas)) {
          combinedDeltas[ingId] =
            Math.round(((combinedDeltas[ingId] || 0) + delta) * 1000) / 1000;
        }
      }
    }

    const impactedIds = Object.keys(combinedDeltas).filter(
      (id) => combinedDeltas[id] > 0 && inv.items[id]
    );

    const invPatch: Record<string, unknown> = { updatedAt: now };
    const auto86MenuIdSet = new Set<string>();
    const auto86IngredientNames: string[] = [];

    for (const ingId of impactedIds) {
      const ing = inv.items[ingId];
      const nextStock = Math.max(
        0,
        Math.round((ing.currentStock - combinedDeltas[ingId]) * 1000) / 1000
      );
      invPatch[`items.${ingId}.currentStock`] = nextStock;
      invPatch[`items.${ingId}.updatedAt`] = now;

      if (
        nextStock <= 0 &&
        ing.auto86Enabled &&
        Array.isArray(ing.auto86MenuItemIds) &&
        ing.auto86MenuItemIds.length > 0
      ) {
        auto86IngredientNames.push(ing.name);
        ing.auto86MenuItemIds.forEach((mId) => auto86MenuIdSet.add(mId));
      }
    }

    let nextMenuItems: MenuItem[] | null = null;
    let disabledIds: string[] = [];
    let disabledNames: string[] = [];

    if (auto86MenuIdSet.size > 0) {
      const cafeSnap = await tx.get(cafeRef);
      txReads += 1;
      if (cafeSnap.exists()) {
        const cafeData = cafeSnap.data() as CafeDoc;
        nextMenuItems = cafeData.menuItems.map((m) => {
          if (auto86MenuIdSet.has(m.id) && m.inStock) {
            disabledIds.push(m.id);
            disabledNames.push(m.name);
            return { ...m, inStock: false };
          }
          return m;
        });
      }
    }

    // 2. ALL WRITES AFTER READS
    for (const { ref } of undeductedEntries) {
      tx.update(ref, { inventory_deducted: true });
      txWrites += 1;
    }

    if (impactedIds.length > 0 && invSnap.exists()) {
      tx.update(invRef, invPatch);
      txWrites += 1;
    }

    if (disabledIds.length > 0 && nextMenuItems) {
      tx.update(cafeRef, {
        menuItems: sanitizeForFirestore(nextMenuItems),
        updated_at: now,
      });
      txWrites += 1;
      auto86Event = {
        id: generateShortId('A86'),
        triggeredAt: now,
        ingredientNames: auto86IngredientNames,
        disabledMenuItemIds: disabledIds,
        disabledMenuItemNames: disabledNames,
        sourceLabel: params.sourceLabel,
      };
    } else {
      auto86Event = null;
    }

    deductedKotCount = undeductedEntries.length;
  });

  trackReads(txReads);
  trackWrites(txWrites);
  if (auto86Event) emitAuto86Alert(auto86Event);
  return { deductedKotCount, auto86Event };
}

/** On-Demand Paginated Stock History (ZERO onSnapshot, single-field orderBy). */
export async function fetchStockLogsPage(
  pageSize = 50,
  cursor: QueryDocumentSnapshot<DocumentData> | number | null = null
): Promise<PaginatedResult<StockLogDoc>> {
  if (!isEffectiveFirebaseLive()) {
    const store = readLocalStore();
    const sorted = [...(store.stockLogs || [])].sort(
      (a, b) => b.createdAt - a.createdAt
    );
    const offset = typeof cursor === 'number' ? cursor : 0;
    const slice = sorted.slice(offset, offset + pageSize);
    trackReads(Math.max(1, slice.length));
    return {
      items: slice,
      hasMore: offset + pageSize < sorted.length,
      cursor: offset + slice.length,
    };
  }

  const db = getFirestoreDb();
  const baseQuery =
    cursor && typeof cursor !== 'number'
      ? query(
          tenantColRef(db, 'stockLogs'),
          orderBy('createdAt', 'desc'),
          startAfter(cursor),
          limit(pageSize)
        )
      : query(
          tenantColRef(db, 'stockLogs'),
          orderBy('createdAt', 'desc'),
          limit(pageSize)
        );
  const snap = await getDocs(baseQuery);
  trackReads(Math.max(1, snap.size));
  const items = snap.docs.map((d) => d.data() as StockLogDoc);
  return {
    items,
    hasMore: snap.docs.length === pageSize,
    cursor: snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null,
  };
}


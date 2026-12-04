import { initializeApp, getApps, FirebaseApp } from 'firebase/app';
import {
  collection,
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
  AuditLog,
  Bill,
  BillItem,
  BillSource,
  CafeDoc,
  CafeSettings,
  CartItem,
  CustomerProfileDoc,
  DailySummaryDoc,
  DbTelemetry,
  DiscountType,
  KOT,
  KOTItem,
  KOTStatus,
  MenuItem,
  OrderType,
  PaymentMethod,
  PaymentSplits,
  ServiceRequest,
  ServiceRequestType,
  Station,
} from '../types/brewos';
import {
  buildSevenDayDemoDataset,
  createInitialCafeDoc,
  createInitialLocalPreviewStore,
  LocalStoreSnapshot,
} from '../data/seedMenu';
import {
  calculateParcelCharge,
  computeBillTotals,
  getLocalDateKey,
  getNormalizedBillSplits,
  isTakeawayOrder,
  roundMoney,
} from '../utils/billing';
import {
  applyBillToDailySummary,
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

/**
 * Dual-Mode Firebase Configuration
 * --------------------------------
 * Leave empty strings to run immediately in Local Preview Mode (localStorage + BroadcastChannel).
 * For Cloudflare Pages production deployment, either fill these values or set
 * VITE_FIREBASE_* environment variables in Cloudflare Pages → Settings → Environment Variables.
 */
export const FIREBASE_CONFIG = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || '',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || '',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || '',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || '',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '',
};

export const IS_FIREBASE_LIVE = Boolean(
  FIREBASE_CONFIG.apiKey && FIREBASE_CONFIG.apiKey.trim().length > 0
);

const CAFE_DOC_ID = 'default_cafe';
const LOCAL_STORE_KEY = 'brewos_local_db_v2';
const BROADCAST_CHANNEL_NAME = 'brewos_sync_channel_v2';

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

function getFirestoreDb(): Firestore {
  if (firestoreInstance) return firestoreInstance;
  const app: FirebaseApp =
    getApps().length > 0 ? getApps()[0] : initializeApp(FIREBASE_CONFIG);
  firestoreInstance = initializeFirestore(app, {
    localCache: persistentLocalCache({
      tabManager: persistentMultipleTabManager(),
    }),
  });
  return firestoreInstance;
}

// ============================================================================
// Local Preview Mode Engine (localStorage + BroadcastChannel)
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
    if (event.key === LOCAL_STORE_KEY) {
      localSubscribers.forEach((cb) => cb());
    }
  });
}

function readLocalStore(): LocalStoreSnapshot {
  if (typeof window === 'undefined') return createInitialLocalPreviewStore();
  try {
    const raw = window.localStorage.getItem(LOCAL_STORE_KEY);
    if (!raw) {
      const seeded = createInitialLocalPreviewStore();
      window.localStorage.setItem(LOCAL_STORE_KEY, JSON.stringify(seeded));
      return seeded;
    }
    const parsed = JSON.parse(raw) as LocalStoreSnapshot;
    if (!parsed.cafe || !Array.isArray(parsed.cafe.menuItems)) {
      const seeded = createInitialLocalPreviewStore();
      window.localStorage.setItem(LOCAL_STORE_KEY, JSON.stringify(seeded));
      return seeded;
    }
    if (!Array.isArray(parsed.bills)) parsed.bills = [];
    if (!Array.isArray(parsed.auditLogs)) parsed.auditLogs = [];
    if (!parsed.dailySummaries || typeof parsed.dailySummaries !== 'object') {
      parsed.dailySummaries = {};
    }
    if (!parsed.customers || typeof parsed.customers !== 'object') {
      parsed.customers = {};
    }

    // Auto-hydrate 7-day fake order dataset if an older Local Preview cache lacks BOS-DEMO-* bills
    if (!parsed.bills.some((b) => b.bill_id.startsWith('BOS-DEMO-'))) {
      const demo = buildSevenDayDemoDataset(parsed.cafe.menuItems);
      const existingBillIds = new Set(parsed.bills.map((b) => b.bill_id));
      for (const b of demo.bills) {
        if (!existingBillIds.has(b.bill_id)) parsed.bills.push(b);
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
    const seeded = createInitialLocalPreviewStore();
    return seeded;
  }
}

function writeLocalStore(next: LocalStoreSnapshot): void {
  if (typeof window === 'undefined') return;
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
  const fresh = createInitialLocalPreviewStore();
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
  const takeaway = isTakeawayOrder(bill);
  const splits = getNormalizedBillSplits(bill);
  const parcel = roundMoney(bill.parcel_charge || 0);
  const discount = roundMoney(bill.discount_amount || 0);
  const taxable = roundMoney(Math.max(0, (bill.subtotal || 0) + parcel - discount));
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
    dineInCount: increment(takeaway ? 0 : 1),
    takeawayCount: increment(takeaway ? 1 : 0),
    grossRevenue: increment(roundMoney(bill.total || 0)),
    taxableSubtotal: increment(taxable),
    cgstTotal: increment(roundMoney(bill.cgst_amount || 0)),
    sgstTotal: increment(roundMoney(bill.sgst_amount || 0)),
    parcelTotal: increment(parcel),
    discountTotal: increment(discount),
    cashTotal: increment(splits.cash),
    upiTotal: increment(splits.upi),
    cardTotal: increment(splits.card),
    hourlyOrders: { [hourKey]: increment(1) },
    updated_at: Date.now(),
  };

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
// RULE 1: Single-Document Cafe Catalog, Settings & Tables (1 Read)
// ============================================================================
export function subscribeCafeDoc(onData: (cafe: CafeDoc) => void): Unsubscribe {
  if (!IS_FIREBASE_LIVE) {
    let lastUpdatedAt = -1;
    const notify = () => {
      const store = readLocalStore();
      if (store.cafe.updated_at !== lastUpdatedAt) {
        lastUpdatedAt = store.cafe.updated_at;
        trackReads(1);
        onData(store.cafe);
      }
    };
    notify();
    return subscribeLocalChannel(notify);
  }

  const db = getFirestoreDb();
  const ref = doc(db, 'cafes', CAFE_DOC_ID);
  trackListenerDelta(1);
  let seededOnce = false;

  const unsub = onSnapshot(ref, async (snap) => {
    trackReads(1);
    if (!snap.exists()) {
      const seed = sanitizeForFirestore(createInitialCafeDoc());
      if (!seededOnce) {
        seededOnce = true;
        try {
          await setDoc(ref, seed);
          trackWrites(1);
        } catch (err) {
          console.error('Failed to auto-seed cafes/default_cafe:', err);
        }
      }
      onData(seed);
      return;
    }
    onData(snap.data() as CafeDoc);
  });

  return () => {
    unsub();
    trackListenerDelta(-1);
  };
}

export async function updateCafeDoc(partial: Partial<CafeDoc>): Promise<void> {
  const updated_at = Date.now();
  if (!IS_FIREBASE_LIVE) {
    const store = readLocalStore();
    store.cafe = {
      ...store.cafe,
      ...partial,
      updated_at,
    };
    writeLocalStore(store);
    trackWrites(1);
    return;
  }

  const db = getFirestoreDb();
  const ref = doc(db, 'cafes', CAFE_DOC_ID);
  await updateDoc(ref, sanitizeForFirestore({ ...partial, updated_at }));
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
  if (!IS_FIREBASE_LIVE) {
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
  const ref = doc(db, 'bills', billId);
  trackListenerDelta(1);
  const unsub = onSnapshot(ref, (snap) => {
    trackReads(1);
    onData(snap.exists() ? (snap.data() as Bill) : null);
  });
  return () => {
    unsub();
    trackListenerDelta(-1);
  };
}

/** Customer Portal (c): Subscribe ONLY to KOTs belonging to myBillId */
export function subscribeKotsByBillId(
  billId: string,
  onData: (kots: KOT[]) => void
): Unsubscribe {
  if (!IS_FIREBASE_LIVE) {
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
  const q = query(collection(db, 'kots'), where('bill_id', '==', billId));
  trackListenerDelta(1);
  const unsub = onSnapshot(q, (snap) => {
    trackReads(Math.max(1, snap.size));
    const list = snap.docs
      .map((d) => d.data() as KOT)
      .sort((a, b) => a.created_at - b.created_at);
    onData(list);
  });
  return () => {
    unsub();
    trackListenerDelta(-1);
  };
}

/** Order Portal (KDS): Subscribe ONLY to PENDING & PREPARING KOTs */
export function subscribeOpenKots(
  onData: (kots: KOT[], addedIds: string[], isInitial: boolean) => void
): Unsubscribe {
  if (!IS_FIREBASE_LIVE) {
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
    collection(db, 'kots'),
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

/** Admin Live Dashboard: Subscribe ONLY to OPEN Bills */
export function subscribeOpenBills(onData: (bills: Bill[]) => void): Unsubscribe {
  if (!IS_FIREBASE_LIVE) {
    let lastHash = '';
    const notify = () => {
      const store = readLocalStore();
      const open = store.bills
        .filter((b) => b.status === 'OPEN')
        .sort((a, b) => b.created_at - a.created_at);
      const hash = JSON.stringify(open);
      if (hash !== lastHash) {
        lastHash = hash;
        trackReads(Math.max(1, open.length));
        onData(open);
      }
    };
    notify();
    return subscribeLocalChannel(notify);
  }

  const db = getFirestoreDb();
  const q = query(collection(db, 'bills'), where('status', '==', 'OPEN'));
  trackListenerDelta(1);
  const unsub = onSnapshot(q, (snap) => {
    trackReads(Math.max(1, snap.size));
    const list = snap.docs
      .map((d) => d.data() as Bill)
      .sort((a, b) => b.created_at - a.created_at);
    onData(list);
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
  if (!IS_FIREBASE_LIVE) {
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
    collection(db, 'serviceRequests'),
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
  return window.localStorage.getItem(`brewos_bill_${tableId}`);
}

export function setSavedTableBillId(tableId: string, billId: string | null): void {
  if (typeof window === 'undefined') return;
  if (billId) {
    window.localStorage.setItem(`brewos_bill_${tableId}`, billId);
  } else {
    window.localStorage.removeItem(`brewos_bill_${tableId}`);
  }
}

export async function getBillOnce(billId: string): Promise<Bill | null> {
  if (!IS_FIREBASE_LIVE) {
    const store = readLocalStore();
    trackReads(1);
    return store.bills.find((b) => b.bill_id === billId) ?? null;
  }
  const db = getFirestoreDb();
  const snap = await getDoc(doc(db, 'bills', billId));
  trackReads(1);
  return snap.exists() ? (snap.data() as Bill) : null;
}

/**
 * Targeted Session Recovery:
 * 1. Check localStorage brewos_bill_{tableId} and do a single getDoc.
 * 2. Only if absent/paid, run ONE targeted query for OPEN bills on that table and match phone client-side.
 */
export async function recoverCustomerSession(
  tableId: string,
  customerPhone?: string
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

/** On-Demand Fetch for Order Portal Assisted Ordering & Recovery */
export async function fetchOpenBillsForTableOnce(tableId: string): Promise<Bill[]> {
  if (!IS_FIREBASE_LIVE) {
    const store = readLocalStore();
    const list = store.bills
      .filter((b) => b.table_id === tableId && b.status === 'OPEN')
      .sort((a, b) => b.created_at - a.created_at);
    trackReads(Math.max(1, list.length));
    return list;
  }

  const db = getFirestoreDb();
  const q = query(
    collection(db, 'bills'),
    where('table_id', '==', tableId),
    where('status', '==', 'OPEN')
  );
  const snap = await getDocs(q);
  trackReads(Math.max(1, snap.size));
  return snap.docs
    .map((d) => d.data() as Bill)
    .sort((a, b) => b.created_at - a.created_at);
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
  if (!IS_FIREBASE_LIVE) {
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
          collection(db, 'bills'),
          where('status', '==', 'PAID'),
          startAfter(cursor),
          limit(pageSize)
        )
      : query(
          collection(db, 'bills'),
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
  if (!IS_FIREBASE_LIVE) {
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
      ? query(collection(db, 'auditLogs'), startAfter(cursor), limit(pageSize))
      : query(collection(db, 'auditLogs'), limit(pageSize));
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
  if (!IS_FIREBASE_LIVE) {
    const store = readLocalStore();
    const paid = store.bills
      .filter((b) => b.status === 'PAID')
      .sort((a, b) => (b.paid_at || b.created_at) - (a.paid_at || a.created_at));
    trackReads(Math.max(1, paid.length));
    return paid;
  }

  const db = getFirestoreDb();
  const q = query(
    collection(db, 'bills'),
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
  if (!IS_FIREBASE_LIVE) {
    const store = readLocalStore();
    const logs = [...store.auditLogs].sort((a, b) => b.created_at - a.created_at);
    trackReads(Math.max(1, logs.length));
    return logs;
  }

  const db = getFirestoreDb();
  const q = query(collection(db, 'auditLogs'), limit(maxLimit));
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
  if (!IS_FIREBASE_LIVE) {
    const store = readLocalStore();
    const list = Object.values(store.dailySummaries || {})
      .filter((d) => d.date >= startDate && d.date <= endDate)
      .sort((a, b) => a.date.localeCompare(b.date));
    trackReads(Math.max(1, list.length));
    return list;
  }

  const db = getFirestoreDb();
  const q = query(
    collection(db, 'dailySummaries'),
    where('date', '>=', startDate),
    where('date', '<=', endDate)
  );
  const snap = await getDocs(q);
  trackReads(Math.max(1, snap.size));
  return snap.docs
    .map((d) => d.data() as DailySummaryDoc)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Single-field orderBy query on customers — loaded strictly when VIP & Retention tab opens */
export async function fetchTopCustomersOnce(
  maxLimit = 150
): Promise<CustomerProfileDoc[]> {
  if (!IS_FIREBASE_LIVE) {
    const store = readLocalStore();
    const list = Object.values(store.customers || {})
      .sort((a, b) => b.totalSpend - a.totalSpend)
      .slice(0, maxLimit);
    trackReads(Math.max(1, list.length));
    return list;
  }

  const db = getFirestoreDb();
  const q = query(
    collection(db, 'customers'),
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
  if (!IS_FIREBASE_LIVE) {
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
    query(collection(db, 'bills'), where('paid_month', '==', monthKey))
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
      query(collection(db, 'bills'), where('status', '==', 'PAID'), limit(500))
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
    const dateKey = getLocalDateKey(log.created_at);
    let summary = summaryMap.get(dateKey);
    if (!summary) {
      summary = createEmptyDailySummary(dateKey);
      summaryMap.set(dateKey, summary);
    }
    applyVoidToDailySummary(summary, log.item_amount || 0);
  }

  if (!IS_FIREBASE_LIVE) {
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
      doc(db, 'dailySummaries', dk),
      sanitizeForFirestore(restSummary),
      { merge: true }
    );
    opsInBatch += 1;
    await commitIfNeeded();
  }

  for (const [phone10, cust] of customerMap.entries()) {
    currentBatch.set(
      doc(db, 'customers', phone10),
      sanitizeForFirestore(cust),
      { merge: true }
    );
    opsInBatch += 1;
    await commitIfNeeded();
  }

  for (const legacyBill of billsMissingMonth) {
    currentBatch.update(doc(db, 'bills', legacyBill.bill_id), {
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
  if (!IS_FIREBASE_LIVE) {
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
    const cafeSnap = await getDoc(doc(db, 'cafes', CAFE_DOC_ID));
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
    batch.set(doc(db, 'bills', bill.bill_id), sanitizeForFirestore(bill));
    ops += 1;
    await commitIfNeeded();
  }

  for (const log of demo.auditLogs) {
    batch.set(doc(db, 'auditLogs', log.log_id), sanitizeForFirestore(log));
    ops += 1;
    await commitIfNeeded();
  }

  for (const [phone, cust] of Object.entries(demo.missingRegularCustomers)) {
    batch.set(doc(db, 'customers', phone), sanitizeForFirestore(cust), { merge: true });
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
      doc(db, 'dailySummaries', dk),
      { kotStats: sanitizeForFirestore(demoSum.kotStats) },
      { merge: true }
    );
    postOps += 1;
  }
  for (const [phone, cust] of Object.entries(demo.missingRegularCustomers)) {
    postBatch.set(doc(db, 'customers', phone), sanitizeForFirestore(cust), { merge: true });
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
 * Race-safe daily auto-incrementing Takeaway Token generator (#101, #102, ...).
 * Resets cleanly to #101 each local calendar morning (en-CA YYYY-MM-DD).
 */
export async function allocateTakeawayTokenAtomic(): Promise<string> {
  const today = getLocalDateKey();

  if (!IS_FIREBASE_LIVE) {
    const store = readLocalStore();
    const sameDay = store.cafe.takeawayTokenDate === today;
    const prevNum = Number(store.cafe.lastTakeawayToken) || 100;
    const nextNum = sameDay ? Math.max(101, prevNum + 1) : 101;
    store.cafe = {
      ...store.cafe,
      takeawayTokenDate: today,
      lastTakeawayToken: nextNum,
      updated_at: Date.now(),
    };
    writeLocalStore(store);
    trackWrites(1);
    return `#${nextNum}`;
  }

  const db = getFirestoreDb();
  const cafeRef = doc(db, 'cafes', CAFE_DOC_ID);
  const nextNum = await runTransaction(db, async (tx) => {
    const snap = await tx.get(cafeRef);
    const data = snap.exists() ? (snap.data() as CafeDoc) : createInitialCafeDoc();
    const sameDay = data.takeawayTokenDate === today;
    const prevNum = Number(data.lastTakeawayToken) || 100;
    const allocated = sameDay ? Math.max(101, prevNum + 1) : 101;

    if (snap.exists()) {
      tx.update(cafeRef, {
        takeawayTokenDate: today,
        lastTakeawayToken: allocated,
        updated_at: Date.now(),
      });
    } else {
      tx.set(
        cafeRef,
        sanitizeForFirestore({
          ...data,
          takeawayTokenDate: today,
          lastTakeawayToken: allocated,
          updated_at: Date.now(),
        })
      );
    }
    return allocated;
  });

  trackReads(1);
  trackWrites(1);
  return `#${nextNum}`;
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
  parcelChargeWaived?: boolean;
  cafeSettings?: CafeSettings;
}

export async function placeOrderAtomic(
  params: PlaceOrderParams
): Promise<{ bill: Bill; createdKots: KOT[] }> {
  const now = Date.now();
  const isAddon = Boolean(params.existingBillId);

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

  const effectiveOrderType: OrderType = existingBill
    ? isTakeawayOrder(existingBill)
      ? 'TAKEAWAY'
      : 'DINE_IN'
    : params.orderType ?? (params.tableId === 'Takeaway' ? 'TAKEAWAY' : 'DINE_IN');

  const effectiveTableId =
    effectiveOrderType === 'TAKEAWAY'
      ? 'Takeaway'
      : existingBill
      ? existingBill.table_id
      : params.tableId;

  // Allocate race-safe daily Takeaway token ONLY for brand-new Takeaway bills
  let tokenNumber: string | null = existingBill?.token_number ?? null;
  if (!existingBill && effectiveOrderType === 'TAKEAWAY') {
    tokenNumber = await allocateTakeawayTokenAtomic();
  }

  const resolvedCustomerName = existingBill
    ? existingBill.customer_name
    : params.customerName.trim() ||
      (effectiveOrderType === 'TAKEAWAY'
        ? `Takeaway ${tokenNumber || ''}`.trim()
        : 'Walk-in Guest');

  const billId = existingBill ? existingBill.bill_id : generateShortId('BOS');
  const newBillItems: BillItem[] = [];
  const createdKots: KOT[] = [];

  for (const station of stationsToDispatch) {
    const kotId = generateShortId('KOT');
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

    createdKots.push({
      kot_id: kotId,
      bill_id: billId,
      table_id: effectiveTableId,
      order_type: effectiveOrderType,
      token_number: tokenNumber,
      customer_name: resolvedCustomerName,
      is_addon: isAddon,
      source: params.source,
      station,
      items: kotItems,
      status: 'PENDING',
      bill_paid_early: Boolean(params.prepaidUpi),
      created_at: now,
      finished_at: null,
    });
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
    effectiveOrderType === 'TAKEAWAY'
      ? params.cafeSettings
        ? calculateParcelCharge(
            combinedItems,
            'TAKEAWAY',
            params.cafeSettings,
            parcelWaived
          )
        : existingBill?.parcel_charge ?? 0
      : 0;

  const totals = computeBillTotals(
    combinedItems,
    discountType,
    discountValue,
    parcelCharge
  );

  const bill: Bill = existingBill
    ? {
        ...existingBill,
        order_type: effectiveOrderType,
        token_number: tokenNumber,
        parcel_charge_waived: parcelWaived,
        items: combinedItems,
        ...totals,
      }
    : {
        bill_id: billId,
        cafe_id: CAFE_DOC_ID,
        table_id: effectiveTableId,
        order_type: effectiveOrderType,
        token_number: tokenNumber,
        parcel_charge_waived: parcelWaived,
        customer_name: resolvedCustomerName,
        customer_phone: params.customerPhone.trim(),
        session_token: generateSessionToken(),
        source: params.source,
        status: params.prepaidUpi ? 'PAID' : 'OPEN',
        items: combinedItems,
        discount_type: discountType,
        discount_value: discountValue,
        ...totals,
        payment_method: params.prepaidUpi ? 'UPI' : null,
        created_at: now,
        paid_at: params.prepaidUpi ? now : null,
        ...(params.prepaidUpi ? { paid_month: getLocalMonthKey(now) } : {}),
      };

  const prepaidDateKey = params.prepaidUpi ? getLocalDateKey(now) : '';
  const prepaidPhone10 = params.prepaidUpi
    ? normalize10DigitPhone(bill.customer_phone)
    : null;

  if (!IS_FIREBASE_LIVE) {
    const store = readLocalStore();
    const idx = store.bills.findIndex((b) => b.bill_id === bill.bill_id);
    if (idx >= 0) {
      store.bills[idx] = bill;
    } else {
      store.bills.unshift(bill);
    }
    store.kots.push(...createdKots);

    let extraWrites = 0;
    if (params.prepaidUpi && !existingBill) {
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
    return { bill, createdKots };
  }

  const db = getFirestoreDb();
  let prepaidCustomerKind: 'NEW' | 'REPEAT' | 'WALKIN' = 'WALKIN';
  if (params.prepaidUpi && !existingBill && prepaidPhone10) {
    const custSnap = await getDoc(doc(db, 'customers', prepaidPhone10));
    trackReads(1);
    const existingCust = custSnap.exists()
      ? (custSnap.data() as CustomerProfileDoc)
      : null;
    prepaidCustomerKind =
      existingCust && existingCust.visits > 0 ? 'REPEAT' : 'NEW';
  }

  const batch = writeBatch(db);
  batch.set(doc(db, 'bills', bill.bill_id), sanitizeForFirestore(bill));
  for (const kot of createdKots) {
    batch.set(doc(db, 'kots', kot.kot_id), sanitizeForFirestore(kot));
  }

  let extraWrites = 0;
  if (params.prepaidUpi && !existingBill) {
    batch.set(
      doc(db, 'dailySummaries', prepaidDateKey),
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
      batch.set(doc(db, 'customers', prepaidPhone10), custPayload, {
        merge: true,
      });
      extraWrites += 1;
    }
  }

  await batch.commit();
  trackWrites(1 + createdKots.length + extraWrites);
  return { bill, createdKots };
}

export async function updateKotStatus(
  kotId: string,
  status: KOTStatus,
  kotMeta?: Pick<KOT, 'station' | 'created_at' | 'status'>
): Promise<void> {
  const finished_at = status === 'FINISHED' ? Date.now() : null;
  const todayKey = getLocalDateKey(finished_at || Date.now());

  if (!IS_FIREBASE_LIVE) {
    const store = readLocalStore();
    const targetKot = store.kots.find((k) => k.kot_id === kotId);
    const shouldRollup =
      status === 'FINISHED' && targetKot && targetKot.status !== 'FINISHED';

    store.kots = store.kots.map((k) =>
      k.kot_id === kotId ? { ...k, status, finished_at } : k
    );

    if (shouldRollup && targetKot && finished_at) {
      const summary =
        store.dailySummaries[todayKey] || createEmptyDailySummary(todayKey);
      applyKotFinishToDailySummary(summary, targetKot, finished_at);
      store.dailySummaries[todayKey] = summary;
    }

    writeLocalStore(store);
    trackWrites(shouldRollup ? 2 : 1);
    return;
  }

  const db = getFirestoreDb();
  if (status === 'FINISHED' && finished_at) {
    let station = kotMeta?.station;
    let createdAt = kotMeta?.created_at;
    let alreadyFinished = kotMeta?.status === 'FINISHED';

    if (!station || !createdAt) {
      const snap = await getDoc(doc(db, 'kots', kotId));
      trackReads(1);
      if (snap.exists()) {
        const data = snap.data() as KOT;
        station = data.station;
        createdAt = data.created_at;
        alreadyFinished = data.status === 'FINISHED';
      }
    }

    const batch = writeBatch(db);
    batch.update(doc(db, 'kots', kotId), { status, finished_at });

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
        doc(db, 'dailySummaries', todayKey),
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
    return;
  }

  await updateDoc(doc(db, 'kots', kotId), { status, finished_at });
  trackWrites(1);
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
  paymentSplits?: PaymentSplits | null
): Promise<void> {
  const now = Date.now();
  const totals = computeBillTotals(
    bill.items,
    discountType,
    discountValue,
    bill.parcel_charge || 0
  );
  const normalizedSplits: PaymentSplits | null =
    paymentMethod === 'Split' && paymentSplits
      ? {
          cash: roundMoney(Math.max(0, paymentSplits.cash)),
          upi: roundMoney(Math.max(0, paymentSplits.upi)),
          card: roundMoney(Math.max(0, paymentSplits.card)),
        }
      : null;

  const todayKey = getLocalDateKey(now);
  const paidMonth = getLocalMonthKey(now);
  const phone10 = normalize10DigitPhone(bill.customer_phone);

  const updatedBill: Bill = {
    ...bill,
    discount_type: discountType,
    discount_value: discountValue,
    ...totals,
    status: 'PAID',
    payment_method: paymentMethod,
    payment_splits: normalizedSplits,
    paid_at: now,
    paid_month: paidMonth,
  };

  if (!IS_FIREBASE_LIVE) {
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

    writeLocalStore(store);
    trackWrites(1 + updatedKots + rollupWrites);
    return;
  }

  const db = getFirestoreDb();
  const openKotsQuery = query(
    collection(db, 'kots'),
    where('bill_id', '==', bill.bill_id)
  );
  const [kotSnap, custSnap] = await Promise.all([
    getDocs(openKotsQuery),
    phone10 ? getDoc(doc(db, 'customers', phone10)) : Promise.resolve(null),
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
  batch.set(doc(db, 'bills', bill.bill_id), sanitizeForFirestore(updatedBill));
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
    doc(db, 'dailySummaries', todayKey),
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
    batch.set(doc(db, 'customers', phone10), custPayload, { merge: true });
    rollupWrites += 1;
  }

  await batch.commit();
  trackWrites(1 + kotWrites + rollupWrites);
}

export async function updateBillDiscount(
  bill: Bill,
  discountType: DiscountType,
  discountValue: number
): Promise<void> {
  const totals = computeBillTotals(
    bill.items,
    discountType,
    discountValue,
    bill.parcel_charge || 0
  );
  const updated: Bill = {
    ...bill,
    discount_type: discountType,
    discount_value: discountValue,
    ...totals,
  };
  if (!IS_FIREBASE_LIVE) {
    const store = readLocalStore();
    store.bills = store.bills.map((b) => (b.bill_id === bill.bill_id ? updated : b));
    writeLocalStore(store);
    trackWrites(1);
    return;
  }

  const db = getFirestoreDb();
  await updateDoc(doc(db, 'bills', bill.bill_id), {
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
    combinedParcel
  );
  const updatedPrimary: Bill = {
    ...primaryBill,
    customer_name: mergedName,
    items: mergedItems,
    ...totals,
  };

  if (!IS_FIREBASE_LIVE) {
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
    doc(db, 'bills', primaryBill.bill_id),
    sanitizeForFirestore(updatedPrimary)
  );

  let extraWrites = 0;
  for (const sec of secondaryBills) {
    batch.delete(doc(db, 'bills', sec.bill_id));
    extraWrites += 1;
    const kotSnap = await getDocs(
      query(collection(db, 'kots'), where('bill_id', '==', sec.bill_id))
    );
    trackReads(Math.max(1, kotSnap.size));
    kotSnap.docs.forEach((kd) => {
      batch.update(kd.ref, {
        bill_id: primaryBill.bill_id,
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

  if (!IS_FIREBASE_LIVE) {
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
    query(collection(db, 'kots'), where('bill_id', '==', bill.bill_id))
  );
  trackReads(Math.max(1, kotSnap.size));

  const batch = writeBatch(db);
  batch.update(doc(db, 'bills', bill.bill_id), { table_id: newTableId });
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

/** Void Bill Item with mandatory reason → writes immutable auditLogs entry */
export async function voidBillItemAtomic(
  bill: Bill,
  itemUid: string,
  reason: string,
  actorRole: AdminRole
): Promise<void> {
  const targetItem = bill.items.find((i) => i.uid === itemUid);
  if (!targetItem || targetItem.voided) return;

  const updatedItems = bill.items.map((i) =>
    i.uid === itemUid ? { ...i, voided: true, void_reason: reason.trim() } : i
  );
  const hasRemainingItems = updatedItems.some((i) => !i.voided);
  const totals = computeBillTotals(
    updatedItems,
    bill.discount_type,
    bill.discount_value,
    hasRemainingItems ? bill.parcel_charge || 0 : 0
  );
  const updatedBill: Bill = {
    ...bill,
    items: updatedItems,
    ...totals,
  };

  const auditEntry: AuditLog = {
    log_id: generateShortId('AUD'),
    action: 'VOID_ITEM',
    bill_id: bill.bill_id,
    table_id: bill.table_id,
    item_name: `${targetItem.quantity}x ${targetItem.name}`,
    item_amount: targetItem.unit_price * targetItem.quantity,
    reason: reason.trim(),
    actor_role: actorRole,
    created_at: Date.now(),
  };

  const voidTodayKey = getLocalDateKey(auditEntry.created_at);

  if (!IS_FIREBASE_LIVE) {
    const store = readLocalStore();
    store.bills = store.bills.map((b) =>
      b.bill_id === bill.bill_id ? updatedBill : b
    );
    store.auditLogs.unshift(auditEntry);
    const summary =
      store.dailySummaries[voidTodayKey] || createEmptyDailySummary(voidTodayKey);
    applyVoidToDailySummary(summary, auditEntry.item_amount);
    store.dailySummaries[voidTodayKey] = summary;
    writeLocalStore(store);
    trackWrites(3);
    return;
  }

  const db = getFirestoreDb();
  const batch = writeBatch(db);
  batch.set(doc(db, 'bills', bill.bill_id), sanitizeForFirestore(updatedBill));
  batch.set(doc(db, 'auditLogs', auditEntry.log_id), sanitizeForFirestore(auditEntry));
  batch.set(
    doc(db, 'dailySummaries', voidTodayKey),
    {
      date: voidTodayKey,
      dayOfWeek: getDayOfWeekFromDateKey(voidTodayKey),
      voidCount: increment(1),
      voidValue: increment(roundMoney(auditEntry.item_amount)),
      updated_at: auditEntry.created_at,
    },
    { merge: true }
  );
  await batch.commit();
  trackWrites(3);
}

// ============================================================================
// Service Requests (Need Water, Call Waiter, Ask for Bill)
// ============================================================================
export async function createServiceRequest(params: {
  tableId: string;
  billId: string | null;
  customerName: string;
  type: ServiceRequestType;
}): Promise<ServiceRequest> {
  const req: ServiceRequest = {
    req_id: generateShortId('REQ'),
    table_id: params.tableId,
    bill_id: params.billId,
    customer_name: params.customerName,
    type: params.type,
    resolved: false,
    created_at: Date.now(),
  };

  if (!IS_FIREBASE_LIVE) {
    const store = readLocalStore();
    store.serviceRequests.unshift(req);
    writeLocalStore(store);
    trackWrites(1);
    return req;
  }

  const db = getFirestoreDb();
  await setDoc(doc(db, 'serviceRequests', req.req_id), sanitizeForFirestore(req));
  trackWrites(1);
  return req;
}

export async function resolveServiceRequest(reqId: string): Promise<void> {
  if (!IS_FIREBASE_LIVE) {
    const store = readLocalStore();
    store.serviceRequests = store.serviceRequests.map((r) =>
      r.req_id === reqId ? { ...r, resolved: true } : r
    );
    writeLocalStore(store);
    trackWrites(1);
    return;
  }

  const db = getFirestoreDb();
  await updateDoc(doc(db, 'serviceRequests', reqId), { resolved: true });
  trackWrites(1);
}

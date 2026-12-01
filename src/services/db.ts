import { initializeApp, getApps, FirebaseApp } from 'firebase/app';
import {
  collection,
  doc,
  DocumentData,
  Firestore,
  getDoc,
  getDocs,
  initializeFirestore,
  limit,
  onSnapshot,
  persistentLocalCache,
  persistentMultipleTabManager,
  query,
  QueryDocumentSnapshot,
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
  CartItem,
  DbTelemetry,
  DiscountType,
  KOT,
  KOTItem,
  KOTStatus,
  PaymentMethod,
  ServiceRequest,
  ServiceRequestType,
  Station,
} from '../types/brewos';
import {
  createInitialCafeDoc,
  createInitialLocalPreviewStore,
  LocalStoreSnapshot,
} from '../data/seedMenu';
import { computeBillTotals } from '../utils/billing';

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
  if (value !== null && typeof value === 'object') {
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
      table_id: params.tableId,
      customer_name: existingBill ? existingBill.customer_name : params.customerName,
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
  const totals = computeBillTotals(combinedItems, discountType, discountValue);

  const bill: Bill = existingBill
    ? {
        ...existingBill,
        items: combinedItems,
        ...totals,
      }
    : {
        bill_id: billId,
        cafe_id: CAFE_DOC_ID,
        table_id: params.tableId,
        customer_name: params.customerName.trim() || 'Walk-in Guest',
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
      };

  if (!IS_FIREBASE_LIVE) {
    const store = readLocalStore();
    const idx = store.bills.findIndex((b) => b.bill_id === bill.bill_id);
    if (idx >= 0) {
      store.bills[idx] = bill;
    } else {
      store.bills.unshift(bill);
    }
    store.kots.push(...createdKots);
    writeLocalStore(store);
    trackWrites(1 + createdKots.length);
    return { bill, createdKots };
  }

  const db = getFirestoreDb();
  const batch = writeBatch(db);
  batch.set(doc(db, 'bills', bill.bill_id), sanitizeForFirestore(bill));
  for (const kot of createdKots) {
    batch.set(doc(db, 'kots', kot.kot_id), sanitizeForFirestore(kot));
  }
  await batch.commit();
  trackWrites(1 + createdKots.length);
  return { bill, createdKots };
}

export async function updateKotStatus(kotId: string, status: KOTStatus): Promise<void> {
  const finished_at = status === 'FINISHED' ? Date.now() : null;
  if (!IS_FIREBASE_LIVE) {
    const store = readLocalStore();
    store.kots = store.kots.map((k) =>
      k.kot_id === kotId ? { ...k, status, finished_at } : k
    );
    writeLocalStore(store);
    trackWrites(1);
    return;
  }

  const db = getFirestoreDb();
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
  discountValue: number
): Promise<void> {
  const now = Date.now();
  const totals = computeBillTotals(bill.items, discountType, discountValue);
  const updatedBill: Bill = {
    ...bill,
    discount_type: discountType,
    discount_value: discountValue,
    ...totals,
    status: 'PAID',
    payment_method: paymentMethod,
    paid_at: now,
  };

  if (!IS_FIREBASE_LIVE) {
    const store = readLocalStore();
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
    writeLocalStore(store);
    trackWrites(1 + updatedKots);
    return;
  }

  const db = getFirestoreDb();
  const openKotsQuery = query(
    collection(db, 'kots'),
    where('bill_id', '==', bill.bill_id)
  );
  const kotSnap = await getDocs(openKotsQuery);
  trackReads(Math.max(1, kotSnap.size));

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
  await batch.commit();
  trackWrites(1 + kotWrites);
}

export async function updateBillDiscount(
  bill: Bill,
  discountType: DiscountType,
  discountValue: number
): Promise<void> {
  const totals = computeBillTotals(bill.items, discountType, discountValue);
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
  const totals = computeBillTotals(
    mergedItems,
    primaryBill.discount_type,
    primaryBill.discount_value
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
  const totals = computeBillTotals(
    updatedItems,
    bill.discount_type,
    bill.discount_value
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

  if (!IS_FIREBASE_LIVE) {
    const store = readLocalStore();
    store.bills = store.bills.map((b) =>
      b.bill_id === bill.bill_id ? updatedBill : b
    );
    store.auditLogs.unshift(auditEntry);
    writeLocalStore(store);
    trackWrites(2);
    return;
  }

  const db = getFirestoreDb();
  const batch = writeBatch(db);
  batch.set(doc(db, 'bills', bill.bill_id), sanitizeForFirestore(updatedBill));
  batch.set(doc(db, 'auditLogs', auditEntry.log_id), sanitizeForFirestore(auditEntry));
  await batch.commit();
  trackWrites(2);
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

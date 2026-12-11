import {
  DocumentReference,
  getDoc,
  getDocs,
  writeBatch,
} from 'firebase/firestore';
import {
  CAFE_COUNTERS_DOC_ID,
  CAFE_DOC_ID,
  CAFE_INVENTORY_DOC_ID,
  CAFE_PRIVATE_DOC_ID,
  getFirestoreDb,
  IS_FIREBASE_LIVE,
  isLocalStoreWiped,
  LOCAL_WIPED_FLAG_KEY,
  markLocalStoreWiped,
  readLocalStore,
  RootCollectionName,
  tenantCafeDocRef,
  tenantColRef,
  tenantCountersDocRef,
  tenantInventoryDocRef,
  tenantPrivateDocRef,
  writeLocalStore,
} from './db';
import {
  createInitialCafeDoc,
  createInitialLocalPreviewStore,
} from '../data/seedMenu';

// ============================================================================
// Super-Admin Allowlist Helpers (Fail-Closed in Live Firebase Mode)
// ============================================================================

export function getConfiguredSuperAdminEmails(): string[] {
  const raw = (import.meta.env.VITE_SUPERADMIN_EMAILS as string | undefined) || '';
  return raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

export function isSuperAdminEmailConfigured(): boolean {
  return getConfiguredSuperAdminEmails().length > 0;
}

export function isSuperAdminEmail(email?: string | null): boolean {
  const clean = (email || '').trim().toLowerCase();
  if (!clean) return false;
  return getConfiguredSuperAdminEmails().includes(clean);
}

// ============================================================================
// Single-Cafe Database Status (One-Time Fetch — ZERO onSnapshot Listeners)
// ============================================================================

const OPERATIONAL_COLLECTIONS: RootCollectionName[] = [
  'bills',
  'kots',
  'serviceRequests',
  'dailySummaries',
  'customers',
  'expenses',
  'auditLogs',
  'stockLogs',
];

export interface SingleCafeDbStatus {
  initialized: boolean;
  cafeName: string | null;
  menuCount: number;
  tablesCount: number;
  updatedAt: number | null;
  mode: 'FIRESTORE_LIVE' | 'LOCAL_PREVIEW';
}

export async function fetchSingleCafeStatusOnce(): Promise<SingleCafeDbStatus> {
  if (!IS_FIREBASE_LIVE) {
    if (isLocalStoreWiped()) {
      return {
        initialized: false,
        cafeName: null,
        menuCount: 0,
        tablesCount: 0,
        updatedAt: null,
        mode: 'LOCAL_PREVIEW',
      };
    }
    const store = readLocalStore();
    return {
      initialized: true,
      cafeName: store.cafe.settings?.cafeName || 'BrewOS Cafe',
      menuCount: Array.isArray(store.cafe.menuItems)
        ? store.cafe.menuItems.length
        : 0,
      tablesCount: Array.isArray(store.cafe.tables)
        ? store.cafe.tables.length
        : 0,
      updatedAt: store.cafe.updated_at || null,
      mode: 'LOCAL_PREVIEW',
    };
  }

  const db = getFirestoreDb();
  const snap = await getDoc(tenantCafeDocRef(db));
  if (!snap.exists()) {
    return {
      initialized: false,
      cafeName: null,
      menuCount: 0,
      tablesCount: 0,
      updatedAt: null,
      mode: 'FIRESTORE_LIVE',
    };
  }

  const data = snap.data() as {
    settings?: { cafeName?: string };
    menuItems?: unknown[];
    tables?: unknown[];
    updated_at?: number;
  };
  return {
    initialized: true,
    cafeName: data.settings?.cafeName || 'BrewOS Cafe',
    menuCount: Array.isArray(data.menuItems) ? data.menuItems.length : 0,
    tablesCount: Array.isArray(data.tables) ? data.tables.length : 0,
    updatedAt: typeof data.updated_at === 'number' ? data.updated_at : null,
    mode: 'FIRESTORE_LIVE',
  };
}

// ============================================================================
// Full Single-Cafe Database CSV Export (RFC-4180, Redacts Staff PIN Hashes)
// ============================================================================

const REDACTED_KEYS = new Set([
  'ownerPinHash',
  'cashierPinHash',
  'orderPinHash',
  'ownerPin',
  'cashierPin',
]);

function redactSensitiveFields(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveFields(item));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (REDACTED_KEYS.has(key) && val !== undefined && val !== null && val !== '') {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactSensitiveFields(val);
      }
    }
    return out;
  }
  return value;
}

function escapeCsvCell(raw: string): string {
  if (/[",\r\n]/.test(raw)) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

function extractUpdatedAt(data: Record<string, unknown> | null | undefined): string {
  if (!data) return '';
  const candidate =
    data.updated_at ??
    data.updatedAt ??
    data.created_at ??
    data.createdAt ??
    data.paid_at ??
    data.timestamp;
  if (typeof candidate === 'number' && Number.isFinite(candidate)) {
    return new Date(candidate).toISOString();
  }
  if (typeof candidate === 'string') return candidate;
  return '';
}

function formatBackupTimestamp(date: Date): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}_${hh}${min}`;
}

export interface DbCsvExportResult {
  fileName: string;
  csvContent: string;
  totalDocuments: number;
  collectionCounts: Record<string, number>;
}

export async function exportSingleCafeDatabaseToCsv(
  onProgress?: (scannedDocs: number, currentCollection: string) => void
): Promise<DbCsvExportResult> {
  const rows: string[] = ['collection,doc_id,updated_at,json_data'];
  const collectionCounts: Record<string, number> = {};
  let totalDocuments = 0;

  const pushRow = (
    collectionPath: string,
    docId: string,
    data: Record<string, unknown>
  ) => {
    const safeData = redactSensitiveFields(data) as Record<string, unknown>;
    const updatedAt = extractUpdatedAt(safeData);
    rows.push(
      [
        escapeCsvCell(collectionPath),
        escapeCsvCell(docId),
        escapeCsvCell(updatedAt),
        escapeCsvCell(JSON.stringify(safeData)),
      ].join(',')
    );
    collectionCounts[collectionPath] = (collectionCounts[collectionPath] || 0) + 1;
    totalDocuments += 1;
  };

  if (!IS_FIREBASE_LIVE) {
    if (!isLocalStoreWiped()) {
      const store = readLocalStore();
      onProgress?.(totalDocuments, 'cafes');
      pushRow(
        'cafes',
        CAFE_DOC_ID,
        store.cafe as unknown as Record<string, unknown>
      );
      if (store.cafePrivate) {
        pushRow(
          'cafes',
          CAFE_PRIVATE_DOC_ID,
          store.cafePrivate as unknown as Record<string, unknown>
        );
      }
      if (store.cafeInventory) {
        pushRow(
          'cafes',
          CAFE_INVENTORY_DOC_ID,
          store.cafeInventory as unknown as Record<string, unknown>
        );
      }
      pushRow('cafes', CAFE_COUNTERS_DOC_ID, {
        lastBillNumber: store.lastBillNumber ?? 1000,
        lastTakeawayToken: store.lastTakeawayToken ?? 100,
        takeawayTokenDate: store.takeawayTokenDate ?? '',
        invoiceFy: store.invoiceFy ?? '',
        lastInvoiceNumber: store.lastInvoiceNumber ?? 0,
        updatedAt: Date.now(),
      });

      onProgress?.(totalDocuments, 'bills');
      for (const bill of store.bills) {
        pushRow('bills', bill.bill_id, bill as unknown as Record<string, unknown>);
      }

      onProgress?.(totalDocuments, 'kots');
      for (const kot of store.kots) {
        pushRow('kots', kot.kot_id, kot as unknown as Record<string, unknown>);
      }

      onProgress?.(totalDocuments, 'serviceRequests');
      for (const req of store.serviceRequests) {
        pushRow('serviceRequests', req.req_id, req as unknown as Record<string, unknown>);
      }

      onProgress?.(totalDocuments, 'dailySummaries');
      for (const [dateKey, summary] of Object.entries(store.dailySummaries)) {
        pushRow(
          'dailySummaries',
          summary.date || dateKey,
          summary as unknown as Record<string, unknown>
        );
      }

      onProgress?.(totalDocuments, 'customers');
      for (const [phone, customer] of Object.entries(store.customers)) {
        pushRow(
          'customers',
          customer.phone || phone,
          customer as unknown as Record<string, unknown>
        );
      }

      onProgress?.(totalDocuments, 'expenses');
      for (const exp of store.expenses || []) {
        pushRow('expenses', exp.id, exp as unknown as Record<string, unknown>);
      }

      onProgress?.(totalDocuments, 'auditLogs');
      for (const log of store.auditLogs) {
        pushRow('auditLogs', log.log_id, log as unknown as Record<string, unknown>);
      }

      onProgress?.(totalDocuments, 'stockLogs');
      for (const sLog of store.stockLogs || []) {
        pushRow('stockLogs', sLog.id, sLog as unknown as Record<string, unknown>);
      }
      onProgress?.(totalDocuments, 'Complete');
    }

    return {
      fileName: `brewos_db_backup_${formatBackupTimestamp(new Date())}.csv`,
      csvContent: rows.join('\r\n'),
      totalDocuments,
      collectionCounts,
    };
  }

  const db = getFirestoreDb();

  // 1. Export cafes core documents
  onProgress?.(totalDocuments, 'cafes');
  const coreDocRefs: Array<{ id: string; ref: DocumentReference }> = [
    { id: CAFE_DOC_ID, ref: tenantCafeDocRef(db) },
    { id: CAFE_PRIVATE_DOC_ID, ref: tenantPrivateDocRef(db) },
    { id: CAFE_COUNTERS_DOC_ID, ref: tenantCountersDocRef(db) },
    { id: CAFE_INVENTORY_DOC_ID, ref: tenantInventoryDocRef(db) },
  ];

  for (const item of coreDocRefs) {
    const snap = await getDoc(item.ref);
    if (snap.exists()) {
      pushRow('cafes', item.id, snap.data() as Record<string, unknown>);
    }
  }
  onProgress?.(totalDocuments, 'cafes');

  // 2. Export all 7 root operational collections
  for (const colName of OPERATIONAL_COLLECTIONS) {
    onProgress?.(totalDocuments, colName);
    const snap = await getDocs(tenantColRef(db, colName));
    snap.forEach((docSnap) => {
      pushRow(colName, docSnap.id, docSnap.data() as Record<string, unknown>);
    });
    onProgress?.(totalDocuments, colName);
  }

  onProgress?.(totalDocuments, 'Complete');

  return {
    fileName: `brewos_db_backup_${formatBackupTimestamp(new Date())}.csv`,
    csvContent: rows.join('\r\n'),
    totalDocuments,
    collectionCounts,
  };
}

export function triggerCsvDownload(fileName: string, csvContent: string): void {
  if (typeof window === 'undefined') return;
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ============================================================================
// Atomic Chunked Wipe (Complete Wipe vs. Transactions Only)
// ============================================================================

export type DbWipeScope = 'COMPLETE' | 'TRANSACTIONS_ONLY';

export interface DbWipeResult {
  deletedDocuments: number;
  scope: DbWipeScope;
}

const BATCH_CHUNK_SIZE = 400;

export async function wipeSingleCafeDatabaseAtomic(
  scope: DbWipeScope,
  onProgress?: (deletedCount: number, totalFound: number, phase: string) => void
): Promise<DbWipeResult> {
  if (!IS_FIREBASE_LIVE) {
    if (isLocalStoreWiped()) {
      onProgress?.(0, 0, 'Already empty');
      return { deletedDocuments: 0, scope };
    }

    const store = readLocalStore();
    const txDocCount =
      store.bills.length +
      store.kots.length +
      store.serviceRequests.length +
      Object.keys(store.dailySummaries).length +
      Object.keys(store.customers).length +
      (store.expenses?.length || 0) +
      store.auditLogs.length +
      (store.stockLogs?.length || 0);

    if (scope === 'TRANSACTIONS_ONLY') {
      onProgress?.(0, txDocCount, 'Clearing transaction history...');
      writeLocalStore({
        ...store,
        bills: [],
        kots: [],
        serviceRequests: [],
        dailySummaries: {},
        customers: {},
        expenses: [],
        auditLogs: [],
        stockLogs: [],
        lastBillNumber: 1000,
        lastTakeawayToken: 100,
        takeawayTokenDate: '',
        invoiceFy: '',
        lastInvoiceNumber: 0,
      });
      onProgress?.(txDocCount, txDocCount, 'Complete');
      return { deletedDocuments: txDocCount, scope };
    }

    const totalCount = txDocCount + 4; // + default_cafe, default_cafe_private, default_cafe_counters, default_cafe_inventory
    onProgress?.(0, totalCount, 'Wiping local database...');
    markLocalStoreWiped();
    onProgress?.(totalCount, totalCount, 'Complete');
    return { deletedDocuments: totalCount, scope };
  }

  const db = getFirestoreDb();
  const refsToDelete: DocumentReference[] = [];

  // 1. Collect all operational collection documents
  for (const colName of OPERATIONAL_COLLECTIONS) {
    onProgress?.(0, refsToDelete.length, `Scanning ${colName}...`);
    const snap = await getDocs(tenantColRef(db, colName));
    snap.forEach((docSnap) => {
      refsToDelete.push(docSnap.ref);
    });
  }

  // 2. For COMPLETE wipe, also collect core cafe documents (including inventory)
  if (scope === 'COMPLETE') {
    onProgress?.(0, refsToDelete.length, 'Scanning cafe configuration...');
    const coreRefs = [
      tenantCafeDocRef(db),
      tenantPrivateDocRef(db),
      tenantCountersDocRef(db),
      tenantInventoryDocRef(db),
    ];
    for (const ref of coreRefs) {
      const snap = await getDoc(ref);
      if (snap.exists()) {
        refsToDelete.push(ref);
      }
    }
  }

  const totalFound = refsToDelete.length;
  let deletedCount = 0;

  // 3. Delete in chunked writeBatches (max 400 per batch, under Firestore's 500 limit)
  for (let i = 0; i < refsToDelete.length; i += BATCH_CHUNK_SIZE) {
    const chunk = refsToDelete.slice(i, i + BATCH_CHUNK_SIZE);
    const batch = writeBatch(db);
    chunk.forEach((ref) => batch.delete(ref));
    onProgress?.(
      deletedCount,
      totalFound,
      `Deleting batch ${Math.floor(i / BATCH_CHUNK_SIZE) + 1}...`
    );
    await batch.commit();
    deletedCount += chunk.length;
    onProgress?.(deletedCount, totalFound, 'Deleting documents...');
  }

  // 4. For TRANSACTIONS_ONLY, cleanly reset sequential counters so next order starts fresh
  if (scope === 'TRANSACTIONS_ONLY') {
    onProgress?.(deletedCount, totalFound, 'Resetting bill & invoice counters...');
    const resetBatch = writeBatch(db);
    resetBatch.set(tenantCountersDocRef(db), {
      lastBillNumber: 1000,
      lastTakeawayToken: 100,
      takeawayTokenDate: '',
      invoiceFy: '',
      lastInvoiceNumber: 0,
      updatedAt: Date.now(),
    });
    await resetBatch.commit();
  }

  onProgress?.(deletedCount, totalFound, 'Complete');
  return { deletedDocuments: deletedCount, scope };
}

// ============================================================================
// 1-Click Re-Seed Starter Cafe (After Complete Wipe)
// ============================================================================

export interface ReseedResult {
  cafeName: string;
  menuCount: number;
  tablesCount: number;
}

export async function reseedStarterCafeAtomic(): Promise<ReseedResult> {
  const now = Date.now();

  if (!IS_FIREBASE_LIVE) {
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.removeItem(LOCAL_WIPED_FLAG_KEY);
      } catch {
        // Ignore storage errors
      }
    }
    const seeded = createInitialLocalPreviewStore(CAFE_DOC_ID);
    writeLocalStore(seeded);
    return {
      cafeName: seeded.cafe.settings.cafeName,
      menuCount: seeded.cafe.menuItems.length,
      tablesCount: seeded.cafe.tables.length,
    };
  }

  const db = getFirestoreDb();
  const initialCafe = createInitialCafeDoc(CAFE_DOC_ID);
  // Keep public cafe doc strictly free of staff auth hashes / owner WhatsApp
  const cleanSettings = { ...initialCafe.settings };
  delete cleanSettings.staffAuth;
  delete cleanSettings.ownerWhatsappNumber;

  const publicCafeDoc = {
    ...initialCafe,
    settings: cleanSettings,
    updated_at: now,
  };

  const batch = writeBatch(db);
  batch.set(tenantCafeDocRef(db), publicCafeDoc);
  batch.set(tenantPrivateDocRef(db), {
    staffAuth: {
      authVersion: 1,
      updatedAt: now,
    },
    ownerWhatsappNumber: '',
    updated_at: now,
  });
  batch.set(tenantCountersDocRef(db), {
    lastBillNumber: 1000,
    lastTakeawayToken: 100,
    takeawayTokenDate: '',
    invoiceFy: '',
    lastInvoiceNumber: 0,
    updatedAt: now,
  });
  await batch.commit();

  return {
    cafeName: publicCafeDoc.settings.cafeName,
    menuCount: publicCafeDoc.menuItems.length,
    tablesCount: publicCafeDoc.tables.length,
  };
}

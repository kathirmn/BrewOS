import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  Auto86AlertEvent,
  Bill,
  CafeDoc,
  CafeInventoryDoc,
  CafePrivateDoc,
  DbTelemetry,
  KOT,
  PortalType,
  ServiceRequest,
  SyncHealthState,
} from '../types/brewos';
import {
  ensureGuestAnonymousAuth,
  IS_FIREBASE_LIVE,
  StaffAuthSnapshot,
  subscribeStaffAuthState,
} from '../services/auth';
import {
  getTelemetrySnapshot,
  migrateLegacyPrivateConfigIfNeeded,
  subscribeAuto86Alerts,
  subscribeBillById,
  subscribeCafeDoc,
  subscribeCafeInventoryDoc,
  subscribeCafePrivateDoc,
  subscribeKotsByBillId,
  subscribeOpenBills,
  subscribeOpenKots,
  subscribeTelemetry,
  subscribeUnresolvedServiceRequests,
} from '../services/db';
import { applyBrandAccentCssVars } from '../utils/brandTheme';

interface PortalDataContextValue {
  cafe: CafeDoc | null;
  cafeMissing: boolean;
  cafePrivate: CafePrivateDoc | null;
  cafePrivateLoaded: boolean;
  cafeInventory: CafeInventoryDoc | null;
  cafeInventoryLoaded: boolean;
  latestAuto86Alert: Auto86AlertEvent | null;
  dismissAuto86Alert: () => void;
  staffAuthState: StaffAuthSnapshot;
  guestUid: string | null;
  guestAuthReady: boolean;
  syncHealth: SyncHealthState;
  myBill: Bill | null;
  myKots: KOT[];
  openKots: KOT[];
  openBills: Bill[];
  pendingTakeawayBills: Bill[];
  serviceRequests: ServiceRequest[];
  telemetry: DbTelemetry;
  newKotPulse: { count: number; timestamp: number };
  newPendingTakeawayPulse: { count: number; timestamp: number };
  setMyBillId: (billId: string | null) => void;
  seedMyBill: (bill: Bill) => void;
  myBillId: string | null;
}

const PortalDataContext = createContext<PortalDataContextValue | null>(null);

interface PortalDataProviderProps {
  portal: PortalType;
  initialBillId?: string | null;
  children: React.ReactNode;
}

/**
 * Rule 4 — Zero useEffect Re-Subscription Loops:
 * Every onSnapshot subscription lives exclusively in this provider,
 * keyed ONLY on stable primitive dependencies (portal, myBillId, guestUid, staffAuthorized),
 * and always invokes every returned unsubscribe() during cleanup.
 */
export function PortalDataProvider({
  portal,
  initialBillId = null,
  children,
}: PortalDataProviderProps) {
  const [rawCafe, setRawCafe] = useState<CafeDoc | null>(null);
  const [cafeMissing, setCafeMissing] = useState<boolean>(false);
  const [cafePrivate, setCafePrivate] = useState<CafePrivateDoc | null>(null);
  const [cafePrivateLoaded, setCafePrivateLoaded] = useState<boolean>(false);
  const [cafeInventory, setCafeInventory] = useState<CafeInventoryDoc | null>(null);
  const [cafeInventoryLoaded, setCafeInventoryLoaded] = useState<boolean>(false);
  const [latestAuto86Alert, setLatestAuto86Alert] = useState<Auto86AlertEvent | null>(null);
  const [staffAuthState, setStaffAuthState] = useState<StaffAuthSnapshot>(() => ({
    ready: !IS_FIREBASE_LIVE,
    isLive: IS_FIREBASE_LIVE,
    isStaffAuthorized: !IS_FIREBASE_LIVE,
    isAnonymous: false,
    uid: IS_FIREBASE_LIVE ? null : 'local_preview_staff',
    email: IS_FIREBASE_LIVE ? null : 'local-preview@brewos.local',
  }));
  const [guestUid, setGuestUid] = useState<string | null>(
    IS_FIREBASE_LIVE ? null : 'local_guest_uid'
  );
  const [guestAuthReady, setGuestAuthReady] = useState<boolean>(
    !IS_FIREBASE_LIVE
  );
  const [online, setOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine
  );
  const [snapshotMeta, setSnapshotMeta] = useState<{
    fromCache: boolean;
    hasPendingWrites: boolean;
  }>({ fromCache: false, hasPendingWrites: false });

  const [myBillId, setMyBillId] = useState<string | null>(initialBillId);
  const [myBill, setMyBill] = useState<Bill | null>(null);
  const [myKots, setMyKots] = useState<KOT[]>([]);
  const [openKots, setOpenKots] = useState<KOT[]>([]);
  const [openBills, setOpenBills] = useState<Bill[]>([]);
  const [pendingTakeawayBills, setPendingTakeawayBills] = useState<Bill[]>([]);
  const [serviceRequests, setServiceRequests] = useState<ServiceRequest[]>([]);
  const [telemetry, setTelemetry] = useState<DbTelemetry>(() =>
    getTelemetrySnapshot()
  );
  const [newKotPulse, setNewKotPulse] = useState<{ count: number; timestamp: number }>({
    count: 0,
    timestamp: 0,
  });
  const [newPendingTakeawayPulse, setNewPendingTakeawayPulse] = useState<{
    count: number;
    timestamp: number;
  }>({
    count: 0,
    timestamp: 0,
  });

  const migratedLegacyRef = useRef(false);

  // Browser online/offline connectivity listener
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOnline = () => setOnline(true);
    const handleOffline = () => setOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Telemetry listener (purely in-memory, zero Firestore reads)
  useEffect(() => {
    const unsub = subscribeTelemetry(setTelemetry);
    return () => unsub();
  }, []);

  // Two-Tier Auth State Subscription
  useEffect(() => {
    if (!IS_FIREBASE_LIVE) {
      setStaffAuthState({
        ready: true,
        isLive: false,
        isStaffAuthorized: true,
        isAnonymous: false,
        uid: 'local_preview_staff',
        email: 'local-preview@brewos.local',
      });
      return;
    }
    const unsub = subscribeStaffAuthState(setStaffAuthState);
    return () => unsub();
  }, []);

  // Customer & Takeaway Portals: silently sign in anonymously
  useEffect(() => {
    if (portal !== 'customer') return;
    if (!IS_FIREBASE_LIVE) {
      setGuestUid('local_guest_uid');
      setGuestAuthReady(true);
      return;
    }
    let active = true;
    setGuestAuthReady(false);
    void ensureGuestAnonymousAuth()
      .then((uid) => {
        if (active) {
          setGuestUid(uid);
          setGuestAuthReady(true);
        }
      })
      .catch(() => {
        if (active) {
          setGuestAuthReady(true);
        }
      });
    return () => {
      active = false;
    };
  }, [portal]);

  // Single-Document Public Cafe Catalog & Settings listener (1 read across entire portal)
  useEffect(() => {
    const unsubCafe = subscribeCafeDoc(
      (doc) => {
        setCafeMissing(false);
        setRawCafe(doc);
      },
      (meta) => {
        setSnapshotMeta(meta);
      },
      () => {
        setRawCafe(null);
        setCafeMissing(true);
      }
    );
    return () => unsubCafe();
  }, []);

  // Apply White-Label Brand Accent CSS variables whenever brandAccentColor updates
  useEffect(() => {
    applyBrandAccentCssVars(rawCafe?.settings?.brandAccentColor);
  }, [rawCafe?.settings?.brandAccentColor]);

  // Isolated Staff-Only Private Doc — NEVER subscribed in Customer Portal
  const canReadPrivate =
    (portal === 'admin' || portal === 'order') &&
    staffAuthState.isStaffAuthorized &&
    !cafeMissing;

  useEffect(() => {
    if (!canReadPrivate) {
      setCafePrivate(null);
      setCafePrivateLoaded(false);
      setCafeInventory(null);
      setCafeInventoryLoaded(false);
      return;
    }
    const unsubPriv = subscribeCafePrivateDoc((priv) => {
      setCafePrivate(priv);
      setCafePrivateLoaded(true);
    });
    const unsubInv = subscribeCafeInventoryDoc((inv) => {
      setCafeInventory(inv);
      setCafeInventoryLoaded(true);
    });
    const unsubAuto86 = subscribeAuto86Alerts((ev) => {
      setLatestAuto86Alert(ev);
    });
    return () => {
      unsubPriv();
      unsubInv();
      unsubAuto86();
    };
  }, [canReadPrivate]);

  // Smooth one-time migration from legacy public doc -> private doc on first Admin open
  useEffect(() => {
    if (
      portal !== 'admin' ||
      !staffAuthState.isStaffAuthorized ||
      !rawCafe ||
      !cafePrivateLoaded ||
      migratedLegacyRef.current
    ) {
      return;
    }
    migratedLegacyRef.current = true;
    void migrateLegacyPrivateConfigIfNeeded(rawCafe, cafePrivate).catch((err) => {
      console.warn('[BrewOS] Legacy private config migration skipped:', err);
      migratedLegacyRef.current = false;
    });
  }, [portal, staffAuthState.isStaffAuthorized, rawCafe, cafePrivateLoaded, cafePrivate]);

  // Merge private staffAuth & ownerWhatsappNumber cleanly for staff portals ONLY
  const cafe = useMemo<CafeDoc | null>(() => {
    if (!rawCafe) return null;
    if (!canReadPrivate) return rawCafe;

    const mergedStaffAuth = cafePrivate?.staffAuth ?? rawCafe.settings.staffAuth;
    const mergedOwnerWa =
      cafePrivate?.ownerWhatsappNumber !== undefined
        ? cafePrivate.ownerWhatsappNumber
        : rawCafe.settings.ownerWhatsappNumber || '';

    return {
      ...rawCafe,
      settings: {
        ...rawCafe.settings,
        ...(mergedStaffAuth ? { staffAuth: mergedStaffAuth } : {}),
        ownerWhatsappNumber: mergedOwnerWa,
      },
    };
  }, [rawCafe, canReadPrivate, cafePrivate]);

  const isMyBillOpen = myBill?.status === 'OPEN';
  const staffAuthorized = staffAuthState.isStaffAuthorized;

  // Portal-Scoped Live Listeners (Strict Rule 2 & Rule 4)
  useEffect(() => {
    if (cafeMissing) return;
    const unsubs: Array<() => void> = [];

    if (portal === 'customer') {
      setOpenKots([]);
      setOpenBills([]);
      setPendingTakeawayBills([]);
      setServiceRequests([]);

      if (myBillId && (!IS_FIREBASE_LIVE || guestUid)) {
        unsubs.push(
          subscribeBillById(myBillId, (bill) => {
            setMyBill(bill);
          })
        );
      } else if (!myBillId) {
        setMyBill(null);
        setMyKots([]);
      }
    } else if (portal === 'order') {
      setMyBill(null);
      setMyKots([]);
      setOpenBills([]);
      setPendingTakeawayBills([]);
      setServiceRequests([]);

      if (staffAuthorized) {
        unsubs.push(
          subscribeOpenKots((kots, addedIds, isInitial) => {
            setOpenKots(kots);
            if (!isInitial && addedIds.length > 0) {
              setNewKotPulse({ count: addedIds.length, timestamp: Date.now() });
            }
          })
        );
      } else {
        setOpenKots([]);
      }
    } else if (portal === 'admin') {
      setMyBill(null);
      setMyKots([]);
      setOpenKots([]);

      if (staffAuthorized) {
        unsubs.push(
          subscribeOpenBills((bills, addedPendingIds, isInitial) => {
            setOpenBills(bills.filter((b) => b.status === 'OPEN'));
            setPendingTakeawayBills(
              bills.filter((b) => b.status === 'PENDING_APPROVAL')
            );
            if (!isInitial && addedPendingIds.length > 0) {
              setNewPendingTakeawayPulse({
                count: addedPendingIds.length,
                timestamp: Date.now(),
              });
            }
          })
        );
        unsubs.push(
          subscribeUnresolvedServiceRequests((reqs) => {
            setServiceRequests(reqs);
          })
        );
      } else {
        setOpenBills([]);
        setPendingTakeawayBills([]);
        setServiceRequests([]);
      }
    }

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [cafeMissing, portal, myBillId, guestUid, staffAuthorized]);

  // Quota Optimization + Firestore Rules: Customer KOT listener only runs while bill status is OPEN,
  // queried strictly by `where('guest_uid', '==', guestUid)` with client-side bill_id filtering.
  useEffect(() => {
    if (
      cafeMissing ||
      portal !== 'customer' ||
      !myBillId ||
      !isMyBillOpen ||
      (IS_FIREBASE_LIVE && !guestUid)
    ) {
      if (!isMyBillOpen && myBill?.status !== 'PAID') {
        setMyKots([]);
      }
      return;
    }
    const unsubKots = subscribeKotsByBillId(
      myBillId,
      (kots) => {
        setMyKots(kots);
      },
      guestUid
    );
    return () => {
      unsubKots();
    };
  }, [cafeMissing, portal, myBillId, isMyBillOpen, myBill?.status, guestUid]);

  const syncHealth = useMemo<SyncHealthState>(
    () => ({
      online,
      fromCache: snapshotMeta.fromCache,
      hasPendingWrites: snapshotMeta.hasPendingWrites,
    }),
    [online, snapshotMeta.fromCache, snapshotMeta.hasPendingWrites]
  );

  const seedMyBill = React.useCallback((bill: Bill) => {
    setMyBill(bill);
    setMyBillId(bill.bill_id);
  }, []);

  const dismissAuto86Alert = React.useCallback(() => {
    setLatestAuto86Alert(null);
  }, []);

  return (
    <PortalDataContext.Provider
      value={{
        cafe,
        cafeMissing,
        cafePrivate,
        cafePrivateLoaded,
        cafeInventory,
        cafeInventoryLoaded,
        latestAuto86Alert,
        dismissAuto86Alert,
        staffAuthState,
        guestUid,
        guestAuthReady,
        syncHealth,
        myBill,
        myKots,
        openKots,
        openBills,
        pendingTakeawayBills,
        serviceRequests,
        telemetry,
        newKotPulse,
        newPendingTakeawayPulse,
        setMyBillId,
        seedMyBill,
        myBillId,
      }}
    >
      {children}
    </PortalDataContext.Provider>
  );
}

export function usePortalData(): PortalDataContextValue {
  const ctx = useContext(PortalDataContext);
  if (!ctx) {
    throw new Error('usePortalData must be used inside PortalDataProvider');
  }
  return ctx;
}

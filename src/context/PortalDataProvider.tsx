import React, { createContext, useContext, useEffect, useState } from 'react';
import {
  Bill,
  CafeDoc,
  DbTelemetry,
  KOT,
  PortalType,
  ServiceRequest,
} from '../types/brewos';
import {
  getTelemetrySnapshot,
  subscribeBillById,
  subscribeCafeDoc,
  subscribeKotsByBillId,
  subscribeOpenBills,
  subscribeOpenKots,
  subscribeTelemetry,
  subscribeUnresolvedServiceRequests,
} from '../services/db';

interface PortalDataContextValue {
  cafe: CafeDoc | null;
  myBill: Bill | null;
  myKots: KOT[];
  openKots: KOT[];
  openBills: Bill[];
  serviceRequests: ServiceRequest[];
  telemetry: DbTelemetry;
  newKotPulse: { count: number; timestamp: number };
  setMyBillId: (billId: string | null) => void;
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
 * keyed ONLY on stable primitive dependencies [portal, myBillId],
 * and always invokes every returned unsubscribe() during cleanup.
 */
export function PortalDataProvider({
  portal,
  initialBillId = null,
  children,
}: PortalDataProviderProps) {
  const [cafe, setCafe] = useState<CafeDoc | null>(null);
  const [myBillId, setMyBillId] = useState<string | null>(initialBillId);
  const [myBill, setMyBill] = useState<Bill | null>(null);
  const [myKots, setMyKots] = useState<KOT[]>([]);
  const [openKots, setOpenKots] = useState<KOT[]>([]);
  const [openBills, setOpenBills] = useState<Bill[]>([]);
  const [serviceRequests, setServiceRequests] = useState<ServiceRequest[]>([]);
  const [telemetry, setTelemetry] = useState<DbTelemetry>(() =>
    getTelemetrySnapshot()
  );
  const [newKotPulse, setNewKotPulse] = useState<{ count: number; timestamp: number }>({
    count: 0,
    timestamp: 0,
  });

  // Telemetry listener (purely in-memory, zero Firestore reads)
  useEffect(() => {
    const unsub = subscribeTelemetry(setTelemetry);
    return () => unsub();
  }, []);

  // Single-Document Cafe Catalog & Settings listener (1 read across entire app)
  useEffect(() => {
    const unsubCafe = subscribeCafeDoc((doc) => {
      setCafe(doc);
    });
    return () => unsubCafe();
  }, []);

  const isMyBillPaid = myBill?.status === 'PAID';

  // Portal-Scoped Live Listeners (Strict Rule 2 & Rule 4)
  useEffect(() => {
    const unsubs: Array<() => void> = [];

    if (portal === 'customer') {
      // Clear non-customer state when switching portals
      setOpenKots([]);
      setOpenBills([]);
      setServiceRequests([]);

      if (myBillId) {
        unsubs.push(
          subscribeBillById(myBillId, (bill) => {
            setMyBill(bill);
          })
        );
      } else {
        setMyBill(null);
        setMyKots([]);
      }
    } else if (portal === 'order') {
      setMyBill(null);
      setMyKots([]);
      setOpenBills([]);
      setServiceRequests([]);

      unsubs.push(
        subscribeOpenKots((kots, addedIds, isInitial) => {
          setOpenKots(kots);
          // Only trigger chime pulse for genuinely new KOTs after initial load
          if (!isInitial && addedIds.length > 0) {
            setNewKotPulse({ count: addedIds.length, timestamp: Date.now() });
          }
        })
      );
    } else if (portal === 'admin') {
      setMyBill(null);
      setMyKots([]);
      setOpenKots([]);

      unsubs.push(
        subscribeOpenBills((bills) => {
          setOpenBills(bills);
        })
      );
      unsubs.push(
        subscribeUnresolvedServiceRequests((reqs) => {
          setServiceRequests(reqs);
        })
      );
    }

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [portal, myBillId]);

  // Quota Optimization: Customer KOT listener unsubscribes automatically once bill is PAID
  useEffect(() => {
    if (portal !== 'customer' || !myBillId || isMyBillPaid) {
      return;
    }
    const unsubKots = subscribeKotsByBillId(myBillId, (kots) => {
      setMyKots(kots);
    });
    return () => {
      unsubKots();
    };
  }, [portal, myBillId, isMyBillPaid]);

  return (
    <PortalDataContext.Provider
      value={{
        cafe,
        myBill,
        myKots,
        openKots,
        openBills,
        serviceRequests,
        telemetry,
        newKotPulse,
        setMyBillId,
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

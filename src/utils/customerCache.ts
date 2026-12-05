import { CartItem } from '../types/brewos';

const GUEST_PROFILE_KEY = 'brewos_guest_profile';
const LEGACY_CUSTOMER_PROFILE_KEY = 'brewos_customer_profile_v1';
const ALT_DEFAULT_GUEST_PROFILE_KEY = 'brewos_default_cafe_guest_profile';
const ACTIVE_TAKEAWAY_BILL_KEY = 'brewos_active_takeaway_bill';
const ALT_DEFAULT_TAKEAWAY_BILL_KEY = 'brewos_default_cafe_active_takeaway_bill';

export interface CachedCustomerProfile {
  name: string;
  phone: string;
  verifiedPin?: string;
  verifiedPinDate?: string;
  updatedAt: number;
}

export function getTodayDateStamp(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getCachedCustomerProfile(): CachedCustomerProfile | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw =
      window.localStorage.getItem(GUEST_PROFILE_KEY) ||
      window.localStorage.getItem(ALT_DEFAULT_GUEST_PROFILE_KEY) ||
      window.localStorage.getItem(LEGACY_CUSTOMER_PROFILE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedCustomerProfile>;
    if (
      typeof parsed.name === 'string' &&
      parsed.name.trim().length >= 2 &&
      typeof parsed.phone === 'string' &&
      parsed.phone.replace(/\D/g, '').length === 10
    ) {
      return {
        name: parsed.name.trim(),
        phone: parsed.phone.replace(/\D/g, ''),
        verifiedPin: parsed.verifiedPin,
        verifiedPinDate: parsed.verifiedPinDate,
        updatedAt: parsed.updatedAt || Date.now(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveCachedCustomerProfile(
  profile: Omit<CachedCustomerProfile, 'updatedAt'>
): void {
  if (typeof window === 'undefined') return;
  try {
    const payload: CachedCustomerProfile = {
      name: profile.name.trim(),
      phone: profile.phone.replace(/\D/g, ''),
      verifiedPin: profile.verifiedPin,
      verifiedPinDate: profile.verifiedPinDate,
      updatedAt: Date.now(),
    };
    window.localStorage.setItem(GUEST_PROFILE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-mode errors gracefully
  }
}

export function clearCachedCustomerProfile(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(GUEST_PROFILE_KEY);
    window.localStorage.removeItem(ALT_DEFAULT_GUEST_PROFILE_KEY);
    window.localStorage.removeItem(LEGACY_CUSTOMER_PROFILE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function getActiveTakeawayBillId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return (
      window.localStorage.getItem(ACTIVE_TAKEAWAY_BILL_KEY) ||
      window.localStorage.getItem(ALT_DEFAULT_TAKEAWAY_BILL_KEY)
    );
  } catch {
    return null;
  }
}

export function setActiveTakeawayBillId(billId: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (billId) {
      window.localStorage.setItem(ACTIVE_TAKEAWAY_BILL_KEY, billId);
    } else {
      window.localStorage.removeItem(ACTIVE_TAKEAWAY_BILL_KEY);
      window.localStorage.removeItem(ALT_DEFAULT_TAKEAWAY_BILL_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export function getCachedCart(tableId: string): CartItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw =
      window.localStorage.getItem(`brewos_cart_${tableId}`) ||
      window.localStorage.getItem(`brewos_default_cafe_cart_${tableId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CartItem[]) : [];
  } catch {
    return [];
  }
}

export function saveCachedCart(tableId: string, cart: CartItem[]): void {
  if (typeof window === 'undefined') return;
  try {
    const key = `brewos_cart_${tableId}`;
    if (cart.length === 0) {
      window.localStorage.removeItem(key);
      window.localStorage.removeItem(`brewos_default_cafe_cart_${tableId}`);
    } else {
      window.localStorage.setItem(key, JSON.stringify(cart));
    }
  } catch {
    // Ignore storage errors
  }
}

export function clearCachedCart(tableId: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(`brewos_cart_${tableId}`);
    window.localStorage.removeItem(`brewos_default_cafe_cart_${tableId}`);
  } catch {
    // Ignore storage errors
  }
}

/**
 * Clears all BrewOS cached guest/session keys from localStorage (used during full Local Preview wipe).
 */
export function clearAllBrewOsBrowserCaches(): void {
  if (typeof window === 'undefined') return;
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (
        k &&
        k.startsWith('brewos_') &&
        k !== 'brewos_local_wiped_v1'
      ) {
        toRemove.push(k);
      }
    }
    toRemove.forEach((k) => window.localStorage.removeItem(k));
  } catch {
    // Ignore storage errors
  }
}

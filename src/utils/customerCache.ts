import { CartItem } from '../types/brewos';

const CUSTOMER_PROFILE_KEY = 'brewos_customer_profile_v1';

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
    const raw = window.localStorage.getItem(CUSTOMER_PROFILE_KEY);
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
    window.localStorage.setItem(CUSTOMER_PROFILE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-mode errors gracefully
  }
}

export function clearCachedCustomerProfile(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(CUSTOMER_PROFILE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function getCachedCart(tableId: string): CartItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(`brewos_cart_${tableId}`);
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
    if (cart.length === 0) {
      window.localStorage.removeItem(`brewos_cart_${tableId}`);
    } else {
      window.localStorage.setItem(`brewos_cart_${tableId}`, JSON.stringify(cart));
    }
  } catch {
    // Ignore storage errors
  }
}

export function clearCachedCart(tableId: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(`brewos_cart_${tableId}`);
  } catch {
    // Ignore storage errors
  }
}

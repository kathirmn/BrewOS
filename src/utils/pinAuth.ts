import { CafeSettings, StaffRole } from '../types/brewos';

const PIN_SALT = 'brewos_pin_v1:';
const STORAGE_KEYS: Record<'admin' | 'order', string> = {
  admin: 'brewos_device_auth_admin_v1',
  order: 'brewos_device_auth_order_v1',
};
const ALT_STORAGE_KEYS: Record<'admin' | 'order', string> = {
  admin: 'brewos_default_cafe_device_auth_admin_v1',
  order: 'brewos_default_cafe_device_auth_order_v1',
};

// Initial fallback PINs used strictly before the Owner customizes staffAuth in Settings.
// Never display or hint these on any lock screen.
const DEFAULT_INITIAL_PINS: Record<StaffRole, string> = {
  OWNER: '1234',
  CASHIER: '2222',
  ORDER: '3333',
};

export interface RememberedDeviceSession {
  role: StaffRole;
  pinHash: string;
  authVersion: number;
}

export function isValidRolePin(pin: string): boolean {
  return /^\d{4,6}$/.test(pin.trim());
}

/**
 * Pure-JS SHA-256 fallback used only when Web Crypto `crypto.subtle` is unavailable
 * (e.g., plain HTTP on a local LAN cafe tablet IP). Matches Web Crypto SHA-256 hex bit-for-bit.
 */
function sha256FallbackHex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);

  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }

  return Array.from(H)
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

const hashMemo = new Map<string, string>();

export async function hashPin(pin: string): Promise<string> {
  const clean = pin.trim();
  const cached = hashMemo.get(clean);
  if (cached) return cached;

  const salted = `${PIN_SALT}${clean}`;
  let hex: string;
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const data = new TextEncoder().encode(salted);
      const digest = await crypto.subtle.digest('SHA-256', data);
      hex = Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } else {
      hex = sha256FallbackHex(salted);
    }
  } catch {
    hex = sha256FallbackHex(salted);
  }

  hashMemo.set(clean, hex);
  return hex;
}

export interface EffectiveRoleHashes {
  ownerHash: string;
  cashierHash: string;
  orderHash: string;
  authVersion: number;
  usingDefaultOwner: boolean;
  usingDefaultCashier: boolean;
  usingDefaultOrder: boolean;
}

export async function resolveEffectiveRoleHashes(
  settings?: CafeSettings | null
): Promise<EffectiveRoleHashes> {
  const auth = settings?.staffAuth;
  const authVersion = Math.max(1, Number(auth?.authVersion) || 1);

  const [defaultOwnerHash, defaultCashierHash, defaultOrderHash] = await Promise.all([
    hashPin(DEFAULT_INITIAL_PINS.OWNER),
    hashPin(DEFAULT_INITIAL_PINS.CASHIER),
    hashPin(DEFAULT_INITIAL_PINS.ORDER),
  ]);

  let ownerHash = auth?.ownerPinHash?.trim() || '';
  if (!ownerHash) {
    const legacyOwner = settings?.ownerPin?.trim() || '';
    ownerHash = isValidRolePin(legacyOwner)
      ? await hashPin(legacyOwner)
      : defaultOwnerHash;
  }

  let cashierHash = auth?.cashierPinHash?.trim() || '';
  if (!cashierHash) {
    const legacyCashier = settings?.cashierPin?.trim() || '';
    cashierHash = isValidRolePin(legacyCashier)
      ? await hashPin(legacyCashier)
      : defaultCashierHash;
  }

  let orderHash = auth?.orderPinHash?.trim() || '';
  if (!orderHash) {
    orderHash = defaultOrderHash;
  }

  return {
    ownerHash,
    cashierHash,
    orderHash,
    authVersion,
    usingDefaultOwner: ownerHash === defaultOwnerHash,
    usingDefaultCashier: cashierHash === defaultCashierHash,
    usingDefaultOrder: orderHash === defaultOrderHash,
  };
}

export async function verifyAdminPortalPin(
  pin: string,
  settings?: CafeSettings | null
): Promise<{
  matched: boolean;
  role: 'OWNER' | 'CASHIER' | null;
  pinHash: string;
  authVersion: number;
}> {
  if (!isValidRolePin(pin)) {
    return { matched: false, role: null, pinHash: '', authVersion: 1 };
  }
  const [candidate, eff] = await Promise.all([
    hashPin(pin),
    resolveEffectiveRoleHashes(settings),
  ]);

  if (candidate === eff.ownerHash) {
    return { matched: true, role: 'OWNER', pinHash: candidate, authVersion: eff.authVersion };
  }
  if (candidate === eff.cashierHash) {
    return { matched: true, role: 'CASHIER', pinHash: candidate, authVersion: eff.authVersion };
  }
  return { matched: false, role: null, pinHash: '', authVersion: eff.authVersion };
}

export async function verifyOwnerOnlyPin(
  pin: string,
  settings?: CafeSettings | null
): Promise<{ matched: boolean; pinHash: string; authVersion: number }> {
  if (!isValidRolePin(pin)) {
    return { matched: false, pinHash: '', authVersion: 1 };
  }
  const [candidate, eff] = await Promise.all([
    hashPin(pin),
    resolveEffectiveRoleHashes(settings),
  ]);
  return {
    matched: candidate === eff.ownerHash,
    pinHash: candidate === eff.ownerHash ? candidate : '',
    authVersion: eff.authVersion,
  };
}

export async function verifyOrderPortalPin(
  pin: string,
  settings?: CafeSettings | null
): Promise<{
  matched: boolean;
  role: 'ORDER' | 'OWNER' | null;
  pinHash: string;
  authVersion: number;
}> {
  if (!isValidRolePin(pin)) {
    return { matched: false, role: null, pinHash: '', authVersion: 1 };
  }
  const [candidate, eff] = await Promise.all([
    hashPin(pin),
    resolveEffectiveRoleHashes(settings),
  ]);

  if (candidate === eff.orderHash) {
    return { matched: true, role: 'ORDER', pinHash: candidate, authVersion: eff.authVersion };
  }
  if (candidate === eff.ownerHash) {
    return { matched: true, role: 'OWNER', pinHash: candidate, authVersion: eff.authVersion };
  }
  return { matched: false, role: null, pinHash: '', authVersion: eff.authVersion };
}

export function getRememberedDeviceSession(
  portal: 'admin' | 'order'
): RememberedDeviceSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw =
      window.localStorage.getItem(STORAGE_KEYS[portal]) ||
      window.localStorage.getItem(ALT_STORAGE_KEYS[portal]);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RememberedDeviceSession>;
    if (
      (parsed.role === 'OWNER' || parsed.role === 'CASHIER' || parsed.role === 'ORDER') &&
      typeof parsed.pinHash === 'string' &&
      parsed.pinHash.length >= 32 &&
      typeof parsed.authVersion === 'number'
    ) {
      return {
        role: parsed.role,
        pinHash: parsed.pinHash,
        authVersion: parsed.authVersion,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveRememberedDeviceSession(
  portal: 'admin' | 'order',
  session: RememberedDeviceSession
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEYS[portal], JSON.stringify(session));
  } catch {
    // Ignore storage errors
  }
}

export function clearRememberedDeviceSession(portal: 'admin' | 'order'): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(STORAGE_KEYS[portal]);
    window.localStorage.removeItem(ALT_STORAGE_KEYS[portal]);
  } catch {
    // Ignore storage errors
  }
}

/**
 * Zero-read instant revocation check: validates local remembered token against
 * the current live `cafe.settings.staffAuth` hash and authVersion.
 */
export async function validateRememberedDeviceSession(
  portal: 'admin' | 'order',
  settings?: CafeSettings | null
): Promise<{ valid: boolean; role: StaffRole | null }> {
  const saved = getRememberedDeviceSession(portal);
  if (!saved || !settings) return { valid: false, role: null };

  const eff = await resolveEffectiveRoleHashes(settings);
  if (saved.authVersion !== eff.authVersion) {
    clearRememberedDeviceSession(portal);
    return { valid: false, role: null };
  }

  if (portal === 'admin') {
    if (saved.role === 'OWNER' && saved.pinHash === eff.ownerHash) {
      return { valid: true, role: 'OWNER' };
    }
    if (saved.role === 'CASHIER' && saved.pinHash === eff.cashierHash) {
      return { valid: true, role: 'CASHIER' };
    }
  } else {
    if (saved.role === 'ORDER' && saved.pinHash === eff.orderHash) {
      return { valid: true, role: 'ORDER' };
    }
    if (saved.role === 'OWNER' && saved.pinHash === eff.ownerHash) {
      return { valid: true, role: 'OWNER' };
    }
  }

  clearRememberedDeviceSession(portal);
  return { valid: false, role: null };
}

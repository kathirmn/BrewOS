import { CafeSettings } from '../types/brewos';

export interface UpiPaymentUriParams {
  upiId: string;
  payeeName: string;
  amount: number;
  billId: string;
}

/**
 * Validates that a non-empty UPI ID includes `@` with non-empty handle and provider parts.
 */
export function isValidUpiId(upiId?: string | null): boolean {
  if (!upiId) return false;
  const trimmed = upiId.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  const parts = trimmed.split('@');
  return parts.length === 2 && parts[0].length > 0 && parts[1].length > 0;
}

/**
 * Resolves the effective merchant payee name, defaulting to Cafe Name when blank.
 */
export function getEffectiveUpiPayeeName(settings: Pick<CafeSettings, 'cafeName' | 'upiPayeeName'>): string {
  const custom = settings.upiPayeeName?.trim();
  if (custom) return custom;
  return settings.cafeName?.trim() || 'BrewOS Cafe';
}

/**
 * Generates a standard NPCI UPI deep-link URI for zero-fee payments.
 */
export function buildUpiPaymentUri({
  upiId,
  payeeName,
  amount,
  billId,
}: UpiPaymentUriParams): string {
  const safeAmount = Math.max(0, Number.isFinite(amount) ? amount : 0);
  const cleanUpiId = upiId.trim();
  const cleanPayee = payeeName.trim() || 'BrewOS Cafe';
  const note = `Bill ${billId}`;
  return `upi://pay?pa=${encodeURIComponent(cleanUpiId)}&pn=${encodeURIComponent(
    cleanPayee
  )}&am=${safeAmount.toFixed(2)}&cu=INR&tn=${encodeURIComponent(note)}`;
}

/**
 * Renders a crisp high-contrast PNG data URL QR code for a UPI payment URI using the local `qrcode` package.
 */
export async function generateUpiQrDataUrl(upiUri: string, width = 220): Promise<string> {
  const mod = await import('qrcode');
  const qr = (mod as unknown as { default?: typeof mod }).default ?? mod;
  return qr.toDataURL(upiUri, {
    width,
    margin: 2,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#1C1613',
      light: '#FFFFFF',
    },
  });
}

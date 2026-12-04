import {
  Bill,
  BillItem,
  BillSource,
  CafeSettings,
  CanonicalPaymentMethod,
  DailySummaryDoc,
  DiscountType,
  OrderType,
  PaymentMethod,
  PaymentSplits,
  PickupTimeOption,
  Station,
  TaxMode,
} from '../types/brewos';
import {
  calculateGstTotals,
  formatHalfGstRate,
  getBillTaxableValue,
  getInclusiveTaxBannerText,
  resolveBillTaxConfig,
  TaxConfig,
} from './taxMath';

export const PICKUP_TIME_OPTIONS: PickupTimeOption[] = [
  'ASAP (~15m)',
  'In 30 mins',
  'In 45 mins',
];

export function sanitizeHttpUrl(raw?: string | null): string | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return null;
}

export function sanitizeTelHref(raw?: string | null): string | null {
  const cleaned = (raw || '').replace(/[^\d+]/g, '');
  const digits = cleaned.replace(/\D/g, '');
  if (digits.length < 7) return null;
  return `tel:${cleaned}`;
}

export function formatINR(amount: number): string {
  const rounded = Math.round((amount + Number.EPSILON) * 100) / 100;
  return `₹${rounded.toLocaleString('en-IN', {
    minimumFractionDigits: rounded % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

export function roundMoney(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

/**
 * Returns the device's local calendar date string (YYYY-MM-DD) using en-CA locale,
 * avoiding UTC shifts at IST midnight.
 */
export function getLocalDateKey(timestamp?: number): string {
  const d = timestamp !== undefined ? new Date(timestamp) : new Date();
  return d.toLocaleDateString('en-CA');
}

/**
 * Returns humanized sequential bill number (e.g., "#1001") when present,
 * or gracefully shortens legacy random IDs for full backward compatibility.
 */
export function formatBillNumber(
  record?: { display_number?: string; bill_id?: string } | null
): string {
  if (!record) return '#—';
  const dn = record.display_number?.trim();
  if (dn) return dn.startsWith('#') ? dn : `#${dn}`;
  const raw = (record.bill_id || '').trim();
  if (!raw) return '#—';
  const numericMatch = raw.match(/^BOS-(\d{3,6})$/i);
  if (numericMatch) return `#${numericMatch[1]}`;
  const demoMatch = raw.match(/^BOS-DEMO-(.+)$/i);
  if (demoMatch) return `#${demoMatch[1]}`;
  const parts = raw.split('-').filter(Boolean);
  const tail = parts[parts.length - 1] || raw;
  return `#${tail.slice(-6).toUpperCase()}`;
}

/**
 * Returns the formal FY GST invoice number (e.g., "INV/26-27/0001") on settled Stage 2 bills,
 * falling back cleanly to the sequential bill number ("#1001") on open or pre-Stage-2 bills.
 */
export function formatPrimaryInvoiceNumber(
  record?: { invoice_number?: string; display_number?: string; bill_id?: string } | null
): string {
  const inv = record?.invoice_number?.trim();
  if (inv) return inv;
  return formatBillNumber(record);
}

/**
 * Computes calm prep-time estimate in whole minutes (clamped 3..45 mins) per station.
 * Uses today's live average when >= 3 KOTs completed today; otherwise falls back to CafeSettings defaults.
 */
export function getStationPrepEstimateMins(
  station: Station,
  todaySummary: DailySummaryDoc | null | undefined,
  settings?: Pick<CafeSettings, 'defaultBaristaPrepMins' | 'defaultKitchenPrepMins'> | null
): number {
  const fallback =
    station === 'BARISTA'
      ? Number(settings?.defaultBaristaPrepMins) || 6
      : Number(settings?.defaultKitchenPrepMins) || 12;

  const stats = todaySummary?.kotStats;
  let rawMins = fallback;
  if (station === 'BARISTA' && stats && stats.baristaCount >= 3 && stats.baristaTotalMs > 0) {
    rawMins = stats.baristaTotalMs / stats.baristaCount / 60000;
  } else if (station === 'KITCHEN' && stats && stats.kitchenCount >= 3 && stats.kitchenTotalMs > 0) {
    rawMins = stats.kitchenTotalMs / stats.kitchenCount / 60000;
  }

  return Math.max(3, Math.min(45, Math.round(rawMins)));
}

/** Extracts 1-2 uppercase letters for the warm hospitality monogram crest fallback. */
export function getCafeInitials(cafeName?: string): string {
  const words = (cafeName || 'BrewOS')
    .trim()
    .split(/\s+/)
    .filter((w) => /[a-zA-Z0-9]/.test(w));
  if (words.length === 0) return 'BO';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}

/**
 * Determines whether a bill or KOT is a Takeaway/Parcel order (backward-compatible).
 */
export function isTakeawayOrder(
  record?: { order_type?: OrderType; table_id?: string; source?: BillSource } | null
): boolean {
  if (!record) return false;
  if (record.source === 'ONLINE_TAKEAWAY') return true;
  if (record.order_type === 'TAKEAWAY') return true;
  if (record.order_type === 'DINE_IN') return false;
  return (record.table_id || '').toLowerCase() === 'takeaway';
}

export function isOnlineTakeawayOrder(
  record?: { source?: BillSource } | null
): boolean {
  return record?.source === 'ONLINE_TAKEAWAY';
}

export function formatShortPickupBadge(label?: string | null): string {
  if (!label) return 'ASAP';
  if (label.toLowerCase().includes('30')) return '30m';
  if (label.toLowerCase().includes('45')) return '45m';
  return 'ASAP';
}

/**
 * Calculates parcel packaging charges based on cafe settings and active item quantities.
 */
export function calculateParcelCharge(
  items: Array<{ quantity: number; voided?: boolean }>,
  orderType: OrderType,
  settings?: Pick<CafeSettings, 'parcelChargeMode' | 'parcelChargeAmount'> | null,
  waived = false
): number {
  if (orderType !== 'TAKEAWAY' || waived) return 0;
  const mode = settings?.parcelChargeMode ?? 'PER_ITEM';
  const unitCharge = Math.max(0, Number(settings?.parcelChargeAmount ?? 15) || 0);
  if (mode === 'NONE' || unitCharge <= 0) return 0;

  const activeQty = items
    .filter((i) => !i.voided)
    .reduce((sum, i) => sum + Math.max(0, i.quantity), 0);

  if (activeQty <= 0) return 0;
  if (mode === 'FLAT') return roundMoney(unitCharge);
  return roundMoney(activeQty * unitCharge);
}

/**
 * Normalizes both legacy uppercase payment methods ('CASH', 'CARD', 'SPLIT')
 * and canonical methods ('UPI', 'Cash', 'Card', 'Split') into a consistent label.
 */
export function normalizePaymentMethod(
  method?: PaymentMethod | string | null
): CanonicalPaymentMethod | null {
  if (!method) return null;
  const upper = String(method).trim().toUpperCase();
  if (upper === 'UPI') return 'UPI';
  if (upper === 'CASH') return 'Cash';
  if (upper === 'CARD') return 'Card';
  if (upper === 'SPLIT') return 'Split';
  return null;
}

/**
 * Attributes a settled bill's total across Cash, UPI, and Card accurately.
 * Supports both new Split Payment bills (`payment_splits`) and legacy single-method bills.
 */
export function getNormalizedBillSplits(
  bill: Pick<Bill, 'payment_method' | 'payment_splits' | 'total'>
): PaymentSplits {
  const splits = bill.payment_splits;
  if (
    splits &&
    typeof splits.cash === 'number' &&
    typeof splits.upi === 'number' &&
    typeof splits.card === 'number' &&
    (splits.cash > 0 || splits.upi > 0 || splits.card > 0)
  ) {
    return {
      cash: roundMoney(Math.max(0, splits.cash)),
      upi: roundMoney(Math.max(0, splits.upi)),
      card: roundMoney(Math.max(0, splits.card)),
    };
  }

  const normalized = normalizePaymentMethod(bill.payment_method);
  const total = roundMoney(Math.max(0, bill.total || 0));
  if (normalized === 'UPI') return { cash: 0, upi: total, card: 0 };
  if (normalized === 'Cash') return { cash: total, upi: 0, card: 0 };
  if (normalized === 'Card') return { cash: 0, upi: 0, card: total };
  return { cash: 0, upi: 0, card: 0 };
}

/**
 * Formats a concise split breakdown string for Archive rows or Receipts.
 * Example (receipt): "Cash ₹500.00 + UPI ₹340.00"
 * Example (compact): "Cash ₹500 · UPI ₹340"
 */
export function formatSplitBreakdown(
  splits?: PaymentSplits | null,
  style: 'receipt' | 'compact' | 'ascii' = 'compact'
): string {
  if (!splits) return '';
  const rawEntries: Array<[string, number]> = [
    ['Cash', roundMoney(splits.cash || 0)],
    ['UPI', roundMoney(splits.upi || 0)],
    ['Card', roundMoney(splits.card || 0)],
  ];
  const entries = rawEntries.filter(([, amt]) => amt > 0);

  if (entries.length === 0) return '';

  if (style === 'ascii') {
    return entries.map(([label, amt]) => `${label} Rs.${amt.toFixed(2)}`).join(' + ');
  }
  if (style === 'receipt') {
    return entries.map(([label, amt]) => `${label} ₹${amt.toFixed(2)}`).join(' + ');
  }
  return entries.map(([label, amt]) => `${label} ${formatINR(amt)}`).join(' · ');
}

export function formatPaymentLabel(
  bill: Pick<Bill, 'payment_method' | 'payment_splits'>,
  style: 'receipt' | 'compact' | 'ascii' = 'receipt'
): string {
  const normalized = normalizePaymentMethod(bill.payment_method);
  if (!normalized) return '';
  if (normalized === 'Split') {
    const breakdown = formatSplitBreakdown(bill.payment_splits, style);
    return breakdown ? `Split (${breakdown})` : 'Split';
  }
  return normalized;
}

export function computeBillTotals(
  items: BillItem[],
  discountType: DiscountType,
  discountValue: number,
  parcelCharge = 0,
  taxConfig?: Partial<TaxConfig> | null
): {
  subtotal: number;
  parcel_charge: number;
  discount_amount: number;
  tax_mode: TaxMode;
  gst_rate_percent: number;
  taxable_value: number;
  cgst_amount: number;
  sgst_amount: number;
  total: number;
} {
  const result = calculateGstTotals(
    items,
    discountType,
    discountValue,
    parcelCharge,
    taxConfig
  );
  return {
    subtotal: result.subtotal,
    parcel_charge: result.parcel_charge,
    discount_amount: result.discount_amount,
    tax_mode: result.tax_mode,
    gst_rate_percent: result.gst_rate_percent,
    taxable_value: result.taxable_value,
    cgst_amount: result.cgst_amount,
    sgst_amount: result.sgst_amount,
    total: result.total,
  };
}

export function buildThermalReceiptText(bill: Bill, settings: CafeSettings): string {
  const width = settings.receiptWidth === '80mm' ? 42 : 32;
  const divider = '-'.repeat(width);
  const eqDivider = '='.repeat(width);

  const center = (text: string) => {
    const trimmed = text.slice(0, width);
    const pad = Math.max(0, Math.floor((width - trimmed.length) / 2));
    return ' '.repeat(pad) + trimmed;
  };

  const row = (left: string, right: string) => {
    const maxLeft = Math.max(4, width - right.length - 1);
    const l = left.length > maxLeft ? left.slice(0, maxLeft - 1) + '.' : left;
    const spaces = Math.max(1, width - l.length - right.length);
    return l + ' '.repeat(spaces) + right;
  };

  const dateStr = new Date(bill.paid_at || bill.created_at).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const takeaway = isTakeawayOrder(bill);
  const parcelLabel = `PARCEL ${bill.token_number || ''}`.trim();
  const tokenLabel = bill.token_number ? `${parcelLabel} (TAKEAWAY)` : 'PARCEL TAKEAWAY';
  const normalizedMode = normalizePaymentMethod(bill.payment_method);
  const paymentSummaryAscii = formatPaymentLabel(bill, 'ascii');
  const parcelCharge = roundMoney(Math.max(0, bill.parcel_charge || 0));
  const taxCfg = resolveBillTaxConfig(bill, settings);
  const halfRateLabel = formatHalfGstRate(taxCfg.gstRatePercent);
  const taxableVal = getBillTaxableValue(bill);
  const inclusiveNote = getInclusiveTaxBannerText(taxCfg);
  const primaryRef = formatPrimaryInvoiceNumber(bill);

  const lines: string[] = [
    center(settings.cafeName.toUpperCase()),
    center(settings.address),
    taxCfg.taxMode !== 'NONE' && settings.gstin ? center(`GSTIN: ${settings.gstin}`) : '',
    eqDivider,
    takeaway ? center(tokenLabel) : '',
    takeaway ? divider : '',
    bill.invoice_number ? row('Invoice:', bill.invoice_number) : '',
    row(
      bill.invoice_number ? `Order: ${formatBillNumber(bill)}` : `Bill: ${primaryRef}`,
      takeaway ? parcelLabel : `Table: ${bill.table_id}`
    ),
    row(`Guest: ${bill.customer_name}`, normalizedMode || bill.status),
    `Date: ${dateStr}`,
    divider,
  ].filter(Boolean);

  const activeItems = bill.items.filter((i) => !i.voided);
  for (const item of activeItems) {
    const lineTotal = roundMoney(item.unit_price * item.quantity);
    const exemptTag = item.taxExempt && taxCfg.taxMode !== 'NONE' ? ' (0%)' : '';
    lines.push(row(`${item.quantity}x ${item.name}${exemptTag}`, `Rs.${lineTotal.toFixed(2)}`));
    if (item.modifiers.length > 0) {
      lines.push(`   (${item.modifiers.map((m) => m.optionLabel).join(', ')})`);
    }
  }

  lines.push(divider);
  lines.push(row('Subtotal', `Rs.${bill.subtotal.toFixed(2)}`));
  if (parcelCharge > 0) {
    lines.push(row('Parcel Charge', `Rs.${parcelCharge.toFixed(2)}`));
  }
  if (bill.discount_amount > 0) {
    lines.push(row('Discount', `-Rs.${bill.discount_amount.toFixed(2)}`));
  }
  if (taxCfg.taxMode === 'INCLUSIVE') {
    lines.push(row('Taxable Value', `Rs.${taxableVal.toFixed(2)}`));
    lines.push(row(`CGST (${halfRateLabel})`, `Rs.${bill.cgst_amount.toFixed(2)}`));
    lines.push(row(`SGST (${halfRateLabel})`, `Rs.${bill.sgst_amount.toFixed(2)}`));
  } else if (taxCfg.taxMode === 'EXCLUSIVE') {
    lines.push(row(`CGST (${halfRateLabel})`, `Rs.${bill.cgst_amount.toFixed(2)}`));
    lines.push(row(`SGST (${halfRateLabel})`, `Rs.${bill.sgst_amount.toFixed(2)}`));
  }
  lines.push(eqDivider);
  lines.push(row('GRAND TOTAL', `Rs.${bill.total.toFixed(2)}`));
  if (inclusiveNote) {
    lines.push(center(inclusiveNote));
  }
  if (paymentSummaryAscii) {
    lines.push(`Payment: ${paymentSummaryAscii}`);
  }
  lines.push(eqDivider);
  lines.push(center('Thank you for dining with us!'));
  lines.push(center('Powered by BrewOS'));
  lines.push('\n\n');

  return lines.join('\n');
}

export function buildRawBTIntentUrl(bill: Bill, settings: CafeSettings): string {
  const receiptText = buildThermalReceiptText(bill, settings);
  const bytes = new TextEncoder().encode(receiptText);
  let binary = '';
  bytes.forEach((b) => {
    binary += String.fromCharCode(b);
  });
  const base64 = btoa(binary);
  return `rawbt:base64,${base64}`;
}

export function buildWhatsAppBillUrl(bill: Bill, settings: CafeSettings): string {
  const activeItems = bill.items.filter((i) => !i.voided);
  const taxCfg = resolveBillTaxConfig(bill, settings);
  const halfRateLabel = formatHalfGstRate(taxCfg.gstRatePercent);
  const taxableVal = getBillTaxableValue(bill);
  const inclusiveNote = getInclusiveTaxBannerText(taxCfg);

  const itemLines = activeItems
    .map((item) => {
      const mods =
        item.modifiers.length > 0
          ? ` _(${item.modifiers.map((m) => m.optionLabel).join(', ')})_`
          : '';
      const exemptTag = item.taxExempt && taxCfg.taxMode !== 'NONE' ? ' (0% GST)' : '';
      return `• ${item.quantity}x ${item.name}${exemptTag}${mods} — ₹${roundMoney(
        item.unit_price * item.quantity
      )}`;
    })
    .join('\n');

  const takeaway = isTakeawayOrder(bill);
  const parcelLabel = `PARCEL ${bill.token_number || ''}`.trim();
  const parcelCharge = roundMoney(Math.max(0, bill.parcel_charge || 0));
  const paymentLabel = formatPaymentLabel(bill, 'receipt');
  const reviewUrl = settings.googleReviewUrl?.trim();
  const refLine = bill.invoice_number
    ? `Invoice ${bill.invoice_number} (${formatBillNumber(bill)}) · ${takeaway ? parcelLabel : `Table ${bill.table_id}`}`
    : `Receipt ${formatBillNumber(bill)} · ${takeaway ? parcelLabel : `Table ${bill.table_id}`}`;

  const msg = [
    `*${settings.cafeName}*`,
    taxCfg.taxMode !== 'NONE' && settings.gstin ? `GSTIN: ${settings.gstin}` : '',
    takeaway ? `*${parcelLabel} (TAKEAWAY)*` : '',
    refLine,
    `Guest: ${bill.customer_name}`,
    `----------------`,
    itemLines,
    `----------------`,
    `Subtotal: ${formatINR(bill.subtotal)}`,
    parcelCharge > 0 ? `Parcel Charge: ${formatINR(parcelCharge)}` : '',
    bill.discount_amount > 0 ? `Discount: -${formatINR(bill.discount_amount)}` : '',
    taxCfg.taxMode === 'INCLUSIVE' ? `Taxable Value: ${formatINR(taxableVal)}` : '',
    taxCfg.taxMode !== 'NONE' ? `CGST (${halfRateLabel}): ${formatINR(bill.cgst_amount)}` : '',
    taxCfg.taxMode !== 'NONE' ? `SGST (${halfRateLabel}): ${formatINR(bill.sgst_amount)}` : '',
    `*Total Paid: ${formatINR(bill.total)}*`,
    inclusiveNote ? `_${inclusiveNote}_` : '',
    paymentLabel ? `Payment: ${paymentLabel}` : '',
    ``,
    `Thank you for visiting ${settings.cafeName}!`,
    reviewUrl ? `⭐ Enjoyed your visit? Rate us on Google: ${reviewUrl}` : '',
  ]
    .filter((line, idx, arr) => {
      // Keep single blank line before Thank you, drop empty optional fields
      if (line === '') return arr[idx + 1]?.startsWith('Thank you');
      return true;
    })
    .join('\n');

  const cleanDigits = bill.customer_phone.replace(/\D/g, '');
  const phoneWithCountry =
    cleanDigits.length === 10
      ? `91${cleanDigits}`
      : cleanDigits.length > 10
      ? cleanDigits
      : '';

  return `https://wa.me/${phoneWithCountry}?text=${encodeURIComponent(msg)}`;
}

/**
 * Builds a 1-tap WhatsApp "Order Ready for Pickup" message link for takeaway guests.
 */
export function buildTakeawayReadyWhatsAppUrl(
  bill: Pick<Bill, 'token_number' | 'display_number' | 'bill_id' | 'customer_name' | 'customer_phone' | 'total'>,
  settings: Pick<CafeSettings, 'cafeName'>
): string | null {
  const cleanDigits = (bill.customer_phone || '').replace(/\D/g, '');
  if (cleanDigits.length < 10) return null;
  const phoneWithCountry =
    cleanDigits.length === 10
      ? `91${cleanDigits}`
      : cleanDigits.length === 11 && cleanDigits.startsWith('0')
      ? `91${cleanDigits.slice(1)}`
      : cleanDigits;
  const tokenStr = bill.token_number || formatBillNumber(bill);
  const firstName = bill.customer_name?.trim().split(' ')[0] || 'there';
  const msg = `Hi ${firstName}! Your order ${tokenStr} at ${settings.cafeName} is ready for pickup at the counter (Total: ${formatINR(bill.total)}). See you soon!`;
  return `https://wa.me/${phoneWithCountry}?text=${encodeURIComponent(msg)}`;
}

export function formatAgingTimer(createdAt: number, now: number): {
  label: string;
  minutes: number;
  severity: 'fresh' | 'warning' | 'overdue';
} {
  const diffSec = Math.max(0, Math.floor((now - createdAt) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  const label = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  const severity: 'fresh' | 'warning' | 'overdue' =
    mins >= 15 ? 'overdue' : mins >= 10 ? 'warning' : 'fresh';
  return { label, minutes: mins, severity };
}

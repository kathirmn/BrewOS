import {
  Bill,
  BillItem,
  CafeSettings,
  CanonicalPaymentMethod,
  DiscountType,
  OrderType,
  PaymentMethod,
  PaymentSplits,
} from '../types/brewos';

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
 * Determines whether a bill or KOT is a Takeaway/Parcel order (backward-compatible).
 */
export function isTakeawayOrder(
  record?: { order_type?: OrderType; table_id?: string } | null
): boolean {
  if (!record) return false;
  if (record.order_type === 'TAKEAWAY') return true;
  if (record.order_type === 'DINE_IN') return false;
  return (record.table_id || '').toLowerCase() === 'takeaway';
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
  parcelCharge = 0
): {
  subtotal: number;
  parcel_charge: number;
  discount_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  total: number;
} {
  const activeItems = items.filter((item) => !item.voided);
  const subtotal = roundMoney(
    activeItems.reduce((sum, item) => sum + item.unit_price * item.quantity, 0)
  );
  const safeParcel = roundMoney(Math.max(0, Number(parcelCharge) || 0));
  const grossPreDiscount = roundMoney(subtotal + safeParcel);

  let discount_amount = 0;
  if (discountType === 'PERCENT' && discountValue > 0) {
    const pct = Math.min(100, Math.max(0, discountValue));
    discount_amount = roundMoney((subtotal * pct) / 100);
  } else if (discountType === 'FLAT' && discountValue > 0) {
    discount_amount = roundMoney(Math.min(grossPreDiscount, Math.max(0, discountValue)));
  }

  const taxable = Math.max(0, roundMoney(grossPreDiscount - discount_amount));
  const cgst_amount = roundMoney(taxable * 0.025);
  const sgst_amount = roundMoney(taxable * 0.025);
  const total = roundMoney(taxable + cgst_amount + sgst_amount);

  return {
    subtotal,
    parcel_charge: safeParcel,
    discount_amount,
    cgst_amount,
    sgst_amount,
    total,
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
  const tokenLabel = bill.token_number ? `TOKEN: ${bill.token_number} (TAKEAWAY)` : 'TAKEAWAY PARCEL';
  const normalizedMode = normalizePaymentMethod(bill.payment_method);
  const paymentSummaryAscii = formatPaymentLabel(bill, 'ascii');
  const parcelCharge = roundMoney(Math.max(0, bill.parcel_charge || 0));

  const lines: string[] = [
    center(settings.cafeName.toUpperCase()),
    center(settings.address),
    settings.gstin ? center(`GSTIN: ${settings.gstin}`) : '',
    eqDivider,
    takeaway ? center(tokenLabel) : '',
    takeaway ? divider : '',
    row(
      `Bill: ${bill.bill_id}`,
      takeaway ? `Token: ${bill.token_number || 'Parcel'}` : `Table: ${bill.table_id}`
    ),
    row(`Guest: ${bill.customer_name}`, normalizedMode || bill.status),
    `Date: ${dateStr}`,
    divider,
  ].filter(Boolean);

  const activeItems = bill.items.filter((i) => !i.voided);
  for (const item of activeItems) {
    const lineTotal = roundMoney(item.unit_price * item.quantity);
    lines.push(row(`${item.quantity}x ${item.name}`, `Rs.${lineTotal.toFixed(2)}`));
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
  lines.push(row('CGST (2.5%)', `Rs.${bill.cgst_amount.toFixed(2)}`));
  lines.push(row('SGST (2.5%)', `Rs.${bill.sgst_amount.toFixed(2)}`));
  lines.push(eqDivider);
  lines.push(row('GRAND TOTAL', `Rs.${bill.total.toFixed(2)}`));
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
  const itemLines = activeItems
    .map((item) => {
      const mods =
        item.modifiers.length > 0
          ? ` _(${item.modifiers.map((m) => m.optionLabel).join(', ')})_`
          : '';
      return `• ${item.quantity}x ${item.name}${mods} — ₹${roundMoney(
        item.unit_price * item.quantity
      )}`;
    })
    .join('\n');

  const takeaway = isTakeawayOrder(bill);
  const parcelCharge = roundMoney(Math.max(0, bill.parcel_charge || 0));
  const paymentLabel = formatPaymentLabel(bill, 'receipt');
  const reviewUrl = settings.googleReviewUrl?.trim();

  const msg = [
    `*${settings.cafeName}*`,
    takeaway
      ? `*TOKEN: ${bill.token_number || 'PARCEL'} (TAKEAWAY)*`
      : '',
    `Receipt #${bill.bill_id} · ${
      takeaway ? `Takeaway ${bill.token_number || ''}`.trim() : `Table ${bill.table_id}`
    }`,
    `Guest: ${bill.customer_name}`,
    `----------------`,
    itemLines,
    `----------------`,
    `Subtotal: ${formatINR(bill.subtotal)}`,
    parcelCharge > 0 ? `Parcel Charge: ${formatINR(parcelCharge)}` : '',
    bill.discount_amount > 0 ? `Discount: -${formatINR(bill.discount_amount)}` : '',
    `CGST (2.5%): ${formatINR(bill.cgst_amount)}`,
    `SGST (2.5%): ${formatINR(bill.sgst_amount)}`,
    `*Total Paid: ${formatINR(bill.total)}*`,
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

import { Bill, CafeSettings, DiscountType, TaxMode } from '../types/brewos';

export interface TaxConfig {
  taxMode: TaxMode;
  gstRatePercent: number;
}

export interface TaxableLineInput {
  unit_price: number;
  quantity: number;
  taxExempt?: boolean;
  voided?: boolean;
}

export interface TaxCalculationResult {
  subtotal: number;
  parcel_charge: number;
  discount_amount: number;
  tax_mode: TaxMode;
  gst_rate_percent: number;
  taxable_value: number;
  exempt_subtotal: number;
  cgst_amount: number;
  sgst_amount: number;
  total: number;
}

function roundMoneyLocal(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

export function resolveTaxConfig(
  settings?: Pick<CafeSettings, 'taxMode' | 'gstRatePercent'> | null
): TaxConfig {
  const rawMode = settings?.taxMode;
  const taxMode: TaxMode =
    rawMode === 'INCLUSIVE' || rawMode === 'NONE' || rawMode === 'EXCLUSIVE'
      ? rawMode
      : 'EXCLUSIVE';

  if (taxMode === 'NONE') {
    return { taxMode: 'NONE', gstRatePercent: 0 };
  }

  const rawRate = settings?.gstRatePercent;
  const gstRatePercent =
    typeof rawRate === 'number' && Number.isFinite(rawRate) && rawRate >= 0 && rawRate <= 40
      ? roundMoneyLocal(rawRate)
      : 5;

  return { taxMode, gstRatePercent };
}

export function resolveBillTaxConfig(
  bill?: Pick<Bill, 'tax_mode' | 'gst_rate_percent' | 'cgst_amount' | 'sgst_amount'> | null,
  fallbackSettings?: Pick<CafeSettings, 'taxMode' | 'gstRatePercent'> | null
): TaxConfig {
  if (bill?.tax_mode) {
    return resolveTaxConfig({
      taxMode: bill.tax_mode,
      gstRatePercent:
        typeof bill.gst_rate_percent === 'number'
          ? bill.gst_rate_percent
          : fallbackSettings?.gstRatePercent ?? 5,
    });
  }
  // Pre-Stage-2 legacy bills always used Exclusive 5% GST
  return { taxMode: 'EXCLUSIVE', gstRatePercent: 5 };
}

/**
 * Formats half-rate GST label (e.g., 5 -> "2.5%", 12 -> "6%", 18 -> "9%").
 */
export function formatHalfGstRate(gstRatePercent: number): string {
  const half = roundMoneyLocal(Math.max(0, gstRatePercent) / 2);
  return `${half % 1 === 0 ? half.toFixed(0) : half}%`;
}

/**
 * Single pure GST calculation engine used across Customer Cart, Takeaway Cart,
 * KDS Assisted Ordering, Admin POS, Settlement, Receipts, Z-Report, Daily Summaries,
 * and CA/GST CSV exports.
 *
 * Confirmed Rule: Parcel packaging charge is taxable under the active GST mode.
 * Tax-exempt items (e.g., MRP bottled water) always contribute ₹0 GST.
 */
export function calculateGstTotals(
  items: TaxableLineInput[],
  discountType: DiscountType,
  discountValue: number,
  parcelCharge = 0,
  taxConfigInput?: Partial<TaxConfig> | null
): TaxCalculationResult {
  const { taxMode, gstRatePercent } = resolveTaxConfig(taxConfigInput);

  const activeItems = items.filter((item) => !item.voided && item.quantity > 0);
  let taxableItemsGross = 0;
  let exemptItemsGross = 0;

  for (const item of activeItems) {
    const lineTotal = roundMoneyLocal(Math.max(0, item.unit_price) * Math.max(0, item.quantity));
    if (item.taxExempt) {
      exemptItemsGross = roundMoneyLocal(exemptItemsGross + lineTotal);
    } else {
      taxableItemsGross = roundMoneyLocal(taxableItemsGross + lineTotal);
    }
  }

  const subtotal = roundMoneyLocal(taxableItemsGross + exemptItemsGross);
  const safeParcel = roundMoneyLocal(Math.max(0, Number(parcelCharge) || 0));
  const grossPreDiscount = roundMoneyLocal(subtotal + safeParcel);

  let discount_amount = 0;
  if (discountType === 'PERCENT' && discountValue > 0) {
    const pct = Math.min(100, Math.max(0, discountValue));
    discount_amount = roundMoneyLocal((subtotal * pct) / 100);
  } else if (discountType === 'FLAT' && discountValue > 0) {
    discount_amount = roundMoneyLocal(Math.min(grossPreDiscount, Math.max(0, discountValue)));
  }

  // Parcel charge is taxable under the active GST mode
  const taxableGrossBeforeDiscount = roundMoneyLocal(taxableItemsGross + safeParcel);
  const netAfterDiscount = Math.max(0, roundMoneyLocal(grossPreDiscount - discount_amount));

  // Distribute bill-level discount proportionally between taxable & exempt portions
  let netTaxablePool = taxableGrossBeforeDiscount;
  let netExemptPool = exemptItemsGross;

  if (discount_amount > 0 && grossPreDiscount > 0) {
    const taxableShare = taxableGrossBeforeDiscount / grossPreDiscount;
    const taxableDiscount = roundMoneyLocal(discount_amount * taxableShare);
    const exemptDiscount = roundMoneyLocal(discount_amount - taxableDiscount);
    netTaxablePool = Math.max(0, roundMoneyLocal(taxableGrossBeforeDiscount - taxableDiscount));
    netExemptPool = Math.max(0, roundMoneyLocal(exemptItemsGross - exemptDiscount));
  }

  if (taxMode === 'NONE' || gstRatePercent <= 0) {
    return {
      subtotal,
      parcel_charge: safeParcel,
      discount_amount,
      tax_mode: taxMode,
      gst_rate_percent: taxMode === 'NONE' ? 0 : gstRatePercent,
      taxable_value: netAfterDiscount,
      exempt_subtotal: netExemptPool,
      cgst_amount: 0,
      sgst_amount: 0,
      total: netAfterDiscount,
    };
  }

  if (taxMode === 'INCLUSIVE') {
    const divisor = 1 + gstRatePercent / 100;
    const baseTaxableValue = roundMoneyLocal(netTaxablePool / divisor);
    const totalTax = Math.max(0, roundMoneyLocal(netTaxablePool - baseTaxableValue));
    const cgst_amount = roundMoneyLocal(totalTax / 2);
    const sgst_amount = roundMoneyLocal(totalTax - cgst_amount);
    const taxable_value = roundMoneyLocal(baseTaxableValue + netExemptPool);
    // Guest pays exact displayed menu total minus discount
    const total = netAfterDiscount;

    return {
      subtotal,
      parcel_charge: safeParcel,
      discount_amount,
      tax_mode: 'INCLUSIVE',
      gst_rate_percent: gstRatePercent,
      taxable_value,
      exempt_subtotal: netExemptPool,
      cgst_amount,
      sgst_amount,
      total,
    };
  }

  // EXCLUSIVE (default)
  const halfRate = gstRatePercent / 200;
  const cgst_amount = roundMoneyLocal(netTaxablePool * halfRate);
  const sgst_amount = roundMoneyLocal(netTaxablePool * halfRate);
  const taxable_value = roundMoneyLocal(netTaxablePool + netExemptPool);
  const total = roundMoneyLocal(taxable_value + cgst_amount + sgst_amount);

  return {
    subtotal,
    parcel_charge: safeParcel,
    discount_amount,
    tax_mode: 'EXCLUSIVE',
    gst_rate_percent: gstRatePercent,
    taxable_value,
    exempt_subtotal: netExemptPool,
    cgst_amount,
    sgst_amount,
    total,
  };
}

/**
 * Returns the accurate taxable value for any bill (supports both Stage 2 Inclusive/Exclusive/Non-GST
 * bills and pre-Stage-2 legacy bills).
 */
export function getBillTaxableValue(
  bill: Pick<
    Bill,
    'taxable_value' | 'subtotal' | 'parcel_charge' | 'discount_amount' | 'cgst_amount' | 'sgst_amount' | 'total' | 'tax_mode'
  >
): number {
  if (typeof bill.taxable_value === 'number' && Number.isFinite(bill.taxable_value)) {
    return roundMoneyLocal(Math.max(0, bill.taxable_value));
  }
  if (bill.tax_mode === 'INCLUSIVE') {
    const tax = (bill.cgst_amount || 0) + (bill.sgst_amount || 0);
    return roundMoneyLocal(Math.max(0, (bill.total || 0) - tax));
  }
  const parcel = bill.parcel_charge || 0;
  const discount = bill.discount_amount || 0;
  return roundMoneyLocal(Math.max(0, (bill.subtotal || 0) + parcel - discount));
}

/**
 * Computes the Indian Financial Year key ("YY-YY", April 1 – March 31).
 * Example: Dec 4, 2026 -> "26-27"; Feb 10, 2027 -> "26-27"; Apr 1, 2027 -> "27-28".
 */
export function getIndianFinancialYearKey(timestamp?: number): string {
  const d = timestamp !== undefined ? new Date(timestamp) : new Date();
  const year = d.getFullYear();
  const month = d.getMonth(); // 0 = Jan .. 3 = Apr
  const fyStartYear = month >= 3 ? year : year - 1;
  const fyEndYear = fyStartYear + 1;
  return `${String(fyStartYear % 100).padStart(2, '0')}-${String(fyEndYear % 100).padStart(2, '0')}`;
}

export function formatInvoiceNumber(fyKey: string, seq: number): string {
  const padded = String(Math.max(1, Math.floor(seq))).padStart(4, '0');
  return `INV/${fyKey}/${padded}`;
}

export function getInclusiveTaxBannerText(config: TaxConfig): string | null {
  if (config.taxMode !== 'INCLUSIVE' || config.gstRatePercent <= 0) return null;
  const half = formatHalfGstRate(config.gstRatePercent);
  return `Prices include ${config.gstRatePercent}% GST (CGST ${half} + SGST ${half})`;
}

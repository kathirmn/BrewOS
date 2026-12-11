import {
  Bill,
  CustomerProfileDoc,
  DailySummaryDoc,
  ExpenseDoc,
  KOT,
} from '../types/brewos';
import {
  computeAggregatorPayout,
  formatPrimaryInvoiceNumber,
  getLocalDateKey,
  getNormalizedBillSplits,
  getOrderChannel,
  isAggregatorChannel,
  isOnlineTakeawayOrder,
  isTakeawayOrder,
  roundMoney,
} from './billing';
import { getBillTaxableValue } from './taxMath';

export type AnalyticsRangePreset = 'TODAY' | '7D' | '30D' | 'THIS_MONTH';

export const SLA_BREACH_THRESHOLD_MS = 15 * 60 * 1000; // 15 minutes
export const MAX_CLAMPED_PREP_MS = 4 * 60 * 60 * 1000; // 4 hours max clamp

export const DEFAULT_VIP_WHATSAPP_TEMPLATE =
  'Hi {name}! Thanks for being a regular at {cafeName} — show this message on your next visit for 10% off your coffee! ☕';

export const DEFAULT_MISSING_REGULAR_WHATSAPP_TEMPLATE =
  'Hi {name}, we miss seeing you at {cafeName}! Drop by this week and show this message for 10% off your favorite order ☕';

/**
 * Normalizes an Indian mobile phone string to 10 digits, or returns null if invalid.
 * Strips +91 / 91 / leading 0 safely; ignores blank walk-in placeholders.
 */
export function normalize10DigitPhone(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) return digits;
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  return null;
}

/** Local calendar month string 'YYYY-MM' (safe for IST midnight) */
export function getLocalMonthKey(timestamp?: number): string {
  const dateKey = getLocalDateKey(timestamp);
  return dateKey.slice(0, 7);
}

/** Returns local YYYY-MM-DD shifted by `deltaDays` from today */
export function getLocalDateKeyOffset(deltaDays: number): string {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + deltaDays);
  return d.toLocaleDateString('en-CA');
}

/** Computes [startDate, endDate] inclusive YYYY-MM-DD bounds for Analytics presets */
export function getAnalyticsDateBounds(preset: AnalyticsRangePreset): {
  startDate: string;
  endDate: string;
  label: string;
} {
  const today = getLocalDateKey();
  if (preset === 'TODAY') {
    return { startDate: today, endDate: today, label: 'Today' };
  }
  if (preset === '7D') {
    return { startDate: getLocalDateKeyOffset(-6), endDate: today, label: 'Last 7 Days' };
  }
  if (preset === '30D') {
    return { startDate: getLocalDateKeyOffset(-29), endDate: today, label: 'Last 30 Days' };
  }
  // THIS_MONTH
  const monthStart = `${today.slice(0, 7)}-01`;
  return { startDate: monthStart, endDate: today, label: 'This Month' };
}

export function getDayOfWeekFromDateKey(dateKey: string): number {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return new Date().getDay();
  return new Date(y, m - 1, d, 12, 0, 0).getDay();
}

export function getHourBucketKey(timestamp: number): string {
  const hour = new Date(timestamp).getHours();
  return `h${String(hour).padStart(2, '0')}`;
}

/** Sanitizes map keys used in Firestore dotted field paths / object maps */
export function sanitizeSummaryMapKey(raw: string): string {
  return raw.replace(/[.~*/[\]]/g, '_').trim() || 'Other';
}

export function createEmptyDailySummary(dateKey: string): DailySummaryDoc {
  return {
    date: dateKey,
    dayOfWeek: getDayOfWeekFromDateKey(dateKey),
    paidBillsCount: 0,
    dineInCount: 0,
    takeawayCount: 0,
    onlineTakeawayCount: 0,
    grossRevenue: 0,
    taxableSubtotal: 0,
    cgstTotal: 0,
    sgstTotal: 0,
    parcelTotal: 0,
    discountTotal: 0,
    cashTotal: 0,
    upiTotal: 0,
    cardTotal: 0,
    zomatoRevenue: 0,
    zomatoOrders: 0,
    zomatoEstPayout: 0,
    swiggyRevenue: 0,
    swiggyOrders: 0,
    swiggyEstPayout: 0,
    aggregatorCommissionEst: 0,
    voidCount: 0,
    voidValue: 0,
    cashExpensesTotal: 0,
    otherExpensesTotal: 0,
    expensesCount: 0,
    newCustomerVisits: 0,
    repeatCustomerVisits: 0,
    hourlyOrders: {},
    categoryRevenue: {},
    categoryQty: {},
    itemCounts: {},
    pairCounts: {},
    kotStats: {
      baristaCount: 0,
      baristaTotalMs: 0,
      baristaBreaches: 0,
      kitchenCount: 0,
      kitchenTotalMs: 0,
      kitchenBreaches: 0,
    },
    updated_at: Date.now(),
  };
}

/**
 * Extracts unique non-voided items (capped at first 10 unique item IDs) and builds sorted pair keys.
 * Guarantees each dailySummary stays compact (<50 KB) even for giant party bills.
 */
export function extractCappedBillPairs(bill: Bill): string[] {
  const uniqueIds: string[] = [];
  const seen = new Set<string>();
  for (const item of bill.items || []) {
    if (item.voided) continue;
    const id = sanitizeSummaryMapKey(item.menu_item_id || item.name);
    if (!seen.has(id)) {
      seen.add(id);
      uniqueIds.push(id);
      if (uniqueIds.length >= 10) break;
    }
  }
  const pairs: string[] = [];
  for (let i = 0; i < uniqueIds.length; i++) {
    for (let j = i + 1; j < uniqueIds.length; j++) {
      const a = uniqueIds[i];
      const b = uniqueIds[j];
      pairs.push(a < b ? `${a}__${b}` : `${b}__${a}`);
    }
  }
  return pairs;
}

/**
 * Applies a settled Bill into an in-memory DailySummaryDoc (mutates summary cleanly).
 * Used identically by Local Preview Mode and the Backfill Utility.
 */
export function applyBillToDailySummary(
  summary: DailySummaryDoc,
  bill: Bill,
  customerKind: 'NEW' | 'REPEAT' | 'WALKIN'
): void {
  if (bill.status !== 'PAID') return;
  const ts = bill.paid_at || bill.created_at || Date.now();
  const channel = getOrderChannel(bill);
  const isAgg = isAggregatorChannel(channel);
  const takeaway = !isAgg && isTakeawayOrder(bill);
  const onlineTakeaway = !isAgg && isOnlineTakeawayOrder(bill);
  const splits = getNormalizedBillSplits(bill);
  const parcel = roundMoney(bill.parcel_charge || 0);
  const discount = roundMoney(bill.discount_amount || 0);
  const taxable = isAgg ? 0 : getBillTaxableValue(bill);
  const cgst = isAgg ? 0 : roundMoney(bill.cgst_amount || 0);
  const sgst = isAgg ? 0 : roundMoney(bill.sgst_amount || 0);
  const gross = roundMoney(bill.total || 0);

  summary.paidBillsCount += 1;
  if (isAgg) {
    const payout =
      bill.estimatedNetPayoutInr !== undefined &&
      bill.estimatedCommissionInr !== undefined
        ? {
            estimatedCommissionInr: roundMoney(bill.estimatedCommissionInr),
            estimatedNetPayoutInr: roundMoney(bill.estimatedNetPayoutInr),
          }
        : computeAggregatorPayout(gross, channel);
    if (channel === 'ZOMATO') {
      summary.zomatoOrders = (summary.zomatoOrders || 0) + 1;
      summary.zomatoRevenue = roundMoney((summary.zomatoRevenue || 0) + gross);
      summary.zomatoEstPayout = roundMoney(
        (summary.zomatoEstPayout || 0) + payout.estimatedNetPayoutInr
      );
    } else {
      summary.swiggyOrders = (summary.swiggyOrders || 0) + 1;
      summary.swiggyRevenue = roundMoney((summary.swiggyRevenue || 0) + gross);
      summary.swiggyEstPayout = roundMoney(
        (summary.swiggyEstPayout || 0) + payout.estimatedNetPayoutInr
      );
    }
    summary.aggregatorCommissionEst = roundMoney(
      (summary.aggregatorCommissionEst || 0) + payout.estimatedCommissionInr
    );
  } else if (takeaway) {
    summary.takeawayCount += 1;
    if (onlineTakeaway) {
      summary.onlineTakeawayCount = (summary.onlineTakeawayCount || 0) + 1;
    }
  } else {
    summary.dineInCount += 1;
  }

  summary.grossRevenue = roundMoney(summary.grossRevenue + gross);
  summary.taxableSubtotal = roundMoney(summary.taxableSubtotal + taxable);
  summary.cgstTotal = roundMoney(summary.cgstTotal + cgst);
  summary.sgstTotal = roundMoney(summary.sgstTotal + sgst);
  summary.parcelTotal = roundMoney(summary.parcelTotal + parcel);
  summary.discountTotal = roundMoney(summary.discountTotal + discount);

  summary.cashTotal = roundMoney(summary.cashTotal + splits.cash);
  summary.upiTotal = roundMoney(summary.upiTotal + splits.upi);
  summary.cardTotal = roundMoney(summary.cardTotal + splits.card);

  if (customerKind === 'NEW') summary.newCustomerVisits += 1;
  if (customerKind === 'REPEAT') summary.repeatCustomerVisits += 1;

  const hourKey = getHourBucketKey(bill.created_at || ts);
  summary.hourlyOrders[hourKey] = (summary.hourlyOrders[hourKey] || 0) + 1;

  const activeItems = (bill.items || []).filter((i) => !i.voided);
  const billSeenItemIds = new Set<string>();

  for (const item of activeItems) {
    const catKey = sanitizeSummaryMapKey(item.category || 'Uncategorized');
    const lineRev = roundMoney(item.unit_price * item.quantity);
    summary.categoryRevenue[catKey] = roundMoney(
      (summary.categoryRevenue[catKey] || 0) + lineRev
    );
    summary.categoryQty[catKey] = (summary.categoryQty[catKey] || 0) + item.quantity;

    const itemId = sanitizeSummaryMapKey(item.menu_item_id || item.name);
    const existing = summary.itemCounts[itemId];
    const incrementBillCount = !billSeenItemIds.has(itemId) ? 1 : 0;
    billSeenItemIds.add(itemId);

    if (existing) {
      existing.name = item.name;
      existing.category = item.category || existing.category;
      existing.qty += item.quantity;
      existing.revenue = roundMoney(existing.revenue + lineRev);
      existing.billCount += incrementBillCount;
    } else {
      summary.itemCounts[itemId] = {
        name: item.name,
        category: item.category || 'Uncategorized',
        qty: item.quantity,
        revenue: lineRev,
        billCount: 1,
      };
    }
  }

  for (const pairKey of extractCappedBillPairs(bill)) {
    summary.pairCounts[pairKey] = (summary.pairCounts[pairKey] || 0) + 1;
  }

  summary.updated_at = Date.now();
}

export function clampKotPrepMs(createdAt: number, finishedAt: number): number {
  const raw = finishedAt - createdAt;
  if (!Number.isFinite(raw) || raw < 0) return 0;
  return Math.min(raw, MAX_CLAMPED_PREP_MS);
}

export function applyKotFinishToDailySummary(
  summary: DailySummaryDoc,
  kot: Pick<KOT, 'station' | 'created_at'>,
  finishedAt: number
): void {
  const prepMs = clampKotPrepMs(kot.created_at, finishedAt);
  const breached = prepMs > SLA_BREACH_THRESHOLD_MS ? 1 : 0;
  if (kot.station === 'BARISTA') {
    summary.kotStats.baristaCount += 1;
    summary.kotStats.baristaTotalMs += prepMs;
    summary.kotStats.baristaBreaches += breached;
  } else {
    summary.kotStats.kitchenCount += 1;
    summary.kotStats.kitchenTotalMs += prepMs;
    summary.kotStats.kitchenBreaches += breached;
  }
  summary.updated_at = Date.now();
}

export function applyVoidToDailySummary(
  summary: DailySummaryDoc,
  voidAmount: number
): void {
  summary.voidCount += 1;
  summary.voidValue = roundMoney(summary.voidValue + Math.max(0, voidAmount));
  summary.updated_at = Date.now();
}

export function applyExpenseToDailySummary(
  summary: DailySummaryDoc,
  expense: Pick<ExpenseDoc, 'amount' | 'payment_mode'>,
  sign: 1 | -1 = 1
): void {
  const delta = roundMoney((Math.max(0, expense.amount) || 0) * sign);
  if (expense.payment_mode === 'Cash') {
    summary.cashExpensesTotal = Math.max(
      0,
      roundMoney((summary.cashExpensesTotal || 0) + delta)
    );
  } else {
    summary.otherExpensesTotal = Math.max(
      0,
      roundMoney((summary.otherExpensesTotal || 0) + delta)
    );
  }
  summary.expensesCount = Math.max(0, (summary.expensesCount || 0) + sign);
  summary.updated_at = Date.now();
}

// ============================================================================
// Client-Side Aggregation Over Range of DailySummaryDocs
// ============================================================================
export const HEATMAP_DAYS = [
  { label: 'Mon', dayOfWeek: 1 },
  { label: 'Tue', dayOfWeek: 2 },
  { label: 'Wed', dayOfWeek: 3 },
  { label: 'Thu', dayOfWeek: 4 },
  { label: 'Fri', dayOfWeek: 5 },
  { label: 'Sat', dayOfWeek: 6 },
  { label: 'Sun', dayOfWeek: 0 },
] as const;

export const HEATMAP_HOURS = Array.from({ length: 16 }, (_, i) => i + 8); // 8 AM (8) .. 11 PM (23)

export interface CategoryShareRow {
  category: string;
  revenue: number;
  qty: number;
  sharePct: number;
}

export interface PairingRecommendation {
  pairKey: string;
  anchorItemId: string;
  anchorName: string;
  pairedItemId: string;
  pairedName: string;
  coOccurrences: number;
  anchorBillCount: number;
  attachRatePct: number;
}

export interface AggregatedAnalytics {
  docCount: number;
  grossRevenue: number;
  taxableSubtotal: number;
  cgstTotal: number;
  sgstTotal: number;
  parcelTotal: number;
  discountTotal: number;
  paidBillsCount: number;
  dineInCount: number;
  takeawayCount: number;
  onlineTakeawayCount: number;
  avgOrderValue: number;
  cashTotal: number;
  upiTotal: number;
  cardTotal: number;
  cashPct: number;
  upiPct: number;
  cardPct: number;
  zomatoRevenue: number;
  zomatoOrders: number;
  zomatoEstPayout: number;
  swiggyRevenue: number;
  swiggyOrders: number;
  swiggyEstPayout: number;
  aggregatorCommissionEst: number;
  totalAggregatorRevenue: number;
  totalAggregatorOrders: number;
  totalAggregatorNetPayout: number;
  directRevenue: number;
  directOrders: number;
  voidCount: number;
  voidValue: number;
  cashExpensesTotal: number;
  otherExpensesTotal: number;
  totalExpenses: number;
  expensesCount: number;
  netCashFlow: number;
  newCustomerVisits: number;
  repeatCustomerVisits: number;
  repeatRatePct: number;
  heatmap: number[][]; // [7 rows Mon..Sun][16 cols 8..23]
  heatmapMax: number;
  timingInsight: string;
  barista: {
    count: number;
    avgMins: number;
    breaches: number;
    breachPct: number;
  };
  kitchen: {
    count: number;
    avgMins: number;
    breaches: number;
    breachPct: number;
  };
  categoryShares: CategoryShareRow[];
  paretoCallout: string;
  topPairings: PairingRecommendation[];
}

function formatHourShort(h24: number): string {
  const h = h24 % 24;
  if (h === 0) return '12 AM';
  if (h === 12) return '12 PM';
  return h > 12 ? `${h - 12} PM` : `${h} AM`;
}

export function aggregateDailySummaries(summaries: DailySummaryDoc[]): AggregatedAnalytics {
  let grossRevenue = 0;
  let taxableSubtotal = 0;
  let cgstTotal = 0;
  let sgstTotal = 0;
  let parcelTotal = 0;
  let discountTotal = 0;
  let paidBillsCount = 0;
  let dineInCount = 0;
  let takeawayCount = 0;
  let onlineTakeawayCount = 0;
  let cashTotal = 0;
  let upiTotal = 0;
  let cardTotal = 0;
  let zomatoRevenue = 0;
  let zomatoOrders = 0;
  let zomatoEstPayout = 0;
  let swiggyRevenue = 0;
  let swiggyOrders = 0;
  let swiggyEstPayout = 0;
  let aggregatorCommissionEst = 0;
  let voidCount = 0;
  let voidValue = 0;
  let cashExpensesTotal = 0;
  let otherExpensesTotal = 0;
  let expensesCount = 0;
  let newCustomerVisits = 0;
  let repeatCustomerVisits = 0;

  let baristaCount = 0;
  let baristaTotalMs = 0;
  let baristaBreaches = 0;
  let kitchenCount = 0;
  let kitchenTotalMs = 0;
  let kitchenBreaches = 0;

  const heatmap: number[][] = Array.from({ length: 7 }, () => Array(16).fill(0));
  const activeDayRowSet = new Set<number>();

  const catRevMap = new Map<string, number>();
  const catQtyMap = new Map<string, number>();
  const itemMap = new Map<
    string,
    { name: string; category: string; qty: number; revenue: number; billCount: number }
  >();
  const pairMap = new Map<string, number>();

  for (const s of summaries) {
    grossRevenue += Number(s.grossRevenue) || 0;
    taxableSubtotal += Number(s.taxableSubtotal) || 0;
    cgstTotal += Number(s.cgstTotal) || 0;
    sgstTotal += Number(s.sgstTotal) || 0;
    parcelTotal += Number(s.parcelTotal) || 0;
    discountTotal += Number(s.discountTotal) || 0;
    paidBillsCount += Number(s.paidBillsCount) || 0;
    dineInCount += Number(s.dineInCount) || 0;
    takeawayCount += Number(s.takeawayCount) || 0;
    onlineTakeawayCount += Number(s.onlineTakeawayCount) || 0;
    cashTotal += Number(s.cashTotal) || 0;
    upiTotal += Number(s.upiTotal) || 0;
    cardTotal += Number(s.cardTotal) || 0;
    zomatoRevenue += Number(s.zomatoRevenue) || 0;
    zomatoOrders += Number(s.zomatoOrders) || 0;
    zomatoEstPayout += Number(s.zomatoEstPayout) || 0;
    swiggyRevenue += Number(s.swiggyRevenue) || 0;
    swiggyOrders += Number(s.swiggyOrders) || 0;
    swiggyEstPayout += Number(s.swiggyEstPayout) || 0;
    aggregatorCommissionEst += Number(s.aggregatorCommissionEst) || 0;
    voidCount += Number(s.voidCount) || 0;
    voidValue += Number(s.voidValue) || 0;
    cashExpensesTotal += Number(s.cashExpensesTotal) || 0;
    otherExpensesTotal += Number(s.otherExpensesTotal) || 0;
    expensesCount += Number(s.expensesCount) || 0;
    newCustomerVisits += Number(s.newCustomerVisits) || 0;
    repeatCustomerVisits += Number(s.repeatCustomerVisits) || 0;

    if (s.kotStats) {
      baristaCount += Number(s.kotStats.baristaCount) || 0;
      baristaTotalMs += Number(s.kotStats.baristaTotalMs) || 0;
      baristaBreaches += Number(s.kotStats.baristaBreaches) || 0;
      kitchenCount += Number(s.kotStats.kitchenCount) || 0;
      kitchenTotalMs += Number(s.kotStats.kitchenTotalMs) || 0;
      kitchenBreaches += Number(s.kotStats.kitchenBreaches) || 0;
    }

    const dow =
      typeof s.dayOfWeek === 'number'
        ? s.dayOfWeek
        : getDayOfWeekFromDateKey(s.date);
    const rowIdx = HEATMAP_DAYS.findIndex((d) => d.dayOfWeek === dow);
    if (rowIdx >= 0 && s.hourlyOrders) {
      let dayTotal = 0;
      for (let col = 0; col < HEATMAP_HOURS.length; col++) {
        const hour = HEATMAP_HOURS[col];
        const key = `h${String(hour).padStart(2, '0')}`;
        const count = Number(s.hourlyOrders[key]) || 0;
        if (count > 0) {
          heatmap[rowIdx][col] += count;
          dayTotal += count;
        }
      }
      if (dayTotal > 0) activeDayRowSet.add(rowIdx);
    }

    if (s.categoryRevenue) {
      for (const [cat, rev] of Object.entries(s.categoryRevenue)) {
        catRevMap.set(cat, (catRevMap.get(cat) || 0) + (Number(rev) || 0));
      }
    }
    if (s.categoryQty) {
      for (const [cat, qty] of Object.entries(s.categoryQty)) {
        catQtyMap.set(cat, (catQtyMap.get(cat) || 0) + (Number(qty) || 0));
      }
    }
    if (s.itemCounts) {
      for (const [id, stat] of Object.entries(s.itemCounts)) {
        const prev = itemMap.get(id);
        if (prev) {
          prev.name = stat.name || prev.name;
          prev.category = stat.category || prev.category;
          prev.qty += Number(stat.qty) || 0;
          prev.revenue += Number(stat.revenue) || 0;
          prev.billCount += Number(stat.billCount) || 0;
        } else {
          itemMap.set(id, {
            name: stat.name || id,
            category: stat.category || 'Uncategorized',
            qty: Number(stat.qty) || 0,
            revenue: Number(stat.revenue) || 0,
            billCount: Number(stat.billCount) || 0,
          });
        }
      }
    }
    if (s.pairCounts) {
      for (const [pairKey, count] of Object.entries(s.pairCounts)) {
        pairMap.set(pairKey, (pairMap.get(pairKey) || 0) + (Number(count) || 0));
      }
    }
  }

  grossRevenue = roundMoney(grossRevenue);
  taxableSubtotal = roundMoney(taxableSubtotal);
  cgstTotal = roundMoney(cgstTotal);
  sgstTotal = roundMoney(sgstTotal);
  parcelTotal = roundMoney(parcelTotal);
  discountTotal = roundMoney(discountTotal);
  cashTotal = roundMoney(cashTotal);
  upiTotal = roundMoney(upiTotal);
  cardTotal = roundMoney(cardTotal);
  zomatoRevenue = roundMoney(zomatoRevenue);
  zomatoEstPayout = roundMoney(zomatoEstPayout);
  swiggyRevenue = roundMoney(swiggyRevenue);
  swiggyEstPayout = roundMoney(swiggyEstPayout);
  aggregatorCommissionEst = roundMoney(aggregatorCommissionEst);
  const totalAggregatorRevenue = roundMoney(zomatoRevenue + swiggyRevenue);
  const totalAggregatorOrders = zomatoOrders + swiggyOrders;
  const totalAggregatorNetPayout = roundMoney(zomatoEstPayout + swiggyEstPayout);
  const directRevenue = Math.max(0, roundMoney(grossRevenue - totalAggregatorRevenue));
  const directOrders = dineInCount + takeawayCount;
  voidValue = roundMoney(voidValue);

  const avgOrderValue =
    paidBillsCount > 0 ? roundMoney(grossRevenue / paidBillsCount) : 0;

  const paymentSum = cashTotal + upiTotal + cardTotal;
  const cashPct = paymentSum > 0 ? Math.round((cashTotal / paymentSum) * 100) : 0;
  const upiPct = paymentSum > 0 ? Math.round((upiTotal / paymentSum) * 100) : 0;
  const cardPct = paymentSum > 0 ? Math.max(0, 100 - cashPct - upiPct) : 0;

  const totalTrackedVisits = newCustomerVisits + repeatCustomerVisits;
  const repeatRatePct =
    totalTrackedVisits > 0
      ? Math.round((repeatCustomerVisits / totalTrackedVisits) * 100)
      : 0;

  // Heatmap max & busiest/quietest 2-hour window insight
  let heatmapMax = 0;
  let bestWindow = { row: -1, startCol: -1, sum: 0 };
  let quietWindow = { row: -1, startCol: -1, sum: Number.POSITIVE_INFINITY };

  for (let r = 0; r < 7; r++) {
    for (let c = 0; c < 16; c++) {
      if (heatmap[r][c] > heatmapMax) heatmapMax = heatmap[r][c];
      if (c < 15) {
        const twoHrSum = heatmap[r][c] + heatmap[r][c + 1];
        if (twoHrSum > bestWindow.sum) {
          bestWindow = { row: r, startCol: c, sum: twoHrSum };
        }
        // Only evaluate quietest Happy Hour candidate among daytime hours (11 AM - 7 PM) on active days
        const hourStart = HEATMAP_HOURS[c];
        if (
          activeDayRowSet.has(r) &&
          hourStart >= 11 &&
          hourStart <= 18 &&
          twoHrSum < quietWindow.sum
        ) {
          quietWindow = { row: r, startCol: c, sum: twoHrSum };
        }
      }
    }
  }

  let timingInsight = 'Settle bills to unlock peak-hour and Happy Hour timing insights.';
  if (bestWindow.row >= 0 && bestWindow.sum > 0) {
    const busyDay = HEATMAP_DAYS[bestWindow.row].label;
    const busyStart = formatHourShort(HEATMAP_HOURS[bestWindow.startCol]);
    const busyEnd = formatHourShort(HEATMAP_HOURS[bestWindow.startCol] + 2);
    if (quietWindow.row >= 0 && quietWindow.sum < bestWindow.sum) {
      const quietDay = HEATMAP_DAYS[quietWindow.row].label;
      const quietStart = formatHourShort(HEATMAP_HOURS[quietWindow.startCol]);
      const quietEnd = formatHourShort(HEATMAP_HOURS[quietWindow.startCol] + 2);
      timingInsight = `Busiest window: ${busyDay} ${busyStart}–${busyEnd} · Quietest window: ${quietDay} ${quietStart}–${quietEnd} — great for Happy Hour`;
    } else {
      timingInsight = `Busiest window: ${busyDay} ${busyStart}–${busyEnd} (${bestWindow.sum} orders)`;
    }
  }

  // Category Share sorted descending + Pareto callout
  const totalCatRev = Array.from(catRevMap.values()).reduce((a, b) => a + b, 0);
  const categoryShares: CategoryShareRow[] = Array.from(catRevMap.entries())
    .map(([category, revenue]) => ({
      category,
      revenue: roundMoney(revenue),
      qty: catQtyMap.get(category) || 0,
      sharePct: totalCatRev > 0 ? Math.round((revenue / totalCatRev) * 100) : 0,
    }))
    .sort((a, b) => b.revenue - a.revenue);

  let paretoCallout = 'Category revenue distribution appears once bills are settled.';
  if (categoryShares.length > 0 && totalCatRev > 0) {
    const topN = Math.min(4, categoryShares.length);
    const topRev = categoryShares
      .slice(0, topN)
      .reduce((sum, row) => sum + row.revenue, 0);
    const pct = Math.round((topRev / totalCatRev) * 100);
    paretoCallout =
      topN === 1
        ? `${categoryShares[0].category} generates ${pct}% of total revenue`
        : `Top ${topN} categories generate ${pct}% of total revenue`;
  }

  // Frequently Bought Together Pairings (require >= 2 co-occurrences)
  const topPairings: PairingRecommendation[] = [];
  for (const [pairKey, coCount] of pairMap.entries()) {
    if (coCount < 2) continue;
    const [idA, idB] = pairKey.split('__');
    if (!idA || !idB) continue;
    const itemA = itemMap.get(idA);
    const itemB = itemMap.get(idB);
    if (!itemA || !itemB) continue;

    // Anchor = more frequently ordered item; paired = recommended upsell companion
    const aIsAnchor = itemA.billCount >= itemB.billCount;
    const anchorId = aIsAnchor ? idA : idB;
    const anchor = aIsAnchor ? itemA : itemB;
    const pairedId = aIsAnchor ? idB : idA;
    const paired = aIsAnchor ? itemB : itemA;
    const denom = Math.max(coCount, anchor.billCount || 1);
    const attachRatePct = Math.min(100, Math.round((coCount / denom) * 100));

    topPairings.push({
      pairKey,
      anchorItemId: anchorId,
      anchorName: anchor.name,
      pairedItemId: pairedId,
      pairedName: paired.name,
      coOccurrences: coCount,
      anchorBillCount: denom,
      attachRatePct,
    });
  }
  topPairings.sort(
    (a, b) =>
      b.coOccurrences - a.coOccurrences || b.attachRatePct - a.attachRatePct
  );

  return {
    docCount: summaries.length,
    grossRevenue,
    taxableSubtotal,
    cgstTotal,
    sgstTotal,
    parcelTotal,
    discountTotal,
    paidBillsCount,
    dineInCount,
    takeawayCount,
    onlineTakeawayCount,
    avgOrderValue,
    cashTotal,
    upiTotal,
    cardTotal,
    cashPct,
    upiPct,
    cardPct,
    zomatoRevenue,
    zomatoOrders,
    zomatoEstPayout,
    swiggyRevenue,
    swiggyOrders,
    swiggyEstPayout,
    aggregatorCommissionEst,
    totalAggregatorRevenue,
    totalAggregatorOrders,
    totalAggregatorNetPayout,
    directRevenue,
    directOrders,
    voidCount,
    voidValue,
    cashExpensesTotal: roundMoney(cashExpensesTotal),
    otherExpensesTotal: roundMoney(otherExpensesTotal),
    totalExpenses: roundMoney(cashExpensesTotal + otherExpensesTotal),
    expensesCount,
    netCashFlow: roundMoney(grossRevenue - (cashExpensesTotal + otherExpensesTotal)),
    newCustomerVisits,
    repeatCustomerVisits,
    repeatRatePct,
    heatmap,
    heatmapMax,
    timingInsight,
    barista: {
      count: baristaCount,
      avgMins: baristaCount > 0 ? Number((baristaTotalMs / baristaCount / 60000).toFixed(1)) : 0,
      breaches: baristaBreaches,
      breachPct: baristaCount > 0 ? Math.round((baristaBreaches / baristaCount) * 100) : 0,
    },
    kitchen: {
      count: kitchenCount,
      avgMins: kitchenCount > 0 ? Number((kitchenTotalMs / kitchenCount / 60000).toFixed(1)) : 0,
      breaches: kitchenBreaches,
      breachPct: kitchenCount > 0 ? Math.round((kitchenBreaches / kitchenCount) * 100) : 0,
    },
    categoryShares,
    paretoCallout,
    topPairings: topPairings.slice(0, 8),
  };
}

// ============================================================================
// WhatsApp CRM Outreach Helper
// ============================================================================
export function buildCustomerOutreachWhatsAppUrl(
  phone10: string,
  template: string | undefined,
  fallbackTemplate: string,
  vars: { name: string; cafeName: string }
): string {
  const cleanPhone = normalize10DigitPhone(phone10) || phone10.replace(/\D/g, '');
  const rawTpl = template && template.trim().length > 0 ? template.trim() : fallbackTemplate;
  const message = rawTpl
    .replace(/\{name\}/gi, vars.name || 'Friend')
    .replace(/\{cafeName\}/gi, vars.cafeName || 'our cafe');
  return `https://wa.me/91${cleanPhone}?text=${encodeURIComponent(message)}`;
}

export function getDaysSinceTimestamp(ts: number, now = Date.now()): number {
  if (!ts) return 0;
  return Math.max(0, Math.floor((now - ts) / (24 * 60 * 60 * 1000)));
}

export function filterMissingRegulars(
  customers: CustomerProfileDoc[],
  now = Date.now()
): CustomerProfileDoc[] {
  return customers
    .filter((c) => c.visits >= 3 && getDaysSinceTimestamp(c.lastVisitAt, now) >= 21)
    .sort((a, b) => b.totalSpend - a.totalSpend);
}

// ============================================================================
// RFC-4180 CA / GST CSV Export Generator
// ============================================================================
function escapeCsvCell(value: string | number): string {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function slugifyCafeName(cafeName: string): string {
  const slug = (cafeName || 'brewos')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
  return slug || 'brewos';
}

export function buildGstCsvContent(bills: Bill[]): string {
  const headers = [
    'Date',
    'Bill / Invoice #',
    'Channel',
    'AggregatorOrderID',
    'Order Type',
    'GST_Liability_Type',
    'Direct_Taxable_INR',
    'Payable_CGST_INR',
    'Payable_SGST_INR',
    'ECO_Sec9_5_Sales_INR',
    'Parcel Charge',
    'Discount',
    'Grand Total',
    'Cash',
    'UPI',
    'Card',
    'Est_Aggregator_Commission_INR',
    'Est_Net_Payout_INR',
  ];

  const sorted = [...bills]
    .filter((b) => b.status === 'PAID')
    .sort((a, b) => (a.paid_at || a.created_at) - (b.paid_at || b.created_at));

  let sumDirectTaxable = 0;
  let sumCgst = 0;
  let sumSgst = 0;
  let sumEcoSales = 0;
  let sumParcel = 0;
  let sumDiscount = 0;
  let sumGrand = 0;
  let sumCash = 0;
  let sumUpi = 0;
  let sumCard = 0;
  let sumAggComm = 0;
  let sumAggPayout = 0;

  const rows: string[] = [headers.map(escapeCsvCell).join(',')];

  for (const bill of sorted) {
    const ts = bill.paid_at || bill.created_at;
    const dateStr = getLocalDateKey(ts);
    const channel = getOrderChannel(bill);
    const isAgg = isAggregatorChannel(channel);

    const channelLabel =
      channel === 'ZOMATO'
        ? 'Zomato'
        : channel === 'SWIGGY'
        ? 'Swiggy'
        : channel === 'ONLINE_TAKEAWAY'
        ? 'Online Takeaway'
        : channel === 'TAKEAWAY'
        ? 'Takeaway'
        : 'Dine-In';

    const orderTypeLabel = isAgg
      ? `${channelLabel}${bill.aggregatorOrderId ? ` #${bill.aggregatorOrderId}` : ''}`
      : isTakeawayOrder(bill)
      ? bill.token_number
        ? `Takeaway (${bill.token_number})`
        : 'Takeaway'
      : `Dine-In (${bill.table_id})`;

    const parcel = roundMoney(bill.parcel_charge || 0);
    const discount = roundMoney(bill.discount_amount || 0);
    const total = roundMoney(bill.total || 0);

    const directTaxable = isAgg ? 0 : getBillTaxableValue(bill);
    const cgst = isAgg ? 0 : roundMoney(bill.cgst_amount || 0);
    const sgst = isAgg ? 0 : roundMoney(bill.sgst_amount || 0);
    const ecoSec95Sales = isAgg ? total : 0;
    const splits = getNormalizedBillSplits(bill);

    let estComm = 0;
    let estPayout = 0;
    if (isAgg) {
      if (
        bill.estimatedCommissionInr !== undefined &&
        bill.estimatedNetPayoutInr !== undefined
      ) {
        estComm = roundMoney(bill.estimatedCommissionInr);
        estPayout = roundMoney(bill.estimatedNetPayoutInr);
      } else {
        const computed = computeAggregatorPayout(total, channel);
        estComm = computed.estimatedCommissionInr;
        estPayout = computed.estimatedNetPayoutInr;
      }
    }

    sumDirectTaxable = roundMoney(sumDirectTaxable + directTaxable);
    sumCgst = roundMoney(sumCgst + cgst);
    sumSgst = roundMoney(sumSgst + sgst);
    sumEcoSales = roundMoney(sumEcoSales + ecoSec95Sales);
    sumParcel = roundMoney(sumParcel + parcel);
    sumDiscount = roundMoney(sumDiscount + discount);
    sumGrand = roundMoney(sumGrand + total);
    sumCash = roundMoney(sumCash + splits.cash);
    sumUpi = roundMoney(sumUpi + splits.upi);
    sumCard = roundMoney(sumCard + splits.card);
    sumAggComm = roundMoney(sumAggComm + estComm);
    sumAggPayout = roundMoney(sumAggPayout + estPayout);

    rows.push(
      [
        dateStr,
        formatPrimaryInvoiceNumber(bill),
        channelLabel,
        bill.aggregatorOrderId || '',
        orderTypeLabel,
        isAgg ? 'ECO Sec 9(5)' : 'Direct Cafe',
        directTaxable.toFixed(2),
        cgst.toFixed(2),
        sgst.toFixed(2),
        ecoSec95Sales.toFixed(2),
        parcel.toFixed(2),
        discount.toFixed(2),
        total.toFixed(2),
        splits.cash.toFixed(2),
        splits.upi.toFixed(2),
        splits.card.toFixed(2),
        estComm.toFixed(2),
        estPayout.toFixed(2),
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  // Monthly Totals summary row
  rows.push(
    [
      'MONTHLY TOTALS',
      `${sorted.length} bills`,
      '',
      '',
      '',
      'Direct vs ECO Split',
      sumDirectTaxable.toFixed(2),
      sumCgst.toFixed(2),
      sumSgst.toFixed(2),
      sumEcoSales.toFixed(2),
      sumParcel.toFixed(2),
      sumDiscount.toFixed(2),
      sumGrand.toFixed(2),
      sumCash.toFixed(2),
      sumUpi.toFixed(2),
      sumCard.toFixed(2),
      sumAggComm.toFixed(2),
      sumAggPayout.toFixed(2),
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  return rows.join('\r\n');
}

export function triggerCsvDownload(filename: string, csvContent: string): void {
  const blob = new Blob([`\uFEFF${csvContent}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

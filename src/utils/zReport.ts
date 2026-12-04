import { AuditLog, Bill, CafeSettings, ExpenseDoc } from '../types/brewos';
import {
  formatINR,
  getLocalDateKey,
  getNormalizedBillSplits,
  isTakeawayOrder,
  roundMoney,
} from './billing';

export interface ZReportSummary {
  dateKey: string;
  isToday: boolean;
  openBillsCount: number;
  openBillsValue: number;
  totalPaidBills: number;
  dineInBillsCount: number;
  takeawayBillsCount: number;
  netItemSales: number;
  totalParcelCharges: number;
  totalDiscounts: number;
  cgstTotal: number;
  sgstTotal: number;
  totalGst: number;
  grandTotalCollected: number;
  cashInDrawer: number;
  upiReceived: number;
  cardReceived: number;
  cashExpensesTotal: number;
  upiExpensesTotal: number;
  totalExpenses: number;
  expectedNetCashInDrawer: number;
  cashExpenses: ExpenseDoc[];
  dayExpenses: ExpenseDoc[];
  voidedItemsCount: number;
  voidedValue: number;
}

export function computeZReportSummary(
  dateKey: string,
  allPaidBills: Bill[],
  allAuditLogs: AuditLog[],
  liveOpenBills: Bill[],
  allExpenses: ExpenseDoc[] = []
): ZReportSummary {
  const todayKey = getLocalDateKey();
  const isToday = dateKey === todayKey;

  const dayPaidBills = allPaidBills.filter(
    (b) =>
      b.status === 'PAID' &&
      getLocalDateKey(b.paid_at || b.created_at) === dateKey
  );
  const dayAuditLogs = allAuditLogs.filter(
    (a) =>
      (!a.action || a.action === 'VOID_ITEM') &&
      getLocalDateKey(a.created_at) === dateKey
  );
  const activeOpenBills = liveOpenBills.filter((b) => b.status === 'OPEN');
  const dayOpenBills = isToday
    ? activeOpenBills
    : activeOpenBills.filter((b) => getLocalDateKey(b.created_at) === dateKey);

  const dayExpenses = allExpenses
    .filter((e) => (e.date || getLocalDateKey(e.created_at)) === dateKey)
    .sort((a, b) => b.created_at - a.created_at);
  const cashExpenses = dayExpenses.filter((e) => e.payment_mode === 'Cash');
  const cashExpensesTotal = roundMoney(
    cashExpenses.reduce((sum, e) => sum + Math.max(0, Number(e.amount) || 0), 0)
  );
  const upiExpensesTotal = roundMoney(
    dayExpenses
      .filter((e) => e.payment_mode !== 'Cash')
      .reduce((sum, e) => sum + Math.max(0, Number(e.amount) || 0), 0)
  );
  const totalExpenses = roundMoney(cashExpensesTotal + upiExpensesTotal);

  let dineInBillsCount = 0;
  let takeawayBillsCount = 0;
  let netItemSales = 0;
  let totalParcelCharges = 0;
  let totalDiscounts = 0;
  let cgstTotal = 0;
  let sgstTotal = 0;
  let grandTotalCollected = 0;
  let cashInDrawer = 0;
  let upiReceived = 0;
  let cardReceived = 0;

  for (const b of dayPaidBills) {
    if (isTakeawayOrder(b)) {
      takeawayBillsCount += 1;
    } else {
      dineInBillsCount += 1;
    }
    netItemSales += b.subtotal || 0;
    totalParcelCharges += b.parcel_charge || 0;
    totalDiscounts += b.discount_amount || 0;
    cgstTotal += b.cgst_amount || 0;
    sgstTotal += b.sgst_amount || 0;
    grandTotalCollected += b.total || 0;

    const splits = getNormalizedBillSplits(b);
    cashInDrawer += splits.cash;
    upiReceived += splits.upi;
    cardReceived += splits.card;
  }

  let voidedValue = 0;
  for (const log of dayAuditLogs) {
    voidedValue += log.item_amount || 0;
  }

  const openBillsValue = roundMoney(
    dayOpenBills.reduce((sum, b) => sum + (b.total || 0), 0)
  );
  const roundedCashSales = roundMoney(cashInDrawer);
  const expectedNetCashInDrawer = roundMoney(roundedCashSales - cashExpensesTotal);

  return {
    dateKey,
    isToday,
    openBillsCount: dayOpenBills.length,
    openBillsValue,
    totalPaidBills: dayPaidBills.length,
    dineInBillsCount,
    takeawayBillsCount,
    netItemSales: roundMoney(netItemSales),
    totalParcelCharges: roundMoney(totalParcelCharges),
    totalDiscounts: roundMoney(totalDiscounts),
    cgstTotal: roundMoney(cgstTotal),
    sgstTotal: roundMoney(sgstTotal),
    totalGst: roundMoney(cgstTotal + sgstTotal),
    grandTotalCollected: roundMoney(grandTotalCollected),
    cashInDrawer: roundedCashSales,
    upiReceived: roundMoney(upiReceived),
    cardReceived: roundMoney(cardReceived),
    cashExpensesTotal,
    upiExpensesTotal,
    totalExpenses,
    expectedNetCashInDrawer,
    cashExpenses,
    dayExpenses,
    voidedItemsCount: dayAuditLogs.length,
    voidedValue: roundMoney(voidedValue),
  };
}

export function formatDisplayDate(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return dateKey;
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function normalizeIndianWhatsappNumber(raw?: string | null): string {
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) return `91${digits}`;
  if (digits.length > 10) return digits;
  return '';
}

export function buildZReportWhatsAppText(
  summary: ZReportSummary,
  settings: CafeSettings
): string {
  const displayDate = formatDisplayDate(summary.dateKey);
  const generatedTime = new Date().toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
  });

  const lines: string[] = [
    `📊 *DAY-END Z-REPORT — ${settings.cafeName}*`,
    `📅 Date: ${displayDate} · Generated ${generatedTime}`,
    `━━━━━━━━━━━━━━━━━━`,
    `🧾 *Sales Summary*`,
    `• Paid Bills: *${summary.totalPaidBills}* (Dine-In: ${summary.dineInBillsCount} | Takeaway: ${summary.takeawayBillsCount})`,
    `• Net Item Sales: ${formatINR(summary.netItemSales)}`,
    `• Parcel Charges: ${formatINR(summary.totalParcelCharges)}`,
    `• Discounts Given: -${formatINR(summary.totalDiscounts)}`,
    `• GST (CGST ${formatINR(summary.cgstTotal)} + SGST ${formatINR(summary.sgstTotal)}): ${formatINR(summary.totalGst)}`,
    `• *Grand Total Collected: ${formatINR(summary.grandTotalCollected)}*`,
    ``,
    `💳 *Payment & Cash Drawer Reconciliation*`,
    `• 💵 Cash Sales Collected: ${formatINR(summary.cashInDrawer)}`,
    `• 🧾 Less: Petty Cash Paid Out: -${formatINR(summary.cashExpensesTotal)}`,
    `• ✅ *Expected Net Cash in Drawer: ${formatINR(summary.expectedNetCashInDrawer)}*`,
    `• 📱 UPI Received: *${formatINR(summary.upiReceived)}*`,
    `• 💳 Card Received: *${formatINR(summary.cardReceived)}*`,
    summary.upiExpensesTotal > 0
      ? `• 📤 UPI / Other Expenses: ${formatINR(summary.upiExpensesTotal)}`
      : '',
    ``,
    `🛡️ *Loss & Control Check*`,
    `• Voided Items: ${summary.voidedItemsCount} (${formatINR(summary.voidedValue)})`,
  ].filter((line, idx, arr) => {
    if (line === '') return arr[idx + 1]?.startsWith('🛡️') || arr[idx + 1]?.startsWith('💳');
    return true;
  });

  if (summary.openBillsCount > 0) {
    lines.push(
      ``,
      `⚠️ *Open Bills Pending:* ${summary.openBillsCount} bills worth ${formatINR(summary.openBillsValue)}`
    );
  }

  lines.push(`━━━━━━━━━━━━━━━━━━`, `Powered by BrewOS`);
  return lines.join('\n');
}

export function buildZReportWhatsAppUrl(
  summary: ZReportSummary,
  settings: CafeSettings
): string {
  const text = buildZReportWhatsAppText(summary, settings);
  const targetPhone = normalizeIndianWhatsappNumber(settings.ownerWhatsappNumber);
  return `https://wa.me/${targetPhone}?text=${encodeURIComponent(text)}`;
}

export function buildZReportThermalText(
  summary: ZReportSummary,
  settings: CafeSettings
): string {
  const width = settings.receiptWidth === '58mm' ? 32 : 42;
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

  const lines: string[] = [
    center(settings.cafeName.toUpperCase()),
    center('DAY-END Z-REPORT'),
    center(formatDisplayDate(summary.dateKey)),
    eqDivider,
    row('Total Paid Bills', String(summary.totalPaidBills)),
    row('  Dine-In Bills', String(summary.dineInBillsCount)),
    row('  Takeaway Bills', String(summary.takeawayBillsCount)),
    divider,
    row('Net Item Sales', `Rs.${summary.netItemSales.toFixed(2)}`),
    row('Parcel Charges', `Rs.${summary.totalParcelCharges.toFixed(2)}`),
    row('Discounts Given', `-Rs.${summary.totalDiscounts.toFixed(2)}`),
    row('CGST (2.5%)', `Rs.${summary.cgstTotal.toFixed(2)}`),
    row('SGST (2.5%)', `Rs.${summary.sgstTotal.toFixed(2)}`),
    row('Total GST (5%)', `Rs.${summary.totalGst.toFixed(2)}`),
    eqDivider,
    row('GRAND TOTAL', `Rs.${summary.grandTotalCollected.toFixed(2)}`),
    eqDivider,
    'PAYMENT & CASH RECONCILIATION',
    row('Cash Sales Collected', `Rs.${summary.cashInDrawer.toFixed(2)}`),
    row('Less: Petty Cash Paid Out', `-Rs.${summary.cashExpensesTotal.toFixed(2)}`),
    row('EXPECTED NET CASH', `Rs.${summary.expectedNetCashInDrawer.toFixed(2)}`),
    divider,
    row('UPI Received', `Rs.${summary.upiReceived.toFixed(2)}`),
    row('Card Received', `Rs.${summary.cardReceived.toFixed(2)}`),
    summary.upiExpensesTotal > 0
      ? row('UPI Expenses Logged', `Rs.${summary.upiExpensesTotal.toFixed(2)}`)
      : '',
    divider,
    'LOSS & CONTROL',
    row('Voided Items', String(summary.voidedItemsCount)),
    row('Voided Value', `Rs.${summary.voidedValue.toFixed(2)}`),
    summary.openBillsCount > 0
      ? row('OPEN UNPAID BILLS', `${summary.openBillsCount} (Rs.${summary.openBillsValue.toFixed(2)})`)
      : '',
    eqDivider,
    center('Printed via BrewOS'),
    '\n\n',
  ].filter(Boolean);

  return lines.join('\n');
}

export function buildZReportRawBTUrl(
  summary: ZReportSummary,
  settings: CafeSettings
): string {
  const receiptText = buildZReportThermalText(summary, settings);
  const bytes = new TextEncoder().encode(receiptText);
  let binary = '';
  bytes.forEach((b) => {
    binary += String.fromCharCode(b);
  });
  return `rawbt:base64,${btoa(binary)}`;
}

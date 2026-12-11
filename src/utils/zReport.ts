import { AuditLog, Bill, CafeSettings, ExpenseDoc } from '../types/brewos';
import {
  computeAggregatorPayout,
  formatINR,
  getLocalDateKey,
  getNormalizedBillSplits,
  getOrderChannel,
  isAggregatorChannel,
  isTakeawayOrder,
  roundMoney,
} from './billing';
import { buildRawBTUrlFromText } from './thermalPrinter';

export interface ZReportSummary {
  dateKey: string;
  isToday: boolean;
  openBillsCount: number;
  openBillsValue: number;
  totalPaidBills: number;
  directBillsCount: number;
  dineInBillsCount: number;
  takeawayBillsCount: number;
  netItemSales: number;
  totalParcelCharges: number;
  totalDiscounts: number;
  cgstTotal: number;
  sgstTotal: number;
  totalGst: number;
  grandTotalCollected: number;
  directGrandTotalCollected: number;
  cashInDrawer: number;
  upiReceived: number;
  cardReceived: number;
  zomatoOrdersCount: number;
  zomatoGross: number;
  zomatoEstPayout: number;
  swiggyOrdersCount: number;
  swiggyGross: number;
  swiggyEstPayout: number;
  aggregatorOrdersCount: number;
  aggregatorGrossTotal: number;
  aggregatorCommissionTotal: number;
  aggregatorNetPayoutTotal: number;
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
  allExpenses: ExpenseDoc[] = [],
  cafeSettings?: CafeSettings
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
  let directGrandTotalCollected = 0;
  let cashInDrawer = 0;
  let upiReceived = 0;
  let cardReceived = 0;

  let zomatoOrdersCount = 0;
  let zomatoGross = 0;
  let zomatoEstPayout = 0;
  let swiggyOrdersCount = 0;
  let swiggyGross = 0;
  let swiggyEstPayout = 0;
  let aggregatorCommissionTotal = 0;

  for (const b of dayPaidBills) {
    const channel = getOrderChannel(b);
    const isAgg = isAggregatorChannel(channel);
    const billTotal = roundMoney(b.total || 0);

    netItemSales += b.subtotal || 0;
    totalParcelCharges += b.parcel_charge || 0;
    totalDiscounts += b.discount_amount || 0;
    grandTotalCollected += billTotal;

    if (isAgg) {
      const payout =
        b.estimatedCommissionInr !== undefined &&
        b.estimatedNetPayoutInr !== undefined
          ? {
              estimatedCommissionInr: roundMoney(b.estimatedCommissionInr),
              estimatedNetPayoutInr: roundMoney(b.estimatedNetPayoutInr),
            }
          : computeAggregatorPayout(billTotal, channel, cafeSettings);

      if (channel === 'ZOMATO') {
        zomatoOrdersCount += 1;
        zomatoGross += billTotal;
        zomatoEstPayout += payout.estimatedNetPayoutInr;
      } else {
        swiggyOrdersCount += 1;
        swiggyGross += billTotal;
        swiggyEstPayout += payout.estimatedNetPayoutInr;
      }
      aggregatorCommissionTotal += payout.estimatedCommissionInr;
    } else {
      if (isTakeawayOrder(b)) {
        takeawayBillsCount += 1;
      } else {
        dineInBillsCount += 1;
      }
      cgstTotal += b.cgst_amount || 0;
      sgstTotal += b.sgst_amount || 0;
      directGrandTotalCollected += billTotal;

      const splits = getNormalizedBillSplits(b);
      cashInDrawer += splits.cash;
      upiReceived += splits.upi;
      cardReceived += splits.card;
    }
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

  const roundedZomatoGross = roundMoney(zomatoGross);
  const roundedZomatoPayout = roundMoney(zomatoEstPayout);
  const roundedSwiggyGross = roundMoney(swiggyGross);
  const roundedSwiggyPayout = roundMoney(swiggyEstPayout);
  const aggregatorOrdersCount = zomatoOrdersCount + swiggyOrdersCount;
  const aggregatorGrossTotal = roundMoney(roundedZomatoGross + roundedSwiggyGross);
  const aggregatorNetPayoutTotal = roundMoney(roundedZomatoPayout + roundedSwiggyPayout);

  return {
    dateKey,
    isToday,
    openBillsCount: dayOpenBills.length,
    openBillsValue,
    totalPaidBills: dayPaidBills.length,
    directBillsCount: dineInBillsCount + takeawayBillsCount,
    dineInBillsCount,
    takeawayBillsCount,
    netItemSales: roundMoney(netItemSales),
    totalParcelCharges: roundMoney(totalParcelCharges),
    totalDiscounts: roundMoney(totalDiscounts),
    cgstTotal: roundMoney(cgstTotal),
    sgstTotal: roundMoney(sgstTotal),
    totalGst: roundMoney(cgstTotal + sgstTotal),
    grandTotalCollected: roundMoney(grandTotalCollected),
    directGrandTotalCollected: roundMoney(directGrandTotalCollected),
    cashInDrawer: roundedCashSales,
    upiReceived: roundMoney(upiReceived),
    cardReceived: roundMoney(cardReceived),
    zomatoOrdersCount,
    zomatoGross: roundedZomatoGross,
    zomatoEstPayout: roundedZomatoPayout,
    swiggyOrdersCount,
    swiggyGross: roundedSwiggyGross,
    swiggyEstPayout: roundedSwiggyPayout,
    aggregatorOrdersCount,
    aggregatorGrossTotal,
    aggregatorCommissionTotal: roundMoney(aggregatorCommissionTotal),
    aggregatorNetPayoutTotal,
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

  const channelBreakdown =
    summary.aggregatorOrdersCount > 0
      ? `Dine-In: ${summary.dineInBillsCount} | Takeaway: ${summary.takeawayBillsCount} | Delivery: ${summary.aggregatorOrdersCount}`
      : `Dine-In: ${summary.dineInBillsCount} | Takeaway: ${summary.takeawayBillsCount}`;

  const lines: string[] = [
    `📊 *DAY-END Z-REPORT — ${settings.cafeName}*`,
    `📅 Date: ${displayDate} · Generated ${generatedTime}`,
    `━━━━━━━━━━━━━━━━━━`,
    `🧾 *Sales Summary*`,
    `• Paid Bills: *${summary.totalPaidBills}* (${channelBreakdown})`,
    `• Net Item Sales: ${formatINR(summary.netItemSales)}`,
    `• Parcel Charges: ${formatINR(summary.totalParcelCharges)}`,
    `• Discounts Given: -${formatINR(summary.totalDiscounts)}`,
    `• Direct Cafe GST (CGST ${formatINR(summary.cgstTotal)} + SGST ${formatINR(summary.sgstTotal)}): ${formatINR(summary.totalGst)}`,
    `• *Total Business Volume: ${formatINR(summary.grandTotalCollected)}*`,
    ``,
    `💳 *Direct Collections & Cash Drawer*`,
    `• 💵 Cash Sales Collected: ${formatINR(summary.cashInDrawer)}`,
    `• 🧾 Less: Petty Cash Paid Out: -${formatINR(summary.cashExpensesTotal)}`,
    `• ✅ *Expected Net Cash in Drawer: ${formatINR(summary.expectedNetCashInDrawer)}*`,
    `• 📱 UPI Received: *${formatINR(summary.upiReceived)}*`,
    `• 💳 Card Received: *${formatINR(summary.cardReceived)}*`,
  ];

  if (summary.upiExpensesTotal > 0) {
    lines.push(`• 📤 UPI / Other Expenses: ${formatINR(summary.upiExpensesTotal)}`);
  }

  if (summary.aggregatorOrdersCount > 0) {
    lines.push(
      ``,
      `🛵 *Delivery Aggregator Receivables (Weekly Payout)*`,
      `• Zomato (${summary.zomatoOrdersCount}): ${formatINR(summary.zomatoGross)} gross · Est. Payout ${formatINR(summary.zomatoEstPayout)}`,
      `• Swiggy (${summary.swiggyOrdersCount}): ${formatINR(summary.swiggyGross)} gross · Est. Payout ${formatINR(summary.swiggyEstPayout)}`,
      `• *Est. Net Bank Payout: ${formatINR(summary.aggregatorNetPayoutTotal)}*`,
      `_Excluded from Cash Drawer — settled weekly to bank; GST handled u/s 9(5)._`
    );
  }

  lines.push(
    ``,
    `🛡️ *Loss & Control Check*`,
    `• Voided Items: ${summary.voidedItemsCount} (${formatINR(summary.voidedValue)})`
  );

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
    summary.aggregatorOrdersCount > 0
      ? row('  Zomato / Swiggy', `${summary.zomatoOrdersCount} / ${summary.swiggyOrdersCount}`)
      : '',
    divider,
    row('Net Item Sales', `Rs.${summary.netItemSales.toFixed(2)}`),
    row('Parcel Charges', `Rs.${summary.totalParcelCharges.toFixed(2)}`),
    row('Discounts Given', `-Rs.${summary.totalDiscounts.toFixed(2)}`),
    row('Direct CGST', `Rs.${summary.cgstTotal.toFixed(2)}`),
    row('Direct SGST', `Rs.${summary.sgstTotal.toFixed(2)}`),
    row('Total Direct GST', `Rs.${summary.totalGst.toFixed(2)}`),
    eqDivider,
    row('TOTAL VOLUME', `Rs.${summary.grandTotalCollected.toFixed(2)}`),
    eqDivider,
    'DIRECT CASH & COLLECTIONS',
    row('Cash Sales Collected', `Rs.${summary.cashInDrawer.toFixed(2)}`),
    row('Less: Petty Cash Paid Out', `-Rs.${summary.cashExpensesTotal.toFixed(2)}`),
    row('EXPECTED NET CASH', `Rs.${summary.expectedNetCashInDrawer.toFixed(2)}`),
    divider,
    row('UPI Received', `Rs.${summary.upiReceived.toFixed(2)}`),
    row('Card Received', `Rs.${summary.cardReceived.toFixed(2)}`),
    summary.upiExpensesTotal > 0
      ? row('UPI Expenses Logged', `Rs.${summary.upiExpensesTotal.toFixed(2)}`)
      : '',
  ];

  if (summary.aggregatorOrdersCount > 0) {
    lines.push(
      divider,
      'DELIVERY AGGREGATORS (WEEKLY)',
      row(`Zomato (${summary.zomatoOrdersCount}) Gross`, `Rs.${summary.zomatoGross.toFixed(2)}`),
      row(`Swiggy (${summary.swiggyOrdersCount}) Gross`, `Rs.${summary.swiggyGross.toFixed(2)}`),
      row('Est. Net Bank Payout', `Rs.${summary.aggregatorNetPayoutTotal.toFixed(2)}`),
      'Excluded from Cash Drawer; GST u/s 9(5)'
    );
  }

  lines.push(
    divider,
    'LOSS & CONTROL',
    row('Voided Items', String(summary.voidedItemsCount)),
    row('Voided Value', `Rs.${summary.voidedValue.toFixed(2)}`),
    summary.openBillsCount > 0
      ? row('OPEN UNPAID BILLS', `${summary.openBillsCount} (Rs.${summary.openBillsValue.toFixed(2)})`)
      : '',
    eqDivider,
    center('Printed via BrewOS'),
    '\n\n'
  );

  return lines.filter(Boolean).join('\n');
}

export function buildZReportRawBTUrl(
  summary: ZReportSummary,
  settings: CafeSettings
): string {
  const receiptText = buildZReportThermalText(summary, settings);
  return buildRawBTUrlFromText(receiptText);
}

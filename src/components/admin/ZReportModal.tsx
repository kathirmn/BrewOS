import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bike,
  Bluetooth,
  Calendar,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FileSpreadsheet,
  MessageCircle,
  Plus,
  Printer,
  RefreshCw,
  ShieldAlert,
  Wallet,
  X,
} from 'lucide-react';
import {
  AdminRole,
  AuditLog,
  Bill,
  CafeSettings,
  ExpenseDoc,
} from '../../types/brewos';
import {
  fetchAllPaidBillsForReportOnce,
  fetchAuditLogsForReportOnce,
  fetchExpensesByDateOnce,
} from '../../services/db';
import {
  formatINR,
  getLocalDateKey,
  resolveAggregatorConfig,
} from '../../utils/billing';
import {
  buildZReportThermalText,
  buildZReportWhatsAppText,
  buildZReportWhatsAppUrl,
  computeZReportSummary,
  formatDisplayDate,
  normalizeIndianWhatsappNumber,
} from '../../utils/zReport';
import {
  buildRawBTDirectSchemeUrl,
  getThermalPrintCapabilities,
  printViaBluetoothSerial,
  printViaDirectBluetooth,
  triggerRawBTPrint,
} from '../../utils/thermalPrinter';
import { PettyCashModal } from './PettyCashModal';

interface ZReportModalProps {
  settings: CafeSettings;
  openBills: Bill[];
  actorRole?: AdminRole;
  onClose: () => void;
}

export function ZReportModal({
  settings,
  openBills,
  actorRole = 'CASHIER',
  onClose,
}: ZReportModalProps) {
  const [selectedDate, setSelectedDate] = useState<string>(() => getLocalDateKey());
  const [paidBills, setPaidBills] = useState<Bill[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [dayExpenses, setDayExpenses] = useState<ExpenseDoc[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string>('');
  const [copied, setCopied] = useState<boolean>(false);
  const [showPettyCash, setShowPettyCash] = useState<boolean>(false);
  const [showCashExpenseList, setShowCashExpenseList] = useState<boolean>(false);
  const [rawBtBusy, setRawBtBusy] = useState<boolean>(false);
  const [rawBtNotice, setRawBtNotice] = useState<{
    tone: 'success' | 'warn' | 'error';
    message: string;
    showFallbacks?: boolean;
  } | null>(null);

  const loadReportData = useCallback(async (targetDateKey: string) => {
    setLoading(true);
    setError('');
    try {
      const [billsData, auditsData, expensesData] = await Promise.all([
        fetchAllPaidBillsForReportOnce(500),
        fetchAuditLogsForReportOnce(250),
        fetchExpensesByDateOnce(targetDateKey),
      ]);
      setPaidBills(billsData);
      setAuditLogs(auditsData);
      setDayExpenses(expensesData);
    } catch {
      setError('Could not load daily closing data. Check connection and try Refresh.');
    } finally {
      setLoading(false);
    }
  }, []);

  // Strictly on-demand fetch on modal open or date change (ZERO onSnapshot listeners)
  useEffect(() => {
    void loadReportData(selectedDate);
  }, [loadReportData, selectedDate]);

  useEffect(() => {
    if (showPettyCash) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, showPettyCash]);

  const summary = useMemo(
    () =>
      computeZReportSummary(
        selectedDate,
        paidBills,
        auditLogs,
        openBills,
        dayExpenses,
        settings
      ),
    [selectedDate, paidBills, auditLogs, openBills, dayExpenses, settings]
  );

  const showAggregatorCard = useMemo(
    () =>
      summary.aggregatorOrdersCount > 0 || resolveAggregatorConfig(settings).enabled,
    [summary.aggregatorOrdersCount, settings]
  );

  const whatsAppUrl = useMemo(
    () => buildZReportWhatsAppUrl(summary, settings),
    [summary, settings]
  );

  const thermalText = useMemo(
    () => buildZReportThermalText(summary, settings),
    [summary, settings]
  );

  const directRawBtSchemeUrl = useMemo(
    () => buildRawBTDirectSchemeUrl(thermalText),
    [thermalText]
  );

  const printCaps = useMemo(() => getThermalPrintCapabilities(), []);

  const handleZReportRawBt = async () => {
    if (rawBtBusy) return;
    setRawBtBusy(true);
    setRawBtNotice(null);
    try {
      const res = await triggerRawBTPrint(thermalText);
      setRawBtNotice({
        tone: res.launched ? 'success' : 'warn',
        message: res.message,
        showFallbacks: !res.launched,
      });
    } finally {
      setRawBtBusy(false);
    }
  };

  const handleZReportDirectBt = async () => {
    if (rawBtBusy) return;
    setRawBtBusy(true);
    setRawBtNotice(null);
    try {
      const res = await printViaDirectBluetooth(thermalText);
      setRawBtNotice({
        tone: res.ok ? 'success' : 'error',
        message: res.ok
          ? `Z-Report printed to ${res.deviceName || 'Bluetooth Printer'}.`
          : res.error || 'Direct Bluetooth print failed.',
      });
    } finally {
      setRawBtBusy(false);
    }
  };

  const handleZReportSerial = async () => {
    if (rawBtBusy) return;
    setRawBtBusy(true);
    setRawBtNotice(null);
    try {
      const res = await printViaBluetoothSerial(thermalText);
      setRawBtNotice({
        tone: res.ok ? 'success' : 'error',
        message: res.ok
          ? 'Z-Report sent to Bluetooth COM port printer.'
          : res.error || 'Bluetooth COM port print failed.',
      });
    } finally {
      setRawBtBusy(false);
    }
  };

  const handleCopyText = async () => {
    const text = buildZReportWhatsAppText(summary, settings);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2400);
    } catch {
      // Fallback textarea copy for older mobile WebViews
      const el = document.createElement('textarea');
      el.value = text;
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2400);
    }
  };

  const ownerWaNormalized = normalizeIndianWhatsappNumber(
    settings.ownerWhatsappNumber
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Day-End Z-Report"
    >
      {/* Print-only compact 80mm/58mm Z-Report payload */}
      <div
        className={`hidden print-only ${
          settings.receiptWidth === '58mm'
            ? 'thermal-receipt-58'
            : 'thermal-receipt-80'
        }`}
      >
        <pre className="whitespace-pre-wrap font-mono m-0">{thermalText}</pre>
      </div>

      {/* Screen Modal */}
      <div className="no-print w-full max-w-2xl bg-white rounded-2xl border border-[#E7E2D8] shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#EAE4D9] bg-[#FAF8F4] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[#1C1613] text-white flex items-center justify-center shrink-0">
              <FileSpreadsheet className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-bold text-[#1C1613] truncate">
                Day-End Z-Report
              </h2>
              <p className="text-xs text-[#6E6359] truncate">
                {formatDisplayDate(selectedDate)} · On-demand reconciliation
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Z-Report"
            className="min-h-[44px] min-w-[44px] rounded-xl hover:bg-[#EAE4D9] flex items-center justify-center text-[#6E6359]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Date Selector & Refresh Toolbar */}
        <div className="px-5 py-3 border-b border-[#EAE4D9] bg-white flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <Calendar className="w-4 h-4 text-[#9A4D1A] shrink-0" />
            <input
              type="date"
              value={selectedDate}
              max={getLocalDateKey()}
              onChange={(e) => {
                if (e.target.value) {
                  setSelectedDate(e.target.value);
                }
              }}
              aria-label="Select Z-Report date"
              className="min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-xs font-semibold text-[#1C1613]"
            />
            {selectedDate !== getLocalDateKey() && (
              <button
                type="button"
                onClick={() => setSelectedDate(getLocalDateKey())}
                className="min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FAF8F4] text-xs font-semibold text-brand-accent"
              >
                Today
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowPettyCash(true)}
              className="min-h-[44px] px-3.5 rounded-xl border border-brand-accent-soft bg-brand-accent-soft text-brand-accent text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Log Petty Cash</span>
            </button>

            <button
              type="button"
              disabled={loading}
              onClick={() => void loadReportData(selectedDate)}
              className="min-h-[44px] px-3.5 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-xs font-semibold text-[#1C1613] flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Scrollable Financial Summary */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 bg-[#F7F5F0]">
          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-[#B91C1C]">
              {error}
            </div>
          )}

          {/* Open Bills Warning Banner */}
          {summary.isToday && summary.openBillsCount > 0 && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 flex items-start gap-2.5 text-amber-950">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <p className="text-xs font-semibold leading-relaxed">
                {summary.openBillsCount}{' '}
                {summary.openBillsCount === 1 ? 'bill' : 'bills'} worth{' '}
                <span className="font-mono font-bold tabular-nums">
                  {formatINR(summary.openBillsValue)}
                </span>{' '}
                {summary.openBillsCount === 1 ? 'is' : 'are'} still open — settle them before closing the day.
              </p>
            </div>
          )}

          {loading ? (
            <div className="bg-white rounded-2xl border border-[#E7E2D8] p-10 text-center space-y-2">
              <div className="w-7 h-7 rounded-full border-2 border-[#9A4D1A] border-t-transparent animate-spin mx-auto" />
              <p className="text-xs text-[#6E6359]">Reconciling daily bills &amp; splits...</p>
            </div>
          ) : (
            <>
              {/* Hero Grand Total Collected */}
              <div className="bg-[#1C1613] text-[#F7F5F0] rounded-2xl p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-xs text-[#CFC7B9]">Grand Total Collected</p>
                  <p className="font-mono text-3xl font-bold tabular-nums mt-0.5">
                    {formatINR(summary.grandTotalCollected)}
                  </p>
                </div>
                <div className="text-right">
                  <p className="font-mono text-sm font-bold tabular-nums">
                    {summary.totalPaidBills} Paid{' '}
                    {summary.totalPaidBills === 1 ? 'Bill' : 'Bills'}
                  </p>
                  <p className="text-xs text-[#CFC7B9] mt-0.5">
                    Dine-In: <strong className="text-white">{summary.dineInBillsCount}</strong> · Takeaway:{' '}
                    <strong className="text-white">{summary.takeawayBillsCount}</strong>
                    {summary.aggregatorOrdersCount > 0 && (
                      <>
                        {' '}· Delivery:{' '}
                        <strong className="text-white">{summary.aggregatorOrdersCount}</strong>
                      </>
                    )}
                  </p>
                </div>
              </div>

              {/* Payment Mode & Cash Drawer Reconciliation (Honors Splits & Petty Cash) */}
              <section className="bg-white rounded-2xl border border-[#E7E2D8] p-4 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-[#1C1613]">
                      Payment Mode &amp; Cash Drawer Reconciliation
                    </h3>
                    <p className="text-xs text-[#6E6359]">
                      Includes Split bill portions and petty cash paid out from the drawer.
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div className="rounded-xl bg-[#FAF8F4] border border-[#EAE4D9] p-3">
                    <p className="text-xs font-semibold text-[#6E6359]">
                      Cash Sales Collected
                    </p>
                    <p className="font-mono text-lg font-bold text-[#1C1613] tabular-nums mt-1">
                      {formatINR(summary.cashInDrawer)}
                    </p>
                  </div>
                  <div className="rounded-xl bg-[#ECFDF5] border border-emerald-200 p-3">
                    <p className="text-xs font-semibold text-[#15803D]">
                      UPI Received
                    </p>
                    <p className="font-mono text-lg font-bold text-[#15803D] tabular-nums mt-1">
                      {formatINR(summary.upiReceived)}
                    </p>
                  </div>
                  <div className="rounded-xl bg-[#FAF8F4] border border-[#EAE4D9] p-3">
                    <p className="text-xs font-semibold text-[#6E6359]">
                      Card Received
                    </p>
                    <p className="font-mono text-lg font-bold text-[#1C1613] tabular-nums mt-1">
                      {formatINR(summary.cardReceived)}
                    </p>
                  </div>
                </div>

                {/* Cash Drawer Net Reconciliation Box */}
                <div className="rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] p-3.5 space-y-2">
                  <div className="flex items-center justify-between text-xs text-[#6E6359]">
                    <span>Cash Sales Collected</span>
                    <span className="font-mono font-semibold text-[#1C1613] tabular-nums">
                      {formatINR(summary.cashInDrawer)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-xs text-[#B91C1C]">
                    <span className="flex items-center gap-1.5">
                      <Wallet className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        Less: Petty Cash Paid Out ({summary.cashExpenses.length})
                      </span>
                    </span>
                    <span className="font-mono font-semibold tabular-nums">
                      -{formatINR(summary.cashExpensesTotal)}
                    </span>
                  </div>
                  {summary.upiExpensesTotal > 0 && (
                    <div className="flex items-center justify-between text-[11px] text-[#6E6359]">
                      <span>Other Expenses Paid via UPI (excluded from drawer)</span>
                      <span className="font-mono tabular-nums">
                        {formatINR(summary.upiExpensesTotal)}
                      </span>
                    </div>
                  )}
                  <div className="pt-2 border-t border-[#E2DACD] flex items-center justify-between gap-2">
                    <span className="text-xs sm:text-sm font-bold text-[#1C1613]">
                      Expected Net Cash in Drawer
                    </span>
                    <span className="font-mono text-base sm:text-lg font-bold text-[#15803D] tabular-nums">
                      {formatINR(summary.expectedNetCashInDrawer)}
                    </span>
                  </div>

                  {summary.cashExpenses.length > 0 && (
                    <div className="pt-1">
                      <button
                        type="button"
                        onClick={() => setShowCashExpenseList((v) => !v)}
                        className="text-xs font-semibold text-brand-accent flex items-center gap-1 hover:underline"
                      >
                        {showCashExpenseList ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {showCashExpenseList
                            ? 'Hide petty cash breakdown'
                            : `View ${summary.cashExpenses.length} petty cash ${
                                summary.cashExpenses.length === 1 ? 'entry' : 'entries'
                              }`}
                        </span>
                      </button>

                      {showCashExpenseList && (
                        <ul className="mt-2 space-y-1.5 pt-2 border-t border-[#EAE4D9]">
                          {summary.cashExpenses.map((exp) => (
                            <li
                              key={exp.id}
                              className="flex items-center justify-between gap-2 text-xs text-[#6E6359]"
                            >
                              <span className="truncate">
                                <strong className="text-[#1C1613]">{exp.category}</strong>
                                {exp.note ? ` · ${exp.note}` : ''}
                              </span>
                              <span className="font-mono font-semibold text-[#B91C1C] tabular-nums shrink-0">
                                -{formatINR(exp.amount)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              </section>

              {/* Delivery Aggregator Receivables (Isolated Weekly Bank Payout) */}
              {showAggregatorCard && (
                <section className="bg-white rounded-2xl border border-[#E7E2D8] p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Bike className="w-4 h-4 text-[#E23744] shrink-0" />
                      <div>
                        <h3 className="text-sm font-bold text-[#1C1613]">
                          Delivery Aggregator Receivables (Weekly Payout)
                        </h3>
                        <p className="text-xs text-[#6E6359]">
                          Excluded from Cash Drawer — settled weekly to bank; GST handled u/s 9(5).
                        </p>
                      </div>
                    </div>
                    <span className="font-mono text-xs font-bold text-[#1C1613] tabular-nums">
                      {summary.aggregatorOrdersCount}{' '}
                      {summary.aggregatorOrdersCount === 1 ? 'order' : 'orders'}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div className="rounded-xl border border-[#EAE4D9] bg-[#FAF8F4] p-3 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#E23744] text-white text-[11px] font-bold">
                          ZOMATO
                        </span>
                        <span className="font-mono text-xs text-[#6E6359] tabular-nums">
                          {summary.zomatoOrdersCount} orders
                        </span>
                      </div>
                      <div className="flex items-baseline justify-between pt-1 text-xs">
                        <span className="text-[#6E6359]">Gross Sales</span>
                        <span className="font-mono font-bold text-[#1C1613] tabular-nums">
                          {formatINR(summary.zomatoGross)}
                        </span>
                      </div>
                      <div className="flex items-baseline justify-between text-xs">
                        <span className="text-[#6E6359]">Est. Net Payout</span>
                        <span className="font-mono font-bold text-[#15803D] tabular-nums">
                          {formatINR(summary.zomatoEstPayout)}
                        </span>
                      </div>
                    </div>

                    <div className="rounded-xl border border-[#EAE4D9] bg-[#FAF8F4] p-3 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#FC8019] text-white text-[11px] font-bold">
                          SWIGGY
                        </span>
                        <span className="font-mono text-xs text-[#6E6359] tabular-nums">
                          {summary.swiggyOrdersCount} orders
                        </span>
                      </div>
                      <div className="flex items-baseline justify-between pt-1 text-xs">
                        <span className="text-[#6E6359]">Gross Sales</span>
                        <span className="font-mono font-bold text-[#1C1613] tabular-nums">
                          {formatINR(summary.swiggyGross)}
                        </span>
                      </div>
                      <div className="flex items-baseline justify-between text-xs">
                        <span className="text-[#6E6359]">Est. Net Payout</span>
                        <span className="font-mono font-bold text-[#15803D] tabular-nums">
                          {formatINR(summary.swiggyEstPayout)}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-xl border border-[#EAE4D9] bg-[#FAF8F4] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-[#6E6359]">
                      Est. Commission:{' '}
                      <strong className="font-mono text-[#B91C1C] tabular-nums">
                        -{formatINR(summary.aggregatorCommissionTotal)}
                      </strong>
                    </span>
                    <span className="font-bold text-[#15803D]">
                      Total Est. Net Bank Payout:{' '}
                      <span className="font-mono tabular-nums">
                        {formatINR(summary.aggregatorNetPayoutTotal)}
                      </span>
                    </span>
                  </div>
                </section>
              )}

              {/* Sales & Tax Breakdown */}
              <section className="bg-white rounded-2xl border border-[#E7E2D8] p-4 space-y-2.5">
                <h3 className="text-sm font-bold text-[#1C1613]">Sales &amp; Tax Summary</h3>
                <div className="space-y-1.5 text-xs text-[#6E6359]">
                  <div className="flex justify-between">
                    <span>Net Item Sales</span>
                    <span className="font-mono font-semibold text-[#1C1613] tabular-nums">
                      {formatINR(summary.netItemSales)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Total Parcel Charges</span>
                    <span className="font-mono font-semibold text-[#1C1613] tabular-nums">
                      {formatINR(summary.totalParcelCharges)}
                    </span>
                  </div>
                  <div className="flex justify-between text-[#15803D]">
                    <span>Total Discounts Given</span>
                    <span className="font-mono font-semibold tabular-nums">
                      -{formatINR(summary.totalDiscounts)}
                    </span>
                  </div>
                  <div className="flex justify-between pt-1.5 border-t border-[#F0EBE2]">
                    <span>Direct Cafe CGST</span>
                    <span className="font-mono tabular-nums text-[#1C1613]">
                      {formatINR(summary.cgstTotal)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Direct Cafe SGST</span>
                    <span className="font-mono tabular-nums text-[#1C1613]">
                      {formatINR(summary.sgstTotal)}
                    </span>
                  </div>
                  <div className="flex justify-between font-semibold text-[#1C1613]">
                    <span>
                      Total Direct GST
                      {summary.aggregatorOrdersCount > 0 ? ' (Sec 9(5) excl.)' : ''}
                    </span>
                    <span className="font-mono tabular-nums">
                      {formatINR(summary.totalGst)}
                    </span>
                  </div>
                  <div className="flex justify-between text-sm font-bold text-[#1C1613] pt-2 border-t border-[#EAE4D9]">
                    <span>Grand Total Sales (All Channels)</span>
                    <span className="font-mono tabular-nums">
                      {formatINR(summary.grandTotalCollected)}
                    </span>
                  </div>
                </div>
              </section>

              {/* Loss & Control Check */}
              <section className="bg-white rounded-2xl border border-[#E7E2D8] p-4 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                      summary.voidedItemsCount > 0
                        ? 'bg-rose-50 text-[#B91C1C]'
                        : 'bg-emerald-50 text-[#15803D]'
                    }`}
                  >
                    <ShieldAlert className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-sm font-bold text-[#1C1613]">
                      Loss &amp; Control Check
                    </h3>
                    <p className="text-xs text-[#6E6359]">
                      Voided line items logged in Audit for {selectedDate}
                    </p>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <p className="font-mono text-sm font-bold text-[#1C1613] tabular-nums">
                    {summary.voidedItemsCount} voids
                  </p>
                  <p className="font-mono text-xs font-semibold text-[#B91C1C] tabular-nums">
                    {formatINR(summary.voidedValue)}
                  </p>
                </div>
              </section>
            </>
          )}
        </div>

        {/* Sticky 1-Tap Closing Actions */}
        <div className="p-4 border-t border-[#EAE4D9] bg-white space-y-2.5">
          <a
            href={whatsAppUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="w-full min-h-[48px] px-4 rounded-xl bg-[#15803D] hover:bg-[#166534] text-white text-sm font-bold flex items-center justify-center gap-2 transition-colors"
          >
            <MessageCircle className="w-4 h-4 shrink-0" />
            <span>
              Send Z-Report to Owner (WhatsApp)
              {ownerWaNormalized ? '' : ' · Choose Contact'}
            </span>
          </a>

          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => void handleCopyText()}
              className="min-h-[44px] px-2.5 rounded-xl border border-[#D8D0C3] bg-[#FAF8F4] hover:bg-[#F3EFE8] text-xs font-semibold text-[#1C1613] flex items-center justify-center gap-1.5"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-[#15803D]" />
                  <span className="text-[#15803D]">Copied!</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy Report</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => window.print()}
              className="min-h-[44px] px-2.5 rounded-xl bg-[#1C1613] hover:bg-[#322721] text-white text-xs font-semibold flex items-center justify-center gap-1.5"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print {settings.receiptWidth}</span>
            </button>

            <button
              type="button"
              disabled={rawBtBusy}
              onClick={() => void handleZReportRawBt()}
              className="min-h-[44px] px-2.5 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] disabled:opacity-50 text-xs font-semibold text-[#1C1613] flex items-center justify-center gap-1.5"
            >
              <Bluetooth className="w-3.5 h-3.5 text-[#9A4D1A]" />
              <span>{rawBtBusy ? 'Sending...' : 'RawBT'}</span>
            </button>
          </div>

          {rawBtNotice && (
            <div
              role="status"
              className={`rounded-xl border px-3 py-2.5 text-xs space-y-2 ${
                rawBtNotice.tone === 'success'
                  ? 'bg-[#ECFDF5] border-emerald-200 text-[#14532D]'
                  : rawBtNotice.tone === 'warn'
                  ? 'bg-[#FFFBEB] border-amber-200 text-[#92400E]'
                  : 'bg-rose-50 border-rose-200 text-[#991B1B]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <p className="font-medium leading-relaxed">{rawBtNotice.message}</p>
                <button
                  type="button"
                  onClick={() => setRawBtNotice(null)}
                  aria-label="Dismiss print status"
                  className="p-0.5 rounded hover:bg-black/5 shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              {rawBtNotice.showFallbacks && (
                <div className="flex flex-wrap items-center gap-2">
                  {printCaps.platform === 'android' && (
                    <a
                      href={directRawBtSchemeUrl}
                      className="inline-flex items-center px-2.5 py-1.5 rounded-lg bg-[#9A4D1A] text-white font-semibold"
                    >
                      Try rawbt:// Link
                    </a>
                  )}
                  {printCaps.supportsWebBluetooth && (
                    <button
                      type="button"
                      disabled={rawBtBusy}
                      onClick={() => void handleZReportDirectBt()}
                      className="inline-flex items-center px-2.5 py-1.5 rounded-lg border border-[#D8D0C3] bg-white text-[#1C1613] font-semibold"
                    >
                      Direct Bluetooth (BLE)
                    </button>
                  )}
                  {printCaps.supportsWebSerial && (
                    <button
                      type="button"
                      disabled={rawBtBusy}
                      onClick={() => void handleZReportSerial()}
                      className="inline-flex items-center px-2.5 py-1.5 rounded-lg border border-[#D8D0C3] bg-white text-[#1C1613] font-semibold"
                    >
                      Bluetooth COM Port
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {showPettyCash && (
        <PettyCashModal
          actorRole={actorRole}
          initialDateKey={selectedDate}
          onClose={() => setShowPettyCash(false)}
          onChanged={() => void loadReportData(selectedDate)}
        />
      )}
    </div>
  );
}

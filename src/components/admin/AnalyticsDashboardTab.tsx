import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bike,
  Check,
  Clock,
  Coffee,
  Database,
  Download,
  Flame,
  MessageCircle,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  TrendingUp,
  Users,
} from 'lucide-react';
import {
  AuditLog,
  CafeDoc,
  CustomerProfileDoc,
  DailySummaryDoc,
} from '../../types/brewos';
import {
  fetchAuditLogsPage,
  fetchDailySummariesRangeOnce,
  fetchPaidBillsForMonthOnce,
  fetchTopCustomersOnce,
  IS_FIREBASE_LIVE,
  PaginatedResult,
  seedSevenDaySampleOrdersOnce,
  updateCafeDoc,
} from '../../services/db';
import {
  aggregateDailySummaries,
  AnalyticsRangePreset,
  buildCustomerOutreachWhatsAppUrl,
  buildGstCsvContent,
  DEFAULT_MISSING_REGULAR_WHATSAPP_TEMPLATE,
  DEFAULT_VIP_WHATSAPP_TEMPLATE,
  filterMissingRegulars,
  getAnalyticsDateBounds,
  getDaysSinceTimestamp,
  getLocalMonthKey,
  HEATMAP_DAYS,
  HEATMAP_HOURS,
  slugifyCafeName,
  triggerCsvDownload,
} from '../../utils/analytics';
import { usePortalData } from '../../context/PortalDataProvider';
import { formatINR, resolveAggregatorConfig } from '../../utils/billing';
import { computeDishCogs } from '../../utils/inventoryMath';

type AnalyticsSubTab = 'OVERVIEW' | 'MENU' | 'VIP' | 'GST';

const RANGE_OPTIONS: Array<{ id: AnalyticsRangePreset; label: string }> = [
  { id: 'TODAY', label: 'Today' },
  { id: '7D', label: '7 Days' },
  { id: '30D', label: '30 Days' },
  { id: 'THIS_MONTH', label: 'This Month' },
];

function formatHourAxis(hour24: number): string {
  if (hour24 === 12) return '12p';
  return hour24 > 12 ? `${hour24 - 12}p` : `${hour24}a`;
}

function formatHourRangeLong(hour24: number): string {
  const fmt = (h: number) => {
    const mod = h % 24;
    if (mod === 0) return '12 AM';
    if (mod === 12) return '12 PM';
    return mod > 12 ? `${mod - 12} PM` : `${mod} AM`;
  };
  return `${fmt(hour24)} – ${fmt(hour24 + 1)}`;
}

function getHeatmapCellStyle(value: number, max: number): string {
  if (value <= 0 || max <= 0) {
    return 'bg-[#F5F1EA] text-[#A3988C] border-[#EBE5DB]';
  }
  const ratio = value / max;
  if (ratio < 0.25) {
    return 'bg-[#F5E6D3] text-[#7A3B12] border-[#EBD4B8]';
  }
  if (ratio < 0.55) {
    return 'bg-[#E3B483] text-[#3F1E09] border-[#D9A26A]';
  }
  if (ratio < 0.8) {
    return 'bg-[#B86426] text-white border-[#A3541C]';
  }
  return 'bg-[#6E300D] text-white border-[#572409]';
}

function getSlaBadge(breachPct: number, count: number): {
  label: string;
  className: string;
  barClass: string;
} {
  if (count === 0) {
    return {
      label: 'No tickets yet',
      className: 'text-[#6E6359] bg-[#F5F1EA]',
      barClass: 'bg-[#D6CFC3]',
    };
  }
  if (breachPct < 10) {
    return {
      label: 'On Target',
      className: 'text-[#15803D] bg-[#ECFDF3]',
      barClass: 'bg-[#15803D]',
    };
  }
  if (breachPct <= 20) {
    return {
      label: 'Watch SLA',
      className: 'text-[#B45309] bg-[#FEF3C7]',
      barClass: 'bg-[#D97706]',
    };
  }
  return {
    label: 'Slow Queue',
    className: 'text-[#B91C1C] bg-[#FEE2E2]',
    barClass: 'bg-[#B91C1C]',
  };
}

export function AnalyticsDashboardTab({
  cafe,
  onNavigateSettings,
}: {
  cafe: CafeDoc;
  onNavigateSettings?: () => void;
}) {
  const { cafeInventory } = usePortalData();

  // Confirmed Phase 1 preference: Default to Last 7 Days (rich heatmap, max 7 reads)
  const [rangePreset, setRangePreset] = useState<AnalyticsRangePreset>('7D');
  const [subTab, setSubTab] = useState<AnalyticsSubTab>('OVERVIEW');

  const recipeMarginInsights = useMemo(() => {
    const mapped: Array<{
      id: string;
      name: string;
      category: string;
      price: number;
      costInr: number;
      marginInr: number;
      marginPercent: number;
    }> = [];
    for (const item of cafe.menuItems) {
      const cogs = computeDishCogs(item, cafeInventory);
      if (!cogs.hasRecipe) continue;
      mapped.push({
        id: item.id,
        name: item.name,
        category: item.category,
        price: item.price,
        costInr: cogs.costInr,
        marginInr: cogs.marginInr,
        marginPercent: cogs.marginPercent,
      });
    }
    const highestMargin = [...mapped]
      .sort((a, b) => b.marginPercent - a.marginPercent || b.marginInr - a.marginInr)
      .slice(0, 5);
    const lowMarginWatchlist = mapped
      .filter((m) => m.marginPercent < 55)
      .sort((a, b) => a.marginPercent - b.marginPercent)
      .slice(0, 8);
    const avgMarginPct =
      mapped.length > 0
        ? Math.round(mapped.reduce((sum, m) => sum + m.marginPercent, 0) / mapped.length)
        : 0;
    return {
      mappedCount: mapped.length,
      totalCount: cafe.menuItems.length,
      avgMarginPct,
      highestMargin,
      lowMarginWatchlist,
    };
  }, [cafe.menuItems, cafeInventory]);

  const [summaries, setSummaries] = useState<DailySummaryDoc[]>([]);
  const [loadingSummaries, setLoadingSummaries] = useState(true);
  const [lastDocsRead, setLastDocsRead] = useState(0);

  // Interactive heatmap selection
  const [selectedCell, setSelectedCell] = useState<{
    dayLabel: string;
    hour: number;
    count: number;
  } | null>(null);

  // Sub-Tab B: Menu & Pairings state
  const [showAllCategories, setShowAllCategories] = useState(false);
  const [togglingUpsellId, setTogglingUpsellId] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState('');

  // Sub-Tab C: VIP & Retention state (strictly lazy-loaded on tab open)
  const [customers, setCustomers] = useState<CustomerProfileDoc[]>([]);
  const [customersLoaded, setCustomersLoaded] = useState(false);
  const [loadingCustomers, setLoadingCustomers] = useState(false);

  // Sub-Tab D: GST Export & Void Audit Log state (strictly on-demand)
  const [selectedMonth, setSelectedMonth] = useState(() => getLocalMonthKey());
  const [exportingCsv, setExportingCsv] = useState(false);
  const [exportMessage, setExportMessage] = useState('');

  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [auditCursor, setAuditCursor] = useState<PaginatedResult<AuditLog>['cursor']>(null);
  const [auditHasMore, setAuditHasMore] = useState(false);
  const [auditLoaded, setAuditLoaded] = useState(false);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [seedingSample, setSeedingSample] = useState(false);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((prev) => (prev === msg ? '' : prev));
    }, 3200);
  };

  // On-demand single-field range query on dailySummaries (0 onSnapshot)
  const loadSummaries = async (preset: AnalyticsRangePreset) => {
    setLoadingSummaries(true);
    setSelectedCell(null);
    try {
      const { startDate, endDate } = getAnalyticsDateBounds(preset);
      const docs = await fetchDailySummariesRangeOnce(startDate, endDate);
      setSummaries(docs);
      setLastDocsRead(docs.length);
    } finally {
      setLoadingSummaries(false);
    }
  };

  useEffect(() => {
    void loadSummaries(rangePreset);
  }, [rangePreset]);

  // Lazy-load customers ONLY when Owner opens VIP & Retention sub-tab
  const loadCustomersOnDemand = async () => {
    setLoadingCustomers(true);
    try {
      const list = await fetchTopCustomersOnce(150);
      setCustomers(list);
      setCustomersLoaded(true);
    } finally {
      setLoadingCustomers(false);
    }
  };

  useEffect(() => {
    if (subTab === 'VIP' && !customersLoaded && !loadingCustomers) {
      void loadCustomersOnDemand();
    }
  }, [subTab, customersLoaded, loadingCustomers]);

  // Lazy-load void audit logs ONLY when Owner opens GST Export & Audit sub-tab
  const loadAuditLogs = async (reset: boolean) => {
    setLoadingAudit(true);
    try {
      const page = await fetchAuditLogsPage(50, reset ? null : auditCursor);
      setAuditLogs((prev) => (reset ? page.items : [...prev, ...page.items]));
      setAuditCursor(page.cursor);
      setAuditHasMore(page.hasMore);
      setAuditLoaded(true);
    } finally {
      setLoadingAudit(false);
    }
  };

  useEffect(() => {
    if (subTab === 'GST' && !auditLoaded && !loadingAudit) {
      void loadAuditLogs(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subTab, auditLoaded]);

  const analytics = useMemo(() => aggregateDailySummaries(summaries), [summaries]);

  const menuItemById = useMemo(() => {
    const map = new Map<string, CafeDoc['menuItems'][number]>();
    for (const item of cafe.menuItems) {
      map.set(item.id, item);
    }
    return map;
  }, [cafe.menuItems]);

  const handleTogglePairingUpsell = async (itemId: string, itemName: string) => {
    const target = menuItemById.get(itemId);
    if (!target) {
      showToast(`${itemName} is no longer in the active menu.`);
      return;
    }
    setTogglingUpsellId(itemId);
    try {
      const nextVal = !target.isUpsell;
      const nextMenu = cafe.menuItems.map((m) =>
        m.id === itemId ? { ...m, isUpsell: nextVal } : m
      );
      await updateCafeDoc({ menuItems: nextMenu });
      showToast(
        nextVal
          ? `Added "${target.name}" to Customer Cart Upsells`
          : `Removed "${target.name}" from Cart Upsells`
      );
    } finally {
      setTogglingUpsellId(null);
    }
  };

  const handleDownloadGstCsv = async () => {
    if (!selectedMonth) return;
    setExportingCsv(true);
    setExportMessage('');
    try {
      const bills = await fetchPaidBillsForMonthOnce(selectedMonth);
      if (bills.length === 0) {
        setExportMessage(
          `No paid bills found for ${selectedMonth}. Run "Sync Past Bills" in Settings if migrating pre-Batch-3 history.`
        );
        return;
      }
      const csv = buildGstCsvContent(bills);
      const filename = `${slugifyCafeName(cafe.settings.cafeName)}_GST_${selectedMonth}.csv`;
      triggerCsvDownload(filename, csv);
      setExportMessage(`Downloaded ${filename} (${bills.length} paid bills)`);
    } finally {
      setExportingCsv(false);
    }
  };

  const handleSeedSampleOrders = async () => {
    setSeedingSample(true);
    try {
      const res = await seedSevenDaySampleOrdersOnce(cafe.menuItems);
      await loadSummaries(rangePreset);
      if (subTab === 'VIP') {
        await loadCustomersOnDemand();
      } else {
        setCustomersLoaded(false);
      }
      if (subTab === 'GST') {
        await loadAuditLogs(true);
      } else {
        setAuditLoaded(false);
      }
      showToast(
        `Loaded ${res.billsSeeded} sample orders across ${res.daysSeeded} days (${res.customersSeeded} customers, ${res.voidsSeeded} voids).`
      );
    } catch (err) {
      console.error('Failed to seed 7-day sample orders:', err);
      showToast('Could not load sample orders. Check connection and try again.');
    } finally {
      setSeedingSample(false);
    }
  };

  const missingRegulars = useMemo(() => filterMissingRegulars(customers), [customers]);
  const topVipRegulars = useMemo(() => customers.slice(0, 20), [customers]);

  const visibleCategories = showAllCategories
    ? analytics.categoryShares
    : analytics.categoryShares.slice(0, 8);
  const topCatRevenue = analytics.categoryShares[0]?.revenue || 1;

  const baristaSla = getSlaBadge(analytics.barista.breachPct, analytics.barista.count);
  const kitchenSla = getSlaBadge(analytics.kitchen.breachPct, analytics.kitchen.count);

  const totalCustomerVisits =
    analytics.newCustomerVisits + analytics.repeatCustomerVisits;
  const newVisitPct =
    totalCustomerVisits > 0
      ? Math.round((analytics.newCustomerVisits / totalCustomerVisits) * 100)
      : 0;

  return (
    <div className="space-y-5">
      {/* Persistent Compact Top Bar */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-[#1C1613]">Analytics &amp; Insights</h2>
            <p className="text-xs text-[#6E6359]">
              Pre-aggregated daily summaries · On-demand reads only ·{' '}
              <span className="font-mono tabular-nums text-[#1C1613] font-semibold">
                {lastDocsRead} {lastDocsRead === 1 ? 'doc' : 'docs'}
              </span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              className="inline-flex items-center p-1 rounded-xl bg-[#EDE8DF] border border-[#E2DACD]"
              role="group"
              aria-label="Analytics date range"
            >
              {RANGE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setRangePreset(opt.id)}
                  className={`min-h-[44px] px-3 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                    rangePreset === opt.id
                      ? 'bg-white text-[#1C1613] shadow-xs'
                      : 'text-[#6E6359] hover:text-[#1C1613]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {!IS_FIREBASE_LIVE && (
              <button
                type="button"
                disabled={seedingSample || loadingSummaries}
                onClick={() => void handleSeedSampleOrders()}
                className="min-h-[44px] px-3.5 rounded-xl border border-[#EBD8C3] bg-[#FAF3EC] hover:bg-[#F3E5D4] disabled:opacity-50 text-xs font-semibold text-[#9A4D1A] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Database className={`w-3.5 h-3.5 ${seedingSample ? 'animate-pulse' : ''}`} />
                <span>{seedingSample ? 'Seeding 7D...' : 'Load 7D Sample Data'}</span>
              </button>
            )}

            <button
              type="button"
              disabled={loadingSummaries}
              onClick={() => void loadSummaries(rangePreset)}
              className="min-h-[44px] px-3.5 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-xs font-semibold text-[#1C1613] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingSummaries ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* 4 Clean Segmented Sub-Tabs */}
        <div
          className="flex items-center gap-1 p-1 rounded-xl bg-white border border-[#E7E2D8] overflow-x-auto no-scrollbar"
          role="tablist"
          aria-label="Analytics sections"
        >
          {(
            [
              { id: 'OVERVIEW', label: 'Overview & Timing', icon: TrendingUp },
              { id: 'MENU', label: 'Menu & Pairings', icon: Sparkles },
              { id: 'VIP', label: 'VIP & Retention', icon: Users },
              { id: 'GST', label: 'GST Export & Audit', icon: ShieldAlert },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = subTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSubTab(tab.id)}
                className={`min-h-[44px] px-4 rounded-lg text-xs font-semibold flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? 'bg-[#1C1613] text-white'
                    : 'text-[#6E6359] hover:text-[#1C1613] hover:bg-[#F7F5F0]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {toastMsg && (
        <div className="px-4 py-2.5 rounded-xl bg-[#1C1613] text-white text-xs font-medium flex items-center justify-between">
          <span>{toastMsg}</span>
          <button
            type="button"
            onClick={() => setToastMsg('')}
            className="min-h-[44px] px-2 text-white/80 hover:text-white text-xs font-semibold ml-3"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Empty-Data Helper Banner (when selected range has 0 summaries) */}
      {!loadingSummaries && summaries.length === 0 && subTab !== 'GST' && (
        <div className="bg-white rounded-2xl border border-[#E7E2D8] p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <p className="text-sm font-bold text-[#1C1613]">
              No daily summaries recorded for {getAnalyticsDateBounds(rangePreset).label}
            </p>
            <p className="text-xs text-[#6E6359]">
              New settled bills roll up automatically. If you already have past paid bills in Firestore, run a one-time sync in Settings.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!IS_FIREBASE_LIVE && (
              <button
                type="button"
                disabled={seedingSample}
                onClick={() => void handleSeedSampleOrders()}
                className="min-h-[44px] px-4 rounded-xl bg-[#1C1613] hover:bg-[#322721] disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap inline-flex items-center gap-1.5"
              >
                <Database className="w-3.5 h-3.5" />
                <span>{seedingSample ? 'Loading Sample Data...' : 'Load 7-Day Sample Orders'}</span>
              </button>
            )}
            {onNavigateSettings && (
              <button
                type="button"
                onClick={onNavigateSettings}
                className="min-h-[44px] px-4 rounded-xl bg-[#9A4D1A] hover:bg-[#7F3D13] text-white text-xs font-semibold whitespace-nowrap"
              >
                Open Settings &amp; Sync Past Bills
              </button>
            )}
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* SUB-TAB A: OVERVIEW & TIMING                                         */}
      {/* ==================================================================== */}
      {subTab === 'OVERVIEW' && (
        <div className="space-y-5">
          {/* 4 Scannable KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
            {/* KPI 1: Net Revenue */}
            <div className="bg-white rounded-2xl border border-[#E7E2D8] p-4 space-y-1.5">
              <p className="text-xs font-medium text-[#6E6359]">Net Revenue</p>
              {loadingSummaries ? (
                <div className="h-8 w-32 rounded-lg bg-[#F3EFE8] animate-pulse" />
              ) : (
                <p className="font-mono text-2xl font-bold tabular-nums text-[#1C1613]">
                  {formatINR(analytics.grossRevenue)}
                </p>
              )}
              <p className="text-xs text-[#6E6359] font-mono tabular-nums">
                Taxable {formatINR(analytics.taxableSubtotal)} · GST{' '}
                {formatINR(analytics.cgstTotal + analytics.sgstTotal)}
              </p>
            </div>

            {/* KPI 2: Paid Bills (Dine-In vs Takeaway) */}
            <div className="bg-white rounded-2xl border border-[#E7E2D8] p-4 space-y-1.5">
              <p className="text-xs font-medium text-[#6E6359]">Paid Bills</p>
              {loadingSummaries ? (
                <div className="h-8 w-20 rounded-lg bg-[#F3EFE8] animate-pulse" />
              ) : (
                <p className="font-mono text-2xl font-bold tabular-nums text-[#1C1613]">
                  {analytics.paidBillsCount}
                </p>
              )}
              <p className="text-xs text-[#6E6359] tabular-nums">
                {analytics.dineInCount} Dine-In · {analytics.takeawayCount} Takeaway
                {analytics.onlineTakeawayCount > 0
                  ? ` (${analytics.onlineTakeawayCount} Online)`
                  : ''}
                {analytics.totalAggregatorOrders > 0
                  ? ` · ${analytics.totalAggregatorOrders} Delivery`
                  : ''}
              </p>
            </div>

            {/* KPI 3: Avg Order Value */}
            <div className="bg-white rounded-2xl border border-[#E7E2D8] p-4 space-y-1.5">
              <p className="text-xs font-medium text-[#6E6359]">Avg Order Value</p>
              {loadingSummaries ? (
                <div className="h-8 w-24 rounded-lg bg-[#F3EFE8] animate-pulse" />
              ) : (
                <p className="font-mono text-2xl font-bold tabular-nums text-[#1C1613]">
                  {formatINR(analytics.avgOrderValue)}
                </p>
              )}
              <p className="text-xs text-[#6E6359] tabular-nums">
                Parcel {formatINR(analytics.parcelTotal)} · Discounts{' '}
                {formatINR(analytics.discountTotal)}
              </p>
            </div>

            {/* KPI 4: Payment Split Bar */}
            <div className="bg-white rounded-2xl border border-[#E7E2D8] p-4 space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-xs font-medium text-[#6E6359]">Payment Split</p>
                <span className="text-xs font-mono tabular-nums text-[#6E6359]">
                  UPI {analytics.upiPct}%
                </span>
              </div>
              <div className="h-2.5 w-full rounded-full bg-[#F3EFE8] overflow-hidden flex">
                {analytics.upiPct > 0 && (
                  <div
                    className="h-full bg-[#9A4D1A]"
                    style={{ width: `${analytics.upiPct}%` }}
                    title={`UPI ${analytics.upiPct}%`}
                  />
                )}
                {analytics.cashPct > 0 && (
                  <div
                    className="h-full bg-[#1C1613]"
                    style={{ width: `${analytics.cashPct}%` }}
                    title={`Cash ${analytics.cashPct}%`}
                  />
                )}
                {analytics.cardPct > 0 && (
                  <div
                    className="h-full bg-[#B5A99A]"
                    style={{ width: `${analytics.cardPct}%` }}
                    title={`Card ${analytics.cardPct}%`}
                  />
                )}
              </div>
              <div className="grid grid-cols-3 gap-1 text-xs font-mono tabular-nums">
                <div>
                  <span className="text-[#9A4D1A] font-semibold">UPI</span>
                  <span className="block text-[#1C1613]">{formatINR(analytics.upiTotal)}</span>
                </div>
                <div>
                  <span className="text-[#1C1613] font-semibold">Cash</span>
                  <span className="block text-[#1C1613]">{formatINR(analytics.cashTotal)}</span>
                </div>
                <div>
                  <span className="text-[#6E6359] font-semibold">Card</span>
                  <span className="block text-[#1C1613]">{formatINR(analytics.cardTotal)}</span>
                </div>
              </div>
            </div>
          </div>

          {/* Expenses & Net Cash Flow Strip (from dailySummaries rollups — 0 extra reads) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="bg-white rounded-2xl border border-[#E7E2D8] p-4 flex items-center justify-between gap-3">
              <div className="space-y-1">
                <p className="text-xs font-medium text-[#6E6359]">
                  Total Expenses ({analytics.expensesCount}{' '}
                  {analytics.expensesCount === 1 ? 'entry' : 'entries'})
                </p>
                {loadingSummaries ? (
                  <div className="h-7 w-28 rounded-lg bg-[#F3EFE8] animate-pulse" />
                ) : (
                  <p className="font-mono text-xl font-bold tabular-nums text-[#B91C1C]">
                    {formatINR(analytics.totalExpenses)}
                  </p>
                )}
                <p className="text-xs text-[#6E6359] font-mono tabular-nums">
                  Cash Drawer {formatINR(analytics.cashExpensesTotal)} · UPI{' '}
                  {formatINR(analytics.otherExpensesTotal)}
                </p>
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-[#E7E2D8] p-4 flex items-center justify-between gap-3">
              <div className="space-y-1">
                <p className="text-xs font-medium text-[#6E6359]">
                  Net Cash Flow (Revenue − Expenses)
                </p>
                {loadingSummaries ? (
                  <div className="h-7 w-28 rounded-lg bg-[#F3EFE8] animate-pulse" />
                ) : (
                  <p
                    className={`font-mono text-xl font-bold tabular-nums ${
                      analytics.netCashFlow >= 0 ? 'text-[#15803D]' : 'text-[#B91C1C]'
                    }`}
                  >
                    {formatINR(analytics.netCashFlow)}
                  </p>
                )}
                <p className="text-xs text-[#6E6359] font-mono tabular-nums">
                  Gross {formatINR(analytics.grossRevenue)} − Expenses{' '}
                  {formatINR(analytics.totalExpenses)}
                </p>
              </div>
            </div>
          </div>

          {/* Direct vs. Aggregator Channel Performance (0 extra reads — from dailySummaries) */}
          {(analytics.totalAggregatorOrders > 0 ||
            resolveAggregatorConfig(cafe.settings).enabled) && (
            <section className="bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <h3 className="text-base font-bold text-[#1C1613] flex items-center gap-2">
                    <Bike className="w-4 h-4 text-[#E23744] shrink-0" />
                    <span>Direct vs. Aggregator Channel Performance</span>
                  </h3>
                  <p className="text-xs text-[#6E6359]">
                    Compare zero-commission direct cafe sales against Zomato &amp; Swiggy estimated net bank payouts
                  </p>
                </div>
                {analytics.grossRevenue > 0 && (
                  <span className="text-xs font-mono font-semibold text-[#15803D] tabular-nums">
                    Direct Share:{' '}
                    {Math.round((analytics.directRevenue / analytics.grossRevenue) * 100)}%
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="rounded-xl border border-[#EAE4D9] bg-[#FAF8F4] p-4 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[#1C1613]">
                      Direct (Dine-In + Takeaway)
                    </span>
                    <span className="px-2 py-0.5 rounded-md bg-emerald-100 text-[#15803D] text-[11px] font-bold">
                      0% Comm.
                    </span>
                  </div>
                  <p className="font-mono text-xl font-bold text-[#1C1613] tabular-nums">
                    {formatINR(analytics.directRevenue)}
                  </p>
                  <p className="text-xs text-[#6E6359] font-mono tabular-nums">
                    {analytics.directOrders} orders · 100% retained
                  </p>
                </div>

                <div className="rounded-xl border border-[#EAE4D9] bg-[#FAF8F4] p-4 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#E23744] text-white text-[11px] font-bold">
                      ZOMATO
                    </span>
                    <span className="text-xs font-mono text-[#6E6359] tabular-nums">
                      {analytics.zomatoOrders} orders
                    </span>
                  </div>
                  <p className="font-mono text-xl font-bold text-[#1C1613] tabular-nums">
                    {formatINR(analytics.zomatoRevenue)}
                  </p>
                  <p className="text-xs text-[#15803D] font-mono font-semibold tabular-nums">
                    Est. Net Payout {formatINR(analytics.zomatoEstPayout)}
                  </p>
                </div>

                <div className="rounded-xl border border-[#EAE4D9] bg-[#FAF8F4] p-4 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#FC8019] text-white text-[11px] font-bold">
                      SWIGGY
                    </span>
                    <span className="text-xs font-mono text-[#6E6359] tabular-nums">
                      {analytics.swiggyOrders} orders
                    </span>
                  </div>
                  <p className="font-mono text-xl font-bold text-[#1C1613] tabular-nums">
                    {formatINR(analytics.swiggyRevenue)}
                  </p>
                  <p className="text-xs text-[#15803D] font-mono font-semibold tabular-nums">
                    Est. Net Payout {formatINR(analytics.swiggyEstPayout)}
                  </p>
                </div>
              </div>

              <div className="pt-3 border-t border-[#F0EBE2] flex flex-wrap items-center justify-between gap-3 text-xs">
                <span className="text-[#6E6359]">
                  Aggregator Gross:{' '}
                  <strong className="font-mono text-[#1C1613] tabular-nums">
                    {formatINR(analytics.totalAggregatorRevenue)}
                  </strong>{' '}
                  ({analytics.totalAggregatorOrders} orders)
                </span>
                <div className="flex flex-wrap items-center gap-4 font-mono tabular-nums">
                  <span className="text-[#B91C1C] font-semibold">
                    Est. Commission: -{formatINR(analytics.aggregatorCommissionEst)}
                  </span>
                  <span className="text-[#15803D] font-bold">
                    Est. Net Bank Payout: {formatINR(analytics.totalAggregatorNetPayout)}
                  </span>
                </div>
              </div>
            </section>
          )}

          {/* Peak-Hour & Day-of-Week Heatmap (7 rows Mon-Sun x 16 cols 8 AM-11 PM) */}
          <section className="bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-[#1C1613]">
                  Peak-Hour &amp; Day-of-Week Heatmap
                </h3>
                <p className="text-xs text-[#6E6359]">
                  Order density across Mon–Sun (8 AM – 11 PM) · Tap any cell for exact volume
                </p>
              </div>
              {selectedCell && (
                <p className="text-xs font-medium text-[#1C1613] font-mono tabular-nums">
                  {selectedCell.dayLabel} · {formatHourRangeLong(selectedCell.hour)} ·{' '}
                  <span className="font-bold text-[#9A4D1A]">
                    {selectedCell.count} {selectedCell.count === 1 ? 'order' : 'orders'}
                  </span>
                </p>
              )}
            </div>

            <div className="overflow-x-auto pb-1">
              <div className="min-w-[660px] space-y-1.5">
                {/* Hour Column Headers */}
                <div className="grid grid-cols-[44px_repeat(16,minmax(0,1fr))] gap-1 text-xs font-mono text-[#6E6359]">
                  <div />
                  {HEATMAP_HOURS.map((h) => (
                    <div key={h} className="text-center">
                      {formatHourAxis(h)}
                    </div>
                  ))}
                </div>

                {/* Day Rows */}
                {HEATMAP_DAYS.map((day, rIdx) => (
                  <div
                    key={day.label}
                    className="grid grid-cols-[44px_repeat(16,minmax(0,1fr))] gap-1 items-center"
                  >
                    <span className="text-xs font-semibold text-[#6E6359]">{day.label}</span>
                    {HEATMAP_HOURS.map((h, cIdx) => {
                      const val = analytics.heatmap[rIdx][cIdx];
                      const isSelected =
                        selectedCell?.dayLabel === day.label && selectedCell?.hour === h;
                      return (
                        <button
                          key={h}
                          type="button"
                          onClick={() =>
                            setSelectedCell({ dayLabel: day.label, hour: h, count: val })
                          }
                          onMouseEnter={() =>
                            setSelectedCell({ dayLabel: day.label, hour: h, count: val })
                          }
                          title={`${day.label} ${formatHourRangeLong(h)}: ${val} orders`}
                          className={`h-8 rounded-md border text-xs font-mono tabular-nums font-semibold transition-transform hover:scale-[1.04] ${getHeatmapCellStyle(
                            val,
                            analytics.heatmapMax
                          )} ${isSelected ? 'ring-2 ring-[#1C1613] ring-offset-1' : ''}`}
                        >
                          {val > 0 ? val : ''}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>

            {/* 1-Line Auto-Generated Insight Strip + Compact Intensity Legend */}
            <div className="pt-3 border-t border-[#F0EBE2] flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs font-medium text-[#1C1613] flex items-center gap-2">
                <Clock className="w-3.5 h-3.5 text-[#9A4D1A] shrink-0" />
                <span>{analytics.timingInsight}</span>
              </p>
              <div className="flex items-center gap-1.5 text-xs text-[#6E6359]">
                <span>Quiet</span>
                <span className="w-3.5 h-3.5 rounded bg-[#F5F1EA] border border-[#EBE5DB]" />
                <span className="w-3.5 h-3.5 rounded bg-[#F5E6D3]" />
                <span className="w-3.5 h-3.5 rounded bg-[#E3B483]" />
                <span className="w-3.5 h-3.5 rounded bg-[#B86426]" />
                <span className="w-3.5 h-3.5 rounded bg-[#6E300D]" />
                <span>Peak</span>
              </div>
            </div>
          </section>

          {/* Kitchen vs. Barista Prep-Time SLA Card */}
          <section className="bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-4">
            <div>
              <h3 className="text-base font-bold text-[#1C1613]">
                Kitchen vs. Barista Prep-Time SLA
              </h3>
              <p className="text-xs text-[#6E6359]">
                Tracked automatically when tickets are marked Finished · SLA breach threshold: &gt;15 minutes
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Barista Gauge */}
              <div className="p-4 rounded-xl bg-[#FAF8F4] border border-[#EAE4D9] space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Coffee className="w-4 h-4 text-[#9A4D1A]" />
                    <h4 className="text-sm font-bold text-[#1C1613]">Barista Station</h4>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-md text-xs font-semibold ${baristaSla.className}`}
                  >
                    {baristaSla.label}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <p className="text-xs text-[#6E6359]">Avg Prep Time</p>
                    <p className="font-mono text-xl font-bold tabular-nums text-[#1C1613]">
                      {analytics.barista.count > 0 ? `${analytics.barista.avgMins}m` : '—'}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-[#6E6359]">Completed</p>
                    <p className="font-mono text-xl font-bold tabular-nums text-[#1C1613]">
                      {analytics.barista.count}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-[#6E6359]">&gt;15m Breach</p>
                    <p className="font-mono text-xl font-bold tabular-nums text-[#1C1613]">
                      {analytics.barista.count > 0 ? `${analytics.barista.breachPct}%` : '—'}
                    </p>
                  </div>
                </div>

                <div className="h-2 w-full rounded-full bg-[#EAE4D9] overflow-hidden">
                  <div
                    className={`h-full rounded-full ${baristaSla.barClass}`}
                    style={{
                      width: `${
                        analytics.barista.count > 0
                          ? Math.min(100, Math.max(4, analytics.barista.breachPct))
                          : 0
                      }%`,
                    }}
                  />
                </div>
              </div>

              {/* Kitchen Gauge */}
              <div className="p-4 rounded-xl bg-[#FAF8F4] border border-[#EAE4D9] space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Flame className="w-4 h-4 text-[#9A4D1A]" />
                    <h4 className="text-sm font-bold text-[#1C1613]">Kitchen Station</h4>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-md text-xs font-semibold ${kitchenSla.className}`}
                  >
                    {kitchenSla.label}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <p className="text-xs text-[#6E6359]">Avg Prep Time</p>
                    <p className="font-mono text-xl font-bold tabular-nums text-[#1C1613]">
                      {analytics.kitchen.count > 0 ? `${analytics.kitchen.avgMins}m` : '—'}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-[#6E6359]">Completed</p>
                    <p className="font-mono text-xl font-bold tabular-nums text-[#1C1613]">
                      {analytics.kitchen.count}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-[#6E6359]">&gt;15m Breach</p>
                    <p className="font-mono text-xl font-bold tabular-nums text-[#1C1613]">
                      {analytics.kitchen.count > 0 ? `${analytics.kitchen.breachPct}%` : '—'}
                    </p>
                  </div>
                </div>

                <div className="h-2 w-full rounded-full bg-[#EAE4D9] overflow-hidden">
                  <div
                    className={`h-full rounded-full ${kitchenSla.barClass}`}
                    style={{
                      width: `${
                        analytics.kitchen.count > 0
                          ? Math.min(100, Math.max(4, analytics.kitchen.breachPct))
                          : 0
                      }%`,
                    }}
                  />
                </div>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* ==================================================================== */}
      {/* SUB-TAB B: MENU & PAIRINGS                                           */}
      {/* ==================================================================== */}
      {subTab === 'MENU' && (
        <div className="space-y-5">
          {/* Category Share Horizontal Bar Chart */}
          <section className="bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-[#1C1613]">
                  Category Revenue Share
                </h3>
                <p className="text-xs text-[#9A4D1A] font-medium mt-0.5">
                  {analytics.paretoCallout}
                </p>
              </div>
              <span className="text-xs text-[#6E6359] tabular-nums">
                {analytics.categoryShares.length} active categories
              </span>
            </div>

            {visibleCategories.length === 0 ? (
              <p className="text-xs text-[#6E6359] py-6 text-center">
                No category sales recorded in this date range yet.
              </p>
            ) : (
              <div className="space-y-3">
                {visibleCategories.map((row) => {
                  const barWidth = Math.max(4, Math.round((row.revenue / topCatRevenue) * 100));
                  return (
                    <div key={row.category} className="space-y-1">
                      <div className="flex items-baseline justify-between gap-3 text-xs">
                        <span className="font-semibold text-[#1C1613] truncate">
                          {row.category}
                        </span>
                        <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums">
                          <span className="text-[#6E6359]">{row.qty} sold</span>
                          <span className="font-bold text-[#1C1613]">
                            {formatINR(row.revenue)}
                          </span>
                          <span className="w-9 text-right text-[#9A4D1A] font-semibold">
                            {row.sharePct}%
                          </span>
                        </div>
                      </div>
                      <div className="h-2.5 w-full rounded-full bg-[#F3EFE8] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[#9A4D1A]"
                          style={{ width: `${barWidth}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {analytics.categoryShares.length > 8 && (
              <div className="pt-2 border-t border-[#F0EBE2]">
                <button
                  type="button"
                  onClick={() => setShowAllCategories((v) => !v)}
                  className="min-h-[44px] px-4 rounded-xl border border-[#D8D0C3] bg-[#FAF8F4] hover:bg-[#F3EFE8] text-xs font-semibold text-[#1C1613]"
                >
                  {showAllCategories
                    ? 'Show Top 8 Categories'
                    : `Show All Categories (${analytics.categoryShares.length})`}
                </button>
              </div>
            )}
          </section>

          {/* Frequently Bought Together Pairing Finder */}
          <section className="bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-4">
            <div>
              <h3 className="text-base font-bold text-[#1C1613]">
                Frequently Bought Together
              </h3>
              <p className="text-xs text-[#6E6359]">
                Top co-ordered item pairs (minimum 2 bills) · Activate cart upsells in 1 tap
              </p>
            </div>

            {analytics.topPairings.length === 0 ? (
              <p className="text-xs text-[#6E6359] py-6 text-center">
                Settle at least 2 multi-item bills with matching pairs to see pairing recommendations.
              </p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {analytics.topPairings.map((pair) => {
                  const pairedMenuItem = menuItemById.get(pair.pairedItemId);
                  const isUpsellActive = Boolean(pairedMenuItem?.isUpsell);
                  const isBusy = togglingUpsellId === pair.pairedItemId;
                  return (
                    <div
                      key={pair.pairKey}
                      className="p-4 rounded-xl border border-[#EAE4D9] bg-[#FAF8F4] flex flex-col justify-between gap-3"
                    >
                      <div className="space-y-1">
                        <p className="text-sm font-bold text-[#1C1613]">
                          {pair.anchorName}{' '}
                          <span className="text-[#9A4D1A]">+</span> {pair.pairedName}
                        </p>
                        <p className="text-xs text-[#6E6359] tabular-nums">
                          <span className="font-mono font-semibold text-[#1C1613]">
                            {pair.attachRatePct}%
                          </span>{' '}
                          of {pair.anchorName} orders also included this (
                          <span className="font-mono">{pair.coOccurrences}</span> times)
                        </p>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1">
                        <span className="text-xs text-[#6E6359]">
                          Upsell item: <strong className="text-[#1C1613]">{pair.pairedName}</strong>
                        </span>
                        <button
                          type="button"
                          disabled={isBusy || !pairedMenuItem}
                          onClick={() =>
                            void handleTogglePairingUpsell(
                              pair.pairedItemId,
                              pair.pairedName
                            )
                          }
                          className={`min-h-[44px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                            isUpsellActive
                              ? 'bg-[#ECFDF3] border border-[#BBF7D0] text-[#15803D] hover:bg-[#DCFCE7]'
                              : 'bg-[#1C1613] hover:bg-[#322721] text-white disabled:opacity-45'
                          }`}
                        >
                          {isUpsellActive ? (
                            <>
                              <Check className="w-3.5 h-3.5" />
                              <span>Active Upsell</span>
                            </>
                          ) : (
                            <span>{isBusy ? 'Saving...' : 'Add to Cart Upsells'}</span>
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Recipe Food Cost & Margin Insights (0 extra reads — computed from Inventory recipes) */}
          <section className="bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-[#1C1613]">
                  Recipe Food Cost &amp; Margin Insights
                </h3>
                <p className="text-xs text-[#6E6359]">
                  Computed live from mapped ingredient recipes in Inventory (0 extra database reads)
                </p>
              </div>
              <div className="flex items-center gap-2 text-xs font-mono tabular-nums">
                <span className="px-2.5 py-1 rounded-lg bg-[#FAF8F4] border border-[#E7E2D8] text-[#1C1613] font-semibold">
                  {recipeMarginInsights.mappedCount} / {recipeMarginInsights.totalCount} dishes mapped
                </span>
                {recipeMarginInsights.mappedCount > 0 && (
                  <span className="px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-[#15803D] font-bold">
                    Avg {recipeMarginInsights.avgMarginPct}% margin
                  </span>
                )}
              </div>
            </div>

            {recipeMarginInsights.mappedCount === 0 ? (
              <p className="text-xs text-[#6E6359] py-6 text-center">
                Map dish recipes in Admin → Inventory → Recipes &amp; COGS to unlock live food cost and profit margin rankings.
              </p>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {/* Highest-Margin Mapped Dishes */}
                <div className="rounded-xl border border-[#EAE4D9] bg-[#FAF8F4] p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-sm font-bold text-[#1C1613] flex items-center gap-1.5">
                      <TrendingUp className="w-4 h-4 text-[#15803D]" />
                      <span>Highest-Margin Mapped Dishes</span>
                    </h4>
                    <span className="text-xs text-[#6E6359]">Top {recipeMarginInsights.highestMargin.length}</span>
                  </div>
                  <div className="divide-y divide-[#EAE4D9] bg-white rounded-xl border border-[#EAE4D9]">
                    {recipeMarginInsights.highestMargin.map((dish) => (
                      <div
                        key={dish.id}
                        className="px-3.5 py-2.5 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-[#1C1613] truncate">
                            {dish.name}
                          </p>
                          <p className="text-[11px] text-[#6E6359] font-mono tabular-nums">
                            Sell {formatINR(dish.price)} · Cost {formatINR(Math.round(dish.costInr))} · Profit {formatINR(Math.round(dish.marginInr))}
                          </p>
                        </div>
                        <span className="px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-[#15803D] font-mono text-xs font-bold tabular-nums shrink-0">
                          {Math.round(dish.marginPercent)}%
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Low-Margin Watchlist (<55%) */}
                <div className="rounded-xl border border-[#EAE4D9] bg-[#FAF8F4] p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-sm font-bold text-[#1C1613] flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 text-[#B91C1C]" />
                      <span>Low-Margin Watchlist (&lt;55%)</span>
                    </h4>
                    <span className="text-xs font-mono tabular-nums text-[#6E6359]">
                      {recipeMarginInsights.lowMarginWatchlist.length} flagged
                    </span>
                  </div>
                  {recipeMarginInsights.lowMarginWatchlist.length === 0 ? (
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-5 text-center text-xs font-medium text-[#15803D]">
                      All {recipeMarginInsights.mappedCount} mapped dishes maintain a healthy 55%+ gross margin.
                    </div>
                  ) : (
                    <div className="divide-y divide-[#EAE4D9] bg-white rounded-xl border border-[#EAE4D9]">
                      {recipeMarginInsights.lowMarginWatchlist.map((dish) => (
                        <div
                          key={dish.id}
                          className="px-3.5 py-2.5 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-[#1C1613] truncate">
                              {dish.name}
                            </p>
                            <p className="text-[11px] text-[#6E6359] font-mono tabular-nums">
                              Sell {formatINR(dish.price)} · Cost {formatINR(Math.round(dish.costInr))} · Profit {formatINR(Math.round(dish.marginInr))}
                            </p>
                          </div>
                          <span className="px-2 py-0.5 rounded-md bg-rose-50 border border-rose-200 text-[#B91C1C] font-mono text-xs font-bold tabular-nums shrink-0">
                            {Math.round(dish.marginPercent)}%
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {/* ==================================================================== */}
      {/* SUB-TAB C: VIP & RETENTION (Loads `customers` strictly on demand)    */}
      {/* ==================================================================== */}
      {subTab === 'VIP' && (
        <div className="space-y-5">
          {/* Retention Summary Strip */}
          <section className="bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-[#1C1613]">
                  Guest Retention ({getAnalyticsDateBounds(rangePreset).label})
                </h3>
                <p className="text-xs text-[#6E6359]">
                  New vs. Repeat visits across phone-verified bills
                </p>
              </div>
              <div className="flex items-center gap-3">
                <div className="text-right">
                  <p className="text-xs text-[#6E6359]">Repeat Visit Rate</p>
                  <p className="font-mono text-xl font-bold tabular-nums text-[#15803D]">
                    {analytics.repeatRatePct}%
                  </p>
                </div>
                <button
                  type="button"
                  disabled={loadingCustomers}
                  onClick={() => void loadCustomersOnDemand()}
                  className="min-h-[44px] px-3 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-xs font-semibold text-[#1C1613] inline-flex items-center gap-1.5"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingCustomers ? 'animate-spin' : ''}`} />
                  <span>Reload CRM</span>
                </button>
              </div>
            </div>

            <div className="h-3 w-full rounded-full bg-[#F3EFE8] overflow-hidden flex">
              {analytics.repeatRatePct > 0 && (
                <div
                  className="h-full bg-[#15803D]"
                  style={{ width: `${analytics.repeatRatePct}%` }}
                />
              )}
              {newVisitPct > 0 && (
                <div
                  className="h-full bg-[#9A4D1A]"
                  style={{ width: `${newVisitPct}%` }}
                />
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#6E6359] tabular-nums">
              <span>
                <strong className="text-[#15803D]">{analytics.repeatCustomerVisits}</strong> Repeat
                visits ({analytics.repeatRatePct}%)
              </span>
              <span>
                <strong className="text-[#9A4D1A]">{analytics.newCustomerVisits}</strong> New guest
                visits ({newVisitPct}%)
              </span>
            </div>
          </section>

          {/* Two Clean Side-by-Side Lists */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
            {/* Top VIP Regulars */}
            <section className="bg-white rounded-2xl border border-[#E7E2D8] overflow-hidden">
              <div className="px-5 py-4 border-b border-[#EAE4D9] flex items-center justify-between">
                <div>
                  <h3 className="text-base font-bold text-[#1C1613]">Top VIP Regulars</h3>
                  <p className="text-xs text-[#6E6359]">
                    Ranked by lifetime spend · 1-tap WhatsApp loyalty reward
                  </p>
                </div>
                <span className="text-xs font-mono tabular-nums text-[#6E6359]">
                  {customers.length} profiles
                </span>
              </div>

              {loadingCustomers ? (
                <div className="p-5 space-y-3">
                  {[1, 2, 3, 4].map((n) => (
                    <div key={n} className="h-12 rounded-xl bg-[#F5F1EA] animate-pulse" />
                  ))}
                </div>
              ) : topVipRegulars.length === 0 ? (
                <div className="p-8 text-center text-xs text-[#6E6359]">
                  No phone-linked customer profiles yet. Settled bills with a 10-digit phone appear here automatically.
                </div>
              ) : (
                <div className="divide-y divide-[#F0EBE2]">
                  {topVipRegulars.map((cust) => {
                    const waHref = buildCustomerOutreachWhatsAppUrl(
                      cust.phone,
                      cafe.settings.vipWhatsappTemplate,
                      DEFAULT_VIP_WHATSAPP_TEMPLATE,
                      { name: cust.name, cafeName: cafe.settings.cafeName }
                    );
                    return (
                      <div
                        key={cust.phone}
                        className="px-5 py-3.5 flex items-center justify-between gap-3 hover:bg-[#FAF8F4]"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-[#1C1613] truncate">
                            {cust.name}
                          </p>
                          <p className="text-xs text-[#6E6359] font-mono tabular-nums truncate">
                            {cust.phone} · {cust.visits}{' '}
                            {cust.visits === 1 ? 'visit' : 'visits'} · Last{' '}
                            {new Date(cust.lastVisitAt).toLocaleDateString('en-IN', {
                              day: '2-digit',
                              month: 'short',
                            })}
                          </p>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <span className="font-mono text-sm font-bold tabular-nums text-[#1C1613]">
                            {formatINR(cust.totalSpend)}
                          </span>
                          <a
                            href={waHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="min-h-[44px] px-3 rounded-lg bg-[#15803D] hover:bg-[#166534] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                            <span>WhatsApp</span>
                          </a>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Missing Regulars Alert */}
            <section className="bg-white rounded-2xl border border-[#E7E2D8] overflow-hidden">
              <div className="px-5 py-4 border-b border-[#EAE4D9] flex items-center justify-between">
                <div>
                  <h3 className="text-base font-bold text-[#1C1613] flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-[#D97706]" />
                    <span>Missing Regulars Alert</span>
                  </h3>
                  <p className="text-xs text-[#6E6359]">
                    Regulars with 3+ visits who haven&apos;t visited in 21+ days
                  </p>
                </div>
                <span className="text-xs font-mono tabular-nums font-semibold text-[#B45309]">
                  {missingRegulars.length} lapsed
                </span>
              </div>

              {loadingCustomers ? (
                <div className="p-5 space-y-3">
                  {[1, 2, 3].map((n) => (
                    <div key={n} className="h-12 rounded-xl bg-[#F5F1EA] animate-pulse" />
                  ))}
                </div>
              ) : missingRegulars.length === 0 ? (
                <div className="p-8 text-center text-xs text-[#6E6359]">
                  All your regulars (3+ visits) have visited within the last 21 days.
                </div>
              ) : (
                <div className="divide-y divide-[#F0EBE2]">
                  {missingRegulars.map((cust) => {
                    const daysAgo = getDaysSinceTimestamp(cust.lastVisitAt);
                    const waHref = buildCustomerOutreachWhatsAppUrl(
                      cust.phone,
                      cafe.settings.missingRegularWhatsappTemplate,
                      DEFAULT_MISSING_REGULAR_WHATSAPP_TEMPLATE,
                      { name: cust.name, cafeName: cafe.settings.cafeName }
                    );
                    return (
                      <div
                        key={cust.phone}
                        className="px-5 py-3.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 hover:bg-[#FAF8F4]"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-[#1C1613] truncate">
                            {cust.name}
                          </p>
                          <p className="text-xs text-[#6E6359] tabular-nums">
                            <span className="font-semibold text-[#B45309] font-mono">
                              {daysAgo}d ago
                            </span>{' '}
                            · {cust.visits} total visits · Lifetime{' '}
                            <span className="font-mono font-semibold text-[#1C1613]">
                              {formatINR(cust.totalSpend)}
                            </span>
                          </p>
                        </div>
                        <a
                          href={waHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="min-h-[44px] px-3 rounded-lg bg-[#15803D] hover:bg-[#166534] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          <span>Send We-Miss-You Offer</span>
                        </a>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* SUB-TAB D: GST EXPORT & AUDIT                                        */}
      {/* ==================================================================== */}
      {subTab === 'GST' && (
        <div className="space-y-5">
          {/* One-Tap CA / GST Export Card */}
          <section className="bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1 max-w-xl">
                <h3 className="text-base font-bold text-[#1C1613]">
                  One-Tap CA / GST Report Export (.csv)
                </h3>
                <p className="text-xs text-[#6E6359]">
                  Fetches settled bills strictly on click for the selected month. Separates Direct Cafe Taxable/CGST/SGST from Zomato &amp; Swiggy ECO Section 9(5) sales for clean GSTR-1 / GSTR-3B filing, alongside Channel, Aggregator Order ID, Est. Commission, Est. Net Payout, Split Payments, and a Monthly Totals row.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <input
                  type="month"
                  value={selectedMonth}
                  onChange={(e) => {
                    setSelectedMonth(e.target.value);
                    setExportMessage('');
                  }}
                  aria-label="Select GST export month"
                  className="min-h-[44px] px-3.5 rounded-xl border border-[#D8D0C3] bg-[#FBF9F5] font-mono text-sm text-[#1C1613] outline-none focus:border-[#9A4D1A]"
                />
                <button
                  type="button"
                  disabled={exportingCsv || !selectedMonth}
                  onClick={() => void handleDownloadGstCsv()}
                  className="min-h-[44px] px-5 rounded-xl bg-[#9A4D1A] hover:bg-[#7F3D13] disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-2 whitespace-nowrap"
                >
                  <Download className="w-4 h-4" />
                  <span>
                    {exportingCsv ? 'Generating CSV...' : 'Download CA / GST Report (.csv)'}
                  </span>
                </button>
              </div>
            </div>

            {exportMessage && (
              <p className="text-xs font-medium text-[#1C1613] bg-[#FAF8F4] border border-[#EAE4D9] rounded-xl px-3.5 py-2.5">
                {exportMessage}
              </p>
            )}
          </section>

          {/* Compact Revenue Leakage Summary */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="bg-white rounded-2xl border border-[#E7E2D8] p-4 flex items-center justify-between">
              <div>
                <p className="text-xs text-[#6E6359]">
                  Total Voided ({getAnalyticsDateBounds(rangePreset).label})
                </p>
                <p className="font-mono text-xl font-bold tabular-nums text-[#B91C1C] mt-0.5">
                  {formatINR(analytics.voidValue)}
                </p>
              </div>
              <span className="text-xs font-mono tabular-nums text-[#6E6359]">
                {analytics.voidCount} {analytics.voidCount === 1 ? 'void' : 'voids'}
              </span>
            </div>

            <div className="bg-white rounded-2xl border border-[#E7E2D8] p-4 flex items-center justify-between">
              <div>
                <p className="text-xs text-[#6E6359]">
                  Total Discounts Given ({getAnalyticsDateBounds(rangePreset).label})
                </p>
                <p className="font-mono text-xl font-bold tabular-nums text-[#1C1613] mt-0.5">
                  {formatINR(analytics.discountTotal)}
                </p>
              </div>
              <span className="text-xs text-[#6E6359]">Bill-level promos</span>
            </div>
          </div>

          {/* Immutable Anti-Theft Void Audit Log */}
          <section className="bg-white rounded-2xl border border-[#E7E2D8] overflow-hidden">
            <div className="px-5 py-4 border-b border-[#EAE4D9] flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-[#1C1613]">
                  Immutable Void Audit Log
                </h3>
                <p className="text-xs text-[#6E6359]">
                  Every voided dish with mandatory reason &amp; staff role · Loaded on demand
                </p>
              </div>
              <button
                type="button"
                disabled={loadingAudit}
                onClick={() => void loadAuditLogs(true)}
                className="min-h-[44px] px-3 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-xs font-semibold text-[#1C1613] inline-flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingAudit ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#EAE4D9] bg-[#FAF8F4] text-xs font-semibold text-[#6E6359]">
                    <th className="py-3 px-4">Time</th>
                    <th className="py-3 px-4">Bill / Table</th>
                    <th className="py-3 px-4">Voided Item</th>
                    <th className="py-3 px-4">Reason</th>
                    <th className="py-3 px-4">Role</th>
                    <th className="py-3 px-4 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0EBE2] text-sm">
                  {loadingAudit && auditLogs.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-xs text-[#6E6359]">
                        Loading void audit records...
                      </td>
                    </tr>
                  ) : auditLogs.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-xs text-[#6E6359]">
                        No voided items recorded.
                      </td>
                    </tr>
                  ) : (
                    auditLogs.map((log) => (
                      <tr key={log.log_id} className="hover:bg-[#FAF8F4]">
                        <td className="py-3 px-4 text-xs text-[#6E6359] font-mono tabular-nums whitespace-nowrap">
                          {new Date(log.created_at).toLocaleString('en-IN', {
                            day: '2-digit',
                            month: 'short',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </td>
                        <td className="py-3 px-4">
                          <span className="font-mono text-xs font-bold text-[#1C1613]">
                            {log.bill_id}
                          </span>
                          <span className="block text-xs text-[#6E6359]">{log.table_id}</span>
                        </td>
                        <td className="py-3 px-4 text-xs font-semibold text-[#1C1613]">
                          {log.item_name}
                        </td>
                        <td className="py-3 px-4 text-xs text-[#6E6359] max-w-[240px]">
                          {log.reason}
                        </td>
                        <td className="py-3 px-4 text-xs font-medium text-[#1C1613]">
                          {log.actor_role}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-xs font-bold tabular-nums text-[#B91C1C]">
                          {formatINR(log.item_amount)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {auditHasMore && (
              <div className="p-3.5 border-t border-[#EAE4D9] text-center">
                <button
                  type="button"
                  disabled={loadingAudit}
                  onClick={() => void loadAuditLogs(false)}
                  className="min-h-[44px] px-5 rounded-xl bg-[#1C1613] text-white text-xs font-semibold"
                >
                  {loadingAudit ? 'Loading...' : 'Load More (Next 50)'}
                </button>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

import React, { useEffect, useMemo, useState } from 'react';
import {
  Bike,
  Edit3,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  AggregatorChannel,
  Bill,
  CafeDoc,
  CanonicalPaymentMethod,
  DietaryTag,
  MenuGroup,
  MenuItem,
  Station,
} from '../../types/brewos';
import {
  fetchArchivedBillsPage,
  PaginatedResult,
  updateCafeDoc,
} from '../../services/db';
import { CATEGORY_IMAGE_MAP, MENU_IMAGES } from '../../data/seedMenu';
import {
  formatAggregatorLabel,
  formatBillNumber,
  formatINR,
  formatPaymentLabel,
  formatPrimaryInvoiceNumber,
  formatSplitBreakdown,
  getOrderChannel,
  isAggregatorChannel,
  isTakeawayOrder,
  normalizePaymentMethod,
  resolveAggregatorConfig,
  resolveDishChannelPrice,
} from '../../utils/billing';
import { usePortalData } from '../../context/PortalDataProvider';
import { computeDishCogs } from '../../utils/inventoryMath';
import { getResolvedCategories } from '../../utils/menuSchedule';
import { DietaryMark, DishThumbnail } from '../shared/DietaryMark';
import { ThermalReceiptModal } from '../shared/ThermalReceiptModal';
import { AnalyticsDashboardTab } from './AnalyticsDashboardTab';
import { CategoryManagerPanel } from './CategoryManagerPanel';
import { CsvMenuImportModal } from './CsvMenuImportModal';
export { FloorAndQrTab, SettingsTab } from './FloorAndSettingsTabs';
export type { SettingsSubTab } from './FloorAndSettingsTabs';

// ============================================================================
// 1. BILL ARCHIVE TAB (On-Demand Paginated limit(50) + Load More — ZERO onSnapshot)
// ============================================================================
export function BillArchiveTab({ cafe }: { cafe: CafeDoc }) {
  const [bills, setBills] = useState<Bill[]>([]);
  const [cursor, setCursor] = useState<PaginatedResult<Bill>['cursor']>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);

  const [search, setSearch] = useState('');
  const [channelFilter, setChannelFilter] = useState<
    'ALL' | 'DINE_IN' | 'TAKEAWAY' | 'ZOMATO' | 'SWIGGY'
  >('ALL');
  const [paymentFilter, setPaymentFilter] = useState<
    'ALL' | CanonicalPaymentMethod | AggregatorChannel
  >('ALL');
  const [dateFilter, setDateFilter] = useState<'ALL' | 'TODAY' | '7D'>('ALL');
  const [reprintBill, setReprintBill] = useState<Bill | null>(null);

  const loadPage = async (reset: boolean) => {
    setLoading(true);
    try {
      const res = await fetchArchivedBillsPage(50, reset ? null : cursor);
      setBills((prev) => (reset ? res.items : [...prev, ...res.items]));
      setCursor(res.cursor);
      setHasMore(res.hasMore);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadPage(true);
    // Intentional mount-only on-demand read (Rule 3)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const now = Date.now();
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    return bills.filter((b) => {
      const ch = getOrderChannel(b);
      if (channelFilter === 'DINE_IN' && ch !== 'DINE_IN') return false;
      if (
        channelFilter === 'TAKEAWAY' &&
        ch !== 'TAKEAWAY' &&
        ch !== 'ONLINE_TAKEAWAY'
      ) {
        return false;
      }
      if (channelFilter === 'ZOMATO' && ch !== 'ZOMATO') return false;
      if (channelFilter === 'SWIGGY' && ch !== 'SWIGGY') return false;

      const normalizedMode = normalizePaymentMethod(b.payment_method);
      if (paymentFilter !== 'ALL') {
        if (paymentFilter === 'ZOMATO' || paymentFilter === 'SWIGGY') {
          if (ch !== paymentFilter && b.payment_method !== paymentFilter) return false;
        } else if (normalizedMode !== paymentFilter) {
          return false;
        }
      }
      const ts = b.paid_at || b.created_at;
      if (dateFilter === 'TODAY' && ts < startOfToday.getTime()) return false;
      if (dateFilter === '7D' && ts < now - 7 * 86400 * 1000) return false;
      if (q) {
        return (
          b.customer_name.toLowerCase().includes(q) ||
          b.customer_phone.includes(q) ||
          b.bill_id.toLowerCase().includes(q) ||
          formatBillNumber(b).toLowerCase().includes(q) ||
          (b.invoice_number || '').toLowerCase().includes(q) ||
          (b.aggregatorOrderId || '').toLowerCase().includes(q) ||
          b.table_id.toLowerCase().includes(q) ||
          (b.token_number || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [bills, search, channelFilter, paymentFilter, dateFilter]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-[#1C1613]">Bill Archive</h2>
          <p className="text-xs text-[#6E6359]">
            On-demand paginated history (50 bills per fetch · zero background listeners)
          </p>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void loadPage(true)}
          className="min-h-[44px] px-4 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-xs font-semibold text-[#1C1613] flex items-center gap-2"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Filters */}
      <div className="bg-white rounded-2xl border border-[#E7E2D8] p-3.5 flex flex-wrap gap-2.5">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-[#6E6359] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search bill #, table, guest name or phone..."
            className="w-full min-h-[44px] pl-9 pr-3 rounded-xl bg-[#FBF9F5] border border-[#E2DACD] text-xs outline-none focus:border-[#9A4D1A]"
          />
        </div>
        <select
          value={channelFilter}
          onChange={(e) =>
            setChannelFilter(
              e.target.value as 'ALL' | 'DINE_IN' | 'TAKEAWAY' | 'ZOMATO' | 'SWIGGY'
            )
          }
          aria-label="Filter archive by channel"
          className="min-h-[44px] px-3 rounded-xl bg-[#FBF9F5] border border-[#E2DACD] text-xs"
        >
          <option value="ALL">All Channels</option>
          <option value="DINE_IN">Dine-In</option>
          <option value="TAKEAWAY">Takeaway</option>
          <option value="ZOMATO">Zomato</option>
          <option value="SWIGGY">Swiggy</option>
        </select>
        <select
          value={dateFilter}
          onChange={(e) => setDateFilter(e.target.value as 'ALL' | 'TODAY' | '7D')}
          aria-label="Filter archive by date"
          className="min-h-[44px] px-3 rounded-xl bg-[#FBF9F5] border border-[#E2DACD] text-xs"
        >
          <option value="ALL">All Dates</option>
          <option value="TODAY">Today</option>
          <option value="7D">Last 7 Days</option>
        </select>
        <select
          value={paymentFilter}
          onChange={(e) =>
            setPaymentFilter(
              e.target.value as 'ALL' | CanonicalPaymentMethod | AggregatorChannel
            )
          }
          aria-label="Filter archive by payment method"
          className="min-h-[44px] px-3 rounded-xl bg-[#FBF9F5] border border-[#E2DACD] text-xs"
        >
          <option value="ALL">All Payments</option>
          <option value="UPI">UPI</option>
          <option value="Cash">Cash</option>
          <option value="Card">Card</option>
          <option value="Split">Split</option>
          <option value="ZOMATO">Zomato (Prepaid)</option>
          <option value="SWIGGY">Swiggy (Prepaid)</option>
        </select>
      </div>

      {/* Table */}
      <div className="bg-white rounded-2xl border border-[#E7E2D8] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#EAE4D9] bg-[#FAF8F4] text-xs font-semibold text-[#6E6359]">
                <th className="py-3 px-4">Bill # &amp; Table</th>
                <th className="py-3 px-4">Guest</th>
                <th className="py-3 px-4">Settled At</th>
                <th className="py-3 px-4">Mode</th>
                <th className="py-3 px-4 text-right">Total</th>
                <th className="py-3 px-4 text-right">Receipt</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0EBE2] text-sm">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-xs text-[#6E6359]">
                    {loading ? 'Loading archived bills...' : 'No settled bills match your filter.'}
                  </td>
                </tr>
              ) : (
                filtered.map((b) => (
                  <tr key={b.bill_id} className="hover:bg-[#FAF8F4]">
                    <td className="py-3 px-4">
                      <span className="font-mono text-xs font-bold text-[#1C1613] whitespace-nowrap tabular-nums">
                        {formatPrimaryInvoiceNumber(b)}
                      </span>
                      {b.invoice_number && (
                        <span className="block font-mono text-[11px] text-[#8C8277] whitespace-nowrap tabular-nums">
                          {formatBillNumber(b)}
                        </span>
                      )}
                      {(() => {
                        const ch = getOrderChannel(b);
                        if (isAggregatorChannel(ch)) {
                          return (
                            <span
                              className={`mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-white font-mono text-xs font-bold whitespace-nowrap ${
                                ch === 'ZOMATO' ? 'bg-[#E23744]' : 'bg-[#FC8019]'
                              }`}
                            >
                              <Bike className="w-3 h-3 shrink-0" />
                              <span>
                                {formatAggregatorLabel(
                                  ch,
                                  b.aggregatorOrderId,
                                  formatBillNumber(b)
                                )}
                              </span>
                            </span>
                          );
                        }
                        if (isTakeawayOrder(b)) {
                          return (
                            <span className="mt-1 block w-fit px-2 py-0.5 rounded-md bg-[#6D28D9] text-white font-mono text-xs font-bold whitespace-nowrap">
                              {`PARCEL ${b.token_number || ''}`.trim()}
                            </span>
                          );
                        }
                        return (
                          <span className="block text-xs text-[#6E6359]">
                            {b.table_id}
                          </span>
                        );
                      })()}
                    </td>
                    <td className="py-3 px-4">
                      <span className="font-medium text-[#1C1613]">{b.customer_name}</span>
                      {b.customer_phone && (
                        <span className="block font-mono text-xs text-[#6E6359]">
                          {b.customer_phone}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-xs text-[#6E6359] tabular-nums">
                      {new Date(b.paid_at || b.created_at).toLocaleString('en-IN', {
                        day: '2-digit',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </td>
                    <td className="py-3 px-4 text-xs font-semibold text-[#1C1613]">
                      {(() => {
                        const ch = getOrderChannel(b);
                        if (isAggregatorChannel(ch)) {
                          return (
                            <div>
                              <span
                                className={
                                  ch === 'ZOMATO'
                                    ? 'text-[#E23744] font-bold'
                                    : 'text-[#D96506] font-bold'
                                }
                              >
                                {formatPaymentLabel(b)}
                              </span>
                              {typeof b.estimatedNetPayoutInr === 'number' && (
                                <span className="block text-[11px] font-normal text-[#6E6359] font-mono tabular-nums mt-0.5">
                                  Net {formatINR(b.estimatedNetPayoutInr)} · Sec 9(5)
                                </span>
                              )}
                            </div>
                          );
                        }
                        const mode = normalizePaymentMethod(b.payment_method);
                        const splitSub =
                          mode === 'Split'
                            ? formatSplitBreakdown(b.payment_splits, 'compact')
                            : '';
                        return (
                          <div>
                            <span
                              className={
                                mode === 'Split' ? 'text-[#9A4D1A] font-bold' : ''
                              }
                            >
                              {mode || '—'}
                            </span>
                            {splitSub && (
                              <span className="block text-xs font-normal text-[#6E6359] font-mono tabular-nums mt-0.5">
                                {splitSub}
                              </span>
                            )}
                          </div>
                        );
                      })()}
                    </td>
                    <td className="py-3 px-4 text-right font-mono font-bold tabular-nums text-[#1C1613]">
                      {formatINR(b.total)}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => setReprintBill(b)}
                        className="min-h-[44px] px-3 rounded-lg border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-xs font-semibold inline-flex items-center gap-1.5"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        <span>Reprint</span>
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {hasMore && (
          <div className="p-3.5 border-t border-[#EAE4D9] text-center">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadPage(false)}
              className="min-h-[44px] px-5 rounded-xl bg-[#1C1613] text-white text-xs font-semibold"
            >
              {loading ? 'Loading...' : 'Load More (Next 50)'}
            </button>
          </div>
        )}
      </div>

      {reprintBill && (
        <ThermalReceiptModal
          bill={reprintBill}
          settings={cafe.settings}
          onClose={() => setReprintBill(null)}
        />
      )}
    </div>
  );
}

// ============================================================================
// 2. MENU & PRICING MANAGER TAB (Writes cleanly to single cafes/default_cafe doc)
// ============================================================================
export function MenuManagerTab({ cafe }: { cafe: CafeDoc }) {
  const { cafeInventory } = usePortalData();
  const [menuSubTab, setMenuSubTab] = useState<'ITEMS' | 'CATEGORIES'>('ITEMS');
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('ALL');
  const [editingItem, setEditingItem] = useState<MenuItem | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showCsvImport, setShowCsvImport] = useState(false);
  const [importToast, setImportToast] = useState('');

  useEffect(() => {
    if (!editingItem) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setEditingItem(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editingItem]);

  const resolvedCategories = useMemo(
    () => getResolvedCategories(cafe, CATEGORY_IMAGE_MAP),
    [cafe]
  );

  const categories = useMemo(
    () => resolvedCategories.map((c) => c.name),
    [resolvedCategories]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return cafe.menuItems.filter((item) => {
      if (catFilter !== 'ALL' && item.category !== catFilter) return false;
      if (q) {
        return (
          item.name.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [cafe.menuItems, search, catFilter]);

  const startNewItem = () => {
    setIsNew(true);
    setEditingItem({
      id: `item_${Date.now().toString(36)}`,
      name: '',
      category: categories[0] || 'Starters',
      menuGroup: 'LATEST',
      price: 100,
      dietary: 'VEG',
      station: 'KITCHEN',
      description: '',
      imageUrl: MENU_IMAGES.BIRIYANI_TANDOORI,
      inStock: true,
      modifierGroups: [],
      popular: false,
      isUpsell: false,
      taxExempt: false,
    });
  };

  const aggConfig = useMemo(
    () => resolveAggregatorConfig(cafe.settings),
    [cafe.settings]
  );

  const handleSaveItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem || !editingItem.name.trim()) return;
    setSaving(true);
    try {
      const cleanedItem: MenuItem = { ...editingItem };
      if (
        cleanedItem.aggregatorPrice === undefined ||
        cleanedItem.aggregatorPrice === null ||
        !Number.isFinite(cleanedItem.aggregatorPrice) ||
        cleanedItem.aggregatorPrice <= 0
      ) {
        delete cleanedItem.aggregatorPrice;
      } else {
        cleanedItem.aggregatorPrice = Math.round(cleanedItem.aggregatorPrice * 100) / 100;
      }
      const nextItems = isNew
        ? [cleanedItem, ...cafe.menuItems]
        : cafe.menuItems.map((m) => (m.id === cleanedItem.id ? cleanedItem : m));
      await updateCafeDoc({ menuItems: nextItems });
      setEditingItem(null);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteItem = async (id: string) => {
    const nextItems = cafe.menuItems.filter((m) => m.id !== id);
    await updateCafeDoc({ menuItems: nextItems });
  };

  const handleToggleFeatured = async (item: MenuItem) => {
    const nextFlag = !(item.popular || item.isFeatured);
    const nextItems = cafe.menuItems.map((m) =>
      m.id === item.id ? { ...m, popular: nextFlag, isFeatured: nextFlag } : m
    );
    await updateCafeDoc({ menuItems: nextItems });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-[#1C1613]">
            Menu &amp; Pricing Manager
          </h2>
          <p className="text-xs text-[#6E6359]">
            {cafe.menuItems.length} dishes across {categories.length} categories · Stored in 1 Firestore doc
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div
            className="inline-flex items-center p-1 rounded-xl bg-[#EDE8DF] border border-[#E2DACD]"
            role="tablist"
            aria-label="Menu manager mode"
          >
            <button
              type="button"
              role="tab"
              aria-selected={menuSubTab === 'ITEMS'}
              onClick={() => setMenuSubTab('ITEMS')}
              className={`min-h-[44px] px-3.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                menuSubTab === 'ITEMS'
                  ? 'bg-white text-[#1C1613] shadow-xs'
                  : 'text-[#6E6359] hover:text-[#1C1613]'
              }`}
            >
              Items ({cafe.menuItems.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={menuSubTab === 'CATEGORIES'}
              onClick={() => setMenuSubTab('CATEGORIES')}
              className={`min-h-[44px] px-3.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                menuSubTab === 'CATEGORIES'
                  ? 'bg-white text-[#1C1613] shadow-xs'
                  : 'text-[#6E6359] hover:text-[#1C1613]'
              }`}
            >
              Categories &amp; Schedules ({categories.length})
            </button>
          </div>

          {menuSubTab === 'ITEMS' && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowCsvImport(true)}
                className="min-h-[44px] px-3.5 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-[#1C1613] text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
              >
                <Upload className="w-4 h-4 text-brand-accent" />
                <span>Import CSV</span>
              </button>
              <button
                type="button"
                onClick={startNewItem}
                className="min-h-[44px] px-4 rounded-xl bg-brand-accent text-white text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                <span>Add Menu Item</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {importToast && (
        <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-2.5 text-xs font-semibold text-[#15803D] flex items-center justify-between gap-2">
          <span>{importToast}</span>
          <button
            type="button"
            onClick={() => setImportToast('')}
            className="text-[#15803D] hover:underline text-xs font-bold"
          >
            Dismiss
          </button>
        </div>
      )}

      {menuSubTab === 'CATEGORIES' ? (
        <CategoryManagerPanel cafe={cafe} />
      ) : (
        <>
          <div className="bg-white rounded-2xl border border-[#E7E2D8] p-3.5 flex flex-wrap gap-2.5">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-4 h-4 text-[#6E6359] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search menu item to edit price or details..."
                className="w-full min-h-[44px] pl-9 pr-3 rounded-xl bg-[#FBF9F5] border border-[#E2DACD] text-xs outline-none focus:border-[#9A4D1A]"
              />
            </div>
            <select
              value={catFilter}
              onChange={(e) => setCatFilter(e.target.value)}
              aria-label="Filter menu manager category"
              className="min-h-[44px] px-3 rounded-xl bg-[#FBF9F5] border border-[#E2DACD] text-xs"
            >
              <option value="ALL">All Categories ({categories.length})</option>
              {categories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <div className="bg-white rounded-2xl border border-[#E7E2D8] divide-y divide-[#F0EBE2]">
            {filtered.map((item) => {
              const cogs = computeDishCogs(item, cafeInventory);
              const aggEffectivePrice = aggConfig.enabled
                ? resolveDishChannelPrice(item, 'ZOMATO', cafe.settings)
                : item.price;
              const showAggBadge =
                aggConfig.enabled && aggEffectivePrice !== item.price;
              return (
              <div
                key={item.id}
                className="p-3.5 flex items-center justify-between gap-3 hover:bg-[#FAF8F4]"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <DishThumbnail
                    src={item.imageUrl}
                    alt={item.name}
                    outOfStock={!item.inStock}
                    className="w-14 h-12"
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <DietaryMark dietary={item.dietary} />
                      <p className="text-sm font-semibold text-[#1C1613] truncate">
                        {item.name}
                      </p>
                      {showAggBadge && (
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded-md font-mono text-[11px] font-semibold tabular-nums bg-[#FFF5F5] border border-[#FECACA] text-[#B91C1C]">
                          Agg {formatINR(aggEffectivePrice)}
                        </span>
                      )}
                      {cogs.hasRecipe && (
                        <span
                          className={`inline-flex items-center px-1.5 py-0.5 rounded-md font-mono text-[11px] font-semibold tabular-nums border ${
                            cogs.marginPercent < 55
                              ? 'bg-rose-50 border-rose-200 text-[#B91C1C]'
                              : cogs.marginPercent < 65
                              ? 'bg-amber-50 border-amber-200 text-[#92400E]'
                              : 'bg-emerald-50 border-emerald-200 text-[#15803D]'
                          }`}
                        >
                          Cost {formatINR(Math.round(cogs.costInr))} · {Math.round(cogs.marginPercent)}% margin
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#6E6359] truncate mt-0.5">
                      {item.category} · {item.station} ·{' '}
                      {item.inStock ? 'In Stock' : 'Out of Stock'}
                      {item.popular || item.isFeatured ? ' · Bestseller' : ''}
                      {item.isUpsell ? ' · Cart Upsell' : ''}
                      {item.taxExempt ? ' · 0% GST' : ''}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span className="font-mono text-sm font-bold text-[#1C1613] tabular-nums mr-1">
                    {formatINR(item.price)}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleToggleFeatured(item)}
                    title={
                      item.popular || item.isFeatured
                        ? 'Remove from Bestsellers strip'
                        : 'Feature in Bestsellers strip'
                    }
                    aria-label={
                      item.popular || item.isFeatured
                        ? `Unfeature ${item.name}`
                        : `Mark ${item.name} as Bestseller`
                    }
                    className={`min-h-[44px] min-w-[44px] rounded-xl border flex items-center justify-center transition-colors ${
                      item.popular || item.isFeatured
                        ? 'bg-amber-50 border-amber-300 text-[#B45309]'
                        : 'bg-white border-[#E2DACD] text-[#8C8277] hover:bg-[#F3EFE8]'
                    }`}
                  >
                    <Star
                      className={`w-4 h-4 ${
                        item.popular || item.isFeatured ? 'fill-[#B45309]' : ''
                      }`}
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIsNew(false);
                      setEditingItem({ ...item });
                    }}
                    aria-label={`Edit ${item.name}`}
                    className="min-h-[44px] min-w-[44px] rounded-xl border border-[#E2DACD] bg-white hover:bg-[#F3EFE8] flex items-center justify-center text-[#1C1613]"
                  >
                    <Edit3 className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteItem(item.id)}
                    aria-label={`Delete ${item.name}`}
                    className="min-h-[44px] min-w-[44px] rounded-xl border border-rose-200 bg-white hover:bg-rose-50 flex items-center justify-center text-[#B91C1C]"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
              );
            })}
          </div>
        </>
      )}

      {/* Add / Edit Item Modal */}
      {editingItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={isNew ? 'Add Menu Item' : `Edit ${editingItem.name}`}
        >
          <form
            onSubmit={handleSaveItem}
            className="w-full max-w-lg max-h-[90vh] bg-white rounded-2xl border border-[#E7E2D8] flex flex-col overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-[#EAE4D9] flex items-center justify-between">
              <h3 className="text-base font-bold text-[#1C1613]">
                {isNew ? 'Add Menu Item' : `Edit ${editingItem.name}`}
              </h3>
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                aria-label="Close item editor"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-[#F3EFE8]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4 text-sm">
              <div>
                <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                  Dish Name
                </label>
                <input
                  type="text"
                  required
                  value={editingItem.name}
                  onChange={(e) =>
                    setEditingItem({ ...editingItem, name: e.target.value })
                  }
                  className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                    Category
                  </label>
                  <input
                    type="text"
                    required
                    list="brewos-category-list"
                    value={editingItem.category}
                    onChange={(e) => {
                      const cat = e.target.value;
                      setEditingItem({
                        ...editingItem,
                        category: cat,
                        imageUrl: CATEGORY_IMAGE_MAP[cat] || editingItem.imageUrl,
                      });
                    }}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5]"
                  />
                  <datalist id="brewos-category-list">
                    {categories.map((c) => (
                      <option key={c} value={c} />
                    ))}
                  </datalist>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                    Price (₹ INR)
                  </label>
                  <input
                    type="number"
                    required
                    min={1}
                    value={editingItem.price}
                    onChange={(e) =>
                      setEditingItem({
                        ...editingItem,
                        price: Number(e.target.value) || 0,
                      })
                    }
                    className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono tabular-nums"
                  />
                </div>
              </div>

              {aggConfig.enabled && (
                <div>
                  <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                    Aggregator Price ₹ (Optional — auto-uses {aggConfig.defaultMarkupPercent}% markup if blank)
                  </label>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    placeholder={`Auto: ${formatINR(
                      Math.round(
                        (Number(editingItem.price) || 0) *
                          (1 + aggConfig.defaultMarkupPercent / 100)
                      )
                    )}`}
                    value={
                      editingItem.aggregatorPrice !== undefined
                        ? editingItem.aggregatorPrice
                        : ''
                    }
                    onChange={(e) => {
                      const raw = e.target.value.trim();
                      setEditingItem({
                        ...editingItem,
                        aggregatorPrice: raw === '' ? undefined : Math.max(0, Number(raw) || 0),
                      });
                    }}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono tabular-nums"
                  />
                </div>
              )}

              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                    Dietary
                  </label>
                  <select
                    value={editingItem.dietary}
                    onChange={(e) =>
                      setEditingItem({
                        ...editingItem,
                        dietary: e.target.value as DietaryTag,
                      })
                    }
                    className="w-full min-h-[44px] px-2.5 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs"
                  >
                    <option value="VEG">Veg</option>
                    <option value="NON_VEG">Non-Veg</option>
                    <option value="EGG">Egg</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                    Station
                  </label>
                  <select
                    value={editingItem.station}
                    onChange={(e) =>
                      setEditingItem({
                        ...editingItem,
                        station: e.target.value as Station,
                      })
                    }
                    className="w-full min-h-[44px] px-2.5 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs"
                  >
                    <option value="KITCHEN">Kitchen</option>
                    <option value="BARISTA">Barista</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                    Section
                  </label>
                  <select
                    value={editingItem.menuGroup}
                    onChange={(e) =>
                      setEditingItem({
                        ...editingItem,
                        menuGroup: e.target.value as MenuGroup,
                      })
                    }
                    className="w-full min-h-[44px] px-2.5 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs"
                  >
                    <option value="LATEST">Latest Menu</option>
                    <option value="ARCHIVE">Classic Archive</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                  Description
                </label>
                <textarea
                  rows={2}
                  value={editingItem.description}
                  onChange={(e) =>
                    setEditingItem({ ...editingItem, description: e.target.value })
                  }
                  className="w-full p-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                  Dish Image Preset / URL
                </label>
                <select
                  value={editingItem.imageUrl}
                  onChange={(e) =>
                    setEditingItem({ ...editingItem, imageUrl: e.target.value })
                  }
                  className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs"
                >
                  <option value={MENU_IMAGES.BIRIYANI_TANDOORI}>
                    Biriyani, Tandoori &amp; Indian Gravy Studio Photo
                  </option>
                  <option value={MENU_IMAGES.WOK_NOODLES}>
                    Wok Fried Rice, Noodles &amp; Soup Studio Photo
                  </option>
                  <option value={MENU_IMAGES.SHAWARMA_BURGERS}>
                    Shawarma, Burgers &amp; Pasta Studio Photo
                  </option>
                  <option value={MENU_IMAGES.STARTERS_CHICKEN}>
                    Starters, Chicken, Beef &amp; Momos Studio Photo
                  </option>
                  <option value={MENU_IMAGES.FRAPPES_MOCKTAILS}>
                    Mocktails &amp; Coffee Frappes Studio Photo
                  </option>
                  <option value={MENU_IMAGES.JUICES_SHAKES}>
                    Fresh Juices &amp; Thick Shakes Studio Photo
                  </option>
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-5 pt-1">
                <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editingItem.inStock}
                    onChange={(e) =>
                      setEditingItem({ ...editingItem, inStock: e.target.checked })
                    }
                    className="w-4 h-4 accent-[#9A4D1A]"
                  />
                  <span>In Stock</span>
                </label>
                <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(editingItem.popular || editingItem.isFeatured)}
                    onChange={(e) =>
                      setEditingItem({
                        ...editingItem,
                        popular: e.target.checked,
                        isFeatured: e.target.checked,
                      })
                    }
                    className="w-4 h-4 accent-[#9A4D1A]"
                  />
                  <span>Bestseller / Featured</span>
                </label>
                <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(editingItem.taxExempt)}
                    onChange={(e) =>
                      setEditingItem({
                        ...editingItem,
                        taxExempt: e.target.checked,
                      })
                    }
                    className="w-4 h-4 accent-[#9A4D1A]"
                  />
                  <span>Tax-Exempt (0% GST · MRP drinks)</span>
                </label>
              </div>
            </div>

            <div className="p-4 border-t border-[#EAE4D9] flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                className="min-h-[44px] px-4 rounded-xl border border-[#D8D0C3] text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="min-h-[44px] px-5 rounded-xl bg-[#1C1613] text-white text-xs font-bold"
              >
                {saving ? 'Saving...' : 'Save Dish'}
              </button>
            </div>
          </form>
        </div>
      )}

      {showCsvImport && (
        <CsvMenuImportModal
          cafe={cafe}
          onClose={() => setShowCsvImport(false)}
          onImported={(msg) => {
            setImportToast(msg);
            window.setTimeout(() => setImportToast(''), 5000);
          }}
        />
      )}
    </div>
  );
}

// Floor & QR and Settings tabs are cleanly modularized in ./FloorAndSettingsTabs.tsx


// ============================================================================
// 4. ANALYTICS, CUSTOMER CRM & VOID AUDIT LOGS (Executive Batch 3 Dashboard)
// ============================================================================
export function AnalyticsCrmAuditTab({
  cafe,
  onNavigateSettings,
}: {
  cafe: CafeDoc;
  onNavigateSettings?: () => void;
}) {
  return (
    <AnalyticsDashboardTab cafe={cafe} onNavigateSettings={onNavigateSettings} />
  );
}

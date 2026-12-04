import React, { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  Activity,
  Database,
  Edit3,
  ExternalLink,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import {
  Bill,
  CafeDoc,
  DbTelemetry,
  DietaryTag,
  MenuGroup,
  MenuItem,
  CanonicalPaymentMethod,
  ParcelChargeMode,
  Station,
} from '../../types/brewos';
import {
  backfillPastBillsIntoSummariesOnce,
  fetchArchivedBillsPage,
  IS_FIREBASE_LIVE,
  PaginatedResult,
  resetLocalPreviewData,
  seedSevenDaySampleOrdersOnce,
  updateCafeDoc,
} from '../../services/db';
import { buildDefaultTables, CATEGORY_IMAGE_MAP, MENU_IMAGES } from '../../data/seedMenu';
import {
  formatINR,
  formatSplitBreakdown,
  isTakeawayOrder,
  normalizePaymentMethod,
} from '../../utils/billing';
import {
  DEFAULT_MISSING_REGULAR_WHATSAPP_TEMPLATE,
  DEFAULT_VIP_WHATSAPP_TEMPLATE,
} from '../../utils/analytics';
import { getResolvedCategories } from '../../utils/menuSchedule';
import { getEffectiveUpiPayeeName, isValidUpiId } from '../../utils/upi';
import { DietaryMark, DishThumbnail } from '../shared/DietaryMark';
import { ThermalReceiptModal } from '../shared/ThermalReceiptModal';
import { UpiQrCard } from '../shared/UpiQrCard';
import { AnalyticsDashboardTab } from './AnalyticsDashboardTab';
import { CategoryManagerPanel } from './CategoryManagerPanel';

// ============================================================================
// 1. BILL ARCHIVE TAB (On-Demand Paginated limit(50) + Load More — ZERO onSnapshot)
// ============================================================================
export function BillArchiveTab({ cafe }: { cafe: CafeDoc }) {
  const [bills, setBills] = useState<Bill[]>([]);
  const [cursor, setCursor] = useState<PaginatedResult<Bill>['cursor']>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);

  const [search, setSearch] = useState('');
  const [paymentFilter, setPaymentFilter] = useState<'ALL' | CanonicalPaymentMethod>('ALL');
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
      const normalizedMode = normalizePaymentMethod(b.payment_method);
      if (paymentFilter !== 'ALL' && normalizedMode !== paymentFilter) return false;
      const ts = b.paid_at || b.created_at;
      if (dateFilter === 'TODAY' && ts < startOfToday.getTime()) return false;
      if (dateFilter === '7D' && ts < now - 7 * 86400 * 1000) return false;
      if (q) {
        return (
          b.customer_name.toLowerCase().includes(q) ||
          b.customer_phone.includes(q) ||
          b.bill_id.toLowerCase().includes(q) ||
          b.table_id.toLowerCase().includes(q) ||
          (b.token_number || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [bills, search, paymentFilter, dateFilter]);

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
          className="min-h-[42px] px-4 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-xs font-semibold text-[#1C1613] flex items-center gap-2"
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
            className="w-full min-h-[42px] pl-9 pr-3 rounded-xl bg-[#FBF9F5] border border-[#E2DACD] text-xs outline-none focus:border-[#9A4D1A]"
          />
        </div>
        <select
          value={dateFilter}
          onChange={(e) => setDateFilter(e.target.value as 'ALL' | 'TODAY' | '7D')}
          aria-label="Filter archive by date"
          className="min-h-[42px] px-3 rounded-xl bg-[#FBF9F5] border border-[#E2DACD] text-xs"
        >
          <option value="ALL">All Dates</option>
          <option value="TODAY">Today</option>
          <option value="7D">Last 7 Days</option>
        </select>
        <select
          value={paymentFilter}
          onChange={(e) =>
            setPaymentFilter(e.target.value as 'ALL' | CanonicalPaymentMethod)
          }
          aria-label="Filter archive by payment method"
          className="min-h-[42px] px-3 rounded-xl bg-[#FBF9F5] border border-[#E2DACD] text-xs"
        >
          <option value="ALL">All Payments</option>
          <option value="UPI">UPI</option>
          <option value="Cash">Cash</option>
          <option value="Card">Card</option>
          <option value="Split">Split</option>
        </select>
      </div>

      {/* Table */}
      <div className="bg-white rounded-2xl border border-[#E7E2D8] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#EAE4D9] bg-[#FAF8F4] text-[11px] font-semibold text-[#6E6359]">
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
                      <span className="font-mono text-xs font-bold text-[#1C1613]">
                        {b.bill_id}
                      </span>
                      <span className="block text-xs text-[#6E6359]">
                        {isTakeawayOrder(b)
                          ? `Takeaway${b.token_number ? ` · ${b.token_number}` : ''}`
                          : b.table_id}
                      </span>
                    </td>
                    <td className="py-3 px-4">
                      <span className="font-medium text-[#1C1613]">{b.customer_name}</span>
                      {b.customer_phone && (
                        <span className="block font-mono text-[11px] text-[#6E6359]">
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
                              <span className="block text-[11px] font-normal text-[#6E6359] font-mono tabular-nums mt-0.5">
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
                        className="min-h-[38px] px-3 rounded-lg border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-xs font-semibold inline-flex items-center gap-1.5"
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
              className="min-h-[42px] px-5 rounded-xl bg-[#1C1613] text-white text-xs font-semibold"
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
  const [menuSubTab, setMenuSubTab] = useState<'ITEMS' | 'CATEGORIES'>('ITEMS');
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('ALL');
  const [editingItem, setEditingItem] = useState<MenuItem | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [saving, setSaving] = useState(false);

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
    });
  };

  const handleSaveItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem || !editingItem.name.trim()) return;
    setSaving(true);
    try {
      const nextItems = isNew
        ? [editingItem, ...cafe.menuItems]
        : cafe.menuItems.map((m) => (m.id === editingItem.id ? editingItem : m));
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
              className={`min-h-[38px] px-3.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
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
              className={`min-h-[38px] px-3.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                menuSubTab === 'CATEGORIES'
                  ? 'bg-white text-[#1C1613] shadow-xs'
                  : 'text-[#6E6359] hover:text-[#1C1613]'
              }`}
            >
              Categories &amp; Schedules ({categories.length})
            </button>
          </div>

          {menuSubTab === 'ITEMS' && (
            <button
              type="button"
              onClick={startNewItem}
              className="min-h-[44px] px-4 rounded-xl bg-[#9A4D1A] hover:bg-[#7F3D13] text-white text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              <span>Add Menu Item</span>
            </button>
          )}
        </div>
      </div>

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
                className="w-full min-h-[42px] pl-9 pr-3 rounded-xl bg-[#FBF9F5] border border-[#E2DACD] text-xs outline-none focus:border-[#9A4D1A]"
              />
            </div>
            <select
              value={catFilter}
              onChange={(e) => setCatFilter(e.target.value)}
              aria-label="Filter menu manager category"
              className="min-h-[42px] px-3 rounded-xl bg-[#FBF9F5] border border-[#E2DACD] text-xs"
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
            {filtered.map((item) => (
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
                    <div className="flex items-center gap-2">
                      <DietaryMark dietary={item.dietary} />
                      <p className="text-sm font-semibold text-[#1C1613] truncate">
                        {item.name}
                      </p>
                    </div>
                    <p className="text-xs text-[#6E6359] truncate mt-0.5">
                      {item.category} · {item.station} ·{' '}
                      {item.inStock ? 'In Stock' : 'Out of Stock'}
                      {item.isUpsell ? ' · Cart Upsell' : ''}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span className="font-mono text-sm font-bold text-[#1C1613] tabular-nums mr-1">
                    {formatINR(item.price)}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setIsNew(false);
                      setEditingItem({ ...item });
                    }}
                    aria-label={`Edit ${item.name}`}
                    className="min-h-[40px] min-w-[40px] rounded-xl border border-[#E2DACD] bg-white hover:bg-[#F3EFE8] flex items-center justify-center text-[#1C1613]"
                  >
                    <Edit3 className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteItem(item.id)}
                    aria-label={`Delete ${item.name}`}
                    className="min-h-[40px] min-w-[40px] rounded-xl border border-rose-200 bg-white hover:bg-rose-50 flex items-center justify-center text-[#B91C1C]"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {/* Add / Edit Item Modal */}
      {editingItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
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

              <div className="flex items-center gap-5 pt-1">
                <label className="inline-flex items-center gap-2 text-xs font-medium">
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
                <label className="inline-flex items-center gap-2 text-xs font-medium">
                  <input
                    type="checkbox"
                    checked={Boolean(editingItem.popular)}
                    onChange={(e) =>
                      setEditingItem({ ...editingItem, popular: e.target.checked })
                    }
                    className="w-4 h-4 accent-[#9A4D1A]"
                  />
                  <span>Mark Bestseller</span>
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
    </div>
  );
}

// ============================================================================
// 3. TABLES, SECURITY, SYNC HEALTH & QR TENTS TAB
// ============================================================================
export function TablesSecurityQrTab({
  cafe,
  telemetry,
  demoSwitcherHiddenByUrl,
  onUnlockDemoSwitcher,
}: {
  cafe: CafeDoc;
  telemetry: DbTelemetry;
  demoSwitcherHiddenByUrl: boolean;
  onUnlockDemoSwitcher: () => void;
}) {
  const [settings, setSettings] = useState({
    ...cafe.settings,
    upiId: cafe.settings.upiId ?? '',
    upiPayeeName: cafe.settings.upiPayeeName ?? '',
    ownerWhatsappNumber: cafe.settings.ownerWhatsappNumber ?? '',
    parcelChargeMode: (cafe.settings.parcelChargeMode ?? 'PER_ITEM') as ParcelChargeMode,
    parcelChargeAmount: cafe.settings.parcelChargeAmount ?? 15,
    googleReviewUrl: cafe.settings.googleReviewUrl ?? '',
    vipWhatsappTemplate:
      cafe.settings.vipWhatsappTemplate ?? DEFAULT_VIP_WHATSAPP_TEMPLATE,
    missingRegularWhatsappTemplate:
      cafe.settings.missingRegularWhatsappTemplate ??
      DEFAULT_MISSING_REGULAR_WHATSAPP_TEMPLATE,
  });
  const [tableCount, setTableCount] = useState(cafe.tables.length);
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [upiError, setUpiError] = useState('');
  const [qrSvgs, setQrSvgs] = useState<Record<string, string>>({});
  const [backfilling, setBackfilling] = useState(false);
  const [backfillResult, setBackfillResult] = useState('');

  useEffect(() => {
    setSettings({
      ...cafe.settings,
      upiId: cafe.settings.upiId ?? '',
      upiPayeeName: cafe.settings.upiPayeeName ?? '',
      ownerWhatsappNumber: cafe.settings.ownerWhatsappNumber ?? '',
      parcelChargeMode: (cafe.settings.parcelChargeMode ?? 'PER_ITEM') as ParcelChargeMode,
      parcelChargeAmount: cafe.settings.parcelChargeAmount ?? 15,
      googleReviewUrl: cafe.settings.googleReviewUrl ?? '',
      vipWhatsappTemplate:
        cafe.settings.vipWhatsappTemplate ?? DEFAULT_VIP_WHATSAPP_TEMPLATE,
      missingRegularWhatsappTemplate:
        cafe.settings.missingRegularWhatsappTemplate ??
        DEFAULT_MISSING_REGULAR_WHATSAPP_TEMPLATE,
    });
    setTableCount(cafe.tables.length);
  }, [cafe]);

  // Generate crisp SVG QR codes for every table URL
  useEffect(() => {
    let cancelled = false;
    const origin =
      typeof window !== 'undefined' ? window.location.origin : 'https://brewos.pages.dev';

    const buildAll = async () => {
      const next: Record<string, string> = {};
      for (const t of cafe.tables) {
        const url = `${origin}/?portal=customer&table=${t.id}`;
        try {
          next[t.id] = await QRCode.toString(url, {
            type: 'svg',
            margin: 1,
            color: { dark: '#1C1613', light: '#FFFFFF' },
          });
        } catch {
          next[t.id] = '';
        }
      }
      if (!cancelled) setQrSvgs(next);
    };

    void buildAll();
    return () => {
      cancelled = true;
    };
  }, [cafe.tables]);

  const trimmedUpiId = (settings.upiId || '').trim();
  const hasInvalidUpi = trimmedUpiId.length > 0 && !isValidUpiId(trimmedUpiId);
  const trimmedReviewUrl = (settings.googleReviewUrl || '').trim();
  const isReviewUrlTestable =
    trimmedReviewUrl.startsWith('https://') || trimmedReviewUrl.startsWith('http://');

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (hasInvalidUpi) {
      setUpiError('Please enter a valid UPI ID containing "@" (e.g., merchant@okaxis).');
      return;
    }
    setUpiError('');
    setSaving(true);
    try {
      const clampedCount = Math.min(24, Math.max(1, tableCount));
      const tables =
        clampedCount === cafe.tables.length
          ? cafe.tables
          : buildDefaultTables(clampedCount);
      await updateCafeDoc({
        settings: {
          ...settings,
          upiId: trimmedUpiId,
          upiPayeeName: (settings.upiPayeeName || '').trim(),
          ownerWhatsappNumber: (settings.ownerWhatsappNumber || '')
            .replace(/\D/g, '')
            .slice(0, 12),
          parcelChargeMode: settings.parcelChargeMode || 'PER_ITEM',
          parcelChargeAmount: Math.max(0, Number(settings.parcelChargeAmount) || 0),
          googleReviewUrl: trimmedReviewUrl,
          vipWhatsappTemplate:
            (settings.vipWhatsappTemplate || '').trim() ||
            DEFAULT_VIP_WHATSAPP_TEMPLATE,
          missingRegularWhatsappTemplate:
            (settings.missingRegularWhatsappTemplate || '').trim() ||
            DEFAULT_MISSING_REGULAR_WHATSAPP_TEMPLATE,
        },
        tables,
      });
      setSavedToast(true);
      window.setTimeout(() => setSavedToast(false), 2500);
    } finally {
      setSaving(false);
    }
  };

  const handleBackfillSummaries = async () => {
    setBackfilling(true);
    setBackfillResult('');
    try {
      const res = await backfillPastBillsIntoSummariesOnce(500);
      setBackfillResult(
        `Synced ${res.billsScanned} paid bills & ${res.voidsScanned} voids into ${res.daysUpdated} daily summaries and ${res.customersUpdated} customer profiles.`
      );
    } catch (err) {
      console.error('Backfill failed:', err);
      setBackfillResult('Could not complete sync. Please check Firestore connection and retry.');
    } finally {
      setBackfilling(false);
    }
  };

  const handleSeedSampleOrders = async () => {
    setBackfilling(true);
    setBackfillResult('');
    try {
      const res = await seedSevenDaySampleOrdersOnce(cafe.menuItems);
      setBackfillResult(
        `Loaded ${res.billsSeeded} sample orders across ${res.daysSeeded} days (${res.customersSeeded} customers, ${res.voidsSeeded} voids). Open Analytics to explore.`
      );
    } catch (err) {
      console.error('Sample seed failed:', err);
      setBackfillResult('Could not load sample orders. Please check connection and retry.');
    } finally {
      setBackfilling(false);
    }
  };

  const regenerateDailyPin = () => {
    const pin = String(Math.floor(1000 + Math.random() * 9000));
    setSettings((s) => ({ ...s, dailyPin: pin }));
  };

  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'https://brewos.pages.dev';

  return (
    <div className="space-y-6">
      {/* Sync Health & Quota Diagnostics (Rule 7) */}
      <section className="no-print bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Activity className="w-5 h-5 text-[#15803D]" />
            <div>
              <h3 className="text-base font-bold text-[#1C1613]">
                Sync Health &amp; Session Reads
              </h3>
              <p className="text-xs text-[#6E6359]">
                Mode:{' '}
                <strong className="text-[#1C1613]">
                  {telemetry.mode === 'FIRESTORE_LIVE'
                    ? 'Firebase Firestore Live (Persistent Multi-Tab Cache)'
                    : 'Local Preview Mode (localStorage + BroadcastChannel)'}
                </strong>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 flex-wrap">
            <div className="px-3 py-1.5 rounded-xl bg-[#F7F5F0] border border-[#E7E2D8] text-xs font-mono tabular-nums text-[#1C1613]">
              Reads: <strong>{telemetry.sessionReads}</strong> · Writes:{' '}
              <strong>{telemetry.sessionWrites}</strong> · Listeners:{' '}
              <strong>{telemetry.activeListeners}</strong>
            </div>

            {!IS_FIREBASE_LIVE && (
              <button
                type="button"
                onClick={resetLocalPreviewData}
                className="min-h-[40px] px-3 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-xs font-semibold text-[#1C1613] flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset Demo Data</span>
              </button>
            )}
          </div>
        </div>

        {demoSwitcherHiddenByUrl && (
          <div className="pt-3 border-t border-[#EAE4D9] flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1 text-xs text-[#6E6359]">
              <p>
                <strong className="text-[#1C1613]">Production Staff Bookmarks:</strong>{' '}
                KDS{' '}
                <a
                  href={`${origin}/?portal=order`}
                  className="font-mono text-[#9A4D1A] underline"
                >
                  /?portal=order
                </a>{' '}
                · Admin POS{' '}
                <a
                  href={`${origin}/?portal=admin`}
                  className="font-mono text-[#9A4D1A] underline"
                >
                  /?portal=admin
                </a>
              </p>
            </div>
            <button
              type="button"
              onClick={onUnlockDemoSwitcher}
              className="min-h-[38px] px-3 rounded-xl border border-[#D8D0C3] text-xs font-semibold text-[#1C1613] flex items-center gap-1.5 whitespace-nowrap"
            >
              <Unlock className="w-3.5 h-3.5" />
              <span>Show Portal Switcher</span>
            </button>
          </div>
        )}
      </section>

      {/* Cafe Settings, Tables & Security PINs */}
      <form
        onSubmit={handleSaveSettings}
        className="no-print bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-5"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-[#9A4D1A]" />
            <h3 className="text-base font-bold text-[#1C1613]">
              Cafe Profile, Tables &amp; Security
            </h3>
          </div>
          {savedToast && (
            <span className="text-xs font-semibold text-[#15803D]">
              Saved to cafe document!
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
          <div>
            <label className="block text-xs font-semibold text-[#6E6359] mb-1">
              Cafe / Restaurant Name
            </label>
            <input
              type="text"
              value={settings.cafeName}
              onChange={(e) => setSettings({ ...settings, cafeName: e.target.value })}
              className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5]"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#6E6359] mb-1">
              GSTIN (Printed on Thermal Receipts)
            </label>
            <input
              type="text"
              value={settings.gstin}
              onChange={(e) => setSettings({ ...settings, gstin: e.target.value })}
              className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs font-semibold text-[#6E6359] mb-1">
              Address
            </label>
            <input
              type="text"
              value={settings.address}
              onChange={(e) => setSettings({ ...settings, address: e.target.value })}
              className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5]"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-3 border-t border-[#EAE4D9]">
          <div>
            <label className="block text-xs font-semibold text-[#6E6359] mb-1">
              Number of Tables (1–24)
            </label>
            <input
              type="number"
              min={1}
              max={24}
              value={tableCount}
              onChange={(e) => setTableCount(Number(e.target.value) || 8)}
              className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono tabular-nums"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#6E6359] mb-1">
              Customer Payment Mode
            </label>
            <select
              value={settings.paymentMode}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  paymentMode: e.target.value as 'PAY_AT_COUNTER' | 'PREPAID_UPI_DEMO',
                })
              }
              className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs"
            >
              <option value="PAY_AT_COUNTER">Pay at Counter (Postpaid)</option>
              <option value="PREPAID_UPI_DEMO">Prepaid UPI Demo</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#6E6359] mb-1">
              Thermal Paper Width
            </label>
            <select
              value={settings.receiptWidth}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  receiptWidth: e.target.value as '58mm' | '80mm',
                })
              }
              className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs"
            >
              <option value="80mm">80mm Standard Thermal</option>
              <option value="58mm">58mm Compact Bluetooth</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t border-[#EAE4D9]">
          {/* Daily Table PIN */}
          <div className="p-3.5 rounded-xl bg-[#FAF8F4] border border-[#EAE4D9] space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-[#1C1613]">
                Daily Table PIN Gate (QR Entry)
              </span>
              <label className="inline-flex items-center gap-2 text-xs font-semibold">
                <input
                  type="checkbox"
                  checked={settings.dailyPinEnabled}
                  onChange={(e) =>
                    setSettings({ ...settings, dailyPinEnabled: e.target.checked })
                  }
                  className="w-4 h-4 accent-[#9A4D1A]"
                />
                <span>{settings.dailyPinEnabled ? 'Enabled' : 'Off'}</span>
              </label>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                maxLength={4}
                value={settings.dailyPin}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    dailyPin: e.target.value.replace(/\D/g, '').slice(0, 4),
                  })
                }
                className="flex-1 min-h-[42px] px-3 rounded-xl bg-white border border-[#E2DACD] font-mono text-base tracking-[0.2em] tabular-nums"
              />
              <button
                type="button"
                onClick={regenerateDailyPin}
                className="min-h-[42px] px-3 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-xs font-semibold"
              >
                Regenerate
              </button>
            </div>
          </div>

          {/* 4-Digit Owner PIN */}
          <div className="p-3.5 rounded-xl bg-[#FAF8F4] border border-[#EAE4D9] space-y-2.5">
            <span className="block text-xs font-bold text-[#1C1613]">
              4-Digit Owner Role PIN
            </span>
            <input
              type="text"
              maxLength={4}
              value={settings.ownerPin}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  ownerPin: e.target.value.replace(/\D/g, '').slice(0, 4),
                })
              }
              className="w-full min-h-[42px] px-3 rounded-xl bg-white border border-[#E2DACD] font-mono text-base tracking-[0.2em] tabular-nums"
            />
            <p className="text-[11px] text-[#6E6359]">
              Required when switching from Cashier to Owner role.
            </p>
          </div>
        </div>

        {/* Merchant UPI Settings (0% Gateway Fee — stored inside cafes/default_cafe) */}
        <div className="pt-4 border-t border-[#EAE4D9] space-y-3.5">
          <div>
            <h4 className="text-sm font-bold text-[#1C1613]">
              Merchant UPI Settings (Dynamic Payment QR)
            </h4>
            <p className="text-xs text-[#6E6359] mt-0.5">
              Zero gateway fees. Enables instant exact-amount UPI QR codes in Admin Settlement and the Customer Live Tracker.
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            <div className="lg:col-span-7 space-y-3">
              <div>
                <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                  Merchant UPI ID (VPA)
                </label>
                <input
                  type="text"
                  value={settings.upiId || ''}
                  onChange={(e) => {
                    setSettings({ ...settings, upiId: e.target.value });
                    if (upiError) setUpiError('');
                  }}
                  placeholder="e.g. merchant@okaxis or cafe.pos@upi"
                  className={`w-full min-h-[44px] px-3 rounded-xl border bg-[#FBF9F5] font-mono text-sm outline-none ${
                    hasInvalidUpi || upiError
                      ? 'border-[#B91C1C]'
                      : 'border-[#E2DACD] focus:border-[#9A4D1A]'
                  }`}
                />
                {(hasInvalidUpi || upiError) && (
                  <p className="text-xs font-medium text-[#B91C1C] mt-1">
                    {upiError || 'UPI ID must contain "@" (e.g. merchant@okaxis).'}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                  UPI Payee Display Name (Optional)
                </label>
                <input
                  type="text"
                  value={settings.upiPayeeName || ''}
                  onChange={(e) =>
                    setSettings({ ...settings, upiPayeeName: e.target.value })
                  }
                  placeholder={`Defaults to "${settings.cafeName || 'BrewOS Cafe'}"`}
                  className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-sm outline-none focus:border-[#9A4D1A]"
                />
              </div>
            </div>

            <div className="lg:col-span-5">
              {isValidUpiId(trimmedUpiId) ? (
                <UpiQrCard
                  upiId={trimmedUpiId}
                  payeeName={getEffectiveUpiPayeeName(settings)}
                  amount={100}
                  billId="TEST-001"
                  heading="Live Test QR Preview"
                  compact
                />
              ) : (
                <div className="rounded-xl border border-dashed border-[#D8D0C3] bg-[#FAF8F4] p-4 text-center space-y-1">
                  <p className="text-xs font-semibold text-[#1C1613]">
                    Live Test QR Preview
                  </p>
                  <p className="text-[11px] text-[#6E6359]">
                    Enter a valid UPI ID with <span className="font-mono">@</span> to preview a ₹100 test QR code.
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Parcel Packaging Charge Settings */}
        <div className="pt-4 border-t border-[#EAE4D9] space-y-3">
          <div>
            <h4 className="text-sm font-bold text-[#1C1613]">
              Takeaway / Parcel Packaging Charge Settings
            </h4>
            <p className="text-xs text-[#6E6359] mt-0.5">
              Auto-applied to Takeaway / Parcel token orders (staff can still waive per order).
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                Parcel Charge Mode
              </label>
              <select
                value={settings.parcelChargeMode}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    parcelChargeMode: e.target.value as ParcelChargeMode,
                  })
                }
                className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs font-medium"
              >
                <option value="PER_ITEM">Per Item (₹ × item quantity)</option>
                <option value="FLAT">Flat Once per Bill</option>
                <option value="NONE">None (₹0 Packaging)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                Parcel Charge Amount (₹)
              </label>
              <input
                type="number"
                min={0}
                step={1}
                disabled={settings.parcelChargeMode === 'NONE'}
                value={settings.parcelChargeAmount}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    parcelChargeAmount: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] disabled:opacity-50 font-mono text-sm tabular-nums"
              />
            </div>
          </div>
        </div>

        {/* Day-End Z-Report WhatsApp & Post-Payment Google Review Nudge */}
        <div className="pt-4 border-t border-[#EAE4D9] grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-[#1C1613]">
              Owner WhatsApp Number (Day-End Z-Report)
            </label>
            <div className="flex items-center gap-2">
              <span className="min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FAF8F4] font-mono text-xs font-semibold text-[#6E6359] flex items-center shrink-0">
                +91
              </span>
              <input
                type="tel"
                inputMode="numeric"
                maxLength={10}
                value={settings.ownerWhatsappNumber || ''}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    ownerWhatsappNumber: e.target.value.replace(/\D/g, '').slice(0, 10),
                  })
                }
                placeholder="10-digit mobile number"
                className="flex-1 min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-sm tabular-nums outline-none focus:border-[#9A4D1A]"
              />
            </div>
            <p className="text-[11px] text-[#6E6359]">
              Pre-fills the 1-tap Z-Report WhatsApp recipient for closing shifts.
            </p>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-[#1C1613]">
              Google Review Link (Post-Payment Nudge)
            </label>
            <div className="flex items-center gap-2">
              <input
                type="url"
                value={settings.googleReviewUrl || ''}
                onChange={(e) =>
                  setSettings({ ...settings, googleReviewUrl: e.target.value })
                }
                placeholder="https://g.page/r/.../review"
                className="flex-1 min-w-0 min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs outline-none focus:border-[#9A4D1A]"
              />
              {isReviewUrlTestable ? (
                <a
                  href={trimmedReviewUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[44px] px-3 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-xs font-semibold text-[#1C1613] flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <span>Test Review Link</span>
                  <ExternalLink className="w-3.5 h-3.5 text-[#9A4D1A]" />
                </a>
              ) : (
                <span className="min-h-[44px] px-3 rounded-xl border border-[#EAE4D9] bg-[#FAF8F4] text-xs font-semibold text-[#8C8277] flex items-center whitespace-nowrap shrink-0">
                  Test Link
                </span>
              )}
            </div>
            <p className="text-[11px] text-[#6E6359]">
              Shown on the guest&apos;s post-payment Thank You screen and appended to WhatsApp bills.
            </p>
          </div>
        </div>

        {/* VIP & Missing Regulars WhatsApp Offer Templates (Confirmed Phase 1 Setting) */}
        <div className="pt-4 border-t border-[#EAE4D9] space-y-3">
          <div>
            <h4 className="text-sm font-bold text-[#1C1613]">
              VIP &amp; Missing Regulars WhatsApp Offer Templates
            </h4>
            <p className="text-xs text-[#6E6359] mt-0.5">
              Used by 1-tap WhatsApp buttons in Analytics → VIP &amp; Retention. Supports{' '}
              <span className="font-mono text-[#1C1613]">{'{name}'}</span> and{' '}
              <span className="font-mono text-[#1C1613]">{'{cafeName}'}</span> placeholders.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-[#6E6359]">
                Top VIP Regulars Message
              </label>
              <textarea
                rows={3}
                value={settings.vipWhatsappTemplate || ''}
                onChange={(e) =>
                  setSettings({ ...settings, vipWhatsappTemplate: e.target.value })
                }
                className="w-full p-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs outline-none focus:border-[#9A4D1A]"
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-[#6E6359]">
                Missing Regulars (21+ Days Inactive) Message
              </label>
              <textarea
                rows={3}
                value={settings.missingRegularWhatsappTemplate || ''}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    missingRegularWhatsappTemplate: e.target.value,
                  })
                }
                className="w-full p-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs outline-none focus:border-[#9A4D1A]"
              />
            </div>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving || hasInvalidUpi}
            className="min-h-[46px] px-6 rounded-xl bg-[#1C1613] hover:bg-[#322721] disabled:opacity-45 text-white text-sm font-bold"
          >
            {saving ? 'Saving...' : 'Save Settings & Tables'}
          </button>
        </div>
      </form>

      {/* Owner Backfill Utility: Sync Past Bills into Daily Summaries & Customer CRM */}
      <section className="no-print bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Database className="w-5 h-5 text-[#9A4D1A] mt-0.5 shrink-0" />
            <div>
              <h3 className="text-base font-bold text-[#1C1613]">
                Sync Past Bills into Summaries
              </h3>
              <p className="text-xs text-[#6E6359] mt-0.5">
                One-time backfill utility: scans up to the last 500 historical PAID bills to populate Analytics daily summaries, customer VIP profiles, and GST month tags.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={backfilling}
              onClick={() => void handleSeedSampleOrders()}
              className="min-h-[44px] px-4 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] disabled:opacity-50 text-xs font-bold text-[#1C1613] inline-flex items-center gap-2 whitespace-nowrap shrink-0"
            >
              <Database className="w-3.5 h-3.5 text-[#9A4D1A]" />
              <span>Load 7-Day Sample Orders</span>
            </button>

            <button
              type="button"
              disabled={backfilling}
              onClick={() => void handleBackfillSummaries()}
              className="min-h-[44px] px-4 rounded-xl bg-[#9A4D1A] hover:bg-[#7F3D13] disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-2 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${backfilling ? 'animate-spin' : ''}`} />
              <span>
                {backfilling ? 'Syncing Past Bills...' : 'Sync Past Bills into Summaries'}
              </span>
            </button>
          </div>
        </div>

        {backfillResult && (
          <p className="text-xs font-medium text-[#1C1613] bg-[#FAF8F4] border border-[#EAE4D9] rounded-xl px-3.5 py-2.5">
            {backfillResult}
          </p>
        )}
      </section>

      {/* Printable SVG QR Code Table Tents */}
      <section className="space-y-4">
        <div className="no-print flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-lg font-bold text-[#1C1613]">
              Table QR Code Cards
            </h3>
            <p className="text-xs text-[#6E6359]">
              Each QR opens <span className="font-mono">{origin}/?portal=customer&amp;table=T#</span> directly
            </p>
          </div>
          <button
            type="button"
            onClick={() => window.print()}
            className="min-h-[44px] px-4 rounded-xl bg-[#9A4D1A] hover:bg-[#7F3D13] text-white text-xs font-bold flex items-center gap-2"
          >
            <Printer className="w-4 h-4" />
            <span>Print QR Tents</span>
          </button>
        </div>

        <div className="qr-tent-grid grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {cafe.tables.map((t) => {
            const tableUrl = `${origin}/?portal=customer&table=${t.id}`;
            return (
              <div
                key={t.id}
                className="qr-tent-card bg-white rounded-2xl border border-[#E7E2D8] p-5 flex flex-col items-center text-center space-y-3"
              >
                <div>
                  <p className="text-xs font-semibold text-[#9A4D1A]">
                    {cafe.settings.cafeName}
                  </p>
                  <h4 className="font-display text-2xl font-bold text-[#1C1613]">
                    {t.label}
                  </h4>
                </div>
                {qrSvgs[t.id] ? (
                  <div
                    className="w-36 h-36 bg-white p-1.5 rounded-xl border border-[#EAE4D9]"
                    dangerouslySetInnerHTML={{ __html: qrSvgs[t.id] }}
                  />
                ) : (
                  <div className="w-36 h-36 rounded-xl bg-[#F7F5F0]" />
                )}
                <p className="text-xs font-medium text-[#1C1613]">
                  Scan to Browse Menu &amp; Order
                </p>
                <a
                  href={tableUrl}
                  className="no-print text-[11px] font-mono text-[#6E6359] hover:text-[#9A4D1A] truncate max-w-full"
                >
                  ?portal=customer&amp;table={t.id}
                </a>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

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

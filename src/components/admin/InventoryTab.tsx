import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownCircle,
  ArrowUpCircle,
  Boxes,
  CheckCircle2,
  ClipboardCheck,
  Edit3,
  History,
  Layers,
  Lock,
  MessageCircle,
  Package,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  AdminRole,
  CafeDoc,
  CafeInventoryDoc,
  InventoryCategory,
  InventoryDisplayUnit,
  InventoryItem,
  MenuItem,
  StockLogDoc,
  StockLogPaymentMode,
  StockLogType,
  TakeawayPackagingLine,
} from '../../types/brewos';
import {
  deleteInventoryItemAtomic,
  fetchStockLogsPage,
  PaginatedResult,
  recordStockAuditAtomic,
  recordStockInAtomic,
  recordStockWastageAtomic,
  saveTakeawayPackagingRecipeAtomic,
  seedStarterCafeInventoryAtomic,
  upsertInventoryItemAtomic,
} from '../../services/db';
import { formatINR, roundMoney } from '../../utils/billing';
import {
  buildWhatsAppRestockUrl,
  computeDishCogs,
  computeTotalStockValueInr,
  computeWeightedAvgCostPerDisplayUnit,
  createEmptyInventoryDoc,
  deriveBaseUnit,
  formatSignedStockDelta,
  formatStockQty,
  fromBaseUnits,
  getCompatibleUnits,
  getStockHealth,
  getSuggestedReorderBaseUnits,
  INVENTORY_CATEGORIES,
  toBaseUnits,
  WASTAGE_REASON_CHIPS,
} from '../../utils/inventoryMath';
import { getResolvedCategories } from '../../utils/menuSchedule';
import { DietaryMark } from '../shared/DietaryMark';
import { RecipeMappingDrawer } from './RecipeMappingDrawer';

type InventorySubTab = 'STOCK' | 'RECIPES' | 'HISTORY';

interface InventoryTabProps {
  cafe: CafeDoc;
  inventory: CafeInventoryDoc | null;
  inventoryLoaded: boolean;
  role: AdminRole;
  onRequestOwnerAccess: () => void;
}

export function InventoryTab({
  cafe,
  inventory,
  inventoryLoaded,
  role,
  onRequestOwnerAccess,
}: InventoryTabProps) {
  const isOwner = role === 'OWNER';
  const invDoc = inventory || createEmptyInventoryDoc();

  const [subTab, setSubTab] = useState<InventorySubTab>('STOCK');
  const [bannerToast, setBannerToast] = useState<string | null>(null);

  // Stock & Restock filters
  const [stockSearch, setStockSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | InventoryCategory>('ALL');
  const [lowStockOnly, setLowStockOnly] = useState(false);
  const [seedingStarter, setSeedingStarter] = useState(false);

  // Stock Action Modals
  const [stockInItem, setStockInItem] = useState<InventoryItem | null>(null);
  const [wastageItem, setWastageItem] = useState<InventoryItem | null>(null);
  const [auditItem, setAuditItem] = useState<InventoryItem | null>(null);
  const [editItem, setEditItem] = useState<InventoryItem | 'NEW' | null>(null);

  // Recipes & COGS state
  const [recipeSearch, setRecipeSearch] = useState('');
  const [recipeCategory, setRecipeCategory] = useState('ALL');
  const [recipeMapFilter, setRecipeMapFilter] = useState<'ALL' | 'MAPPED' | 'UNMAPPED'>('ALL');
  const [editingRecipeMenuItem, setEditingRecipeMenuItem] = useState<MenuItem | null>(null);
  const [pkgLines, setPkgLines] = useState<TakeawayPackagingLine[]>(
    () => invDoc.takeawayPackagingRecipe || []
  );
  const [savingPkg, setSavingPkg] = useState(false);

  useEffect(() => {
    setPkgLines(invDoc.takeawayPackagingRecipe || []);
  }, [invDoc.takeawayPackagingRecipe]);

  // Stock History (Strictly On-Demand — ZERO onSnapshot)
  const [logs, setLogs] = useState<StockLogDoc[]>([]);
  const [logsCursor, setLogsCursor] = useState<PaginatedResult<StockLogDoc>['cursor']>(null);
  const [logsHasMore, setLogsHasMore] = useState(false);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsLoadedOnce, setLogsLoadedOnce] = useState(false);
  const [logTypeFilter, setLogTypeFilter] = useState<'ALL' | StockLogType>('ALL');
  const [logDateFilter, setLogDateFilter] = useState<'ALL' | 'TODAY' | '7D' | '30D'>('7D');

  const showToast = (msg: string) => {
    setBannerToast(msg);
  };

  useEffect(() => {
    if (!bannerToast) return;
    const id = window.setTimeout(() => setBannerToast(null), 5000);
    return () => window.clearTimeout(id);
  }, [bannerToast]);

  // If role drops back to Cashier while on Recipes tab, switch cleanly to Stock
  useEffect(() => {
    if (!isOwner && subTab === 'RECIPES') {
      setSubTab('STOCK');
    }
  }, [isOwner, subTab]);

  const loadHistoryPage = async (reset: boolean) => {
    setLogsLoading(true);
    try {
      const res = await fetchStockLogsPage(50, reset ? null : logsCursor);
      setLogs((prev) => (reset ? res.items : [...prev, ...res.items]));
      setLogsCursor(res.cursor);
      setLogsHasMore(res.hasMore);
      setLogsLoadedOnce(true);
    } finally {
      setLogsLoading(false);
    }
  };

  useEffect(() => {
    if (subTab === 'HISTORY' && !logsLoadedOnce) {
      void loadHistoryPage(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subTab, logsLoadedOnce]);

  const allItems = useMemo(
    () =>
      Object.values(invDoc.items).sort((a, b) => {
        const rank = (x: InventoryItem) => {
          const h = getStockHealth(x);
          return h === 'OUT' ? 0 : h === 'LOW' ? 1 : 2;
        };
        if (rank(a) !== rank(b)) return rank(a) - rank(b);
        return a.name.localeCompare(b.name);
      }),
    [invDoc.items]
  );

  const kpis = useMemo(() => {
    let low = 0;
    let out = 0;
    for (const item of allItems) {
      const h = getStockHealth(item);
      if (h === 'OUT') out += 1;
      else if (h === 'LOW') low += 1;
    }
    return {
      total: allItems.length,
      low,
      out,
      alertTotal: low + out,
      stockValue: computeTotalStockValueInr(invDoc),
    };
  }, [allItems, invDoc]);

  const filteredItems = useMemo(() => {
    const q = stockSearch.trim().toLowerCase();
    return allItems.filter((item) => {
      if (categoryFilter !== 'ALL' && item.category !== categoryFilter) return false;
      if (lowStockOnly && getStockHealth(item) === 'HEALTHY') return false;
      if (q) {
        return (
          item.name.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q) ||
          (item.supplierName || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [allItems, stockSearch, categoryFilter, lowStockOnly]);

  const resolvedCategories = useMemo(
    () => getResolvedCategories(cafe).map((c) => c.name),
    [cafe]
  );

  const recipeRows = useMemo(() => {
    const q = recipeSearch.trim().toLowerCase();
    return cafe.menuItems
      .map((item) => ({
        item,
        cogs: computeDishCogs(item, invDoc),
        recipe: invDoc.recipes[item.id] || null,
      }))
      .filter(({ item, cogs }) => {
        if (recipeCategory !== 'ALL' && item.category !== recipeCategory) return false;
        if (recipeMapFilter === 'MAPPED' && !cogs.hasRecipe) return false;
        if (recipeMapFilter === 'UNMAPPED' && cogs.hasRecipe) return false;
        if (q) {
          return (
            item.name.toLowerCase().includes(q) ||
            item.category.toLowerCase().includes(q)
          );
        }
        return true;
      });
  }, [cafe.menuItems, invDoc, recipeSearch, recipeCategory, recipeMapFilter]);

  const mappedDishCount = useMemo(
    () =>
      cafe.menuItems.filter((m) => computeDishCogs(m, invDoc).hasRecipe).length,
    [cafe.menuItems, invDoc]
  );

  const filteredLogs = useMemo(() => {
    const now = Date.now();
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    return logs.filter((log) => {
      if (logTypeFilter !== 'ALL' && log.type !== logTypeFilter) return false;
      if (logDateFilter === 'TODAY' && log.createdAt < startOfToday.getTime()) {
        return false;
      }
      if (logDateFilter === '7D' && log.createdAt < now - 7 * 86400 * 1000) {
        return false;
      }
      if (logDateFilter === '30D' && log.createdAt < now - 30 * 86400 * 1000) {
        return false;
      }
      return true;
    });
  }, [logs, logTypeFilter, logDateFilter]);

  const pcsItems = useMemo(
    () => allItems.filter((i) => i.baseUnit === 'pcs'),
    [allItems]
  );

  const handleSeedStarter = async () => {
    if (!isOwner || seedingStarter) return;
    setSeedingStarter(true);
    try {
      const seeded = await seedStarterCafeInventoryAtomic(cafe.menuItems);
      const itemCount = Object.keys(seeded.items).length;
      const recCount = Object.keys(seeded.recipes).length;
      showToast(
        `Loaded ${itemCount} starter ingredients and auto-mapped ${recCount} sample recipes.`
      );
    } finally {
      setSeedingStarter(false);
    }
  };

  const handleSaveTakeawayPackaging = async () => {
    setSavingPkg(true);
    try {
      await saveTakeawayPackagingRecipeAtomic(pkgLines);
      showToast('Default Takeaway packaging deductions saved.');
    } finally {
      setSavingPkg(false);
    }
  };

  const whatsAppRestockHref = useMemo(
    () =>
      buildWhatsAppRestockUrl(
        allItems,
        cafe.settings.cafeName,
        cafe.settings.ownerWhatsappNumber
      ),
    [allItems, cafe.settings.cafeName, cafe.settings.ownerWhatsappNumber]
  );

  if (!inventoryLoaded) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-56 rounded-xl bg-[#EAE4D9] animate-pulse" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[1, 2, 3, 4].map((n) => (
            <div
              key={n}
              className="h-24 rounded-2xl border border-[#E7E2D8] bg-white animate-pulse"
            />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header + Sub-Tab Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-[#1C1613]">
            Inventory &amp; Recipes
          </h2>
          <p className="text-xs text-[#6E6359] mt-0.5">
            Single-doc live stock tracking, Auto-86 protection, and real-time dish COGS
          </p>
        </div>

        <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#EFEAE0] border border-[#E2DACD]">
          <button
            type="button"
            onClick={() => setSubTab('STOCK')}
            className={`min-h-[44px] px-3.5 rounded-lg text-xs font-bold flex items-center gap-1.5 whitespace-nowrap transition-colors ${
              subTab === 'STOCK'
                ? 'bg-white text-[#1C1613] shadow-xs'
                : 'text-[#6E6359] hover:text-[#1C1613]'
            }`}
          >
            <Boxes className="w-3.5 h-3.5" />
            <span>Stock &amp; Restock</span>
          </button>

          <button
            type="button"
            onClick={() =>
              isOwner ? setSubTab('RECIPES') : onRequestOwnerAccess()
            }
            className={`min-h-[44px] px-3.5 rounded-lg text-xs font-bold flex items-center gap-1.5 whitespace-nowrap transition-colors ${
              subTab === 'RECIPES'
                ? 'bg-white text-[#1C1613] shadow-xs'
                : 'text-[#6E6359] hover:text-[#1C1613]'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>Recipes &amp; COGS</span>
            {!isOwner && <Lock className="w-3 h-3 opacity-60" />}
          </button>

          <button
            type="button"
            onClick={() => setSubTab('HISTORY')}
            className={`min-h-[44px] px-3.5 rounded-lg text-xs font-bold flex items-center gap-1.5 whitespace-nowrap transition-colors ${
              subTab === 'HISTORY'
                ? 'bg-white text-[#1C1613] shadow-xs'
                : 'text-[#6E6359] hover:text-[#1C1613]'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>Stock History</span>
          </button>
        </div>
      </div>

      {/* Inline Feedback Toast */}
      {bannerToast && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-[#ECFDF5] px-4 py-3 flex items-center justify-between gap-3 text-xs font-semibold text-[#14532D]"
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-[#15803D]" />
            <span>{bannerToast}</span>
          </span>
          <button
            type="button"
            onClick={() => setBannerToast(null)}
            aria-label="Dismiss notification"
            className="p-1 rounded hover:bg-emerald-100"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* ==================================================================== */}
      {/* SUB-TAB 1: STOCK & RESTOCK (Cashier + Owner)                         */}
      {/* ==================================================================== */}
      {subTab === 'STOCK' && (
        <div className="space-y-4">
          {/* KPI Strip */}
          <div
            className={`grid grid-cols-2 ${
              isOwner ? 'lg:grid-cols-4' : 'lg:grid-cols-3'
            } gap-3`}
          >
            <div className="rounded-2xl border border-[#E7E2D8] bg-white p-4">
              <span className="text-xs font-medium text-[#6E6359]">
                Total Tracked
              </span>
              <p className="font-mono text-2xl font-bold text-[#1C1613] tabular-nums mt-1">
                {kpis.total}
              </p>
              <span className="text-[11px] text-[#8C8277]">
                Active ingredients &amp; packs
              </span>
            </div>

            <div className="rounded-2xl border border-amber-200 bg-[#FFFBEB] p-4">
              <span className="text-xs font-semibold text-[#92400E]">
                Low Stock Alerts
              </span>
              <p className="font-mono text-2xl font-bold text-[#D97706] tabular-nums mt-1">
                {kpis.low}
              </p>
              <span className="text-[11px] text-[#92400E]/80">
                At or below par level
              </span>
            </div>

            <div className="rounded-2xl border border-rose-200 bg-rose-50/70 p-4">
              <span className="text-xs font-semibold text-[#991B1B]">
                Out of Stock
              </span>
              <p className="font-mono text-2xl font-bold text-[#B91C1C] tabular-nums mt-1">
                {kpis.out}
              </p>
              <span className="text-[11px] text-[#991B1B]/80">
                At 0 (Auto-86 protected)
              </span>
            </div>

            {isOwner && (
              <div className="rounded-2xl border border-[#E7E2D8] bg-white p-4">
                <span className="text-xs font-medium text-[#6E6359]">
                  Est. Stock Value
                </span>
                <p className="font-mono text-2xl font-bold text-[#1C1613] tabular-nums mt-1">
                  {formatINR(kpis.stockValue)}
                </p>
                <span className="text-[11px] text-[#8C8277]">
                  Weighted-avg on-hand cost
                </span>
              </div>
            )}
          </div>

          {/* Empty State with 1-Click Starter Pack */}
          {allItems.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#D8D0C3] bg-white p-8 text-center space-y-4">
              <div className="w-12 h-12 rounded-2xl bg-[#FAF3EC] border border-[#EBD8C3] text-brand-accent flex items-center justify-center mx-auto">
                <Boxes className="w-6 h-6" />
              </div>
              <div className="space-y-1 max-w-md mx-auto">
                <h3 className="text-lg font-bold text-[#1C1613]">
                  Start tracking your cafe stock in 10 seconds
                </h3>
                <p className="text-xs text-[#6E6359] leading-relaxed">
                  Track milk, coffee beans, paneer, chicken, and takeaway boxes to unlock automatic KOT deductions, Auto-86 out-of-stock protection, and live dish profit margins.
                </p>
              </div>
              {isOwner ? (
                <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                  <button
                    type="button"
                    disabled={seedingStarter}
                    onClick={() => void handleSeedStarter()}
                    className="min-h-[46px] px-5 rounded-xl bg-brand-accent text-white text-xs font-bold flex items-center gap-2 disabled:opacity-50"
                  >
                    <Sparkles className="w-4 h-4" />
                    <span>
                      {seedingStarter
                        ? 'Loading Starter Pack...'
                        : 'Load Starter Cafe Ingredients (10 essentials)'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditItem('NEW')}
                    className="min-h-[46px] px-4 rounded-xl border border-[#D8D0C3] bg-[#FAF8F4] hover:bg-[#F3EFE8] text-[#1C1613] text-xs font-bold flex items-center gap-1.5"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Add Custom Ingredient</span>
                  </button>
                </div>
              ) : (
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={onRequestOwnerAccess}
                    className="min-h-[44px] px-4 rounded-xl bg-[#1C1613] text-white text-xs font-bold inline-flex items-center gap-1.5"
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>Unlock Owner PIN to Setup Inventory</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <>
              {/* Toolbar */}
              <div className="rounded-2xl border border-[#E7E2D8] bg-white p-3.5 space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 min-w-[200px]">
                    <Search className="w-4 h-4 text-[#8C8277] absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="search"
                      value={stockSearch}
                      onChange={(e) => setStockSearch(e.target.value)}
                      placeholder="Search ingredients or supplier..."
                      className="w-full min-h-[44px] pl-10 pr-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs text-[#1C1613] outline-none focus:border-brand-accent"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() => setLowStockOnly((v) => !v)}
                    className={`min-h-[44px] px-3.5 rounded-xl border text-xs font-bold whitespace-nowrap transition-colors ${
                      lowStockOnly
                        ? 'bg-[#FFFBEB] border-amber-400 text-[#92400E]'
                        : 'bg-[#FBF9F5] border-[#E2DACD] text-[#6E6359] hover:text-[#1C1613]'
                    }`}
                  >
                    Low Stock Only ({kpis.alertTotal})
                  </button>

                  <a
                    href={whatsAppRestockHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[44px] px-3.5 rounded-xl border border-[#15803D] bg-white hover:bg-emerald-50 text-xs font-bold text-[#15803D] flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <MessageCircle className="w-4 h-4 shrink-0" />
                    <span>WhatsApp Restock List</span>
                  </a>

                  {isOwner && (
                    <button
                      type="button"
                      onClick={() => setEditItem('NEW')}
                      className="min-h-[44px] px-4 rounded-xl bg-brand-accent text-white text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Plus className="w-4 h-4" />
                      <span>Add Ingredient</span>
                    </button>
                  )}
                </div>

                {/* Category Filter Pills */}
                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                  {(['ALL', ...INVENTORY_CATEGORIES] as const).map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setCategoryFilter(cat)}
                      className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 border transition-colors ${
                        categoryFilter === cat
                          ? 'bg-[#1C1613] border-[#1C1613] text-white'
                          : 'bg-[#FAF8F4] border-[#E7E2D8] text-[#6E6359] hover:text-[#1C1613]'
                      }`}
                    >
                      {cat === 'ALL' ? 'All Categories' : cat}
                    </button>
                  ))}
                </div>
              </div>

              {/* Stock List (Single-Elevation High-Density Cards / Table) */}
              {filteredItems.length === 0 ? (
                <div className="rounded-2xl border border-[#E7E2D8] bg-white p-8 text-center text-xs text-[#6E6359]">
                  No ingredients match your current search or filters.
                </div>
              ) : (
                <div className="rounded-2xl border border-[#E7E2D8] bg-white overflow-hidden divide-y divide-[#F0EBE2]">
                  {filteredItems.map((item) => {
                    const health = getStockHealth(item);
                    const parRatio =
                      item.minParLevel > 0
                        ? Math.min(100, Math.round((item.currentStock / (item.minParLevel * 2)) * 100))
                        : item.currentStock > 0
                        ? 100
                        : 0;
                    const barColor =
                      health === 'OUT'
                        ? 'bg-[#DC2626]'
                        : health === 'LOW'
                        ? 'bg-[#D97706]'
                        : 'bg-[#16A34A]';
                    const statusBadge =
                      health === 'OUT'
                        ? 'bg-rose-50 border-rose-200 text-[#B91C1C]'
                        : health === 'LOW'
                        ? 'bg-amber-50 border-amber-200 text-[#B45309]'
                        : 'bg-emerald-50 border-emerald-200 text-[#15803D]';
                    const reorderSuggestion = getSuggestedReorderBaseUnits(item);

                    return (
                      <div
                        key={item.id}
                        className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 hover:bg-[#FCFBF8] transition-colors"
                      >
                        {/* Identity */}
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h3 className="text-sm font-bold text-[#1C1613] truncate">
                              {item.name}
                            </h3>
                            <span className="px-2 py-0.5 rounded-md bg-[#F3EFE8] text-[11px] font-semibold text-[#6E6359]">
                              {item.category}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-md border text-[11px] font-bold ${statusBadge}`}
                            >
                              {health === 'OUT'
                                ? 'Out of Stock'
                                : health === 'LOW'
                                ? 'Low Stock'
                                : 'In Stock'}
                            </span>
                            {item.auto86Enabled && item.auto86MenuItemIds.length > 0 && (
                              <span className="px-2 py-0.5 rounded-md bg-[#FAF3EC] border border-[#EBD8C3] text-[11px] font-semibold text-[#9A4D1A]">
                                Auto-86 ({item.auto86MenuItemIds.length})
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-3 flex-wrap text-xs text-[#6E6359]">
                            {item.supplierName && (
                              <span>Supplier: {item.supplierName}</span>
                            )}
                            {isOwner && (
                              <span className="font-mono tabular-nums">
                                Cost: ₹{item.costPerDisplayUnit}/{item.displayUnit}
                              </span>
                            )}
                            {health !== 'HEALTHY' && reorderSuggestion > 0 && (
                              <span className="font-mono tabular-nums text-[#9A4D1A] font-semibold">
                                Reorder ~{formatStockQty(reorderSuggestion, item.displayUnit, item.baseUnit)}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Stock Level + Par Bar */}
                        <div className="w-full lg:w-52 shrink-0 space-y-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="font-mono text-base font-bold text-[#1C1613] tabular-nums">
                              {formatStockQty(item.currentStock, item.displayUnit, item.baseUnit)}
                            </span>
                            <span className="font-mono text-[11px] text-[#6E6359] tabular-nums">
                              Par {formatStockQty(item.minParLevel, item.displayUnit, item.baseUnit)}
                            </span>
                          </div>
                          <div className="h-2 rounded-full bg-[#EFEAE0] overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all ${barColor}`}
                              style={{ width: `${Math.max(item.currentStock > 0 ? 4 : 0, parRatio)}%` }}
                            />
                          </div>
                        </div>

                        {/* Actions */}
                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => setStockInItem(item)}
                            className="min-h-[44px] px-3 rounded-xl bg-[#15803D] hover:bg-[#166534] text-white text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
                          >
                            <ArrowUpCircle className="w-3.5 h-3.5" />
                            <span>+ Stock In</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setWastageItem(item)}
                            className="min-h-[44px] px-3 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-[#B91C1C] text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
                          >
                            <ArrowDownCircle className="w-3.5 h-3.5" />
                            <span>- Wastage</span>
                          </button>

                          {isOwner && (
                            <>
                              <button
                                type="button"
                                onClick={() => setAuditItem(item)}
                                title="Physical Audit Count"
                                className="min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FAF8F4] hover:bg-[#F3EFE8] text-[#1C1613] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
                              >
                                <ClipboardCheck className="w-3.5 h-3.5 text-[#9A4D1A]" />
                                <span>Audit</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditItem(item)}
                                title="Edit ingredient"
                                aria-label={`Edit ${item.name}`}
                                className="min-h-[44px] min-w-[44px] rounded-xl border border-[#E2DACD] bg-white hover:bg-[#F3EFE8] text-[#6E6359] hover:text-[#1C1613] flex items-center justify-center shrink-0"
                              >
                                <Edit3 className="w-4 h-4" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* ==================================================================== */}
      {/* SUB-TAB 2: RECIPES & COGS (Owner Only)                               */}
      {/* ==================================================================== */}
      {subTab === 'RECIPES' && isOwner && (
        <div className="space-y-4">
          {/* Default Takeaway Packaging Deductions Card */}
          <section className="rounded-2xl border border-[#E7E2D8] bg-white p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Package className="w-4 h-4 text-[#6D28D9]" />
                <div>
                  <h3 className="text-sm font-bold text-[#1C1613]">
                    Default Takeaway Packaging Deductions
                  </h3>
                  <p className="text-xs text-[#6E6359]">
                    Automatically deducted once per Takeaway / Parcel order.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={pcsItems.length === 0}
                  onClick={() =>
                    setPkgLines((prev) => [
                      ...prev,
                      {
                        inventoryItemId: pcsItems[0]?.id || '',
                        qty: 1,
                        unit: 'pcs',
                      },
                    ])
                  }
                  className="min-h-[40px] px-3 rounded-xl border border-[#D8D0C3] bg-[#FAF8F4] hover:bg-[#F3EFE8] disabled:opacity-40 text-xs font-bold text-[#1C1613] flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Pack Item</span>
                </button>
                <button
                  type="button"
                  disabled={savingPkg}
                  onClick={() => void handleSaveTakeawayPackaging()}
                  className="min-h-[40px] px-3.5 rounded-xl bg-[#1C1613] disabled:opacity-45 text-white text-xs font-bold"
                >
                  {savingPkg ? 'Saving...' : 'Save Packaging'}
                </button>
              </div>
            </div>

            {pcsItems.length === 0 ? (
              <p className="text-xs text-[#6E6359]">
                Add a &ldquo;pcs&rdquo; packaging item (like Kraft Parcel Box or Paper Cup) in Stock &amp; Restock to enable automatic parcel deductions.
              </p>
            ) : pkgLines.length === 0 ? (
              <p className="text-xs text-[#6E6359]">
                No automatic takeaway packaging configured yet.
              </p>
            ) : (
              <div className="space-y-2">
                {pkgLines.map((line, idx) => (
                  <div
                    key={`pkg_${idx}`}
                    className="flex flex-wrap sm:flex-nowrap items-center gap-2"
                  >
                    <select
                      value={line.inventoryItemId}
                      onChange={(e) =>
                        setPkgLines((prev) =>
                          prev.map((p, i) =>
                            i === idx ? { ...p, inventoryItemId: e.target.value } : p
                          )
                        )
                      }
                      className="min-w-0 flex-1 min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs font-semibold text-[#1C1613]"
                    >
                      {pcsItems.map((pi) => (
                        <option key={pi.id} value={pi.id}>
                          {pi.name} (₹{pi.costPerDisplayUnit}/pcs)
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min={1}
                      value={line.qty}
                      onChange={(e) =>
                        setPkgLines((prev) =>
                          prev.map((p, i) =>
                            i === idx
                              ? { ...p, qty: Math.max(1, Number(e.target.value) || 1) }
                              : p
                          )
                        )
                      }
                      className="w-20 shrink-0 min-h-[44px] px-2.5 rounded-xl border border-[#E2DACD] bg-white font-mono text-xs tabular-nums"
                    />
                    <span className="text-xs font-mono text-[#6E6359] shrink-0">
                      pcs / order
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setPkgLines((prev) => prev.filter((_, i) => i !== idx))
                      }
                      aria-label="Remove packaging row"
                      className="min-h-[44px] min-w-[44px] rounded-xl border border-rose-200 text-[#B91C1C] hover:bg-rose-50 flex items-center justify-center shrink-0"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Menu COGS & Margin Filter Bar */}
          <div className="rounded-2xl border border-[#E7E2D8] bg-white p-3.5 flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-4 h-4 text-[#8C8277] absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={recipeSearch}
                onChange={(e) => setRecipeSearch(e.target.value)}
                placeholder="Search menu items..."
                className="w-full min-h-[44px] pl-10 pr-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs text-[#1C1613] outline-none focus:border-brand-accent"
              />
            </div>

            <select
              value={recipeCategory}
              onChange={(e) => setRecipeCategory(e.target.value)}
              aria-label="Filter recipes by menu category"
              className="min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs font-semibold text-[#1C1613]"
            >
              <option value="ALL">All Categories</option>
              {resolvedCategories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>

            <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#F3EFE8] border border-[#E7E2D8]">
              {(
                [
                  ['ALL', `All (${cafe.menuItems.length})`],
                  ['MAPPED', `Mapped (${mappedDishCount})`],
                  ['UNMAPPED', `Unmapped (${cafe.menuItems.length - mappedDishCount})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setRecipeMapFilter(key)}
                  className={`min-h-[36px] px-2.5 rounded-lg text-xs font-semibold whitespace-nowrap ${
                    recipeMapFilter === key
                      ? 'bg-white text-[#1C1613] shadow-2xs'
                      : 'text-[#6E6359]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Menu Recipes Table */}
          <div className="rounded-2xl border border-[#E7E2D8] bg-white overflow-hidden divide-y divide-[#F0EBE2]">
            {recipeRows.map(({ item, cogs, recipe }) => {
              const marginClasses = !cogs.hasRecipe
                ? 'bg-[#F3EFE8] text-[#6E6359] border-[#E2DACD]'
                : cogs.marginPercent >= 65
                ? 'bg-emerald-50 text-[#15803D] border-emerald-200'
                : cogs.marginPercent >= 45
                ? 'bg-amber-50 text-[#B45309] border-amber-200'
                : 'bg-rose-50 text-[#B91C1C] border-rose-200';

              const variantCount = recipe?.variantOverrides
                ? Object.keys(recipe.variantOverrides).length
                : 0;

              return (
                <div
                  key={item.id}
                  className="px-4 py-3 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 hover:bg-[#FCFBF8]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <DietaryMark dietary={item.dietary} />
                      <p className="text-sm font-bold text-[#1C1613] truncate">
                        {item.name}
                      </p>
                      {variantCount > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-[#FAF3EC] border border-[#EBD8C3] text-[10px] font-bold text-[#9A4D1A]">
                          +{variantCount} variant{variantCount > 1 ? 's' : ''}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#6E6359] mt-0.5">
                      {item.category}
                      {recipe?.directStockItemId && (
                        <span className="ml-2 text-[#9A4D1A] font-medium">
                          · 1:1 Direct Stock
                        </span>
                      )}
                      {recipe && recipe.ingredients.length > 0 && (
                        <span className="ml-2 text-[#6E6359]">
                          · {recipe.ingredients.length} ingredient
                          {recipe.ingredients.length > 1 ? 's' : ''}
                        </span>
                      )}
                    </p>
                  </div>

                  <div className="flex items-center gap-4 shrink-0">
                    <div className="text-right">
                      <span className="block text-[10px] uppercase tracking-wide text-[#8C8277]">
                        Price
                      </span>
                      <span className="font-mono text-xs font-bold text-[#1C1613] tabular-nums">
                        {formatINR(item.price)}
                      </span>
                    </div>

                    <div className="text-right min-w-[64px]">
                      <span className="block text-[10px] uppercase tracking-wide text-[#8C8277]">
                        Food Cost
                      </span>
                      <span className="font-mono text-xs font-bold text-[#1C1613] tabular-nums">
                        {cogs.hasRecipe ? formatINR(cogs.costInr) : '—'}
                      </span>
                    </div>

                    <span
                      className={`min-w-[82px] text-center px-2.5 py-1 rounded-lg border font-mono text-xs font-bold tabular-nums ${marginClasses}`}
                    >
                      {cogs.hasRecipe ? `${cogs.marginPercent}%` : 'Unmapped'}
                    </span>

                    <button
                      type="button"
                      onClick={() => setEditingRecipeMenuItem(item)}
                      className="min-h-[44px] px-3.5 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-xs font-bold text-[#1C1613] whitespace-nowrap"
                    >
                      {cogs.hasRecipe ? 'Edit Recipe' : 'Map Recipe'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* SUB-TAB 3: STOCK HISTORY (On-Demand Load, Cashier & Owner Read-Only) */}
      {/* ==================================================================== */}
      {subTab === 'HISTORY' && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-[#E7E2D8] bg-white p-3.5 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['ALL', 'All Types'],
                  ['STOCK_IN', 'Stock-In'],
                  ['WASTAGE', 'Wastage'],
                  ['AUDIT_ADJUST', 'Audit'],
                  ['VOID_RETURN', 'Void Return'],
                ] as const
              ).map(([t, label]) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setLogTypeFilter(t)}
                  className={`min-h-[38px] px-3 rounded-lg border text-xs font-semibold ${
                    logTypeFilter === t
                      ? 'bg-[#1C1613] border-[#1C1613] text-white'
                      : 'bg-[#FAF8F4] border-[#E7E2D8] text-[#6E6359]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <select
                value={logDateFilter}
                onChange={(e) =>
                  setLogDateFilter(e.target.value as 'ALL' | 'TODAY' | '7D' | '30D')
                }
                aria-label="Filter stock history by date range"
                className="min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs font-semibold text-[#1C1613]"
              >
                <option value="TODAY">Today</option>
                <option value="7D">Last 7 Days</option>
                <option value="30D">Last 30 Days</option>
                <option value="ALL">All Loaded</option>
              </select>

              <button
                type="button"
                disabled={logsLoading}
                onClick={() => void loadHistoryPage(true)}
                className="min-h-[44px] px-3.5 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-xs font-bold text-[#1C1613] flex items-center gap-1.5"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${logsLoading ? 'animate-spin' : ''}`}
                />
                <span>Refresh</span>
              </button>
            </div>
          </div>

          <div className="rounded-2xl border border-[#E7E2D8] bg-white overflow-hidden">
            {logsLoading && logs.length === 0 ? (
              <div className="p-6 space-y-2.5">
                {[1, 2, 3, 4].map((n) => (
                  <div
                    key={n}
                    className="h-12 rounded-xl bg-[#F3EFE8] animate-pulse"
                  />
                ))}
              </div>
            ) : filteredLogs.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#6E6359]">
                No stock audit entries recorded for this filter yet. Stock-In deliveries, wastage logs, physical audit adjustments, and void returns will appear here.
              </div>
            ) : (
              <div className="divide-y divide-[#F0EBE2]">
                {filteredLogs.map((log) => {
                  const typeMeta: Record<
                    StockLogType,
                    { label: string; badge: string }
                  > = {
                    STOCK_IN: {
                      label: 'Stock-In',
                      badge: 'bg-emerald-50 border-emerald-200 text-[#15803D]',
                    },
                    WASTAGE: {
                      label: 'Wastage',
                      badge: 'bg-rose-50 border-rose-200 text-[#B91C1C]',
                    },
                    AUDIT_ADJUST: {
                      label: 'Audit',
                      badge: 'bg-amber-50 border-amber-200 text-[#B45309]',
                    },
                    VOID_RETURN: {
                      label: 'Void Return',
                      badge: 'bg-sky-50 border-sky-200 text-[#0369A1]',
                    },
                  };
                  const meta = typeMeta[log.type];
                  return (
                    <div
                      key={log.id}
                      className="px-4 py-3 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span
                            className={`px-2 py-0.5 rounded-md border text-[11px] font-bold ${meta.badge}`}
                          >
                            {meta.label}
                          </span>
                          <span className="text-sm font-bold text-[#1C1613]">
                            {log.itemName}
                          </span>
                          {log.linkedExpenseId && (
                            <span className="px-2 py-0.5 rounded-md bg-[#FAF3EC] border border-[#EBD8C3] text-[10px] font-bold text-[#9A4D1A]">
                              Linked Petty Cash ({log.paymentMode})
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-[#6E6359]">{log.note}</p>
                        <p className="text-[11px] text-[#8C8277] font-mono tabular-nums">
                          {new Date(log.createdAt).toLocaleString('en-IN', {
                            day: '2-digit',
                            month: 'short',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}{' '}
                          · {log.recordedBy}
                        </p>
                      </div>

                      <div className="text-right shrink-0 space-y-0.5">
                        <span
                          className={`block font-mono text-sm font-bold tabular-nums ${
                            log.deltaBaseUnits >= 0
                              ? 'text-[#15803D]'
                              : 'text-[#B91C1C]'
                          }`}
                        >
                          {log.unitLabel}
                        </span>
                        {isOwner &&
                          typeof log.totalCostInr === 'number' &&
                          log.totalCostInr > 0 && (
                            <span className="block font-mono text-xs text-[#6E6359] tabular-nums">
                              {formatINR(log.totalCostInr)}
                            </span>
                          )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {logsHasMore && (
            <div className="flex justify-center">
              <button
                type="button"
                disabled={logsLoading}
                onClick={() => void loadHistoryPage(false)}
                className="min-h-[44px] px-5 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-xs font-bold text-[#1C1613]"
              >
                {logsLoading ? 'Loading...' : 'Load More Entries'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODALS & DRAWERS                                                     */}
      {/* ==================================================================== */}
      {stockInItem && (
        <StockInModal
          item={stockInItem}
          cafe={cafe}
          role={role}
          onClose={() => setStockInItem(null)}
          onSuccess={(msg) => {
            setStockInItem(null);
            setLogsLoadedOnce(false);
            showToast(msg);
          }}
        />
      )}

      {wastageItem && (
        <WastageModal
          item={wastageItem}
          role={role}
          onClose={() => setWastageItem(null)}
          onSuccess={(msg) => {
            setWastageItem(null);
            setLogsLoadedOnce(false);
            showToast(msg);
          }}
        />
      )}

      {auditItem && isOwner && (
        <AuditCountModal
          item={auditItem}
          onClose={() => setAuditItem(null)}
          onSuccess={(msg) => {
            setAuditItem(null);
            setLogsLoadedOnce(false);
            showToast(msg);
          }}
        />
      )}

      {editItem && isOwner && (
        <IngredientFormModal
          existing={editItem === 'NEW' ? null : editItem}
          menuItems={cafe.menuItems}
          onClose={() => setEditItem(null)}
          onSuccess={(msg) => {
            setEditItem(null);
            showToast(msg);
          }}
        />
      )}

      {editingRecipeMenuItem && isOwner && (
        <RecipeMappingDrawer
          menuItem={editingRecipeMenuItem}
          inventory={invDoc}
          onClose={() => setEditingRecipeMenuItem(null)}
        />
      )}
    </div>
  );
}

// ============================================================================
// Stock-In Modal (Cashier + Owner, Weighted-Avg Cost, Petty Cash & Auto-86 Re-Enable)
// ============================================================================
function StockInModal({
  item,
  cafe,
  role,
  onClose,
  onSuccess,
}: {
  item: InventoryItem;
  cafe: CafeDoc;
  role: AdminRole;
  onClose: () => void;
  onSuccess: (msg: string) => void;
}) {
  const allowedUnits = getCompatibleUnits(item.baseUnit);
  const [unit, setUnit] = useState<InventoryDisplayUnit>(item.displayUnit);
  const [qtyStr, setQtyStr] = useState<string>('');
  const [costStr, setCostStr] = useState<string>('');
  const [paymentMode, setPaymentMode] = useState<StockLogPaymentMode>('Cash');
  const [alsoPettyCash, setAlsoPettyCash] = useState(true);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  const disabledLinkedDishes = useMemo(() => {
    if (!item.auto86MenuItemIds.length) return [];
    const idSet = new Set(item.auto86MenuItemIds);
    return cafe.menuItems.filter((m) => idSet.has(m.id) && !m.inStock);
  }, [item.auto86MenuItemIds, cafe.menuItems]);

  const [reenableDishes, setReenableDishes] = useState(true);

  const qtyNum = Number(qtyStr) || 0;
  const costNum = roundMoney(Math.max(0, Number(costStr) || 0));
  const addedBase = toBaseUnits(Math.max(0, qtyNum), unit);

  const projectedAvgCost = useMemo(
    () =>
      computeWeightedAvgCostPerDisplayUnit({
        currentStockBase: item.currentStock,
        currentCostPerDisplayUnit: item.costPerDisplayUnit,
        addedBaseUnits: addedBase,
        purchaseTotalCostInr: costNum,
        displayUnit: item.displayUnit,
      }),
    [item, addedBase, costNum]
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (qtyNum <= 0) return;
    setSaving(true);
    try {
      const res = await recordStockInAtomic({
        itemId: item.id,
        qtyInUnit: qtyNum,
        unit,
        totalCostInr: costNum,
        paymentMode,
        alsoRecordPettyCash:
          alsoPettyCash && (paymentMode === 'Cash' || paymentMode === 'UPI'),
        reenableAuto86Dishes:
          reenableDishes && disabledLinkedDishes.length > 0,
        note,
        recordedBy: role === 'OWNER' ? 'Owner' : 'Cashier',
      });
      const parts = [
        `Added ${res.log.unitLabel.replace(/^\+/, '')} to ${item.name}`,
      ];
      if (res.linkedExpense) {
        parts.push(
          `logged ${formatINR(res.linkedExpense.amount)} to Petty Cash (${res.linkedExpense.payment_mode})`
        );
      }
      if (res.reenabledCount > 0) {
        parts.push(
          `re-enabled ${res.reenabledCount} dish${res.reenabledCount > 1 ? 'es' : ''} on Menu`
        );
      }
      onSuccess(parts.join(' · ') + '.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Stock in for ${item.name}`}
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md bg-white rounded-2xl border border-[#E7E2D8] overflow-hidden shadow-2xl"
      >
        <div className="px-5 py-4 border-b border-[#EAE4D9] bg-[#FAF8F4] flex items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-[#1C1613]">
              + Stock In · {item.name}
            </h3>
            <p className="text-xs text-[#6E6359] font-mono tabular-nums">
              Current: {formatStockQty(item.currentStock, item.displayUnit, item.baseUnit)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close stock in modal"
            className="min-h-[44px] min-w-[44px] rounded-xl hover:bg-[#EAE4D9] text-[#6E6359] flex items-center justify-center"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="grid grid-cols-12 gap-2.5">
            <div className="col-span-8 space-y-1">
              <label className="text-xs font-semibold text-[#1C1613]">
                Quantity Received
              </label>
              <input
                type="number"
                required
                min={0.01}
                step="any"
                value={qtyStr}
                onChange={(e) => setQtyStr(e.target.value)}
                placeholder="e.g., 5"
                className="w-full min-h-[46px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-sm tabular-nums outline-none focus:border-brand-accent"
              />
            </div>
            <div className="col-span-4 space-y-1">
              <label className="text-xs font-semibold text-[#1C1613]">Unit</label>
              <select
                value={unit}
                onChange={(e) => setUnit(e.target.value as InventoryDisplayUnit)}
                className="w-full min-h-[46px] px-3 rounded-xl border border-[#E2DACD] bg-white font-mono text-sm font-semibold"
              >
                {allowedUnits.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-semibold text-[#1C1613]">
              Total Purchase Cost (₹)
            </label>
            <input
              type="number"
              min={0}
              step="0.01"
              value={costStr}
              onChange={(e) => setCostStr(e.target.value)}
              placeholder="e.g., 340"
              className="w-full min-h-[46px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-sm tabular-nums outline-none focus:border-brand-accent"
            />
            {role === 'OWNER' && costNum > 0 && addedBase > 0 && (
              <p className="text-[11px] text-[#6E6359] font-mono tabular-nums">
                Weighted-avg cost updates: ₹{item.costPerDisplayUnit}/{item.displayUnit} →{' '}
                <strong className="text-[#1C1613]">
                  ₹{projectedAvgCost}/{item.displayUnit}
                </strong>
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-[#1C1613]">
              Payment Mode
            </label>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  ['Cash', 'Cash Drawer'],
                  ['UPI', 'UPI / Bank'],
                  ['Credit', 'Supplier Credit'],
                ] as const
              ).map(([modeKey, label]) => (
                <button
                  key={modeKey}
                  type="button"
                  onClick={() => setPaymentMode(modeKey)}
                  className={`min-h-[44px] px-2 rounded-xl border text-xs font-bold transition-colors ${
                    paymentMode === modeKey
                      ? 'bg-[#1C1613] border-[#1C1613] text-white'
                      : 'bg-[#FBF9F5] border-[#E2DACD] text-[#1C1613]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {(paymentMode === 'Cash' || paymentMode === 'UPI') && costNum > 0 && (
            <label className="flex items-start gap-2.5 p-3 rounded-xl border border-[#EBD8C3] bg-[#FAF3EC] cursor-pointer">
              <input
                type="checkbox"
                checked={alsoPettyCash}
                onChange={(e) => setAlsoPettyCash(e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-[#9A4D1A]"
              />
              <span className="text-xs font-semibold text-[#1C1613] leading-snug">
                Also record{' '}
                <span className="font-mono font-bold tabular-nums">
                  {formatINR(costNum)}
                </span>{' '}
                in Petty Cash &amp; Z-Report ({paymentMode})
              </span>
            </label>
          )}

          {disabledLinkedDishes.length > 0 && (
            <label className="flex items-start gap-2.5 p-3 rounded-xl border border-emerald-200 bg-[#ECFDF5] cursor-pointer">
              <input
                type="checkbox"
                checked={reenableDishes}
                onChange={(e) => setReenableDishes(e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-[#15803D]"
              />
              <span className="text-xs font-semibold text-[#14532D] leading-snug">
                Re-enable {disabledLinkedDishes.length} linked out-of-stock dish
                {disabledLinkedDishes.length > 1 ? 'es' : ''} on Menu (Mark In Stock):{' '}
                <span className="font-normal">
                  {disabledLinkedDishes.slice(0, 3).map((d) => d.name).join(', ')}
                  {disabledLinkedDishes.length > 3
                    ? ` +${disabledLinkedDishes.length - 3} more`
                    : ''}
                </span>
              </span>
            </label>
          )}

          <div className="space-y-1">
            <label className="text-xs font-semibold text-[#1C1613]">
              Supplier Bill / Note (Optional)
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g., Morning dairy crate #14"
              className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs outline-none focus:border-brand-accent"
            />
          </div>

          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-xl border border-[#D8D0C3] text-xs font-semibold text-[#1C1613]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || qtyNum <= 0}
              className="min-h-[44px] rounded-xl bg-[#15803D] hover:bg-[#166534] disabled:opacity-45 text-white text-xs font-bold"
            >
              {saving ? 'Saving...' : 'Confirm Stock-In'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

// ============================================================================
// Wastage Modal (Cashier + Owner)
// ============================================================================
function WastageModal({
  item,
  role,
  onClose,
  onSuccess,
}: {
  item: InventoryItem;
  role: AdminRole;
  onClose: () => void;
  onSuccess: (msg: string) => void;
}) {
  const allowedUnits = getCompatibleUnits(item.baseUnit);
  const [unit, setUnit] = useState<InventoryDisplayUnit>(allowedUnits[0]);
  const [qtyStr, setQtyStr] = useState<string>('');
  const [reason, setReason] = useState<string>(WASTAGE_REASON_CHIPS[0]);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  const qtyNum = Number(qtyStr) || 0;
  const wasteBase = toBaseUnits(Math.max(0, qtyNum), unit);
  const willHitZero = item.currentStock - wasteBase <= 0 && qtyNum > 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (qtyNum <= 0) return;
    setSaving(true);
    try {
      const res = await recordStockWastageAtomic({
        itemId: item.id,
        qtyInUnit: qtyNum,
        unit,
        reason,
        note,
        recordedBy: role === 'OWNER' ? 'Owner' : 'Cashier',
      });
      onSuccess(
        `Logged ${res.log.unitLabel} wastage on ${item.name} (${reason}).`
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Log wastage for ${item.name}`}
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md bg-white rounded-2xl border border-[#E7E2D8] overflow-hidden shadow-2xl"
      >
        <div className="px-5 py-4 border-b border-[#EAE4D9] bg-rose-50/50 flex items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-[#B91C1C]">
              - Log Wastage · {item.name}
            </h3>
            <p className="text-xs text-[#6E6359] font-mono tabular-nums">
              Current: {formatStockQty(item.currentStock, item.displayUnit, item.baseUnit)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close wastage modal"
            className="min-h-[44px] min-w-[44px] rounded-xl hover:bg-rose-100 text-[#6E6359] flex items-center justify-center"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="grid grid-cols-12 gap-2.5">
            <div className="col-span-8 space-y-1">
              <label className="text-xs font-semibold text-[#1C1613]">
                Quantity Wasted
              </label>
              <input
                type="number"
                required
                min={0.01}
                step="any"
                value={qtyStr}
                onChange={(e) => setQtyStr(e.target.value)}
                placeholder="e.g., 250"
                className="w-full min-h-[46px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-sm tabular-nums outline-none focus:border-[#B91C1C]"
              />
            </div>
            <div className="col-span-4 space-y-1">
              <label className="text-xs font-semibold text-[#1C1613]">Unit</label>
              <select
                value={unit}
                onChange={(e) => setUnit(e.target.value as InventoryDisplayUnit)}
                className="w-full min-h-[46px] px-3 rounded-xl border border-[#E2DACD] bg-white font-mono text-sm font-semibold"
              >
                {allowedUnits.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-[#1C1613]">Reason</label>
            <div className="flex flex-wrap gap-1.5">
              {WASTAGE_REASON_CHIPS.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => setReason(chip)}
                  className={`min-h-[40px] px-3 rounded-xl border text-xs font-bold ${
                    reason === chip
                      ? 'bg-[#B91C1C] border-[#B91C1C] text-white'
                      : 'bg-[#FAF8F4] border-[#E2DACD] text-[#1C1613]'
                  }`}
                >
                  {chip}
                </button>
              ))}
            </div>
          </div>

          {willHitZero && item.auto86Enabled && item.auto86MenuItemIds.length > 0 && (
            <div className="rounded-xl border border-amber-300 bg-[#FFFBEB] px-3 py-2.5 flex items-start gap-2 text-xs text-[#92400E]">
              <AlertTriangle className="w-4 h-4 shrink-0 text-[#D97706] mt-0.5" />
              <span>
                Stock will reach <strong>0</strong> and automatically mark{' '}
                <strong>{item.auto86MenuItemIds.length}</strong> linked menu dish
                {item.auto86MenuItemIds.length > 1 ? 'es' : ''} Out of Stock.
              </span>
            </div>
          )}

          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Optional details (e.g., milk curdled before morning shift)..."
            className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs outline-none focus:border-[#B91C1C]"
          />

          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-xl border border-[#D8D0C3] text-xs font-semibold text-[#1C1613]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || qtyNum <= 0}
              className="min-h-[44px] rounded-xl bg-[#B91C1C] hover:bg-[#991B1B] disabled:opacity-45 text-white text-xs font-bold"
            >
              {saving ? 'Logging...' : 'Confirm Wastage'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

// ============================================================================
// Physical Audit Count Modal (Owner Only)
// ============================================================================
function AuditCountModal({
  item,
  onClose,
  onSuccess,
}: {
  item: InventoryItem;
  onClose: () => void;
  onSuccess: (msg: string) => void;
}) {
  const allowedUnits = getCompatibleUnits(item.baseUnit);
  const [unit, setUnit] = useState<InventoryDisplayUnit>(item.displayUnit);
  const [countedStr, setCountedStr] = useState<string>(() =>
    String(fromBaseUnits(item.currentStock, item.displayUnit))
  );
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  const countedNum = Math.max(0, Number(countedStr) || 0);
  const countedBase = toBaseUnits(countedNum, unit);
  const varianceBase =
    Math.round((countedBase - item.currentStock) * 1000) / 1000;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await recordStockAuditAtomic({
        itemId: item.id,
        countedQtyInUnit: countedNum,
        unit,
        note,
      });
      onSuccess(
        `Audit saved for ${item.name} (variance ${res.log.unitLabel}).`
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Audit count for ${item.name}`}
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md bg-white rounded-2xl border border-[#E7E2D8] overflow-hidden shadow-2xl"
      >
        <div className="px-5 py-4 border-b border-[#EAE4D9] bg-[#FAF8F4] flex items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-[#1C1613]">
              Physical Audit · {item.name}
            </h3>
            <p className="text-xs text-[#6E6359] font-mono tabular-nums">
              System stock: {formatStockQty(item.currentStock, item.displayUnit, item.baseUnit)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close audit modal"
            className="min-h-[44px] min-w-[44px] rounded-xl hover:bg-[#EAE4D9] text-[#6E6359] flex items-center justify-center"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="grid grid-cols-12 gap-2.5">
            <div className="col-span-8 space-y-1">
              <label className="text-xs font-semibold text-[#1C1613]">
                Physical Counted Stock
              </label>
              <input
                type="number"
                required
                min={0}
                step="any"
                value={countedStr}
                onChange={(e) => setCountedStr(e.target.value)}
                className="w-full min-h-[46px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-sm tabular-nums outline-none focus:border-brand-accent"
              />
            </div>
            <div className="col-span-4 space-y-1">
              <label className="text-xs font-semibold text-[#1C1613]">Unit</label>
              <select
                value={unit}
                onChange={(e) => setUnit(e.target.value as InventoryDisplayUnit)}
                className="w-full min-h-[46px] px-3 rounded-xl border border-[#E2DACD] bg-white font-mono text-sm font-semibold"
              >
                {allowedUnits.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] px-3.5 py-2.5 flex items-center justify-between text-xs">
            <span className="font-semibold text-[#6E6359]">Variance Delta</span>
            <span
              className={`font-mono font-bold tabular-nums ${
                varianceBase > 0
                  ? 'text-[#15803D]'
                  : varianceBase < 0
                  ? 'text-[#B91C1C]'
                  : 'text-[#1C1613]'
              }`}
            >
              {varianceBase === 0
                ? 'Exact Match (0)'
                : formatSignedStockDelta(varianceBase, item.displayUnit, item.baseUnit)}
            </span>
          </div>

          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Audit note (e.g., Closing night chiller count)..."
            className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs outline-none focus:border-brand-accent"
          />

          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-xl border border-[#D8D0C3] text-xs font-semibold text-[#1C1613]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="min-h-[44px] rounded-xl bg-[#1C1613] hover:bg-[#322721] disabled:opacity-45 text-white text-xs font-bold"
            >
              {saving ? 'Updating...' : 'Save Audit Count'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

// ============================================================================
// Add / Edit Ingredient Modal (Owner Only, with Auto-86 Menu Item Multi-Select)
// ============================================================================
function IngredientFormModal({
  existing,
  menuItems,
  onClose,
  onSuccess,
}: {
  existing: InventoryItem | null;
  menuItems: MenuItem[];
  onClose: () => void;
  onSuccess: (msg: string) => void;
}) {
  const [name, setName] = useState(existing?.name || '');
  const [category, setCategory] = useState<InventoryCategory>(
    existing?.category || 'Dairy'
  );
  const [displayUnit, setDisplayUnit] = useState<InventoryDisplayUnit>(
    existing?.displayUnit || 'L'
  );
  const [currentStockDisplay, setCurrentStockDisplay] = useState<string>(() =>
    existing
      ? String(fromBaseUnits(existing.currentStock, existing.displayUnit))
      : '0'
  );
  const [minParDisplay, setMinParDisplay] = useState<string>(() =>
    existing
      ? String(fromBaseUnits(existing.minParLevel, existing.displayUnit))
      : '2'
  );
  const [costPerDisplayUnit, setCostPerDisplayUnit] = useState<string>(() =>
    existing ? String(existing.costPerDisplayUnit) : '0'
  );
  const [supplierName, setSupplierName] = useState(existing?.supplierName || '');
  const [supplierPhone, setSupplierPhone] = useState(existing?.supplierPhone || '');
  const [auto86Enabled, setAuto86Enabled] = useState(
    existing?.auto86Enabled ?? false
  );
  const [auto86Ids, setAuto86Ids] = useState<string[]>(
    existing?.auto86MenuItemIds || []
  );
  const [menuSearch, setMenuSearch] = useState('');
  const [saving, setSaving] = useState(false);

  const filteredMenuChoices = useMemo(() => {
    const q = menuSearch.trim().toLowerCase();
    return menuItems.filter(
      (m) =>
        !q ||
        m.name.toLowerCase().includes(q) ||
        m.category.toLowerCase().includes(q)
    );
  }, [menuItems, menuSearch]);

  const toggleMenuId = (id: string) => {
    setAuto86Ids((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) return;
    setSaving(true);
    try {
      const baseUnit = deriveBaseUnit(displayUnit);
      const id =
        existing?.id ||
        `ing_${cleanName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '_')
          .slice(0, 24)}_${Date.now().toString(36).slice(-4)}`;

      await upsertInventoryItemAtomic({
        id,
        name: cleanName,
        category,
        baseUnit,
        displayUnit,
        currentStock: toBaseUnits(
          Math.max(0, Number(currentStockDisplay) || 0),
          displayUnit
        ),
        minParLevel: toBaseUnits(
          Math.max(0, Number(minParDisplay) || 0),
          displayUnit
        ),
        costPerDisplayUnit: roundMoney(
          Math.max(0, Number(costPerDisplayUnit) || 0)
        ),
        supplierName: supplierName.trim(),
        supplierPhone: supplierPhone.trim(),
        auto86Enabled,
        auto86MenuItemIds: auto86Ids,
      });
      onSuccess(
        existing
          ? `Updated ${cleanName}.`
          : `Added ${cleanName} to tracked inventory.`
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!existing) return;
    setSaving(true);
    try {
      await deleteInventoryItemAtomic(existing.id);
      onSuccess(`Deleted ${existing.name} from inventory.`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={existing ? `Edit ${existing.name}` : 'Add new ingredient'}
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-lg max-h-[90vh] bg-white rounded-2xl border border-[#E7E2D8] flex flex-col overflow-hidden shadow-2xl"
      >
        <div className="px-5 py-4 border-b border-[#EAE4D9] bg-[#FAF8F4] flex items-center justify-between gap-2 shrink-0">
          <h3 className="text-base font-bold text-[#1C1613]">
            {existing ? `Edit Ingredient · ${existing.name}` : 'Add Tracked Ingredient'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close ingredient modal"
            className="min-h-[44px] min-w-[44px] rounded-xl hover:bg-[#EAE4D9] text-[#6E6359] flex items-center justify-center"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-semibold text-[#1C1613]">
                Ingredient Name
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Full-Cream Milk"
                className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-sm outline-none focus:border-brand-accent"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-[#1C1613]">
                Category
              </label>
              <select
                value={category}
                onChange={(e) =>
                  setCategory(e.target.value as InventoryCategory)
                }
                className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-white text-sm"
              >
                {INVENTORY_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="space-y-1">
              <label className="text-xs font-semibold text-[#1C1613]">
                Display Unit
              </label>
              <select
                value={displayUnit}
                onChange={(e) =>
                  setDisplayUnit(e.target.value as InventoryDisplayUnit)
                }
                className="w-full min-h-[44px] px-2.5 rounded-xl border border-[#E2DACD] bg-white font-mono text-sm font-semibold"
              >
                {(['L', 'ml', 'kg', 'g', 'pcs'] as const).map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-[#1C1613]">
                Stock ({displayUnit})
              </label>
              <input
                type="number"
                min={0}
                step="any"
                value={currentStockDisplay}
                onChange={(e) => setCurrentStockDisplay(e.target.value)}
                className="w-full min-h-[44px] px-2.5 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-sm tabular-nums"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-[#1C1613]">
                Min Par ({displayUnit})
              </label>
              <input
                type="number"
                min={0}
                step="any"
                value={minParDisplay}
                onChange={(e) => setMinParDisplay(e.target.value)}
                className="w-full min-h-[44px] px-2.5 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-sm tabular-nums"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-[#1C1613]">
                Cost (₹/{displayUnit})
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={costPerDisplayUnit}
                onChange={(e) => setCostPerDisplayUnit(e.target.value)}
                className="w-full min-h-[44px] px-2.5 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-sm tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-semibold text-[#1C1613]">
                Supplier Name (Optional)
              </label>
              <input
                type="text"
                value={supplierName}
                onChange={(e) => setSupplierName(e.target.value)}
                placeholder="e.g., Nandini Dairy Depot"
                className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-semibold text-[#1C1613]">
                Supplier Phone (Optional)
              </label>
              <input
                type="tel"
                value={supplierPhone}
                onChange={(e) => setSupplierPhone(e.target.value)}
                placeholder="10-digit WhatsApp number"
                className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-xs"
              />
            </div>
          </div>

          {/* Auto-86 Protection Configuration */}
          <div className="rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] p-3.5 space-y-3">
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={auto86Enabled}
                onChange={(e) => setAuto86Enabled(e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-[#9A4D1A]"
              />
              <div>
                <span className="block text-xs font-bold text-[#1C1613]">
                  Enable Auto-86 Out-of-Stock Protection
                </span>
                <span className="block text-[11px] text-[#6E6359]">
                  When this ingredient reaches 0, automatically hide selected dishes on all customer menus.
                </span>
              </div>
            </label>

            {auto86Enabled && (
              <div className="space-y-2 pt-1">
                <input
                  type="search"
                  value={menuSearch}
                  onChange={(e) => setMenuSearch(e.target.value)}
                  placeholder={`Search dishes to Auto-86 (${auto86Ids.length} selected)...`}
                  className="w-full min-h-[40px] px-3 rounded-lg border border-[#E2DACD] bg-white text-xs"
                />
                <div className="max-h-40 overflow-y-auto rounded-lg border border-[#E7E2D8] bg-white divide-y divide-[#F3EFE8]">
                  {filteredMenuChoices.slice(0, 40).map((m) => {
                    const checked = auto86Ids.includes(m.id);
                    return (
                      <label
                        key={m.id}
                        className="px-3 py-2 flex items-center justify-between gap-2 text-xs cursor-pointer hover:bg-[#FAF8F4]"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleMenuId(m.id)}
                            className="w-4 h-4 accent-[#9A4D1A] shrink-0"
                          />
                          <span className="truncate font-medium text-[#1C1613]">
                            {m.name}
                          </span>
                        </span>
                        <span className="text-[11px] text-[#8C8277] shrink-0">
                          {m.category}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="px-5 py-4 border-t border-[#EAE4D9] bg-[#FAF8F4] flex items-center justify-between gap-2 shrink-0">
          {existing ? (
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleDelete()}
              className="min-h-[44px] px-3.5 rounded-xl border border-rose-200 bg-white hover:bg-rose-50 text-xs font-bold text-[#B91C1C]"
            >
              Delete
            </button>
          ) : (
            <div />
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] px-4 rounded-xl border border-[#D8D0C3] bg-white text-xs font-semibold text-[#1C1613]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !name.trim()}
              className="min-h-[44px] px-5 rounded-xl bg-brand-accent disabled:opacity-45 text-white text-xs font-bold"
            >
              {saving ? 'Saving...' : existing ? 'Save Changes' : 'Add Ingredient'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

import React, { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Layers,
  PackageCheck,
  Plus,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import {
  CafeInventoryDoc,
  DishRecipe,
  InventoryDisplayUnit,
  MenuItem,
  RecipeIngredientLine,
} from '../../types/brewos';
import { saveDishRecipeAtomic } from '../../services/db';
import { formatINR, roundMoney } from '../../utils/billing';
import {
  computeLinesCostInr,
  getCompatibleUnits,
  getCostPerBaseUnit,
} from '../../utils/inventoryMath';
import { DietaryMark } from '../shared/DietaryMark';

interface RecipeMappingDrawerProps {
  menuItem: MenuItem;
  inventory: CafeInventoryDoc;
  onClose: () => void;
}

type MappingMode = 'DIRECT' | 'BOM';

export function RecipeMappingDrawer({
  menuItem,
  inventory,
  onClose,
}: RecipeMappingDrawerProps) {
  const existing = inventory.recipes[menuItem.id];
  const allIngredients = useMemo(
    () =>
      Object.values(inventory.items).sort((a, b) =>
        a.name.localeCompare(b.name)
      ),
    [inventory.items]
  );

  const [mode, setMode] = useState<MappingMode>(() =>
    existing?.directStockItemId && (!existing.ingredients || existing.ingredients.length === 0)
      ? 'DIRECT'
      : 'BOM'
  );

  // Quick 1:1 Direct Stock state
  const [directItemId, setDirectItemId] = useState<string>(
    existing?.directStockItemId || allIngredients[0]?.id || ''
  );
  const [directQty, setDirectQty] = useState<number>(
    existing?.directStockQty || 1
  );

  // Recipe BOM state
  const [lines, setLines] = useState<RecipeIngredientLine[]>(() =>
    existing?.ingredients && existing.ingredients.length > 0
      ? existing.ingredients.map((l) => ({ ...l }))
      : []
  );

  // Variant Overrides state (keyed by option label)
  const [variantOverrides, setVariantOverrides] = useState<
    Record<string, RecipeIngredientLine[]>
  >(() => {
    const out: Record<string, RecipeIngredientLine[]> = {};
    if (existing?.variantOverrides) {
      for (const [k, v] of Object.entries(existing.variantOverrides)) {
        out[k] = v.map((l) => ({ ...l }));
      }
    }
    return out;
  });
  const [showVariants, setShowVariants] = useState<boolean>(
    Boolean(existing?.variantOverrides && Object.keys(existing.variantOverrides).length > 0)
  );
  const [newVariantKey, setNewVariantKey] = useState<string>('');
  const [saving, setSaving] = useState(false);

  // Escape closes drawer
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  // Suggested variant labels from the dish's modifier groups
  const modifierOptionSuggestions = useMemo(() => {
    const labels: string[] = [];
    for (const grp of menuItem.modifierGroups || []) {
      for (const opt of grp.options || []) {
        if (opt.label && !labels.includes(opt.label)) {
          labels.push(opt.label);
        }
      }
    }
    return labels;
  }, [menuItem.modifierGroups]);

  const addBomLine = () => {
    const first = allIngredients[0];
    if (!first) return;
    const defaultUnit: InventoryDisplayUnit =
      first.baseUnit === 'g' ? 'g' : first.baseUnit === 'ml' ? 'ml' : 'pcs';
    setLines((prev) => [
      ...prev,
      { inventoryItemId: first.id, qty: defaultUnit === 'pcs' ? 1 : 50, unit: defaultUnit },
    ]);
  };

  const updateBomLine = (
    idx: number,
    patch: Partial<RecipeIngredientLine>
  ) => {
    setLines((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        const next = { ...row, ...patch };
        if (patch.inventoryItemId) {
          const ing = inventory.items[patch.inventoryItemId];
          if (ing) {
            const allowed = getCompatibleUnits(ing.baseUnit);
            if (!allowed.includes(next.unit)) {
              next.unit = allowed[0];
            }
          }
        }
        return next;
      })
    );
  };

  const removeBomLine = (idx: number) => {
    setLines((prev) => prev.filter((_, i) => i !== idx));
  };

  const addVariantOverride = (labelRaw?: string) => {
    const key = (labelRaw || newVariantKey).trim();
    if (!key) return;
    setVariantOverrides((prev) => {
      if (prev[key]) return prev;
      // Seed from base BOM lines if available
      const initialLines =
        lines.length > 0
          ? lines.map((l) => ({ ...l }))
          : allIngredients[0]
          ? [
              {
                inventoryItemId: allIngredients[0].id,
                qty: allIngredients[0].baseUnit === 'pcs' ? 1 : 50,
                unit:
                  allIngredients[0].baseUnit === 'g'
                    ? ('g' as const)
                    : allIngredients[0].baseUnit === 'ml'
                    ? ('ml' as const)
                    : ('pcs' as const),
              },
            ]
          : [];
      return { ...prev, [key]: initialLines };
    });
    setNewVariantKey('');
    setShowVariants(true);
  };

  const updateVariantLine = (
    variantKey: string,
    idx: number,
    patch: Partial<RecipeIngredientLine>
  ) => {
    setVariantOverrides((prev) => {
      const current = prev[variantKey] || [];
      const updated = current.map((row, i) => {
        if (i !== idx) return row;
        const next = { ...row, ...patch };
        if (patch.inventoryItemId) {
          const ing = inventory.items[patch.inventoryItemId];
          if (ing) {
            const allowed = getCompatibleUnits(ing.baseUnit);
            if (!allowed.includes(next.unit)) {
              next.unit = allowed[0];
            }
          }
        }
        return next;
      });
      return { ...prev, [variantKey]: updated };
    });
  };

  const addVariantLine = (variantKey: string) => {
    const first = allIngredients[0];
    if (!first) return;
    const defaultUnit: InventoryDisplayUnit =
      first.baseUnit === 'g' ? 'g' : first.baseUnit === 'ml' ? 'ml' : 'pcs';
    setVariantOverrides((prev) => ({
      ...prev,
      [variantKey]: [
        ...(prev[variantKey] || []),
        {
          inventoryItemId: first.id,
          qty: defaultUnit === 'pcs' ? 1 : 50,
          unit: defaultUnit,
        },
      ],
    }));
  };

  const removeVariantLine = (variantKey: string, idx: number) => {
    setVariantOverrides((prev) => ({
      ...prev,
      [variantKey]: (prev[variantKey] || []).filter((_, i) => i !== idx),
    }));
  };

  const removeVariantKey = (variantKey: string) => {
    setVariantOverrides((prev) => {
      const next = { ...prev };
      delete next[variantKey];
      return next;
    });
  };

  // Live COGS Preview
  const liveCogs = useMemo(() => {
    let cost = 0;
    if (mode === 'DIRECT') {
      const ing = inventory.items[directItemId];
      if (ing && directQty > 0) {
        cost = roundMoney(directQty * getCostPerBaseUnit(ing));
      }
    } else {
      cost = computeLinesCostInr(lines, inventory.items).costInr;
    }
    const selling = Math.max(0, menuItem.price);
    const marginInr = roundMoney(selling - cost);
    const marginPct = selling > 0 ? Math.round((marginInr / selling) * 100) : 0;
    return { cost, selling, marginInr, marginPct };
  }, [mode, directItemId, directQty, lines, inventory.items, menuItem.price]);

  const marginBadgeTone =
    liveCogs.marginPct >= 65
      ? 'bg-emerald-50 border-emerald-200 text-[#15803D]'
      : liveCogs.marginPct >= 45
      ? 'bg-amber-50 border-amber-200 text-[#B45309]'
      : 'bg-rose-50 border-rose-200 text-[#B91C1C]';

  const handleSave = async () => {
    setSaving(true);
    try {
      const cleanedOverrides: Record<string, RecipeIngredientLine[]> = {};
      for (const [k, arr] of Object.entries(variantOverrides)) {
        const valid = arr.filter((l) => l.inventoryItemId && l.qty > 0);
        if (valid.length > 0) cleanedOverrides[k] = valid;
      }

      if (mode === 'DIRECT') {
        if (!directItemId) {
          await saveDishRecipeAtomic(menuItem.id, null);
        } else {
          const recipe: DishRecipe = {
            directStockItemId: directItemId,
            directStockQty: Math.max(1, Number(directQty) || 1),
            ingredients: [],
            ...(Object.keys(cleanedOverrides).length > 0
              ? { variantOverrides: cleanedOverrides }
              : {}),
          };
          await saveDishRecipeAtomic(menuItem.id, recipe);
        }
      } else {
        const validLines = lines.filter((l) => l.inventoryItemId && l.qty > 0);
        if (validLines.length === 0 && Object.keys(cleanedOverrides).length === 0) {
          await saveDishRecipeAtomic(menuItem.id, null);
        } else {
          const recipe: DishRecipe = {
            ingredients: validLines,
            ...(Object.keys(cleanedOverrides).length > 0
              ? { variantOverrides: cleanedOverrides }
              : {}),
          };
          await saveDishRecipeAtomic(menuItem.id, recipe);
        }
      }
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleClearRecipe = async () => {
    setSaving(true);
    try {
      await saveDishRecipeAtomic(menuItem.id, null);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/50"
      role="dialog"
      aria-modal="true"
      aria-label={`Recipe mapping for ${menuItem.name}`}
    >
      <div className="w-full max-w-xl bg-white h-full flex flex-col border-l border-[#E7E2D8] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#EAE4D9] bg-[#FAF8F4] flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <DietaryMark dietary={menuItem.dietary} />
              <h3 className="text-base font-bold text-[#1C1613] truncate">
                {menuItem.name}
              </h3>
            </div>
            <p className="text-xs text-[#6E6359] mt-0.5 tabular-nums">
              {menuItem.category} · Selling Price{' '}
              <span className="font-mono font-bold text-[#1C1613]">
                {formatINR(menuItem.price)}
              </span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close recipe drawer"
            className="min-h-[44px] min-w-[44px] rounded-xl hover:bg-[#EAE4D9] text-[#6E6359] flex items-center justify-center shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Live COGS & Margin Summary Strip */}
        <div className="px-5 py-3 border-b border-[#EAE4D9] bg-white grid grid-cols-3 gap-2">
          <div className="rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] px-3 py-2">
            <span className="block text-[11px] font-medium text-[#6E6359]">
              Selling Price
            </span>
            <span className="font-mono text-sm font-bold text-[#1C1613] tabular-nums">
              {formatINR(liveCogs.selling)}
            </span>
          </div>
          <div className="rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] px-3 py-2">
            <span className="block text-[11px] font-medium text-[#6E6359]">
              Food Cost
            </span>
            <span className="font-mono text-sm font-bold text-[#1C1613] tabular-nums">
              {formatINR(liveCogs.cost)}
            </span>
          </div>
          <div className={`rounded-xl border px-3 py-2 ${marginBadgeTone}`}>
            <span className="block text-[11px] font-semibold opacity-80">
              Gross Margin
            </span>
            <span className="font-mono text-sm font-bold tabular-nums">
              {liveCogs.marginPct}% ({formatINR(liveCogs.marginInr)})
            </span>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {allIngredients.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#D8D0C3] bg-[#FAF8F4] p-6 text-center space-y-2">
              <p className="text-sm font-bold text-[#1C1613]">
                No ingredients tracked yet
              </p>
              <p className="text-xs text-[#6E6359]">
                Add ingredients (or click &ldquo;Load Starter Cafe Ingredients&rdquo;) in the Stock &amp; Restock tab first.
              </p>
            </div>
          ) : (
            <>
              {/* Mode Switcher */}
              <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-[#F3EFE8] border border-[#E7E2D8]">
                <button
                  type="button"
                  onClick={() => setMode('BOM')}
                  className={`min-h-[44px] px-3 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
                    mode === 'BOM'
                      ? 'bg-white text-[#1C1613] shadow-xs'
                      : 'text-[#6E6359]'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>Recipe Mode (BOM)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMode('DIRECT')}
                  className={`min-h-[44px] px-3 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
                    mode === 'DIRECT'
                      ? 'bg-white text-[#1C1613] shadow-xs'
                      : 'text-[#6E6359]'
                  }`}
                >
                  <PackageCheck className="w-3.5 h-3.5" />
                  <span>Quick 1:1 Packaged</span>
                </button>
              </div>

              {mode === 'DIRECT' ? (
                <div className="rounded-2xl border border-[#E7E2D8] bg-[#FAF8F4] p-4 space-y-3">
                  <div>
                    <h4 className="text-sm font-bold text-[#1C1613]">
                      1:1 Direct Stock Deduction
                    </h4>
                    <p className="text-xs text-[#6E6359] mt-0.5">
                      Ideal for bottled water, canned drinks, brownies, or pre-portioned bakery items.
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                    <div className="sm:col-span-8 space-y-1">
                      <label className="text-xs font-semibold text-[#1C1613]">
                        Stock Item
                      </label>
                      <select
                        value={directItemId}
                        onChange={(e) => setDirectItemId(e.target.value)}
                        className="w-full min-h-[44px] px-3 rounded-xl bg-white border border-[#E2DACD] text-sm text-[#1C1613]"
                      >
                        {allIngredients.map((ing) => (
                          <option key={ing.id} value={ing.id}>
                            {ing.name} ({ing.displayUnit} · ₹{ing.costPerDisplayUnit}/{ing.displayUnit})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="sm:col-span-4 space-y-1">
                      <label className="text-xs font-semibold text-[#1C1613]">
                        Qty ({inventory.items[directItemId]?.baseUnit || 'pcs'})
                      </label>
                      <input
                        type="number"
                        min={1}
                        step="any"
                        value={directQty}
                        onChange={(e) =>
                          setDirectQty(Math.max(0, Number(e.target.value) || 0))
                        }
                        className="w-full min-h-[44px] px-3 rounded-xl bg-white border border-[#E2DACD] font-mono text-sm tabular-nums text-[#1C1613]"
                      />
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-bold text-[#1C1613]">
                        Base Dish Ingredients
                      </h4>
                      <p className="text-xs text-[#6E6359]">
                        Quantities deducted per 1 portion ordered.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={addBomLine}
                      className="min-h-[44px] px-3.5 rounded-xl bg-[#1C1613] hover:bg-[#322721] text-white text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Ingredient</span>
                    </button>
                  </div>

                  {lines.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[#D8D0C3] bg-[#FAF8F4] p-4 text-center text-xs text-[#6E6359]">
                      No ingredients added yet. Tap <strong>+ Add Ingredient</strong> to build this dish&rsquo;s recipe.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {lines.map((row, idx) => {
                        const ing = inventory.items[row.inventoryItemId];
                        const allowedUnits = ing
                          ? getCompatibleUnits(ing.baseUnit)
                          : (['g', 'ml', 'pcs'] as InventoryDisplayUnit[]);
                        const lineCost = computeLinesCostInr(
                          [row],
                          inventory.items
                        ).costInr;

                        return (
                          <div
                            key={`${idx}_${row.inventoryItemId}`}
                            className="rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] p-2.5 flex flex-wrap sm:flex-nowrap items-center gap-2"
                          >
                            <select
                              aria-label="Ingredient"
                              value={row.inventoryItemId}
                              onChange={(e) =>
                                updateBomLine(idx, {
                                  inventoryItemId: e.target.value,
                                })
                              }
                              className="min-w-0 flex-1 min-h-[44px] px-2.5 rounded-lg bg-white border border-[#E2DACD] text-xs font-semibold text-[#1C1613]"
                            >
                              {allIngredients.map((item) => (
                                <option key={item.id} value={item.id}>
                                  {item.name}
                                </option>
                              ))}
                            </select>

                            <input
                              type="number"
                              min={0}
                              step="any"
                              aria-label="Quantity"
                              value={row.qty}
                              onChange={(e) =>
                                updateBomLine(idx, {
                                  qty: Math.max(0, Number(e.target.value) || 0),
                                })
                              }
                              className="w-20 shrink-0 min-h-[44px] px-2.5 rounded-lg bg-white border border-[#E2DACD] font-mono text-xs font-bold tabular-nums text-[#1C1613]"
                            />

                            <select
                              aria-label="Unit"
                              value={row.unit}
                              onChange={(e) =>
                                updateBomLine(idx, {
                                  unit: e.target.value as InventoryDisplayUnit,
                                })
                              }
                              className="w-16 shrink-0 min-h-[44px] px-2 rounded-lg bg-white border border-[#E2DACD] font-mono text-xs font-semibold text-[#1C1613]"
                            >
                              {allowedUnits.map((u) => (
                                <option key={u} value={u}>
                                  {u}
                                </option>
                              ))}
                            </select>

                            <span className="w-16 text-right font-mono text-xs font-semibold text-[#6E6359] tabular-nums shrink-0">
                              {formatINR(lineCost)}
                            </span>

                            <button
                              type="button"
                              onClick={() => removeBomLine(idx)}
                              aria-label="Remove ingredient line"
                              className="min-h-[44px] min-w-[44px] rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-[#B91C1C] flex items-center justify-center shrink-0"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Optional Variant Overrides */}
              <div className="rounded-2xl border border-[#E7E2D8] bg-white overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowVariants((s) => !s)}
                  className="w-full min-h-[48px] px-4 py-3 bg-[#FAF8F4] flex items-center justify-between gap-2 text-left"
                >
                  <div>
                    <span className="text-xs font-bold text-[#1C1613]">
                      Variant Recipe Overrides (Optional)
                    </span>
                    <span className="block text-[11px] text-[#6E6359]">
                      Override ingredients when a guest picks a modifier (e.g., Large, Chicken, Oat Milk)
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {Object.keys(variantOverrides).length > 0 && (
                      <span className="px-2 py-0.5 rounded-full bg-[#1C1613] text-white font-mono text-[11px] font-bold">
                        {Object.keys(variantOverrides).length}
                      </span>
                    )}
                    {showVariants ? (
                      <ChevronUp className="w-4 h-4 text-[#6E6359]" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-[#6E6359]" />
                    )}
                  </div>
                </button>

                {showVariants && (
                  <div className="p-4 space-y-4 border-t border-[#EAE4D9]">
                    {/* Quick modifier suggestion chips */}
                    {modifierOptionSuggestions.length > 0 && (
                      <div className="space-y-1.5">
                        <span className="text-[11px] font-semibold text-[#6E6359]">
                          Tap a modifier from this dish to create an override:
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {modifierOptionSuggestions.map((label) => {
                            const exists = Boolean(variantOverrides[label]);
                            return (
                              <button
                                key={label}
                                type="button"
                                disabled={exists}
                                onClick={() => addVariantOverride(label)}
                                className={`min-h-[36px] px-2.5 rounded-lg border text-xs font-semibold ${
                                  exists
                                    ? 'bg-[#F3EFE8] border-[#E7E2D8] text-[#8C8277] cursor-default'
                                    : 'bg-white border-[#D8D0C3] hover:bg-[#FAF3EC] hover:border-brand-accent text-[#1C1613]'
                                }`}
                              >
                                {exists ? `✓ ${label}` : `+ ${label}`}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Custom variant label input */}
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={newVariantKey}
                        onChange={(e) => setNewVariantKey(e.target.value)}
                        placeholder="Or type exact modifier option label (e.g., Large)..."
                        className="flex-1 min-w-0 min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs text-[#1C1613] outline-none focus:border-brand-accent"
                      />
                      <button
                        type="button"
                        disabled={!newVariantKey.trim()}
                        onClick={() => addVariantOverride()}
                        className="min-h-[44px] px-3.5 rounded-xl bg-[#1C1613] disabled:opacity-40 text-white text-xs font-bold whitespace-nowrap shrink-0"
                      >
                        + Add Variant
                      </button>
                    </div>

                    {/* Active variant override blocks */}
                    {Object.entries(variantOverrides).map(([vKey, vLines]) => {
                      const vCost = computeLinesCostInr(
                        vLines,
                        inventory.items
                      ).costInr;
                      return (
                        <div
                          key={vKey}
                          className="rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] p-3 space-y-2.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div>
                              <span className="text-xs font-bold text-[#1C1613]">
                                When &ldquo;{vKey}&rdquo; selected
                              </span>
                              <span className="ml-2 font-mono text-[11px] font-semibold text-[#6E6359] tabular-nums">
                                Cost: {formatINR(vCost)}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => addVariantLine(vKey)}
                                className="min-h-[36px] px-2.5 rounded-lg bg-white border border-[#D8D0C3] text-xs font-semibold text-[#1C1613]"
                              >
                                + Row
                              </button>
                              <button
                                type="button"
                                onClick={() => removeVariantKey(vKey)}
                                aria-label={`Remove ${vKey} override`}
                                className="min-h-[36px] min-w-[36px] rounded-lg border border-rose-200 bg-white text-[#B91C1C] flex items-center justify-center"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          <div className="space-y-1.5">
                            {vLines.map((vl, idx) => {
                              const ing = inventory.items[vl.inventoryItemId];
                              const allowed = ing
                                ? getCompatibleUnits(ing.baseUnit)
                                : (['g', 'ml', 'pcs'] as InventoryDisplayUnit[]);
                              return (
                                <div
                                  key={`${vKey}_${idx}`}
                                  className="flex flex-wrap sm:flex-nowrap items-center gap-1.5"
                                >
                                  <select
                                    value={vl.inventoryItemId}
                                    onChange={(e) =>
                                      updateVariantLine(vKey, idx, {
                                        inventoryItemId: e.target.value,
                                      })
                                    }
                                    className="min-w-0 flex-1 min-h-[40px] px-2 rounded-lg bg-white border border-[#E2DACD] text-xs font-semibold text-[#1C1613]"
                                  >
                                    {allIngredients.map((item) => (
                                      <option key={item.id} value={item.id}>
                                        {item.name}
                                      </option>
                                    ))}
                                  </select>
                                  <input
                                    type="number"
                                    min={0}
                                    step="any"
                                    value={vl.qty}
                                    onChange={(e) =>
                                      updateVariantLine(vKey, idx, {
                                        qty: Math.max(0, Number(e.target.value) || 0),
                                      })
                                    }
                                    className="w-20 shrink-0 min-h-[40px] px-2 rounded-lg bg-white border border-[#E2DACD] font-mono text-xs tabular-nums"
                                  />
                                  <select
                                    value={vl.unit}
                                    onChange={(e) =>
                                      updateVariantLine(vKey, idx, {
                                        unit: e.target.value as InventoryDisplayUnit,
                                      })
                                    }
                                    className="w-16 shrink-0 min-h-[40px] px-1.5 rounded-lg bg-white border border-[#E2DACD] font-mono text-xs"
                                  >
                                    {allowed.map((u) => (
                                      <option key={u} value={u}>
                                        {u}
                                      </option>
                                    ))}
                                  </select>
                                  <button
                                    type="button"
                                    onClick={() => removeVariantLine(vKey, idx)}
                                    aria-label="Remove variant ingredient"
                                    className="min-h-[40px] min-w-[40px] rounded-lg border border-rose-200 bg-white text-[#B91C1C] flex items-center justify-center shrink-0"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-4 border-t border-[#EAE4D9] bg-[#FAF8F4] flex items-center justify-between gap-2">
          {existing ? (
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleClearRecipe()}
              className="min-h-[44px] px-3.5 rounded-xl border border-rose-200 bg-white hover:bg-rose-50 text-xs font-bold text-[#B91C1C]"
            >
              Unmap Recipe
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
              type="button"
              disabled={saving || allIngredients.length === 0}
              onClick={() => void handleSave()}
              className="min-h-[44px] px-5 rounded-xl bg-brand-accent disabled:opacity-45 text-white text-xs font-bold flex items-center gap-1.5"
            >
              <Save className="w-4 h-4" />
              <span>{saving ? 'Saving...' : 'Save Recipe'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

import {
  CafeInventoryDoc,
  DishRecipe,
  ExpenseCategory,
  InventoryBaseUnit,
  InventoryCategory,
  InventoryDisplayUnit,
  InventoryItem,
  MenuItem,
  OrderChannel,
  OrderType,
  RecipeIngredientLine,
  SelectedModifier,
} from '../types/brewos';
import { roundMoney } from './billing';

export const INVENTORY_CATEGORIES: InventoryCategory[] = [
  'Dairy',
  'Coffee & Tea',
  'Produce & Pantry',
  'Meat & Protein',
  'Bakery & Packaged',
  'Packaging',
  'Other',
];

export const WASTAGE_REASON_CHIPS = [
  'Expired',
  'Spilled / Dropped',
  'Burnt / Remake',
  'Staff Meal',
] as const;

export function createEmptyInventoryDoc(): CafeInventoryDoc {
  return {
    items: {},
    recipes: {},
    takeawayPackagingRecipe: [],
    updatedAt: Date.now(),
  };
}

/** Multiplier to convert 1 displayUnit into baseUnit (g, ml, or pcs). */
export function getUnitToBaseMultiplier(unit: InventoryDisplayUnit): number {
  if (unit === 'kg' || unit === 'L') return 1000;
  return 1;
}

/** Derives canonical baseUnit from a chosen displayUnit. */
export function deriveBaseUnit(displayUnit: InventoryDisplayUnit): InventoryBaseUnit {
  if (displayUnit === 'kg' || displayUnit === 'g') return 'g';
  if (displayUnit === 'L' || displayUnit === 'ml') return 'ml';
  return 'pcs';
}

/** Returns compatible input/recipe units for a given baseUnit. */
export function getCompatibleUnits(baseUnit: InventoryBaseUnit): InventoryDisplayUnit[] {
  if (baseUnit === 'g') return ['g', 'kg'];
  if (baseUnit === 'ml') return ['ml', 'L'];
  return ['pcs'];
}

/** Converts a quantity in a display/recipe unit into canonical base units. */
export function toBaseUnits(qty: number, unit: InventoryDisplayUnit): number {
  const safe = Number.isFinite(qty) ? qty : 0;
  return Math.round(safe * getUnitToBaseMultiplier(unit) * 1000) / 1000;
}

/** Converts base units into a target display unit. */
export function fromBaseUnits(
  baseQty: number,
  displayUnit: InventoryDisplayUnit
): number {
  const safe = Number.isFinite(baseQty) ? baseQty : 0;
  const divisor = getUnitToBaseMultiplier(displayUnit);
  return Math.round((safe / divisor) * 1000) / 1000;
}

function formatTrimmedNumber(num: number, maxDecimals = 2): string {
  if (!Number.isFinite(num)) return '0';
  const rounded = Number(num.toFixed(maxDecimals));
  return rounded.toLocaleString('en-IN', {
    maximumFractionDigits: maxDecimals,
  });
}

/**
 * Human-readable stock formatting:
 * - `4500 ml` -> `4.5 L` (when displayUnit is `L`, or when >= 1000 ml)
 * - `850 g` -> `850 g` (or `0.85 kg` when < 1000 g is still clearer in g!)
 * - `42 pcs` -> `42 pcs`
 */
export function formatStockQty(
  baseQty: number,
  displayUnit: InventoryDisplayUnit,
  baseUnit?: InventoryBaseUnit
): string {
  const safe = Number.isFinite(baseQty) ? baseQty : 0;
  const resolvedBase = baseUnit || deriveBaseUnit(displayUnit);
  const abs = Math.abs(safe);

  if (resolvedBase === 'pcs' || displayUnit === 'pcs') {
    return `${formatTrimmedNumber(safe, 1)} pcs`;
  }

  if (resolvedBase === 'ml') {
    if (abs === 0) return `0 ${displayUnit}`;
    if (displayUnit === 'L' && abs >= 100) {
      return `${formatTrimmedNumber(safe / 1000, 2)} L`;
    }
    if (abs >= 1000) {
      return `${formatTrimmedNumber(safe / 1000, 2)} L`;
    }
    return `${formatTrimmedNumber(safe, 0)} ml`;
  }

  // Weight (g / kg)
  if (abs === 0) return `0 ${displayUnit}`;
  if (displayUnit === 'kg' && abs >= 100) {
    return `${formatTrimmedNumber(safe / 1000, 2)} kg`;
  }
  if (abs >= 1000) {
    return `${formatTrimmedNumber(safe / 1000, 2)} kg`;
  }
  return `${formatTrimmedNumber(safe, 0)} g`;
}

/** Formats signed stock delta for Stock History logs (e.g., "+5 L", "-250 g"). */
export function formatSignedStockDelta(
  deltaBaseUnits: number,
  displayUnit: InventoryDisplayUnit,
  baseUnit?: InventoryBaseUnit
): string {
  const sign = deltaBaseUnits > 0 ? '+' : deltaBaseUnits < 0 ? '-' : '';
  return `${sign}${formatStockQty(Math.abs(deltaBaseUnits), displayUnit, baseUnit)}`;
}

export type StockHealthLevel = 'OUT' | 'LOW' | 'HEALTHY';

export function getStockHealth(item: InventoryItem): StockHealthLevel {
  if (item.currentStock <= 0) return 'OUT';
  if (item.minParLevel > 0 && item.currentStock <= item.minParLevel) return 'LOW';
  return 'HEALTHY';
}

/** Cost per 1 base unit (₹ per g, ₹ per ml, or ₹ per pcs). */
export function getCostPerBaseUnit(item: InventoryItem): number {
  const mult = getUnitToBaseMultiplier(item.displayUnit);
  const cost = Math.max(0, Number(item.costPerDisplayUnit) || 0);
  return mult > 0 ? cost / mult : 0;
}

/** Total rupee value of an ingredient's current on-hand stock. */
export function getItemStockValueInr(item: InventoryItem): number {
  const stock = Math.max(0, Number(item.currentStock) || 0);
  return roundMoney(stock * getCostPerBaseUnit(item));
}

export function computeTotalStockValueInr(
  inventory: CafeInventoryDoc | null
): number {
  if (!inventory?.items) return 0;
  let total = 0;
  for (const item of Object.values(inventory.items)) {
    total += getItemStockValueInr(item);
  }
  return roundMoney(total);
}

/**
 * Confirmed Product Rule: Weighted-average unit cost recalculation on Stock-In.
 * When `purchaseTotalCostInr > 0` and `addedBaseUnits > 0`, computes:
 *   newCostPerDisplayUnit = ((existingStockValue + purchaseTotalCostInr) / newTotalBaseUnits) * displayMultiplier
 */
export function computeWeightedAvgCostPerDisplayUnit(params: {
  currentStockBase: number;
  currentCostPerDisplayUnit: number;
  addedBaseUnits: number;
  purchaseTotalCostInr: number;
  displayUnit: InventoryDisplayUnit;
}): number {
  const addedBase = Math.max(0, params.addedBaseUnits);
  const purchaseCost = Math.max(0, params.purchaseTotalCostInr);
  if (addedBase <= 0 || purchaseCost <= 0) {
    return roundMoney(Math.max(0, params.currentCostPerDisplayUnit));
  }

  const mult = getUnitToBaseMultiplier(params.displayUnit);
  const existingBase = Math.max(0, params.currentStockBase);
  const existingValue =
    existingBase > 0
      ? (existingBase / mult) * Math.max(0, params.currentCostPerDisplayUnit)
      : 0;

  const newTotalBase = existingBase + addedBase;
  if (newTotalBase <= 0) {
    return roundMoney(Math.max(0, params.currentCostPerDisplayUnit));
  }

  const newTotalDisplayUnits = newTotalBase / mult;
  return roundMoney((existingValue + purchaseCost) / newTotalDisplayUnits);
}

export interface DishCogsSummary {
  costInr: number;
  marginInr: number;
  marginPercent: number;
  hasRecipe: boolean;
  missingIngredientIds: string[];
}

export function computeLinesCostInr(
  lines: RecipeIngredientLine[],
  itemsMap: Record<string, InventoryItem>
): { costInr: number; missingIngredientIds: string[] } {
  let cost = 0;
  const missing: string[] = [];
  for (const line of lines) {
    const ing = itemsMap[line.inventoryItemId];
    if (!ing) {
      missing.push(line.inventoryItemId);
      continue;
    }
    const baseQty = toBaseUnits(Math.max(0, line.qty), line.unit);
    cost += baseQty * getCostPerBaseUnit(ing);
  }
  return { costInr: roundMoney(cost), missingIngredientIds: missing };
}

/**
 * Pure COGS & Gross Margin calculator for any menu item (0 extra Firestore reads).
 */
export function computeDishCogs(
  menuItem: Pick<MenuItem, 'id' | 'price'>,
  inventory: CafeInventoryDoc | null
): DishCogsSummary {
  const sellingPrice = Math.max(0, Number(menuItem.price) || 0);
  if (!inventory?.recipes) {
    return {
      costInr: 0,
      marginInr: sellingPrice,
      marginPercent: 0,
      hasRecipe: false,
      missingIngredientIds: [],
    };
  }

  const recipe = inventory.recipes[menuItem.id];
  if (!recipe) {
    return {
      costInr: 0,
      marginInr: sellingPrice,
      marginPercent: 0,
      hasRecipe: false,
      missingIngredientIds: [],
    };
  }

  let totalCost = 0;
  const missingIngredientIds: string[] = [];
  let hasAnyMapping = false;

  if (recipe.directStockItemId) {
    hasAnyMapping = true;
    const ing = inventory.items[recipe.directStockItemId];
    if (ing) {
      const qtyBase = Math.max(1, Number(recipe.directStockQty) || 1);
      totalCost += qtyBase * getCostPerBaseUnit(ing);
    } else {
      missingIngredientIds.push(recipe.directStockItemId);
    }
  }

  if (Array.isArray(recipe.ingredients) && recipe.ingredients.length > 0) {
    hasAnyMapping = true;
    const res = computeLinesCostInr(recipe.ingredients, inventory.items);
    totalCost += res.costInr;
    missingIngredientIds.push(...res.missingIngredientIds);
  }

  if (!hasAnyMapping) {
    return {
      costInr: 0,
      marginInr: sellingPrice,
      marginPercent: 0,
      hasRecipe: false,
      missingIngredientIds: [],
    };
  }

  const costInr = roundMoney(totalCost);
  const marginInr = roundMoney(sellingPrice - costInr);
  const marginPercent =
    sellingPrice > 0 ? Math.round((marginInr / sellingPrice) * 100) : 0;

  return {
    costInr,
    marginInr,
    marginPercent,
    hasRecipe: true,
    missingIngredientIds,
  };
}

/**
 * Resolves the exact ingredient lines for a single ordered dish (handling variantOverrides
 * matched against selected modifiers, direct 1:1 stock items, or standard BOM ingredients).
 */
export function resolveOrderLineRecipeDeltas(
  line: {
    menu_item_id: string;
    quantity: number;
    modifiers?: SelectedModifier[];
  },
  inventory: CafeInventoryDoc | null
): Record<string, number> {
  const deltas: Record<string, number> = {};
  if (!inventory?.recipes) return deltas;

  const qty = Math.max(0, Number(line.quantity) || 0);
  if (qty <= 0) return deltas;

  const recipe = inventory.recipes[line.menu_item_id];
  if (!recipe) return deltas;

  const addDelta = (inventoryItemId: string, baseUnits: number) => {
    if (!inventory.items[inventoryItemId] || baseUnits <= 0) return;
    deltas[inventoryItemId] =
      Math.round(((deltas[inventoryItemId] || 0) + baseUnits) * 1000) / 1000;
  };

  // Check if any selected modifier matches a configured variantOverride key
  let matchedOverrideLines: RecipeIngredientLine[] | null = null;
  if (recipe.variantOverrides && line.modifiers && line.modifiers.length > 0) {
    const overrideEntries = Object.entries(recipe.variantOverrides);
    for (const mod of line.modifiers) {
      const labelLower = (mod.optionLabel || '').trim().toLowerCase();
      const compositeLower = `${mod.groupName}: ${mod.optionLabel}`
        .trim()
        .toLowerCase();
      const hit = overrideEntries.find(([k, lines]) => {
        if (!Array.isArray(lines) || lines.length === 0) return false;
        const keyLower = k.trim().toLowerCase();
        return keyLower === labelLower || keyLower === compositeLower;
      });
      if (hit) {
        matchedOverrideLines = hit[1];
        break;
      }
    }
  }

  if (matchedOverrideLines) {
    for (const ingLine of matchedOverrideLines) {
      addDelta(
        ingLine.inventoryItemId,
        toBaseUnits(Math.max(0, ingLine.qty) * qty, ingLine.unit)
      );
    }
    return deltas;
  }

  if (recipe.directStockItemId) {
    const perUnitBase = Math.max(1, Number(recipe.directStockQty) || 1);
    addDelta(recipe.directStockItemId, perUnitBase * qty);
  }

  if (Array.isArray(recipe.ingredients)) {
    for (const ingLine of recipe.ingredients) {
      addDelta(
        ingLine.inventoryItemId,
        toBaseUnits(Math.max(0, ingLine.qty) * qty, ingLine.unit)
      );
    }
  }

  return deltas;
}

/**
 * Computes combined ingredient + takeaway packaging deltas (in base units) for a set of KOT items.
 */
export function computeKotInventoryDeltas(
  items: Array<{
    menu_item_id: string;
    quantity: number;
    modifiers?: SelectedModifier[];
  }>,
  orderType: OrderType | undefined,
  inventory: CafeInventoryDoc | null,
  includeTakeawayPackaging = false,
  channel?: OrderChannel
): Record<string, number> {
  const combined: Record<string, number> = {};
  if (!inventory) return combined;

  for (const item of items) {
    const lineDeltas = resolveOrderLineRecipeDeltas(item, inventory);
    for (const [ingId, baseQty] of Object.entries(lineDeltas)) {
      combined[ingId] =
        Math.round(((combined[ingId] || 0) + baseQty) * 1000) / 1000;
    }
  }

  const usesParcelPackaging =
    orderType === 'TAKEAWAY' ||
    channel === 'TAKEAWAY' ||
    channel === 'ONLINE_TAKEAWAY' ||
    channel === 'ZOMATO' ||
    channel === 'SWIGGY';

  if (
    includeTakeawayPackaging &&
    usesParcelPackaging &&
    Array.isArray(inventory.takeawayPackagingRecipe)
  ) {
    for (const pkg of inventory.takeawayPackagingRecipe) {
      if (!inventory.items[pkg.inventoryItemId]) continue;
      const baseQty = toBaseUnits(Math.max(0, pkg.qty), pkg.unit);
      if (baseQty > 0) {
        combined[pkg.inventoryItemId] =
          Math.round(((combined[pkg.inventoryItemId] || 0) + baseQty) * 1000) /
          1000;
      }
    }
  }

  return combined;
}

export function hasDishRecipeMapping(
  menuItemId: string,
  inventory: CafeInventoryDoc | null
): boolean {
  const recipe = inventory?.recipes?.[menuItemId];
  if (!recipe) return false;
  if (recipe.directStockItemId) return true;
  if (Array.isArray(recipe.ingredients) && recipe.ingredients.length > 0) return true;
  if (
    recipe.variantOverrides &&
    Object.values(recipe.variantOverrides).some(
      (arr) => Array.isArray(arr) && arr.length > 0
    )
  ) {
    return true;
  }
  return false;
}

export function mapInventoryCategoryToExpenseCategory(
  category: InventoryCategory
): ExpenseCategory {
  if (category === 'Dairy') return 'Milk & Dairy';
  if (category === 'Packaging') return 'Packaging';
  if (category === 'Other') return 'Other';
  return 'Groceries & Ice';
}

/**
 * Confirmed Product Rule: WhatsApp Restock List calculates suggested reorder quantity
 * up to `2x minParLevel` (i.e., `max(0, 2 * minParLevel - currentStock)`).
 */
export function getSuggestedReorderBaseUnits(item: InventoryItem): number {
  if (item.minParLevel <= 0) return 0;
  return Math.max(0, Math.round((2 * item.minParLevel - item.currentStock) * 1000) / 1000);
}

export function buildWhatsAppRestockListText(
  items: InventoryItem[],
  cafeName: string
): string {
  const lowItems = items
    .filter((i) => getStockHealth(i) !== 'HEALTHY')
    .sort((a, b) => {
      const rank = (x: InventoryItem) => (x.currentStock <= 0 ? 0 : 1);
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
      return a.name.localeCompare(b.name);
    });

  const dateStr = new Date().toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

  if (lowItems.length === 0) {
    return `*${cafeName} — Stock Check (${dateStr})*\nAll tracked ingredients are currently above par level.`;
  }

  const lines = lowItems.map((item, idx) => {
    const statusTag = item.currentStock <= 0 ? '[OUT]' : '[LOW]';
    const currentText = formatStockQty(
      item.currentStock,
      item.displayUnit,
      item.baseUnit
    );
    const reorderBase = getSuggestedReorderBaseUnits(item);
    const reorderText =
      reorderBase > 0
        ? `Order: ${formatStockQty(reorderBase, item.displayUnit, item.baseUnit)}`
        : `Par: ${formatStockQty(item.minParLevel, item.displayUnit, item.baseUnit)}`;
    const supplierSuffix = item.supplierName ? ` (${item.supplierName})` : '';
    return `${idx + 1}. ${statusTag} *${item.name}* — Now: ${currentText} | *${reorderText}*${supplierSuffix}`;
  });

  return [
    `*${cafeName} — Restock Order (${dateStr})*`,
    `Target: Replenish up to 2× Par Level`,
    '',
    ...lines,
  ].join('\n');
}

export function buildWhatsAppRestockUrl(
  items: InventoryItem[],
  cafeName: string,
  targetPhone?: string
): string {
  const text = buildWhatsAppRestockListText(items, cafeName);
  const digits = (targetPhone || '').replace(/\D/g, '');
  const phonePrefix =
    digits.length === 10 ? `91${digits}` : digits.length > 10 ? digits : '';
  return phonePrefix
    ? `https://wa.me/${phonePrefix}?text=${encodeURIComponent(text)}`
    : `https://wa.me/?text=${encodeURIComponent(text)}`;
}

/**
 * Confirmed Product Rule: 1-Click "Load Starter Cafe Ingredients (10 essentials)"
 * seeds 10 realistic Indian cafe essentials AND auto-maps sample recipes to matching
 * starter menu dishes + default Takeaway parcel packaging.
 */
export function buildStarterCafeInventory(
  menuItems: MenuItem[]
): CafeInventoryDoc {
  const now = Date.now();

  const findMenuIds = (matcher: (m: MenuItem) => boolean, max = 6): string[] =>
    menuItems.filter(matcher).slice(0, max).map((m) => m.id);

  const coffeeMenuIds = findMenuIds(
    (m) =>
      m.station === 'BARISTA' &&
      /coffee|frappe|latte|cappuccino|mocha|espresso|cold brew/i.test(
        `${m.name} ${m.category}`
      ),
    8
  );
  const shakeMenuIds = findMenuIds(
    (m) =>
      m.station === 'BARISTA' &&
      /shake|oreo|kitkat|chocolate|vanilla|milk/i.test(`${m.name} ${m.category}`),
    8
  );
  const paneerMenuIds = findMenuIds(
    (m) => /paneer/i.test(m.name),
    8
  );
  const chickenMenuIds = findMenuIds(
    (m) => /chicken/i.test(m.name),
    10
  );
  const biriyaniRiceMenuIds = findMenuIds(
    (m) => /biriyani|biryani|fried rice|rice/i.test(`${m.name} ${m.category}`),
    8
  );
  const burgerSandwichMenuIds = findMenuIds(
    (m) => /burger|sandwich|wrap|shawarma/i.test(`${m.name} ${m.category}`),
    8
  );

  const items: Record<string, InventoryItem> = {
    ing_whole_milk: {
      id: 'ing_whole_milk',
      name: 'Full-Cream Milk',
      category: 'Dairy',
      baseUnit: 'ml',
      displayUnit: 'L',
      currentStock: 12000, // 12 L
      minParLevel: 5000, // 5 L
      costPerDisplayUnit: 68, // ₹68 / L
      supplierName: 'Nandini Dairy Depot',
      supplierPhone: '',
      auto86Enabled: true,
      auto86MenuItemIds: [...new Set([...coffeeMenuIds, ...shakeMenuIds])].slice(0, 6),
      updatedAt: now,
    },
    ing_espresso_beans: {
      id: 'ing_espresso_beans',
      name: 'Roasted Arabica Coffee Beans',
      category: 'Coffee & Tea',
      baseUnit: 'g',
      displayUnit: 'kg',
      currentStock: 2400, // 2.4 kg
      minParLevel: 1000, // 1 kg
      costPerDisplayUnit: 920, // ₹920 / kg
      supplierName: 'Coorg Estate Roasters',
      supplierPhone: '',
      auto86Enabled: true,
      auto86MenuItemIds: coffeeMenuIds.slice(0, 6),
      updatedAt: now,
    },
    ing_paneer: {
      id: 'ing_paneer',
      name: 'Fresh Malai Paneer',
      category: 'Dairy',
      baseUnit: 'g',
      displayUnit: 'kg',
      currentStock: 1800, // 1.8 kg
      minParLevel: 1000, // 1 kg
      costPerDisplayUnit: 380, // ₹380 / kg
      supplierName: 'Nandini Dairy Depot',
      supplierPhone: '',
      auto86Enabled: true,
      auto86MenuItemIds: paneerMenuIds.slice(0, 6),
      updatedAt: now,
    },
    ing_chicken: {
      id: 'ing_chicken',
      name: 'Fresh Boneless Chicken',
      category: 'Meat & Protein',
      baseUnit: 'g',
      displayUnit: 'kg',
      currentStock: 4500, // 4.5 kg
      minParLevel: 2000, // 2 kg
      costPerDisplayUnit: 290, // ₹290 / kg
      supplierName: 'FreshCut Poultry',
      supplierPhone: '',
      auto86Enabled: false,
      auto86MenuItemIds: chickenMenuIds.slice(0, 4),
      updatedAt: now,
    },
    ing_basmati_rice: {
      id: 'ing_basmati_rice',
      name: 'Aged Basmati / Seeraga Rice',
      category: 'Produce & Pantry',
      baseUnit: 'g',
      displayUnit: 'kg',
      currentStock: 8000, // 8 kg
      minParLevel: 3000, // 3 kg
      costPerDisplayUnit: 135, // ₹135 / kg
      supplierName: 'Metro Wholesale Mart',
      supplierPhone: '',
      auto86Enabled: false,
      auto86MenuItemIds: [],
      updatedAt: now,
    },
    ing_bread_buns: {
      id: 'ing_bread_buns',
      name: 'Artisan Burger Buns & Bread',
      category: 'Bakery & Packaged',
      baseUnit: 'pcs',
      displayUnit: 'pcs',
      currentStock: 36,
      minParLevel: 15,
      costPerDisplayUnit: 14, // ₹14 / pcs
      supplierName: 'Local Hearth Bakery',
      supplierPhone: '',
      auto86Enabled: true,
      auto86MenuItemIds: burgerSandwichMenuIds.slice(0, 5),
      updatedAt: now,
    },
    ing_mozzarella: {
      id: 'ing_mozzarella',
      name: 'Mozzarella & Cheddar Cheese',
      category: 'Dairy',
      baseUnit: 'g',
      displayUnit: 'kg',
      currentStock: 900, // 900 g (starts LOW to demo alert!)
      minParLevel: 1000, // 1 kg
      costPerDisplayUnit: 540, // ₹540 / kg
      supplierName: 'Nandini Dairy Depot',
      supplierPhone: '',
      auto86Enabled: false,
      auto86MenuItemIds: [],
      updatedAt: now,
    },
    ing_syrup_choc: {
      id: 'ing_syrup_choc',
      name: 'Hazelnut & Chocolate Syrup',
      category: 'Coffee & Tea',
      baseUnit: 'ml',
      displayUnit: 'L',
      currentStock: 1500, // 1.5 L
      minParLevel: 750, // 750 ml
      costPerDisplayUnit: 420, // ₹420 / L
      supplierName: 'Cafe Barista Supplies',
      supplierPhone: '',
      auto86Enabled: false,
      auto86MenuItemIds: [],
      updatedAt: now,
    },
    ing_oil_spices: {
      id: 'ing_oil_spices',
      name: 'Cooking Oil & House Masala Base',
      category: 'Produce & Pantry',
      baseUnit: 'ml',
      displayUnit: 'L',
      currentStock: 6000, // 6 L
      minParLevel: 2000, // 2 L
      costPerDisplayUnit: 195, // ₹195 / L
      supplierName: 'Metro Wholesale Mart',
      supplierPhone: '',
      auto86Enabled: false,
      auto86MenuItemIds: [],
      updatedAt: now,
    },
    ing_parcel_box: {
      id: 'ing_parcel_box',
      name: 'Kraft Takeaway Container & Bag',
      category: 'Packaging',
      baseUnit: 'pcs',
      displayUnit: 'pcs',
      currentStock: 120,
      minParLevel: 40,
      costPerDisplayUnit: 9, // ₹9 / pcs
      supplierName: 'EcoPack Supplies',
      supplierPhone: '',
      auto86Enabled: false,
      auto86MenuItemIds: [],
      updatedAt: now,
    },
  };

  // Auto-map realistic sample recipes to matching starter menu dishes
  const recipes: Record<string, DishRecipe> = {};

  for (const id of coffeeMenuIds) {
    recipes[id] = {
      ingredients: [
        { inventoryItemId: 'ing_espresso_beans', qty: 18, unit: 'g' },
        { inventoryItemId: 'ing_whole_milk', qty: 180, unit: 'ml' },
        { inventoryItemId: 'ing_syrup_choc', qty: 20, unit: 'ml' },
      ],
    };
  }

  for (const id of shakeMenuIds) {
    if (recipes[id]) continue;
    recipes[id] = {
      ingredients: [
        { inventoryItemId: 'ing_whole_milk', qty: 220, unit: 'ml' },
        { inventoryItemId: 'ing_syrup_choc', qty: 35, unit: 'ml' },
      ],
    };
  }

  for (const id of biriyaniRiceMenuIds) {
    if (recipes[id]) continue;
    const item = menuItems.find((m) => m.id === id);
    const isNonVeg = item?.dietary === 'NON_VEG' || /chicken/i.test(item?.name || '');
    const isPaneer = /paneer/i.test(item?.name || '');
    recipes[id] = {
      ingredients: [
        { inventoryItemId: 'ing_basmati_rice', qty: 160, unit: 'g' },
        ...(isNonVeg
          ? [{ inventoryItemId: 'ing_chicken', qty: 140, unit: 'g' as const }]
          : isPaneer
          ? [{ inventoryItemId: 'ing_paneer', qty: 110, unit: 'g' as const }]
          : []),
        { inventoryItemId: 'ing_oil_spices', qty: 30, unit: 'ml' },
      ],
    };
  }

  for (const id of paneerMenuIds) {
    if (recipes[id]) continue;
    recipes[id] = {
      ingredients: [
        { inventoryItemId: 'ing_paneer', qty: 140, unit: 'g' },
        { inventoryItemId: 'ing_oil_spices', qty: 30, unit: 'ml' },
      ],
    };
  }

  for (const id of chickenMenuIds) {
    if (recipes[id]) continue;
    recipes[id] = {
      ingredients: [
        { inventoryItemId: 'ing_chicken', qty: 160, unit: 'g' },
        { inventoryItemId: 'ing_oil_spices', qty: 35, unit: 'ml' },
      ],
    };
  }

  for (const id of burgerSandwichMenuIds) {
    if (recipes[id]) continue;
    const item = menuItems.find((m) => m.id === id);
    const isNonVeg = item?.dietary === 'NON_VEG' || /chicken/i.test(item?.name || '');
    recipes[id] = {
      ingredients: [
        { inventoryItemId: 'ing_bread_buns', qty: 1, unit: 'pcs' },
        { inventoryItemId: 'ing_mozzarella', qty: 35, unit: 'g' },
        ...(isNonVeg
          ? [{ inventoryItemId: 'ing_chicken', qty: 90, unit: 'g' as const }]
          : [{ inventoryItemId: 'ing_paneer', qty: 75, unit: 'g' as const }]),
      ],
    };
  }

  return {
    items,
    recipes,
    takeawayPackagingRecipe: [
      { inventoryItemId: 'ing_parcel_box', qty: 1, unit: 'pcs' },
    ],
    updatedAt: now,
  };
}

import { CategoryConfig, DietaryTag, MenuItem, Station } from '../types/brewos';
import { triggerCsvDownload } from './analytics';
import { CATEGORY_IMAGE_MAP, MENU_IMAGES } from '../data/seedMenu';

export const SAMPLE_MENU_CSV_HEADERS = [
  'Category',
  'Name',
  'Price',
  'Diet(VEG/NON_VEG/EGG)',
  'Station(KITCHEN/BARISTA)',
  'TaxExempt(YES/NO)',
  'Popular(YES/NO)',
  'Description',
  'AggregatorPrice',
];

export const SAMPLE_MENU_CSV_CONTENT = [
  SAMPLE_MENU_CSV_HEADERS.join(','),
  'Coffee & Espresso,Iced Spanish Latte,195,VEG,BARISTA,NO,YES,"Double espresso poured over chilled condensed milk and ice",235',
  'Coffee & Espresso,Classic Cappuccino,160,VEG,BARISTA,NO,YES,"Velvety microfoam over freshly pulled single-origin espresso",',
  'Sandwiches & Toasts,Avocado Sourdough Toast,260,VEG,KITCHEN,NO,YES,"Smashed avocado, chili flakes, and lemon zest on toasted sourdough",310',
  'Sandwiches & Toasts,Smoked Chicken Croissant,290,NON_VEG,KITCHEN,NO,NO,"Butter croissant filled with herb-roasted chicken and mustard mayo",',
  'Packaged Beverages,Himalayan Mineral Water (500ml),40,VEG,BARISTA,YES,NO,"Sealed MRP packaged drinking water (0% GST)",40',
].join('\r\n');

export function downloadSampleMenuCsv(): void {
  triggerCsvDownload('brewos_sample_menu_template.csv', SAMPLE_MENU_CSV_CONTENT);
}

/**
 * Pure RFC-4180 CSV parser supporting quoted fields, embedded commas, escaped quotes (""),
 * and CRLF/LF line endings. Never executes code or interprets HTML.
 */
export function parseRfc4180Csv(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field);
        field = '';
      } else if (ch === '\r') {
        if (text[i + 1] === '\n') i++;
        row.push(field);
        if (row.some((cell) => cell.trim().length > 0)) {
          rows.push(row);
        }
        row = [];
        field = '';
      } else if (ch === '\n') {
        row.push(field);
        if (row.some((cell) => cell.trim().length > 0)) {
          rows.push(row);
        }
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim().length > 0)) {
      rows.push(row);
    }
  }

  return rows;
}

export interface ParsedMenuCsvRow {
  rowNumber: number;
  category: string;
  name: string;
  price: number;
  aggregatorPrice?: number;
  dietary: DietaryTag;
  station: Station;
  taxExempt: boolean;
  popular: boolean;
  description: string;
  isUpdateMatch: boolean;
}

export interface CsvRowWarning {
  rowNumber: number;
  rawName: string;
  message: string;
}

export type CsvImportMode = 'APPEND' | 'REPLACE';

export interface CsvMenuParsePreview {
  validRows: ParsedMenuCsvRow[];
  warnings: CsvRowWarning[];
  newCategories: string[];
  updateMatchesCount: number;
  newItemsCount: number;
  totalDataRows: number;
}

function normalizeDiet(raw: string): DietaryTag | null {
  const norm = raw.trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (!norm || norm === 'VEG' || norm === 'V' || norm === 'VEGETARIAN') return 'VEG';
  if (norm === 'NON_VEG' || norm === 'NONVEG' || norm === 'NV') return 'NON_VEG';
  if (norm === 'EGG' || norm === 'EGGETARIAN') return 'EGG';
  return null;
}

function normalizeStation(raw: string): Station | null {
  const norm = raw.trim().toUpperCase();
  if (!norm || norm === 'KITCHEN' || norm === 'K') return 'KITCHEN';
  if (norm === 'BARISTA' || norm === 'BAR' || norm === 'CAFE' || norm === 'DRINKS' || norm === 'B') {
    return 'BARISTA';
  }
  return null;
}

function normalizeYesNo(raw: string): boolean {
  const norm = raw.trim().toUpperCase();
  return norm === 'YES' || norm === 'Y' || norm === 'TRUE' || norm === '1';
}

function normalizeMatchKey(category: string, name: string): string {
  return `${category.trim().toLowerCase()}::${name.trim().toLowerCase()}`;
}

export function previewMenuCsvImport(
  csvText: string,
  existingItems: MenuItem[],
  existingCategories: CategoryConfig[]
): CsvMenuParsePreview {
  const rows = parseRfc4180Csv(csvText);
  if (rows.length === 0) {
    return {
      validRows: [],
      warnings: [{ rowNumber: 1, rawName: '', message: 'CSV file is empty.' }],
      newCategories: [],
      updateMatchesCount: 0,
      newItemsCount: 0,
      totalDataRows: 0,
    };
  }

  // Detect header row cleanly & locate optional AggregatorPrice column index
  const firstRowJoined = rows[0].join(' ').toLowerCase();
  const hasHeader =
    firstRowJoined.includes('category') &&
    (firstRowJoined.includes('name') || firstRowJoined.includes('price'));
  const startIdx = hasHeader ? 1 : 0;

  let aggPriceColIdx = 8;
  if (hasHeader) {
    const foundIdx = rows[0].findIndex((h) => {
      const norm = h.toLowerCase().replace(/[^a-z0-9]/g, '');
      return (
        norm === 'aggregatorprice' ||
        norm === 'aggprice' ||
        norm === 'deliveryprice' ||
        norm === 'zomatoswiggyprice'
      );
    });
    aggPriceColIdx = foundIdx >= 0 ? foundIdx : 8;
  }

  const existingCategorySet = new Set(
    [
      ...existingCategories.map((c) => c.name.trim().toLowerCase()),
      ...existingItems.map((m) => m.category.trim().toLowerCase()),
    ].filter(Boolean)
  );
  const existingItemKeySet = new Set(
    existingItems.map((m) => normalizeMatchKey(m.category, m.name))
  );

  const validRows: ParsedMenuCsvRow[] = [];
  const warnings: CsvRowWarning[] = [];
  const newCategoryMap = new Map<string, string>();
  const seenKeysInCsv = new Set<string>();

  for (let i = startIdx; i < rows.length; i++) {
    const cols = rows[i];
    const rowNumber = i + 1;
    const category = (cols[0] || '').trim().slice(0, 60);
    const name = (cols[1] || '').trim().slice(0, 90);
    const priceRaw = (cols[2] || '').replace(/[₹,\s]/g, '').trim();
    const dietRaw = cols[3] || '';
    const stationRaw = cols[4] || '';
    const taxExemptRaw = cols[5] || '';
    const popularRaw = cols[6] || '';
    const description = (cols[7] || '').trim().slice(0, 240);
    const aggPriceRaw = (cols[aggPriceColIdx] || '').replace(/[₹,\s]/g, '').trim();

    if (!category) {
      warnings.push({ rowNumber, rawName: name || '(unnamed)', message: 'Missing Category.' });
      continue;
    }
    if (!name) {
      warnings.push({ rowNumber, rawName: category, message: 'Missing Dish Name.' });
      continue;
    }

    const priceNum = Number(priceRaw);
    if (!priceRaw || !Number.isFinite(priceNum) || priceNum < 0 || priceNum > 100000) {
      warnings.push({
        rowNumber,
        rawName: name,
        message: `Invalid Price "${cols[2] || ''}" (must be a positive number).`,
      });
      continue;
    }

    const dietary = normalizeDiet(dietRaw);
    if (!dietary) {
      warnings.push({
        rowNumber,
        rawName: name,
        message: `Invalid Diet "${dietRaw}" (use VEG, NON_VEG, or EGG).`,
      });
      continue;
    }

    const station = normalizeStation(stationRaw);
    if (!station) {
      warnings.push({
        rowNumber,
        rawName: name,
        message: `Invalid Station "${stationRaw}" (use KITCHEN or BARISTA).`,
      });
      continue;
    }

    const matchKey = normalizeMatchKey(category, name);
    if (seenKeysInCsv.has(matchKey)) {
      warnings.push({
        rowNumber,
        rawName: name,
        message: 'Duplicate dish in the same CSV file (skipped duplicate row).',
      });
      continue;
    }
    seenKeysInCsv.add(matchKey);

    const catKey = category.toLowerCase();
    if (!existingCategorySet.has(catKey) && !newCategoryMap.has(catKey)) {
      newCategoryMap.set(catKey, category);
    }

    const isUpdateMatch = existingItemKeySet.has(matchKey);

    let aggregatorPrice: number | undefined;
    if (aggPriceRaw) {
      const parsedAgg = Number(aggPriceRaw);
      if (Number.isFinite(parsedAgg) && parsedAgg > 0 && parsedAgg <= 100000) {
        aggregatorPrice = Math.round(parsedAgg * 100) / 100;
      }
    }

    validRows.push({
      rowNumber,
      category,
      name,
      price: Math.round(priceNum * 100) / 100,
      ...(aggregatorPrice !== undefined ? { aggregatorPrice } : {}),
      dietary,
      station,
      taxExempt: normalizeYesNo(taxExemptRaw),
      popular: normalizeYesNo(popularRaw),
      description,
      isUpdateMatch,
    });
  }

  const updateMatchesCount = validRows.filter((r) => r.isUpdateMatch).length;
  const newItemsCount = validRows.length - updateMatchesCount;

  return {
    validRows,
    warnings,
    newCategories: Array.from(newCategoryMap.values()),
    updateMatchesCount,
    newItemsCount,
    totalDataRows: Math.max(0, rows.length - startIdx),
  };
}

function defaultImageForCategory(category: string, station: Station): string {
  if (CATEGORY_IMAGE_MAP[category]) return CATEGORY_IMAGE_MAP[category];
  return station === 'BARISTA' ? MENU_IMAGES.FRAPPES_MOCKTAILS : MENU_IMAGES.SHAWARMA_BURGERS;
}

function makeSlugId(category: string, name: string, idx: number): string {
  const slug = `${category}_${name}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 36);
  return `csv_${slug || 'item'}_${Date.now().toString(36)}_${idx}`;
}

/**
 * Merges parsed CSV rows into menuItems & categories cleanly.
 * - APPEND mode: updates existing dish price & details in place when matching (Category + Name);
 *   preserves existing modifiers, imageUrl, upsellIds, and IDs on updated matches.
 * - REPLACE mode: builds a brand-new menuItems & categories list from the CSV rows.
 */
export function buildMergedMenuFromCsv(
  validRows: ParsedMenuCsvRow[],
  mode: CsvImportMode,
  existingItems: MenuItem[],
  existingCategories: CategoryConfig[]
): {
  menuItems: MenuItem[];
  categories: CategoryConfig[];
  addedCount: number;
  updatedCount: number;
} {
  if (mode === 'REPLACE') {
    const newItems: MenuItem[] = validRows.map((row, idx) => ({
      id: makeSlugId(row.category, row.name, idx),
      name: row.name,
      category: row.category,
      menuGroup: 'LATEST',
      price: row.price,
      ...(row.aggregatorPrice !== undefined
        ? { aggregatorPrice: row.aggregatorPrice }
        : {}),
      dietary: row.dietary,
      station: row.station,
      description: row.description,
      imageUrl: defaultImageForCategory(row.category, row.station),
      inStock: true,
      modifierGroups: [],
      popular: row.popular,
      taxExempt: row.taxExempt,
    }));

    const seenCats = new Set<string>();
    const newCats: CategoryConfig[] = [];
    for (const row of validRows) {
      const key = row.category.toLowerCase();
      if (seenCats.has(key)) continue;
      seenCats.add(key);
      newCats.push({
        id: `cat_${row.category.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || newCats.length}`,
        name: row.category,
        bannerUrl: defaultImageForCategory(row.category, row.station),
        sortOrder: newCats.length,
      });
    }

    return {
      menuItems: newItems,
      categories: newCats,
      addedCount: newItems.length,
      updatedCount: 0,
    };
  }

  // APPEND mode: update matching (Category + Name) in place, append new dishes
  const nextItems = existingItems.map((m) => ({ ...m }));
  const indexByKey = new Map<string, number>();
  nextItems.forEach((m, idx) => {
    indexByKey.set(normalizeMatchKey(m.category, m.name), idx);
  });

  const nextCats = existingCategories.map((c) => ({ ...c }));
  const catLowerSet = new Set(nextCats.map((c) => c.name.trim().toLowerCase()));
  let addedCount = 0;
  let updatedCount = 0;

  validRows.forEach((row, idx) => {
    const catKey = row.category.toLowerCase();
    if (!catLowerSet.has(catKey)) {
      catLowerSet.add(catKey);
      nextCats.push({
        id: `cat_${row.category.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}_${Date.now().toString(36)}`,
        name: row.category,
        bannerUrl: defaultImageForCategory(row.category, row.station),
        sortOrder: nextCats.length,
      });
    }

    const matchKey = normalizeMatchKey(row.category, row.name);
    const existingIdx = indexByKey.get(matchKey);
    if (existingIdx !== undefined) {
      const prev = nextItems[existingIdx];
      nextItems[existingIdx] = {
        ...prev,
        price: row.price,
        ...(row.aggregatorPrice !== undefined
          ? { aggregatorPrice: row.aggregatorPrice }
          : {}),
        dietary: row.dietary,
        station: row.station,
        taxExempt: row.taxExempt,
        popular: row.popular,
        description: row.description || prev.description,
      };
      updatedCount += 1;
    } else {
      const created: MenuItem = {
        id: makeSlugId(row.category, row.name, idx),
        name: row.name,
        category: row.category,
        menuGroup: 'LATEST',
        price: row.price,
        ...(row.aggregatorPrice !== undefined
          ? { aggregatorPrice: row.aggregatorPrice }
          : {}),
        dietary: row.dietary,
        station: row.station,
        description: row.description,
        imageUrl: defaultImageForCategory(row.category, row.station),
        inStock: true,
        modifierGroups: [],
        popular: row.popular,
        taxExempt: row.taxExempt,
      };
      indexByKey.set(matchKey, nextItems.length);
      nextItems.push(created);
      addedCount += 1;
    }
  });

  return { menuItems: nextItems, categories: nextCats, addedCount, updatedCount };
}

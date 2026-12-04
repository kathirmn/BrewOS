import { CafeDoc, CategoryConfig, MenuItem } from '../types/brewos';

export const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
export const ALL_DAYS: number[] = [0, 1, 2, 3, 4, 5, 6];

export function slugifyCategoryId(name: string): string {
  const clean = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
  return `cat_${clean || 'custom'}`;
}

/**
 * Parse "HH:MM" (24h) into minutes since midnight (0..1439). Returns null if malformed.
 */
export function parseTimeToMinutes(hhmm: string): number | null {
  if (!hhmm || typeof hhmm !== 'string') return null;
  const parts = hhmm.trim().split(':');
  if (parts.length !== 2) return null;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return null;
  }
  return h * 60 + m;
}

/**
 * Format 24h "HH:MM" into crisp human-readable 12-hour clock, e.g. "08:00" -> "8:00 AM", "18:30" -> "6:30 PM".
 */
export function formatTime12h(hhmm: string): string {
  const mins = parseTimeToMinutes(hhmm);
  if (mins === null) return hhmm;
  const h24 = Math.floor(mins / 60);
  const m = mins % 60;
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

/**
 * Evaluate whether a 24h time window [startTime, endTime) is currently active on `now` (device local clock).
 * Supports both daytime windows (08:00–11:30) and overnight windows (22:00–02:00).
 * For overnight windows after midnight (e.g. 01:00 on Sunday), checks whether the previous day (Saturday) was enabled.
 */
export function isTimeWindowActive(
  now: Date,
  startTime: string,
  endTime: string,
  days?: number[]
): boolean {
  const startMin = parseTimeToMinutes(startTime);
  const endMin = parseTimeToMinutes(endTime);
  if (startMin === null || endMin === null) return true;

  const activeDays = days && days.length > 0 ? days : ALL_DAYS;
  const currentMin = now.getHours() * 60 + now.getMinutes();
  const todayDay = now.getDay(); // 0..6

  if (startMin === endMin) {
    // 24-hour window on active days
    return activeDays.includes(todayDay);
  }

  if (startMin < endMin) {
    // Standard daytime window (e.g. 08:00 -> 11:30)
    if (!activeDays.includes(todayDay)) return false;
    return currentMin >= startMin && currentMin < endMin;
  }

  // Overnight window (e.g. 22:00 -> 02:00)
  if (currentMin >= startMin) {
    // Late evening part belongs to today's day-of-week
    return activeDays.includes(todayDay);
  }
  if (currentMin < endMin) {
    // Post-midnight part belongs to yesterday's day-of-week
    const prevDay = (todayDay + 6) % 7;
    return activeDays.includes(prevDay);
  }
  return false;
}

export function formatDaysSummary(days?: number[]): string {
  if (!days || days.length === 0 || days.length === 7) return 'Daily';
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  if (sorted.length === 5 && sorted.join(',') === '1,2,3,4,5') return 'Mon–Fri';
  if (sorted.length === 2 && sorted.join(',') === '0,6') return 'Sat–Sun';
  return sorted.map((d) => WEEKDAY_SHORT[d]).join(', ');
}

export interface CategoryEvaluation {
  isAvailable: boolean;
  hasSchedule: boolean;
  scheduleWindowText: string;
  isHappyHourActive: boolean;
  hasHappyHour: boolean;
  happyHourDiscountPercent: number;
  happyHourLabel: string;
  happyHourEndsText: string;
  happyHourWindowText: string;
}

export function evaluateCategoryStatus(
  cat: CategoryConfig | undefined,
  now: Date
): CategoryEvaluation {
  const hasSchedule = Boolean(cat?.schedule?.enabled);
  const isAvailable =
    hasSchedule && cat?.schedule
      ? isTimeWindowActive(now, cat.schedule.startTime, cat.schedule.endTime, cat.schedule.days)
      : true;

  const scheduleWindowText =
    hasSchedule && cat?.schedule
      ? `${formatTime12h(cat.schedule.startTime)} – ${formatTime12h(cat.schedule.endTime)}`
      : '';

  const hasHappyHour = Boolean(
    cat?.happyHour?.enabled && (cat.happyHour.discountPercent || 0) > 0
  );
  const isHappyHourActive =
    hasHappyHour && cat?.happyHour
      ? isTimeWindowActive(
          now,
          cat.happyHour.startTime,
          cat.happyHour.endTime,
          cat.happyHour.days
        )
      : false;

  const happyHourDiscountPercent =
    isHappyHourActive && cat?.happyHour
      ? Math.min(90, Math.max(1, Math.round(cat.happyHour.discountPercent)))
      : 0;

  const happyHourLabel = cat?.happyHour?.label?.trim() || 'Happy Hour';
  const happyHourEndsText =
    cat?.happyHour?.endTime ? formatTime12h(cat.happyHour.endTime) : '';
  const happyHourWindowText =
    hasHappyHour && cat?.happyHour
      ? `${formatTime12h(cat.happyHour.startTime)} – ${formatTime12h(cat.happyHour.endTime)}`
      : '';

  return {
    isAvailable,
    hasSchedule,
    scheduleWindowText,
    isHappyHourActive,
    hasHappyHour,
    happyHourDiscountPercent,
    happyHourLabel,
    happyHourEndsText,
    happyHourWindowText,
  };
}

export function applyHappyHourDiscount(price: number, discountPercent: number): number {
  if (discountPercent <= 0) return price;
  return Math.max(1, Math.round(price * (1 - discountPercent / 100)));
}

export interface ItemEffectivePricing {
  originalPrice: number;
  effectivePrice: number;
  isDiscounted: boolean;
  discountPercent: number;
  promoLabel?: string;
  isAvailable: boolean;
  scheduleWindowText: string;
}

export function getEffectiveItemPricing(
  item: MenuItem,
  categoryByName: Map<string, CategoryConfig>,
  now: Date
): ItemEffectivePricing {
  const cat = categoryByName.get(item.category);
  const evalStatus = evaluateCategoryStatus(cat, now);
  const effectivePrice = evalStatus.isHappyHourActive
    ? applyHappyHourDiscount(item.price, evalStatus.happyHourDiscountPercent)
    : item.price;

  return {
    originalPrice: item.price,
    effectivePrice,
    isDiscounted: evalStatus.isHappyHourActive && effectivePrice < item.price,
    discountPercent: evalStatus.happyHourDiscountPercent,
    promoLabel: evalStatus.isHappyHourActive
      ? `${evalStatus.happyHourLabel} (${evalStatus.happyHourDiscountPercent}% OFF)`
      : undefined,
    isAvailable: evalStatus.isAvailable,
    scheduleWindowText: evalStatus.scheduleWindowText,
  };
}

/**
 * Builds an ordered list of CategoryConfig objects from MenuItems (used for initial seeding & auto-migration).
 */
export function buildCategoriesFromMenuItems(
  menuItems: MenuItem[],
  bannerLookup?: Record<string, string>
): CategoryConfig[] {
  const seen = new Set<string>();
  const result: CategoryConfig[] = [];
  for (const item of menuItems) {
    const name = item.category.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    result.push({
      id: slugifyCategoryId(name),
      name,
      bannerUrl: bannerLookup?.[name] || item.imageUrl || undefined,
      sortOrder: result.length,
    });
  }
  return result;
}

/**
 * Returns the canonical sorted CategoryConfig[] for a CafeDoc,
 * auto-migrating any category names referenced in `menuItems` that aren't yet in `cafe.categories`
 * so all existing 25 categories work seamlessly without data loss.
 */
export function getResolvedCategories(
  cafe: CafeDoc | null | undefined,
  bannerLookup?: Record<string, string>
): CategoryConfig[] {
  if (!cafe) return [];
  const existing = Array.isArray(cafe.categories) ? [...cafe.categories] : [];
  existing.sort((a, b) => a.sortOrder - b.sortOrder);

  const existingNames = new Set(existing.map((c) => c.name));
  const merged: CategoryConfig[] = existing.map((c, idx) => ({
    ...c,
    sortOrder: idx,
  }));

  for (const item of cafe.menuItems || []) {
    const name = item.category?.trim();
    if (!name || existingNames.has(name)) continue;
    existingNames.add(name);
    merged.push({
      id: slugifyCategoryId(name),
      name,
      bannerUrl: bannerLookup?.[name] || item.imageUrl || undefined,
      sortOrder: merged.length,
    });
  }

  return merged;
}

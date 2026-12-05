import React, { useState } from 'react';
import {
  Check,
  ChefHat,
  Coffee,
  Flame,
  Minus,
  Plus,
  Star,
  Utensils,
  Zap,
} from 'lucide-react';
import { CartItem, MenuItem, TaxMode } from '../../types/brewos';
import { formatINR } from '../../utils/billing';
import { DietaryMark } from '../shared/DietaryMark';

export interface DishEffectivePricing {
  isAvailable: boolean;
  isDiscounted: boolean;
  originalPrice: number;
  effectivePrice: number;
  discountPercent: number;
  promoLabel?: string;
}

function getCategoryFallbackTint(category: string): {
  bg: string;
  iconColor: string;
  isDrink: boolean;
} {
  const c = category.toLowerCase();
  if (
    c.includes('coffee') ||
    c.includes('tea') ||
    c.includes('brew') ||
    c.includes('shake') ||
    c.includes('juice') ||
    c.includes('mocktail') ||
    c.includes('drink') ||
    c.includes('beverage')
  ) {
    return { bg: 'from-[#F3E6D8] to-[#E9D5BE]', iconColor: 'text-[#9A4D1A]', isDrink: true };
  }
  if (c.includes('biriyani') || c.includes('biryani') || c.includes('tandoori') || c.includes('grill')) {
    return { bg: 'from-[#F8E7DC] to-[#EED1BE]', iconColor: 'text-[#B45309]', isDrink: false };
  }
  if (c.includes('dessert') || c.includes('cake') || c.includes('sweet') || c.includes('bakery')) {
    return { bg: 'from-[#F6E8EC] to-[#ECD5DD]', iconColor: 'text-[#9D174D]', isDrink: false };
  }
  return { bg: 'from-[#F3EFE8] to-[#E8E0D4]', iconColor: 'text-[#6E6359]', isDrink: false };
}

function hasUsableImageUrl(url?: string): boolean {
  const clean = (url || '').trim();
  if (!clean) return false;
  return (
    clean.startsWith('https://') ||
    clean.startsWith('http://') ||
    clean.startsWith('/') ||
    clean.startsWith('data:image/')
  );
}

interface MorphingAddButtonProps {
  item: MenuItem;
  qtyInCart: number;
  hasMods: boolean;
  orderingDisabled: boolean;
  onQuickAdd: (item: MenuItem) => void;
  onDecrement: (item: MenuItem) => void;
  onIncrement: (item: MenuItem) => void;
  floating?: boolean;
  compact?: boolean;
}

function MorphingAddButton({
  item,
  qtyInCart,
  hasMods,
  orderingDisabled,
  onQuickAdd,
  onDecrement,
  onIncrement,
  floating = false,
  compact = false,
}: MorphingAddButtonProps) {
  if (orderingDisabled) {
    if (!item.inStock) {
      return (
        <span className="min-h-[38px] px-3 inline-flex items-center justify-center rounded-xl bg-[#EFECE6] border border-[#E2DACD] text-xs font-semibold text-[#6E6359]">
          Sold Out
        </span>
      );
    }
    return null;
  }

  if (!item.inStock) {
    return (
      <span
        className={`min-h-[40px] ${
          compact ? 'w-[92px]' : 'w-[100px]'
        } inline-flex items-center justify-center rounded-xl bg-[#F3EFE8] border border-[#E2DACD] text-xs font-semibold text-[#6E6359] shadow-2xs`}
      >
        Sold Out
      </span>
    );
  }

  if (qtyInCart === 0) {
    return (
      <button
        type="button"
        onClick={() => onQuickAdd(item)}
        aria-label={`Add ${item.name}`}
        className={`min-h-[44px] ${
          compact ? 'w-[92px]' : 'w-[100px]'
        } flex items-center justify-center group focus-visible:outline-none`}
      >
        <span
          className={`w-full min-h-[40px] rounded-xl bg-white border border-[#E2DACD] group-hover:border-brand-accent text-brand-accent font-extrabold text-[13px] tracking-wider uppercase flex items-center justify-center transition-all duration-150 group-active:scale-95 ${
            floating
              ? 'shadow-[0_4px_12px_rgba(28,22,19,0.14)]'
              : 'shadow-[0_2px_8px_rgba(28,22,19,0.08)]'
          }`}
        >
          ADD
        </span>
      </button>
    );
  }

  return (
    <div
      key={`stepper-${item.id}-${qtyInCart}`}
      className={`brewos-pop min-h-[44px] ${
        compact ? 'w-[92px]' : 'w-[100px]'
      } flex items-center justify-center`}
    >
      <div
        className={`w-full min-h-[40px] rounded-xl bg-brand-accent text-white flex items-center justify-between px-0.5 ${
          floating
            ? 'shadow-[0_4px_14px_rgba(28,22,19,0.2)]'
            : 'shadow-[0_2px_10px_rgba(28,22,19,0.14)]'
        }`}
      >
        <button
          type="button"
          aria-label={`Remove one ${item.name}`}
          onClick={() => onDecrement(item)}
          className="min-w-[32px] min-h-[40px] flex items-center justify-center rounded-l-xl hover:bg-black/10 active:scale-90 transition-transform"
        >
          <Minus className="w-3.5 h-3.5 stroke-[2.75]" />
        </button>
        <span className="font-mono text-[13px] font-bold tabular-nums px-0.5 select-none">
          {qtyInCart}
        </span>
        <button
          type="button"
          aria-label={`Add one more ${item.name}${hasMods ? ' (customise)' : ''}`}
          onClick={() => onIncrement(item)}
          className="min-w-[32px] min-h-[40px] flex items-center justify-center rounded-r-xl hover:bg-black/10 active:scale-90 transition-transform"
        >
          <Plus className="w-3.5 h-3.5 stroke-[2.75]" />
        </button>
      </div>
    </div>
  );
}

// ============================================================================
// 1. Visual Bestsellers Carousel (Swipeable 4:3 Photo Cards)
// ============================================================================

interface SwiggyBestsellersCarouselProps {
  items: MenuItem[];
  getPricing: (item: MenuItem) => DishEffectivePricing;
  getQtyInCart: (itemId: string) => number;
  orderingDisabled: boolean;
  onQuickAdd: (item: MenuItem) => void;
  onDecrement: (item: MenuItem) => void;
  onIncrement: (item: MenuItem) => void;
}

function BestsellerVisualCard({
  item,
  pricing,
  qtyInCart,
  orderingDisabled,
  onQuickAdd,
  onDecrement,
  onIncrement,
}: {
  item: MenuItem;
  pricing: DishEffectivePricing;
  qtyInCart: number;
  orderingDisabled: boolean;
  onQuickAdd: (item: MenuItem) => void;
  onDecrement: (item: MenuItem) => void;
  onIncrement: (item: MenuItem) => void;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const showPhoto = hasUsableImageUrl(item.imageUrl) && !imgFailed;
  const fallback = getCategoryFallbackTint(item.category);
  const hasMods = item.modifierGroups.length > 0;

  return (
    <article className="w-[168px] sm:w-[196px] shrink-0 snap-start bg-white rounded-2xl border border-[#EAE4D9] overflow-hidden flex flex-col shadow-[0_2px_10px_rgba(28,22,19,0.04)] hover:shadow-[0_6px_18px_rgba(28,22,19,0.08)] transition-shadow">
      {/* Top 4:3 Dish Photo or Graceful Category-Matched Tinted Fallback */}
      <div className="relative aspect-[4/3] w-full overflow-hidden bg-[#F3EFE8]">
        {showPhoto ? (
          <img
            src={item.imageUrl}
            alt={item.name}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-cover"
          />
        ) : (
          <div
            className={`w-full h-full bg-gradient-to-br ${fallback.bg} flex flex-col items-center justify-center gap-1.5 px-3 text-center`}
          >
            {fallback.isDrink ? (
              <Coffee className={`w-7 h-7 ${fallback.iconColor} opacity-80`} />
            ) : (
              <Utensils className={`w-7 h-7 ${fallback.iconColor} opacity-80`} />
            )}
            <span className="text-[11px] font-semibold text-[#5B4F45] line-clamp-1">
              {item.category}
            </span>
          </div>
        )}

        {/* Measured top scrim + Bestseller badge & FSSAI indicator */}
        <div className="absolute inset-x-0 top-0 p-2 flex items-center justify-between gap-1.5 bg-gradient-to-b from-black/45 via-black/15 to-transparent">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500 text-white text-[11px] font-bold shadow-xs">
            <Star className="w-2.5 h-2.5 fill-white" />
            <span>Bestseller</span>
          </span>
          <span className="p-0.5 rounded bg-white/95 shadow-xs">
            <DietaryMark dietary={item.dietary} />
          </span>
        </div>

        {pricing.isDiscounted && (
          <span className="absolute bottom-2 left-2 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-[#1C1613]/85 text-amber-200 text-[11px] font-bold">
            <Zap className="w-2.5 h-2.5" />
            {pricing.discountPercent}% OFF
          </span>
        )}
      </div>

      {/* Card Body */}
      <div className="p-3 flex-1 flex flex-col justify-between gap-2.5">
        <h3 className="text-[14px] font-semibold text-[#1C1613] leading-snug line-clamp-2">
          {item.name}
        </h3>

        <div className="flex items-center justify-between gap-1.5 pt-1">
          <div className="flex flex-col leading-tight min-w-0">
            {pricing.isDiscounted ? (
              <>
                <span className="font-mono text-[11px] text-[#8C8277] line-through tabular-nums">
                  {formatINR(pricing.originalPrice)}
                </span>
                <span className="font-mono text-[14px] font-bold text-brand-accent tabular-nums">
                  {formatINR(pricing.effectivePrice)}
                </span>
              </>
            ) : (
              <span className="font-mono text-[14px] font-bold text-[#1C1613] tabular-nums">
                {formatINR(item.price)}
              </span>
            )}
          </div>

          <MorphingAddButton
            item={item}
            qtyInCart={qtyInCart}
            hasMods={hasMods}
            orderingDisabled={orderingDisabled}
            onQuickAdd={onQuickAdd}
            onDecrement={onDecrement}
            onIncrement={onIncrement}
            compact
          />
        </div>
      </div>
    </article>
  );
}

export function SwiggyBestsellersCarousel({
  items,
  getPricing,
  getQtyInCart,
  orderingDisabled,
  onQuickAdd,
  onDecrement,
  onIncrement,
}: SwiggyBestsellersCarouselProps) {
  if (items.length === 0) return null;

  return (
    <section
      aria-label="Bestsellers"
      className="pt-4 pb-5 bg-white border-b-[8px] border-[#EFECE6]"
    >
      <div className="max-w-5xl mx-auto px-4">
        <div className="flex items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-6 h-6 rounded-lg bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center shrink-0">
              <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-500" />
            </span>
            <h2 className="font-display text-lg font-bold text-[#1C1613] tracking-tight truncate">
              Bestsellers
            </h2>
          </div>
          <span className="text-xs font-medium text-[#6E6359] tabular-nums shrink-0">
            {items.length} top picks
          </span>
        </div>

        <div
          className="flex gap-3 overflow-x-auto no-scrollbar pb-1 -mx-4 px-4"
          style={{ scrollSnapType: 'x mandatory' }}
        >
          {items.map((item) => (
            <BestsellerVisualCard
              key={`best-${item.id}`}
              item={item}
              pricing={getPricing(item)}
              qtyInCart={getQtyInCart(item.id)}
              orderingDisabled={orderingDisabled}
              onQuickAdd={onQuickAdd}
              onDecrement={onDecrement}
              onIncrement={onIncrement}
            />
          ))}
        </div>
      </div>
    </section>
  );
}

// ============================================================================
// 2. Swiggy Split Dish Row (Left Metadata + Right Photo w/ Overlapping ADD)
// ============================================================================

interface SwiggyDishRowProps {
  item: MenuItem;
  pricing: DishEffectivePricing;
  taxMode: TaxMode;
  qtyInCart: number;
  orderingDisabled: boolean;
  onQuickAdd: (item: MenuItem) => void;
  onDecrement: (item: MenuItem) => void;
  onIncrement: (item: MenuItem) => void;
}

export function SwiggyDishRow({
  item,
  pricing,
  taxMode,
  qtyInCart,
  orderingDisabled,
  onQuickAdd,
  onDecrement,
  onIncrement,
}: SwiggyDishRowProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const [descExpanded, setDescExpanded] = useState(false);

  const showPhoto = hasUsableImageUrl(item.imageUrl) && !imgFailed;
  const hasMods = item.modifierGroups.length > 0;
  const isBestseller = Boolean(item.popular || item.isFeatured);
  const cleanDescription = (item.description || '').trim();
  const canExpandDesc = cleanDescription.length > 78;

  return (
    <article
      className={`py-4 sm:py-5 flex items-start justify-between gap-3 transition-opacity ${
        !item.inStock ? 'opacity-60' : ''
      }`}
    >
      {/* Left Column: FSSAI Icon + Tags + Title + Price + Expandable Description */}
      <div className="flex-1 min-w-0 pr-2 space-y-1.5">
        {/* Dietary Icon + Inline Tags Row */}
        <div className="flex items-center flex-wrap gap-1.5">
          <DietaryMark dietary={item.dietary} />

          {isBestseller && (
            <span className="inline-flex items-center gap-0.5 text-[12px] font-semibold text-amber-700">
              <Star className="w-3 h-3 fill-amber-500 text-amber-500 shrink-0" />
              <span>Bestseller</span>
            </span>
          )}

          {item.taxExempt && taxMode !== 'NONE' && (
            <span className="inline-flex items-center px-1.5 py-0.5 rounded-md bg-[#F3EFE8] border border-[#E2DACD] text-[11px] font-semibold text-[#5B4F45]">
              0% GST
            </span>
          )}

          {pricing.isDiscounted && (
            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-brand-accent-soft border border-brand-accent-soft text-[11px] font-bold text-brand-accent">
              <Zap className="w-2.5 h-2.5 shrink-0" />
              <span>{pricing.discountPercent}% OFF</span>
            </span>
          )}
        </div>

        {/* Bold Dish Title */}
        <h3 className="text-[15px] font-semibold text-[#1C1613] leading-snug line-clamp-2">
          {item.name}
        </h3>

        {/* Price Row */}
        <div className="flex items-baseline gap-2">
          {pricing.isDiscounted ? (
            <>
              <span className="font-mono text-[13px] text-[#8C8277] line-through tabular-nums">
                {formatINR(pricing.originalPrice)}
              </span>
              <span className="font-mono text-[15px] font-semibold text-brand-accent tabular-nums">
                {formatINR(pricing.effectivePrice)}
              </span>
            </>
          ) : (
            <span className="font-mono text-[15px] font-semibold text-[#1C1613] tabular-nums">
              {formatINR(item.price)}
            </span>
          )}
        </div>

        {/* Muted 2-line Description with tap-to-expand toggle */}
        {cleanDescription && (
          <div className="pt-0.5">
            <p
              className={`text-[13px] text-[#6E6359] leading-relaxed ${
                descExpanded ? '' : 'line-clamp-2'
              }`}
            >
              {cleanDescription}
            </p>
            {canExpandDesc && (
              <button
                type="button"
                onClick={() => setDescExpanded((v) => !v)}
                className="mt-0.5 text-[12px] font-semibold text-[#5B4F45] hover:text-[#1C1613] underline-offset-2 hover:underline"
              >
                {descExpanded ? 'less' : 'more'}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Right Column: Photo w/ Overlapping Elevated ADD Button OR Clean Centered Button */}
      <div
        className={`shrink-0 flex flex-col items-center ${
          showPhoto ? 'w-[116px]' : 'w-[100px] self-center'
        }`}
      >
        {showPhoto ? (
          <>
            <div className="w-[116px] h-[112px] rounded-2xl overflow-hidden bg-[#F3EFE8] shadow-sm border border-[#EAE4D9]/80">
              <img
                src={item.imageUrl}
                alt={item.name}
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={() => setImgFailed(true)}
                className="w-full h-full object-cover"
              />
            </div>
            <div className="-mt-4 relative z-10 flex flex-col items-center">
              <MorphingAddButton
                item={item}
                qtyInCart={qtyInCart}
                hasMods={hasMods}
                orderingDisabled={orderingDisabled}
                onQuickAdd={onQuickAdd}
                onDecrement={onDecrement}
                onIncrement={onIncrement}
                floating
              />
              {!orderingDisabled && item.inStock && hasMods && (
                <span className="text-[11px] font-medium text-[#8C8277] leading-none mt-0.5">
                  Customisable
                </span>
              )}
            </div>
          </>
        ) : (
          <div className="flex flex-col items-center">
            <MorphingAddButton
              item={item}
              qtyInCart={qtyInCart}
              hasMods={hasMods}
              orderingDisabled={orderingDisabled}
              onQuickAdd={onQuickAdd}
              onDecrement={onDecrement}
              onIncrement={onIncrement}
            />
            {!orderingDisabled && item.inStock && hasMods && (
              <span className="text-[11px] font-medium text-[#8C8277] leading-none mt-0.5">
                Customisable
              </span>
            )}
          </div>
        )}
      </div>
    </article>
  );
}

// ============================================================================
// 3. Smooth 3-Step Visual Live Order Progress Rail (Received → Preparing → Ready)
// ============================================================================

interface OrderProgressRailProps {
  /** 0 = Received, 1 = Preparing, 2 = Ready */
  activeStep: 0 | 1 | 2;
  /** Optional custom subtitle for step 0 (e.g. "Awaiting Confirmation") */
  receivedLabel?: string;
}

export function OrderProgressRail({
  activeStep,
  receivedLabel = 'Received',
}: OrderProgressRailProps) {
  const steps = [
    { label: receivedLabel, key: 'received' },
    { label: 'Preparing', key: 'preparing' },
    { label: 'Ready', key: 'ready' },
  ];
  const progressPercent = activeStep === 0 ? 0 : activeStep === 1 ? 50 : 100;
  const isAllReady = activeStep === 2;

  return (
    <div className="py-1" aria-label="Order progress">
      <div className="relative flex items-center justify-between">
        {/* Background Rail */}
        <div
          className="absolute left-4 right-4 top-3.5 h-1 rounded-full bg-[#EAE4D9]"
          aria-hidden="true"
        />
        {/* Active Progress Fill */}
        <div
          className={`absolute left-4 top-3.5 h-1 rounded-full transition-all duration-500 ease-out ${
            isAllReady ? 'bg-[#15803D]' : 'bg-brand-accent'
          }`}
          style={{ width: `calc((100% - 2rem) * ${progressPercent / 100})` }}
          aria-hidden="true"
        />

        {steps.map((step, idx) => {
          const isCompleted = idx < activeStep || (idx === 2 && isAllReady);
          const isCurrent = idx === activeStep && !isAllReady;

          return (
            <div
              key={step.key}
              className={`relative z-10 flex flex-col gap-1.5 ${
                idx === 0
                  ? 'items-start'
                  : idx === 2
                  ? 'items-end'
                  : 'items-center'
              }`}
            >
              <div
                className={`w-7 h-7 rounded-full flex items-center justify-center border-2 transition-colors ${
                  isCompleted
                    ? 'bg-[#15803D] border-[#15803D] text-white'
                    : isCurrent
                    ? 'bg-brand-accent border-brand-accent text-white shadow-[0_0_0_4px_var(--brewos-accent-soft)]'
                    : 'bg-white border-[#D8D0C3] text-[#8C8277]'
                }`}
              >
                {isCompleted ? (
                  <Check className="w-3.5 h-3.5 stroke-[3]" />
                ) : isCurrent ? (
                  idx === 1 ? (
                    <Flame className="w-3.5 h-3.5" />
                  ) : (
                    <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
                  )
                ) : (
                  <span className="font-mono text-[11px] font-bold">{idx + 1}</span>
                )}
              </div>
              <span
                className={`text-[12px] leading-tight whitespace-nowrap ${
                  isCompleted
                    ? 'font-bold text-[#15803D]'
                    : isCurrent
                    ? 'font-bold text-[#1C1613]'
                    : 'font-medium text-[#8C8277]'
                }`}
              >
                {step.label}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ============================================================================
// 4. Cart Drawer "Pairs well with" Thumbnail Mini-Card
// ============================================================================

export function CartUpsellMiniCard({
  item,
  pricing,
  onAdd,
}: {
  item: MenuItem;
  pricing: DishEffectivePricing;
  onAdd: (item: MenuItem) => void;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const showPhoto = hasUsableImageUrl(item.imageUrl) && !imgFailed;
  const fallback = getCategoryFallbackTint(item.category);

  return (
    <div className="w-[152px] shrink-0 snap-start rounded-2xl border border-[#EAE4D9] bg-white overflow-hidden flex flex-col justify-between shadow-2xs">
      <div className="relative h-20 w-full bg-[#F3EFE8] overflow-hidden">
        {showPhoto ? (
          <img
            src={item.imageUrl}
            alt={item.name}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-cover"
          />
        ) : (
          <div
            className={`w-full h-full bg-gradient-to-br ${fallback.bg} flex items-center justify-center`}
          >
            {fallback.isDrink ? (
              <Coffee className={`w-5 h-5 ${fallback.iconColor} opacity-80`} />
            ) : (
              <ChefHat className={`w-5 h-5 ${fallback.iconColor} opacity-80`} />
            )}
          </div>
        )}
        <span className="absolute top-1.5 left-1.5 p-0.5 rounded bg-white/95 shadow-2xs">
          <DietaryMark dietary={item.dietary} />
        </span>
      </div>

      <div className="p-2.5 flex-1 flex flex-col justify-between gap-2">
        <div>
          <p className="text-xs font-semibold text-[#1C1613] leading-snug line-clamp-2">
            {item.name}
          </p>
          <div className="flex items-baseline gap-1 mt-1">
            {pricing.isDiscounted ? (
              <>
                <span className="font-mono text-[11px] text-[#8C8277] line-through tabular-nums">
                  {formatINR(pricing.originalPrice)}
                </span>
                <span className="font-mono text-xs font-bold text-brand-accent tabular-nums">
                  {formatINR(pricing.effectivePrice)}
                </span>
              </>
            ) : (
              <span className="font-mono text-xs font-semibold text-[#1C1613] tabular-nums">
                {formatINR(item.price)}
              </span>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={() => onAdd(item)}
          className="min-h-[36px] w-full rounded-xl border border-brand-accent bg-white hover:bg-brand-accent-soft text-brand-accent text-xs font-bold uppercase tracking-wide active:scale-95 transition-all"
        >
          + Add
        </button>
      </div>
    </div>
  );
}

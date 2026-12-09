import React, { useEffect, useMemo, useState } from 'react';
import { Minus, Plus, X } from 'lucide-react';
import {
  CartItem,
  DietaryTag,
  MenuItem,
  ModifierGroup,
  SelectedModifier,
} from '../../types/brewos';
import { formatINR } from '../../utils/billing';
import { DietaryMark, DishThumbnail } from './DietaryMark';

interface ItemCustomizerSheetProps {
  item: MenuItem;
  effectiveBasePrice?: number;
  promoLabel?: string;
  dark?: boolean;
  onClose: () => void;
  onConfirm: (cartItem: CartItem) => void;
}

export function ItemCustomizerSheet({
  item,
  effectiveBasePrice,
  promoLabel,
  dark = false,
  onClose,
  onConfirm,
}: ItemCustomizerSheetProps) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const [selectedByGroup, setSelectedByGroup] = useState<Record<string, string[]>>(() => {
    const initial: Record<string, string[]> = {};
    for (const group of item.modifierGroups) {
      if (group.required && group.options.length > 0) {
        initial[group.id] = [group.options[0].id];
      } else {
        initial[group.id] = [];
      }
    }
    return initial;
  });

  const [quantity, setQuantity] = useState(1);
  const [note, setNote] = useState('');

  const handleToggleOption = (group: ModifierGroup, optionId: string) => {
    setSelectedByGroup((prev) => {
      const current = prev[group.id] || [];
      if (group.multiSelect) {
        if (current.includes(optionId)) {
          return { ...prev, [group.id]: current.filter((id) => id !== optionId) };
        }
        return { ...prev, [group.id]: [...current, optionId] };
      } else {
        if (current.includes(optionId) && !group.required) {
          return { ...prev, [group.id]: [] };
        }
        return { ...prev, [group.id]: [optionId] };
      }
    });
  };

  const resolvedBasePrice =
    effectiveBasePrice !== undefined ? effectiveBasePrice : item.price;
  const isPromoDiscounted = resolvedBasePrice < item.price;

  const { selectedModifiers, unitPrice, originalUnitPrice, effectiveDietary } =
    useMemo(() => {
      const mods: SelectedModifier[] = [];
      let deltaSum = 0;
      let dietary: DietaryTag = item.dietary;

      for (const group of item.modifierGroups) {
        const pickedIds = selectedByGroup[group.id] || [];
        for (const opt of group.options) {
          if (pickedIds.includes(opt.id)) {
            mods.push({
              groupName: group.name,
              optionLabel: opt.label,
              priceDelta: opt.priceDelta,
            });
            deltaSum += opt.priceDelta;
            if (opt.dietaryOverride) {
              dietary = opt.dietaryOverride;
            }
          }
        }
      }

      return {
        selectedModifiers: mods,
        unitPrice: resolvedBasePrice + deltaSum,
        originalUnitPrice: item.price + deltaSum,
        effectiveDietary: dietary,
      };
    }, [item, resolvedBasePrice, selectedByGroup]);

  const handleAdd = () => {
    const modSignature = selectedModifiers
      .map((m) => `${m.groupName}:${m.optionLabel}`)
      .sort()
      .join('|');
    const cleanNote = note.trim();
    const cartKey = `${item.id}__${modSignature}__${cleanNote}__${unitPrice}`;

    onConfirm({
      cartKey,
      menuItem: item,
      quantity,
      modifiers: selectedModifiers,
      unitPrice,
      ...(isPromoDiscounted
        ? { originalUnitPrice, promoLabel: promoLabel || 'Happy Hour' }
        : {}),
      effectiveDietary,
      note: cleanNote,
    });
    onClose();
  };

  const surfaceBg = dark
    ? 'bg-[#181B20] text-[#F4F5F7] border-[#2B3038]'
    : 'bg-[#FFFFFF] text-[#1C1613] border-[#E7E2D8]';
  const mutedText = dark ? 'text-[#9CA3AF]' : 'text-[#6E6359]';
  const subtleBorder = dark ? 'border-[#2B3038]' : 'border-[#EAE4D9]';

  return (
    <div
      className="brewos-fade-in fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-xs sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Customize ${item.name}`}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`brewos-sheet-up w-full sm:max-w-lg max-h-[88vh] flex flex-col rounded-t-3xl sm:rounded-3xl border shadow-2xl overflow-hidden ${surfaceBg}`}
      >
        {/* Mobile drag affordance */}
        <div className="sm:hidden pt-3 pb-1 flex justify-center">
          <div
            className={`w-10 h-1.5 rounded-full ${
              dark ? 'bg-[#3A414C]' : 'bg-[#D6CFC3]'
            }`}
          />
        </div>

        {/* Header */}
        <div className={`flex items-start gap-3 px-5 py-4 border-b ${subtleBorder}`}>
          <DishThumbnail src={item.imageUrl} alt={item.name} className="w-16 h-14" />
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-1">
              <DietaryMark dietary={effectiveDietary} dark={dark} />
              <span className={`text-xs ${mutedText}`}>
                {item.category} · {item.station === 'BARISTA' ? 'Barista' : 'Kitchen'}
              </span>
            </div>
            <h3 className="text-lg font-bold leading-tight truncate">{item.name}</h3>
            {isPromoDiscounted && (
              <p className="text-xs font-semibold text-[#9A4D1A] dark:text-amber-400 mt-0.5">
                {promoLabel || 'Happy Hour'} ·{' '}
                <span className="line-through opacity-70 font-mono tabular-nums">
                  {formatINR(item.price)}
                </span>{' '}
                <span className="font-mono font-bold tabular-nums">
                  {formatINR(resolvedBasePrice)}
                </span>
              </p>
            )}
            <p className={`text-xs mt-0.5 line-clamp-2 ${mutedText}`}>
              {item.description}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close customization"
            className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors ${
              dark
                ? 'hover:bg-white/10 text-[#9CA3AF]'
                : 'hover:bg-[#F3EFE8] text-[#6E6359]'
            }`}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable options */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {item.modifierGroups.map((group) => {
            const selectedIds = selectedByGroup[group.id] || [];
            return (
              <div key={group.id} className="space-y-2.5">
                <div className="flex items-baseline justify-between">
                  <h4 className="text-sm font-semibold">{group.name}</h4>
                  <span className={`text-xs ${mutedText}`}>
                    {group.required
                      ? 'Required · Pick 1'
                      : group.multiSelect
                      ? 'Optional · Multi-select'
                      : 'Optional'}
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-2">
                  {group.options.map((opt) => {
                    const checked = selectedIds.includes(opt.id);
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => handleToggleOption(group, opt.id)}
                        className={`min-h-[46px] w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl border text-left transition-colors ${
                          checked
                            ? dark
                              ? 'bg-[#EA580C]/15 border-[#EA580C] text-white'
                              : 'bg-[#FAF3EC] border-[#9A4D1A] text-[#1C1613]'
                            : dark
                            ? 'bg-[#121519] border-[#2B3038] text-[#D1D5DB] hover:border-[#4B5563]'
                            : 'bg-[#FBF9F5] border-[#E7E2D8] text-[#1C1613] hover:border-[#CFC7B9]'
                        }`}
                      >
                        <span className="flex items-center gap-2.5">
                          <span
                            className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                              checked
                                ? dark
                                  ? 'border-[#EA580C] bg-[#EA580C]'
                                  : 'border-[#9A4D1A] bg-[#9A4D1A]'
                                : dark
                                ? 'border-[#4B5563]'
                                : 'border-[#BDB4A6]'
                            }`}
                          >
                            {checked && (
                              <span className="w-1.5 h-1.5 rounded-full bg-white" />
                            )}
                          </span>
                          <span className="text-sm font-medium">{opt.label}</span>
                        </span>
                        <span
                          className={`text-xs font-mono tabular-nums ${
                            opt.priceDelta > 0
                              ? dark
                                ? 'text-amber-400 font-semibold'
                                : 'text-[#9A4D1A] font-semibold'
                              : mutedText
                          }`}
                        >
                          {opt.priceDelta > 0 ? `+${formatINR(opt.priceDelta)}` : 'Included'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}

          {/* Cooking Note */}
          <div className="space-y-2">
            <label
              htmlFor="cooking-note-input"
              className="block text-sm font-semibold"
            >
              Cooking / Prep Note{' '}
              <span className={`font-normal text-xs ${mutedText}`}>(Optional)</span>
            </label>
            <input
              id="cooking-note-input"
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={120}
              placeholder="e.g., Less oil, no onion, extra hot..."
              className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border text-sm outline-none transition-colors ${
                dark
                  ? 'bg-[#121519] border-[#2B3038] text-white placeholder-[#6B7280] focus:border-[#EA580C]'
                  : 'bg-[#FBF9F5] border-[#E7E2D8] text-[#1C1613] placeholder-[#9B9084] focus:border-[#9A4D1A]'
              }`}
            />
          </div>
        </div>

        {/* Sticky Footer */}
        <div
          className={`flex items-center gap-3 px-5 py-4 border-t ${subtleBorder}`}
        >
          <div
            className={`flex items-center rounded-xl border ${
              dark ? 'border-[#2B3038] bg-[#121519]' : 'border-[#E7E2D8] bg-[#F7F5F0]'
            }`}
          >
            <button
              type="button"
              onClick={() => setQuantity((q) => Math.max(1, q - 1))}
              aria-label="Decrease quantity"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center"
            >
              <Minus className="w-4 h-4" />
            </button>
            <span className="w-8 text-center font-mono tabular-nums font-semibold text-sm">
              {quantity}
            </span>
            <button
              type="button"
              onClick={() => setQuantity((q) => q + 1)}
              aria-label="Increase quantity"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={handleAdd}
            className={`flex-1 min-h-[48px] px-5 rounded-xl font-bold text-sm flex items-center justify-between transition-transform active:scale-[0.98] ${
              dark
                ? 'bg-[#EA580C] hover:bg-[#C2410C] text-white'
                : 'bg-brand-accent text-white shadow-md'
            }`}
          >
            <span>Add to Cart</span>
            <span className="font-mono tabular-nums">
              {formatINR(unitPrice * quantity)}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}

import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Clock,
  Edit3,
  Plus,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { CafeDoc, CategoryConfig } from '../../types/brewos';
import { updateCafeDoc } from '../../services/db';
import { CATEGORY_IMAGE_MAP, MENU_IMAGES } from '../../data/seedMenu';
import {
  ALL_DAYS,
  evaluateCategoryStatus,
  formatDaysSummary,
  getResolvedCategories,
  slugifyCategoryId,
  WEEKDAY_SHORT,
} from '../../utils/menuSchedule';

const BANNER_PRESETS = [
  { label: 'Biriyani & Tandoori', url: MENU_IMAGES.BIRIYANI_TANDOORI },
  { label: 'Wok & Noodles', url: MENU_IMAGES.WOK_NOODLES },
  { label: 'Shawarma & Burgers', url: MENU_IMAGES.SHAWARMA_BURGERS },
  { label: 'Starters & Grill', url: MENU_IMAGES.STARTERS_CHICKEN },
  { label: 'Coffee & Frappes', url: MENU_IMAGES.FRAPPES_MOCKTAILS },
  { label: 'Juices & Shakes', url: MENU_IMAGES.JUICES_SHAKES },
] as const;

interface CategoryEditorDraft {
  id: string;
  originalName: string | null; // null when creating brand new
  name: string;
  bannerUrl: string;
  sortOrder: number;
  scheduleEnabled: boolean;
  scheduleStart: string;
  scheduleEnd: string;
  scheduleDays: number[];
  happyHourEnabled: boolean;
  happyHourStart: string;
  happyHourEnd: string;
  happyHourDiscount: number;
  happyHourLabel: string;
  happyHourDays: number[];
}

function buildDraftFromCategory(cat: CategoryConfig): CategoryEditorDraft {
  return {
    id: cat.id,
    originalName: cat.name,
    name: cat.name,
    bannerUrl: cat.bannerUrl || '',
    sortOrder: cat.sortOrder,
    scheduleEnabled: Boolean(cat.schedule?.enabled),
    scheduleStart: cat.schedule?.startTime || '08:00',
    scheduleEnd: cat.schedule?.endTime || '11:30',
    scheduleDays:
      cat.schedule?.days && cat.schedule.days.length > 0 ? [...cat.schedule.days] : [...ALL_DAYS],
    happyHourEnabled: Boolean(cat.happyHour?.enabled),
    happyHourStart: cat.happyHour?.startTime || '15:00',
    happyHourEnd: cat.happyHour?.endTime || '18:00',
    happyHourDiscount: cat.happyHour?.discountPercent || 15,
    happyHourLabel: cat.happyHour?.label || 'Happy Hour',
    happyHourDays:
      cat.happyHour?.days && cat.happyHour.days.length > 0
        ? [...cat.happyHour.days]
        : [...ALL_DAYS],
  };
}

export function CategoryManagerPanel({ cafe }: { cafe: CafeDoc }) {
  const [saving, setSaving] = useState(false);
  const [editorDraft, setEditorDraft] = useState<CategoryEditorDraft | null>(null);
  const [editorError, setEditorError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<{
    category: CategoryConfig;
    itemCount: number;
    moveToCategory: string;
  } | null>(null);

  useEffect(() => {
    if (!editorDraft && !deleteTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (deleteTarget) setDeleteTarget(null);
      else if (editorDraft) setEditorDraft(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editorDraft, deleteTarget]);

  const now = new Date();
  const resolvedCategories = useMemo(
    () => getResolvedCategories(cafe, CATEGORY_IMAGE_MAP),
    [cafe]
  );

  const itemCountByCategory = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of cafe.menuItems) {
      counts.set(item.category, (counts.get(item.category) || 0) + 1);
    }
    return counts;
  }, [cafe.menuItems]);

  const openNewDrawer = () => {
    setEditorError('');
    setEditorDraft({
      id: `cat_${Date.now().toString(36)}`,
      originalName: null,
      name: '',
      bannerUrl: '',
      sortOrder: resolvedCategories.length,
      scheduleEnabled: false,
      scheduleStart: '08:00',
      scheduleEnd: '11:30',
      scheduleDays: [...ALL_DAYS],
      happyHourEnabled: false,
      happyHourStart: '15:00',
      happyHourEnd: '18:00',
      happyHourDiscount: 15,
      happyHourLabel: 'Happy Hour',
      happyHourDays: [...ALL_DAYS],
    });
  };

  const openEditDrawer = (cat: CategoryConfig) => {
    setEditorError('');
    setEditorDraft(buildDraftFromCategory(cat));
  };

  const handleMoveCategory = async (index: number, delta: -1 | 1) => {
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= resolvedCategories.length) return;
    setSaving(true);
    try {
      const next = [...resolvedCategories];
      const [moved] = next.splice(index, 1);
      next.splice(targetIdx, 0, moved);
      const reindexed = next.map((c, idx) => ({ ...c, sortOrder: idx }));
      await updateCafeDoc({ categories: reindexed });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveDrawer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editorDraft) return;
    const trimmedName = editorDraft.name.trim();
    if (!trimmedName) {
      setEditorError('Category name is required.');
      return;
    }

    const duplicate = resolvedCategories.find(
      (c) =>
        c.name.toLowerCase() === trimmedName.toLowerCase() &&
        c.name !== editorDraft.originalName
    );
    if (duplicate) {
      setEditorError(`A category named "${duplicate.name}" already exists.`);
      return;
    }

    const nextCategory: CategoryConfig = {
      id: editorDraft.originalName ? editorDraft.id : slugifyCategoryId(trimmedName),
      name: trimmedName,
      ...(editorDraft.bannerUrl.trim() ? { bannerUrl: editorDraft.bannerUrl.trim() } : {}),
      sortOrder: editorDraft.sortOrder,
      schedule: {
        enabled: editorDraft.scheduleEnabled,
        startTime: editorDraft.scheduleStart || '08:00',
        endTime: editorDraft.scheduleEnd || '11:30',
        days:
          editorDraft.scheduleDays.length > 0 ? editorDraft.scheduleDays : [...ALL_DAYS],
      },
      happyHour: {
        enabled: editorDraft.happyHourEnabled,
        startTime: editorDraft.happyHourStart || '15:00',
        endTime: editorDraft.happyHourEnd || '18:00',
        discountPercent: Math.min(90, Math.max(1, Number(editorDraft.happyHourDiscount) || 10)),
        label: editorDraft.happyHourLabel.trim() || 'Happy Hour',
        days:
          editorDraft.happyHourDays.length > 0 ? editorDraft.happyHourDays : [...ALL_DAYS],
      },
    };

    setSaving(true);
    try {
      const isRename =
        editorDraft.originalName !== null && editorDraft.originalName !== trimmedName;

      const nextCategories =
        editorDraft.originalName === null
          ? [...resolvedCategories, nextCategory].map((c, idx) => ({ ...c, sortOrder: idx }))
          : resolvedCategories.map((c) =>
              c.name === editorDraft.originalName ? nextCategory : c
            );

      // If renamed, cascade category name update across all matching menuItems in the SAME single-doc write!
      if (isRename) {
        const nextMenuItems = cafe.menuItems.map((item) =>
          item.category === editorDraft.originalName
            ? {
                ...item,
                category: trimmedName,
                ...(nextCategory.bannerUrl ? { imageUrl: nextCategory.bannerUrl } : {}),
              }
            : item
        );
        await updateCafeDoc({
          categories: nextCategories,
          menuItems: nextMenuItems,
        });
      } else {
        await updateCafeDoc({ categories: nextCategories });
      }
      setEditorDraft(null);
    } finally {
      setSaving(false);
    }
  };

  const openDeleteDialog = (cat: CategoryConfig) => {
    const count = itemCountByCategory.get(cat.name) || 0;
    const otherCategories = resolvedCategories.filter((c) => c.name !== cat.name);
    setDeleteTarget({
      category: cat,
      itemCount: count,
      moveToCategory: otherCategories[0]?.name || '',
    });
  };

  const handleConfirmSafeDelete = async () => {
    if (!deleteTarget) return;
    if (deleteTarget.itemCount > 0 && !deleteTarget.moveToCategory) return;

    setSaving(true);
    try {
      const nextCategories = resolvedCategories
        .filter((c) => c.name !== deleteTarget.category.name)
        .map((c, idx) => ({ ...c, sortOrder: idx }));

      if (deleteTarget.itemCount > 0) {
        const nextMenuItems = cafe.menuItems.map((item) =>
          item.category === deleteTarget.category.name
            ? { ...item, category: deleteTarget.moveToCategory }
            : item
        );
        await updateCafeDoc({
          categories: nextCategories,
          menuItems: nextMenuItems,
        });
      } else {
        await updateCafeDoc({ categories: nextCategories });
      }
      setDeleteTarget(null);
    } finally {
      setSaving(false);
    }
  };

  const toggleDraftDay = (field: 'scheduleDays' | 'happyHourDays', dayIdx: number) => {
    setEditorDraft((prev) => {
      if (!prev) return prev;
      const current = prev[field];
      const exists = current.includes(dayIdx);
      const next = exists
        ? current.length > 1
          ? current.filter((d) => d !== dayIdx)
          : current
        : [...current, dayIdx].sort((a, b) => a - b);
      return { ...prev, [field]: next };
    });
  };

  // Live preview status inside Slide-Over Drawer
  const draftPreviewEval = useMemo(() => {
    if (!editorDraft) return null;
    const mockCat: CategoryConfig = {
      id: editorDraft.id,
      name: editorDraft.name || 'Category',
      sortOrder: editorDraft.sortOrder,
      schedule: {
        enabled: editorDraft.scheduleEnabled,
        startTime: editorDraft.scheduleStart,
        endTime: editorDraft.scheduleEnd,
        days: editorDraft.scheduleDays,
      },
      happyHour: {
        enabled: editorDraft.happyHourEnabled,
        startTime: editorDraft.happyHourStart,
        endTime: editorDraft.happyHourEnd,
        discountPercent: editorDraft.happyHourDiscount,
        label: editorDraft.happyHourLabel,
        days: editorDraft.happyHourDays,
      },
    };
    return evaluateCategoryStatus(mockCat, now);
  }, [editorDraft, now]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-bold text-[#1C1613]">
            Categories, Active Hours &amp; Happy Hour Rules
          </p>
          <p className="text-xs text-[#6E6359]">
            {resolvedCategories.length} categories · Evaluated locally on guest &amp; staff devices (0 extra Firestore reads)
          </p>
        </div>
        <button
          type="button"
          onClick={openNewDrawer}
          className="min-h-[44px] px-4 rounded-xl bg-[#9A4D1A] hover:bg-[#7F3D13] text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap"
        >
          <Plus className="w-4 h-4" />
          <span>Add Category</span>
        </button>
      </div>

      {/* Compact Single-Line Rows (Confirmed Phase 1 Layout) */}
      <div className="bg-white rounded-2xl border border-[#E7E2D8] divide-y divide-[#F0EBE2]">
        {resolvedCategories.map((cat, idx) => {
          const itemCount = itemCountByCategory.get(cat.name) || 0;
          const evalStatus = evaluateCategoryStatus(cat, now);
          const metaParts: string[] = [
            `${itemCount} ${itemCount === 1 ? 'dish' : 'dishes'}`,
          ];
          if (evalStatus.hasSchedule) {
            metaParts.push(
              `Hours: ${evalStatus.scheduleWindowText} (${formatDaysSummary(cat.schedule?.days)})`
            );
          } else {
            metaParts.push('All Day');
          }
          if (evalStatus.hasHappyHour && cat.happyHour) {
            metaParts.push(
              `${cat.happyHour.label || 'Happy Hour'} ${cat.happyHour.discountPercent}% OFF · ${evalStatus.happyHourWindowText}`
            );
          }

          return (
            <div
              key={cat.id + '_' + cat.name}
              className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-[#FAF8F4]"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="font-mono text-xs text-[#8C8277] tabular-nums w-5 text-right shrink-0">
                  {idx + 1}
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-semibold text-[#1C1613] truncate">
                      {cat.name}
                    </p>
                    {evalStatus.isHappyHourActive && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#FEF3C7] text-[#9A4D1A] text-xs font-bold">
                        <Zap className="w-3 h-3" />
                        <span>Live {evalStatus.happyHourDiscountPercent}% OFF</span>
                      </span>
                    )}
                    {!evalStatus.isAvailable && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#F3EFE8] text-[#6E6359] text-xs font-semibold">
                        <Clock className="w-3 h-3" />
                        <span>Outside Hours</span>
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[#6E6359] truncate mt-0.5">
                    {metaParts.join(' · ')}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={saving || idx === 0}
                  onClick={() => void handleMoveCategory(idx, -1)}
                  aria-label={`Move ${cat.name} up`}
                  className="min-h-[44px] min-w-[44px] rounded-xl border border-[#E2DACD] bg-white hover:bg-[#F3EFE8] disabled:opacity-35 flex items-center justify-center text-[#1C1613]"
                >
                  <ArrowUp className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  disabled={saving || idx === resolvedCategories.length - 1}
                  onClick={() => void handleMoveCategory(idx, 1)}
                  aria-label={`Move ${cat.name} down`}
                  className="min-h-[44px] min-w-[44px] rounded-xl border border-[#E2DACD] bg-white hover:bg-[#F3EFE8] disabled:opacity-35 flex items-center justify-center text-[#1C1613]"
                >
                  <ArrowDown className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => openEditDrawer(cat)}
                  aria-label={`Edit ${cat.name}`}
                  className="min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-white hover:bg-[#F3EFE8] text-xs font-semibold text-[#1C1613] inline-flex items-center gap-1.5"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Edit</span>
                </button>
                <button
                  type="button"
                  onClick={() => openDeleteDialog(cat)}
                  aria-label={`Delete ${cat.name}`}
                  className="min-h-[44px] min-w-[44px] rounded-xl border border-rose-200 bg-white hover:bg-rose-50 flex items-center justify-center text-[#B91C1C]"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* ==================================================================== */}
      {/* SLIDE-OVER EDITOR DRAWER (Confirmed Phase 1 UX)                      */}
      {/* ==================================================================== */}
      {editorDraft && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-label={editorDraft.originalName ? `Edit ${editorDraft.originalName}` : 'Add Category'}
        >
          <form
            onSubmit={handleSaveDrawer}
            className="w-full max-w-md h-full bg-white border-l border-[#E7E2D8] shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-[#EAE4D9] flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-[#1C1613]">
                  {editorDraft.originalName ? 'Edit Category & Schedule' : 'Add Category'}
                </h3>
                <p className="text-xs text-[#6E6359]">
                  Saved cleanly in the single cafe catalog document
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditorDraft(null)}
                aria-label="Close drawer"
                className="min-h-[44px] min-w-[44px] rounded-xl hover:bg-[#F3EFE8] flex items-center justify-center text-[#1C1613]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5 text-sm">
              {editorError && (
                <p className="text-xs font-semibold text-[#B91C1C] bg-rose-50 border border-rose-200 rounded-xl px-3.5 py-2.5">
                  {editorError}
                </p>
              )}

              {/* Basic Details */}
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                    Category Name
                  </label>
                  <input
                    type="text"
                    required
                    value={editorDraft.name}
                    onChange={(e) => {
                      setEditorDraft({ ...editorDraft, name: e.target.value });
                      if (editorError) setEditorError('');
                    }}
                    placeholder="e.g., Breakfast Specials"
                    className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] outline-none focus:border-[#9A4D1A]"
                  />
                  {editorDraft.originalName &&
                    editorDraft.name.trim() !== editorDraft.originalName && (
                      <p className="text-xs text-[#9A4D1A] mt-1">
                        Renaming automatically updates all dishes currently in &ldquo;
                        {editorDraft.originalName}&rdquo;.
                      </p>
                    )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                    Banner Image URL (Optional)
                  </label>
                  <input
                    type="text"
                    value={editorDraft.bannerUrl}
                    onChange={(e) =>
                      setEditorDraft({ ...editorDraft, bannerUrl: e.target.value })
                    }
                    placeholder="Optional photo banner URL"
                    className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs outline-none focus:border-[#9A4D1A]"
                  />
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {BANNER_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() =>
                          setEditorDraft({ ...editorDraft, bannerUrl: preset.url })
                        }
                        className={`min-h-[44px] px-3 py-1 rounded-lg text-xs font-medium border transition-colors ${
                          editorDraft.bannerUrl === preset.url
                            ? 'bg-[#1C1613] text-white border-[#1C1613]'
                            : 'bg-[#FAF8F4] text-[#6E6359] border-[#E2DACD] hover:text-[#1C1613]'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Availability Window */}
              <div className="pt-4 border-t border-[#EAE4D9] space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-bold text-[#1C1613]">
                      Availability Window
                    </p>
                    <p className="text-xs text-[#6E6359]">
                      e.g., Breakfast 08:00–11:30 or Late Night 22:00–02:00
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={editorDraft.scheduleEnabled}
                    onClick={() =>
                      setEditorDraft({
                        ...editorDraft,
                        scheduleEnabled: !editorDraft.scheduleEnabled,
                      })
                    }
                    className={`w-12 h-7 rounded-full p-1 transition-colors shrink-0 ${
                      editorDraft.scheduleEnabled ? 'bg-[#9A4D1A]' : 'bg-[#D6CFC3]'
                    }`}
                  >
                    <span
                      className={`block w-5 h-5 rounded-full bg-white transition-transform ${
                        editorDraft.scheduleEnabled ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                {editorDraft.scheduleEnabled && (
                  <div className="space-y-3 pt-1">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                          Start Time (24h)
                        </label>
                        <input
                          type="time"
                          value={editorDraft.scheduleStart}
                          onChange={(e) =>
                            setEditorDraft({
                              ...editorDraft,
                              scheduleStart: e.target.value,
                            })
                          }
                          className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                          End Time (24h)
                        </label>
                        <input
                          type="time"
                          value={editorDraft.scheduleEnd}
                          onChange={(e) =>
                            setEditorDraft({
                              ...editorDraft,
                              scheduleEnd: e.target.value,
                            })
                          }
                          className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-xs"
                        />
                      </div>
                    </div>

                    <div>
                      <p className="text-xs font-semibold text-[#6E6359] mb-1.5">Active Days</p>
                      <div className="grid grid-cols-7 gap-1">
                        {WEEKDAY_SHORT.map((lbl, dIdx) => {
                          const on = editorDraft.scheduleDays.includes(dIdx);
                          return (
                            <button
                              key={lbl}
                              type="button"
                              onClick={() => toggleDraftDay('scheduleDays', dIdx)}
                              className={`min-h-[44px] rounded-lg text-xs font-semibold border transition-colors ${
                                on
                                  ? 'bg-[#1C1613] text-white border-[#1C1613]'
                                  : 'bg-[#FAF8F4] text-[#6E6359] border-[#E2DACD]'
                              }`}
                            >
                              {lbl}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Happy Hour Promo */}
              <div className="pt-4 border-t border-[#EAE4D9] space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-bold text-[#1C1613]">
                      Happy Hour Promo
                    </p>
                    <p className="text-xs text-[#6E6359]">
                      Auto-applies discounted pricing &amp; strikethrough badges during window
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={editorDraft.happyHourEnabled}
                    onClick={() =>
                      setEditorDraft({
                        ...editorDraft,
                        happyHourEnabled: !editorDraft.happyHourEnabled,
                      })
                    }
                    className={`w-12 h-7 rounded-full p-1 transition-colors shrink-0 ${
                      editorDraft.happyHourEnabled ? 'bg-[#9A4D1A]' : 'bg-[#D6CFC3]'
                    }`}
                  >
                    <span
                      className={`block w-5 h-5 rounded-full bg-white transition-transform ${
                        editorDraft.happyHourEnabled ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                {editorDraft.happyHourEnabled && (
                  <div className="space-y-3 pt-1">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                          Promo Label
                        </label>
                        <input
                          type="text"
                          value={editorDraft.happyHourLabel}
                          onChange={(e) =>
                            setEditorDraft({
                              ...editorDraft,
                              happyHourLabel: e.target.value,
                            })
                          }
                          placeholder="Happy Hour"
                          className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                          Discount %
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={90}
                          value={editorDraft.happyHourDiscount}
                          onChange={(e) =>
                            setEditorDraft({
                              ...editorDraft,
                              happyHourDiscount: Math.min(
                                90,
                                Math.max(1, Number(e.target.value) || 0)
                              ),
                            })
                          }
                          className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-sm tabular-nums"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                          Start Time (24h)
                        </label>
                        <input
                          type="time"
                          value={editorDraft.happyHourStart}
                          onChange={(e) =>
                            setEditorDraft({
                              ...editorDraft,
                              happyHourStart: e.target.value,
                            })
                          }
                          className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                          End Time (24h)
                        </label>
                        <input
                          type="time"
                          value={editorDraft.happyHourEnd}
                          onChange={(e) =>
                            setEditorDraft({
                              ...editorDraft,
                              happyHourEnd: e.target.value,
                            })
                          }
                          className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-xs"
                        />
                      </div>
                    </div>

                    <div>
                      <p className="text-xs font-semibold text-[#6E6359] mb-1.5">Promo Days</p>
                      <div className="grid grid-cols-7 gap-1">
                        {WEEKDAY_SHORT.map((lbl, dIdx) => {
                          const on = editorDraft.happyHourDays.includes(dIdx);
                          return (
                            <button
                              key={lbl}
                              type="button"
                              onClick={() => toggleDraftDay('happyHourDays', dIdx)}
                              className={`min-h-[44px] rounded-lg text-xs font-semibold border transition-colors ${
                                on
                                  ? 'bg-[#9A4D1A] text-white border-[#9A4D1A]'
                                  : 'bg-[#FAF8F4] text-[#6E6359] border-[#E2DACD]'
                              }`}
                            >
                              {lbl}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Live Device-Clock Status Preview */}
              {draftPreviewEval && (
                <div className="p-3.5 rounded-xl bg-[#FAF8F4] border border-[#EAE4D9] text-xs space-y-1">
                  <p className="font-semibold text-[#1C1613]">Live Status Right Now</p>
                  <p className="text-[#6E6359]">
                    {draftPreviewEval.isAvailable
                      ? 'Visible & orderable on Customer Menu'
                      : `Hidden in "Scheduled for later" (${draftPreviewEval.scheduleWindowText})`}
                  </p>
                  {draftPreviewEval.isHappyHourActive && (
                    <p className="text-[#9A4D1A] font-semibold">
                      {draftPreviewEval.happyHourLabel}: {draftPreviewEval.happyHourDiscountPercent}%
                      OFF active until {draftPreviewEval.happyHourEndsText}
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="px-5 py-4 border-t border-[#EAE4D9] flex items-center justify-end gap-2.5 bg-[#FAF8F4]">
              <button
                type="button"
                onClick={() => setEditorDraft(null)}
                className="min-h-[44px] px-4 rounded-xl border border-[#D8D0C3] bg-white text-xs font-semibold text-[#1C1613]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="min-h-[44px] px-5 rounded-xl bg-[#1C1613] hover:bg-[#322721] disabled:opacity-50 text-white text-xs font-bold"
              >
                {saving ? 'Saving...' : 'Save Category'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==================================================================== */}
      {/* SAFE DELETE DIALOG (Prevents Orphaned Menu Items)                    */}
      {/* ==================================================================== */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Delete ${deleteTarget.category.name}`}
        >
          <div className="w-full max-w-md bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-[#1C1613]">
                  Remove &ldquo;{deleteTarget.category.name}&rdquo;?
                </h3>
                <p className="text-xs text-[#6E6359] mt-0.5">
                  {deleteTarget.itemCount === 0
                    ? 'This category has 0 dishes and can be removed safely.'
                    : `${deleteTarget.itemCount} ${
                        deleteTarget.itemCount === 1 ? 'dish still belongs' : 'dishes still belong'
                      } to this category. Move them to another category before deleting so no dishes are lost.`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                aria-label="Close delete confirmation"
                className="min-h-[44px] min-w-[44px] rounded-xl hover:bg-[#F3EFE8] flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {deleteTarget.itemCount > 0 && (
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-[#6E6359]">
                  Move {deleteTarget.itemCount} dishes to:
                </label>
                {resolvedCategories.length <= 1 ? (
                  <p className="text-xs text-[#B91C1C]">
                    Add another category first before deleting the last remaining category.
                  </p>
                ) : (
                  <select
                    value={deleteTarget.moveToCategory}
                    onChange={(e) =>
                      setDeleteTarget({
                        ...deleteTarget,
                        moveToCategory: e.target.value,
                      })
                    }
                    className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-sm"
                  >
                    {resolvedCategories
                      .filter((c) => c.name !== deleteTarget.category.name)
                      .map((c) => (
                        <option key={c.id + c.name} value={c.name}>
                          {c.name}
                        </option>
                      ))}
                  </select>
                )}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="min-h-[44px] px-4 rounded-xl border border-[#D8D0C3] bg-white text-xs font-semibold text-[#1C1613]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  saving ||
                  (deleteTarget.itemCount > 0 && !deleteTarget.moveToCategory)
                }
                onClick={() => void handleConfirmSafeDelete()}
                className="min-h-[44px] px-4 rounded-xl bg-[#B91C1C] hover:bg-[#991B1B] disabled:opacity-45 text-white text-xs font-bold"
              >
                {saving
                  ? 'Deleting...'
                  : deleteTarget.itemCount > 0
                  ? 'Move Dishes & Delete'
                  : 'Delete Category'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

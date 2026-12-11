import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRightLeft,
  Ban,
  Bike,
  Bluetooth,
  CheckCircle2,
  GitMerge,
  MessageCircle,
  Printer,
  QrCode,
  Settings,
  X,
} from 'lucide-react';
import {
  AdminRole,
  Bill,
  CafeDoc,
  CanonicalPaymentMethod,
  DiscountType,
  PaymentSplits,
} from '../../types/brewos';
import { usePortalData } from '../../context/PortalDataProvider';
import {
  cancelTakeawayBillAtomic,
  mergeBillsAtomic,
  settleBillAtomic,
  transferBillTableAtomic,
  updateBillDiscount,
  voidBillItemAtomic,
  wasKotInventoryDeductedOnce,
} from '../../services/db';
import { hasDishRecipeMapping } from '../../utils/inventoryMath';
import {
  buildThermalReceiptText,
  buildWhatsAppBillUrl,
  computeAggregatorPayout,
  computeBillTotals,
  formatAggregatorLabel,
  formatBillNumber,
  formatINR,
  formatPrimaryInvoiceNumber,
  getOrderChannel,
  isAggregatorChannel,
  isOnlineTakeawayOrder,
  isTakeawayOrder,
  normalizePaymentMethod,
  roundMoney,
} from '../../utils/billing';
import {
  formatHalfGstRate,
  getInclusiveTaxBannerText,
  resolveBillTaxConfig,
} from '../../utils/taxMath';
import { triggerRawBTPrint } from '../../utils/thermalPrinter';
import { getEffectiveUpiPayeeName, isValidUpiId } from '../../utils/upi';
import { DietaryMark } from '../shared/DietaryMark';
import { ThermalReceiptModal } from '../shared/ThermalReceiptModal';
import { UpiQrCard } from '../shared/UpiQrCard';

interface BillDetailDrawerProps {
  bill: Bill;
  siblingTableBills: Bill[];
  cafe: CafeDoc;
  role: AdminRole;
  onClose: () => void;
  onOpenUpiSettings?: () => void;
}

const PAYMENT_MODES: CanonicalPaymentMethod[] = ['UPI', 'Cash', 'Card', 'Split'];

export function BillDetailDrawer({
  bill,
  siblingTableBills,
  cafe,
  role,
  onClose,
  onOpenUpiSettings,
}: BillDetailDrawerProps) {
  const [discountType, setDiscountType] = useState<DiscountType>(bill.discount_type);
  const [discountValue, setDiscountValue] = useState<number>(bill.discount_value);
  const [paymentMethod, setPaymentMethod] = useState<CanonicalPaymentMethod>(
    normalizePaymentMethod(bill.payment_method) || 'UPI'
  );
  const [splitCashStr, setSplitCashStr] = useState<string>(
    bill.payment_splits?.cash ? String(bill.payment_splits.cash) : ''
  );
  const [splitUpiStr, setSplitUpiStr] = useState<string>(
    bill.payment_splits?.upi ? String(bill.payment_splits.upi) : ''
  );
  const [splitCardStr, setSplitCardStr] = useState<string>(
    bill.payment_splits?.card ? String(bill.payment_splits.card) : ''
  );
  const [busy, setBusy] = useState(false);

  // Merge Bills Modal
  const [showMerge, setShowMerge] = useState(false);
  const [mergeSelectedIds, setMergeSelectedIds] = useState<string[]>([]);

  // Transfer Table Modal
  const [showTransfer, setShowTransfer] = useState(false);
  const [transferTarget, setTransferTarget] = useState(bill.table_id);

  const { cafeInventory } = usePortalData();

  // Void Item Modal
  const [voidTargetUid, setVoidTargetUid] = useState<string | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidStockAction, setVoidStockAction] = useState<'WASTAGE' | 'RETURN_TO_STOCK'>('WASTAGE');
  const [voidHasDeductedRecipe, setVoidHasDeductedRecipe] = useState(false);
  const [checkingVoidStock, setCheckingVoidStock] = useState(false);

  const voidTargetItem = useMemo(
    () => (voidTargetUid ? bill.items.find((i) => i.uid === voidTargetUid) || null : null),
    [bill.items, voidTargetUid]
  );

  useEffect(() => {
    if (!voidTargetItem) {
      setVoidHasDeductedRecipe(false);
      setCheckingVoidStock(false);
      return;
    }
    const mapped = hasDishRecipeMapping(voidTargetItem.menu_item_id, cafeInventory);
    if (!mapped || !voidTargetItem.kot_id) {
      setVoidHasDeductedRecipe(false);
      setCheckingVoidStock(false);
      return;
    }
    let active = true;
    setCheckingVoidStock(true);
    setVoidStockAction('WASTAGE');
    void wasKotInventoryDeductedOnce(voidTargetItem.kot_id)
      .then((deducted) => {
        if (active) setVoidHasDeductedRecipe(deducted);
      })
      .finally(() => {
        if (active) setCheckingVoidStock(false);
      });
    return () => {
      active = false;
    };
  }, [voidTargetItem, cafeInventory]);

  // Cancel / No-Show Takeaway Modal
  const [showCancelTakeaway, setShowCancelTakeaway] = useState(false);
  const [cancelReason, setCancelReason] = useState('Customer No-Show');

  // Thermal Receipt Modal & Quick RawBT Print State
  const [showReceipt, setShowReceipt] = useState(false);
  const [rawBtBusy, setRawBtBusy] = useState(false);
  const [rawBtNotice, setRawBtNotice] = useState<{
    launched: boolean;
    message: string;
  } | null>(null);

  // Escape closes innermost sub-modal or drawer (ThermalReceiptModal handles its own Escape)
  useEffect(() => {
    if (showReceipt) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (voidTargetUid) setVoidTargetUid(null);
      else if (showCancelTakeaway) setShowCancelTakeaway(false);
      else if (showTransfer) setShowTransfer(false);
      else if (showMerge) setShowMerge(false);
      else onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showReceipt, voidTargetUid, showCancelTakeaway, showTransfer, showMerge, onClose]);

  const isCashier = role === 'CASHIER';

  // Clamp Cashier discount strictly to max 10%
  const sanitizedDiscountValue = useMemo(() => {
    if (discountType === 'NONE') return 0;
    if (discountType === 'PERCENT') {
      const cap = isCashier ? 10 : 100;
      return Math.min(cap, Math.max(0, discountValue));
    }
    // For FLAT, if cashier, cap flat discount at 10% of subtotal
    const rawSubtotal = bill.items
      .filter((i) => !i.voided)
      .reduce((s, i) => s + i.unit_price * i.quantity, 0);
    const maxFlat = isCashier ? Math.floor(rawSubtotal * 0.1) : rawSubtotal;
    return Math.min(maxFlat, Math.max(0, discountValue));
  }, [bill.items, discountType, discountValue, isCashier]);

  const parcelCharge = roundMoney(Math.max(0, bill.parcel_charge || 0));
  const orderChannel = getOrderChannel(bill);
  const aggChannel = isAggregatorChannel(orderChannel) ? orderChannel : null;
  const isAgg = Boolean(aggChannel);
  const takeaway = isTakeawayOrder(bill);
  const billTaxConfig = useMemo(
    () =>
      isAgg
        ? { taxMode: 'NONE' as const, gstRatePercent: 0 }
        : resolveBillTaxConfig(bill, cafe.settings),
    [bill, cafe.settings, isAgg]
  );
  const halfGstLabel = formatHalfGstRate(billTaxConfig.gstRatePercent);

  const previewTotals = useMemo(
    () =>
      computeBillTotals(
        bill.items,
        discountType,
        sanitizedDiscountValue,
        parcelCharge,
        billTaxConfig,
        isAgg
      ),
    [bill.items, discountType, sanitizedDiscountValue, parcelCharge, billTaxConfig, isAgg]
  );

  const aggPayout = useMemo(
    () =>
      aggChannel
        ? computeAggregatorPayout(previewTotals.total, aggChannel, cafe.settings)
        : null,
    [aggChannel, previewTotals.total, cafe.settings]
  );

  // Parse Split Payment fields safely
  const parsedSplits = useMemo(() => {
    const parseAmount = (raw: string): { value: number; valid: boolean } => {
      const trimmed = raw.trim();
      if (trimmed === '') return { value: 0, valid: true };
      const num = Number(trimmed);
      if (!Number.isFinite(num) || num < 0) return { value: 0, valid: false };
      return { value: roundMoney(num), valid: true };
    };
    const cash = parseAmount(splitCashStr);
    const upi = parseAmount(splitUpiStr);
    const card = parseAmount(splitCardStr);
    const hasInvalidInput = !cash.valid || !upi.valid || !card.valid;
    const sum = roundMoney(cash.value + upi.value + card.value);
    const remaining = roundMoney(previewTotals.total - sum);
    const isBalanced = Math.abs(remaining) < 0.01;
    const hasPositiveEntry =
      previewTotals.total === 0 ? sum === 0 : sum > 0;
    const isValidToSettle = !hasInvalidInput && isBalanced && hasPositiveEntry;

    return {
      splits: { cash: cash.value, upi: upi.value, card: card.value } as PaymentSplits,
      hasInvalidInput,
      sum,
      remaining,
      isBalanced,
      isValidToSettle,
    };
  }, [splitCashStr, splitUpiStr, splitCardStr, previewTotals.total]);

  const previewBill: Bill = useMemo(
    () => ({
      ...bill,
      discount_type: discountType,
      discount_value: sanitizedDiscountValue,
      ...previewTotals,
      payment_method: aggChannel || paymentMethod,
      payment_splits:
        aggChannel || paymentMethod !== 'Split' ? null : parsedSplits.splits,
      ...(aggPayout
        ? {
            gstPaidByAggregator: true,
            estimatedCommissionInr: aggPayout.estimatedCommissionInr,
            estimatedNetPayoutInr: aggPayout.estimatedNetPayoutInr,
          }
        : {}),
    }),
    [
      bill,
      discountType,
      sanitizedDiscountValue,
      previewTotals,
      aggChannel,
      aggPayout,
      paymentMethod,
      parsedSplits.splits,
    ]
  );

  // Dynamic UPI QR amount: full total in UPI mode, or exact UPI portion in Split mode
  const upiConfigured = isValidUpiId(cafe.settings.upiId);
  const upiPayeeName = getEffectiveUpiPayeeName(cafe.settings);
  const upiQrAmount =
    paymentMethod === 'UPI'
      ? previewTotals.total
      : paymentMethod === 'Split'
      ? parsedSplits.splits.upi
      : 0;
  const shouldShowUpiSection =
    !isAgg &&
    ((paymentMethod === 'UPI' && previewTotals.total > 0) ||
      (paymentMethod === 'Split' && parsedSplits.splits.upi > 0));

  const canSettle =
    !busy && (isAgg || paymentMethod !== 'Split' || parsedSplits.isValidToSettle);

  const fillRemainingFor = (target: 'cash' | 'upi' | 'card') => {
    const otherSum =
      target === 'cash'
        ? parsedSplits.splits.upi + parsedSplits.splits.card
        : target === 'upi'
        ? parsedSplits.splits.cash + parsedSplits.splits.card
        : parsedSplits.splits.cash + parsedSplits.splits.upi;
    const rem = roundMoney(Math.max(0, previewTotals.total - otherSum));
    const formatted = rem > 0 ? String(rem) : '';
    if (target === 'cash') setSplitCashStr(formatted);
    if (target === 'upi') setSplitUpiStr(formatted);
    if (target === 'card') setSplitCardStr(formatted);
  };

  // Group items by KOT batch
  const itemsByKot = useMemo(() => {
    const map = new Map<string, typeof bill.items>();
    for (const item of bill.items) {
      const list = map.get(item.kot_id) || [];
      list.push(item);
      map.set(item.kot_id, list);
    }
    return Array.from(map.entries());
  }, [bill.items]);

  const handleSaveDiscount = async () => {
    setBusy(true);
    try {
      await updateBillDiscount(bill, discountType, sanitizedDiscountValue);
    } finally {
      setBusy(false);
    }
  };

  const handleSettle = async () => {
    if (!canSettle) return;
    setBusy(true);
    try {
      await settleBillAtomic(
        bill,
        aggChannel || paymentMethod,
        discountType,
        sanitizedDiscountValue,
        aggChannel || paymentMethod !== 'Split' ? null : parsedSplits.splits,
        cafe.settings
      );
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const handleMergeConfirm = async () => {
    const selected = siblingTableBills.filter((b) =>
      mergeSelectedIds.includes(b.bill_id)
    );
    if (selected.length === 0) return;
    setBusy(true);
    try {
      await mergeBillsAtomic(bill, selected);
      setShowMerge(false);
      setMergeSelectedIds([]);
    } finally {
      setBusy(false);
    }
  };

  const handleTransferConfirm = async () => {
    if (!transferTarget || transferTarget === bill.table_id) {
      setShowTransfer(false);
      return;
    }
    setBusy(true);
    try {
      await transferBillTableAtomic(bill, transferTarget);
      setShowTransfer(false);
    } finally {
      setBusy(false);
    }
  };

  const handleVoidConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidTargetUid || voidReason.trim().length < 3) return;
    setBusy(true);
    try {
      await voidBillItemAtomic(
        bill,
        voidTargetUid,
        voidReason.trim(),
        role,
        voidHasDeductedRecipe ? voidStockAction : 'NONE'
      );
      setVoidTargetUid(null);
      setVoidReason('');
      setVoidHasDeductedRecipe(false);
    } finally {
      setBusy(false);
    }
  };

  const handleCancelTakeawayConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    const reason = cancelReason.trim();
    if (reason.length < 3) return;
    setBusy(true);
    try {
      await cancelTakeawayBillAtomic(bill, reason, role);
      setShowCancelTakeaway(false);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const otherBillsOnSameTable = siblingTableBills.filter(
    (b) => b.bill_id !== bill.bill_id
  );

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/50"
      role="dialog"
      aria-modal="true"
      aria-label={`Bill Details ${bill.bill_id}`}
    >
      <div className="w-full max-w-xl bg-white h-full flex flex-col border-l border-[#E7E2D8] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#EAE4D9] flex items-start justify-between gap-3 bg-[#FAF8F4]">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              {aggChannel ? (
                <>
                  <span
                    className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-white font-mono text-sm font-bold tracking-tight whitespace-nowrap ${
                      aggChannel === 'ZOMATO' ? 'bg-[#E23744]' : 'bg-[#FC8019]'
                    }`}
                  >
                    <Bike className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {formatAggregatorLabel(
                        aggChannel,
                        bill.aggregatorOrderId,
                        formatBillNumber(bill)
                      )}
                    </span>
                  </span>
                  {bill.riderOtp && (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#1C1613] text-white font-mono text-xs font-bold tabular-nums whitespace-nowrap">
                      Rider OTP: {bill.riderOtp}
                    </span>
                  )}
                </>
              ) : takeaway ? (
                <>
                  {isOnlineTakeawayOrder(bill) && (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-lg bg-[#9A4D1A] text-white text-xs font-bold">
                      ONLINE
                    </span>
                  )}
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-lg bg-[#6D28D9] text-white font-mono text-sm font-bold tracking-tight whitespace-nowrap">
                    {`PARCEL ${bill.token_number || ''}`.trim()}
                  </span>
                </>
              ) : (
                <span className="font-display text-xl font-bold text-[#1C1613]">
                  {bill.table_id}
                </span>
              )}
              <span className="text-xs text-[#6E6359] font-mono tabular-nums whitespace-nowrap">
                · {formatPrimaryInvoiceNumber(bill)}
              </span>
              <span className="text-xs text-[#9A4D1A] font-medium">
                ·{' '}
                {aggChannel === 'ZOMATO'
                  ? 'Zomato Delivery'
                  : aggChannel === 'SWIGGY'
                  ? 'Swiggy Delivery'
                  : bill.source === 'ONLINE_TAKEAWAY'
                  ? `Online Takeaway${bill.pickup_time_label ? ` (${bill.pickup_time_label})` : ''}`
                  : bill.source === 'QR'
                  ? 'QR Order'
                  : bill.source === 'ORDER_PORTAL'
                  ? 'Staff KDS'
                  : 'Counter POS'}
              </span>
            </div>
            <p className="text-sm font-medium text-[#1C1613] mt-0.5">
              {bill.customer_name}
              {bill.customer_phone && (
                <span className="text-xs text-[#6E6359] font-mono ml-2">
                  {bill.customer_phone}
                </span>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close bill drawer"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-[#EAE4D9] text-[#6E6359]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Table, Takeaway & Delivery Operations Bar */}
        <div className="px-5 py-2.5 border-b border-[#EAE4D9] bg-white flex flex-wrap gap-2">
          {!takeaway && !isAgg && (
            <button
              type="button"
              onClick={() => {
                setTransferTarget(bill.table_id);
                setShowTransfer(true);
              }}
              className="min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] hover:bg-[#F3EFE8] text-xs font-semibold text-[#1C1613] flex items-center gap-1.5"
            >
              <ArrowRightLeft className="w-3.5 h-3.5 text-[#9A4D1A]" />
              <span>Transfer Table</span>
            </button>
          )}

          {!isAgg && otherBillsOnSameTable.length > 0 && (
            <button
              type="button"
              onClick={() => setShowMerge(true)}
              className="min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] hover:bg-[#F3EFE8] text-xs font-semibold text-[#1C1613] flex items-center gap-1.5"
            >
              <GitMerge className="w-3.5 h-3.5 text-[#9A4D1A]" />
              <span>Merge Bills ({otherBillsOnSameTable.length} other)</span>
            </button>
          )}

          {(takeaway || isAgg) && (
            <button
              type="button"
              onClick={() => {
                setCancelReason(isAgg ? 'Aggregator Order Cancelled' : 'Customer No-Show');
                setShowCancelTakeaway(true);
              }}
              className="min-h-[44px] px-3 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-xs font-semibold text-[#B91C1C] flex items-center gap-1.5"
            >
              <Ban className="w-3.5 h-3.5" />
              <span>{isAgg ? 'Cancel Delivery Order' : 'Cancel / No-Show'}</span>
            </button>
          )}
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {/* Items Grouped by KOT Batch */}
          <div className="space-y-4">
            {itemsByKot.map(([kotId, kotItems]) => (
              <div
                key={kotId}
                className="rounded-xl border border-[#E7E2D8] overflow-hidden"
              >
                <div className="px-3.5 py-2 bg-[#F7F5F0] border-b border-[#EAE4D9] flex items-center justify-between text-xs">
                  <span className="font-mono font-semibold text-[#1C1613]">
                    Batch {kotId}
                  </span>
                  <span className="text-[#6E6359]">
                    {kotItems[0]?.station === 'BARISTA' ? 'Beverage Bar' : 'Kitchen'}
                  </span>
                </div>

                <div className="divide-y divide-[#F0EBE2] bg-white">
                  {kotItems.map((item) => (
                    <div
                      key={item.uid}
                      className={`px-3.5 py-3 flex items-start justify-between gap-3 ${
                        item.voided ? 'bg-rose-50/50 opacity-70' : ''
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <DietaryMark dietary={item.dietary} />
                          <p
                            className={`text-sm font-semibold ${
                              item.voided
                                ? 'line-through text-[#6E6359]'
                                : 'text-[#1C1613]'
                            }`}
                          >
                            <span className="font-mono tabular-nums mr-1.5">
                              {item.quantity}×
                            </span>
                            {item.name}
                            {item.taxExempt && billTaxConfig.taxMode !== 'NONE' && (
                              <span className="ml-1.5 text-[11px] font-normal text-[#6E6359]">
                                (0% GST)
                              </span>
                            )}
                          </p>
                        </div>
                        {item.modifiers.length > 0 && (
                          <p className="text-xs text-[#6E6359] mt-0.5">
                            {item.modifiers.map((m) => m.optionLabel).join(' · ')}
                          </p>
                        )}
                        {item.note && (
                          <p className="text-xs italic text-[#9A4D1A] mt-0.5">
                            Note: {item.note}
                          </p>
                        )}
                        {item.voided && (
                          <p className="text-xs font-semibold text-[#B91C1C] mt-1">
                            Voided · Reason: {item.void_reason}
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`font-mono text-sm font-semibold tabular-nums ${
                            item.voided ? 'line-through text-[#8C8277]' : 'text-[#1C1613]'
                          }`}
                        >
                          {formatINR(item.unit_price * item.quantity)}
                        </span>
                        {!item.voided && (
                          <button
                            type="button"
                            onClick={() => {
                              setVoidTargetUid(item.uid);
                              setVoidReason('');
                            }}
                            title="Void item (logged to Audit)"
                            aria-label={`Void ${item.name}`}
                            className="min-h-[44px] min-w-[44px] rounded-lg border border-rose-200 text-[#B91C1C] hover:bg-rose-50 flex items-center justify-center"
                          >
                            <Ban className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {/* Discount Controls */}
          <div className="rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-bold text-[#1C1613]">Discount</h4>
              <span className="text-xs text-[#6E6359]">
                {isCashier ? 'Cashier limit: up to 10%' : 'Owner: unlimited'}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  ['NONE', 'No Discount'],
                  ['PERCENT', 'Percent (%)'],
                  ['FLAT', 'Flat (₹)'],
                ] as const
              ).map(([type, label]) => (
                <button
                  key={type}
                  type="button"
                  onClick={() => {
                    setDiscountType(type);
                    if (type === 'NONE') setDiscountValue(0);
                  }}
                  className={`min-h-[44px] rounded-xl text-xs font-semibold border transition-colors ${
                    discountType === type
                      ? 'bg-[#1C1613] border-[#1C1613] text-white'
                      : 'bg-white border-[#E2DACD] text-[#1C1613]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {discountType !== 'NONE' && (
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={0}
                  max={discountType === 'PERCENT' ? (isCashier ? 10 : 100) : undefined}
                  value={discountValue}
                  onChange={(e) => setDiscountValue(Number(e.target.value) || 0)}
                  className="flex-1 min-h-[44px] px-3 rounded-xl bg-white border border-[#E2DACD] font-mono text-sm text-[#1C1613] tabular-nums"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleSaveDiscount}
                  className="min-h-[44px] px-4 rounded-xl bg-[#9A4D1A] disabled:opacity-45 text-white text-xs font-semibold"
                >
                  Apply
                </button>
              </div>
            )}
          </div>

          {/* Payment Method / Prepaid Aggregator Receivable & Tax Totals */}
          <div className="rounded-xl border border-[#E7E2D8] bg-white p-4 space-y-4">
            {aggChannel && aggPayout ? (
              <div className="rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#1C1613] flex items-center gap-1.5">
                    <Bike
                      className={`w-4 h-4 shrink-0 ${
                        aggChannel === 'ZOMATO' ? 'text-[#E23744]' : 'text-[#FC8019]'
                      }`}
                    />
                    <span>Prepaid Aggregator Receivable ({aggChannel})</span>
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-md text-[11px] font-bold text-white whitespace-nowrap ${
                      aggChannel === 'ZOMATO' ? 'bg-[#E23744]' : 'bg-[#FC8019]'
                    }`}
                  >
                    Weekly Payout
                  </span>
                </div>

                <div className="space-y-1 text-xs">
                  <div className="flex justify-between text-[#6E6359]">
                    <span>Gross Order Total</span>
                    <span className="font-mono font-semibold text-[#1C1613] tabular-nums">
                      {formatINR(previewTotals.total)}
                    </span>
                  </div>
                  <div className="flex justify-between text-[#6E6359]">
                    <span>Est. Commission ({aggPayout.commissionPercent}%)</span>
                    <span className="font-mono font-semibold text-[#B91C1C] tabular-nums">
                      -{formatINR(aggPayout.estimatedCommissionInr)}
                    </span>
                  </div>
                  <div className="flex justify-between pt-1.5 border-t border-[#EAE4D9] font-bold text-[#15803D]">
                    <span>Est. Net Bank Payout</span>
                    <span className="font-mono tabular-nums">
                      {formatINR(aggPayout.estimatedNetPayoutInr)}
                    </span>
                  </div>
                </div>

                <p className="text-[11px] text-[#6E6359] leading-relaxed pt-1 border-t border-[#EAE4D9]">
                  GST collected &amp; remitted by {aggChannel === 'ZOMATO' ? 'Zomato' : 'Swiggy'}{' '}
                  u/s 9(5) CGST Act — excluded from Cash Drawer &amp; direct cafe GST liability.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                <h4 className="text-sm font-bold text-[#1C1613]">Payment Mode</h4>
                <div className="grid grid-cols-4 gap-2">
                  {PAYMENT_MODES.map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setPaymentMethod(mode)}
                      className={`min-h-[44px] rounded-xl text-xs font-bold border transition-colors ${
                        paymentMethod === mode
                          ? 'bg-[#9A4D1A] border-[#9A4D1A] text-white'
                          : 'bg-[#FBF9F5] border-[#E2DACD] text-[#1C1613] hover:bg-[#F3EFE8]'
                      }`}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Split Payment Entry Controls */}
            {!isAgg && paymentMethod === 'Split' && (
              <div className="rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#1C1613]">
                    Split Breakdown (Cash + UPI + Card)
                  </span>
                  <span className="font-mono text-xs font-semibold text-[#6E6359] tabular-nums">
                    Target: ₹{previewTotals.total.toFixed(2)}
                  </span>
                </div>

                <div className="space-y-2.5">
                  {(
                    [
                      {
                        key: 'cash' as const,
                        label: 'Cash (₹)',
                        value: splitCashStr,
                        setter: setSplitCashStr,
                      },
                      {
                        key: 'upi' as const,
                        label: 'UPI (₹)',
                        value: splitUpiStr,
                        setter: setSplitUpiStr,
                      },
                      {
                        key: 'card' as const,
                        label: 'Card (₹)',
                        value: splitCardStr,
                        setter: setSplitCardStr,
                      },
                    ] as const
                  ).map((field) => (
                    <div key={field.key} className="flex items-center gap-2">
                      <label className="w-20 shrink-0 text-xs font-semibold text-[#1C1613]">
                        {field.label}
                      </label>
                      <input
                        type="number"
                        inputMode="decimal"
                        min={0}
                        step="0.01"
                        placeholder="0.00"
                        value={field.value}
                        onChange={(e) => field.setter(e.target.value)}
                        className="flex-1 min-w-0 min-h-[44px] px-3 rounded-xl bg-white border border-[#E2DACD] font-mono text-sm text-[#1C1613] tabular-nums outline-none focus:border-[#9A4D1A]"
                      />
                      <button
                        type="button"
                        onClick={() => fillRemainingFor(field.key)}
                        className="min-h-[44px] px-2.5 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-xs font-semibold text-[#1C1613] whitespace-nowrap shrink-0"
                      >
                        Fill Remaining
                      </button>
                    </div>
                  ))}
                </div>

                {/* Live Remaining Balance Status */}
                <div
                  className={`rounded-xl px-3 py-2.5 border flex items-center justify-between gap-2 text-xs font-semibold ${
                    parsedSplits.hasInvalidInput
                      ? 'bg-rose-50 border-rose-200 text-[#B91C1C]'
                      : parsedSplits.isBalanced
                      ? 'bg-emerald-50 border-emerald-200 text-[#15803D]'
                      : parsedSplits.remaining > 0
                      ? 'bg-amber-50 border-amber-200 text-[#B45309]'
                      : 'bg-rose-50 border-rose-200 text-[#B91C1C]'
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    {parsedSplits.isValidToSettle ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                    ) : (
                      <AlertCircle className="w-4 h-4 shrink-0" />
                    )}
                    <span>
                      {parsedSplits.hasInvalidInput
                        ? 'Enter valid non-negative amounts'
                        : parsedSplits.isBalanced
                        ? '₹0.00 remaining — Ready to settle'
                        : parsedSplits.remaining > 0
                        ? `₹${parsedSplits.remaining.toFixed(2)} short`
                        : `₹${Math.abs(parsedSplits.remaining).toFixed(2)} over`}
                    </span>
                  </span>
                  <span className="font-mono tabular-nums shrink-0">
                    Entered: ₹{parsedSplits.sum.toFixed(2)}
                  </span>
                </div>
              </div>
            )}

            {/* Dynamic UPI Payment QR (0% Gateway Fee) */}
            {shouldShowUpiSection &&
              (upiConfigured ? (
                <UpiQrCard
                  upiId={cafe.settings.upiId!}
                  payeeName={upiPayeeName}
                  amount={upiQrAmount}
                  billId={formatBillNumber(bill)}
                  heading={
                    paymentMethod === 'Split'
                      ? 'Scan to Pay UPI Split via UPI'
                      : 'Scan to Pay via UPI'
                  }
                  compact
                />
              ) : (
                <div className="rounded-xl border border-dashed border-[#D8D0C3] bg-[#FAF8F4] px-3.5 py-3 flex items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <QrCode className="w-4 h-4 text-[#9A4D1A] shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[#1C1613]">
                        Merchant UPI ID not configured
                      </p>
                      <p className="text-xs text-[#6E6359]">
                        Add your UPI ID in Settings to display an instant dynamic payment QR here.
                      </p>
                    </div>
                  </div>
                  {onOpenUpiSettings && (
                    <button
                      type="button"
                      onClick={onOpenUpiSettings}
                      className="min-h-[44px] px-3 rounded-lg bg-[#1C1613] text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      <Settings className="w-3.5 h-3.5" />
                      <span>Configure</span>
                    </button>
                  )}
                </div>
              ))}

            <div className="pt-3 border-t border-[#EAE4D9] space-y-1.5 text-xs text-[#6E6359]">
              <div className="flex justify-between">
                <span>Subtotal</span>
                <span className="font-mono tabular-nums text-[#1C1613]">
                  {formatINR(previewTotals.subtotal)}
                </span>
              </div>
              {previewTotals.parcel_charge > 0 && (
                <div className="flex justify-between">
                  <span>Parcel Packaging Charge</span>
                  <span className="font-mono tabular-nums text-[#1C1613]">
                    {formatINR(previewTotals.parcel_charge)}
                  </span>
                </div>
              )}
              {previewTotals.discount_amount > 0 && (
                <div className="flex justify-between text-[#15803D] font-medium">
                  <span>Discount</span>
                  <span className="font-mono tabular-nums">
                    -{formatINR(previewTotals.discount_amount)}
                  </span>
                </div>
              )}
              {billTaxConfig.taxMode === 'INCLUSIVE' && (
                <div className="flex justify-between">
                  <span>Taxable Value</span>
                  <span className="font-mono tabular-nums">
                    {formatINR(previewTotals.taxable_value)}
                  </span>
                </div>
              )}
              {billTaxConfig.taxMode !== 'NONE' && (
                <>
                  <div className="flex justify-between">
                    <span>CGST ({halfGstLabel})</span>
                    <span className="font-mono tabular-nums">
                      {formatINR(previewTotals.cgst_amount)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>SGST ({halfGstLabel})</span>
                    <span className="font-mono tabular-nums">
                      {formatINR(previewTotals.sgst_amount)}
                    </span>
                  </div>
                </>
              )}
              {billTaxConfig.taxMode === 'INCLUSIVE' && (
                <p className="text-[11px] text-[#6E6359] pt-0.5">
                  {getInclusiveTaxBannerText(billTaxConfig)}
                </p>
              )}
              <div className="flex justify-between text-lg font-bold text-[#1C1613] pt-2 border-t border-[#EAE4D9]">
                <span>Grand Total</span>
                <span className="font-mono tabular-nums">
                  {formatINR(previewTotals.total)}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Sticky Settlement & Print Footer */}
        <div className="p-4 border-t border-[#EAE4D9] bg-[#FAF8F4] space-y-2.5">
          {rawBtNotice && (
            <div
              role="status"
              className={`rounded-xl border px-3 py-2 text-xs flex items-start justify-between gap-2 ${
                rawBtNotice.launched
                  ? 'bg-[#ECFDF5] border-emerald-200 text-[#14532D]'
                  : 'bg-[#FFFBEB] border-amber-200 text-[#92400E]'
              }`}
            >
              <div className="space-y-1">
                <p className="font-medium leading-snug">{rawBtNotice.message}</p>
                {!rawBtNotice.launched && (
                  <button
                    type="button"
                    onClick={() => {
                      setRawBtNotice(null);
                      setShowReceipt(true);
                    }}
                    className="font-bold text-[#9A4D1A] underline underline-offset-2"
                  >
                    Open Direct Bluetooth / COM Print →
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setRawBtNotice(null)}
                aria-label="Dismiss print status"
                className="p-0.5 rounded hover:bg-black/5 shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className={`grid gap-2 ${isAgg ? 'grid-cols-2' : 'grid-cols-3'}`}>
            <button
              type="button"
              onClick={() => setShowReceipt(true)}
              className="min-h-[44px] px-2 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-xs font-semibold text-[#1C1613] flex items-center justify-center gap-1.5"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print</span>
            </button>

            <button
              type="button"
              disabled={rawBtBusy}
              onClick={() => {
                if (rawBtBusy) return;
                setRawBtBusy(true);
                setRawBtNotice(null);
                const text = buildThermalReceiptText(previewBill, cafe.settings);
                void triggerRawBTPrint(text)
                  .then((res) => {
                    setRawBtNotice({
                      launched: res.launched,
                      message: res.message,
                    });
                  })
                  .finally(() => setRawBtBusy(false));
              }}
              className="min-h-[44px] px-2 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] disabled:opacity-50 text-xs font-semibold text-[#1C1613] flex items-center justify-center gap-1.5"
            >
              <Bluetooth className="w-3.5 h-3.5 text-[#9A4D1A]" />
              <span>{rawBtBusy ? 'Sending...' : 'RawBT'}</span>
            </button>

            {!isAgg && (
              <a
                href={buildWhatsAppBillUrl(previewBill, cafe.settings)}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[44px] px-2 rounded-xl border border-[#15803D] bg-white hover:bg-emerald-50 text-xs font-semibold text-[#15803D] flex items-center justify-center gap-1.5"
              >
                <MessageCircle className="w-3.5 h-3.5" />
                <span>WhatsApp</span>
              </a>
            )}
          </div>

          <button
            type="button"
            disabled={!canSettle}
            onClick={handleSettle}
            className="w-full min-h-[50px] px-5 rounded-xl bg-[#15803D] hover:bg-[#166534] disabled:opacity-45 disabled:cursor-not-allowed text-white font-bold text-sm flex items-center justify-between transition-transform active:scale-[0.99]"
          >
            <span className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4" />
              <span>
                {busy
                  ? 'Settling Bill...'
                  : aggChannel
                  ? `Handed to Rider & Close (${aggChannel})`
                  : `Mark as Paid (${paymentMethod}) & Archive`}
              </span>
            </span>
            <span className="font-mono tabular-nums">
              {formatINR(previewTotals.total)}
            </span>
          </button>
        </div>
      </div>

      {/* Merge Bills Sub-Modal */}
      {showMerge && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4">
          <div className="w-full max-w-md bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-4">
            <h4 className="text-base font-bold text-[#1C1613]">
              Merge Bills on {bill.table_id}
            </h4>
            <p className="text-xs text-[#6E6359]">
              Select other open bills on {bill.table_id} to combine into{' '}
              <span className="font-mono font-semibold text-[#1C1613] tabular-nums whitespace-nowrap">
                {formatBillNumber(bill)}
              </span>.
            </p>
            <div className="space-y-2">
              {otherBillsOnSameTable.map((ob) => {
                const checked = mergeSelectedIds.includes(ob.bill_id);
                return (
                  <button
                    key={ob.bill_id}
                    type="button"
                    onClick={() =>
                      setMergeSelectedIds((prev) =>
                        checked
                          ? prev.filter((id) => id !== ob.bill_id)
                          : [...prev, ob.bill_id]
                      )
                    }
                    className={`w-full min-h-[48px] px-3.5 py-2.5 rounded-xl border flex items-center justify-between text-left ${
                      checked
                        ? 'bg-[#FAF3EC] border-[#9A4D1A]'
                        : 'bg-[#FBF9F5] border-[#E7E2D8]'
                    }`}
                  >
                    <div>
                      <p className="text-sm font-semibold text-[#1C1613]">
                        {ob.customer_name}
                      </p>
                      <p className="text-xs text-[#6E6359] font-mono tabular-nums whitespace-nowrap">
                        {formatBillNumber(ob)}
                      </p>
                    </div>
                    <span className="font-mono text-sm font-bold tabular-nums">
                      {formatINR(ob.total)}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setShowMerge(false)}
                className="min-h-[44px] rounded-xl border border-[#D8D0C3] text-sm font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={mergeSelectedIds.length === 0 || busy}
                onClick={handleMergeConfirm}
                className="min-h-[44px] rounded-xl bg-[#1C1613] disabled:opacity-40 text-white text-sm font-semibold"
              >
                Merge Selected
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Transfer Table Sub-Modal */}
      {showTransfer && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4">
          <div className="w-full max-w-md bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-4">
            <h4 className="text-base font-bold text-[#1C1613]">Transfer Table</h4>
            <p className="text-xs text-[#6E6359]">
              Moves this bill and updates all active kitchen &amp; bar KOT tickets atomically.
            </p>
            <div className="grid grid-cols-4 gap-2">
              {[...cafe.tables.map((t) => t.id), 'Takeaway'].map((tId) => (
                <button
                  key={tId}
                  type="button"
                  onClick={() => setTransferTarget(tId)}
                  className={`min-h-[44px] rounded-xl border text-xs font-bold ${
                    transferTarget === tId
                      ? 'bg-[#9A4D1A] border-[#9A4D1A] text-white'
                      : 'bg-[#FBF9F5] border-[#E2DACD] text-[#1C1613]'
                  }`}
                >
                  {tId}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setShowTransfer(false)}
                className="min-h-[44px] rounded-xl border border-[#D8D0C3] text-sm font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleTransferConfirm}
                className="min-h-[44px] rounded-xl bg-[#1C1613] text-white text-sm font-semibold"
              >
                Confirm Transfer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Void Item Mandatory Reason Sub-Modal */}
      {voidTargetUid && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4">
          <form
            onSubmit={handleVoidConfirm}
            className="w-full max-w-md bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-4"
          >
            <div>
              <h4 className="text-base font-bold text-[#B91C1C]">Void Line Item</h4>
              <p className="text-xs text-[#6E6359] mt-0.5">
                Every void is permanently recorded in the Owner Audit Log.
              </p>
            </div>
            <input
              type="text"
              required
              minLength={3}
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
              placeholder="Enter mandatory void reason (e.g., Wrong entry, guest cancelled)..."
              className="w-full min-h-[46px] px-3.5 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-sm outline-none focus:border-[#B91C1C]"
            />

            {checkingVoidStock && (
              <p className="text-xs text-[#6E6359]">Checking linked recipe stock status...</p>
            )}

            {!checkingVoidStock && voidHasDeductedRecipe && (
              <div className="rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] p-3 space-y-2">
                <p className="text-xs font-bold text-[#1C1613]">
                  Inventory Stock Handling (Recipe already deducted)
                </p>
                <div className="grid grid-cols-1 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setVoidStockAction('WASTAGE')}
                    className={`min-h-[44px] px-3 py-2 rounded-xl border text-left text-xs font-semibold transition-colors ${
                      voidStockAction === 'WASTAGE'
                        ? 'bg-[#FFF7ED] border-[#9A4D1A] text-[#9A4D1A]'
                        : 'bg-white border-[#E2DACD] text-[#1C1613]'
                    }`}
                  >
                    <span className="block font-bold">
                      Log as Wastage (Already Prepared)
                    </span>
                    <span className="block text-[11px] font-normal text-[#6E6359]">
                      Stock stays deducted and wastage is recorded in Stock History.
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setVoidStockAction('RETURN_TO_STOCK')}
                    className={`min-h-[44px] px-3 py-2 rounded-xl border text-left text-xs font-semibold transition-colors ${
                      voidStockAction === 'RETURN_TO_STOCK'
                        ? 'bg-[#ECFDF5] border-[#15803D] text-[#15803D]'
                        : 'bg-white border-[#E2DACD] text-[#1C1613]'
                    }`}
                  >
                    <span className="block font-bold">
                      Return to Stock (Cancelled Before Cooking)
                    </span>
                    <span className="block text-[11px] font-normal text-[#6E6359]">
                      Adds recipe ingredients back into current stock levels.
                    </span>
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setVoidTargetUid(null)}
                className="min-h-[44px] rounded-xl border border-[#D8D0C3] text-sm font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={voidReason.trim().length < 3 || busy || checkingVoidStock}
                className="min-h-[44px] rounded-xl bg-[#B91C1C] hover:bg-[#991B1B] disabled:opacity-40 text-white text-sm font-semibold"
              >
                Confirm Void
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Cancel / No-Show Takeaway Sub-Modal */}
      {showCancelTakeaway && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4">
          <form
            onSubmit={handleCancelTakeawayConfirm}
            className="w-full max-w-md bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-4"
          >
            <div>
              <h4 className="text-base font-bold text-[#B91C1C]">
                Cancel Takeaway / Mark No-Show
              </h4>
              <p className="text-xs text-[#6E6359] mt-0.5">
                Marks this takeaway as Cancelled, clears active KDS tickets, and logs to the Owner Audit Trail without inflating revenue.
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {['Customer No-Show', 'Guest Cancelled', 'Out of Stock'].map(
                (preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setCancelReason(preset)}
                    className={`min-h-[40px] px-3 rounded-xl border text-xs font-semibold ${
                      cancelReason === preset
                        ? 'bg-[#B91C1C] border-[#B91C1C] text-white'
                        : 'bg-[#FAF8F4] border-[#E2DACD] text-[#1C1613]'
                    }`}
                  >
                    {preset}
                  </button>
                )
              )}
            </div>
            <input
              type="text"
              required
              minLength={3}
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Cancellation reason..."
              className="w-full min-h-[46px] px-3.5 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-sm outline-none focus:border-[#B91C1C]"
            />
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setShowCancelTakeaway(false)}
                className="min-h-[44px] rounded-xl border border-[#D8D0C3] text-sm font-semibold"
              >
                Keep Open
              </button>
              <button
                type="submit"
                disabled={cancelReason.trim().length < 3 || busy}
                className="min-h-[44px] rounded-xl bg-[#B91C1C] hover:bg-[#991B1B] disabled:opacity-40 text-white text-sm font-semibold"
              >
                Confirm Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {showReceipt && (
        <ThermalReceiptModal
          bill={previewBill}
          settings={cafe.settings}
          onClose={() => setShowReceipt(false)}
        />
      )}
    </div>
  );
}

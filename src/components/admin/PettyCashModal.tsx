import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Lock,
  Plus,
  RefreshCw,
  Trash2,
  Wallet,
  X,
} from 'lucide-react';
import {
  AdminRole,
  ExpenseCategory,
  ExpenseDoc,
  ExpensePaymentMode,
} from '../../types/brewos';
import {
  deleteExpenseAtomic,
  fetchExpensesByDateOnce,
  logExpenseAtomic,
} from '../../services/db';
import { formatINR, getLocalDateKey, roundMoney } from '../../utils/billing';

const EXPENSE_CATEGORIES: ExpenseCategory[] = [
  'Milk & Dairy',
  'Groceries & Ice',
  'Packaging',
  'Staff Advance',
  'Utilities',
  'Other',
];

interface PettyCashModalProps {
  actorRole: AdminRole;
  initialDateKey?: string;
  onClose: () => void;
  onChanged?: () => void;
}

export function PettyCashModal({
  actorRole,
  initialDateKey,
  onClose,
  onChanged,
}: PettyCashModalProps) {
  const dateKey = initialDateKey || getLocalDateKey();
  const isOwner = actorRole === 'OWNER';

  const [category, setCategory] = useState<ExpenseCategory>('Milk & Dairy');
  const [amountStr, setAmountStr] = useState('');
  const [paymentMode, setPaymentMode] = useState<ExpensePaymentMode>('Cash');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');

  const [expenses, setExpenses] = useState<ExpenseDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadExpenses = useCallback(async () => {
    setLoading(true);
    try {
      const list = await fetchExpensesByDateOnce(dateKey);
      setExpenses(list);
    } catch {
      setError('Could not load expenses. Please try Refresh.');
    } finally {
      setLoading(false);
    }
  }, [dateKey]);

  useEffect(() => {
    void loadExpenses();
  }, [loadExpenses]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const totals = useMemo(() => {
    let cash = 0;
    let upi = 0;
    for (const exp of expenses) {
      if (exp.payment_mode === 'Cash') cash += exp.amount;
      else upi += exp.amount;
    }
    cash = roundMoney(cash);
    upi = roundMoney(upi);
    return { cash, upi, total: roundMoney(cash + upi) };
  }, [expenses]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const amt = Number(amountStr);
    if (!Number.isFinite(amt) || amt <= 0) {
      setError('Enter a valid amount greater than ₹0.');
      return;
    }

    setSubmitting(true);
    try {
      await logExpenseAtomic({
        date: dateKey,
        category,
        amount: roundMoney(amt),
        payment_mode: paymentMode,
        note: note.trim(),
        recorded_by: actorRole === 'OWNER' ? 'Owner' : 'Cashier',
      });
      setAmountStr('');
      setNote('');
      setToast(`Logged ${formatINR(roundMoney(amt))} (${category})`);
      window.setTimeout(() => setToast(''), 2500);
      await loadExpenses();
      onChanged?.();
    } catch {
      setError('Could not save expense. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (expense: ExpenseDoc) => {
    if (!isOwner || deletingId) return;
    setDeletingId(expense.id);
    setError('');
    try {
      await deleteExpenseAtomic(expense);
      await loadExpenses();
      onChanged?.();
    } catch {
      setError('Could not delete expense entry.');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[65] flex items-center justify-center bg-black/55 p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Petty Cash and Daily Expenses"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl bg-white rounded-2xl border border-[#E7E2D8] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#EAE4D9] bg-[#FAF8F4] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-brand-accent-soft text-brand-accent flex items-center justify-center shrink-0">
              <Wallet className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-[#1C1613] truncate">
                Petty Cash &amp; Daily Expenses
              </h2>
              <p className="text-xs text-[#6E6359] font-mono tabular-nums">
                {dateKey === getLocalDateKey() ? `Today · ${dateKey}` : dateKey}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close petty cash modal"
            className="min-h-[44px] min-w-[44px] rounded-xl hover:bg-[#EAE4D9] flex items-center justify-center text-[#6E6359]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 bg-[#F7F5F0]">
          {/* Fast 5-Second Entry Form */}
          <form
            onSubmit={handleSubmit}
            className="bg-white rounded-2xl border border-[#E7E2D8] p-4 space-y-4"
          >
            <div className="space-y-2">
              <label className="block text-xs font-bold text-[#1C1613]">
                Expense Category
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {EXPENSE_CATEGORIES.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategory(cat)}
                    className={`min-h-[44px] px-3 rounded-xl border text-xs font-semibold transition-colors ${
                      category === cat
                        ? 'bg-[#1C1613] border-[#1C1613] text-white'
                        : 'bg-[#FBF9F5] border-[#E2DACD] text-[#1C1613] hover:bg-[#F3EFE8]'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="petty-amount"
                  className="block text-xs font-bold text-[#1C1613] mb-1"
                >
                  Amount (₹)
                </label>
                <input
                  id="petty-amount"
                  type="number"
                  inputMode="decimal"
                  min={1}
                  step="0.01"
                  required
                  value={amountStr}
                  onChange={(e) => {
                    setAmountStr(e.target.value);
                    setError('');
                  }}
                  placeholder="e.g. 640"
                  className="w-full min-h-[46px] px-3.5 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] focus:bg-white focus:border-brand-accent font-mono text-base font-bold text-[#1C1613] tabular-nums outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-[#1C1613] mb-1">
                  Paid From
                </label>
                <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#F3EFE8] border border-[#E7E2D8]">
                  <button
                    type="button"
                    onClick={() => setPaymentMode('Cash')}
                    className={`min-h-[38px] rounded-lg text-xs font-bold transition-colors ${
                      paymentMode === 'Cash'
                        ? 'bg-white text-[#1C1613] shadow-xs'
                        : 'text-[#6E6359]'
                    }`}
                  >
                    Cash Drawer
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentMode('UPI')}
                    className={`min-h-[38px] rounded-lg text-xs font-bold transition-colors ${
                      paymentMode === 'UPI'
                        ? 'bg-white text-[#1C1613] shadow-xs'
                        : 'text-[#6E6359]'
                    }`}
                  >
                    UPI / Online
                  </button>
                </div>
              </div>
            </div>

            <div>
              <label
                htmlFor="petty-note"
                className="block text-xs font-bold text-[#1C1613] mb-1"
              >
                Short Note (optional)
              </label>
              <input
                id="petty-note"
                type="text"
                maxLength={120}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="e.g. 10L Amul Gold milk, 5kg ice cubes..."
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] focus:bg-white focus:border-brand-accent text-sm text-[#1C1613] outline-none"
              />
            </div>

            {error && (
              <p className="text-xs font-semibold text-[#B91C1C] bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
                {error}
              </p>
            )}

            {toast && (
              <p className="text-xs font-semibold text-[#15803D] bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{toast}</span>
              </p>
            )}

            <button
              type="submit"
              disabled={submitting || !amountStr.trim()}
              className="w-full min-h-[48px] rounded-xl bg-brand-accent disabled:opacity-45 text-white text-sm font-bold flex items-center justify-center gap-2 transition-transform active:scale-[0.99]"
            >
              <Plus className="w-4 h-4" />
              <span>{submitting ? 'Logging Expense...' : 'Log Expense'}</span>
            </button>
          </form>

          {/* Logged Expenses List */}
          <section className="bg-white rounded-2xl border border-[#E7E2D8] overflow-hidden">
            <div className="px-4 py-3 border-b border-[#EAE4D9] bg-[#FAF8F4] flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-[#1C1613]">
                  Logged Entries ({expenses.length})
                </h3>
                <p className="text-xs text-[#6E6359]">
                  Cash drawer entries automatically deduct from Z-Report net cash.
                </p>
              </div>
              <button
                type="button"
                disabled={loading}
                onClick={() => void loadExpenses()}
                aria-label="Refresh expenses"
                className="min-h-[44px] min-w-[44px] rounded-xl border border-[#E2DACD] bg-white hover:bg-[#F3EFE8] flex items-center justify-center text-[#1C1613]"
              >
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>

            {/* Totals Summary Strip */}
            <div className="grid grid-cols-3 divide-x divide-[#EAE4D9] border-b border-[#EAE4D9] text-center py-2.5 bg-white">
              <div className="px-2">
                <span className="block text-[11px] font-medium text-[#6E6359]">
                  Cash Drawer
                </span>
                <span className="font-mono text-sm font-bold text-[#B91C1C] tabular-nums">
                  {formatINR(totals.cash)}
                </span>
              </div>
              <div className="px-2">
                <span className="block text-[11px] font-medium text-[#6E6359]">
                  UPI / Online
                </span>
                <span className="font-mono text-sm font-bold text-[#1C1613] tabular-nums">
                  {formatINR(totals.upi)}
                </span>
              </div>
              <div className="px-2">
                <span className="block text-[11px] font-medium text-[#6E6359]">
                  Total Outflow
                </span>
                <span className="font-mono text-sm font-bold text-[#1C1613] tabular-nums">
                  {formatINR(totals.total)}
                </span>
              </div>
            </div>

            {!isOwner && expenses.length > 0 && (
              <div className="px-4 py-2 bg-[#FAF8F4] border-b border-[#EAE4D9] flex items-center gap-1.5 text-[11px] text-[#6E6359]">
                <Lock className="w-3.5 h-3.5 shrink-0" />
                <span>Only the Owner can delete logged expense entries.</span>
              </div>
            )}

            <div className="divide-y divide-[#F0EBE2]">
              {loading ? (
                <div className="p-6 text-center text-xs text-[#6E6359]">
                  Loading expenses...
                </div>
              ) : expenses.length === 0 ? (
                <div className="p-6 text-center text-xs text-[#6E6359]">
                  No petty cash expenses logged for this day yet.
                </div>
              ) : (
                expenses.map((exp) => (
                  <div
                    key={exp.id}
                    className="px-4 py-3 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-bold text-[#1C1613]">
                          {exp.category}
                        </span>
                        <span
                          className={`text-[11px] font-semibold px-2 py-0.5 rounded-md whitespace-nowrap ${
                            exp.payment_mode === 'Cash'
                              ? 'bg-amber-50 border border-amber-200 text-[#92400E]'
                              : 'bg-[#F3EFE8] border border-[#E2DACD] text-[#6E6359]'
                          }`}
                        >
                          {exp.payment_mode === 'Cash' ? 'Cash Drawer' : 'UPI'}
                        </span>
                      </div>
                      {exp.note && (
                        <p className="text-xs text-[#6E6359] mt-0.5 truncate">
                          {exp.note}
                        </p>
                      )}
                      <p className="text-[11px] text-[#8C8277] font-mono tabular-nums mt-0.5">
                        {new Date(exp.created_at).toLocaleTimeString('en-IN', {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}{' '}
                        · Logged by {exp.recorded_by}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono text-sm font-bold text-[#1C1613] tabular-nums">
                        {formatINR(exp.amount)}
                      </span>
                      {isOwner && (
                        <button
                          type="button"
                          disabled={deletingId === exp.id}
                          onClick={() => void handleDelete(exp)}
                          aria-label={`Delete expense ${exp.category}`}
                          title="Delete expense (Owner only)"
                          className="min-h-[44px] min-w-[44px] rounded-xl border border-rose-200 text-[#B91C1C] hover:bg-rose-50 disabled:opacity-40 flex items-center justify-center"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

import React, { useCallback, useEffect, useState } from 'react';
import { Delete, Lock, ShieldCheck, X } from 'lucide-react';
import { BrewOSWatermark } from '../BrewOSWatermark';

export interface PinGateModalProps {
  variant?: 'screen' | 'modal';
  theme?: 'light' | 'dark';
  title: string;
  subtitle?: string;
  cafeName?: string;
  defaultRemember?: boolean;
  showRemember?: boolean;
  rememberLabel?: string;
  submitLabel?: string;
  headerSlot?: React.ReactNode;
  onVerify: (pin: string, remember: boolean) => Promise<string | null>;
  onCancel?: () => void;
}

const KEYPAD_ROWS: Array<Array<'clear' | 'back' | string>> = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
  ['clear', '0', 'back'],
];

export function PinGateModal({
  variant = 'screen',
  theme = 'light',
  title,
  subtitle,
  cafeName,
  defaultRemember = true,
  showRemember = true,
  rememberLabel = 'Remember this device',
  submitLabel = 'Unlock',
  headerSlot,
  onVerify,
  onCancel,
}: PinGateModalProps) {
  const [pin, setPin] = useState('');
  const [remember, setRemember] = useState(defaultRemember);
  const [error, setError] = useState('');
  const [verifying, setVerifying] = useState(false);

  const isDark = theme === 'dark';

  const handleDigit = useCallback((digit: string) => {
    setError('');
    setPin((prev) => (prev.length < 6 ? prev + digit : prev));
  }, []);

  const handleBackspace = useCallback(() => {
    setError('');
    setPin((prev) => prev.slice(0, -1));
  }, []);

  const handleClear = useCallback(() => {
    setError('');
    setPin('');
  }, []);

  const handleSubmit = useCallback(async () => {
    if (verifying) return;
    if (pin.length < 4 || pin.length > 6) {
      setError('Enter a 4 to 6 digit numeric PIN.');
      return;
    }
    setVerifying(true);
    setError('');
    try {
      const errMsg = await onVerify(pin, showRemember ? remember : false);
      if (errMsg) {
        setError(errMsg);
        setPin('');
      }
    } catch {
      setError('Unable to verify PIN right now. Please try again.');
      setPin('');
    } finally {
      setVerifying(false);
    }
  }, [onVerify, pin, remember, showRemember, verifying]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }

      if (e.key >= '0' && e.key <= '9') {
        e.preventDefault();
        handleDigit(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        handleBackspace();
      } else if (e.key === 'Enter') {
        if (pin.length >= 4 && pin.length <= 6) {
          e.preventDefault();
          void handleSubmit();
        }
      } else if (e.key === 'Escape' && onCancel) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleDigit, handleBackspace, handleSubmit, onCancel, pin.length]);

  const cardSurface = isDark
    ? 'bg-[#171A21] border-[#272C36] text-[#F4F5F7]'
    : 'bg-white border-[#E7E2D8] text-[#1C1613]';

  const subtleText = isDark ? 'text-[#9DA3AE]' : 'text-[#6E6359]';

  const keyBtnClass = isDark
    ? 'bg-[#20242E] hover:bg-[#2A303D] active:bg-[#323949] border-[#2D3340] text-[#F4F5F7]'
    : 'bg-[#FAF8F4] hover:bg-[#F3EFE8] active:bg-[#EAE3D7] border-[#E7E2D8] text-[#1C1613]';

  const secondaryKeyClass = isDark
    ? 'bg-[#1B1F27] hover:bg-[#252B36] border-[#272C36] text-[#B8BEC9]'
    : 'bg-[#F5F1EA] hover:bg-[#ECE5DA] border-[#E7E2D8] text-[#6E6359]';

  const content = (
    <div
      className={`w-full max-w-sm rounded-3xl border p-5 sm:p-6 shadow-2xl space-y-4 ${cardSurface}`}
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div
            className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${
              isDark
                ? 'bg-[#EA580C]/20 border border-[#EA580C]/40 text-[#FB923C]'
                : 'bg-[#FAF3EC] border border-[#EBD8C3] text-[#9A4D1A]'
            }`}
          >
            <Lock className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            {cafeName && (
              <p
                className={`text-[11px] font-semibold uppercase tracking-wider truncate ${subtleText}`}
              >
                {cafeName}
              </p>
            )}
            <h2 className="text-lg font-bold leading-tight">{title}</h2>
            {subtitle && (
              <p className={`text-xs mt-0.5 leading-snug ${subtleText}`}>
                {subtitle}
              </p>
            )}
          </div>
        </div>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close PIN prompt"
            className={`min-h-[44px] min-w-[44px] -mt-1 -mr-1 rounded-xl flex items-center justify-center shrink-0 transition-colors ${
              isDark
                ? 'text-[#9DA3AE] hover:bg-[#232833] hover:text-white'
                : 'text-[#6E6359] hover:bg-[#F3EFE8] hover:text-[#1C1613]'
            }`}
          >
            <X className="w-5 h-5" />
          </button>
        )}
      </div>

      {/* Optional Portal Selector Slot */}
      {headerSlot}

      {/* Masked 4–6 Digit Indicator */}
      <div
        className={`rounded-2xl border px-4 py-3.5 flex flex-col items-center justify-center gap-1.5 ${
          isDark
            ? 'bg-[#101318] border-[#252A34]'
            : 'bg-[#FBF9F5] border-[#E7E2D8]'
        }`}
        aria-live="polite"
      >
        <div className="flex items-center justify-center gap-2.5">
          {[0, 1, 2, 3, 4, 5].map((idx) => {
            const filled = idx < pin.length;
            const isOptionalSlot = idx >= 4;
            return (
              <span
                key={idx}
                className={`w-3.5 h-3.5 rounded-full transition-all duration-150 ${
                  filled
                    ? isDark
                      ? 'bg-[#EA580C] scale-110 shadow-[0_0_8px_rgba(234,88,12,0.45)]'
                      : 'bg-[#9A4D1A] scale-110'
                    : isOptionalSlot
                    ? isDark
                      ? 'border border-dashed border-[#384050] bg-transparent'
                      : 'border border-dashed border-[#D1C7B7] bg-transparent'
                    : isDark
                    ? 'border-2 border-[#3E4758] bg-transparent'
                    : 'border-2 border-[#CBBFA9] bg-transparent'
                }`}
              />
            );
          })}
        </div>
        <span className={`text-[11px] font-medium ${subtleText}`}>
          {pin.length === 0
            ? 'Enter 4–6 digit numeric PIN'
            : `${pin.length} ${pin.length === 1 ? 'digit' : 'digits'} entered`}
        </span>
      </div>

      {/* Error Message */}
      {error && (
        <div
          role="alert"
          className={`text-xs font-semibold px-3.5 py-2.5 rounded-xl border ${
            isDark
              ? 'bg-rose-950/50 border-rose-800/70 text-rose-300'
              : 'bg-rose-50 border-rose-200 text-[#B91C1C]'
          }`}
        >
          {error}
        </div>
      )}

      {/* Touch Numeric Keypad */}
      <div className="grid grid-cols-3 gap-2">
        {KEYPAD_ROWS.flat().map((key) => {
          if (key === 'clear') {
            return (
              <button
                key="clear"
                type="button"
                disabled={verifying || pin.length === 0}
                onClick={handleClear}
                className={`min-h-[52px] rounded-2xl border text-xs font-semibold transition-transform active:scale-[0.97] disabled:opacity-40 ${secondaryKeyClass}`}
              >
                Clear
              </button>
            );
          }
          if (key === 'back') {
            return (
              <button
                key="back"
                type="button"
                disabled={verifying || pin.length === 0}
                onClick={handleBackspace}
                aria-label="Delete last digit"
                className={`min-h-[52px] rounded-2xl border flex items-center justify-center transition-transform active:scale-[0.97] disabled:opacity-40 ${secondaryKeyClass}`}
              >
                <Delete className="w-5 h-5" />
              </button>
            );
          }
          return (
            <button
              key={key}
              type="button"
              disabled={verifying || pin.length >= 6}
              onClick={() => handleDigit(key)}
              className={`min-h-[52px] rounded-2xl border font-mono text-xl font-bold tabular-nums transition-transform active:scale-[0.96] disabled:opacity-50 ${keyBtnClass}`}
            >
              {key}
            </button>
          );
        })}
      </div>

      {/* Remember This Device Toggle */}
      {showRemember && (
        <label
          className={`flex items-center gap-3 min-h-[44px] px-3 rounded-xl border cursor-pointer select-none transition-colors ${
            isDark
              ? 'bg-[#12151B] border-[#252A34] hover:border-[#343C4A]'
              : 'bg-[#FAF8F4] border-[#E7E2D8] hover:border-[#D6CCB9]'
          }`}
        >
          <input
            type="checkbox"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
            className="w-4 h-4 accent-[#9A4D1A] rounded shrink-0"
          />
          <span className="text-xs font-medium flex-1">{rememberLabel}</span>
          <ShieldCheck
            className={`w-4 h-4 shrink-0 ${
              remember
                ? isDark
                  ? 'text-[#FB923C]'
                  : 'text-[#9A4D1A]'
                : subtleText
            }`}
          />
        </label>
      )}

      {/* Actions */}
      <div className={onCancel ? 'grid grid-cols-2 gap-2' : 'block'}>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            disabled={verifying}
            className={`min-h-[48px] rounded-xl border text-sm font-semibold transition-colors ${
              isDark
                ? 'border-[#2E3440] text-[#D2D6DF] hover:bg-[#20242E]'
                : 'border-[#D8D0C3] text-[#1C1613] hover:bg-[#F5F1EA]'
            }`}
          >
            Cancel
          </button>
        )}
        <button
          type="button"
          onClick={() => void handleSubmit()}
          disabled={verifying || pin.length < 4 || pin.length > 6}
          className={`w-full min-h-[48px] rounded-xl text-sm font-bold text-white transition-transform active:scale-[0.98] disabled:opacity-45 ${
            isDark
              ? 'bg-[#EA580C] hover:bg-[#D44D08]'
              : 'bg-[#1C1613] hover:bg-[#322721]'
          }`}
        >
          {verifying ? 'Checking...' : submitLabel}
        </button>
      </div>
    </div>
  );

  if (variant === 'modal') {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        {content}
      </div>
    );
  }

  return (
    <div
      className={`min-h-screen flex flex-col items-center justify-center gap-5 p-4 ${
        isDark ? 'bg-[#0E1013] text-[#F4F5F7]' : 'bg-[#F7F5F0] text-[#1C1613]'
      }`}
    >
      {content}
      <BrewOSWatermark variant={isDark ? 'dark' : 'light'} />
    </div>
  );
}

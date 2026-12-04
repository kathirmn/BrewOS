import React, { useEffect, useState } from 'react';
import { ExternalLink, QrCode } from 'lucide-react';
import { buildUpiPaymentUri, generateUpiQrDataUrl } from '../../utils/upi';
import { formatINR } from '../../utils/billing';

interface UpiQrCardProps {
  upiId: string;
  payeeName: string;
  amount: number;
  billId: string;
  heading?: string;
  showDeepLinkButton?: boolean;
  helperNote?: string;
  compact?: boolean;
}

export function UpiQrCard({
  upiId,
  payeeName,
  amount,
  billId,
  heading = 'Scan to Pay via UPI',
  showDeepLinkButton = false,
  helperNote,
  compact = false,
}: UpiQrCardProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [qrError, setQrError] = useState<boolean>(false);

  const safeAmount = Math.max(0, Number.isFinite(amount) ? amount : 0);
  const upiUri = buildUpiPaymentUri({
    upiId,
    payeeName,
    amount: safeAmount,
    billId,
  });

  useEffect(() => {
    let cancelled = false;
    setQrError(false);

    generateUpiQrDataUrl(upiUri, compact ? 180 : 220)
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrError(true);
      });

    return () => {
      cancelled = true;
    };
  }, [upiUri, compact]);

  return (
    <div
      className={`rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] ${
        compact ? 'p-3.5 space-y-2.5' : 'p-4 space-y-3.5'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-bold text-[#1C1613]">
            <QrCode className="w-4 h-4 text-[#9A4D1A] shrink-0" />
            <span>{heading}</span>
          </div>
          <p className="text-[11px] text-[#6E6359] mt-0.5 truncate font-mono">
            {upiId.trim()}
          </p>
        </div>
        <div className="text-right shrink-0">
          <span className="block text-[10px] font-medium text-[#6E6359]">
            Exact Amount
          </span>
          <span className="font-mono text-base font-bold text-[#1C1613] tabular-nums">
            {formatINR(safeAmount)}
          </span>
        </div>
      </div>

      {showDeepLinkButton && (
        <a
          href={upiUri}
          className="w-full min-h-[46px] px-4 rounded-xl bg-[#9A4D1A] hover:bg-[#7F3D13] active:scale-[0.99] text-white text-xs sm:text-sm font-bold flex items-center justify-center gap-2 transition-transform"
        >
          <span>Open UPI App (GPay / PhonePe / Paytm)</span>
          <ExternalLink className="w-4 h-4 shrink-0" />
        </a>
      )}

      <div className="flex flex-col items-center justify-center bg-white rounded-xl border border-[#EAE4D9] p-3">
        {qrError ? (
          <p className="text-xs text-[#B91C1C] py-8">
            Could not generate UPI QR preview.
          </p>
        ) : qrDataUrl ? (
          <img
            src={qrDataUrl}
            alt={`UPI payment QR for ${formatINR(safeAmount)} to ${payeeName}`}
            className={`${compact ? 'w-36 h-36' : 'w-44 h-44'} object-contain`}
          />
        ) : (
          <div
            className={`${
              compact ? 'w-36 h-36' : 'w-44 h-44'
            } rounded-lg bg-[#F7F5F0] animate-pulse`}
          />
        )}
        <p className="text-[11px] font-semibold text-[#1C1613] mt-2 text-center">
          {payeeName}
        </p>
        <p className="text-[10px] text-[#6E6359] font-mono tabular-nums mt-0.5">
          Bill {billId} · ₹{safeAmount.toFixed(2)}
        </p>
      </div>

      {helperNote && (
        <p className="text-xs text-[#6E6359] leading-relaxed bg-white rounded-lg border border-[#EAE4D9] px-3 py-2">
          {helperNote}
        </p>
      )}
    </div>
  );
}

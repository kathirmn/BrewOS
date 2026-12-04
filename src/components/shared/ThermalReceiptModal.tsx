import React, { useEffect } from 'react';
import { Bluetooth, MessageCircle, Printer, X } from 'lucide-react';
import { Bill, CafeSettings } from '../../types/brewos';
import {
  buildRawBTIntentUrl,
  buildThermalReceiptText,
  buildWhatsAppBillUrl,
  formatBillNumber,
  formatINR,
  isTakeawayOrder,
} from '../../utils/billing';

interface ThermalReceiptModalProps {
  bill: Bill;
  settings: CafeSettings;
  onClose: () => void;
}

export function ThermalReceiptModal({
  bill,
  settings,
  onClose,
}: ThermalReceiptModalProps) {
  const receiptText = buildThermalReceiptText(bill, settings);
  const rawBtUrl = buildRawBTIntentUrl(bill, settings);
  const whatsAppUrl = buildWhatsAppBillUrl(bill, settings);
  const takeaway = isTakeawayOrder(bill);
  const locationLabel = takeaway
    ? `PARCEL ${bill.token_number || ''}`.trim()
    : bill.table_id;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const handleBrowserPrint = () => {
    window.print();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Thermal Receipt Preview"
    >
      {/* Print-only thermal payload */}
      <div
        className={`hidden print-only ${
          settings.receiptWidth === '58mm'
            ? 'thermal-receipt-58'
            : 'thermal-receipt-80'
        }`}
      >
        <pre className="whitespace-pre-wrap font-mono m-0">{receiptText}</pre>
      </div>

      {/* Screen modal */}
      <div className="no-print w-full max-w-md bg-white rounded-2xl border border-[#E7E2D8] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#EAE4D9]">
          <div>
            <h3 className="text-base font-bold text-[#1C1613]">
              Receipt Preview ({settings.receiptWidth})
            </h3>
            <p className="text-xs text-[#6E6359] font-mono tabular-nums whitespace-nowrap">
              {formatBillNumber(bill)} · {locationLabel} · {formatINR(bill.total)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close receipt modal"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-[#F3EFE8] text-[#6E6359]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 bg-[#F7F5F0]">
          <div className="bg-white border border-[#E2DACD] rounded-xl p-4 shadow-sm overflow-x-auto">
            <pre className="font-mono text-xs leading-[1.45] text-[#1C1613] whitespace-pre m-0">
              {receiptText}
            </pre>
          </div>
        </div>

        <div className="p-4 border-t border-[#EAE4D9] bg-white space-y-2.5">
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={handleBrowserPrint}
              className="min-h-[46px] px-3 rounded-xl bg-[#1C1613] hover:bg-[#322721] text-white text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap"
            >
              <Printer className="w-4 h-4" />
              <span>Print ({settings.receiptWidth})</span>
            </button>

            <a
              href={rawBtUrl}
              className="min-h-[46px] px-3 rounded-xl bg-[#9A4D1A] hover:bg-[#7F3D13] text-white text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap"
            >
              <Bluetooth className="w-4 h-4" />
              <span>RawBT Print</span>
            </a>
          </div>

          <a
            href={whatsAppUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-[46px] w-full px-4 rounded-xl border border-[#15803D] text-[#15803D] hover:bg-[#15803D]/5 text-sm font-semibold flex items-center justify-center gap-2"
          >
            <MessageCircle className="w-4 h-4" />
            <span>Send WhatsApp Bill</span>
          </a>
        </div>
      </div>
    </div>
  );
}

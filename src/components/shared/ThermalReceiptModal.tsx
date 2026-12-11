import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Bluetooth,
  CheckCircle2,
  MessageCircle,
  Printer,
  Usb,
  X,
} from 'lucide-react';
import { Bill, CafeSettings } from '../../types/brewos';
import {
  buildThermalReceiptText,
  buildWhatsAppBillUrl,
  formatAggregatorLabel,
  formatBillNumber,
  formatINR,
  getOrderChannel,
  isAggregatorChannel,
  isTakeawayOrder,
} from '../../utils/billing';
import {
  buildRawBTDirectSchemeUrl,
  getThermalPrintCapabilities,
  printViaBluetoothSerial,
  printViaDirectBluetooth,
  triggerRawBTPrint,
} from '../../utils/thermalPrinter';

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
  const receiptText = useMemo(
    () => buildThermalReceiptText(bill, settings),
    [bill, settings]
  );
  const directRawBtSchemeUrl = useMemo(
    () => buildRawBTDirectSchemeUrl(receiptText),
    [receiptText]
  );
  const whatsAppUrl = useMemo(
    () => buildWhatsAppBillUrl(bill, settings),
    [bill, settings]
  );
  const orderChannel = getOrderChannel(bill);
  const aggChannel = isAggregatorChannel(orderChannel) ? orderChannel : null;
  const takeaway = isTakeawayOrder(bill);
  const locationLabel = aggChannel
    ? formatAggregatorLabel(aggChannel, bill.aggregatorOrderId, formatBillNumber(bill))
    : takeaway
    ? `PARCEL ${bill.token_number || ''}`.trim()
    : bill.table_id;

  const [capabilities, setCapabilities] = useState(() =>
    getThermalPrintCapabilities()
  );
  const [printingMode, setPrintingMode] = useState<
    null | 'RAWBT' | 'BLE' | 'SERIAL'
  >(null);
  const [printStatus, setPrintStatus] = useState<{
    tone: 'success' | 'warn' | 'error';
    message: string;
    showRawBtFallback?: boolean;
  } | null>(null);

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

  const handleRawBTPrint = async () => {
    if (printingMode) return;
    setPrintingMode('RAWBT');
    setPrintStatus(null);
    try {
      const res = await triggerRawBTPrint(receiptText);
      setPrintStatus({
        tone: res.launched ? 'success' : 'warn',
        message: res.message,
        showRawBtFallback: !res.launched && res.platform === 'android',
      });
    } finally {
      setPrintingMode(null);
      setCapabilities(getThermalPrintCapabilities());
    }
  };

  const handleDirectBluetoothPrint = async () => {
    if (printingMode) return;
    setPrintingMode('BLE');
    setPrintStatus(null);
    try {
      const res = await printViaDirectBluetooth(receiptText);
      if (res.ok) {
        setPrintStatus({
          tone: 'success',
          message: `Printed directly to ${res.deviceName || 'Bluetooth Printer'}.`,
        });
      } else {
        setPrintStatus({
          tone: 'error',
          message: res.error || 'Could not print via Direct Bluetooth.',
        });
      }
    } finally {
      setPrintingMode(null);
      setCapabilities(getThermalPrintCapabilities());
    }
  };

  const handleBluetoothSerialPrint = async () => {
    if (printingMode) return;
    setPrintingMode('SERIAL');
    setPrintStatus(null);
    try {
      const res = await printViaBluetoothSerial(receiptText);
      if (res.ok) {
        setPrintStatus({
          tone: 'success',
          message: 'Receipt sent directly to Bluetooth COM port printer.',
        });
      } else {
        setPrintStatus({
          tone: 'error',
          message: res.error || 'Could not print via Bluetooth COM port.',
        });
      }
    } finally {
      setPrintingMode(null);
      setCapabilities(getThermalPrintCapabilities());
    }
  };

  const showDirectBtRow =
    capabilities.supportsWebBluetooth || capabilities.supportsWebSerial;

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

        <div className="flex-1 overflow-y-auto p-5 bg-[#F7F5F0] space-y-3">
          <div className="bg-white border border-[#E2DACD] rounded-xl p-4 shadow-sm overflow-x-auto">
            <pre className="font-mono text-xs leading-[1.45] text-[#1C1613] whitespace-pre m-0">
              {receiptText}
            </pre>
          </div>

          {printStatus && (
            <div
              role="status"
              className={`rounded-xl border px-3.5 py-2.5 text-xs space-y-2 ${
                printStatus.tone === 'success'
                  ? 'bg-[#ECFDF5] border-emerald-200 text-[#14532D]'
                  : printStatus.tone === 'warn'
                  ? 'bg-[#FFFBEB] border-amber-200 text-[#92400E]'
                  : 'bg-rose-50 border-rose-200 text-[#991B1B]'
              }`}
            >
              <div className="flex items-start gap-2">
                {printStatus.tone === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-[#15803D]" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <p className="leading-relaxed font-medium">{printStatus.message}</p>
              </div>
              {printStatus.showRawBtFallback && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <a
                    href={directRawBtSchemeUrl}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#9A4D1A] text-white text-xs font-semibold"
                  >
                    <Bluetooth className="w-3.5 h-3.5" />
                    <span>Try rawbt:// Link</span>
                  </a>
                  <a
                    href="https://play.google.com/store/apps/details?id=ru.a402d.rawbtprinter"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center px-3 py-1.5 rounded-lg border border-amber-300 bg-white text-[#92400E] text-xs font-semibold"
                  >
                    Install RawBT App
                  </a>
                </div>
              )}
            </div>
          )}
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

            <button
              type="button"
              disabled={printingMode !== null}
              onClick={() => void handleRawBTPrint()}
              className="min-h-[46px] px-3 rounded-xl bg-[#9A4D1A] hover:bg-[#7F3D13] disabled:opacity-50 text-white text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap"
            >
              <Bluetooth className="w-4 h-4" />
              <span>{printingMode === 'RAWBT' ? 'Sending...' : 'RawBT Print'}</span>
            </button>
          </div>

          {showDirectBtRow && (
            <div
              className={`grid gap-2 ${
                capabilities.supportsWebBluetooth && capabilities.supportsWebSerial
                  ? 'grid-cols-2'
                  : 'grid-cols-1'
              }`}
            >
              {capabilities.supportsWebBluetooth && (
                <button
                  type="button"
                  disabled={printingMode !== null}
                  onClick={() => void handleDirectBluetoothPrint()}
                  className="min-h-[44px] px-3 rounded-xl border border-[#D8D0C3] bg-[#FAF8F4] hover:bg-[#F3EFE8] disabled:opacity-50 text-[#1C1613] text-xs font-semibold flex items-center justify-center gap-1.5"
                >
                  <Bluetooth className="w-3.5 h-3.5 text-[#9A4D1A] shrink-0" />
                  <span className="truncate">
                    {printingMode === 'BLE'
                      ? 'Connecting...'
                      : capabilities.connectedBleName
                      ? `BT: ${capabilities.connectedBleName}`
                      : 'Direct Bluetooth (BLE)'}
                  </span>
                </button>
              )}

              {capabilities.supportsWebSerial && (
                <button
                  type="button"
                  disabled={printingMode !== null}
                  onClick={() => void handleBluetoothSerialPrint()}
                  className="min-h-[44px] px-3 rounded-xl border border-[#D8D0C3] bg-[#FAF8F4] hover:bg-[#F3EFE8] disabled:opacity-50 text-[#1C1613] text-xs font-semibold flex items-center justify-center gap-1.5"
                >
                  <Usb className="w-3.5 h-3.5 text-[#9A4D1A] shrink-0" />
                  <span className="truncate">
                    {printingMode === 'SERIAL'
                      ? 'Printing...'
                      : capabilities.hasCachedSerialPort
                      ? 'BT COM Print (Ready)'
                      : 'Bluetooth COM Port'}
                  </span>
                </button>
              )}
            </div>
          )}

          {!aggChannel && (
            <a
              href={whatsAppUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[46px] w-full px-4 rounded-xl border border-[#15803D] text-[#15803D] hover:bg-[#15803D]/5 text-sm font-semibold flex items-center justify-center gap-2"
            >
              <MessageCircle className="w-4 h-4" />
              <span>Send WhatsApp Bill</span>
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

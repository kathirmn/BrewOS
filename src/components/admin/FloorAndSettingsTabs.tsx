import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Activity,
  AlertTriangle,
  Bike,
  Bluetooth,
  Check,
  Clock,
  Copy,
  CreditCard,
  Database,
  ExternalLink,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Layers,
  LogOut,
  Palette,
  Percent,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sliders,
  Store,
  Trash2,
  Unlock,
} from 'lucide-react';
import {
  AggregatorConfig,
  CafeDoc,
  DbTelemetry,
  OnlineTakeawayApprovalMode,
  ParcelChargeMode,
  TableInfo,
  TaxMode,
} from '../../types/brewos';
import { signOutStaffDevice } from '../../services/auth';
import {
  backfillPastBillsIntoSummariesOnce,
  IS_FIREBASE_LIVE,
  resetLocalPreviewData,
  seedSevenDaySampleOrdersOnce,
  updateCafeDoc,
  updateCafePrivateDoc,
} from '../../services/db';
import {
  DEFAULT_MISSING_REGULAR_WHATSAPP_TEMPLATE,
  DEFAULT_VIP_WHATSAPP_TEMPLATE,
} from '../../utils/analytics';
import {
  formatINR,
  getCafeInitials,
  resolveAggregatorConfig,
  sanitizeHttpUrl,
} from '../../utils/billing';
import {
  applyBrandAccentCssVars,
  BRAND_ACCENT_PRESETS,
  sanitizeBrandAccentHex,
} from '../../utils/brandTheme';
import {
  clearRememberedDeviceSession,
  EffectiveRoleHashes,
  getRememberedDeviceSession,
  hashPin,
  isValidRolePin,
  resolveEffectiveRoleHashes,
  saveRememberedDeviceSession,
} from '../../utils/pinAuth';
import { calculateGstTotals, formatHalfGstRate } from '../../utils/taxMath';
import {
  buildTestPrintReceiptText,
  getThermalPrintCapabilities,
  printViaBluetoothSerial,
  printViaDirectBluetooth,
  triggerRawBTPrint,
} from '../../utils/thermalPrinter';
import { getEffectiveUpiPayeeName, isValidUpiId } from '../../utils/upi';
import { UpiQrCard } from '../shared/UpiQrCard';

export type SettingsSubTab = 'GENERAL' | 'PAYMENTS' | 'AUTOMATION';

const ZONE_PRESETS = ['Indoor', 'Patio', 'Balcony', 'Lounge', 'Garden'];

// ============================================================================
// 1. FLOOR & QR TAB (Owner-Gated: Table & Zone Setup, Daily Table PIN, QR Tents)
// ============================================================================
export function FloorAndQrTab({ cafe }: { cafe: CafeDoc }) {
  const [tablesDraft, setTablesDraft] = useState<TableInfo[]>(cafe.tables);
  const [dailyPinEnabled, setDailyPinEnabled] = useState(
    Boolean(cafe.settings.dailyPinEnabled)
  );
  const [dailyPin, setDailyPin] = useState(cafe.settings.dailyPin || '4829');
  const [savingFloor, setSavingFloor] = useState(false);
  const [savedToast, setSavedToast] = useState('');
  const [qrSvgs, setQrSvgs] = useState<Record<string, string>>({});
  const [storefrontQrSvg, setStorefrontQrSvg] = useState('');
  const [copiedStorefront, setCopiedStorefront] = useState(false);

  useEffect(() => {
    setTablesDraft(cafe.tables);
    setDailyPinEnabled(Boolean(cafe.settings.dailyPinEnabled));
    setDailyPin(cafe.settings.dailyPin || '4829');
  }, [cafe]);

  const origin =
    typeof window !== 'undefined'
      ? window.location.origin
      : 'https://brewos.pages.dev';

  const storefrontUrl = `${origin}/`;

  // Generate crisp SVG QR codes for the Public Takeaway Storefront (/) and every saved table URL
  useEffect(() => {
    let cancelled = false;

    const buildAll = async () => {
      try {
        const rootSvg = await QRCode.toString(storefrontUrl, {
          type: 'svg',
          margin: 1,
          color: { dark: '#1C1613', light: '#FFFFFF' },
        });
        if (!cancelled) setStorefrontQrSvg(rootSvg);
      } catch {
        if (!cancelled) setStorefrontQrSvg('');
      }

      const next: Record<string, string> = {};
      for (const t of cafe.tables) {
        const url = `${origin}/?portal=customer&table=${encodeURIComponent(t.id)}`;
        try {
          next[t.id] = await QRCode.toString(url, {
            type: 'svg',
            margin: 1,
            color: { dark: '#1C1613', light: '#FFFFFF' },
          });
        } catch {
          next[t.id] = '';
        }
      }
      if (!cancelled) setQrSvgs(next);
    };

    void buildAll();
    return () => {
      cancelled = true;
    };
  }, [cafe.tables, origin, storefrontUrl]);

  const handleCopyStorefrontLink = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(storefrontUrl);
        setCopiedStorefront(true);
        window.setTimeout(() => setCopiedStorefront(false), 2200);
      }
    } catch {
      // Clipboard fallback ignored
    }
  };

  const handleAddTable = () => {
    if (tablesDraft.length >= 24) return;
    const existingNums = tablesDraft
      .map((t) => Number(t.id.replace(/\D/g, '')))
      .filter((n) => Number.isFinite(n) && n > 0);
    const nextNum =
      existingNums.length > 0 ? Math.max(...existingNums) + 1 : tablesDraft.length + 1;
    const lastZone = tablesDraft[tablesDraft.length - 1]?.zone || 'Indoor';
    setTablesDraft((prev) => [
      ...prev,
      {
        id: `T${nextNum}`,
        label: `Table ${nextNum}`,
        seats: 4,
        active: true,
        zone: lastZone,
      },
    ]);
  };

  const handleRemoveTable = (id: string) => {
    if (tablesDraft.length <= 1) return;
    setTablesDraft((prev) => prev.filter((t) => t.id !== id));
  };

  const handleUpdateTable = (
    id: string,
    patch: Partial<Pick<TableInfo, 'label' | 'seats' | 'zone'>>
  ) => {
    setTablesDraft((prev) =>
      prev.map((t) => (t.id === id ? { ...t, ...patch } : t))
    );
  };

  const regenerateDailyPin = () => {
    const pin = String(Math.floor(1000 + Math.random() * 9000));
    setDailyPin(pin);
  };

  const handleSaveFloorAndPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingFloor(true);
    try {
      const cleanedTables: TableInfo[] = tablesDraft.map((t, idx) => ({
        ...t,
        label: t.label.trim() || `Table ${idx + 1}`,
        seats: Math.max(1, Math.min(20, Number(t.seats) || 4)),
        zone: (t.zone || '').trim() || undefined,
      }));
      await updateCafeDoc({
        tables: cleanedTables,
        settings: {
          ...cafe.settings,
          dailyPinEnabled,
          dailyPin: dailyPin.replace(/\D/g, '').slice(0, 4).padEnd(4, '0'),
        },
      });
      setSavedToast('Floor layout & Daily PIN saved.');
      window.setTimeout(() => setSavedToast(''), 2500);
    } finally {
      setSavingFloor(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-[#1C1613]">Floor &amp; QR</h2>
          <p className="text-xs text-[#6E6359]">
            Configure tables, optional seating zones, QR entry PIN gate, and printable table tents
          </p>
        </div>
        {savedToast && (
          <span className="text-xs font-semibold text-[#15803D]">
            {savedToast}
          </span>
        )}
      </div>

      {/* Floor Table & Zone Setup + Daily Table PIN Gate */}
      <form
        onSubmit={handleSaveFloorAndPin}
        className="no-print grid grid-cols-1 xl:grid-cols-12 gap-5 items-start"
      >
        {/* Table Count & Zone Setup */}
        <section className="xl:col-span-8 bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Layers className="w-5 h-5 text-[#9A4D1A]" />
              <div>
                <h3 className="text-base font-bold text-[#1C1613]">
                  Tables &amp; Seating Zones ({tablesDraft.length}/24)
                </h3>
                <p className="text-xs text-[#6E6359]">
                  Optional zone labels (Indoor, Patio, Balcony) subtly group your Live Floor Grid.
                </p>
              </div>
            </div>

            <button
              type="button"
              disabled={tablesDraft.length >= 24}
              onClick={handleAddTable}
              className="min-h-[44px] px-3.5 rounded-xl bg-[#9A4D1A] hover:bg-[#7F3D13] disabled:opacity-40 text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" />
              <span>Add Table</span>
            </button>
          </div>

          <datalist id="brewos-zone-presets">
            {ZONE_PRESETS.map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>

          <div className="divide-y divide-[#F0EBE2] border border-[#EAE4D9] rounded-xl overflow-hidden">
            <div className="hidden sm:flex sm:items-center gap-2 px-3.5 py-2 bg-[#FAF8F4] text-xs font-semibold text-[#6E6359]">
              <span className="w-12 shrink-0">Code</span>
              <span className="min-w-0 flex-1">Table Name</span>
              <span className="min-w-0 flex-1">Zone (Optional)</span>
              <span className="w-16 shrink-0 text-center">Seats</span>
              <span className="w-10 shrink-0 text-center">Del</span>
            </div>

            {tablesDraft.map((t) => (
              <div
                key={t.id}
                className="p-3 sm:px-3.5 sm:py-2.5 flex flex-col sm:flex-row sm:items-center gap-2 bg-white"
              >
                <div className="sm:w-12 sm:shrink-0 flex items-center justify-between sm:justify-start">
                  <span className="font-mono text-sm font-bold text-[#1C1613] tabular-nums">
                    {t.id}
                  </span>
                  <button
                    type="button"
                    disabled={tablesDraft.length <= 1}
                    onClick={() => handleRemoveTable(t.id)}
                    aria-label={`Remove ${t.label}`}
                    className="sm:hidden w-10 h-10 shrink-0 rounded-xl border border-rose-200 text-[#B91C1C] hover:bg-rose-50 disabled:opacity-35 flex items-center justify-center"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>

                <div className="min-w-0 flex-1">
                  <input
                    type="text"
                    value={t.label}
                    onChange={(e) =>
                      handleUpdateTable(t.id, { label: e.target.value })
                    }
                    aria-label={`${t.id} label`}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs font-medium text-[#1C1613] outline-none focus:border-[#9A4D1A]"
                  />
                </div>

                <div className="min-w-0 flex-1">
                  <input
                    type="text"
                    list="brewos-zone-presets"
                    value={t.zone || ''}
                    placeholder="e.g. Indoor"
                    onChange={(e) =>
                      handleUpdateTable(t.id, { zone: e.target.value })
                    }
                    aria-label={`${t.id} seating zone`}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs text-[#1C1613] outline-none focus:border-[#9A4D1A]"
                  />
                </div>

                <div className="w-full sm:w-16 shrink-0">
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={t.seats}
                    onChange={(e) =>
                      handleUpdateTable(t.id, {
                        seats: Math.max(1, Number(e.target.value) || 2),
                      })
                    }
                    aria-label={`${t.id} seats`}
                    className="w-full min-h-[44px] px-2 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-xs tabular-nums text-center text-[#1C1613] outline-none focus:border-[#9A4D1A]"
                  />
                </div>

                <div className="hidden sm:flex w-10 h-10 shrink-0 items-center justify-center">
                  <button
                    type="button"
                    disabled={tablesDraft.length <= 1}
                    onClick={() => handleRemoveTable(t.id)}
                    aria-label={`Remove ${t.label}`}
                    className="w-10 h-10 shrink-0 rounded-xl border border-rose-200 text-[#B91C1C] hover:bg-rose-50 disabled:opacity-35 flex items-center justify-center"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Daily Table PIN Gate & Save Card */}
        <section className="xl:col-span-4 bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <ShieldCheck className="w-5 h-5 text-[#9A4D1A] shrink-0" />
              <h3 className="text-sm font-bold text-[#1C1613] truncate">
                Daily Table PIN Gate
              </h3>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-semibold shrink-0 cursor-pointer">
              <input
                type="checkbox"
                checked={dailyPinEnabled}
                onChange={(e) => setDailyPinEnabled(e.target.checked)}
                className="w-4 h-4 accent-[#9A4D1A]"
              />
              <span>{dailyPinEnabled ? 'Enabled' : 'Off'}</span>
            </label>
          </div>

          <p className="text-xs text-[#6E6359]">
            When enabled, guests scanning a table QR must enter today&apos;s 4-digit table PIN (displayed on your counter) to prevent remote prank orders.
          </p>

          <div className="p-3.5 rounded-xl bg-[#FAF8F4] border border-[#EAE4D9] space-y-2.5">
            <label className="block text-xs font-semibold text-[#6E6359]">
              4-Digit Daily PIN
            </label>
            <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2">
              <input
                type="text"
                inputMode="numeric"
                maxLength={4}
                value={dailyPin}
                onChange={(e) =>
                  setDailyPin(e.target.value.replace(/\D/g, '').slice(0, 4))
                }
                aria-label="Daily 4-digit table PIN"
                className="min-w-[100px] w-full flex-1 min-h-[44px] px-3 rounded-xl bg-white border border-[#E2DACD] font-mono text-base tracking-[0.2em] tabular-nums"
              />
              <button
                type="button"
                onClick={regenerateDailyPin}
                className="shrink-0 whitespace-nowrap min-h-[44px] px-3.5 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-xs font-semibold text-[#1C1613]"
              >
                Regenerate
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={savingFloor}
            className="w-full min-h-[46px] px-5 rounded-xl bg-[#1C1613] hover:bg-[#322721] disabled:opacity-45 text-white text-sm font-bold"
          >
            {savingFloor ? 'Saving Floor & PIN...' : 'Save Floor & PIN'}
          </button>
        </section>
      </form>

      {/* Online Takeaway Storefront QR & Share Link Poster */}
      <section className="bg-white rounded-2xl border border-[#E7E2D8] p-5 flex flex-col sm:flex-row items-center gap-5">
        <div className="shrink-0 flex flex-col items-center">
          {storefrontQrSvg ? (
            <div
              className="w-36 h-36 bg-white p-1.5 rounded-xl border border-[#EAE4D9]"
              dangerouslySetInnerHTML={{ __html: storefrontQrSvg }}
            />
          ) : (
            <div className="w-36 h-36 rounded-xl bg-[#F7F5F0]" />
          )}
        </div>
        <div className="min-w-0 flex-1 space-y-2.5 text-center sm:text-left">
          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
            <Store className="w-4 h-4 text-[#9A4D1A] shrink-0" />
            <h3 className="text-base font-bold text-[#1C1613]">
              Online Takeaway QR &amp; Share Link
            </h3>
            <span
              className={`text-xs font-bold px-2 py-0.5 rounded-lg ${
                cafe.settings.onlineTakeawayEnabled === false
                  ? 'bg-[#FFFBEB] border border-amber-200 text-[#92400E]'
                  : 'bg-[#ECFDF5] border border-emerald-200 text-[#15803D]'
              }`}
            >
              {cafe.settings.onlineTakeawayEnabled === false ? 'Paused' : 'Live'}
            </span>
          </div>
          <p className="text-xs text-[#6E6359]">
            Share on Instagram bio, WhatsApp status, Google Maps, or print at the pickup counter so guests can browse &amp; place takeaway orders directly at your outlet URL.
          </p>
          <div className="no-print flex flex-wrap items-center justify-center sm:justify-start gap-2 pt-1">
            <span className="px-3 min-h-[44px] inline-flex items-center rounded-xl bg-[#FAF8F4] border border-[#EAE4D9] font-mono text-xs text-[#1C1613] max-w-full truncate">
              {storefrontUrl}
            </span>
            <button
              type="button"
              onClick={() => void handleCopyStorefrontLink()}
              className="min-h-[44px] px-3.5 rounded-xl bg-[#1C1613] hover:bg-[#322721] text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              {copiedStorefront ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Copied!</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy Takeaway Link</span>
                </>
              )}
            </button>
            <a
              href={storefrontUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[44px] px-3 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-xs font-semibold text-[#1C1613] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <span>Preview</span>
              <ExternalLink className="w-3.5 h-3.5 text-[#9A4D1A]" />
            </a>
          </div>
        </div>
      </section>

      {/* Printable SVG QR Code Table Tents */}
      <section className="space-y-4">
        <div className="no-print flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-lg font-bold text-[#1C1613]">
              Printable QR Table Tents
            </h3>
            <p className="text-xs text-[#6E6359]">
              Each QR opens{' '}
              <span className="font-mono">
                {origin}/?portal=customer&amp;table=T#
              </span>{' '}
              directly
            </p>
          </div>
          <button
            type="button"
            onClick={() => window.print()}
            className="min-h-[44px] px-4 rounded-xl bg-[#9A4D1A] hover:bg-[#7F3D13] text-white text-xs font-bold flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <Printer className="w-4 h-4" />
            <span>Print QR Tents</span>
          </button>
        </div>

        <div className="qr-tent-grid grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {cafe.tables.map((t) => {
            const tableUrl = `${origin}/?portal=customer&table=${encodeURIComponent(t.id)}`;
            return (
              <div
                key={t.id}
                className="qr-tent-card bg-white rounded-2xl border border-[#E7E2D8] p-5 flex flex-col items-center text-center space-y-3"
              >
                <div>
                  <p className="text-xs font-semibold text-[#9A4D1A]">
                    {cafe.settings.cafeName}
                  </p>
                  <h4 className="font-display text-2xl font-bold text-[#1C1613]">
                    {t.label}
                  </h4>
                  {t.zone && (
                    <p className="text-xs text-[#6E6359] mt-0.5">
                      {t.zone} · {t.seats} seats
                    </p>
                  )}
                </div>
                {qrSvgs[t.id] ? (
                  <div
                    className="w-36 h-36 bg-white p-1.5 rounded-xl border border-[#EAE4D9]"
                    dangerouslySetInnerHTML={{ __html: qrSvgs[t.id] }}
                  />
                ) : (
                  <div className="w-36 h-36 rounded-xl bg-[#F7F5F0]" />
                )}
                <p className="text-xs font-medium text-[#1C1613]">
                  Scan to Browse Menu &amp; Order
                </p>
                <a
                  href={tableUrl}
                  className="no-print text-xs font-mono text-[#6E6359] hover:text-[#9A4D1A] truncate max-w-full"
                >
                  /?portal=customer&amp;table={t.id}
                </a>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

// ============================================================================
// 2. SETTINGS TAB (Owner-Gated: 3 Clean Sub-Tabs — General, Payments & Tax, Automation & Data)
// ============================================================================
export function SettingsTab({
  cafe,
  telemetry,
  initialSubTab = 'GENERAL',
  demoSwitcherHiddenByUrl,
  onUnlockDemoSwitcher,
}: {
  cafe: CafeDoc;
  telemetry: DbTelemetry;
  initialSubTab?: SettingsSubTab;
  demoSwitcherHiddenByUrl: boolean;
  onUnlockDemoSwitcher: () => void;
}) {
  const [subTab, setSubTab] = useState<SettingsSubTab>(initialSubTab);
  const [settings, setSettings] = useState({
    ...cafe.settings,
    tagline: cafe.settings.tagline ?? '',
    logoUrl: cafe.settings.logoUrl ?? '',
    defaultBaristaPrepMins: cafe.settings.defaultBaristaPrepMins ?? 6,
    defaultKitchenPrepMins: cafe.settings.defaultKitchenPrepMins ?? 12,
    upiId: cafe.settings.upiId ?? '',
    upiPayeeName: cafe.settings.upiPayeeName ?? '',
    ownerWhatsappNumber: cafe.settings.ownerWhatsappNumber ?? '',
    parcelChargeMode: (cafe.settings.parcelChargeMode ??
      'PER_ITEM') as ParcelChargeMode,
    parcelChargeAmount: cafe.settings.parcelChargeAmount ?? 15,
    googleReviewUrl: cafe.settings.googleReviewUrl ?? '',
    vipWhatsappTemplate:
      cafe.settings.vipWhatsappTemplate ?? DEFAULT_VIP_WHATSAPP_TEMPLATE,
    missingRegularWhatsappTemplate:
      cafe.settings.missingRegularWhatsappTemplate ??
      DEFAULT_MISSING_REGULAR_WHATSAPP_TEMPLATE,
    onlineTakeawayEnabled: cafe.settings.onlineTakeawayEnabled ?? true,
    onlineTakeawayApprovalMode: (cafe.settings.onlineTakeawayApprovalMode ??
      'ADMIN_APPROVAL') as OnlineTakeawayApprovalMode,
    storePhone: cafe.settings.storePhone ?? cafe.settings.phone ?? '',
    googleMapsUrl: cafe.settings.googleMapsUrl ?? '',
    taxMode: (cafe.settings.taxMode ?? 'EXCLUSIVE') as TaxMode,
    gstRatePercent: cafe.settings.gstRatePercent ?? 5,
    brandAccentColor: sanitizeBrandAccentHex(cafe.settings.brandAccentColor),
    aggregatorConfig: resolveAggregatorConfig(cafe.settings),
  });

  // 4-6 digit hashed Role PIN drafts (blank = keep existing PIN)
  const [newOwnerPin, setNewOwnerPin] = useState('');
  const [newCashierPin, setNewCashierPin] = useState('');
  const [newOrderPin, setNewOrderPin] = useState('');
  const [showOwnerPin, setShowOwnerPin] = useState(false);
  const [showCashierPin, setShowCashierPin] = useState(false);
  const [showOrderPin, setShowOrderPin] = useState(false);
  const [pinError, setPinError] = useState('');
  const [effectiveHashes, setEffectiveHashes] = useState<EffectiveRoleHashes | null>(null);
  const [revokingDevices, setRevokingDevices] = useState(false);
  const [revokedToast, setRevokedToast] = useState('');
  const [confirmDeauthorize, setConfirmDeauthorize] = useState(false);
  const [deauthorizing, setDeauthorizing] = useState(false);

  const [logoPreviewFailed, setLogoPreviewFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [upiError, setUpiError] = useState('');
  const [mapsUrlError, setMapsUrlError] = useState('');
  const [backfilling, setBackfilling] = useState(false);
  const [backfillResult, setBackfillResult] = useState('');

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  useEffect(() => {
    let cancelled = false;
    void resolveEffectiveRoleHashes(cafe.settings).then((res) => {
      if (!cancelled) setEffectiveHashes(res);
    });
    return () => {
      cancelled = true;
    };
  }, [cafe.settings]);

  useEffect(() => {
    setSettings({
      ...cafe.settings,
      tagline: cafe.settings.tagline ?? '',
      logoUrl: cafe.settings.logoUrl ?? '',
      defaultBaristaPrepMins: cafe.settings.defaultBaristaPrepMins ?? 6,
      defaultKitchenPrepMins: cafe.settings.defaultKitchenPrepMins ?? 12,
      upiId: cafe.settings.upiId ?? '',
      upiPayeeName: cafe.settings.upiPayeeName ?? '',
      ownerWhatsappNumber: cafe.settings.ownerWhatsappNumber ?? '',
      parcelChargeMode: (cafe.settings.parcelChargeMode ??
        'PER_ITEM') as ParcelChargeMode,
      parcelChargeAmount: cafe.settings.parcelChargeAmount ?? 15,
      googleReviewUrl: cafe.settings.googleReviewUrl ?? '',
      vipWhatsappTemplate:
        cafe.settings.vipWhatsappTemplate ?? DEFAULT_VIP_WHATSAPP_TEMPLATE,
      missingRegularWhatsappTemplate:
        cafe.settings.missingRegularWhatsappTemplate ??
        DEFAULT_MISSING_REGULAR_WHATSAPP_TEMPLATE,
      onlineTakeawayEnabled: cafe.settings.onlineTakeawayEnabled ?? true,
      onlineTakeawayApprovalMode: (cafe.settings.onlineTakeawayApprovalMode ??
        'ADMIN_APPROVAL') as OnlineTakeawayApprovalMode,
      storePhone: cafe.settings.storePhone ?? cafe.settings.phone ?? '',
      googleMapsUrl: cafe.settings.googleMapsUrl ?? '',
      taxMode: (cafe.settings.taxMode ?? 'EXCLUSIVE') as TaxMode,
      gstRatePercent: cafe.settings.gstRatePercent ?? 5,
      brandAccentColor: sanitizeBrandAccentHex(cafe.settings.brandAccentColor),
      aggregatorConfig: resolveAggregatorConfig(cafe.settings),
    });
    setLogoPreviewFailed(false);
  }, [cafe]);

  const trimmedUpiId = (settings.upiId || '').trim();
  const hasInvalidUpi = trimmedUpiId.length > 0 && !isValidUpiId(trimmedUpiId);
  const trimmedReviewUrl = (settings.googleReviewUrl || '').trim();
  const isReviewUrlTestable =
    trimmedReviewUrl.startsWith('https://') ||
    trimmedReviewUrl.startsWith('http://');
  const trimmedMapsUrl = (settings.googleMapsUrl || '').trim();
  const hasInvalidMapsUrl =
    trimmedMapsUrl.length > 0 && !sanitizeHttpUrl(trimmedMapsUrl);
  const trimmedLogoUrl = (settings.logoUrl || '').trim();

  const anyUsingDefaultPin = Boolean(
    effectiveHashes &&
      (effectiveHashes.usingDefaultOwner ||
        effectiveHashes.usingDefaultCashier ||
        effectiveHashes.usingDefaultOrder)
  );

  const handleForceReLoginAllDevices = async () => {
    setRevokingDevices(true);
    setRevokedToast('');
    try {
      const currentAuth = cafe.settings.staffAuth || { authVersion: 1 };
      const nextVersion = Math.max(1, Number(currentAuth.authVersion) || 1) + 1;
      await updateCafePrivateDoc({
        staffAuth: {
          ...currentAuth,
          authVersion: nextVersion,
          updatedAt: Date.now(),
        },
      });
      setRevokedToast('All staff devices have been signed out.');
      window.setTimeout(() => setRevokedToast(''), 3000);
    } finally {
      setRevokingDevices(false);
    }
  };

  const [testPrintBusy, setTestPrintBusy] = useState(false);
  const [testPrintFeedback, setTestPrintFeedback] = useState<{
    tone: 'success' | 'warn' | 'error';
    message: string;
  } | null>(null);
  const printerCaps = getThermalPrintCapabilities();

  const handleTestRawBtPrint = async () => {
    if (testPrintBusy) return;
    setTestPrintBusy(true);
    setTestPrintFeedback(null);
    try {
      const slip = buildTestPrintReceiptText(settings);
      const res = await triggerRawBTPrint(slip);
      setTestPrintFeedback({
        tone: res.launched ? 'success' : 'warn',
        message: res.message,
      });
    } finally {
      setTestPrintBusy(false);
    }
  };

  const handleTestDirectBtPrint = async () => {
    if (testPrintBusy) return;
    setTestPrintBusy(true);
    setTestPrintFeedback(null);
    try {
      const slip = buildTestPrintReceiptText(settings);
      const res = await printViaDirectBluetooth(slip);
      setTestPrintFeedback({
        tone: res.ok ? 'success' : 'error',
        message: res.ok
          ? `Test slip printed to ${res.deviceName || 'Bluetooth Printer'}.`
          : res.error || 'Direct Bluetooth test print failed.',
      });
    } finally {
      setTestPrintBusy(false);
    }
  };

  const handleTestSerialPrint = async () => {
    if (testPrintBusy) return;
    setTestPrintBusy(true);
    setTestPrintFeedback(null);
    try {
      const slip = buildTestPrintReceiptText(settings);
      const res = await printViaBluetoothSerial(slip);
      setTestPrintFeedback({
        tone: res.ok ? 'success' : 'error',
        message: res.ok
          ? 'Test slip sent to Bluetooth COM port printer.'
          : res.error || 'Bluetooth COM port test print failed.',
      });
    } finally {
      setTestPrintBusy(false);
    }
  };

  const handleDeauthorizeThisDevice = async () => {
    setDeauthorizing(true);
    try {
      clearRememberedDeviceSession('admin');
      clearRememberedDeviceSession('order');
      await signOutStaffDevice();
    } finally {
      setDeauthorizing(false);
      setConfirmDeauthorize(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinError('');
    setMapsUrlError('');

    if (hasInvalidUpi) {
      setSubTab('PAYMENTS');
      setUpiError(
        'Please enter a valid UPI ID containing "@" (e.g., merchant@okaxis).'
      );
      return;
    }

    if (hasInvalidMapsUrl) {
      setSubTab('AUTOMATION');
      setMapsUrlError('Google Maps URL must start with https:// or http://.');
      return;
    }

    const ownerDraft = newOwnerPin.trim();
    const cashierDraft = newCashierPin.trim();
    const orderDraft = newOrderPin.trim();

    if (ownerDraft && !isValidRolePin(ownerDraft)) {
      setSubTab('GENERAL');
      setPinError('Owner PIN must be 4 to 6 numeric digits.');
      return;
    }
    if (cashierDraft && !isValidRolePin(cashierDraft)) {
      setSubTab('GENERAL');
      setPinError('Cashier PIN must be 4 to 6 numeric digits.');
      return;
    }
    if (orderDraft && !isValidRolePin(orderDraft)) {
      setSubTab('GENERAL');
      setPinError('Order KDS PIN must be 4 to 6 numeric digits.');
      return;
    }

    setUpiError('');
    setSaving(true);
    try {
      const currentEff = await resolveEffectiveRoleHashes(cafe.settings);
      const nextOwnerHash = ownerDraft
        ? await hashPin(ownerDraft)
        : currentEff.ownerHash;
      const nextCashierHash = cashierDraft
        ? await hashPin(cashierDraft)
        : currentEff.cashierHash;
      const nextOrderHash = orderDraft
        ? await hashPin(orderDraft)
        : currentEff.orderHash;

      if (nextOwnerHash === nextCashierHash) {
        setSubTab('GENERAL');
        setPinError('Owner PIN and Cashier PIN must be different.');
        setSaving(false);
        return;
      }

      const authVersion = currentEff.authVersion;
      const anyPinChanged = Boolean(ownerDraft || cashierDraft || orderDraft);

      // Keep the current Owner device remembered smoothly if they just updated their own Owner PIN
      if (ownerDraft) {
        const existingSession = getRememberedDeviceSession('admin');
        if (existingSession?.role === 'OWNER') {
          saveRememberedDeviceSession('admin', {
            role: 'OWNER',
            pinHash: nextOwnerHash,
            authVersion,
          });
        }
      }

      const cleanAccent = sanitizeBrandAccentHex(settings.brandAccentColor);
      const cleanTaxMode: TaxMode =
        settings.taxMode === 'INCLUSIVE' || settings.taxMode === 'NONE'
          ? settings.taxMode
          : 'EXCLUSIVE';
      const cleanGstRate =
        cleanTaxMode === 'NONE'
          ? 0
          : Math.max(0, Math.min(28, Number(settings.gstRatePercent) || 0));
      const cleanOwnerWhatsapp = (settings.ownerWhatsappNumber || '')
        .replace(/\D/g, '')
        .slice(0, 12);

      // 1. Write sensitive staff PIN hashes & owner WhatsApp ONLY to private staff config doc
      await updateCafePrivateDoc({
        staffAuth: {
          ownerPinHash: nextOwnerHash,
          cashierPinHash: nextCashierHash,
          orderPinHash: nextOrderHash,
          authVersion,
          updatedAt: anyPinChanged
            ? Date.now()
            : cafe.settings.staffAuth?.updatedAt || Date.now(),
        },
        ownerWhatsappNumber: cleanOwnerWhatsapp,
      });

      // 2. Write public storefront, tax, branding, and operational config to cafes/default_cafe
      await updateCafeDoc({
        settings: {
          ...cafe.settings,
          ...settings,
          tagline: (settings.tagline || '').trim(),
          logoUrl: trimmedLogoUrl,
          brandAccentColor: cleanAccent,
          taxMode: cleanTaxMode,
          gstRatePercent: cleanGstRate,
          defaultBaristaPrepMins: Math.max(
            3,
            Math.min(45, Math.round(Number(settings.defaultBaristaPrepMins) || 6))
          ),
          defaultKitchenPrepMins: Math.max(
            3,
            Math.min(45, Math.round(Number(settings.defaultKitchenPrepMins) || 12))
          ),
          upiId: trimmedUpiId,
          upiPayeeName: (settings.upiPayeeName || '').trim(),
          parcelChargeMode: settings.parcelChargeMode || 'PER_ITEM',
          parcelChargeAmount: Math.max(0, Number(settings.parcelChargeAmount) || 0),
          googleReviewUrl: trimmedReviewUrl,
          vipWhatsappTemplate:
            (settings.vipWhatsappTemplate || '').trim() ||
            DEFAULT_VIP_WHATSAPP_TEMPLATE,
          missingRegularWhatsappTemplate:
            (settings.missingRegularWhatsappTemplate || '').trim() ||
            DEFAULT_MISSING_REGULAR_WHATSAPP_TEMPLATE,
          onlineTakeawayEnabled: settings.onlineTakeawayEnabled !== false,
          onlineTakeawayApprovalMode:
            settings.onlineTakeawayApprovalMode || 'ADMIN_APPROVAL',
          storePhone: (settings.storePhone || '').replace(/[^\d+\s-]/g, '').trim(),
          googleMapsUrl: trimmedMapsUrl,
          aggregatorConfig: {
            enabled: settings.aggregatorConfig.enabled !== false,
            zomatoEnabled: settings.aggregatorConfig.zomatoEnabled !== false,
            swiggyEnabled: settings.aggregatorConfig.swiggyEnabled !== false,
            defaultMarkupPercent: Math.max(
              0,
              Math.min(100, Number(settings.aggregatorConfig.defaultMarkupPercent) || 0)
            ),
            zomatoCommissionPercent: Math.max(
              0,
              Math.min(60, Number(settings.aggregatorConfig.zomatoCommissionPercent) || 0)
            ),
            swiggyCommissionPercent: Math.max(
              0,
              Math.min(60, Number(settings.aggregatorConfig.swiggyCommissionPercent) || 0)
            ),
            applyParcelCharge: settings.aggregatorConfig.applyParcelCharge !== false,
          } satisfies AggregatorConfig,
        },
      });
      applyBrandAccentCssVars(cleanAccent);
      setNewOwnerPin('');
      setNewCashierPin('');
      setNewOrderPin('');
      setSavedToast(true);
      window.setTimeout(() => setSavedToast(false), 2500);
    } finally {
      setSaving(false);
    }
  };

  const handleBackfillSummaries = async () => {
    setBackfilling(true);
    setBackfillResult('');
    try {
      const res = await backfillPastBillsIntoSummariesOnce(500);
      setBackfillResult(
        `Synced ${res.billsScanned} paid bills & ${res.voidsScanned} voids into ${res.daysUpdated} daily summaries and ${res.customersUpdated} customer profiles.`
      );
    } catch (err) {
      console.error('Backfill failed:', err);
      setBackfillResult(
        'Could not complete sync. Please check Firestore connection and retry.'
      );
    } finally {
      setBackfilling(false);
    }
  };

  const handleSeedSampleOrders = async () => {
    setBackfilling(true);
    setBackfillResult('');
    try {
      const res = await seedSevenDaySampleOrdersOnce(cafe.menuItems);
      setBackfillResult(
        `Loaded ${res.billsSeeded} sample orders across ${res.daysSeeded} days (${res.customersSeeded} customers, ${res.voidsSeeded} voids). Open Analytics to explore.`
      );
    } catch (err) {
      console.error('Sample seed failed:', err);
      setBackfillResult(
        'Could not load sample orders. Please check connection and retry.'
      );
    } finally {
      setBackfilling(false);
    }
  };

  const origin =
    typeof window !== 'undefined'
      ? window.location.origin
      : 'https://brewos.pages.dev';

  return (
    <div className="space-y-5">
      {/* Header + 3 Sub-Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-[#1C1613]">Cafe Settings</h2>
          <p className="text-xs text-[#6E6359]">
            All configuration lives inside 1 shared Firestore document (0 extra reads)
          </p>
        </div>

        <div
          className="inline-flex items-center p-1 rounded-xl bg-[#EDE8DF] border border-[#E2DACD] overflow-x-auto max-w-full"
          role="tablist"
          aria-label="Settings sections"
        >
          {(
            [
              ['GENERAL', 'General', Sliders],
              ['PAYMENTS', 'Payments & Tax', CreditCard],
              ['AUTOMATION', 'Automation & Data', Database],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={subTab === id}
              onClick={() => setSubTab(id)}
              className={`min-h-[44px] px-3.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                subTab === id
                  ? 'bg-white text-[#1C1613] shadow-xs'
                  : 'text-[#6E6359] hover:text-[#1C1613]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Main Settings Form */}
      <form onSubmit={handleSaveSettings} className="space-y-5">
        {subTab === 'GENERAL' && (
          <div className="space-y-5">
            {/* Branding & Profile */}
            <section className="bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <ImageIcon className="w-5 h-5 text-[#9A4D1A]" />
                  <h3 className="text-base font-bold text-[#1C1613]">
                    Brand Identity &amp; Cafe Profile
                  </h3>
                </div>
                {savedToast && (
                  <span className="text-xs font-semibold text-[#15803D]">
                    Saved to cafe document!
                  </span>
                )}
              </div>

              {/* Live Logo / Monogram Crest Preview */}
              <div className="p-4 rounded-xl bg-[#FAF8F4] border border-[#EAE4D9] flex flex-wrap items-center gap-4">
                {trimmedLogoUrl && !logoPreviewFailed ? (
                  <img
                    src={trimmedLogoUrl}
                    alt={settings.cafeName || 'Cafe logo'}
                    onError={() => setLogoPreviewFailed(true)}
                    className="w-14 h-14 rounded-2xl object-cover border border-[#E2DACD] bg-white shrink-0"
                  />
                ) : (
                  <div className="w-14 h-14 rounded-2xl bg-[#1C1613] text-[#FBF9F5] font-display text-lg font-bold flex items-center justify-center border border-[#3A2D26] shrink-0">
                    {getCafeInitials(settings.cafeName)}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold text-[#1C1613] truncate">
                    {settings.cafeName || 'Your Cafe Name'}
                  </p>
                  <p className="text-xs text-[#6E6359] truncate mt-0.5">
                    {settings.tagline || 'Craft Coffee · Kitchen · Roastery'}
                  </p>
                  <p className="text-xs text-[#8C8277] mt-1">
                    Preview shown on the Guest QR Entry screen. Leave Logo URL blank for the monogram crest.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                <div>
                  <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                    Cafe / Restaurant Name
                  </label>
                  <input
                    type="text"
                    value={settings.cafeName}
                    onChange={(e) =>
                      setSettings({ ...settings, cafeName: e.target.value })
                    }
                    className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                    Hospitality Tagline
                  </label>
                  <input
                    type="text"
                    value={settings.tagline}
                    onChange={(e) =>
                      setSettings({ ...settings, tagline: e.target.value })
                    }
                    placeholder="e.g. Craft Coffee · Kitchen · Roastery"
                    className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5]"
                  />
                </div>

                <div className="md:col-span-2">
                  <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                    Logo Image URL (Optional)
                  </label>
                  <input
                    type="url"
                    value={settings.logoUrl}
                    onChange={(e) => {
                      setSettings({ ...settings, logoUrl: e.target.value });
                      setLogoPreviewFailed(false);
                    }}
                    placeholder="https://example.com/cafe-logo.png"
                    className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs font-mono"
                  />
                </div>

                <div className="md:col-span-2">
                  <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                    Address (Printed on Receipts)
                  </label>
                  <input
                    type="text"
                    value={settings.address}
                    onChange={(e) =>
                      setSettings({ ...settings, address: e.target.value })
                    }
                    className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                    GSTIN (Printed on Thermal Receipts)
                  </label>
                  <input
                    type="text"
                    value={settings.gstin}
                    onChange={(e) =>
                      setSettings({ ...settings, gstin: e.target.value })
                    }
                    className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                    Thermal Paper Width
                  </label>
                  <select
                    value={settings.receiptWidth}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        receiptWidth: e.target.value as '58mm' | '80mm',
                      })
                    }
                    className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs"
                  >
                    <option value="80mm">80mm (3-inch) Standard Thermal</option>
                    <option value="58mm">58mm (2-inch) Compact Bluetooth</option>
                  </select>
                </div>

                {/* Thermal Bluetooth / RawBT Test Print Strip */}
                <div className="md:col-span-2 rounded-xl border border-[#EAE4D9] bg-[#FAF8F4] p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-bold text-[#1C1613]">
                        Bluetooth Thermal Printer Test ({settings.receiptWidth})
                      </p>
                      <p className="text-xs text-[#6E6359]">
                        Android: select your Qplus 3-inch printer inside RawBT → Connection → Bluetooth. Desktop/Chrome: use Direct Bluetooth or COM Port.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={testPrintBusy}
                      onClick={() => void handleTestRawBtPrint()}
                      className="min-h-[42px] px-3.5 rounded-xl bg-[#9A4D1A] hover:bg-[#7F3D13] disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5"
                    >
                      <Bluetooth className="w-3.5 h-3.5" />
                      <span>{testPrintBusy ? 'Sending...' : 'Test RawBT Print'}</span>
                    </button>
                    {printerCaps.supportsWebBluetooth && (
                      <button
                        type="button"
                        disabled={testPrintBusy}
                        onClick={() => void handleTestDirectBtPrint()}
                        className="min-h-[42px] px-3.5 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] disabled:opacity-50 text-[#1C1613] text-xs font-semibold flex items-center gap-1.5"
                      >
                        <Bluetooth className="w-3.5 h-3.5 text-[#9A4D1A]" />
                        <span>Test Direct Bluetooth (BLE)</span>
                      </button>
                    )}
                    {printerCaps.supportsWebSerial && (
                      <button
                        type="button"
                        disabled={testPrintBusy}
                        onClick={() => void handleTestSerialPrint()}
                        className="min-h-[42px] px-3.5 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] disabled:opacity-50 text-[#1C1613] text-xs font-semibold flex items-center gap-1.5"
                      >
                        <Printer className="w-3.5 h-3.5 text-[#9A4D1A]" />
                        <span>Test Bluetooth COM Port</span>
                      </button>
                    )}
                  </div>
                  {testPrintFeedback && (
                    <p
                      role="status"
                      className={`text-xs font-medium rounded-lg px-3 py-2 border ${
                        testPrintFeedback.tone === 'success'
                          ? 'bg-[#ECFDF5] border-emerald-200 text-[#14532D]'
                          : testPrintFeedback.tone === 'warn'
                          ? 'bg-[#FFFBEB] border-amber-200 text-[#92400E]'
                          : 'bg-rose-50 border-rose-200 text-[#991B1B]'
                      }`}
                    >
                      {testPrintFeedback.message}
                    </p>
                  )}
                </div>
              </div>

              {/* White-Label Brand Accent Color */}
              <div className="pt-4 border-t border-[#EAE4D9] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Palette className="w-4 h-4 text-brand-accent shrink-0" />
                    <div>
                      <h4 className="text-sm font-bold text-[#1C1613]">
                        Brand Accent Color (White-Label Theme)
                      </h4>
                      <p className="text-xs text-[#6E6359]">
                        Instantly themes Customer Menu buttons, badges, and Admin primary actions.
                      </p>
                    </div>
                  </div>
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-brand-accent text-white text-xs font-bold">
                    Live Button Preview
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {BRAND_ACCENT_PRESETS.map((preset) => {
                    const active =
                      sanitizeBrandAccentHex(settings.brandAccentColor) === preset.hex;
                    return (
                      <button
                        key={preset.hex}
                        type="button"
                        onClick={() => {
                          setSettings({ ...settings, brandAccentColor: preset.hex });
                          applyBrandAccentCssVars(preset.hex);
                        }}
                        className={`min-h-[44px] px-3 rounded-xl border text-xs font-semibold flex items-center gap-2 transition-colors ${
                          active
                            ? 'border-[#1C1613] bg-[#FAF8F4] text-[#1C1613] ring-1 ring-[#1C1613]'
                            : 'border-[#E2DACD] bg-white text-[#6E6359] hover:text-[#1C1613]'
                        }`}
                      >
                        <span
                          className="w-4 h-4 rounded-full border border-black/15 shrink-0"
                          style={{ backgroundColor: preset.hex }}
                        />
                        <span>{preset.name}</span>
                      </button>
                    );
                  })}

                  <label className="min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs font-semibold text-[#1C1613] inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="color"
                      value={sanitizeBrandAccentHex(settings.brandAccentColor)}
                      onChange={(e) => {
                        const hex = sanitizeBrandAccentHex(e.target.value);
                        setSettings({ ...settings, brandAccentColor: hex });
                        applyBrandAccentCssVars(hex);
                      }}
                      aria-label="Custom brand accent color"
                      className="w-6 h-6 rounded border-0 bg-transparent cursor-pointer"
                    />
                    <span className="font-mono uppercase">
                      {sanitizeBrandAccentHex(settings.brandAccentColor)}
                    </span>
                  </label>
                </div>
              </div>
            </section>

            {/* Security PINs & Station Prep Defaults */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <section className="bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <ShieldCheck className="w-5 h-5 text-[#9A4D1A] shrink-0" />
                    <h3 className="text-base font-bold text-[#1C1613] truncate">
                      Staff Portal Access (4–6 Digit PINs)
                    </h3>
                  </div>
                </div>

                {anyUsingDefaultPin && (
                  <div className="rounded-xl bg-[#FFFBEB] border border-amber-200 px-3.5 py-2.5 flex items-start gap-2 text-xs text-[#92400E]">
                    <AlertTriangle className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" />
                    <span>
                      One or more staff roles are still using initial default PINs. Set custom 4–6 digit PINs below to secure your tablets.
                    </span>
                  </div>
                )}

                <div className="space-y-3">
                  {/* Owner PIN */}
                  <div className="p-3.5 rounded-xl bg-[#FAF8F4] border border-[#EAE4D9] space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-xs font-bold text-[#1C1613]">
                        Owner PIN (Full Access)
                      </label>
                      <span
                        className={`text-[11px] font-semibold ${
                          effectiveHashes?.usingDefaultOwner
                            ? 'text-[#B45309]'
                            : 'text-[#15803D]'
                        }`}
                      >
                        {effectiveHashes?.usingDefaultOwner ? 'Default active' : 'Custom PIN set'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type={showOwnerPin ? 'text' : 'password'}
                        inputMode="numeric"
                        maxLength={6}
                        value={newOwnerPin}
                        onChange={(e) => {
                          setNewOwnerPin(e.target.value.replace(/\D/g, '').slice(0, 6));
                          setPinError('');
                        }}
                        placeholder="Enter new 4–6 digit PIN (blank = keep)"
                        className="flex-1 min-w-0 min-h-[44px] px-3 rounded-xl bg-white border border-[#E2DACD] font-mono text-sm tracking-[0.15em] tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={() => setShowOwnerPin((v) => !v)}
                        aria-label={showOwnerPin ? 'Hide Owner PIN' : 'Show Owner PIN'}
                        className="min-h-[44px] min-w-[44px] rounded-xl border border-[#E2DACD] bg-white hover:bg-[#F3EFE8] flex items-center justify-center text-[#6E6359] shrink-0"
                      >
                        {showOwnerPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  {/* Cashier PIN */}
                  <div className="p-3.5 rounded-xl bg-[#FAF8F4] border border-[#EAE4D9] space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-xs font-bold text-[#1C1613]">
                        Cashier PIN (Admin Live Tables &amp; Z-Report)
                      </label>
                      <span
                        className={`text-[11px] font-semibold ${
                          effectiveHashes?.usingDefaultCashier
                            ? 'text-[#B45309]'
                            : 'text-[#15803D]'
                        }`}
                      >
                        {effectiveHashes?.usingDefaultCashier ? 'Default active' : 'Custom PIN set'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type={showCashierPin ? 'text' : 'password'}
                        inputMode="numeric"
                        maxLength={6}
                        value={newCashierPin}
                        onChange={(e) => {
                          setNewCashierPin(e.target.value.replace(/\D/g, '').slice(0, 6));
                          setPinError('');
                        }}
                        placeholder="Enter new 4–6 digit PIN (blank = keep)"
                        className="flex-1 min-w-0 min-h-[44px] px-3 rounded-xl bg-white border border-[#E2DACD] font-mono text-sm tracking-[0.15em] tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={() => setShowCashierPin((v) => !v)}
                        aria-label={showCashierPin ? 'Hide Cashier PIN' : 'Show Cashier PIN'}
                        className="min-h-[44px] min-w-[44px] rounded-xl border border-[#E2DACD] bg-white hover:bg-[#F3EFE8] flex items-center justify-center text-[#6E6359] shrink-0"
                      >
                        {showCashierPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  {/* Order KDS PIN */}
                  <div className="p-3.5 rounded-xl bg-[#FAF8F4] border border-[#EAE4D9] space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-xs font-bold text-[#1C1613]">
                        Order KDS PIN (Kitchen &amp; Bar Display)
                      </label>
                      <span
                        className={`text-[11px] font-semibold ${
                          effectiveHashes?.usingDefaultOrder
                            ? 'text-[#B45309]'
                            : 'text-[#15803D]'
                        }`}
                      >
                        {effectiveHashes?.usingDefaultOrder ? 'Default active' : 'Custom PIN set'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type={showOrderPin ? 'text' : 'password'}
                        inputMode="numeric"
                        maxLength={6}
                        value={newOrderPin}
                        onChange={(e) => {
                          setNewOrderPin(e.target.value.replace(/\D/g, '').slice(0, 6));
                          setPinError('');
                        }}
                        placeholder="Enter new 4–6 digit PIN (blank = keep)"
                        className="flex-1 min-w-0 min-h-[44px] px-3 rounded-xl bg-white border border-[#E2DACD] font-mono text-sm tracking-[0.15em] tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={() => setShowOrderPin((v) => !v)}
                        aria-label={showOrderPin ? 'Hide Order KDS PIN' : 'Show Order KDS PIN'}
                        className="min-h-[44px] min-w-[44px] rounded-xl border border-[#E2DACD] bg-white hover:bg-[#F3EFE8] flex items-center justify-center text-[#6E6359] shrink-0"
                      >
                        {showOrderPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                </div>

                {pinError && (
                  <p className="text-xs font-semibold text-[#B91C1C] bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
                    {pinError}
                  </p>
                )}

                <div className="pt-2 border-t border-[#EAE4D9] flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-[#6E6359]">
                    PIN hashes &amp; Owner WhatsApp are stored in staff-only private config.
                  </p>
                  <button
                    type="button"
                    disabled={revokingDevices}
                    onClick={() => void handleForceReLoginAllDevices()}
                    className="min-h-[44px] px-3.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 disabled:opacity-45 text-[#B91C1C] text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>
                      {revokingDevices ? 'Revoking...' : 'Force Re-Login All Devices'}
                    </span>
                  </button>
                </div>
                {revokedToast && (
                  <p className="text-xs font-semibold text-[#15803D]">{revokedToast}</p>
                )}

                {IS_FIREBASE_LIVE && (
                  <div className="pt-3 border-t border-[#EAE4D9] space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-bold text-[#1C1613]">
                          Firebase Device Authorization
                        </p>
                        <p className="text-[11px] text-[#6E6359]">
                          Sign this tablet out of the staff Firebase account (requires Email &amp; Password to re-authorize).
                        </p>
                      </div>
                      {!confirmDeauthorize ? (
                        <button
                          type="button"
                          onClick={() => setConfirmDeauthorize(true)}
                          className="min-h-[44px] px-3.5 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-xs font-semibold text-[#6E6359] hover:text-[#1C1613] whitespace-nowrap shrink-0"
                        >
                          Deauthorize Device
                        </button>
                      ) : (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setConfirmDeauthorize(false)}
                            className="min-h-[44px] px-3 rounded-xl border border-[#D8D0C3] bg-white text-xs font-semibold text-[#1C1613]"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={deauthorizing}
                            onClick={() => void handleDeauthorizeThisDevice()}
                            className="min-h-[44px] px-3.5 rounded-xl bg-[#B91C1C] hover:bg-[#991B1B] text-white text-xs font-bold whitespace-nowrap"
                          >
                            {deauthorizing ? 'Signing Out...' : 'Confirm Sign Out'}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </section>

              <section className="bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-4">
                <div className="flex items-center gap-2">
                  <Clock className="w-5 h-5 text-[#9A4D1A]" />
                  <h3 className="text-base font-bold text-[#1C1613]">
                    Default Station Prep Estimates
                  </h3>
                </div>
                <p className="text-xs text-[#6E6359]">
                  Shown on the Customer Live Tracker during early hours before 3 tickets complete today; after 3 tickets, BrewOS automatically switches to today&apos;s live station average.
                </p>

                <div className="grid grid-cols-2 gap-3">
                  <div className="p-3.5 rounded-xl bg-[#FAF8F4] border border-[#EAE4D9] space-y-1.5">
                    <label className="block text-xs font-bold text-[#1C1613]">
                      Barista (mins)
                    </label>
                    <input
                      type="number"
                      min={3}
                      max={45}
                      value={settings.defaultBaristaPrepMins}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          defaultBaristaPrepMins: Number(e.target.value) || 6,
                        })
                      }
                      className="w-full min-h-[44px] px-3 rounded-xl bg-white border border-[#E2DACD] font-mono text-base tabular-nums"
                    />
                  </div>

                  <div className="p-3.5 rounded-xl bg-[#FAF8F4] border border-[#EAE4D9] space-y-1.5">
                    <label className="block text-xs font-bold text-[#1C1613]">
                      Kitchen (mins)
                    </label>
                    <input
                      type="number"
                      min={3}
                      max={45}
                      value={settings.defaultKitchenPrepMins}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          defaultKitchenPrepMins: Number(e.target.value) || 12,
                        })
                      }
                      className="w-full min-h-[44px] px-3 rounded-xl bg-white border border-[#E2DACD] font-mono text-base tabular-nums"
                    />
                  </div>
                </div>
              </section>
            </div>
          </div>
        )}

        {subTab === 'PAYMENTS' && (
          <div className="space-y-5">
            {/* Indian GST & Tax Engine */}
            <section className="bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Percent className="w-5 h-5 text-brand-accent shrink-0" />
                  <div>
                    <h3 className="text-base font-bold text-[#1C1613]">
                      Indian GST &amp; Tax Engine
                    </h3>
                    <p className="text-xs text-[#6E6359]">
                      Applies across Customer Menu, Admin POS, Receipts, and CA GST Exports. Tax-exempt items (e.g. MRP water) stay at 0%.
                    </p>
                  </div>
                </div>
                {savedToast && (
                  <span className="text-xs font-semibold text-[#15803D]">
                    Saved!
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                {(
                  [
                    {
                      mode: 'EXCLUSIVE' as const,
                      title: 'GST Exclusive (Add on top)',
                      desc: 'Adds CGST + SGST above menu prices (standard café billing).',
                    },
                    {
                      mode: 'INCLUSIVE' as const,
                      title: 'GST Inclusive (In price)',
                      desc: 'Menu prices already include GST; back-calculates Taxable Value.',
                    },
                    {
                      mode: 'NONE' as const,
                      title: 'Non-GST / Composition (0%)',
                      desc: 'No GST charged; suppresses CGST/SGST lines on receipts.',
                    },
                  ] as const
                ).map((opt) => {
                  const selected = settings.taxMode === opt.mode;
                  return (
                    <button
                      key={opt.mode}
                      type="button"
                      onClick={() =>
                        setSettings({
                          ...settings,
                          taxMode: opt.mode,
                          gstRatePercent:
                            opt.mode === 'NONE'
                              ? 0
                              : settings.gstRatePercent > 0
                              ? settings.gstRatePercent
                              : 5,
                        })
                      }
                      className={`p-3.5 rounded-xl border text-left transition-colors ${
                        selected
                          ? 'bg-brand-accent-soft border-brand-accent'
                          : 'bg-[#FBF9F5] border-[#E2DACD] hover:bg-[#F3EFE8]'
                      }`}
                    >
                      <p className="text-xs font-bold text-[#1C1613]">{opt.title}</p>
                      <p className="text-[11px] text-[#6E6359] mt-0.5">{opt.desc}</p>
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-center pt-1">
                <div className="lg:col-span-7 space-y-2">
                  <label className="block text-xs font-bold text-[#1C1613]">
                    GST Rate (%) — Split Equally into CGST + SGST
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    {[0, 5, 12, 18].map((rate) => (
                      <button
                        key={rate}
                        type="button"
                        disabled={settings.taxMode === 'NONE'}
                        onClick={() =>
                          setSettings({ ...settings, gstRatePercent: rate })
                        }
                        className={`min-h-[44px] px-3.5 rounded-xl border font-mono text-xs font-bold tabular-nums disabled:opacity-40 transition-colors ${
                          settings.gstRatePercent === rate &&
                          settings.taxMode !== 'NONE'
                            ? 'bg-[#1C1613] border-[#1C1613] text-white'
                            : 'bg-[#FBF9F5] border-[#E2DACD] text-[#1C1613] hover:bg-[#F3EFE8]'
                        }`}
                      >
                        {rate}%
                      </button>
                    ))}
                    <div className="flex items-center gap-1.5">
                      <input
                        type="number"
                        min={0}
                        max={28}
                        step="0.5"
                        disabled={settings.taxMode === 'NONE'}
                        value={settings.taxMode === 'NONE' ? 0 : settings.gstRatePercent}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            gstRatePercent: Math.max(
                              0,
                              Math.min(28, Number(e.target.value) || 0)
                            ),
                          })
                        }
                        aria-label="Custom GST rate percentage"
                        className="w-24 min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] disabled:opacity-40 font-mono text-sm tabular-nums"
                      />
                      <span className="text-xs text-[#6E6359] font-mono whitespace-nowrap">
                        {settings.taxMode === 'NONE'
                          ? 'No GST'
                          : `CGST ${formatHalfGstRate(settings.gstRatePercent)} + SGST ${formatHalfGstRate(settings.gstRatePercent)}`}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Live ₹200 Sample Preview */}
                {(() => {
                  const sample = calculateGstTotals(
                    [{ unit_price: 200, quantity: 1 }],
                    'NONE',
                    0,
                    0,
                    {
                      taxMode: settings.taxMode,
                      gstRatePercent:
                        settings.taxMode === 'NONE' ? 0 : settings.gstRatePercent,
                    }
                  );
                  return (
                    <div className="lg:col-span-5 rounded-xl bg-[#FAF8F4] border border-[#EAE4D9] p-3.5 space-y-1 text-xs">
                      <p className="font-bold text-[#1C1613] mb-1">
                        Live Sample (₹200 Menu Item)
                      </p>
                      <div className="flex justify-between text-[#6E6359]">
                        <span>Taxable Value</span>
                        <span className="font-mono tabular-nums text-[#1C1613]">
                          {formatINR(sample.taxable_value)}
                        </span>
                      </div>
                      {settings.taxMode !== 'NONE' && (
                        <div className="flex justify-between text-[#6E6359]">
                          <span>
                            CGST + SGST ({settings.gstRatePercent}%)
                          </span>
                          <span className="font-mono tabular-nums text-[#1C1613]">
                            {formatINR(sample.cgst_amount + sample.sgst_amount)}
                          </span>
                        </div>
                      )}
                      <div className="flex justify-between font-bold text-[#1C1613] pt-1 border-t border-[#E2DACD]">
                        <span>Customer Pays</span>
                        <span className="font-mono tabular-nums">
                          {formatINR(sample.total)}
                        </span>
                      </div>
                    </div>
                  );
                })()}
              </div>
            </section>

            {/* Merchant UPI Settings */}
            <section className="bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-bold text-[#1C1613]">
                    Merchant UPI Settings (Dynamic Payment QR)
                  </h3>
                  <p className="text-xs text-[#6E6359] mt-0.5">
                    0% gateway fee. Generates exact-amount UPI QR codes in Admin Settlement and Customer Tracker.
                  </p>
                </div>
                {savedToast && (
                  <span className="text-xs font-semibold text-[#15803D]">
                    Saved!
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                <div className="lg:col-span-7 space-y-3">
                  <div>
                    <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                      Merchant UPI ID (VPA)
                    </label>
                    <input
                      type="text"
                      value={settings.upiId || ''}
                      onChange={(e) => {
                        setSettings({ ...settings, upiId: e.target.value });
                        if (upiError) setUpiError('');
                      }}
                      placeholder="e.g. merchant@okaxis or cafe.pos@upi"
                      className={`w-full min-h-[44px] px-3 rounded-xl border bg-[#FBF9F5] font-mono text-sm outline-none ${
                        hasInvalidUpi || upiError
                          ? 'border-[#B91C1C]'
                          : 'border-[#E2DACD] focus:border-[#9A4D1A]'
                      }`}
                    />
                    {(hasInvalidUpi || upiError) && (
                      <p className="text-xs font-medium text-[#B91C1C] mt-1">
                        {upiError ||
                          'UPI ID must contain "@" (e.g. merchant@okaxis).'}
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                      UPI Payee Display Name (Optional)
                    </label>
                    <input
                      type="text"
                      value={settings.upiPayeeName || ''}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          upiPayeeName: e.target.value,
                        })
                      }
                      placeholder={`Defaults to "${settings.cafeName || 'BrewOS Cafe'}"`}
                      className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-sm outline-none focus:border-[#9A4D1A]"
                    />
                  </div>
                </div>

                <div className="lg:col-span-5">
                  {isValidUpiId(trimmedUpiId) ? (
                    <UpiQrCard
                      upiId={trimmedUpiId}
                      payeeName={getEffectiveUpiPayeeName(settings)}
                      amount={100}
                      billId="#TEST"
                      heading="Live Test QR Preview"
                      compact
                    />
                  ) : (
                    <div className="rounded-xl border border-dashed border-[#D8D0C3] bg-[#FAF8F4] p-4 text-center space-y-1">
                      <p className="text-xs font-semibold text-[#1C1613]">
                        Live Test QR Preview
                      </p>
                      <p className="text-xs text-[#6E6359]">
                        Enter a valid UPI ID with <span className="font-mono">@</span> to preview a ₹100 test QR code.
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </section>

            {/* Checkout Flow & Takeaway Parcel Packaging */}
            <section className="bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-4">
              <h3 className="text-base font-bold text-[#1C1613]">
                Default Payment Flow &amp; Parcel Packaging Charges
              </h3>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                    Default Customer Payment Mode
                  </label>
                  <select
                    value={settings.paymentMode}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        paymentMode: e.target.value as
                          | 'PAY_AT_COUNTER'
                          | 'PREPAID_UPI_DEMO',
                      })
                    }
                    className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs font-medium"
                  >
                    <option value="PAY_AT_COUNTER">
                      Pay at Counter (Postpaid)
                    </option>
                    <option value="PREPAID_UPI_DEMO">Prepaid UPI Demo</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                    Takeaway Parcel Charge Mode
                  </label>
                  <select
                    value={settings.parcelChargeMode}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        parcelChargeMode: e.target.value as ParcelChargeMode,
                      })
                    }
                    className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs font-medium"
                  >
                    <option value="PER_ITEM">Per Item (₹ × item quantity)</option>
                    <option value="FLAT">Flat Once per Bill</option>
                    <option value="NONE">None (₹0 Packaging)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                    Parcel Charge Amount (₹)
                  </label>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    disabled={settings.parcelChargeMode === 'NONE'}
                    value={settings.parcelChargeAmount}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        parcelChargeAmount: Math.max(
                          0,
                          Number(e.target.value) || 0
                        ),
                      })
                    }
                    className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] disabled:opacity-50 font-mono text-sm tabular-nums"
                  />
                </div>
              </div>
            </section>

            {/* Delivery Aggregators (Zomato & Swiggy — Manual Channel Mode) */}
            <section className="bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Bike className="w-5 h-5 text-[#E23744] shrink-0" />
                  <div>
                    <h3 className="text-base font-bold text-[#1C1613]">
                      Delivery Aggregators (Zomato &amp; Swiggy)
                    </h3>
                    <p className="text-xs text-[#6E6359]">
                      ₹0/month Manual Channel Mode · Isolated from Cash Drawer &amp; auto-tagged u/s 9(5) CGST Act.
                    </p>
                  </div>
                </div>
                <label className="inline-flex items-center gap-2 min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FAF8F4] text-xs font-bold text-[#1C1613] cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={settings.aggregatorConfig.enabled}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        aggregatorConfig: {
                          ...settings.aggregatorConfig,
                          enabled: e.target.checked,
                        },
                      })
                    }
                    className="w-4 h-4 accent-[#E23744]"
                  />
                  <span>
                    {settings.aggregatorConfig.enabled ? 'Enabled' : 'Hidden in POS'}
                  </span>
                </label>
              </div>

              {settings.aggregatorConfig.enabled && (
                <div className="space-y-4">
                  {/* Channel Toggles */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="flex items-center justify-between gap-3 p-3.5 rounded-xl border border-[#EAE4D9] bg-[#FAF8F4] cursor-pointer">
                      <div className="flex items-center gap-2.5">
                        <span className="px-2 py-0.5 rounded-md bg-[#E23744] text-white text-[11px] font-bold">
                          ZOMATO
                        </span>
                        <span className="text-xs font-semibold text-[#1C1613]">
                          Accept Zomato Orders
                        </span>
                      </div>
                      <input
                        type="checkbox"
                        checked={settings.aggregatorConfig.zomatoEnabled}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            aggregatorConfig: {
                              ...settings.aggregatorConfig,
                              zomatoEnabled: e.target.checked,
                            },
                          })
                        }
                        className="w-4 h-4 accent-[#E23744]"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-3 p-3.5 rounded-xl border border-[#EAE4D9] bg-[#FAF8F4] cursor-pointer">
                      <div className="flex items-center gap-2.5">
                        <span className="px-2 py-0.5 rounded-md bg-[#FC8019] text-white text-[11px] font-bold">
                          SWIGGY
                        </span>
                        <span className="text-xs font-semibold text-[#1C1613]">
                          Accept Swiggy Orders
                        </span>
                      </div>
                      <input
                        type="checkbox"
                        checked={settings.aggregatorConfig.swiggyEnabled}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            aggregatorConfig: {
                              ...settings.aggregatorConfig,
                              swiggyEnabled: e.target.checked,
                            },
                          })
                        }
                        className="w-4 h-4 accent-[#FC8019]"
                      />
                    </label>
                  </div>

                  {/* Markup & Commission Inputs */}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
                    <div>
                      <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                        Default Menu Markup (%)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step={1}
                        value={settings.aggregatorConfig.defaultMarkupPercent}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            aggregatorConfig: {
                              ...settings.aggregatorConfig,
                              defaultMarkupPercent: Math.max(
                                0,
                                Math.min(100, Number(e.target.value) || 0)
                              ),
                            },
                          })
                        }
                        className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-sm tabular-nums"
                      />
                      <p className="text-[11px] text-[#6E6359] mt-1 font-mono tabular-nums">
                        ₹200 dine-in →{' '}
                        {formatINR(
                          Math.round(
                            200 *
                              (1 +
                                (Number(settings.aggregatorConfig.defaultMarkupPercent) ||
                                  0) /
                                  100)
                          )
                        )}{' '}
                        on apps
                      </p>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                        Zomato Est. Commission (%)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={60}
                        step={0.5}
                        value={settings.aggregatorConfig.zomatoCommissionPercent}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            aggregatorConfig: {
                              ...settings.aggregatorConfig,
                              zomatoCommissionPercent: Math.max(
                                0,
                                Math.min(60, Number(e.target.value) || 0)
                              ),
                            },
                          })
                        }
                        className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-sm tabular-nums"
                      />
                      <p className="text-[11px] text-[#6E6359] mt-1">
                        Used for weekly bank payout estimate
                      </p>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-[#6E6359] mb-1">
                        Swiggy Est. Commission (%)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={60}
                        step={0.5}
                        value={settings.aggregatorConfig.swiggyCommissionPercent}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            aggregatorConfig: {
                              ...settings.aggregatorConfig,
                              swiggyCommissionPercent: Math.max(
                                0,
                                Math.min(60, Number(e.target.value) || 0)
                              ),
                            },
                          })
                        }
                        className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-sm tabular-nums"
                      />
                      <p className="text-[11px] text-[#6E6359] mt-1">
                        Snapshotted on each settled order
                      </p>
                    </div>
                  </div>

                  {/* Packaging Inheritance */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#EAE4D9]">
                    <label className="inline-flex items-center gap-2.5 text-xs font-semibold text-[#1C1613] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={settings.aggregatorConfig.applyParcelCharge}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            aggregatorConfig: {
                              ...settings.aggregatorConfig,
                              applyParcelCharge: e.target.checked,
                            },
                          })
                        }
                        className="w-4 h-4 accent-[#9A4D1A]"
                      />
                      <span>
                        Apply cafe parcel packaging charge to Zomato &amp; Swiggy orders by default (cashier can waive in 1 tap)
                      </span>
                    </label>
                    <p className="text-[11px] text-[#6E6359]">
                      Never shown to dine-in QR or direct takeaway guests.
                    </p>
                  </div>
                </div>
              )}
            </section>
          </div>
        )}

        {subTab === 'AUTOMATION' && (
          <div className="space-y-5">
            {/* Public Online Takeaway Self-Ordering Controls */}
            <section className="bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Store className="w-5 h-5 text-[#9A4D1A]" />
                  <div>
                    <h3 className="text-base font-bold text-[#1C1613]">
                      Online Takeaway Self-Ordering (Root URL)
                    </h3>
                    <p className="text-xs text-[#6E6359]">
                      Controls public takeaway ordering at {origin}/ (Pay at counter upon pickup)
                    </p>
                  </div>
                </div>
                <label className="inline-flex items-center gap-2 min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FAF8F4] text-xs font-bold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.onlineTakeawayEnabled !== false}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        onlineTakeawayEnabled: e.target.checked,
                      })
                    }
                    className="w-4 h-4 accent-[#9A4D1A]"
                  />
                  <span>
                    {settings.onlineTakeawayEnabled !== false
                      ? 'Accepting Orders'
                      : 'Paused'}
                  </span>
                </label>
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-bold text-[#1C1613]">
                  Online Takeaway Fulfillment Mode
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {(
                    [
                      {
                        mode: 'ADMIN_APPROVAL' as const,
                        title: 'Confirm in Admin First (Anti-Spam)',
                        desc: 'New online takeaways wait in Admin until staff tap Accept & Send to Kitchen.',
                      },
                      {
                        mode: 'AUTO_KITCHEN' as const,
                        title: 'Send Straight to Kitchen (Auto-Accept)',
                        desc: 'Online takeaways dispatch directly to Barista/Kitchen KDS immediately.',
                      },
                    ] as const
                  ).map((opt) => {
                    const selected =
                      (settings.onlineTakeawayApprovalMode ?? 'ADMIN_APPROVAL') ===
                      opt.mode;
                    return (
                      <button
                        key={opt.mode}
                        type="button"
                        onClick={() =>
                          setSettings({
                            ...settings,
                            onlineTakeawayApprovalMode: opt.mode,
                          })
                        }
                        className={`p-3.5 rounded-xl border text-left transition-colors ${
                          selected
                            ? 'bg-[#FAF3EC] border-[#9A4D1A]'
                            : 'bg-[#FBF9F5] border-[#E2DACD] hover:bg-[#F3EFE8]'
                        }`}
                      >
                        <p className="text-xs font-bold text-[#1C1613]">{opt.title}</p>
                        <p className="text-xs text-[#6E6359] mt-0.5">{opt.desc}</p>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-[#EAE4D9]">
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-[#1C1613]">
                    Store Phone (Call Cafe Button on Pickup Pass)
                  </label>
                  <input
                    type="tel"
                    value={settings.storePhone || ''}
                    onChange={(e) =>
                      setSettings({ ...settings, storePhone: e.target.value })
                    }
                    placeholder="e.g. +91 98450 11223"
                    className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-sm outline-none focus:border-[#9A4D1A]"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-[#1C1613]">
                    Google Maps Directions Link (Optional)
                  </label>
                  <input
                    type="url"
                    value={settings.googleMapsUrl || ''}
                    onChange={(e) => {
                      setSettings({ ...settings, googleMapsUrl: e.target.value });
                      if (mapsUrlError) setMapsUrlError('');
                    }}
                    placeholder="https://maps.google.com/?q=..."
                    className={`w-full min-h-[44px] px-3 rounded-xl border bg-[#FBF9F5] text-xs outline-none ${
                      hasInvalidMapsUrl || mapsUrlError
                        ? 'border-[#B91C1C]'
                        : 'border-[#E2DACD] focus:border-[#9A4D1A]'
                    }`}
                  />
                  {(hasInvalidMapsUrl || mapsUrlError) && (
                    <p className="text-xs font-medium text-[#B91C1C]">
                      {mapsUrlError || 'Link must start with https:// or http://.'}
                    </p>
                  )}
                </div>
              </div>
            </section>

            {/* WhatsApp Z-Report, Google Review & CRM Templates */}
            <section className="bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-base font-bold text-[#1C1613]">
                  WhatsApp Reports, Reviews &amp; Guest Templates
                </h3>
                {savedToast && (
                  <span className="text-xs font-semibold text-[#15803D]">
                    Saved!
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-[#1C1613]">
                    Owner WhatsApp Number (Day-End Z-Report)
                  </label>
                  <div className="flex items-center gap-2">
                    <span className="min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FAF8F4] font-mono text-xs font-semibold text-[#6E6359] flex items-center shrink-0">
                      +91
                    </span>
                    <input
                      type="tel"
                      inputMode="numeric"
                      maxLength={10}
                      value={settings.ownerWhatsappNumber || ''}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          ownerWhatsappNumber: e.target.value
                            .replace(/\D/g, '')
                            .slice(0, 10),
                        })
                      }
                      placeholder="10-digit mobile number"
                      className="flex-1 min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] font-mono text-sm tabular-nums outline-none focus:border-[#9A4D1A]"
                    />
                  </div>
                  <p className="text-xs text-[#6E6359]">
                    Pre-fills the 1-tap Z-Report WhatsApp recipient for closing shifts.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-[#1C1613]">
                    Google Maps Review Link (Post-Payment Nudge)
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="url"
                      value={settings.googleReviewUrl || ''}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          googleReviewUrl: e.target.value,
                        })
                      }
                      placeholder="https://g.page/r/.../review"
                      className="flex-1 min-w-0 min-h-[44px] px-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs outline-none focus:border-[#9A4D1A]"
                    />
                    {isReviewUrlTestable ? (
                      <a
                        href={trimmedReviewUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="min-h-[44px] px-3 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-xs font-semibold text-[#1C1613] flex items-center gap-1.5 whitespace-nowrap shrink-0"
                      >
                        <span>Test Link</span>
                        <ExternalLink className="w-3.5 h-3.5 text-[#9A4D1A]" />
                      </a>
                    ) : (
                      <span className="min-h-[44px] px-3 rounded-xl border border-[#EAE4D9] bg-[#FAF8F4] text-xs font-semibold text-[#8C8277] flex items-center whitespace-nowrap shrink-0">
                        Test Link
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[#6E6359]">
                    Shown on the post-payment Thank You card and appended to WhatsApp bills.
                  </p>
                </div>
              </div>

              <div className="pt-4 border-t border-[#EAE4D9] space-y-3">
                <div>
                  <h4 className="text-sm font-bold text-[#1C1613]">
                    VIP &amp; Missing Regulars WhatsApp Templates
                  </h4>
                  <p className="text-xs text-[#6E6359] mt-0.5">
                    Used by 1-tap outreach buttons in Analytics → VIP &amp; Retention. Placeholders:{' '}
                    <span className="font-mono text-[#1C1613]">{'{name}'}</span> and{' '}
                    <span className="font-mono text-[#1C1613]">{'{cafeName}'}</span>.
                  </p>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="block text-xs font-semibold text-[#6E6359]">
                      Top VIP Regulars Message
                    </label>
                    <textarea
                      rows={3}
                      value={settings.vipWhatsappTemplate || ''}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          vipWhatsappTemplate: e.target.value,
                        })
                      }
                      className="w-full p-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs outline-none focus:border-[#9A4D1A]"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="block text-xs font-semibold text-[#6E6359]">
                      Missing Regulars (21+ Days Inactive) Message
                    </label>
                    <textarea
                      rows={3}
                      value={settings.missingRegularWhatsappTemplate || ''}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          missingRegularWhatsappTemplate: e.target.value,
                        })
                      }
                      className="w-full p-3 rounded-xl border border-[#E2DACD] bg-[#FBF9F5] text-xs outline-none focus:border-[#9A4D1A]"
                    />
                  </div>
                </div>
              </div>
            </section>
          </div>
        )}

        {/* Shared Save Button */}
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving || hasInvalidUpi}
            className="min-h-[46px] px-6 rounded-xl bg-[#1C1613] hover:bg-[#322721] disabled:opacity-45 text-white text-sm font-bold"
          >
            {saving ? 'Saving Settings...' : 'Save Settings'}
          </button>
        </div>
      </form>

      {/* Data Backfill & Live Sync Health (shown inside Automation & Data sub-tab) */}
      {subTab === 'AUTOMATION' && (
        <div className="space-y-5">
          {/* Owner Backfill Utility */}
          <section className="bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <Database className="w-5 h-5 text-[#9A4D1A] mt-0.5 shrink-0" />
                <div>
                  <h3 className="text-base font-bold text-[#1C1613]">
                    Sync Past Bills into Summaries
                  </h3>
                  <p className="text-xs text-[#6E6359] mt-0.5">
                    One-time backfill utility: scans up to the last 500 historical PAID bills to populate Analytics daily summaries, customer VIP profiles, and GST month tags.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {!IS_FIREBASE_LIVE && (
                  <button
                    type="button"
                    disabled={backfilling}
                    onClick={() => void handleSeedSampleOrders()}
                    className="min-h-[44px] px-4 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] disabled:opacity-50 text-xs font-bold text-[#1C1613] inline-flex items-center gap-2 whitespace-nowrap shrink-0"
                  >
                    <Database className="w-3.5 h-3.5 text-[#9A4D1A]" />
                    <span>Load 7-Day Sample Orders</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={backfilling}
                  onClick={() => void handleBackfillSummaries()}
                  className="min-h-[44px] px-4 rounded-xl bg-[#9A4D1A] hover:bg-[#7F3D13] disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-2 whitespace-nowrap shrink-0"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${backfilling ? 'animate-spin' : ''}`}
                  />
                  <span>
                    {backfilling
                      ? 'Syncing Past Bills...'
                      : 'Sync Past Bills into Summaries'}
                  </span>
                </button>
              </div>
            </div>

            {backfillResult && (
              <p className="text-xs font-medium text-[#1C1613] bg-[#FAF8F4] border border-[#EAE4D9] rounded-xl px-3.5 py-2.5">
                {backfillResult}
              </p>
            )}
          </section>

          {/* Sync Health & Session Reads Telemetry */}
          <section className="bg-white rounded-2xl border border-[#E7E2D8] p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Activity className="w-5 h-5 text-[#15803D]" />
                <div>
                  <h3 className="text-base font-bold text-[#1C1613]">
                    Sync Health &amp; Session Reads
                  </h3>
                  <p className="text-xs text-[#6E6359]">
                    Mode:{' '}
                    <strong className="text-[#1C1613]">
                      {telemetry.mode === 'FIRESTORE_LIVE'
                        ? 'Firebase Firestore Live (Persistent Multi-Tab Cache)'
                        : 'Local Preview Mode (localStorage + BroadcastChannel)'}
                    </strong>
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-3 flex-wrap">
                <div className="px-3 py-1.5 rounded-xl bg-[#F7F5F0] border border-[#E7E2D8] text-xs font-mono tabular-nums text-[#1C1613]">
                  Reads: <strong>{telemetry.sessionReads}</strong> · Writes:{' '}
                  <strong>{telemetry.sessionWrites}</strong> · Listeners:{' '}
                  <strong>{telemetry.activeListeners}</strong>
                </div>

                {!IS_FIREBASE_LIVE && (
                  <button
                    type="button"
                    onClick={resetLocalPreviewData}
                    className="min-h-[44px] px-3 rounded-xl border border-[#D8D0C3] bg-white hover:bg-[#F3EFE8] text-xs font-semibold text-[#1C1613] flex items-center gap-1.5"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset Demo Data</span>
                  </button>
                )}
              </div>
            </div>

            {demoSwitcherHiddenByUrl && (
              <div className="pt-3 border-t border-[#EAE4D9] flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1 text-xs text-[#6E6359]">
                  <p>
                    <strong className="text-[#1C1613]">
                      Production Staff Bookmarks:
                    </strong>{' '}
                    KDS{' '}
                    <a
                      href={`${origin}/?portal=order`}
                      className="font-mono text-[#9A4D1A] underline"
                    >
                      /?portal=order
                    </a>{' '}
                    · Admin POS{' '}
                    <a
                      href={`${origin}/?portal=admin`}
                      className="font-mono text-[#9A4D1A] underline"
                    >
                      /?portal=admin
                    </a>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onUnlockDemoSwitcher}
                  className="min-h-[44px] px-3 rounded-xl border border-[#D8D0C3] text-xs font-semibold text-[#1C1613] flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Unlock className="w-3.5 h-3.5" />
                  <span>Show Portal Switcher</span>
                </button>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Database,
  Download,
  LogOut,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  IS_FIREBASE_LIVE,
  signOutStaffDevice,
  StaffAuthSnapshot,
  subscribeStaffAuthState,
} from '../../services/auth';
import {
  DbWipeScope,
  exportSingleCafeDatabaseToCsv,
  fetchSingleCafeStatusOnce,
  isSuperAdminEmail,
  isSuperAdminEmailConfigured,
  reseedStarterCafeAtomic,
  SingleCafeDbStatus,
  triggerCsvDownload,
  wipeSingleCafeDatabaseAtomic,
} from '../../services/platformDb';
import { BrewOSWatermark } from '../BrewOSWatermark';
import { StaffAuthScreen } from '../shared/StaffAuthScreen';

function goHome() {
  window.history.pushState({}, '', '/');
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export function SuperAdminPortal() {
  const [authState, setAuthState] = useState<StaffAuthSnapshot>(() => ({
    ready: !IS_FIREBASE_LIVE,
    isLive: IS_FIREBASE_LIVE,
    isStaffAuthorized: !IS_FIREBASE_LIVE,
    isAnonymous: false,
    uid: null,
    email: null,
  }));

  useEffect(() => {
    const unsub = subscribeStaffAuthState(setAuthState);
    return () => unsub();
  }, []);

  const configured = isSuperAdminEmailConfigured();
  const isAuthorizedSuperAdmin =
    !IS_FIREBASE_LIVE ||
    (configured &&
      authState.isStaffAuthorized &&
      isSuperAdminEmail(authState.email));

  // Database status (fetched once on demand — ZERO onSnapshot listeners)
  const [dbStatus, setDbStatus] = useState<SingleCafeDbStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [statusError, setStatusError] = useState('');

  // Feedback banner
  const [banner, setBanner] = useState<{
    tone: 'success' | 'error';
    message: string;
  } | null>(null);

  // Re-seed action state
  const [reseeding, setReseeding] = useState(false);

  // CSV Backup modal & progress state
  const [showBackupModal, setShowBackupModal] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [exportProgress, setExportProgress] = useState('');

  // Danger Zone Wipe modal & progress state
  const [showWipeModal, setShowWipeModal] = useState(false);
  const [wipeScope, setWipeScope] = useState<DbWipeScope>('COMPLETE');
  const [wipeAcknowledged, setWipeAcknowledged] = useState(false);
  const [wipeConfirmText, setWipeConfirmText] = useState('');
  const [wiping, setWiping] = useState(false);
  const [wipeProgress, setWipeProgress] = useState('');
  const [wipeModalError, setWipeModalError] = useState('');
  const [modalBackupDone, setModalBackupDone] = useState(false);

  const loadDbStatus = useCallback(async () => {
    setLoadingStatus(true);
    setStatusError('');
    try {
      const status = await fetchSingleCafeStatusOnce();
      setDbStatus(status);
    } catch (err) {
      setStatusError(
        err instanceof Error
          ? err.message
          : 'Unable to read cafe database status.'
      );
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    if (isAuthorizedSuperAdmin) {
      void loadDbStatus();
    }
  }, [isAuthorizedSuperAdmin, loadDbStatus]);

  const runCsvBackup = async (closeModalOnFinish: boolean) => {
    if (exportingCsv) return;
    setExportingCsv(true);
    setExportProgress('Preparing full database scan...');
    setBanner(null);
    setWipeModalError('');
    try {
      const result = await exportSingleCafeDatabaseToCsv((scanned, col) => {
        setExportProgress(`Scanned ${scanned} docs · ${col}`);
      });
      triggerCsvDownload(result.fileName, result.csvContent);
      setBanner({
        tone: 'success',
        message: `Downloaded ${result.fileName} (${result.totalDocuments} documents exported; staff PIN hashes redacted).`,
      });
      setModalBackupDone(true);
      if (closeModalOnFinish) {
        setShowBackupModal(false);
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Failed to export database CSV.';
      setBanner({ tone: 'error', message: msg });
      setWipeModalError(msg);
    } finally {
      setExportingCsv(false);
      setExportProgress('');
    }
  };

  const handleReseedStarterCafe = async () => {
    if (reseeding) return;
    setReseeding(true);
    setBanner(null);
    try {
      const res = await reseedStarterCafeAtomic();
      await loadDbStatus();
      setBanner({
        tone: 'success',
        message: `Starter cafe "${res.cafeName}" initialized with ${res.menuCount} menu items and ${res.tablesCount} tables.`,
      });
    } catch (err) {
      setBanner({
        tone: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Failed to initialize starter cafe.',
      });
    } finally {
      setReseeding(false);
    }
  };

  const openWipeModal = () => {
    setWipeScope('COMPLETE');
    setWipeAcknowledged(false);
    setWipeConfirmText('');
    setWipeProgress('');
    setWipeModalError('');
    setModalBackupDone(false);
    setShowWipeModal(true);
  };

  const canConfirmWipe =
    wipeAcknowledged &&
    wipeConfirmText === 'DELETE ALL DATA' &&
    !wiping &&
    !exportingCsv;

  const handleExecuteWipe = async () => {
    if (!canConfirmWipe) return;
    setWiping(true);
    setWipeModalError('');
    setWipeProgress('Scanning collections...');
    setBanner(null);
    try {
      const result = await wipeSingleCafeDatabaseAtomic(
        wipeScope,
        (deleted, total, phase) => {
          setWipeProgress(
            total > 0 ? `${phase} (${deleted}/${total})` : phase
          );
        }
      );
      setShowWipeModal(false);
      await loadDbStatus();
      setBanner({
        tone: 'success',
        message:
          result.scope === 'COMPLETE'
            ? `Complete wipe finished (${result.deletedDocuments} documents deleted). Use "Re-Seed Starter Cafe" below whenever you are ready to initialize a fresh cafe.`
            : `Transaction reset finished (${result.deletedDocuments} operational records deleted). Menu, tables, and staff PINs were preserved and sequential bill/invoice counters were reset.`,
      });
    } catch (err) {
      setWipeModalError(
        err instanceof Error
          ? err.message
          : 'Database wipe failed. Verify your Super-Admin email is configured in firestore.rules.'
      );
    } finally {
      setWiping(false);
      setWipeProgress('');
    }
  };

  // ==========================================================================
  // Fail-Closed Access Gates (Live Firebase Mode)
  // ==========================================================================

  if (IS_FIREBASE_LIVE && !configured) {
    return (
      <div className="min-h-screen bg-[#0E1013] text-[#F4F5F7] flex flex-col items-center justify-center gap-5 p-4">
        <div className="w-full max-w-md rounded-2xl bg-[#161A20] border border-[#272D37] p-6 sm:p-7 space-y-5 text-center">
          <div className="mx-auto w-12 h-12 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-400 flex items-center justify-center">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <div className="space-y-2">
            <h1 className="text-xl font-bold tracking-tight">
              Super-Admin Access Disabled
            </h1>
            <p className="text-sm text-[#9DA3AE] leading-relaxed">
              This deployment has no authorized Super-Admin email configured.
              Set <code className="text-[#F4F5F7] font-mono text-xs">VITE_SUPERADMIN_EMAILS</code>{' '}
              in your environment variables and add the same email to{' '}
              <code className="text-[#F4F5F7] font-mono text-xs">firestore.rules</code>{' '}
              to enable database maintenance.
            </p>
          </div>
          <button
            type="button"
            onClick={goHome}
            className="w-full min-h-[46px] rounded-xl bg-[#222831] hover:bg-[#2C333F] border border-[#323946] text-sm font-semibold text-white flex items-center justify-center gap-2 transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Return to Storefront</span>
          </button>
        </div>
        <BrewOSWatermark variant="dark" />
      </div>
    );
  }

  if (IS_FIREBASE_LIVE && !authState.ready) {
    return (
      <div className="min-h-screen bg-[#0E1013] text-[#F4F5F7] flex items-center justify-center p-6">
        <div className="flex flex-col items-center gap-3">
          <div className="w-6 h-6 rounded-full border-2 border-[#272B33] border-t-[#EA580C] animate-spin" />
          <p className="text-xs text-[#9DA3AE]">Checking Super-Admin session...</p>
        </div>
      </div>
    );
  }

  if (IS_FIREBASE_LIVE && !authState.isStaffAuthorized) {
    return (
      <StaffAuthScreen
        portalLabel="Database Maintenance"
        theme="dark"
        mode="superadmin"
      />
    );
  }

  if (IS_FIREBASE_LIVE && !isSuperAdminEmail(authState.email)) {
    return (
      <div className="min-h-screen bg-[#0E1013] text-[#F4F5F7] flex flex-col items-center justify-center gap-5 p-4">
        <div className="w-full max-w-md rounded-2xl bg-[#161A20] border border-[#272D37] p-6 sm:p-7 space-y-5 text-center">
          <div className="mx-auto w-12 h-12 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-400 flex items-center justify-center">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <div className="space-y-2">
            <h1 className="text-xl font-bold tracking-tight">
              Unauthorized Account
            </h1>
            <p className="text-sm text-[#9DA3AE] leading-relaxed">
              Signed in as{' '}
              <span className="text-white font-medium">
                {authState.email || 'unknown account'}
              </span>
              , which is not listed in{' '}
              <code className="text-[#F4F5F7] font-mono text-xs">VITE_SUPERADMIN_EMAILS</code>.
            </p>
          </div>
          <div className="flex flex-col gap-2.5">
            <button
              type="button"
              onClick={() => void signOutStaffDevice()}
              className="w-full min-h-[46px] rounded-xl bg-[#EA580C] hover:bg-[#C2410C] text-sm font-bold text-white flex items-center justify-center gap-2 transition-colors"
            >
              <LogOut className="w-4 h-4" />
              <span>Sign Out &amp; Switch Account</span>
            </button>
            <button
              type="button"
              onClick={goHome}
              className="w-full min-h-[44px] rounded-xl bg-[#222831] hover:bg-[#2C333F] border border-[#323946] text-sm font-semibold text-[#D1D5DB] flex items-center justify-center gap-2 transition-colors"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Return to Storefront</span>
            </button>
          </div>
        </div>
        <BrewOSWatermark variant="dark" />
      </div>
    );
  }

  // ==========================================================================
  // Main Single-Cafe Database Maintenance Console
  // ==========================================================================

  return (
    <div className="min-h-screen bg-[#0E1013] text-[#F4F5F7] flex flex-col">
      {/* Top Bar */}
      <header className="border-b border-[#222730] bg-[#13161B]">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 min-h-[64px] py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-[#1E232B] border border-[#2D3440] text-[#EA580C] flex items-center justify-center shrink-0">
              <Database className="w-4 h-4" />
            </div>
            <div>
              <h1 className="text-base sm:text-lg font-bold tracking-tight text-white leading-tight">
                BrewOS · Database Maintenance
              </h1>
              <p className="text-xs text-[#9DA3AE]">
                {IS_FIREBASE_LIVE
                  ? `Firestore Live · ${authState.email}`
                  : 'Local Preview Mode · Browser Storage'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadDbStatus()}
              disabled={loadingStatus}
              className="min-h-[40px] px-3 rounded-xl bg-[#1D222A] hover:bg-[#262C36] border border-[#2D3440] text-xs font-semibold text-[#E5E7EB] flex items-center gap-1.5 transition-colors disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loadingStatus ? 'animate-spin' : ''}`}
              />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={goHome}
              className="min-h-[40px] px-3 rounded-xl bg-[#1D222A] hover:bg-[#262C36] border border-[#2D3440] text-xs font-semibold text-[#E5E7EB] flex items-center gap-1.5 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Storefront</span>
            </button>
            {IS_FIREBASE_LIVE && (
              <button
                type="button"
                onClick={() => void signOutStaffDevice()}
                className="min-h-[40px] px-3 rounded-xl bg-[#1D222A] hover:bg-[#2A1D20] border border-[#2D3440] hover:border-rose-500/40 text-xs font-semibold text-[#E5E7EB] hover:text-rose-200 flex items-center gap-1.5 transition-colors"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign Out</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1 w-full max-w-4xl mx-auto px-4 sm:px-6 py-7 sm:py-9 space-y-6">
        {/* Feedback Banner */}
        {banner && (
          <div
            role="status"
            className={`rounded-2xl border px-4 py-3.5 flex items-start justify-between gap-3 text-sm ${
              banner.tone === 'success'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                : 'bg-rose-500/10 border-rose-500/35 text-rose-200'
            }`}
          >
            <div className="flex items-start gap-2.5">
              {banner.tone === 'success' ? (
                <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-emerald-400" />
              ) : (
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-rose-400" />
              )}
              <p className="leading-relaxed">{banner.message}</p>
            </div>
            <button
              type="button"
              onClick={() => setBanner(null)}
              aria-label="Dismiss notification"
              className="p-1 rounded-lg hover:bg-white/10 text-current shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Card 1: Single-Cafe Database Status & Re-Seed */}
        <section className="rounded-2xl bg-[#161A20] border border-[#252B35] p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#EA580C]" />
                <h2 className="text-base font-bold text-white">
                  Cafe Database Status
                </h2>
              </div>
              <p className="text-xs text-[#9DA3AE]">
                Single-cafe workspace (<code className="font-mono text-[#CBD5E1]">cafes/default_cafe</code>). On-demand check only—zero background listeners.
              </p>
            </div>

            {dbStatus && (
              <span
                className={`inline-flex items-center px-2.5 py-1 rounded-lg text-xs font-semibold border ${
                  dbStatus.initialized
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                    : 'bg-amber-500/10 border-amber-500/35 text-amber-300'
                }`}
              >
                {dbStatus.initialized ? 'Initialized' : 'Empty — Not Initialized'}
              </span>
            )}
          </div>

          {statusError && (
            <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 px-3.5 py-2.5 text-xs text-rose-200">
              {statusError}
            </div>
          )}

          {loadingStatus && !dbStatus ? (
            <div className="py-4 text-xs text-[#9DA3AE]">
              Reading cafe database status...
            </div>
          ) : dbStatus?.initialized ? (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="rounded-xl bg-[#101318] border border-[#232933] px-4 py-3">
                <p className="text-[11px] font-medium text-[#8B93A1]">
                  Cafe Name
                </p>
                <p className="text-sm font-bold text-white mt-0.5 truncate">
                  {dbStatus.cafeName}
                </p>
              </div>
              <div className="rounded-xl bg-[#101318] border border-[#232933] px-4 py-3">
                <p className="text-[11px] font-medium text-[#8B93A1]">
                  Menu Items
                </p>
                <p className="text-sm font-bold text-white mt-0.5 tabular-nums">
                  {dbStatus.menuCount} dishes
                </p>
              </div>
              <div className="rounded-xl bg-[#101318] border border-[#232933] px-4 py-3">
                <p className="text-[11px] font-medium text-[#8B93A1]">
                  Dining Tables
                </p>
                <p className="text-sm font-bold text-white mt-0.5 tabular-nums">
                  {dbStatus.tablesCount} tables
                </p>
              </div>
            </div>
          ) : dbStatus && !dbStatus.initialized ? (
            <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <p className="text-sm font-bold text-amber-200">
                  Database is currently empty
                </p>
                <p className="text-xs text-amber-100/80 leading-relaxed">
                  Guest and staff portals display a clean setup-pending screen
                  until the starter cafe document, private config, and bill
                  counters are initialized.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleReseedStarterCafe()}
                disabled={reseeding}
                className="min-h-[44px] px-4 rounded-xl bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-bold flex items-center justify-center gap-2 shrink-0 transition-colors disabled:opacity-50"
              >
                <RotateCcw
                  className={`w-4 h-4 ${reseeding ? 'animate-spin' : ''}`}
                />
                <span>
                  {reseeding ? 'Initializing...' : 'Re-Seed Starter Cafe'}
                </span>
              </button>
            </div>
          ) : null}
        </section>

        {/* Card 2: Full Database CSV Backup */}
        <section className="rounded-2xl bg-[#161A20] border border-[#252B35] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1.5 max-w-xl">
            <div className="flex items-center gap-2">
              <Download className="w-4 h-4 text-sky-400" />
              <h2 className="text-base font-bold text-white">
                Full Database Backup (CSV)
              </h2>
            </div>
            <p className="text-xs text-[#9DA3AE] leading-relaxed">
              Exports <code className="font-mono text-[#CBD5E1]">cafes/default_cafe</code>,{' '}
              <code className="font-mono text-[#CBD5E1]">default_cafe_private</code>{' '}
              (with staff PIN hashes redacted), counters, bills, KOTs, daily
              summaries, customers, expenses, and audit logs into one RFC-4180
              CSV archive.
            </p>
          </div>

          <button
            type="button"
            onClick={() => setShowBackupModal(true)}
            disabled={exportingCsv}
            className="min-h-[46px] px-4 rounded-xl bg-[#222833] hover:bg-[#2C3442] border border-[#343D4D] text-white text-sm font-semibold flex items-center justify-center gap-2 shrink-0 transition-colors disabled:opacity-50"
          >
            <Download className="w-4 h-4 text-sky-400" />
            <span>Download Full Database (.csv)</span>
          </button>
        </section>

        {/* Card 3: Danger Zone — Delete Database Data */}
        <section className="rounded-2xl bg-[#1A1315] border border-[#DC2626]/55 p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1.5 max-w-xl">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[#EF4444]" />
              <h2 className="text-base font-bold text-rose-100">
                Danger Zone · Delete Database Data
              </h2>
            </div>
            <p className="text-xs text-rose-200/80 leading-relaxed">
              Permanently erase either transaction history only (keeping your
              menu, tables, and staff PINs intact) or run a complete wipe of
              every document in the database. Deletions cannot be undone.
            </p>
          </div>

          <button
            type="button"
            onClick={openWipeModal}
            className="min-h-[46px] px-4 rounded-xl bg-[#DC2626] hover:bg-[#B91C1C] text-white text-sm font-bold flex items-center justify-center gap-2 shrink-0 transition-colors"
          >
            <Trash2 className="w-4 h-4" />
            <span>Delete Database Data</span>
          </button>
        </section>
      </main>

      <footer className="border-t border-[#1D2129] px-4 py-5 flex items-center justify-center">
        <BrewOSWatermark variant="dark" />
      </footer>

      {/* ==================================================================== */}
      {/* Backup Quota & Privacy Warning Modal                                 */}
      {/* ==================================================================== */}
      {showBackupModal && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !exportingCsv && setShowBackupModal(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-[#161A20] border border-[#2C3340] shadow-2xl p-6 space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-sky-500/15 border border-sky-500/30 text-sky-400 flex items-center justify-center shrink-0">
                  <Download className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-white">
                    Confirm Full CSV Export
                  </h3>
                  <p className="text-xs text-[#9DA3AE]">
                    Review quota and privacy notes before downloading
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={exportingCsv}
                onClick={() => setShowBackupModal(false)}
                aria-label="Close backup modal"
                className="min-h-[40px] min-w-[40px] -mt-1 -mr-1 rounded-xl hover:bg-[#222833] text-[#9DA3AE] flex items-center justify-center disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs text-[#CBD5E1] leading-relaxed">
              <div className="rounded-xl bg-[#101318] border border-[#252B36] p-3.5 space-y-1">
                <p className="font-semibold text-amber-300">
                  Firestore Read Quota Notice
                </p>
                <p className="text-[#9DA3AE]">
                  Exporting reads every document across all 7 operational
                  collections and cafe config documents once (1 Firestore read
                  per document). Run backups off-peak on the free Spark tier.
                </p>
              </div>
              <div className="rounded-xl bg-[#101318] border border-[#252B36] p-3.5 space-y-1">
                <p className="font-semibold text-sky-300">
                  Data Privacy &amp; Redaction
                </p>
                <p className="text-[#9DA3AE]">
                  The CSV includes customer phone numbers, bills, GST invoice
                  records, and audit logs. Store the file securely. All staff
                  PIN hashes are automatically masked as{' '}
                  <code className="font-mono text-[#E5E7EB]">[REDACTED]</code>.
                </p>
              </div>
            </div>

            {exportProgress && (
              <div className="rounded-xl bg-sky-500/10 border border-sky-500/30 px-3.5 py-2.5 text-xs font-medium text-sky-200">
                {exportProgress}
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={exportingCsv}
                onClick={() => setShowBackupModal(false)}
                className="min-h-[44px] px-4 rounded-xl bg-[#222833] hover:bg-[#2B3341] text-xs font-semibold text-[#D1D5DB] transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={exportingCsv}
                onClick={() => void runCsvBackup(true)}
                className="min-h-[44px] px-4 rounded-xl bg-sky-600 hover:bg-sky-500 text-xs font-bold text-white flex items-center gap-2 transition-colors disabled:opacity-50"
              >
                <Download className="w-4 h-4" />
                <span>
                  {exportingCsv ? 'Exporting CSV...' : 'Export & Download CSV'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* High-Friction Crimson Wipe Warning Modal                             */}
      {/* ==================================================================== */}
      {showWipeModal && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => !wiping && !exportingCsv && setShowWipeModal(false)}
        >
          <div
            className="w-full max-w-lg rounded-2xl bg-[#181214] border border-[#DC2626]/70 shadow-2xl p-6 space-y-5 my-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-[#DC2626]/20 border border-[#DC2626]/50 text-[#F87171] flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-white">
                    Permanently Delete Database Data
                  </h3>
                  <p className="text-xs text-rose-200/80">
                    Irreversible batch deletion — back up first
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={wiping || exportingCsv}
                onClick={() => setShowWipeModal(false)}
                aria-label="Close delete database modal"
                className="min-h-[40px] min-w-[40px] -mt-1 -mr-1 rounded-xl hover:bg-white/10 text-rose-200 flex items-center justify-center disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Step 1: Inline Backup Shortcut */}
            <div className="rounded-xl bg-[#120E10] border border-[#3B2126] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-0.5">
                <p className="text-xs font-bold text-rose-100">
                  Step 1 · Download Safety Backup First
                </p>
                <p className="text-[11px] text-rose-200/75">
                  {modalBackupDone
                    ? 'Backup CSV downloaded. You can proceed when ready.'
                    : 'Save a full CSV archive before deleting records.'}
                </p>
              </div>
              <button
                type="button"
                disabled={exportingCsv || wiping}
                onClick={() => void runCsvBackup(false)}
                className="min-h-[40px] px-3.5 rounded-lg bg-[#251A1D] hover:bg-[#332227] border border-[#523038] text-xs font-semibold text-white flex items-center justify-center gap-1.5 shrink-0 transition-colors disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5 text-sky-400" />
                <span>
                  {exportingCsv
                    ? 'Exporting...'
                    : modalBackupDone
                    ? 'Backup Downloaded'
                    : 'Download CSV Backup First'}
                </span>
              </button>
            </div>

            {exportProgress && (
              <div className="rounded-xl bg-sky-500/10 border border-sky-500/30 px-3.5 py-2 text-xs text-sky-200">
                {exportProgress}
              </div>
            )}

            {/* Step 2: Wipe Scope Radio Cards */}
            <div className="space-y-2">
              <p className="text-xs font-bold text-rose-100">
                Step 2 · Choose Deletion Scope
              </p>
              <label
                className={`block rounded-xl border p-3.5 cursor-pointer transition-colors ${
                  wipeScope === 'COMPLETE'
                    ? 'bg-[#DC2626]/15 border-[#DC2626] text-white'
                    : 'bg-[#120E10] border-[#332125] text-[#CBD5E1] hover:border-[#553139]'
                }`}
              >
                <div className="flex items-start gap-3">
                  <input
                    type="radio"
                    name="wipe-scope"
                    value="COMPLETE"
                    checked={wipeScope === 'COMPLETE'}
                    disabled={wiping}
                    onChange={() => setWipeScope('COMPLETE')}
                    className="mt-1 accent-[#DC2626]"
                  />
                  <div className="space-y-0.5">
                    <p className="text-xs font-bold">
                      Complete Wipe — Delete ALL Data in DB
                    </p>
                    <p className="text-[11px] text-rose-100/75 leading-relaxed">
                      Deletes all bills, KOTs, service requests, daily
                      summaries, customers, expenses, audit logs, counters,
                      staff PIN config, and <code className="font-mono">cafes/default_cafe</code>.
                      Database stays empty until you click Re-Seed Starter Cafe.
                    </p>
                  </div>
                </div>
              </label>

              <label
                className={`block rounded-xl border p-3.5 cursor-pointer transition-colors ${
                  wipeScope === 'TRANSACTIONS_ONLY'
                    ? 'bg-amber-500/15 border-amber-500/70 text-white'
                    : 'bg-[#120E10] border-[#332125] text-[#CBD5E1] hover:border-[#553139]'
                }`}
              >
                <div className="flex items-start gap-3">
                  <input
                    type="radio"
                    name="wipe-scope"
                    value="TRANSACTIONS_ONLY"
                    checked={wipeScope === 'TRANSACTIONS_ONLY'}
                    disabled={wiping}
                    onChange={() => setWipeScope('TRANSACTIONS_ONLY')}
                    className="mt-1 accent-amber-500"
                  />
                  <div className="space-y-0.5">
                    <p className="text-xs font-bold">
                      Reset Transactions Only (Keep Menu &amp; Cafe Settings)
                    </p>
                    <p className="text-[11px] text-rose-100/75 leading-relaxed">
                      Clears all bills, KOTs, service requests, daily summaries,
                      customers, expenses, and audit logs, and resets bill
                      (#1001), token (#101), and FY invoice counters while
                      keeping your menu, tables, GST setup, and staff PINs.
                    </p>
                  </div>
                </div>
              </label>
            </div>

            {/* Step 3: Checkbox + Exact Phrase Confirmation */}
            <div className="space-y-3 pt-1">
              <label className="flex items-start gap-2.5 cursor-pointer text-xs text-rose-100">
                <input
                  type="checkbox"
                  checked={wipeAcknowledged}
                  disabled={wiping}
                  onChange={(e) => setWipeAcknowledged(e.target.checked)}
                  className="mt-0.5 w-4 h-4 accent-[#DC2626] rounded"
                />
                <span>
                  I understand this action is permanent and cannot be undone
                </span>
              </label>

              <div className="space-y-1.5">
                <label
                  htmlFor="wipe-confirm-phrase"
                  className="block text-xs text-rose-200/90"
                >
                  Type{' '}
                  <code className="font-mono font-bold text-white bg-[#2A181C] px-1.5 py-0.5 rounded">
                    DELETE ALL DATA
                  </code>{' '}
                  exactly to unlock deletion:
                </label>
                <input
                  id="wipe-confirm-phrase"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={wiping}
                  value={wipeConfirmText}
                  onChange={(e) => setWipeConfirmText(e.target.value)}
                  placeholder="DELETE ALL DATA"
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#0E0B0C] border border-[#4D262E] focus:border-[#EF4444] text-sm font-mono text-white placeholder-[#6B5056] outline-none"
                />
              </div>
            </div>

            {wipeProgress && (
              <div className="rounded-xl bg-[#DC2626]/15 border border-[#DC2626]/40 px-3.5 py-2.5 text-xs font-medium text-rose-100">
                {wipeProgress}
              </div>
            )}

            {wipeModalError && (
              <div
                role="alert"
                className="rounded-xl bg-rose-500/20 border border-rose-500/50 px-3.5 py-2.5 text-xs font-medium text-rose-100"
              >
                {wipeModalError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={wiping || exportingCsv}
                onClick={() => setShowWipeModal(false)}
                className="min-h-[44px] px-4 rounded-xl bg-[#271C1F] hover:bg-[#342529] text-xs font-semibold text-rose-100 transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!canConfirmWipe}
                onClick={() => void handleExecuteWipe()}
                className="min-h-[44px] px-4 rounded-xl bg-[#DC2626] hover:bg-[#B91C1C] text-xs font-bold text-white flex items-center gap-2 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Trash2 className="w-4 h-4" />
                <span>
                  {wiping
                    ? 'Deleting Data...'
                    : wipeScope === 'COMPLETE'
                    ? 'Confirm Complete Wipe'
                    : 'Confirm Transaction Reset'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

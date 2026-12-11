import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Upload,
  X,
} from 'lucide-react';
import { CafeDoc } from '../../types/brewos';
import { updateCafeDoc } from '../../services/db';
import { formatINR } from '../../utils/billing';
import {
  buildMergedMenuFromCsv,
  CsvImportMode,
  CsvMenuParsePreview,
  downloadSampleMenuCsv,
  previewMenuCsvImport,
} from '../../utils/csvMenu';

interface CsvMenuImportModalProps {
  cafe: CafeDoc;
  onClose: () => void;
  onImported?: (summary: string) => void;
}

export function CsvMenuImportModal({
  cafe,
  onClose,
  onImported,
}: CsvMenuImportModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [fileName, setFileName] = useState('');
  const [preview, setPreview] = useState<CsvMenuParsePreview | null>(null);
  const [mode, setMode] = useState<CsvImportMode>('APPEND');
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !importing) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, importing]);

  const handleFile = async (file: File | null | undefined) => {
    if (!file) return;
    setError('');
    try {
      const text = await file.text();
      if (!text.trim()) {
        setError('The selected CSV file is empty.');
        return;
      }
      const parsed = previewMenuCsvImport(text, cafe.menuItems, cafe.categories || []);
      setFileName(file.name);
      setPreview(parsed);
      setConfirmReplace(false);
    } catch {
      setError('Could not read this CSV file. Ensure it is UTF-8 plain text CSV.');
    }
  };

  const handleImportConfirm = async () => {
    if (!preview || preview.validRows.length === 0) return;
    if (mode === 'REPLACE' && !confirmReplace) return;

    setImporting(true);
    setError('');
    try {
      const merged = buildMergedMenuFromCsv(
        preview.validRows,
        mode,
        cafe.menuItems,
        cafe.categories || []
      );

      // Single atomic update to cafes/default_cafe (1 write total)
      await updateCafeDoc({
        menuItems: merged.menuItems,
        categories: merged.categories,
      });

      const summary =
        mode === 'REPLACE'
          ? `Replaced menu with ${merged.addedCount} items across ${merged.categories.length} categories.`
          : `Imported CSV: ${merged.addedCount} new items added, ${merged.updatedCount} existing items updated.`;
      onImported?.(summary);
      onClose();
    } catch {
      setError('Could not save imported menu. Check connection and try again.');
    } finally {
      setImporting(false);
    }
  };

  const canImport =
    Boolean(preview && preview.validRows.length > 0) &&
    !importing &&
    (mode === 'APPEND' || confirmReplace);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Bulk CSV Menu Importer"
      onClick={() => !importing && onClose()}
    >
      <div
        className="w-full max-w-3xl max-h-[92vh] bg-white rounded-2xl border border-[#E7E2D8] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#EAE4D9] bg-[#FAF8F4] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-brand-accent-soft text-brand-accent flex items-center justify-center shrink-0">
              <FileSpreadsheet className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-[#1C1613] truncate">
                Bulk CSV Menu Importer
              </h2>
              <p className="text-xs text-[#6E6359] truncate">
                Upload a spreadsheet of dishes and commit in 1 atomic menu save
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={importing}
            onClick={onClose}
            aria-label="Close CSV importer"
            className="min-h-[44px] min-w-[44px] rounded-xl hover:bg-[#EAE4D9] flex items-center justify-center text-[#6E6359]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 bg-[#F7F5F0]">
          {/* Template + File Picker */}
          <div className="bg-white rounded-2xl border border-[#E7E2D8] p-4 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm font-bold text-[#1C1613]">
                  1. Prepare &amp; Upload CSV
                </p>
                <p className="text-xs text-[#6E6359]">
                  Columns: <span className="font-mono">Category, Name, Price, Diet, Station, TaxExempt, Popular, Description, AggregatorPrice (optional)</span>
                </p>
              </div>
              <button
                type="button"
                onClick={downloadSampleMenuCsv}
                className="min-h-[44px] px-3.5 rounded-xl border border-[#D8D0C3] bg-[#FAF8F4] hover:bg-[#F3EFE8] text-xs font-bold text-[#1C1613] flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5 text-brand-accent" />
                <span>Download Sample CSV Template</span>
              </button>
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                void handleFile(e.dataTransfer.files?.[0]);
              }}
              className={`rounded-2xl border-2 border-dashed p-6 text-center transition-colors ${
                dragOver
                  ? 'border-brand-accent bg-brand-accent-soft'
                  : 'border-[#D8D0C3] bg-[#FAF8F4]'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,text/csv"
                onChange={(e) => void handleFile(e.target.files?.[0])}
                className="hidden"
              />
              <Upload className="w-6 h-6 text-brand-accent mx-auto mb-2" />
              <p className="text-sm font-semibold text-[#1C1613]">
                {fileName ? `Loaded: ${fileName}` : 'Drop your menu .csv file here'}
              </p>
              <p className="text-xs text-[#6E6359] mt-0.5">
                Supports Excel &amp; Google Sheets UTF-8 CSV exports
              </p>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="mt-3 min-h-[44px] px-4 rounded-xl bg-[#1C1613] hover:bg-[#322721] text-white text-xs font-bold"
              >
                {fileName ? 'Choose Different CSV' : 'Select CSV File'}
              </button>
            </div>
          </div>

          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-[#B91C1C]">
              {error}
            </div>
          )}

          {/* Parsed Preview */}
          {preview && (
            <div className="space-y-4">
              {/* Summary Metrics */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="bg-white rounded-xl border border-[#E7E2D8] p-3">
                  <span className="block text-[11px] font-medium text-[#6E6359]">
                    Valid Rows
                  </span>
                  <span className="font-mono text-lg font-bold text-[#15803D] tabular-nums">
                    {preview.validRows.length}
                  </span>
                </div>
                <div className="bg-white rounded-xl border border-[#E7E2D8] p-3">
                  <span className="block text-[11px] font-medium text-[#6E6359]">
                    New Dishes
                  </span>
                  <span className="font-mono text-lg font-bold text-[#1C1613] tabular-nums">
                    {preview.newItemsCount}
                  </span>
                </div>
                <div className="bg-white rounded-xl border border-[#E7E2D8] p-3">
                  <span className="block text-[11px] font-medium text-[#6E6359]">
                    Matching Updates
                  </span>
                  <span className="font-mono text-lg font-bold text-brand-accent tabular-nums">
                    {preview.updateMatchesCount}
                  </span>
                </div>
                <div className="bg-white rounded-xl border border-[#E7E2D8] p-3">
                  <span className="block text-[11px] font-medium text-[#6E6359]">
                    Skipped Warnings
                  </span>
                  <span
                    className={`font-mono text-lg font-bold tabular-nums ${
                      preview.warnings.length > 0 ? 'text-[#B45309]' : 'text-[#6E6359]'
                    }`}
                  >
                    {preview.warnings.length}
                  </span>
                </div>
              </div>

              {preview.newCategories.length > 0 && (
                <div className="bg-white rounded-xl border border-[#E7E2D8] px-4 py-3 text-xs text-[#6E6359]">
                  <span className="font-bold text-[#1C1613]">
                    Auto-created categories:{' '}
                  </span>
                  {preview.newCategories.join(', ')}
                </div>
              )}

              {preview.warnings.length > 0 && (
                <div className="rounded-xl border border-amber-300 bg-[#FFFBEB] p-3.5 space-y-1.5">
                  <p className="text-xs font-bold text-[#92400E] flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>
                      {preview.warnings.length} row{' '}
                      {preview.warnings.length === 1 ? 'warning' : 'warnings'} (skipped)
                    </span>
                  </p>
                  <ul className="max-h-28 overflow-y-auto space-y-1 text-xs text-[#78350F] font-mono">
                    {preview.warnings.slice(0, 20).map((w, idx) => (
                      <li key={idx}>
                        Row {w.rowNumber}: {w.message}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Preview Table */}
              {preview.validRows.length > 0 && (
                <div className="bg-white rounded-2xl border border-[#E7E2D8] overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-[#EAE4D9] bg-[#FAF8F4] flex items-center justify-between">
                    <span className="text-xs font-bold text-[#1C1613]">
                      Preview ({Math.min(25, preview.validRows.length)} of{' '}
                      {preview.validRows.length} valid rows)
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-[#EAE4D9] text-[#6E6359] bg-white">
                          <th className="py-2 px-3">Category</th>
                          <th className="py-2 px-3">Dish Name</th>
                          <th className="py-2 px-3 text-right">Price</th>
                          {preview.validRows.some((r) => r.aggregatorPrice !== undefined) && (
                            <th className="py-2 px-3 text-right">Agg Price</th>
                          )}
                          <th className="py-2 px-3">Diet</th>
                          <th className="py-2 px-3">Station</th>
                          <th className="py-2 px-3">Tax</th>
                          <th className="py-2 px-3 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F0EBE2]">
                        {preview.validRows.slice(0, 25).map((row) => (
                          <tr key={`${row.rowNumber}-${row.name}`}>
                            <td className="py-2 px-3 text-[#6E6359] whitespace-nowrap">
                              {row.category}
                            </td>
                            <td className="py-2 px-3 font-semibold text-[#1C1613]">
                              {row.name}
                            </td>
                            <td className="py-2 px-3 text-right font-mono font-bold tabular-nums">
                              {formatINR(row.price)}
                            </td>
                            {preview.validRows.some((r) => r.aggregatorPrice !== undefined) && (
                              <td className="py-2 px-3 text-right font-mono tabular-nums text-[#B91C1C]">
                                {row.aggregatorPrice !== undefined
                                  ? formatINR(row.aggregatorPrice)
                                  : 'Auto'}
                              </td>
                            )}
                            <td className="py-2 px-3 whitespace-nowrap">
                              {row.dietary === 'NON_VEG'
                                ? 'Non-Veg'
                                : row.dietary === 'EGG'
                                ? 'Egg'
                                : 'Veg'}
                            </td>
                            <td className="py-2 px-3 whitespace-nowrap">
                              {row.station === 'BARISTA' ? 'Barista' : 'Kitchen'}
                            </td>
                            <td className="py-2 px-3 whitespace-nowrap">
                              {row.taxExempt ? (
                                <span className="font-semibold text-[#15803D]">
                                  0% GST
                                </span>
                              ) : (
                                <span className="text-[#6E6359]">Standard</span>
                              )}
                            </td>
                            <td className="py-2 px-3 text-right whitespace-nowrap">
                              {mode === 'REPLACE' ? (
                                <span className="px-2 py-0.5 rounded bg-[#FAF8F4] border border-[#E2DACD] font-semibold text-[#1C1613]">
                                  Import
                                </span>
                              ) : row.isUpdateMatch ? (
                                <span className="px-2 py-0.5 rounded bg-brand-accent-soft text-brand-accent font-semibold">
                                  Update
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded bg-emerald-50 text-[#15803D] font-semibold">
                                  New
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Mode Selector */}
              <div className="bg-white rounded-2xl border border-[#E7E2D8] p-4 space-y-3">
                <p className="text-xs font-bold text-[#1C1613]">2. Import Mode</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setMode('APPEND');
                      setConfirmReplace(false);
                    }}
                    className={`min-h-[54px] p-3 rounded-xl border text-left transition-colors ${
                      mode === 'APPEND'
                        ? 'border-brand-accent bg-brand-accent-soft'
                        : 'border-[#E2DACD] bg-[#FAF8F4]'
                    }`}
                  >
                    <span className="block text-xs font-bold text-[#1C1613]">
                      Append &amp; Update Matching (Recommended)
                    </span>
                    <span className="block text-[11px] text-[#6E6359] mt-0.5">
                      Adds new dishes and updates existing price/details where Category + Name match.
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setMode('REPLACE')}
                    className={`min-h-[54px] p-3 rounded-xl border text-left transition-colors ${
                      mode === 'REPLACE'
                        ? 'border-[#B91C1C] bg-rose-50'
                        : 'border-[#E2DACD] bg-[#FAF8F4]'
                    }`}
                  >
                    <span className="block text-xs font-bold text-[#B91C1C]">
                      Replace Entire Menu
                    </span>
                    <span className="block text-[11px] text-[#6E6359] mt-0.5">
                      Clears current {cafe.menuItems.length} dishes and replaces with this CSV only.
                    </span>
                  </button>
                </div>

                {mode === 'REPLACE' && (
                  <label className="flex items-start gap-2.5 p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-[#991B1B] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={confirmReplace}
                      onChange={(e) => setConfirmReplace(e.target.checked)}
                      className="w-4 h-4 mt-0.5 accent-[#B91C1C] shrink-0"
                    />
                    <span>
                      I confirm I want to replace all {cafe.menuItems.length} existing menu items with the {preview.validRows.length} rows from this CSV.
                    </span>
                  </label>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-4 border-t border-[#EAE4D9] bg-white flex flex-wrap items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={importing}
            onClick={onClose}
            className="min-h-[44px] px-4 rounded-xl border border-[#D8D0C3] text-xs font-semibold text-[#1C1613]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!canImport}
            onClick={() => void handleImportConfirm()}
            className="min-h-[44px] px-5 rounded-xl bg-brand-accent disabled:opacity-40 text-white text-xs font-bold flex items-center gap-2"
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>
              {importing
                ? 'Importing Menu...'
                : mode === 'REPLACE'
                ? `Replace Menu (${preview?.validRows.length || 0} items)`
                : `Import ${preview?.validRows.length || 0} Rows`}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}

import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, Droplet, FileWarning, RefreshCw, X } from "lucide-react";

interface PrinterAlertModalProps {
  paperEmpty: boolean;
  lowInk: boolean;
  printerName?: string;
  resolving?: boolean;
  onResolvePaper: () => void;
  onResolveInk: () => void;
  onDismissInk?: () => void;
}

export function PrinterAlertModal({
  paperEmpty,
  lowInk,
  printerName,
  resolving = false,
  onResolvePaper,
  onResolveInk,
  onDismissInk,
}: PrinterAlertModalProps) {
  const isOpen = paperEmpty || lowInk;

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          key="printer-alert-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/65 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="printer-alert-title"
        >
          <motion.div
            key="printer-alert-card"
            initial={{ scale: 0.9, opacity: 0, y: 16 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.92, opacity: 0, y: 12 }}
            transition={{ type: "spring", stiffness: 260, damping: 22 }}
            className="w-full max-w-md rounded-3xl bg-white shadow-2xl border border-slate-200 overflow-hidden"
          >
            {/* Header banner */}
            <div
              className={`px-6 py-5 flex items-center justify-between ${
                paperEmpty ? "bg-red-50 border-b border-red-100" : "bg-amber-50 border-b border-amber-100"
              }`}
            >
              <div className="flex items-center gap-3">
                <div
                  className={`w-12 h-12 rounded-2xl flex items-center justify-center ${
                    paperEmpty ? "bg-red-100 text-red-600" : "bg-amber-100 text-amber-600"
                  }`}
                >
                  {paperEmpty ? <FileWarning size={26} /> : <Droplet size={26} />}
                </div>
                <div className="text-left">
                  <span
                    className={`text-[11px] font-extrabold uppercase tracking-wider px-2.5 py-0.5 rounded-full ${
                      paperEmpty ? "bg-red-600 text-white" : "bg-amber-500 text-white"
                    }`}
                  >
                    {paperEmpty ? "Action Required" : "Low Supply Warning"}
                  </span>
                  <h2 id="printer-alert-title" className="mt-1 font-display text-xl font-extrabold text-ink">
                    {paperEmpty && lowInk
                      ? "No Paper & Low Ink"
                      : paperEmpty
                      ? "No Paper in Printing Machine"
                      : "Low Ink in Printing Machine"}
                  </h2>
                </div>
              </div>

              {!paperEmpty && onDismissInk && (
                <button
                  type="button"
                  onClick={onDismissInk}
                  aria-label="Dismiss low ink warning"
                  className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-amber-100/60 transition-colors"
                >
                  <X size={20} />
                </button>
              )}
            </div>

            {/* Body */}
            <div className="p-6 space-y-4 text-left">
              {paperEmpty && (
                <div className="p-4 rounded-2xl bg-red-50/70 border border-red-200 flex items-start gap-3">
                  <AlertTriangle className="text-red-600 shrink-0 mt-0.5" size={20} />
                  <div>
                    <p className="font-bold text-sm text-red-900">No papers in the printing machine</p>
                    <p className="mt-1 text-sm text-red-700">
                      Please insert new printing pages into the paper tray to resume printing.
                    </p>
                  </div>
                </div>
              )}

              {lowInk && (
                <div className="p-4 rounded-2xl bg-amber-50/70 border border-amber-200 flex items-start gap-3">
                  <Droplet className="text-amber-600 shrink-0 mt-0.5" size={20} />
                  <div>
                    <p className="font-bold text-sm text-amber-900">Lesser / low ink detected</p>
                    <p className="mt-1 text-sm text-amber-800">
                      The printing machine is running low on ink or toner. Please refill or replace the cartridge.
                    </p>
                  </div>
                </div>
              )}

              {printerName && (
                <p className="text-xs text-muted font-medium">
                  Printer: <span className="font-semibold text-ink">{printerName}</span>
                </p>
              )}

              {/* Actions */}
              <div className="pt-2 flex flex-col gap-2.5">
                {paperEmpty && (
                  <button
                    type="button"
                    disabled={resolving}
                    onClick={onResolvePaper}
                    className="w-full py-3.5 px-5 rounded-2xl bg-primary hover:bg-primary-dark disabled:opacity-60 text-white font-extrabold text-sm shadow-md transition-all flex items-center justify-center gap-2"
                  >
                    <RefreshCw size={18} className={resolving ? "animate-spin" : ""} />
                    I&apos;ve Inserted New Printing Pages
                  </button>
                )}

                {lowInk && (
                  <div className="flex gap-2.5">
                    <button
                      type="button"
                      disabled={resolving}
                      onClick={onResolveInk}
                      className={`flex-1 py-3 px-4 rounded-2xl font-bold text-sm transition-all flex items-center justify-center gap-2 ${
                        paperEmpty
                          ? "bg-slate-100 hover:bg-slate-200 text-ink"
                          : "bg-amber-500 hover:bg-amber-600 text-white shadow-md"
                      }`}
                    >
                      <Droplet size={16} />
                      Ink Refilled
                    </button>
                    {!paperEmpty && onDismissInk && (
                      <button
                        type="button"
                        onClick={onDismissInk}
                        className="px-5 py-3 rounded-2xl bg-slate-100 hover:bg-slate-200 text-ink font-bold text-sm transition-all"
                      >
                        Dismiss
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

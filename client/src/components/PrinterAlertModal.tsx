import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, FileWarning, PlugZap, Printer, ShieldAlert, X } from "lucide-react";
import { PrinterHealthStatus } from "../types";

interface PrinterAlertModalProps {
  status: PrinterHealthStatus;
  open: boolean;
  printerName?: string;
  errorMessage?: string | null;
  onDismissWarning?: () => void;
}

interface ModalCopy {
  title: string;
  message: string;
  badge: string;
  tone: "red" | "amber" | "slate";
}

const MODAL_CONTENT: Record<string, ModalCopy> = {
  PAPER_EMPTY: {
    title: "📄 Oops! Out of Paper",
    message:
      "Our printer has run out of paper. We're sorry for the inconvenience 😊 Please try again once the paper tray has been refilled.",
    badge: "Paper Tray Empty",
    tone: "red",
  },
  TONER_EMPTY: {
    title: "🖨️ Toner Empty",
    message:
      "Our printer needs a toner replacement. We're sorry for the inconvenience 😊 Printing will resume once the issue is resolved.",
    badge: "Toner Replacement Required",
    tone: "red",
  },
  TONER_LOW: {
    title: "⚠️ Toner Running Low",
    message: "Our printer toner is running low. Printing may be affected soon.",
    badge: "Low Toner Warning",
    tone: "amber",
  },
  PAPER_JAM: {
    title: "⚠️ Paper Jam Detected",
    message:
      "A paper jam has been detected. We're sorry for the inconvenience 😊 Please wait while the issue is resolved.",
    badge: "Paper Jam",
    tone: "red",
  },
  PRINTER_DISCONNECTED: {
    title: "🔌 Printer Connection Lost",
    message: "We are temporarily unable to communicate with the printer. Please try again shortly.",
    badge: "Printer Offline",
    tone: "slate",
  },
  COVER_OPEN: {
    title: "⚠️ Printer Cover Open",
    message: "Please wait while the printer cover issue is resolved.",
    badge: "Cover Open",
    tone: "red",
  },
  PRINTER_ERROR: {
    title: "⚠️ Printer Unavailable",
    message:
      "The printer is currently reporting a hardware error. Please wait while the issue is resolved.",
    badge: "Printer Error",
    tone: "red",
  },
};

export function PrinterAlertModal({
  status,
  open,
  printerName,
  errorMessage,
  onDismissWarning,
}: PrinterAlertModalProps) {
  const copy = MODAL_CONTENT[status];
  const isOpen = open && Boolean(copy);
  const isWarningOnly = status === "TONER_LOW";

  if (!copy) {
    return null;
  }

  const headerStyles =
    copy.tone === "amber"
      ? "bg-amber-50 border-b border-amber-100"
      : copy.tone === "slate"
      ? "bg-slate-100 border-b border-slate-200"
      : "bg-red-50 border-b border-red-100";

  const iconBoxStyles =
    copy.tone === "amber"
      ? "bg-amber-100 text-amber-600"
      : copy.tone === "slate"
      ? "bg-slate-200 text-slate-700"
      : "bg-red-100 text-red-600";

  const badgeStyles =
    copy.tone === "amber"
      ? "bg-amber-500 text-white"
      : copy.tone === "slate"
      ? "bg-slate-700 text-white"
      : "bg-red-600 text-white";

  const bodyStyles =
    copy.tone === "amber"
      ? "bg-amber-50/70 border-amber-200 text-amber-900"
      : copy.tone === "slate"
      ? "bg-slate-50 border-slate-200 text-slate-800"
      : "bg-red-50/70 border-red-200 text-red-900";

  const renderIcon = () => {
    if (status === "PAPER_EMPTY") return <FileWarning size={26} />;
    if (status === "PRINTER_DISCONNECTED") return <PlugZap size={26} />;
    if (status === "TONER_EMPTY") return <Printer size={26} />;
    if (status === "COVER_OPEN" || status === "PRINTER_ERROR") return <ShieldAlert size={26} />;
    return <AlertTriangle size={26} />;
  };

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
            key={`printer-alert-card-${status}`}
            initial={{ scale: 0.9, opacity: 0, y: 16 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.92, opacity: 0, y: 12 }}
            transition={{ type: "spring", stiffness: 260, damping: 22 }}
            className="w-full max-w-md rounded-3xl bg-white shadow-2xl border border-slate-200 overflow-hidden"
          >
            {/* Header banner */}
            <div className={`px-6 py-5 flex items-center justify-between ${headerStyles}`}>
              <div className="flex items-center gap-3">
                <div className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 ${iconBoxStyles}`}>
                  {renderIcon()}
                </div>
                <div className="text-left">
                  <span
                    className={`text-[11px] font-extrabold uppercase tracking-wider px-2.5 py-0.5 rounded-full ${badgeStyles}`}
                  >
                    {copy.badge}
                  </span>
                  <h2 id="printer-alert-title" className="mt-1 font-display text-xl font-extrabold text-ink">
                    {copy.title}
                  </h2>
                </div>
              </div>

              {isWarningOnly && onDismissWarning && (
                <button
                  type="button"
                  onClick={onDismissWarning}
                  aria-label="Dismiss warning"
                  className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-amber-100/60 transition-colors"
                >
                  <X size={20} />
                </button>
              )}
            </div>

            {/* Body */}
            <div className="p-6 space-y-4 text-left">
              <div className={`p-4 rounded-2xl border ${bodyStyles}`}>
                <p className="text-sm font-medium leading-relaxed">{copy.message}</p>
                {errorMessage && status === "PRINTER_ERROR" && (
                  <p className="mt-2 text-xs opacity-80">{errorMessage}</p>
                )}
              </div>

              <div className="flex items-center justify-between text-xs text-muted font-medium">
                <span>
                  Printer: <span className="font-semibold text-ink">{printerName || "Brother DCP-L2531DW"}</span>
                </span>
                {!isWarningOnly && (
                  <span className="inline-flex items-center gap-1.5 text-slate-500">
                    <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
                    Waiting for recovery…
                  </span>
                )}
              </div>

              {isWarningOnly && onDismissWarning && (
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={onDismissWarning}
                    className="w-full py-3 px-4 rounded-2xl bg-amber-500 hover:bg-amber-600 text-white font-bold text-sm shadow-md transition-all"
                  >
                    Continue
                  </button>
                </div>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

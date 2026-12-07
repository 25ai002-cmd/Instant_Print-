import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { AlertTriangle } from "lucide-react";
import { Logo } from "../components/Logo";
import { StatusRing } from "../components/StatusRing";
import { PrinterAlertModal } from "../components/PrinterAlertModal";
import { usePrinterMonitor } from "../hooks/usePrinterMonitor";
import { getPrintStatus } from "../services/api";
import { PrintJobInfo } from "../types";

const FAULT_STATES = new Set(["PAPER_EMPTY", "OUT_OF_INK", "OFFLINE", "ERROR"]);

export function PrintingScreen() {
  const { sessionId } = useParams<{ sessionId: string }>();
  const navigate = useNavigate();
  const [job, setJob] = useState<PrintJobInfo | null>(null);
  const { printer, shouldShowModal, dismissWarning } = usePrinterMonitor();

  useEffect(() => {
    if (!sessionId) return;
    const t = setInterval(async () => {
      try {
        const status = await getPrintStatus(sessionId);
        if (status.printJob) setJob(status.printJob);
        if (status.stage === "COMPLETED") {
          navigate(`/complete/${sessionId}`);
        }
      } catch {
        // transient — keep polling
      }
    }, 1000);
    return () => clearInterval(t);
  }, [sessionId, navigate]);

  const isFault = Boolean((job && FAULT_STATES.has(job.state)) || printer.isCritical);

  if (isFault) {
    return (
      <div className="mobile-shell items-center justify-center text-center px-6">
        <PrinterAlertModal
          status={printer.isCritical ? printer.status : "PRINTER_ERROR"}
          open={shouldShowModal || isFault}
          printerName={printer.printerName}
          errorMessage={job?.error || printer.errorMessage}
          onDismissWarning={dismissWarning}
        />
        <div className="w-20 h-20 rounded-full bg-danger/10 flex items-center justify-center mb-6">
          <AlertTriangle className="text-danger" size={40} />
        </div>
        <h1 className="font-display text-2xl font-extrabold text-ink">Printing Paused</h1>
        <p className="mt-2 text-muted text-sm max-w-sm">
          {job?.error || printer.errorMessage || "A printer issue occurred. Your paid order has been safely preserved."}
        </p>
        <p className="mt-4 text-xs text-slate-500 max-w-sm">
          To prevent duplicate copies, please wait for the issue to be resolved or ask an attendant to verify your print job.
        </p>
      </div>
    );
  }

  const progress = job?.progressPercent ?? 0;

  return (
    <div className="mobile-shell items-center justify-center text-center">
      <PrinterAlertModal
        status={printer.status}
        open={shouldShowModal}
        printerName={printer.printerName}
        errorMessage={printer.errorMessage}
        onDismissWarning={dismissWarning}
      />
      <div className="pb-6">
        <Logo />
      </div>
      <StatusRing percent={progress} size={240}>
        <span className="font-display text-4xl font-extrabold text-primary">{progress}%</span>
      </StatusRing>
      <h1 className="mt-8 font-display text-2xl font-extrabold text-ink">Printing…</h1>
      <p className="mt-2 text-muted">
        {job?.estimatedSecondsRemaining ? `About ${job.estimatedSecondsRemaining}s remaining` : "Please wait"}
      </p>
      <p className="mt-6 text-sm text-muted">Please don't close this page or walk away from the machine.</p>
    </div>
  );
}

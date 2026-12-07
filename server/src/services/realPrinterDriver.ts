import { exec } from "child_process";
import fs from "fs";
import { PrintJobInfo, PrinterState } from "../types/session";
import { PrinterDriver } from "./printerSimulator";
import { convertToPdfIfNeeded } from "./officeConverter";
import { printerMonitor } from "./printerMonitor";

let pdfToPrinter: any = null;
try {
  pdfToPrinter = require("pdf-to-printer");
} catch {
  pdfToPrinter = null;
}

export interface PrinterSupplyStatus {
  paperEmpty: boolean;
  lowInk: boolean;
}

export class UniversalPrinterDriver implements PrinterDriver {
  private jobs = new Map<
    string,
    {
      info: PrintJobInfo;
      timer?: NodeJS.Timeout;
      startedAt: number;
      estSeconds: number;
      spooled: boolean;
      sawActiveQueue: boolean;
      faultedDuringPrint: boolean;
    }
  >();
  public detectedPrinterName: string | null = null;
  public availablePrinters: string[] = [];

  constructor() {
    const syncFromMonitor = () => {
      const snap = printerMonitor.getLatestSnapshot();
      this.availablePrinters = snap.availablePrinters;
      this.detectedPrinterName = snap.connectionStatus === "CONNECTED" ? snap.printerName : snap.printerName || null;
    };
    syncFromMonitor();
    printerMonitor.on("statusChange", syncFromMonitor);
  }

  public getSupplyStatus(): PrinterSupplyStatus {
    const snap = printerMonitor.getLatestSnapshot();
    return {
      paperEmpty: snap.status === "PAPER_EMPTY",
      lowInk: snap.status === "TONER_LOW" || snap.status === "TONER_EMPTY",
    };
  }

  /** Refreshes real hardware/spooler state via PrinterMonitorService. */
  public async refreshPrinters(): Promise<string[]> {
    const snap = await printerMonitor.pollNow();
    this.availablePrinters = snap.availablePrinters;
    if (snap.printerName) {
      this.detectedPrinterName = snap.printerName;
    }
    return this.availablePrinters;
  }

  public setPrinter(printerName: string): boolean {
    this.detectedPrinterName = printerName;
    printerMonitor.setPreferredPrinter(printerName);
    console.log(`[UniversalPrinterDriver] Active printer updated to: "${printerName}"`);
    return true;
  }

  private mapMonitorStateToJobState(): { state: PrinterState; error?: string } | null {
    const snap = printerMonitor.getLatestSnapshot();
    switch (snap.status) {
      case "PAPER_EMPTY":
        return { state: "PAPER_EMPTY", error: snap.errorMessage || "Paper tray is empty." };
      case "TONER_EMPTY":
        return { state: "OUT_OF_INK", error: snap.errorMessage || "Toner cartridge is empty." };
      case "PAPER_JAM":
        return { state: "ERROR", error: snap.errorMessage || "Paper jam detected." };
      case "COVER_OPEN":
        return { state: "ERROR", error: snap.errorMessage || "Printer cover is open." };
      case "PRINTER_DISCONNECTED":
        return { state: "OFFLINE", error: snap.errorMessage || "Printer disconnected or offline." };
      case "PRINTER_ERROR":
        return { state: "ERROR", error: snap.errorMessage || "Printer hardware error." };
      default:
        return null;
    }
  }

  async startJob(sessionId: string, totalPages: number, filePath?: string, options?: any): Promise<void> {
    const existing = this.jobs.get(sessionId);
    if (existing && existing.spooled) {
      console.warn(`[UniversalPrinterDriver] Duplicate print prevented for session ${sessionId}.`);
      return;
    }
    this.cancelJob(sessionId);

    // Poll hardware right before spooling
    const snap = await printerMonitor.pollNow();
    const printerName = snap.printerName || this.detectedPrinterName || "Brother DCP-L2530DW series";
    const startedAt = Date.now();
    const isDoubleSided = options?.sides === "DOUBLE";
    const estSeconds = Math.max(10, Math.ceil(6 + (totalPages || 1) * (isDoubleSided ? 4.5 : 3)));

    const initialFault = this.mapMonitorStateToJobState();
    if (initialFault || !snap.canAcceptPrintJobs) {
      const faultInfo: PrintJobInfo = {
        state: initialFault?.state || "ERROR",
        progressPercent: 0,
        estimatedSecondsRemaining: 0,
        error: initialFault?.error || snap.errorMessage || "Printer is not ready.",
      };
      this.jobs.set(sessionId, {
        info: faultInfo,
        startedAt,
        estSeconds,
        spooled: false,
        sawActiveQueue: false,
        faultedDuringPrint: true,
      });
      console.warn(`[UniversalPrinterDriver] Blocked job ${sessionId}: printer status=${snap.status}`);
      return;
    }

    const info: PrintJobInfo = {
      state: "RECEIVING",
      progressPercent: 10,
      estimatedSecondsRemaining: Math.ceil(estSeconds),
    };

    const timer = setInterval(() => {
      const job = this.jobs.get(sessionId);
      if (!job) return;

      const currentSnap = printerMonitor.getLatestSnapshot();
      if (currentSnap.activeSpoolerJobs > 0) {
        job.sawActiveQueue = true;
      }

      const fault = this.mapMonitorStateToJobState();
      if (fault) {
        job.faultedDuringPrint = true;
        job.info.state = fault.state;
        job.info.error = fault.error;
        job.info.estimatedSecondsRemaining = 0;
        if (job.timer) {
          clearInterval(job.timer);
          job.timer = undefined;
        }
        return;
      }

      const elapsed = (Date.now() - job.startedAt) / 1000;
      if (job.info.state === "RECEIVING") {
        job.info.state = "PRINTING";
        job.info.progressPercent = 30;
      } else if (job.info.state === "PRINTING") {
        const progress = Math.min(95, Math.round(30 + (elapsed / job.estSeconds) * 65));
        job.info.progressPercent = progress;
        job.info.estimatedSecondsRemaining = Math.max(1, Math.ceil(job.estSeconds - elapsed));

        // Never mark COMPLETED if a fault occurred or spooler still has active jobs
        if (
          job.spooled &&
          !job.faultedDuringPrint &&
          currentSnap.canAcceptPrintJobs &&
          elapsed >= job.estSeconds &&
          currentSnap.activeSpoolerJobs === 0
        ) {
          job.info.state = "COMPLETED";
          job.info.progressPercent = 100;
          job.info.estimatedSecondsRemaining = 0;
          if (job.timer) {
            clearInterval(job.timer);
            job.timer = undefined;
          }
        }
      }
    }, 500);

    this.jobs.set(sessionId, {
      info,
      timer,
      startedAt,
      estSeconds,
      spooled: !filePath || !fs.existsSync(filePath),
      sawActiveQueue: false,
      faultedDuringPrint: false,
    });

    // Execute physical spooler command to send file directly to local USB / Wi-Fi printer
    if (filePath && fs.existsSync(filePath)) {
      try {
        const fileToSpool = await convertToPdfIfNeeded(filePath, options);
        console.log(`[UniversalPrinterDriver] Spooling file "${fileToSpool}" to physical printer "${printerName}"...`);

        if (process.platform === "win32") {
          const escapedPrinter = printerName.replace(/'/g, "''");
          const duplexMode = options?.sides === "DOUBLE" ? "TwoSidedLongEdge" : "OneSided";

          // Dynamically configure Windows OS Print Ticket DuplexingMode for Brother/HP physical printer
          exec(`powershell -Command "Set-PrintConfiguration -PrinterName '${escapedPrinter}' -DuplexingMode ${duplexMode}"`, (setErr) => {
            if (setErr) {
              console.warn(`[UniversalPrinterDriver] Set-PrintConfiguration notice: ${setErr.message}`);
            } else {
              console.log(`[UniversalPrinterDriver] ⚙️ Windows Printer DuplexingMode updated to: ${duplexMode}`);
            }
          });

          let spooled = false;
          if (pdfToPrinter) {
            try {
              const printConfig: any = { printer: printerName };
              if (options?.copies && options.copies > 1) {
                printConfig.copies = options.copies;
              }
              if (options?.pageRangeMode === "CUSTOM" && options?.customPageRange) {
                printConfig.pages = options.customPageRange;
              }
              if (options?.sides === "DOUBLE") {
                printConfig.sides = "duplexlong";
                printConfig.side = "duplex";
                printConfig.duplex = "duplexlong";
              } else {
                printConfig.sides = "simplex";
                printConfig.side = "simplex";
                printConfig.duplex = "simplex";
              }

              console.log(`[UniversalPrinterDriver] Spooling with options:`, printConfig);
              await pdfToPrinter.print(fileToSpool, printConfig);
              spooled = true;
              console.log(`[UniversalPrinterDriver] 🖨️ Physical print job spooled via pdf-to-printer to "${printerName}"!`);
            } catch (pErr: any) {
              console.warn(`[UniversalPrinterDriver] pdf-to-printer notice: ${pErr?.message}`);
            }
          }
          if (!spooled) {
            // PowerShell physical print spooling fallback
            const escapedPath = fileToSpool.replace(/'/g, "''");
            exec(
              `powershell -Command "Start-Process -FilePath '${escapedPath}' -Verb PrintTo -ArgumentList '${escapedPrinter}' -WindowStyle Hidden"`
            );
            console.log(`[UniversalPrinterDriver] 🖨️ Physical print job spooled via PowerShell PrintTo to "${printerName}"!`);
          }
        } else {
          // Linux / macOS CUPS lp spooling
          const rangeFlag = options?.pageRangeMode === "CUSTOM" && options?.customPageRange ? `-P ${options.customPageRange}` : "";
          const sidesFlag = options?.sides === "DOUBLE" ? "-o sides=two-sided-long-edge" : "-o sides=one-sided";
          exec(`lp -d "${printerName}" ${rangeFlag} ${sidesFlag} "${fileToSpool}"`);
          console.log(`[UniversalPrinterDriver] 🖨️ Physical print job spooled via CUPS lp to "${printerName}"!`);
        }
      } catch (err: any) {
        console.error(`[UniversalPrinterDriver] Physical print spooling warning:`, err?.message || err);
      } finally {
        const job = this.jobs.get(sessionId);
        if (job) {
          job.spooled = true;
        }
        // Immediately refresh printer/queue state after spooling to detect paper-out quickly
        void this.refreshPrinters();
      }
    }
  }

  getState(sessionId: string): PrintJobInfo | undefined {
    return this.jobs.get(sessionId)?.info;
  }

  wasSpooled(sessionId: string): boolean {
    return Boolean(this.jobs.get(sessionId)?.spooled);
  }

  cancelJob(sessionId: string): void {
    const job = this.jobs.get(sessionId);
    if (job) {
      if (job.timer) clearInterval(job.timer);
      this.jobs.delete(sessionId);
    }
  }
}

export const realBrotherPrinterDriver = new UniversalPrinterDriver();

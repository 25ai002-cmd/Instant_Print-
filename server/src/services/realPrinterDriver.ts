import { exec } from "child_process";
import path from "path";
import fs from "fs";
import { PrintJobInfo, PrinterState } from "../types/session";
import { PrinterDriver } from "./printerSimulator";
import { convertToPdfIfNeeded } from "./officeConverter";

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
    }
  >();
  public detectedPrinterName: string | null = null;
  public availablePrinters: string[] = [];
  private hardwarePaperEmpty = false;
  private hardwareLowInk = false;
  private manualPaperEmpty = false;
  private manualLowInk = false;
  private activeQueueCount = 0;
  private lastRefreshAt = 0;
  private refreshInFlight: Promise<string[]> | null = null;

  constructor() {
    this.refreshPrinters();
    // Continuous USB & Wi-Fi printer auto-plug-and-play scanner (polls every 2s)
    setInterval(() => this.refreshPrinters(), 2000).unref();
  }

  public getSupplyStatus(): PrinterSupplyStatus {
    return {
      paperEmpty: this.hardwarePaperEmpty || this.manualPaperEmpty,
      lowInk: this.hardwareLowInk || this.manualLowInk,
    };
  }

  public setSupplyStatus(status: Partial<PrinterSupplyStatus>): PrinterSupplyStatus {
    if (typeof status.paperEmpty === "boolean") {
      this.manualPaperEmpty = status.paperEmpty;
      if (!status.paperEmpty) {
        this.hardwarePaperEmpty = false;
      }
    }
    if (typeof status.lowInk === "boolean") {
      this.manualLowInk = status.lowInk;
      if (!status.lowInk) {
        this.hardwareLowInk = false;
      }
    }
    return this.getSupplyStatus();
  }

  /** Scans local system OS for all installed physical printers (Windows PowerShell / Linux lpstat). */
  public refreshPrinters(): Promise<string[]> {
    if (this.refreshInFlight) {
      return this.refreshInFlight;
    }

    this.refreshInFlight = new Promise((resolve) => {
      const isWin = process.platform === "win32";
      const cmd = isWin
        ? 'powershell -NoProfile -Command "$gp = @(Get-Printer | Select-Object Name, @{N=\'Status\';E={$_.PrinterStatus.ToString()}}, JobCount); $wmi = @(Get-CimInstance Win32_Printer | Select-Object Name, PrinterState, DetectedErrorState, ExtendedDetectedErrorState); $jobs = @(Get-CimInstance Win32_PrintJob | Select-Object Name, JobStatus, Status, StatusMask); @{ gp = $gp; wmi = $wmi; jobs = $jobs } | ConvertTo-Json -Compress"'
        : "lpstat -p -l && lpstat -o";

      exec(cmd, (err, stdout) => {
        try {
          if (err || !stdout) {
            resolve(this.availablePrinters);
            return;
          }

          if (isWin) {
            try {
              const parsed = JSON.parse(stdout.trim());
              const gpList: Array<{ Name?: string; Status?: string; JobCount?: number }> = Array.isArray(parsed?.gp)
                ? parsed.gp
                : parsed?.gp
                ? [parsed.gp]
                : [];
              const wmiList: Array<{
                Name?: string;
                PrinterState?: number;
                DetectedErrorState?: number;
                ExtendedDetectedErrorState?: number;
              }> = Array.isArray(parsed?.wmi) ? parsed.wmi : parsed?.wmi ? [parsed.wmi] : [];
              const jobList: Array<{ Name?: string; JobStatus?: string; Status?: string; StatusMask?: number }> =
                Array.isArray(parsed?.jobs) ? parsed.jobs : parsed?.jobs ? [parsed.jobs] : [];

              const rawNames = gpList.map((p) => (p.Name || "").trim()).filter(Boolean);
              const filtered = rawNames.filter(
                (p) => !p.includes("PDF") && !p.includes("OneNote") && !p.includes("Fax") && !p.includes("XPS")
              );
              this.availablePrinters = filtered.length > 0 ? filtered : rawNames;

              // Instant USB Auto-Plug-and-Play binding:
              if (!this.detectedPrinterName || !this.availablePrinters.includes(this.detectedPrinterName)) {
                if (this.availablePrinters.length > 0) {
                  const preferred =
                    this.availablePrinters.find((p) => /brother|hp|canon|epson|xerox|samsung|ricoh|kyocera/i.test(p)) ||
                    this.availablePrinters[0];

                  if (this.detectedPrinterName !== preferred) {
                    this.detectedPrinterName = preferred;
                    console.log(`[UniversalPrinterDriver] 🖨️ USB/Wi-Fi Physical Printer Connected: "${preferred}"`);
                  }
                }
              }

              // Inspect active printer hardware paper, ink, and spooler queue status
              if (this.detectedPrinterName) {
                const activeName = this.detectedPrinterName;
                const activeGp = gpList.find((p) => p.Name?.trim() === activeName);
                const activeWmi = wmiList.find((p) => p.Name?.trim() === activeName);
                const activeJobs = jobList.filter((j) => {
                  const jobPrinter = (j.Name || "").split(",")[0].trim();
                  return jobPrinter === activeName;
                });

                const statusStr = (activeGp?.Status || "").toLowerCase();
                const printerState = activeWmi?.PrinterState ?? 0;
                const errCode = activeWmi?.DetectedErrorState ?? 0;
                const extErrCode = activeWmi?.ExtendedDetectedErrorState ?? 0;

                const jobPaperOut = activeJobs.some((j) => {
                  const js = `${j.JobStatus || ""} ${j.Status || ""}`.toLowerCase();
                  const mask = j.StatusMask ?? 0;
                  return (
                    (mask & 0x40) !== 0 || // JOB_STATUS_PAPEROUT
                    js.includes("paperout") ||
                    js.includes("paper out") ||
                    js.includes("out of paper") ||
                    js.includes("nopaper") ||
                    js.includes("no paper")
                  );
                });

                this.hardwarePaperEmpty =
                  statusStr.includes("paperout") ||
                  statusStr.includes("nopaper") ||
                  statusStr.includes("outofpaper") ||
                  statusStr.includes("paperproblem") ||
                  (printerState & 0x10) !== 0 || // PrinterState: Paper Out
                  (printerState & 0x40) !== 0 || // PrinterState: Paper Problem
                  errCode === 4 ||
                  extErrCode === 4 ||
                  extErrCode === 11 ||
                  jobPaperOut;

                this.hardwareLowInk =
                  statusStr.includes("tonerlow") ||
                  statusStr.includes("notoner") ||
                  (printerState & 0x20000) !== 0 || // Toner Low
                  (printerState & 0x40000) !== 0 || // No Toner
                  errCode === 5 ||
                  errCode === 6 ||
                  extErrCode === 5 ||
                  extErrCode === 6;

                const gpJobCount = typeof activeGp?.JobCount === "number" ? activeGp.JobCount : 0;
                const nonPrintedJobs = activeJobs.filter((j) => {
                  const mask = j.StatusMask ?? 0;
                  const js = `${j.JobStatus || ""} ${j.Status || ""}`.toLowerCase();
                  const isDone = (mask & 0x80) !== 0 || (mask & 0x100) !== 0 || js.includes("printed") || js.includes("deleted");
                  return !isDone;
                });
                this.activeQueueCount = Math.max(gpJobCount, nonPrintedJobs.length);
              }
            } catch {
              // Fallback if JSON parse fails
            }
            this.lastRefreshAt = Date.now();
            resolve(this.availablePrinters);
            return;
          }

          // Linux / macOS lpstat -p -l && lpstat -o parsing
          const lines = stdout.split(/\r?\n/);
          const printerNames: string[] = [];
          let inActiveSection = false;
          let linuxPaperEmpty = false;
          let linuxLowInk = false;
          let linuxQueueCount = 0;

          for (const line of lines) {
            const match = line.match(/^printer\s+(\S+)\s+/);
            if (match) {
              const name = match[1].trim();
              printerNames.push(name);
              inActiveSection = name === this.detectedPrinterName;
            } else if (inActiveSection) {
              const lower = line.toLowerCase();
              if (lower.includes("media-empty") || lower.includes("media-needed") || lower.includes("out of paper")) {
                linuxPaperEmpty = true;
              }
              if (
                lower.includes("toner-low") ||
                lower.includes("toner-empty") ||
                lower.includes("marker-supply-low") ||
                lower.includes("marker-supply-empty")
              ) {
                linuxLowInk = true;
              }
            }
            if (this.detectedPrinterName && line.startsWith(`${this.detectedPrinterName}-`)) {
              linuxQueueCount++;
            }
          }

          const filtered = printerNames.filter(
            (p) => p.length > 0 && !p.includes("PDF") && !p.includes("OneNote") && !p.includes("Fax") && !p.includes("XPS")
          );
          this.availablePrinters = filtered.length > 0 ? filtered : printerNames;

          if (!this.detectedPrinterName || !this.availablePrinters.includes(this.detectedPrinterName)) {
            if (this.availablePrinters.length > 0) {
              const preferred =
                this.availablePrinters.find((p) => /brother|hp|canon|epson|xerox|samsung|ricoh|kyocera/i.test(p)) ||
                this.availablePrinters[0];

              if (this.detectedPrinterName !== preferred) {
                this.detectedPrinterName = preferred;
                console.log(`[UniversalPrinterDriver] 🖨️ USB/Wi-Fi Physical Printer Connected: "${preferred}"`);
              }
            }
          }

          if (this.detectedPrinterName) {
            this.hardwarePaperEmpty = linuxPaperEmpty;
            this.hardwareLowInk = linuxLowInk;
            this.activeQueueCount = linuxQueueCount;
          }

          this.lastRefreshAt = Date.now();
          resolve(this.availablePrinters);
        } finally {
          this.refreshInFlight = null;
        }
      });
    });

    return this.refreshInFlight;
  }

  public setPrinter(printerName: string): boolean {
    this.detectedPrinterName = printerName;
    console.log(`[UniversalPrinterDriver] Active printer updated to: "${printerName}"`);
    return true;
  }

  async startJob(sessionId: string, totalPages: number, filePath?: string, options?: any): Promise<void> {
    this.cancelJob(sessionId);

    // Refresh OS printer list before spooling to ensure USB printer is active & check paper tray
    await this.refreshPrinters();

    const printerName = this.detectedPrinterName || "System Default Printer";
    const startedAt = Date.now();
    const isDoubleSided = options?.sides === "DOUBLE";
    const estSeconds = Math.max(10, Math.ceil(6 + (totalPages || 1) * (isDoubleSided ? 4.5 : 3)));

    const initialSupply = this.getSupplyStatus();
    if (initialSupply.paperEmpty) {
      const faultInfo: PrintJobInfo = {
        state: "PAPER_EMPTY",
        progressPercent: 0,
        estimatedSecondsRemaining: 0,
        error: "There is no paper in the printing machine. Please insert new printing pages.",
      };
      this.jobs.set(sessionId, {
        info: faultInfo,
        startedAt,
        estSeconds,
        spooled: false,
        sawActiveQueue: false,
      });
      console.warn(`[UniversalPrinterDriver] ⚠️ Cannot start job ${sessionId}: printer paper tray is empty.`);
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

      // Keep hardware paper/queue state fresh while a job is active
      if (Date.now() - this.lastRefreshAt > 1200) {
        void this.refreshPrinters();
      }

      if (this.activeQueueCount > 0) {
        job.sawActiveQueue = true;
      }

      const supplies = this.getSupplyStatus();
      if (supplies.paperEmpty) {
        job.info.state = "PAPER_EMPTY";
        job.info.error = "There is no paper in the printing machine. Please insert new printing pages.";
        job.info.estimatedSecondsRemaining = 0;
        return;
      }

      // If paper was refilled and the job is already in the OS spooler queue, resume tracking
      if (job.info.state === "PAPER_EMPTY" && job.spooled) {
        job.info.state = "PRINTING";
        delete job.info.error;
      }

      const elapsed = (Date.now() - job.startedAt) / 1000;
      if (job.info.state === "RECEIVING") {
        job.info.state = "PRINTING";
        job.info.progressPercent = 30;
      } else if (job.info.state === "PRINTING") {
        const progress = Math.min(95, Math.round(30 + (elapsed / job.estSeconds) * 65));
        job.info.progressPercent = progress;
        job.info.estimatedSecondsRemaining = Math.max(1, Math.ceil(job.estSeconds - elapsed));

        // Only mark COMPLETED once spooled, minimum print time elapsed, paper is present, AND OS queue has drained
        if (job.spooled && elapsed >= job.estSeconds && this.activeQueueCount === 0) {
          job.info.state = "COMPLETED";
          job.info.progressPercent = 100;
          job.info.estimatedSecondsRemaining = 0;
          if (job.timer) clearInterval(job.timer);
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

  cancelJob(sessionId: string): void {
    const job = this.jobs.get(sessionId);
    if (job) {
      if (job.timer) clearInterval(job.timer);
      this.jobs.delete(sessionId);
    }
  }
}

export const realBrotherPrinterDriver = new UniversalPrinterDriver();

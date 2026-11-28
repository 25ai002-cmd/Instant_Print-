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
  private jobs = new Map<string, { info: PrintJobInfo; timer?: NodeJS.Timeout }>();
  public detectedPrinterName: string | null = null;
  public availablePrinters: string[] = [];
  private hardwarePaperEmpty = false;
  private hardwareLowInk = false;
  private manualPaperEmpty = false;
  private manualLowInk = false;

  constructor() {
    this.refreshPrinters();
    // Continuous USB & Wi-Fi printer auto-plug-and-play scanner (polls every 3s)
    setInterval(() => this.refreshPrinters(), 3000).unref();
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
    return new Promise((resolve) => {
      const isWin = process.platform === "win32";
      const cmd = isWin
        ? 'powershell -NoProfile -Command "$gp = @(Get-Printer | Select-Object Name, @{N=\'Status\';E={$_.PrinterStatus.ToString()}}); $wmi = @(Get-CimInstance Win32_Printer | Select-Object Name, DetectedErrorState, ExtendedDetectedErrorState); @{ gp = $gp; wmi = $wmi } | ConvertTo-Json -Compress"'
        : "lpstat -p -l";

      exec(cmd, (err, stdout) => {
        if (err || !stdout) {
          resolve(this.availablePrinters);
          return;
        }

        if (isWin) {
          try {
            const parsed = JSON.parse(stdout.trim());
            const gpList: Array<{ Name?: string; Status?: string }> = Array.isArray(parsed?.gp)
              ? parsed.gp
              : parsed?.gp
              ? [parsed.gp]
              : [];
            const wmiList: Array<{ Name?: string; DetectedErrorState?: number; ExtendedDetectedErrorState?: number }> =
              Array.isArray(parsed?.wmi) ? parsed.wmi : parsed?.wmi ? [parsed.wmi] : [];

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

            // Inspect active printer hardware paper & ink status
            if (this.detectedPrinterName) {
              const activeGp = gpList.find((p) => p.Name?.trim() === this.detectedPrinterName);
              const activeWmi = wmiList.find((p) => p.Name?.trim() === this.detectedPrinterName);
              const statusStr = (activeGp?.Status || "").toLowerCase();
              const errCode = activeWmi?.DetectedErrorState ?? 0;
              const extErrCode = activeWmi?.ExtendedDetectedErrorState ?? 0;

              this.hardwarePaperEmpty =
                statusStr.includes("paperout") ||
                statusStr.includes("nopaper") ||
                errCode === 4 ||
                extErrCode === 4;

              this.hardwareLowInk =
                statusStr.includes("tonerlow") ||
                statusStr.includes("notoner") ||
                errCode === 5 ||
                errCode === 6 ||
                extErrCode === 5 ||
                extErrCode === 6;
            }
          } catch {
            // Fallback if JSON parse fails
          }
          resolve(this.availablePrinters);
          return;
        }

        // Linux / macOS lpstat -p -l parsing
        const lines = stdout.split(/\r?\n/);
        const printerNames: string[] = [];
        let inActiveSection = false;
        let linuxPaperEmpty = false;
        let linuxLowInk = false;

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
        }

        resolve(this.availablePrinters);
      });
    });
  }

  public setPrinter(printerName: string): boolean {
    this.detectedPrinterName = printerName;
    console.log(`[UniversalPrinterDriver] Active printer updated to: "${printerName}"`);
    return true;
  }

  async startJob(sessionId: string, totalPages: number, filePath?: string, options?: any): Promise<void> {
    this.cancelJob(sessionId);

    // Refresh OS printer list before spooling to ensure USB printer is active
    await this.refreshPrinters();

    const printerName = this.detectedPrinterName || "System Default Printer";
    const startedAt = Date.now();
    const isDoubleSided = options?.sides === "DOUBLE";
    const estSeconds = Math.max(10, Math.ceil(6 + (totalPages || 1) * (isDoubleSided ? 4.5 : 3)));

    const info: PrintJobInfo = {
      state: "RECEIVING",
      progressPercent: 10,
      estimatedSecondsRemaining: Math.ceil(estSeconds),
    };

    const timer = setInterval(() => {
      const job = this.jobs.get(sessionId);
      if (!job) return;

      const elapsed = (Date.now() - startedAt) / 1000;
      if (job.info.state === "RECEIVING") {
        job.info.state = "PRINTING";
        job.info.progressPercent = 30;
      } else if (job.info.state === "PRINTING") {
        const progress = Math.min(95, Math.round(30 + (elapsed / estSeconds) * 65));
        job.info.progressPercent = progress;
        job.info.estimatedSecondsRemaining = Math.max(0, Math.ceil(estSeconds - elapsed));
      }
    }, 500);

    this.jobs.set(sessionId, { info, timer });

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
      }
    }

    // Complete job status after estimated spool duration
    setTimeout(() => {
      const job = this.jobs.get(sessionId);
      if (job) {
        job.info.state = "COMPLETED";
        job.info.progressPercent = 100;
        job.info.estimatedSecondsRemaining = 0;
        if (job.timer) clearInterval(job.timer);
      }
    }, estSeconds * 1000);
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

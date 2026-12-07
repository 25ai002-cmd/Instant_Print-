import { execFile } from "child_process";
import { EventEmitter } from "events";
import path from "path";
import fs from "fs";
import { getTrayPaperCount } from "./database";

export type PrinterHealthStatus =
  | "READY"
  | "TONER_LOW"
  | "PAPER_EMPTY"
  | "TONER_EMPTY"
  | "PAPER_JAM"
  | "COVER_OPEN"
  | "PRINTER_DISCONNECTED"
  | "PRINTER_ERROR"
  | "UNKNOWN";

export type HealthSeverity = "green" | "yellow" | "red" | "grey";

export interface HardwareProbeRaw {
  matchedPrinter: string;
  portName: string;
  driverName: string;
  pnpPresent: boolean;
  pnpOk: boolean;
  pnpName: string;
  pnpStatus: string;
  usbOpenOk: boolean;
  usbErrorCode: number;
  lptOk: boolean;
  lptByte: number;
  lptPaperEmpty: boolean;
  lptSelect: boolean;
  lptNotError: boolean;
  ieee1284Id: string;
  pjlCode?: string;
  pjlDisplay?: string;
  pjlOnline?: string;
  spoolerFound: boolean;
  isOffline: boolean;
  isOutOfPaper: boolean;
  isPaperJammed: boolean;
  isTonerLow: boolean;
  isDoorOpened: boolean;
  isInError: boolean;
  isPaused: boolean;
  isBusy: boolean;
  isPrinting: boolean;
  hasPaperProblem: boolean;
  needUserIntervention: boolean;
  numberOfJobs: number;
  queueStatus: string;
  wmiPrinterState: number;
  wmiDetectedErrorState: number;
  wmiExtendedErrorState: number;
  wmiWorkOffline: boolean;
  availablePrinters: string[];
  jobs: Array<{
    jobId: number;
    document: string;
    jobStatus: string;
    status: string;
    statusMask: number;
    pagesPrinted: number;
    totalPages: number;
  }>;
}

export interface PrinterHealthSnapshot {
  status: PrinterHealthStatus;
  severity: HealthSeverity;
  isCritical: boolean;
  canAcceptPrintJobs: boolean;
  printerName: string;
  model: string;
  portName: string;
  connectionStatus: "CONNECTED" | "DISCONNECTED" | "UNKNOWN";
  paperStatus: "OK" | "EMPTY" | "JAM" | "UNKNOWN";
  tonerStatus: "OK" | "LOW" | "EMPTY" | "UNKNOWN";
  coverStatus: "OK" | "OPEN" | "UNKNOWN";
  tonerSupportNote: string;
  errorMessage: string | null;
  lastSuccessfulCommunication: number | null;
  lastCheckedAt: number;
  activeSpoolerJobs: number;
  trayPaperCount: number;
  availablePrinters: string[];
  capabilities: {
    usbLptStatus: boolean;
    usb1284Id: boolean;
    pnpPresence: boolean;
    spoolerQueue: boolean;
    idleTonerTelemetry: boolean;
  };
  raw?: Partial<HardwareProbeRaw>;
}

const CRITICAL_STATUSES = new Set<PrinterHealthStatus>([
  "PAPER_EMPTY",
  "TONER_EMPTY",
  "PAPER_JAM",
  "COVER_OPEN",
  "PRINTER_DISCONNECTED",
  "PRINTER_ERROR",
]);

function parseModelFrom1284(ieee1284Id: string, fallbackName: string): string {
  const match = ieee1284Id.match(/MDL:([^;]+)/i);
  if (match && match[1]) return `Brother ${match[1].trim()}`;
  return fallbackName || process.env.PRINTER_NAME || "Brother DCP-L2531DW";
}

function getProbeExePath(): string {
  // Works both in ts-node (server/src/services) and compiled (server/dist/services)
  const candidates = [
    path.resolve(__dirname, "../../bin/BrotherUsbProbe.exe"),
    path.resolve(process.cwd(), "bin/BrotherUsbProbe.exe"),
    path.resolve(process.cwd(), "server/bin/BrotherUsbProbe.exe"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return candidates[0];
}

class PrinterMonitorService extends EventEmitter {
  private timer: NodeJS.Timeout | null = null;
  private pollInFlight: Promise<PrinterHealthSnapshot> | null = null;
  private preferredPrinterHint: string = process.env.PRINTER_NAME || "Brother DCP-L253";
  private lastSuccessfulCommunication: number | null = null;
  private latestSnapshot: PrinterHealthSnapshot;
  private onTransitionLogger?: (prev: PrinterHealthSnapshot, next: PrinterHealthSnapshot) => void;

  constructor() {
    super();
    this.latestSnapshot = {
      status: "UNKNOWN",
      severity: "grey",
      isCritical: false,
      canAcceptPrintJobs: false,
      printerName: process.env.PRINTER_NAME || "Brother DCP-L2530DW series",
      model: "Brother DCP-L2531DW / DCP-L2530DW",
      portName: "USB001",
      connectionStatus: "UNKNOWN",
      paperStatus: "UNKNOWN",
      tonerStatus: "UNKNOWN",
      coverStatus: "UNKNOWN",
      tonerSupportNote: "Checking Brother USB interface...",
      errorMessage: null,
      lastSuccessfulCommunication: null,
      lastCheckedAt: 0,
      activeSpoolerJobs: 0,
      trayPaperCount: 250,
      availablePrinters: [],
      capabilities: {
        usbLptStatus: false,
        usb1284Id: false,
        pnpPresence: false,
        spoolerQueue: false,
        idleTonerTelemetry: false,
      },
    };
  }

  public setTransitionLogger(logger: (prev: PrinterHealthSnapshot, next: PrinterHealthSnapshot) => void): void {
    this.onTransitionLogger = logger;
  }

  public setPreferredPrinter(printerName: string): void {
    if (printerName && printerName.trim()) {
      this.preferredPrinterHint = printerName.trim();
      void this.pollNow();
    }
  }

  public getLatestSnapshot(): PrinterHealthSnapshot {
    return this.latestSnapshot;
  }

  public canAcceptPrintJobs(): boolean {
    return this.latestSnapshot.canAcceptPrintJobs;
  }

  public start(): void {
    if (this.timer) return;
    const rawInterval = Number(process.env.PRINTER_POLL_INTERVAL_MS || 4000);
    const intervalMs = Math.min(5000, Math.max(3000, Number.isFinite(rawInterval) ? rawInterval : 4000));

    console.log(`[PrinterMonitor] Starting real-time Brother hardware monitor (interval: ${intervalMs}ms)...`);
    void this.pollNow();
    this.timer = setInterval(() => {
      void this.pollNow();
    }, intervalMs);
    this.timer.unref();
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public pollNow(): Promise<PrinterHealthSnapshot> {
    if (this.pollInFlight) {
      return this.pollInFlight;
    }

    this.pollInFlight = this.executeProbe()
      .then((next) => {
        const prev = this.latestSnapshot;
        this.latestSnapshot = next;

        const statusChanged = prev.status !== next.status;
        const errorChanged = prev.errorMessage !== next.errorMessage;
        const jobsChanged = prev.activeSpoolerJobs !== next.activeSpoolerJobs;
        const connChanged = prev.connectionStatus !== next.connectionStatus;
        const trayChanged = prev.trayPaperCount !== next.trayPaperCount;

        if (statusChanged || connChanged) {
          console.log(
            `[PrinterMonitor] Status transition: ${prev.status} -> ${next.status} (conn=${next.connectionStatus}, paper=${next.paperStatus}, tray=${next.trayPaperCount}, jobs=${next.activeSpoolerJobs})`
          );
          if (this.onTransitionLogger && prev.lastCheckedAt > 0) {
            try {
              this.onTransitionLogger(prev, next);
            } catch {
              // non-fatal
            }
          }
        }

        if (statusChanged || errorChanged || jobsChanged || connChanged || trayChanged) {
          this.emit("statusChange", next);
        }

        return next;
      })
      .finally(() => {
        this.pollInFlight = null;
      });

    return this.pollInFlight;
  }

  private executeProbe(): Promise<PrinterHealthSnapshot> {
    const now = Date.now();
    if (process.platform !== "win32") {
      return Promise.resolve({
        ...this.latestSnapshot,
        status: "UNKNOWN",
        severity: "grey",
        isCritical: false,
        canAcceptPrintJobs: false,
        connectionStatus: "UNKNOWN",
        errorMessage: "Hardware USB probe is only supported on Windows PrintATM kiosk host.",
        lastCheckedAt: now,
      });
    }

    const exePath = getProbeExePath();
    if (!fs.existsSync(exePath)) {
      return Promise.resolve({
        ...this.latestSnapshot,
        status: "UNKNOWN",
        severity: "grey",
        isCritical: false,
        canAcceptPrintJobs: false,
        connectionStatus: "UNKNOWN",
        errorMessage: `Hardware probe binary missing at ${exePath}`,
        lastCheckedAt: now,
      });
    }

    return new Promise((resolve) => {
      execFile(exePath, [this.preferredPrinterHint], { timeout: 3500 }, async (err, stdout) => {
        if (err || !stdout) {
          resolve({
            ...this.latestSnapshot,
            status: "UNKNOWN",
            severity: "grey",
            isCritical: false,
            canAcceptPrintJobs: false,
            connectionStatus: "UNKNOWN",
            paperStatus: "UNKNOWN",
            tonerStatus: "UNKNOWN",
            coverStatus: "UNKNOWN",
            errorMessage: err ? `Probe error: ${err.message}` : "Empty probe response",
            lastCheckedAt: now,
          });
          return;
        }

        try {
          const raw = JSON.parse(stdout.trim()) as HardwareProbeRaw;
          const trayCount = await getTrayPaperCount().catch(() => 250);
          resolve(this.evaluateRaw(raw, now, trayCount));
        } catch (parseErr: any) {
          resolve({
            ...this.latestSnapshot,
            status: "UNKNOWN",
            severity: "grey",
            isCritical: false,
            canAcceptPrintJobs: false,
            connectionStatus: "UNKNOWN",
            errorMessage: `Probe JSON parse error: ${parseErr?.message || "invalid"}`,
            lastCheckedAt: now,
          });
        }
      });
    });
  }

  private evaluateRaw(raw: HardwareProbeRaw, now: number, trayPaperCount: number): PrinterHealthSnapshot {
    const printerName = raw.matchedPrinter || this.latestSnapshot.printerName || "Brother DCP-L2530DW series";
    const model = parseModelFrom1284(raw.ieee1284Id || "", printerName);
    const portName = raw.portName || "USB001";

    // Inspect active spooler jobs for hardware fault hints
    let jobPaperOut = false;
    let jobJam = false;
    let jobCover = false;
    let jobTonerEmpty = false;
    let jobTonerLow = false;
    let jobError = false;
    let jobOffline = false;
    let activeJobCount = 0;

    for (const j of raw.jobs || []) {
      const mask = j.statusMask || 0;
      const js = `${j.jobStatus || ""} ${j.status || ""}`.toLowerCase();
      const isDone = (mask & 0x80) !== 0 || (mask & 0x100) !== 0 || js.includes("printed") || js.includes("deleted");
      if (!isDone) activeJobCount++;

      if ((mask & 0x40) !== 0 || js.includes("paperout") || js.includes("paper out") || js.includes("out of paper")) {
        jobPaperOut = true;
      }
      if (js.includes("jam")) jobJam = true;
      if (js.includes("door") || js.includes("cover")) jobCover = true;
      if (js.includes("no toner") || js.includes("toner empty") || js.includes("replace toner")) jobTonerEmpty = true;
      if (js.includes("toner low")) jobTonerLow = true;
      if ((mask & 0x02) !== 0 || (mask & 0x400) !== 0 || js.includes("error") || js.includes("intervention")) {
        jobError = true;
      }
      if ((mask & 0x20) !== 0 || js.includes("offline")) jobOffline = true;
    }

    const activeSpoolerJobs = Math.max(raw.numberOfJobs || 0, activeJobCount);

    // Check genuine USB connection state
    const isUsbPort = portName.toUpperCase().startsWith("USB");
    const usbLive = raw.lptOk || Boolean(raw.ieee1284Id);
    const pnpLive = raw.pnpPresent && raw.pnpOk;
    const isDisconnected =
      !raw.spoolerFound ||
      raw.isOffline ||
      raw.wmiWorkOffline ||
      jobOffline ||
      (isUsbPort && (!pnpLive || !usbLive));

    if (!isDisconnected && (usbLive || raw.spoolerFound)) {
      this.lastSuccessfulCommunication = now;
    }

    const pjlDisp = (raw.pjlDisplay || "").toLowerCase();
    const pjlPaperEmpty =
      pjlDisp.includes("no paper") ||
      pjlDisp.includes("load paper") ||
      pjlDisp.includes("add paper") ||
      pjlDisp.includes("paper empty") ||
      pjlDisp.includes("no tray");
    const pjlPaperJam = pjlDisp.includes("jam");
    const pjlCoverOpen = pjlDisp.includes("cover");

    // Spooler + WMI + USB LPT + PJL LCD + Tray Counter flags
    const paperEmpty =
      trayPaperCount <= 0 ||
      pjlPaperEmpty ||
      raw.lptPaperEmpty ||
      raw.isOutOfPaper ||
      raw.hasPaperProblem ||
      jobPaperOut ||
      raw.wmiDetectedErrorState === 4 ||
      raw.wmiExtendedErrorState === 4 ||
      raw.wmiExtendedErrorState === 11 ||
      (raw.wmiPrinterState & 0x10) !== 0 ||
      (raw.wmiPrinterState & 0x40) !== 0;

    const paperJam =
      pjlPaperJam ||
      raw.isPaperJammed ||
      jobJam ||
      raw.wmiExtendedErrorState === 8 ||
      (raw.wmiPrinterState & 0x08) !== 0;

    const coverOpen =
      pjlCoverOpen ||
      raw.isDoorOpened ||
      jobCover ||
      raw.wmiExtendedErrorState === 7 ||
      (raw.wmiPrinterState & 0x400000) !== 0;

    const tonerEmpty =
      jobTonerEmpty ||
      raw.wmiDetectedErrorState === 6 ||
      raw.wmiExtendedErrorState === 6 ||
      (raw.wmiPrinterState & 0x40000) !== 0;

    const tonerLow =
      raw.isTonerLow ||
      jobTonerLow ||
      raw.wmiDetectedErrorState === 5 ||
      raw.wmiExtendedErrorState === 5 ||
      (raw.wmiPrinterState & 0x20000) !== 0;

    const hardwareError =
      (raw.lptOk && !raw.lptNotError) ||
      (raw.lptOk && !raw.lptSelect) ||
      raw.isInError ||
      raw.needUserIntervention ||
      raw.isPaused ||
      jobError ||
      raw.wmiDetectedErrorState === 1 ||
      raw.wmiDetectedErrorState === 2 ||
      raw.wmiDetectedErrorState === 10;

    // Determine primary status in strict priority order
    let status: PrinterHealthStatus = "READY";
    let errorMessage: string | null = null;

    if (isDisconnected) {
      status = "PRINTER_DISCONNECTED";
      errorMessage = !pnpLive
        ? "Brother USB printer is disconnected or powered off."
        : "Printer is offline in Windows Print Spooler.";
    } else if (paperJam) {
      status = "PAPER_JAM";
      errorMessage = "Paper jam detected in Brother printer.";
    } else if (coverOpen) {
      status = "COVER_OPEN";
      errorMessage = "Printer front or rear cover is open.";
    } else if (tonerEmpty) {
      status = "TONER_EMPTY";
      errorMessage = "Toner cartridge is empty and must be replaced.";
    } else if (paperEmpty) {
      status = "PAPER_EMPTY";
      errorMessage = "Paper tray is empty.";
    } else if (hardwareError) {
      status = "PRINTER_ERROR";
      if (raw.isPaused) {
        errorMessage = "Windows print queue is paused.";
      } else if (raw.lptOk && !raw.lptNotError) {
        errorMessage = "Printer hardware fault reported via USB (check paper, cover, or toner on LCD).";
      } else {
        errorMessage = "Printer reported an error or requires user intervention.";
      }
    } else if (tonerLow) {
      status = "TONER_LOW";
      errorMessage = "Toner cartridge is running low.";
    } else if (raw.lptOk || raw.spoolerFound) {
      status = "READY";
      errorMessage = null;
    } else {
      status = "UNKNOWN";
      errorMessage = "Unable to verify printer state.";
    }

    const severity: HealthSeverity =
      status === "READY"
        ? "green"
        : status === "TONER_LOW"
        ? "yellow"
        : status === "UNKNOWN" || status === "PRINTER_DISCONNECTED"
        ? "grey"
        : "red";

    const isCritical = CRITICAL_STATUSES.has(status);
    const canAcceptPrintJobs = status === "READY" || status === "TONER_LOW";

    // Subsystem statuses (honest reporting — never claim OK for unsupported idle toner telemetry)
    const paperStatus: PrinterHealthSnapshot["paperStatus"] = isDisconnected
      ? "UNKNOWN"
      : paperJam
      ? "JAM"
      : paperEmpty
      ? "EMPTY"
      : raw.lptOk
      ? "OK"
      : "UNKNOWN";

    const tonerStatus: PrinterHealthSnapshot["tonerStatus"] = tonerEmpty
      ? "EMPTY"
      : tonerLow
      ? "LOW"
      : "UNKNOWN";

    const coverStatus: PrinterHealthSnapshot["coverStatus"] = isDisconnected
      ? "UNKNOWN"
      : coverOpen
      ? "OPEN"
      : raw.lptOk && raw.lptNotError
      ? "OK"
      : "UNKNOWN";

    return {
      status,
      severity,
      isCritical,
      canAcceptPrintJobs,
      printerName,
      model,
      portName,
      connectionStatus: isDisconnected ? "DISCONNECTED" : "CONNECTED",
      paperStatus,
      tonerStatus,
      coverStatus,
      tonerSupportNote:
        tonerStatus === "UNKNOWN"
          ? "Windows USB driver does not expose idle toner percentage; active toner alerts appear only if raised by the driver/spooler."
          : "Toner alert reported by Windows Print Spooler.",
      errorMessage,
      lastSuccessfulCommunication: this.lastSuccessfulCommunication,
      lastCheckedAt: now,
      activeSpoolerJobs,
      trayPaperCount,
      availablePrinters: raw.availablePrinters || [],
      capabilities: {
        usbLptStatus: raw.lptOk,
        usb1284Id: Boolean(raw.ieee1284Id),
        pnpPresence: raw.pnpPresent,
        spoolerQueue: raw.spoolerFound,
        idleTonerTelemetry: false,
      },
      raw: {
        lptByte: raw.lptByte,
        lptPaperEmpty: raw.lptPaperEmpty,
        lptSelect: raw.lptSelect,
        lptNotError: raw.lptNotError,
        pnpPresent: raw.pnpPresent,
        pnpOk: raw.pnpOk,
        queueStatus: raw.queueStatus,
        wmiPrinterState: raw.wmiPrinterState,
        wmiDetectedErrorState: raw.wmiDetectedErrorState,
        wmiExtendedErrorState: raw.wmiExtendedErrorState,
      },
    };
  }
}

export const printerMonitor = new PrinterMonitorService();

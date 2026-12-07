import { useCallback, useEffect, useRef, useState } from "react";
import { getPrinterStatus, getPrinterWsUrl } from "../services/api";
import { PrinterHealthSnapshot, PrinterHealthStatus } from "../types";

const DEFAULT_SNAPSHOT: PrinterHealthSnapshot = {
  status: "UNKNOWN",
  severity: "grey",
  isCritical: false,
  canAcceptPrintJobs: true, // optimistic only until first probe completes in <100ms
  printerName: "Brother DCP-L2530DW series",
  model: "Brother DCP-L2531DW",
  portName: "USB001",
  connectionStatus: "UNKNOWN",
  paperStatus: "UNKNOWN",
  tonerStatus: "UNKNOWN",
  coverStatus: "UNKNOWN",
  tonerSupportNote: "",
  errorMessage: null,
  lastSuccessfulCommunication: null,
  lastCheckedAt: 0,
  activeSpoolerJobs: 0,
  availablePrinters: [],
  capabilities: {
    usbLptStatus: false,
    usb1284Id: false,
    pnpPresence: false,
    spoolerQueue: false,
    idleTonerTelemetry: false,
  },
};

export function usePrinterMonitor() {
  const [printer, setPrinter] = useState<PrinterHealthSnapshot>(DEFAULT_SNAPSHOT);
  const [dismissedWarningStatus, setDismissedWarningStatus] = useState<PrinterHealthStatus | null>(null);
  const prevStatusRef = useRef<PrinterHealthStatus>("UNKNOWN");
  const wsRef = useRef<WebSocket | null>(null);

  const applySnapshot = useCallback((next: PrinterHealthSnapshot) => {
    setPrinter(next);
    if (next.status !== prevStatusRef.current) {
      // Clear dismissal only when status genuinely changes
      setDismissedWarningStatus(null);
      prevStatusRef.current = next.status;
    }
  }, []);

  const refresh = useCallback(async () => {
    try {
      const snap = await getPrinterStatus();
      applySnapshot(snap);
    } catch {
      // keep last known state on transient network hiccup
    }
  }, [applySnapshot]);

  useEffect(() => {
    let active = true;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    void refresh();

    const connectWs = () => {
      if (!active) return;
      try {
        const ws = new WebSocket(getPrinterWsUrl());
        wsRef.current = ws;

        ws.onmessage = (evt) => {
          if (!active) return;
          try {
            const msg = JSON.parse(evt.data);
            if (msg?.type === "PRINTER_STATUS" && msg.data) {
              applySnapshot(msg.data as PrinterHealthSnapshot);
            }
          } catch {
            // ignore malformed message
          }
        };

        ws.onclose = () => {
          wsRef.current = null;
          if (active) {
            reconnectTimer = setTimeout(connectWs, 3000);
          }
        };

        ws.onerror = () => {
          ws.close();
        };
      } catch {
        if (active) {
          reconnectTimer = setTimeout(connectWs, 3000);
        }
      }
    };

    connectWs();
    const pollFallback = setInterval(() => {
      void refresh();
    }, 5000);

    return () => {
      active = false;
      clearInterval(pollFallback);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [applySnapshot, refresh]);

  const dismissWarning = useCallback(() => {
    if (!printer.isCritical) {
      setDismissedWarningStatus(printer.status);
    }
  }, [printer.isCritical, printer.status]);

  const isBlocked =
    printer.lastCheckedAt > 0 &&
    (printer.status === "PAPER_EMPTY" || printer.status === "PRINTER_DISCONNECTED");

  const shouldShowModal = isBlocked;

  return {
    printer,
    isBlocked,
    shouldShowModal,
    dismissWarning,
    refresh,
  };
}

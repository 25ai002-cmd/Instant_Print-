import { Router, Request, Response, NextFunction } from "express";
import { sessionManager } from "../services/sessionManager";
import { realBrotherPrinterDriver } from "../services/realPrinterDriver";
import { printerMonitor } from "../services/printerMonitor";
import {
  deductTrayPaperCount,
  getPrintoutRecordById,
  getTrayPaperCount,
  listPendingOrUncertainOrders,
  listPrinterStatusLogs,
  setTrayPaperCount,
  updatePrintOrderStatus,
  upsertPrintoutRecord,
} from "../services/database";
import { asyncHandler } from "../middleware/errorHandler";

const router = Router();

/**
 * Protects internal printer management & order reconciliation endpoints.
 * If ADMIN_API_KEY is configured, requires matching x-admin-key header.
 * Otherwise, restricts access to localhost / kiosk machine only (blocks remote Wi-Fi phones).
 */
function requireAdminAccess(req: Request, res: Response, next: NextFunction): void {
  const configuredKey = process.env.ADMIN_API_KEY;
  if (configuredKey) {
    const provided = req.headers["x-admin-key"];
    if (provided !== configuredKey) {
      res.status(403).json({ error: { message: "Admin authorization required", code: "FORBIDDEN" } });
      return;
    }
    next();
    return;
  }

  const ip = req.ip || req.socket.remoteAddress || "";
  const isLocal = ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
  if (!isLocal) {
    res.status(403).json({ error: { message: "Admin controls are restricted to the kiosk host", code: "FORBIDDEN" } });
    return;
  }
  next();
}

// Public read-only real-time printer status for kiosk & mobile UI
router.get(
  "/printer-status",
  asyncHandler(async (_req, res) => {
    const snap = printerMonitor.getLatestSnapshot();
    const { raw: _raw, ...publicSnap } = snap;
    res.json(publicSnap);
  })
);

// Backward-compatible printer info endpoint backed by real hardware monitor
router.get(
  "/printer-info",
  asyncHandler(async (_req, res) => {
    const snap = printerMonitor.getLatestSnapshot();
    res.json({
      connected: snap.connectionStatus === "CONNECTED",
      printerName: snap.printerName,
      model: snap.model,
      status: snap.status,
      severity: snap.severity,
      canAcceptPrintJobs: snap.canAcceptPrintJobs,
      availablePrinters: snap.availablePrinters,
      paperEmpty: snap.status === "PAPER_EMPTY",
      lowInk: snap.status === "TONER_LOW" || snap.status === "TONER_EMPTY",
      paperStatus: snap.paperStatus,
      tonerStatus: snap.tonerStatus,
      coverStatus: snap.coverStatus,
      errorMessage: snap.errorMessage,
      lastSuccessfulCommunication: snap.lastSuccessfulCommunication,
    });
  })
);

// Endpoint for Local Printer Bridge to query active print jobs waiting to be spooled
router.get(
  "/pending-print-jobs",
  asyncHandler(async (req, res) => {
    const snap = printerMonitor.getLatestSnapshot();
    if (!snap.canAcceptPrintJobs) {
      res.json([]);
      return;
    }

    const host = ((req.headers["x-forwarded-host"] as string) || req.headers.host || "").split(",")[0].trim();
    const rawProto = (req.headers["x-forwarded-proto"] as string) || req.protocol || "https";
    const proto = rawProto.split(",")[0].trim();
    const baseUrl = `${proto}://${host}`;

    const activeSessions = sessionManager.getAllSessions();
    const pendingJobs = activeSessions
      .filter((s) => s.stage === "PRINTING" && s.payment?.status === "PAID" && s.file && !s.spooledToPhysical)
      .map((s) => ({
        sessionId: s.id,
        originalName: s.file!.originalName,
        fileUrl: `${baseUrl}/api/file/${s.id}/preview`,
        totalPages: (s.price?.bwPages || 0) + (s.price?.colorPages || 0) || s.file!.pageCount,
        colorMode: s.options?.colorMode || "BW",
        copies: s.options?.copies || 1,
        sides: s.options?.sides || "SINGLE",
        pageRangeMode: s.options?.pageRangeMode || "ALL",
        customPageRange: s.options?.pageRangeMode === "CUSTOM" ? s.options?.customPageRange : undefined,
        pagesPerSheet: s.options?.pagesPerSheet || 1,
      }));

    res.json(pendingJobs);
  })
);

router.post(
  "/mark-spooled",
  requireAdminAccess,
  asyncHandler(async (req, res) => {
    const { sessionId } = req.body as { sessionId: string };
    if (sessionId) {
      sessionManager.update(sessionId, { spooledToPhysical: true });
    }
    res.json({ success: true });
  })
);

router.post(
  "/start-print",
  asyncHandler(async (req, res) => {
    const { sessionId } = req.body as { sessionId: string };
    const session = sessionManager.requireSession(sessionId);

    if (!session.payment || session.payment.status !== "PAID") {
      const err = new Error("Payment must be completed before printing");
      (err as any).statusCode = 400;
      throw err;
    }
    if (!session.price) {
      const err = new Error("Missing price breakdown");
      (err as any).statusCode = 400;
      throw err;
    }

    // Duplicate print prevention: check session & persistent DB state
    const existingRecord = await getPrintoutRecordById(session.id);
    if (
      session.spooledToPhysical ||
      existingRecord?.printStatus === "COMPLETED" ||
      existingRecord?.printStatus === "PRINTING" ||
      existingRecord?.printStatus === "SPOOLING" ||
      existingRecord?.printStatus === "UNCERTAIN_NEEDS_RECONCILIATION"
    ) {
      res.json(session);
      return;
    }

    // Check real-time printer hardware status before sending any print command
    const snap = await printerMonitor.pollNow();
    if (!snap.canAcceptPrintJobs) {
      // Preserve paid order safely in DB as PAID_WAITING
      const waitingSession = sessionManager.update(session.id, {
        stage: "ERROR",
        errorMessage: snap.errorMessage || `Printer unavailable (${snap.status})`,
      });
      await upsertPrintoutRecord(waitingSession, "PAID_WAITING", snap.errorMessage || snap.status);

      res.status(503).json({
        error: {
          message: snap.errorMessage || "Printer is currently unavailable. Your payment is safe.",
          code: "PRINTER_UNAVAILABLE",
          printerStatus: snap.status,
        },
        session: waitingSession,
      });
      return;
    }

    const totalPhysicalPages = session.price.bwPages + session.price.colorPages;
    const copiesCount = Math.max(1, session.options?.copies || session.price.copies || 1);
    const pagesPerCopy = Math.max(1, Math.round(totalPhysicalPages / copiesCount));
    const sidesDiv = session.options?.sides === "DOUBLE" ? 2 : 1;
    const perSheetDiv = session.options?.pagesPerSheet || 1;
    const sheetsNeeded = Math.max(1, Math.ceil(pagesPerCopy / (sidesDiv * perSheetDiv))) * copiesCount;
    const trayPaperCount = await getTrayPaperCount();

    if (sheetsNeeded > trayPaperCount) {
      const waitingSession = sessionManager.update(session.id, {
        stage: "ERROR",
        errorMessage: `Only ${trayPaperCount} sheet(s) left in printer tray, but job needs ${sheetsNeeded} sheet(s).`,
      });
      await upsertPrintoutRecord(waitingSession, "PAID_WAITING", waitingSession.errorMessage);
      res.status(503).json({
        error: {
          message: waitingSession.errorMessage,
          code: "INSUFFICIENT_PAPER",
          printerStatus: trayPaperCount <= 0 ? "PAPER_EMPTY" : snap.status,
        },
        session: waitingSession,
      });
      return;
    }

    const filePath = session.file?.storedPath;

    await upsertPrintoutRecord(session, "SPOOLING");
    await realBrotherPrinterDriver.startJob(session.id, totalPhysicalPages, filePath, session.options);

    const jobState = realBrotherPrinterDriver.getState(session.id);
    const wasSpooled = realBrotherPrinterDriver.wasSpooled(session.id);

    if (wasSpooled) {
      await deductTrayPaperCount(sheetsNeeded);
      void printerMonitor.pollNow();
    }

    const updated = sessionManager.update(session.id, {
      stage: "PRINTING",
      spooledToPhysical: wasSpooled,
      printJob: jobState,
    });

    if (jobState && ["PAPER_EMPTY", "OUT_OF_INK", "OFFLINE", "ERROR"].includes(jobState.state)) {
      await upsertPrintoutRecord(
        updated,
        wasSpooled ? "UNCERTAIN_NEEDS_RECONCILIATION" : "FAILED_NEEDS_RECOVERY",
        jobState.error || snap.errorMessage || jobState.state
      );
    } else {
      await upsertPrintoutRecord(updated, "PRINTING");
    }

    res.json(updated);
  })
);

router.get(
  "/print-status",
  asyncHandler(async (req, res) => {
    const sessionId = req.query.sessionId as string;
    if (!sessionId) {
      const err = new Error("sessionId query parameter is required");
      (err as any).statusCode = 400;
      throw err;
    }
    const session = sessionManager.requireSession(sessionId);
    const snap = printerMonitor.getLatestSnapshot();
    const jobState = realBrotherPrinterDriver.getState(sessionId);
    let effectiveStage = session.stage;

    if (jobState) {
      const isFaultState = ["PAPER_EMPTY", "OUT_OF_INK", "OFFLINE", "ERROR"].includes(jobState.state);
      if (jobState.state === "COMPLETED" && snap.canAcceptPrintJobs) {
        effectiveStage = "COMPLETED";
        const updated = sessionManager.update(sessionId, { printJob: jobState, stage: "COMPLETED" });
        await upsertPrintoutRecord(updated, "COMPLETED");
      } else if (isFaultState || snap.isCritical) {
        const wasSpooled = Boolean(session.spooledToPhysical || realBrotherPrinterDriver.wasSpooled(sessionId));
        const updated = sessionManager.update(sessionId, { printJob: jobState, stage: session.stage });
        await upsertPrintoutRecord(
          updated,
          wasSpooled ? "UNCERTAIN_NEEDS_RECONCILIATION" : "FAILED_NEEDS_RECOVERY",
          jobState.error || snap.errorMessage || snap.status
        );
      } else {
        sessionManager.update(sessionId, { printJob: jobState });
      }
    }

    res.json({
      stage: effectiveStage,
      printJob: jobState ?? session.printJob,
      printerStatus: snap.status,
      paperEmpty: snap.status === "PAPER_EMPTY",
      lowInk: snap.status === "TONER_LOW" || snap.status === "TONER_EMPTY",
      isCritical: snap.isCritical,
    });
  })
);

// ============================================================================
// ADMIN-ONLY PRINTER HEALTH, LOGS & SAFE ORDER RECOVERY ENDPOINTS
// ============================================================================

router.get(
  "/admin/printer-health",
  requireAdminAccess,
  asyncHandler(async (_req, res) => {
    const snapshot = printerMonitor.getLatestSnapshot();
    const [pendingOrders, logs] = await Promise.all([
      listPendingOrUncertainOrders(),
      listPrinterStatusLogs(30),
    ]);
    res.json({
      printer: snapshot,
      pendingOrdersCount: pendingOrders.length,
      pendingOrders,
      recentLogs: logs,
    });
  })
);

router.post(
  "/admin/printer/tray",
  requireAdminAccess,
  asyncHandler(async (req, res) => {
    const { trayPaperCount } = req.body as { trayPaperCount: number };
    const parsed = Number(trayPaperCount);
    if (!Number.isFinite(parsed) || parsed < 0) {
      res.status(400).json({ error: { message: "trayPaperCount must be a non-negative number" } });
      return;
    }
    const updatedCount = await setTrayPaperCount(parsed);
    const snapshot = await printerMonitor.pollNow();
    res.json({ success: true, trayPaperCount: updatedCount, printer: snapshot });
  })
);

router.post(
  "/admin/printer/select",
  requireAdminAccess,
  asyncHandler(async (req, res) => {
    const { printerName } = req.body as { printerName: string };
    if (!printerName) {
      res.status(400).json({ error: { message: "printerName is required" } });
      return;
    }
    realBrotherPrinterDriver.setPrinter(printerName);
    const snapshot = await printerMonitor.pollNow();
    res.json({ success: true, activePrinter: printerName, printer: snapshot });
  })
);

router.post(
  "/admin/orders/:sessionId/retry",
  requireAdminAccess,
  asyncHandler(async (req, res) => {
    const { sessionId } = req.params;
    const snap = await printerMonitor.pollNow();
    if (!snap.canAcceptPrintJobs) {
      res.status(503).json({
        error: { message: `Cannot retry while printer status is ${snap.status}`, code: "PRINTER_UNAVAILABLE" },
      });
      return;
    }

    const record = await getPrintoutRecordById(sessionId);
    if (!record) {
      res.status(404).json({ error: { message: "Order not found" } });
      return;
    }
    if (record.printStatus === "COMPLETED" || record.printStatus === "REFUNDED") {
      res.status(409).json({ error: { message: `Order is already ${record.printStatus}` } });
      return;
    }

    const session = sessionManager.get(sessionId);
    if (!session || !session.file || !session.price) {
      res.status(409).json({
        error: { message: "Session file is no longer in memory; please mark completed or refund manually." },
      });
      return;
    }

    realBrotherPrinterDriver.cancelJob(sessionId);
    sessionManager.update(sessionId, { spooledToPhysical: false });
    await updatePrintOrderStatus(sessionId, "PRINTING", null, "Admin triggered controlled recovery retry");
    await realBrotherPrinterDriver.startJob(
      sessionId,
      session.price.bwPages + session.price.colorPages,
      session.file.storedPath,
      session.options
    );
    const updated = sessionManager.update(sessionId, {
      stage: "PRINTING",
      spooledToPhysical: realBrotherPrinterDriver.wasSpooled(sessionId),
      printJob: realBrotherPrinterDriver.getState(sessionId),
    });

    res.json({ success: true, session: updated });
  })
);

router.post(
  "/admin/orders/:sessionId/reconcile",
  requireAdminAccess,
  asyncHandler(async (req, res) => {
    const { sessionId } = req.params;
    const { action, note } = req.body as { action: "COMPLETE" | "REFUND"; note?: string };
    const record = await getPrintoutRecordById(sessionId);
    if (!record) {
      res.status(404).json({ error: { message: "Order not found" } });
      return;
    }

    if (action === "COMPLETE") {
      await updatePrintOrderStatus(sessionId, "COMPLETED", null, note || "Admin verified physical printout completed");
      if (sessionManager.get(sessionId)) {
        sessionManager.update(sessionId, { stage: "COMPLETED" });
      }
      res.json({ success: true, printStatus: "COMPLETED" });
      return;
    }

    if (action === "REFUND") {
      await updatePrintOrderStatus(
        sessionId,
        "REFUNDED",
        record.errorReason || "Printer fault prevented completion",
        note || "Admin marked order for refund / manual resolution"
      );
      res.json({ success: true, printStatus: "REFUNDED" });
      return;
    }

    res.status(400).json({ error: { message: "action must be COMPLETE or REFUND" } });
  })
);

export default router;

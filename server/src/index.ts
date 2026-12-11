import express from "express";
import cors from "cors";
import http from "http";
import path from "path";
import { WebSocketServer, WebSocket } from "ws";
import sessionRoutes from "./routes/session";
import uploadRoutes from "./routes/upload";
import priceRoutes from "./routes/price";
import paymentRoutes from "./routes/payment";
import printRoutes from "./routes/print";
import dbRoutes from "./routes/dbRoutes";
import { initDatabase, logPrinterStatusEvent } from "./services/database";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler";
import { getLocalWifiIp } from "./utils/network";
import { startCloudPrinterBridge } from "./services/cloudPrinterBridge";
import { printerMonitor } from "./services/printerMonitor";

const app = express();
const PORT = process.env.PORT ?? 4000;

app.use(cors());
app.use(express.json({ limit: "2mb" }));

app.get("/health", (_req, res) => res.json({ status: "ok", service: "printatm-server" }));

app.use("/api", sessionRoutes);
app.use("/api", uploadRoutes);
app.use("/api", priceRoutes);
app.use("/api", paymentRoutes);
app.use("/api", printRoutes);
app.use("/api", dbRoutes);

// Serve client static files in production
const clientDistPath = path.resolve(__dirname, "../../client/dist");
app.use(express.static(clientDistPath));

app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api")) {
    return next();
  }
  res.sendFile(path.join(clientDistPath, "index.html"), (err) => {
    if (err) next();
  });
});

app.use(notFoundHandler);
app.use(errorHandler);

// Global crash guards so unexpected async/library errors never bring down the kiosk server
process.on("uncaughtException", (err) => {
  console.error("[PrintATM] Uncaught exception (prevented crash):", err);
});

process.on("unhandledRejection", (reason) => {
  console.error("[PrintATM] Unhandled rejection (prevented crash):", reason);
});

// Boot sequence: initialize database before opening port
initDatabase()
  .then(() => {
    const server = http.createServer(app);
    const wss = new WebSocketServer({ server, path: "/ws/printer-status" });

    const sanitizeForClient = (snap: ReturnType<typeof printerMonitor.getLatestSnapshot>) => {
      const { raw: _raw, ...publicSnap } = snap;
      return JSON.stringify({ type: "PRINTER_STATUS", data: publicSnap });
    };

    wss.on("connection", (ws: WebSocket) => {
      try {
        ws.send(sanitizeForClient(printerMonitor.getLatestSnapshot()));
      } catch {
        // ignore send errors on closing socket
      }
    });

    printerMonitor.setTransitionLogger((prev, next) => {
      void logPrinterStatusEvent({
        printerName: next.printerName,
        previousStatus: prev.status,
        status: next.status,
        connectionStatus: next.connectionStatus,
        paperStatus: next.paperStatus,
        tonerStatus: next.tonerStatus,
        coverStatus: next.coverStatus,
        errorMessage: next.errorMessage,
      });
    });

    printerMonitor.on("statusChange", (snap) => {
      const payload = sanitizeForClient(snap);
      wss.clients.forEach((client) => {
        if (client.readyState === WebSocket.OPEN) {
          client.send(payload);
        }
      });
    });

    printerMonitor.start();

    server.listen(PORT, () => {
      const wifiIp = getLocalWifiIp();
      console.log(`==================================================`);
      console.log(`  PrintATM Server active on port ${PORT}`);
      console.log(`  Local Access: http://localhost:${PORT}`);
      if (wifiIp) {
        console.log(`  Local Wi-Fi Access: http://${wifiIp}:${PORT}`);
      }
      console.log(`  WebSocket Printer Monitor: ws://localhost:${PORT}/ws/printer-status`);
      console.log(`==================================================`);

      // Start Cloud-to-Local Printer Bridge worker
      startCloudPrinterBridge();
    });

    const shutdown = () => {
      printerMonitor.stop();
      wss.close();
      server.close(() => {
        process.exit(0);
      });
      setTimeout(() => process.exit(0), 1500).unref();
    };

    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
    process.once("SIGUSR2", shutdown);
  })
  .catch((err) => {
    console.error("Failed to initialize database:", err);
    process.exit(1);
  });

import http from "http";
import https from "https";
import fs from "fs";
import path from "path";
import { realBrotherPrinterDriver } from "./realPrinterDriver";
import { printerMonitor } from "./printerMonitor";
import { UPLOAD_DIR } from "../middleware/upload";
import { syncCloudPrintoutRecords } from "./database";

const RENDER_CLOUD_URL =
  process.env.CLOUD_URL ||
  process.env.RENDER_REMOTE_URL ||
  "https://printatm.netlify.app";
const POLL_INTERVAL_MS = 1500;
const processedJobs = new Set<string>();
const inFlightJobs = new Set<string>();
let isPolling = false;

export interface PendingPrintJob {
  sessionId: string;
  originalName: string;
  fileUrl: string;
  totalPages: number;
  colorMode: string;
  copies: number;
  sides?: string;
  pageRangeMode?: string;
  customPageRange?: string;
  pagesPerSheet?: number;
}

/**
 * Starts the local printer bridge background worker.
 * When running on a local machine connected to a physical USB/Wi-Fi printer,
 * this worker continuously polls Render for new print jobs, downloads the files,
 * and spools them directly to the local physical printer!
 */
export function startCloudPrinterBridge(remoteCloudUrl = RENDER_CLOUD_URL) {
  // Only skip if running directly inside Render cloud environment
  const isRenderCloudHost = !!process.env.RENDER;
  if (isRenderCloudHost) {
    console.log(`[CloudPrinterBridge] Running on Render Cloud Host. Exposing /api/pending-print-jobs for local printers.`);
    return;
  }

  console.log(`==================================================`);
  console.log(`[CloudPrinterBridge] 🖨️ Local Physical Printer Spooler ACTIVE`);
  console.log(`[CloudPrinterBridge] Polling cloud server: ${remoteCloudUrl}`);
  console.log(`==================================================`);

  // Run immediate first check + interval loop
  pollAndPrintRemoteJobs(remoteCloudUrl);
  setInterval(() => {
    pollAndPrintRemoteJobs(remoteCloudUrl);
  }, POLL_INTERVAL_MS);

  // Sync real-time Brother hardware status to Netlify cloud
  const pushStatus = () => {
    const snap = printerMonitor.getLatestSnapshot();
    const { raw: _raw, ...publicSnap } = snap;
    postJsonRemote(`${remoteCloudUrl.replace(/\/+$/, "")}/api/printer-status`, publicSnap);
  };
  pushStatus();
  printerMonitor.on("statusChange", pushStatus);
  setInterval(pushStatus, 4000).unref();

  // Sync cloud printout history into local SQLite database
  void syncPrintoutsFromCloud(remoteCloudUrl);
  setInterval(() => {
    void syncPrintoutsFromCloud(remoteCloudUrl);
  }, 30_000).unref();
}

export async function syncPrintoutsFromCloud(remoteCloudUrl = RENDER_CLOUD_URL): Promise<number> {
  if (process.env.RENDER) return 0;
  const endpoint = `${remoteCloudUrl.replace(/\/+$/, "")}/api/printouts`;
  return new Promise((resolve) => {
    const client = endpoint.startsWith("https") ? https : http;
    const req = client.get(endpoint, { timeout: 3000 }, (res) => {
      let raw = "";
      res.on("data", (chunk) => (raw += chunk));
      res.on("end", async () => {
        try {
          if (res.statusCode !== 200) return resolve(0);
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed?.records) && parsed.records.length > 0) {
            const count = await syncCloudPrintoutRecords(parsed.records);
            return resolve(count);
          }
          resolve(0);
        } catch {
          resolve(0);
        }
      });
    });
    req.on("timeout", () => {
      req.destroy();
      resolve(0);
    });
    req.on("error", () => resolve(0));
  });
}

function pollAndPrintRemoteJobs(remoteCloudUrl: string) {
  if (isPolling) return;
  isPolling = true;

  const endpoint = `${remoteCloudUrl.replace(/\/+$/, "")}/api/pending-print-jobs`;
  const client = endpoint.startsWith("https") ? https : http;

  client
    .get(endpoint, (res) => {
      let rawData = "";
      res.on("data", (chunk) => (rawData += chunk));
      res.on("end", async () => {
        try {
          if (res.statusCode !== 200) return;
          const jobs: PendingPrintJob[] = JSON.parse(rawData);

          for (const job of jobs) {
            if (processedJobs.has(job.sessionId) || inFlightJobs.has(job.sessionId)) continue;
            inFlightJobs.add(job.sessionId);

            try {
              console.log(`[CloudPrinterBridge] 📄 New remote print job detected: "${job.originalName}" (Session: ${job.sessionId})`);

              // Ensure local uploads directory exists
              if (!fs.existsSync(UPLOAD_DIR)) {
                fs.mkdirSync(UPLOAD_DIR, { recursive: true });
              }

              // Download file locally to spool to physical printer
              const safeName = job.originalName.replace(/[^a-zA-Z0-9.-]/g, "_");
              const tempFilePath = path.join(UPLOAD_DIR, `remote_${job.sessionId}_${safeName}`);

              await downloadFile(job.fileUrl, tempFilePath);

              console.log(`[CloudPrinterBridge] File downloaded to "${tempFilePath}". Spooling to physical printer "${realBrotherPrinterDriver.detectedPrinterName}" (Range: ${job.customPageRange || "ALL"}, Sides: ${job.sides || "SINGLE"})...`);
              processedJobs.add(job.sessionId);
              syncJobStatusToCloud(remoteCloudUrl, job.sessionId);
              await realBrotherPrinterDriver.startJob(job.sessionId, job.totalPages, tempFilePath, {
                copies: job.copies,
                colorMode: job.colorMode as any,
                sides: job.sides as any,
                pageRangeMode: job.pageRangeMode as any,
                customPageRange: job.customPageRange,
                pagesPerSheet: job.pagesPerSheet,
              });
            } catch (jobErr: any) {
              console.error(`[CloudPrinterBridge] Job ${job.sessionId} error (will retry):`, jobErr?.message || jobErr);
            } finally {
              inFlightJobs.delete(job.sessionId);
            }
          }
        } catch (err: any) {
          console.error(`[CloudPrinterBridge] Processing error:`, err?.message || err);
        } finally {
          isPolling = false;
        }
      });
    })
    .on("error", () => {
      isPolling = false;
    });
}

function downloadFile(fileUrl: string, destPath: string, redirectsLeft = 3): Promise<void> {
  return new Promise((resolve, reject) => {
    const client = fileUrl.startsWith("https") ? https : http;
    client
      .get(fileUrl, (response) => {
        if (
          response.statusCode &&
          [301, 302, 307, 308].includes(response.statusCode) &&
          response.headers.location &&
          redirectsLeft > 0
        ) {
          const nextUrl = new URL(response.headers.location, fileUrl).toString();
          response.resume();
          downloadFile(nextUrl, destPath, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        if (response.statusCode !== 200) {
          response.resume();
          reject(new Error(`Failed to download file: HTTP ${response.statusCode}`));
          return;
        }
        const file = fs.createWriteStream(destPath);
        response.pipe(file);
        file.on("finish", () => {
          file.close();
          resolve();
        });
        file.on("error", (err) => {
          fs.unlink(destPath, () => undefined);
          reject(err);
        });
      })
      .on("error", (err) => {
        fs.unlink(destPath, () => undefined);
        reject(err);
      });
  });
}

const activeSyncTimers = new Map<string, NodeJS.Timeout>();

function syncJobStatusToCloud(remoteCloudUrl: string, sessionId: string) {
  if (activeSyncTimers.has(sessionId)) return;

  const sendUpdate = () => {
    const jobState = realBrotherPrinterDriver.getState(sessionId);
    const supplies = realBrotherPrinterDriver.getSupplyStatus();
    if (!jobState) return;

    markSpooledRemote(remoteCloudUrl, sessionId, jobState, supplies.paperEmpty, supplies.lowInk);

    if (jobState.state === "COMPLETED" || jobState.state === "ERROR" || jobState.state === "OFFLINE") {
      const t = activeSyncTimers.get(sessionId);
      if (t) clearInterval(t);
      activeSyncTimers.delete(sessionId);
    }
  };

  // Send immediate initial status, then sync every 1.2s until physical print completes
  sendUpdate();
  const timer = setInterval(sendUpdate, 1200);
  timer.unref();
  activeSyncTimers.set(sessionId, timer);
}

function postJsonRemote(targetUrl: string, payload: unknown, retriesLeft = 1) {
  try {
    const u = new URL(targetUrl);
    const client = u.protocol === "https:" ? https : http;
    const data = JSON.stringify(payload);
    const req = client.request(
      u,
      {
        method: "POST",
        timeout: 8000,
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(data),
        },
      },
      (res) => {
        res.resume();
        if (res.statusCode && res.statusCode >= 400 && retriesLeft > 0) {
          setTimeout(() => postJsonRemote(targetUrl, payload, retriesLeft - 1), 500);
        }
      }
    );
    req.on("timeout", () => {
      req.destroy();
    });
    req.on("error", () => {
      if (retriesLeft > 0) {
        setTimeout(() => postJsonRemote(targetUrl, payload, retriesLeft - 1), 500);
      }
    });
    req.write(data);
    req.end();
  } catch {
    // transient
  }
}

function markSpooledRemote(
  remoteCloudUrl: string,
  sessionId: string,
  printJob?: any,
  paperEmpty?: boolean,
  lowInk?: boolean
) {
  postJsonRemote(`${remoteCloudUrl.replace(/\/+$/, "")}/api/mark-spooled`, {
    sessionId,
    printJob,
    paperEmpty,
    lowInk,
  });
}

import axios from "axios";
import {
  AdminPrinterHealthResponse,
  DbDocumentRecord,
  KioskSession,
  PriceBreakdown,
  PrinterHealthSnapshot,
  PrintOptions,
  PrintoutsAnalyticsResponse,
} from "../types";

export const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL ||
  (typeof window !== "undefined" && window.location.hostname !== "localhost"
    ? `${window.location.origin}/api`
    : "http://localhost:4000/api");

const client = axios.create({ baseURL: API_BASE_URL, timeout: 60000 });

export interface CreateSessionResponse {
  sessionId: string;
  mobileUrl: string;
  qrImageDataUrl: string;
  stage: string;
}

export async function createSession(): Promise<CreateSessionResponse> {
  const isPublicHost =
    typeof window !== "undefined" &&
    window.location.hostname !== "localhost" &&
    window.location.hostname !== "127.0.0.1";
  const payload = isPublicHost ? { clientOrigin: window.location.origin } : {};
  const { data } = await client.post<CreateSessionResponse>("/session", payload);
  return data;
}

export async function getSession(sessionId: string): Promise<KioskSession> {
  const { data } = await client.get<KioskSession>(`/session/${sessionId}`);
  return data;
}

export async function attachSession(sessionId: string, clientToken?: string): Promise<KioskSession> {
  const { data } = await client.post<KioskSession>(`/session/${sessionId}/attach`, { clientToken });
  return data;
}

export async function deleteSession(sessionId: string): Promise<void> {
  await client.delete(`/session/${sessionId}`);
}

export function getFilePreviewUrl(sessionId: string): string {
  return `${API_BASE_URL}/file/${sessionId}/preview`;
}

export async function uploadFile(
  sessionId: string,
  file: File,
  onProgress?: (percent: number) => void
): Promise<KioskSession> {
  const attemptUpload = async () => {
    const form = new FormData();
    form.append("sessionId", sessionId);
    const clientToken =
      typeof window !== "undefined" ? sessionStorage.getItem("printatm_client_token") : null;
    if (clientToken) {
      form.append("clientToken", clientToken);
    }
    form.append("file", file);

    const { data } = await client.post<KioskSession>("/upload", form, {
      timeout: 120000,
      onUploadProgress: (evt) => {
        if (onProgress && evt.total) {
          onProgress(Math.round((evt.loaded / evt.total) * 100));
        }
      },
    });
    return data;
  };

  try {
    return await attemptUpload();
  } catch (err) {
    const status = axios.isAxiosError(err) ? err.response?.status : undefined;
    const isTransient =
      !status || status === 502 || status === 503 || status === 504;
    if (isTransient) {
      await new Promise((r) => setTimeout(r, 600));
      return await attemptUpload();
    }
    throw err;
  }
}

export async function calculatePrice(
  sessionId: string,
  options: PrintOptions
): Promise<{ session: KioskSession; price: PriceBreakdown }> {
  const { data } = await client.post("/calculate-price", { sessionId, options });
  return data;
}

export async function createPayment(
  sessionId: string
): Promise<{ session: KioskSession; devMode: boolean }> {
  const { data } = await client.post("/create-payment", { sessionId });
  return data;
}

export async function retryPayment(
  sessionId: string
): Promise<{ session: KioskSession; devMode: boolean }> {
  const { data } = await client.post("/create-payment/retry", { sessionId });
  return data;
}

export async function verifyPayment(sessionId: string): Promise<KioskSession> {
  const { data } = await client.post<KioskSession>("/verify-payment", { sessionId });
  return data;
}

export async function devSimulatePayment(sessionId: string, result: "PAID" | "FAILED"): Promise<void> {
  await client.post("/dev/simulate-payment", { sessionId, result });
}

export async function startPrint(sessionId: string): Promise<KioskSession> {
  const { data } = await client.post<KioskSession>("/start-print", { sessionId });
  return data;
}

export async function getPrintStatus(sessionId: string) {
  const { data } = await client.get(`/print-status`, { params: { sessionId } });
  return data as {
    stage: string;
    printJob: KioskSession["printJob"];
    paperEmpty?: boolean;
    lowInk?: boolean;
  };
}

export async function getPrinterStatus(): Promise<PrinterHealthSnapshot> {
  const { data } = await client.get<PrinterHealthSnapshot>("/printer-status");
  return data;
}

export function getPrinterWsUrl(): string {
  const httpBase = API_BASE_URL.replace(/\/api\/?$/, "");
  const wsBase = httpBase.replace(/^http/i, "ws");
  return `${wsBase}/ws/printer-status`;
}

export async function getPrinterInfo() {
  const { data } = await client.get("/printer-info");
  return data as {
    connected: boolean;
    printerName: string;
    availablePrinters: string[];
    paperEmpty?: boolean;
    lowInk?: boolean;
  };
}

export async function getAdminPrinterHealth(): Promise<AdminPrinterHealthResponse> {
  const { data } = await client.get<AdminPrinterHealthResponse>("/admin/printer-health");
  return data;
}

export async function selectAdminPrinter(printerName: string) {
  const { data } = await client.post("/admin/printer/select", { printerName });
  return data;
}

export async function updateAdminTrayPaperCount(trayPaperCount: number) {
  const { data } = await client.post("/admin/printer/tray", { trayPaperCount });
  return data as { success: boolean; trayPaperCount: number };
}

export async function retryAdminOrder(sessionId: string) {
  const { data } = await client.post(`/admin/orders/${sessionId}/retry`);
  return data;
}

export async function reconcileAdminOrder(sessionId: string, action: "COMPLETE" | "REFUND", note?: string) {
  const { data } = await client.post(`/admin/orders/${sessionId}/reconcile`, { action, note });
  return data;
}

export async function listDbDocuments(): Promise<DbDocumentRecord[]> {
  const { data } = await client.get<DbDocumentRecord[]>("/db/documents");
  return data;
}

export async function getDbDocumentByCode(accessCode: string): Promise<DbDocumentRecord> {
  const { data } = await client.get<DbDocumentRecord>(`/db/document/code/${accessCode}`);
  return data;
}

export async function loadSessionFromCode(accessCode: string, kioskSessionId?: string): Promise<KioskSession> {
  const { data } = await client.post<KioskSession>("/db/load-session", { accessCode, kioskSessionId });
  return data;
}

export async function getPrintoutsAnalytics(): Promise<PrintoutsAnalyticsResponse> {
  const tzOffsetMinutes = typeof window !== "undefined" ? new Date().getTimezoneOffset() : -330;
  const { data } = await client.get<PrintoutsAnalyticsResponse>("/printouts", {
    params: { tzOffsetMinutes },
  });
  return data;
}

/** Extracts a friendly message from any API error shape this backend returns. */
export function apiErrorMessage(err: unknown, fallback = "Something went wrong. Please try again."): string {
  if (axios.isAxiosError(err)) {
    const message = err.response?.data?.error?.message;
    if (typeof message === "string") return message;
    if (err.code === "ECONNABORTED" || err.message === "Network Error") {
      return "Lost connection to Instant Print. Please check your internet and try again.";
    }
  }
  return fallback;
}

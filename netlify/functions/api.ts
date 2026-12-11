import type { Config, Context } from "@netlify/functions";
import { getStore } from "@netlify/blobs";
import { randomUUID } from "crypto";
import QRCode from "qrcode";
import AdmZip from "adm-zip";
import { PDFDocument } from "pdf-lib";

type SessionStage =
  | "CREATED"
  | "AWAITING_UPLOAD"
  | "FILE_UPLOADED"
  | "AWAITING_PAYMENT"
  | "PAYMENT_FAILED"
  | "PRINTING"
  | "COMPLETED"
  | "EXPIRED";

type PaperSize = "A4" | "Letter" | "Legal" | "A3";
type ColorMode = "BW" | "COLOR";
type Sides = "SINGLE" | "DOUBLE";
type PageRangeMode = "ALL" | "CUSTOM";
type PaymentStatus = "PENDING" | "PAID" | "FAILED" | "TIMED_OUT";
type PrinterState = "IDLE" | "RECEIVING" | "PRINTING" | "PAPER_EMPTY" | "OUT_OF_INK" | "OFFLINE" | "COMPLETED" | "ERROR";

interface FileMeta {
  originalName: string;
  storedPath: string;
  mimeType: string;
  sizeBytes: number;
  pageCount: number;
  colorPageCount: number;
  bwPageCount: number;
  blankPageCount: number;
  orientation: "PORTRAIT" | "LANDSCAPE";
  detectedPaperSize: PaperSize;
  accessCode?: string;
}

interface PrintOptions {
  paperSize: PaperSize;
  colorMode: ColorMode;
  sides: Sides;
  copies: number;
  pageRangeMode: PageRangeMode;
  customPageRange?: string;
  pagesPerSheet?: 1 | 2 | 4;
}

interface PriceBreakdown {
  bwPages: number;
  colorPages: number;
  bwRate: number;
  colorRate: number;
  copies: number;
  subtotal: number;
  doubleSidedDiscount: number;
  bulkDiscount: number;
  total: number;
  currency: "INR";
}

interface PaymentInfo {
  orderId: string;
  qrImageDataUrl: string;
  upiIntentUrl: string;
  amount: number;
  status: PaymentStatus;
  createdAt: number;
  expiresAt: number;
}

interface PrintJobInfo {
  state: PrinterState;
  progressPercent: number;
  estimatedSecondsRemaining: number;
  startedAt?: number;
  error?: string;
  errorMessage?: string;
}

interface KioskSession {
  id: string;
  stage: SessionStage;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  attachedClientToken?: string;
  accessCode?: string;
  spooledToPhysical?: boolean;
  trayDeducted?: boolean;
  file?: FileMeta;
  options?: PrintOptions;
  price?: PriceBreakdown;
  payment?: PaymentInfo;
  printJob?: PrintJobInfo;
}

const SESSION_TTL_MS = 60 * 60 * 1000;
const AWAITING_UPLOAD_TIMEOUT_MS = 45 * 1000;
const POST_UPLOAD_IDLE_TIMEOUT_MS = 2 * 60 * 1000;
const PAYMENT_WINDOW_MS = 3 * 60 * 1000;
const MAX_UPLOAD_BYTES = 4.5 * 1024 * 1024; // Netlify Function body limit safe cap

const SESSIONS_STORE = "printatm-sessions";
const FILES_STORE = "printatm-files";
const CODES_STORE = "printatm-codes";
const PRINTOUTS_STORE = "printatm-printouts";
const PRINTER_STORE = "printatm-printer-status";

interface PrintoutRecord {
  id: string;
  sessionId: string;
  fileName: string;
  accessCode?: string;
  colorMode: ColorMode;
  paperSize: PaperSize;
  sides: Sides;
  copies: number;
  bwPages: number;
  colorPages: number;
  totalPages: number;
  amount: number;
  currency: "INR";
  orderId?: string;
  paymentStatus: string;
  printStatus: string;
  createdAt: number;
  completedAt?: number;
}

function blobStore(name: string) {
  return getStore({ name, consistency: "strong" });
}

async function recordPrintout(session: KioskSession, completed = false): Promise<void> {
  if (!session.price || !session.payment || session.payment.status !== "PAID") return;
  const store = blobStore(PRINTOUTS_STORE);
  const existing = (await store.get(session.id, { type: "json" })) as PrintoutRecord | null;
  const now = Date.now();
  const bwPages = session.price.bwPages || 0;
  const colorPages = session.price.colorPages || 0;
  const totalPages = Math.max(1, bwPages + colorPages);

  const record: PrintoutRecord = {
    id: session.id,
    sessionId: session.id,
    fileName: "Print Job",
    accessCode: session.accessCode || session.file?.accessCode || existing?.accessCode,
    colorMode: session.options?.colorMode || existing?.colorMode || "BW",
    paperSize: session.options?.paperSize || session.file?.detectedPaperSize || existing?.paperSize || "A4",
    sides: session.options?.sides || existing?.sides || "SINGLE",
    copies: session.options?.copies || session.price.copies || existing?.copies || 1,
    bwPages,
    colorPages,
    totalPages,
    amount: session.price.total,
    currency: session.price.currency || "INR",
    orderId: session.payment.orderId || existing?.orderId,
    paymentStatus: session.payment.status,
    printStatus: completed || session.stage === "COMPLETED" ? "COMPLETED" : existing?.printStatus === "COMPLETED" ? "COMPLETED" : "PRINTING",
    createdAt: existing?.createdAt || session.printJob?.startedAt || session.createdAt || now,
    completedAt: completed || session.stage === "COMPLETED" ? (existing?.completedAt || now) : existing?.completedAt,
  };

  await store.setJSON(session.id, record);
}

function toLocalParts(ts: number, tzOffsetMinutes: number) {
  // tzOffsetMinutes follows JS Date.getTimezoneOffset() convention (e.g. -330 for IST +05:30)
  const localMs = ts - tzOffsetMinutes * 60 * 1000;
  const d = new Date(localMs);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth(); // 0-11
  const day = d.getUTCDate();
  const dow = d.getUTCDay(); // 0=Sun..6=Sat
  const pad = (n: number) => String(n).padStart(2, "0");
  const dateKey = `${year}-${pad(month + 1)}-${pad(day)}`;
  const monthKey = `${year}-${pad(month + 1)}`;
  const yearKey = `${year}`;

  // Monday-start week key
  const diffToMon = dow === 0 ? -6 : 1 - dow;
  const monDate = new Date(Date.UTC(year, month, day + diffToMon));
  const weekKey = `${monDate.getUTCFullYear()}-${pad(monDate.getUTCMonth() + 1)}-${pad(monDate.getUTCDate())}`;

  return { year, month, day, dateKey, monthKey, yearKey, weekKey };
}

function aggregatePrintouts(records: PrintoutRecord[], tzOffsetMinutes = -330) {
  const sorted = [...records].sort((a, b) => b.createdAt - a.createdAt);
  const nowParts = toLocalParts(Date.now(), tzOffsetMinutes);

  const emptyBucket = () => ({ count: 0, pages: 0, revenue: 0 });
  const today = emptyBucket();
  const week = emptyBucket();
  const month = emptyBucket();
  const year = emptyBucket();
  const allTime = { count: 0, pages: 0, revenue: 0, startedAt: null as number | null };

  const dailyMap = new Map<string, { key: string; label: string; count: number; pages: number; revenue: number }>();
  const weeklyMap = new Map<string, { key: string; label: string; count: number; pages: number; revenue: number }>();
  const monthlyMap = new Map<string, { key: string; label: string; count: number; pages: number; revenue: number }>();
  const yearlyMap = new Map<string, { key: string; label: string; count: number; pages: number; revenue: number }>();

  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  for (const r of sorted) {
    const p = toLocalParts(r.createdAt, tzOffsetMinutes);
    const amount = Number(r.amount) || 0;
    const pages = Number(r.totalPages) || 0;

    allTime.count += 1;
    allTime.pages += pages;
    allTime.revenue += amount;
    if (allTime.startedAt === null || r.createdAt < allTime.startedAt) {
      allTime.startedAt = r.createdAt;
    }

    if (p.dateKey === nowParts.dateKey) {
      today.count += 1;
      today.pages += pages;
      today.revenue += amount;
    }
    if (p.weekKey === nowParts.weekKey) {
      week.count += 1;
      week.pages += pages;
      week.revenue += amount;
    }
    if (p.monthKey === nowParts.monthKey) {
      month.count += 1;
      month.pages += pages;
      month.revenue += amount;
    }
    if (p.yearKey === nowParts.yearKey) {
      year.count += 1;
      year.pages += pages;
      year.revenue += amount;
    }

    const dEntry = dailyMap.get(p.dateKey) || {
      key: p.dateKey,
      label: `${String(p.day).padStart(2, "0")} ${monthNames[p.month]} ${p.year}`,
      count: 0,
      pages: 0,
      revenue: 0,
    };
    dEntry.count += 1;
    dEntry.pages += pages;
    dEntry.revenue += amount;
    dailyMap.set(p.dateKey, dEntry);

    const wEntry = weeklyMap.get(p.weekKey) || {
      key: p.weekKey,
      label: `Week of ${p.weekKey}`,
      count: 0,
      pages: 0,
      revenue: 0,
    };
    wEntry.count += 1;
    wEntry.pages += pages;
    wEntry.revenue += amount;
    weeklyMap.set(p.weekKey, wEntry);

    const mEntry = monthlyMap.get(p.monthKey) || {
      key: p.monthKey,
      label: `${monthNames[p.month]} ${p.year}`,
      count: 0,
      pages: 0,
      revenue: 0,
    };
    mEntry.count += 1;
    mEntry.pages += pages;
    mEntry.revenue += amount;
    monthlyMap.set(p.monthKey, mEntry);

    const yEntry = yearlyMap.get(p.yearKey) || {
      key: p.yearKey,
      label: p.yearKey,
      count: 0,
      pages: 0,
      revenue: 0,
    };
    yEntry.count += 1;
    yEntry.pages += pages;
    yEntry.revenue += amount;
    yearlyMap.set(p.yearKey, yEntry);
  }

  const sortDesc = <T extends { key: string }>(arr: T[]) => arr.sort((a, b) => b.key.localeCompare(a.key));

  return {
    summary: { today, week, month, year, allTime },
    breakdowns: {
      daily: sortDesc(Array.from(dailyMap.values())).slice(0, 60),
      weekly: sortDesc(Array.from(weeklyMap.values())).slice(0, 26),
      monthly: sortDesc(Array.from(monthlyMap.values())).slice(0, 24),
      yearly: sortDesc(Array.from(yearlyMap.values())),
    },
    records: sorted,
  };
}

const RATES = {
  BW_PER_PAGE: 2,
  COLOR_PER_PAGE: 10,
  PAPER_SIZE_MULTIPLIER: {
    A4: 1,
    Letter: 1,
    Legal: 1.2,
    A3: 2,
  } as const,
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    },
  });
}

function errorResponse(message: string, status = 400, code?: string): Response {
  return jsonResponse({ error: { message, ...(code ? { code } : {}) } }, status);
}

function getBaseUrl(req: Request, clientOrigin?: string): string {
  if (process.env.MOBILE_BASE_URL) return process.env.MOBILE_BASE_URL.replace(/\/+$/, "");
  if (clientOrigin && /^https?:\/\/.+/.test(clientOrigin)) {
    try {
      const parsed = new URL(clientOrigin);
      if (parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") {
        return parsed.origin;
      }
    } catch {
      // ignore invalid origin
    }
  }
  const url = new URL(req.url);
  const host = (req.headers.get("x-forwarded-host") || req.headers.get("host") || url.host).split(",")[0].trim();
  const proto = (req.headers.get("x-forwarded-proto") || url.protocol.replace(":", "") || "https").split(",")[0].trim();
  return `${proto}://${host}`;
}

async function getCloudTrayPaperCount(): Promise<number> {
  try {
    const data = (await blobStore(PRINTER_STORE).get("tray", { type: "json" })) as { count?: number } | null;
    if (data && typeof data.count === "number" && Number.isFinite(data.count) && data.count >= 0) {
      return Math.floor(data.count);
    }
  } catch {
    // fallback
  }
  return 250;
}

async function setCloudTrayPaperCount(count: number): Promise<number> {
  const safeCount = Math.max(0, Math.min(1000, Math.floor(count)));
  await blobStore(PRINTER_STORE).setJSON("tray", { count: safeCount, updatedAt: Date.now() });
  return safeCount;
}

function calcSheetsNeeded(session: KioskSession): number {
  const totalPhysicalPages = Math.max(1, (session.price?.bwPages || 0) + (session.price?.colorPages || 0));
  const copiesCount = Math.max(1, session.options?.copies || session.price?.copies || 1);
  const pagesPerCopy = Math.max(1, Math.round(totalPhysicalPages / copiesCount));
  const sidesDiv = session.options?.sides === "DOUBLE" ? 2 : 1;
  const perSheetDiv = session.options?.pagesPerSheet || 1;
  return Math.max(1, Math.ceil(pagesPerCopy / (sidesDiv * perSheetDiv))) * copiesCount;
}

async function getSession(id: string): Promise<KioskSession | null> {
  const store = blobStore(SESSIONS_STORE);
  const session = (await store.get(id, { type: "json" })) as KioskSession | null;
  if (!session) return null;
  const now = Date.now();
  const uploadTimedOut =
    session.stage === "AWAITING_UPLOAD" && now - session.updatedAt >= AWAITING_UPLOAD_TIMEOUT_MS;
  const postUploadTimedOut =
    (session.stage === "FILE_UPLOADED" ||
      session.stage === "AWAITING_PAYMENT" ||
      session.stage === "PAYMENT_FAILED") &&
    session.payment?.status !== "PAID" &&
    now - session.updatedAt >= POST_UPLOAD_IDLE_TIMEOUT_MS;

  if (now > session.expiresAt || uploadTimedOut || postUploadTimedOut) {
    await store.delete(id).catch(() => undefined);
    if (session.payment?.status !== "PAID") {
      await blobStore(FILES_STORE).delete(id).catch(() => undefined);
    }
    return null;
  }
  return session;
}

async function saveSession(session: KioskSession): Promise<KioskSession> {
  const store = blobStore(SESSIONS_STORE);
  const updated: KioskSession = {
    ...session,
    updatedAt: Date.now(),
    expiresAt: Date.now() + SESSION_TTL_MS,
  };
  await store.setJSON(updated.id, updated);
  return updated;
}

function generateAccessCode(): string {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

async function analyzeFileBuffer(
  buffer: Uint8Array,
  originalName: string,
  mimeType: string
): Promise<FileMeta> {
  const sizeBytes = buffer.byteLength;
  const lower = originalName.toLowerCase();

  let pageCount = 1;
  let orientation: "PORTRAIT" | "LANDSCAPE" = "PORTRAIT";
  let detectedPaperSize: PaperSize = "A4";

  if (mimeType === "application/pdf" || lower.endsWith(".pdf")) {
    try {
      const pdfDoc = await PDFDocument.load(buffer, { ignoreEncryption: true });
      pageCount = Math.max(1, pdfDoc.getPageCount());
      const firstPage = pdfDoc.getPage(0);
      const { width, height } = firstPage.getSize();
      orientation = width > height ? "LANDSCAPE" : "PORTRAIT";
      const maxDim = Math.max(width, height);
      if (maxDim > 950) detectedPaperSize = "A3";
      else if (maxDim > 870) detectedPaperSize = "Legal";
      else detectedPaperSize = "A4";
    } catch {
      pageCount = 1;
    }
  } else if (
    mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    lower.endsWith(".docx")
  ) {
    try {
      const zip = new AdmZip(Buffer.from(buffer));
      const appXml = zip.readAsText("docProps/app.xml");
      const match = appXml.match(/<Pages>(\d+)<\/Pages>/);
      pageCount = match ? Math.max(1, parseInt(match[1], 10)) : 1;
    } catch {
      pageCount = 1;
    }
  } else if (
    mimeType === "application/vnd.openxmlformats-officedocument.presentationml.presentation" ||
    lower.endsWith(".pptx")
  ) {
    try {
      const zip = new AdmZip(Buffer.from(buffer));
      const slides = zip.getEntries().filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.entryName));
      pageCount = Math.max(1, slides.length);
      orientation = "LANDSCAPE";
    } catch {
      pageCount = 1;
    }
  } else if (mimeType.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp|svg|tiff)$/i.test(lower)) {
    pageCount = 1;
  } else {
    pageCount = Math.max(1, Math.ceil(sizeBytes / 2500));
  }

  return {
    originalName,
    storedPath: originalName,
    mimeType: mimeType || "application/octet-stream",
    sizeBytes,
    pageCount,
    colorPageCount: pageCount,
    bwPageCount: 0,
    blankPageCount: 0,
    orientation,
    detectedPaperSize,
  };
}

function parsePageRange(range: string, totalPages: number): number[] {
  const pages = new Set<number>();
  const parts = range.split(",").map((p) => p.trim()).filter(Boolean);
  for (const part of parts) {
    const rangeMatch = part.match(/^(\d+)\s*-\s*(\d+)$/);
    if (rangeMatch) {
      const start = Math.max(1, parseInt(rangeMatch[1], 10));
      const end = Math.min(totalPages, parseInt(rangeMatch[2], 10));
      for (let p = start; p <= end; p++) pages.add(p);
    } else if (/^\d+$/.test(part)) {
      const p = parseInt(part, 10);
      if (p >= 1 && p <= totalPages) pages.add(p);
    } else {
      throw new Error(`Invalid page range segment: "${part}"`);
    }
  }
  if (pages.size === 0) {
    throw new Error("Page range resolved to zero pages");
  }
  return Array.from(pages).sort((a, b) => a - b);
}

function calculatePrice(file: FileMeta, options: PrintOptions): PriceBreakdown {
  const selectedPages =
    options.pageRangeMode === "ALL"
      ? Array.from({ length: file.pageCount }, (_, i) => i + 1)
      : parsePageRange(options.customPageRange ?? "", file.pageCount);

  const bwPagesPerCopy = options.colorMode === "COLOR" ? 0 : selectedPages.length;
  const colorPagesPerCopy = options.colorMode === "COLOR" ? selectedPages.length : 0;

  const sizeMultiplier = RATES.PAPER_SIZE_MULTIPLIER[options.paperSize] || 1;
  const bwRate = +(RATES.BW_PER_PAGE * sizeMultiplier).toFixed(2);
  const colorRate = +(RATES.COLOR_PER_PAGE * sizeMultiplier).toFixed(2);

  const copies = Math.max(1, options.copies);
  const bwPages = bwPagesPerCopy * copies;
  const colorPages = colorPagesPerCopy * copies;
  const subtotal = +(bwPages * bwRate + colorPages * colorRate).toFixed(2);

  return {
    bwPages,
    colorPages,
    bwRate,
    colorRate,
    copies,
    subtotal,
    doubleSidedDiscount: 0,
    bulkDiscount: 0,
    total: subtotal,
    currency: "INR",
  };
}

function isRazorpayLive(): boolean {
  return Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
}

async function createRazorpayOrder(amount: number): Promise<string> {
  const auth = Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString("base64");
  const resp = await fetch("https://api.razorpay.com/v1/orders", {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      amount: Math.round(amount * 100),
      currency: "INR",
      payment_capture: 1,
    }),
  });
  if (!resp.ok) {
    throw new Error(`Razorpay order creation failed: HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as { id: string };
  return data.id;
}

async function fetchRazorpayOrderStatus(orderId: string): Promise<PaymentStatus> {
  const auth = Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString("base64");
  const resp = await fetch(`https://api.razorpay.com/v1/orders/${orderId}`, {
    headers: { Authorization: `Basic ${auth}` },
  });
  if (!resp.ok) return "PENDING";
  const order = (await resp.json()) as { status: string };
  if (order.status === "paid") return "PAID";
  return "PENDING";
}

async function buildPaymentInfo(amount: number): Promise<PaymentInfo> {
  const live = isRazorpayLive();
  const orderId = live ? await createRazorpayOrder(amount) : `sim_order_${randomUUID()}`;
  const upiVpa = process.env.UPI_PAYEE_VPA ?? "6353874452@ibl";
  const upiName = process.env.UPI_PAYEE_NAME ?? "Instant Print Kiosk";
  const params = new URLSearchParams({
    pa: upiVpa,
    pn: upiName,
    tr: orderId,
    am: amount.toFixed(2),
    cu: "INR",
    tn: "Instant Print kiosk print job",
  });
  const upiIntentUrl = `upi://pay?${params.toString()}`;
  const qrImageDataUrl = await QRCode.toDataURL(upiIntentUrl, { margin: 1, width: 360 });
  const now = Date.now();
  return {
    orderId,
    qrImageDataUrl,
    upiIntentUrl,
    amount,
    status: "PENDING",
    createdAt: now,
    expiresAt: now + PAYMENT_WINDOW_MS,
  };
}

export default async (req: Request, _context: Context): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      },
    });
  }

  const url = new URL(req.url);
  // Normalize path whether invoked via /api/... or /.netlify/functions/api/...
  const route = url.pathname
    .replace(/^\/\.netlify\/functions\/api/, "")
    .replace(/^\/api/, "") || "/";

  try {
    // Health
    if (req.method === "GET" && route === "/health") {
      return jsonResponse({ status: "ok", service: "printatm-netlify-blobs" });
    }

    // POST /session
    if (req.method === "POST" && route === "/session") {
      const body = await req.json().catch(() => ({})) as { clientOrigin?: string };
      const now = Date.now();
      const session: KioskSession = {
        id: randomUUID(),
        stage: "CREATED",
        createdAt: now,
        updatedAt: now,
        expiresAt: now + SESSION_TTL_MS,
      };
      await saveSession(session);
      const baseUrl = getBaseUrl(req, body.clientOrigin);
      const mobileUrl = `${baseUrl}/upload/${session.id}`;
      const qrImageDataUrl = await QRCode.toDataURL(mobileUrl, { margin: 1, width: 480 });
      return jsonResponse({
        sessionId: session.id,
        mobileUrl,
        qrImageDataUrl,
        stage: session.stage,
      });
    }

    // GET /session/:id
    const sessionGetMatch = route.match(/^\/session\/([^/]+)$/);
    if (req.method === "GET" && sessionGetMatch) {
      const id = sessionGetMatch[1];
      const session = await getSession(id);
      if (!session) return errorResponse("Session not found or has expired", 404);
      if (session.stage === "AWAITING_UPLOAD" && Date.now() - session.updatedAt >= AWAITING_UPLOAD_TIMEOUT_MS) {
        await blobStore(SESSIONS_STORE).delete(id);
        return errorResponse("Session timed out waiting for upload", 404);
      }
      return jsonResponse(session);
    }

    // DELETE /session/:id
    if (req.method === "DELETE" && sessionGetMatch) {
      const id = sessionGetMatch[1];
      await blobStore(SESSIONS_STORE).delete(id);
      await blobStore(FILES_STORE).delete(id);
      return new Response(null, { status: 204 });
    }

    // POST /session/:id/attach
    const attachMatch = route.match(/^\/session\/([^/]+)\/attach$/);
    if (req.method === "POST" && attachMatch) {
      const id = attachMatch[1];
      const session = await getSession(id);
      if (!session) return errorResponse("Session not found or has expired", 404);
      const { clientToken } = (await req.json().catch(() => ({}))) as { clientToken?: string };

      if (!session.attachedClientToken) {
        const updated = await saveSession({
          ...session,
          stage: "AWAITING_UPLOAD",
          attachedClientToken: clientToken || "phone_client",
        });
        return jsonResponse(updated);
      }

      if (clientToken && session.attachedClientToken !== clientToken) {
        const idleTimeMs = Date.now() - session.updatedAt;
        if (idleTimeMs > 3 * 60 * 1000) {
          const updated = await saveSession({
            ...session,
            stage: "AWAITING_UPLOAD",
            attachedClientToken: clientToken,
          });
          return jsonResponse(updated);
        }
        return jsonResponse(
          {
            error: "Kiosk Busy: Another phone is currently connected to this Instant Print machine.",
            stage: "BUSY",
          },
          409
        );
      }

      const updated = await saveSession({
        ...session,
        stage: session.stage === "CREATED" ? "AWAITING_UPLOAD" : session.stage,
        attachedClientToken: clientToken || session.attachedClientToken,
      });
      return jsonResponse(updated);
    }

    // POST /upload
    if (req.method === "POST" && route === "/upload") {
      const formData = await req.formData();
      const sessionId = formData.get("sessionId") as string | null;
      const fileEntry = formData.get("file");

      if (!sessionId) return errorResponse("sessionId is required", 400);
      const session = await getSession(sessionId);
      if (!session) return errorResponse("Session not found or has expired", 404);

      if (!fileEntry || typeof fileEntry === "string") {
        return errorResponse("No file was uploaded", 400);
      }

      const arrayBuffer = await fileEntry.arrayBuffer();
      if (arrayBuffer.byteLength > MAX_UPLOAD_BYTES) {
        return errorResponse("File is too large for cloud upload (max 4.5MB).", 400, "FILE_TOO_LARGE");
      }

      const buffer = new Uint8Array(arrayBuffer);
      const meta = await analyzeFileBuffer(buffer, fileEntry.name, fileEntry.type);
      const accessCode = generateAccessCode();
      meta.accessCode = accessCode;

      await blobStore(FILES_STORE).set(sessionId, arrayBuffer, {
        metadata: { originalName: fileEntry.name, mimeType: meta.mimeType },
      });
      await blobStore(CODES_STORE).set(accessCode, sessionId);

      const updated = await saveSession({
        ...session,
        file: meta,
        accessCode,
        stage: "FILE_UPLOADED",
      });
      return jsonResponse(updated);
    }

    // GET /file/:sessionId/preview
    const previewMatch = route.match(/^\/file\/([^/]+)\/preview$/);
    if (req.method === "GET" && previewMatch) {
      const id = previewMatch[1];
      const session = await getSession(id);
      const fileBlob = await blobStore(FILES_STORE).getWithMetadata(id, { type: "arrayBuffer" });
      if (!fileBlob || !fileBlob.data) {
        return new Response("File not found", { status: 404 });
      }
      const mimeType =
        session?.file?.mimeType ||
        (fileBlob.metadata?.mimeType as string) ||
        "application/octet-stream";
      const fileName =
        session?.file?.originalName ||
        (fileBlob.metadata?.originalName as string) ||
        "document";
      return new Response(fileBlob.data, {
        status: 200,
        headers: {
          "Content-Type": mimeType,
          "Content-Disposition": `inline; filename="${fileName.replace(/"/g, "")}"`,
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    // POST /calculate-price
    if (req.method === "POST" && route === "/calculate-price") {
      const { sessionId, options } = (await req.json()) as { sessionId: string; options: PrintOptions };
      const session = await getSession(sessionId);
      if (!session) return errorResponse("Session not found or has expired", 404);
      if (!session.file) return errorResponse("Upload a document before selecting print options", 400);
      if (!options || !options.paperSize || !options.colorMode || !options.sides) {
        return errorResponse("Print options are incomplete", 400);
      }

      const price = calculatePrice(session.file, options);
      const updated = await saveSession({ ...session, options, price });
      return jsonResponse({ session: updated, price });
    }

    // POST /create-payment or /create-payment/retry
    if (req.method === "POST" && (route === "/create-payment" || route === "/create-payment/retry")) {
      const { sessionId } = (await req.json()) as { sessionId: string };
      const session = await getSession(sessionId);
      if (!session) return errorResponse("Session not found or has expired", 404);
      if (!session.price) return errorResponse("Calculate a price before creating a payment", 400);

      const payment = await buildPaymentInfo(session.price.total);
      const updated = await saveSession({
        ...session,
        payment,
        stage: "AWAITING_PAYMENT",
      });
      return jsonResponse({ session: updated, devMode: !isRazorpayLive() });
    }

    // POST /verify-payment
    if (req.method === "POST" && route === "/verify-payment") {
      const { sessionId } = (await req.json()) as { sessionId: string };
      const session = await getSession(sessionId);
      if (!session) return errorResponse("Session not found or has expired", 404);
      if (!session.payment) return errorResponse("No payment has been created for this session", 400);

      let status = session.payment.status;
      if (Date.now() > session.payment.expiresAt && status === "PENDING") {
        status = "TIMED_OUT";
      } else if (isRazorpayLive() && status === "PENDING") {
        status = await fetchRazorpayOrderStatus(session.payment.orderId);
      }

      const payment = { ...session.payment, status };
      const stage =
        status === "FAILED" || status === "TIMED_OUT" ? "PAYMENT_FAILED" : session.stage;
      const updated = await saveSession({ ...session, payment, stage });
      return jsonResponse(updated);
    }

    // POST /dev/simulate-payment
    if (req.method === "POST" && route === "/dev/simulate-payment") {
      const { sessionId, result } = (await req.json()) as { sessionId: string; result: "PAID" | "FAILED" };
      const session = await getSession(sessionId);
      if (!session) return errorResponse("Session not found or has expired", 404);
      if (!session.payment) return errorResponse("No payment has been created for this session", 400);

      const payment: PaymentInfo = { ...session.payment, status: result };
      const stage: SessionStage = result === "FAILED" ? "PAYMENT_FAILED" : "AWAITING_PAYMENT";
      await saveSession({ ...session, payment, stage });
      return jsonResponse({ ok: true });
    }

    // POST /start-print
    if (req.method === "POST" && route === "/start-print") {
      const { sessionId } = (await req.json()) as { sessionId: string };
      const session = await getSession(sessionId);
      if (!session) return errorResponse("Session not found or has expired", 404);
      if (!session.payment || session.payment.status !== "PAID") {
        return errorResponse("Payment must be completed before printing", 400);
      }
      if (!session.price) return errorResponse("Missing price breakdown", 400);

      // Block printing if local printer bridge reported PAPER_EMPTY / PRINTER_DISCONNECTED or tray doesn't have enough sheets
      const sheetsNeeded = calcSheetsNeeded(session);
      const trayPaperCount = await getCloudTrayPaperCount();
      if (sheetsNeeded > trayPaperCount) {
        return jsonResponse(
          {
            error: {
              message: `Only ${trayPaperCount} sheet(s) left in printer tray, but job needs ${sheetsNeeded} sheet(s).`,
              code: "INSUFFICIENT_PAPER",
              printerStatus: trayPaperCount <= 0 ? "PAPER_EMPTY" : "READY",
            },
          },
          503
        );
      }

      try {
        const latestPrinter = (await blobStore(PRINTER_STORE).get("latest", { type: "json" })) as any;
        if (latestPrinter) {
          const isStale = Date.now() - (latestPrinter.bridgeSyncedAt || 0) > 20_000;
          const effectiveStatus = isStale ? "PRINTER_DISCONNECTED" : latestPrinter.status;
          if (effectiveStatus === "PAPER_EMPTY" || effectiveStatus === "PRINTER_DISCONNECTED") {
            return jsonResponse(
              {
                error: {
                  message: latestPrinter.errorMessage || "Printer is currently unavailable. Your payment is safe.",
                  code: "PRINTER_UNAVAILABLE",
                  printerStatus: effectiveStatus,
                },
              },
              503
            );
          }
        }
      } catch {
        // ignore blob read errors
      }

      const totalPages = Math.max(1, session.price.bwPages + session.price.colorPages);
      const estSeconds = Math.max(8, Math.ceil(6 + totalPages * 3));
      const printJob: PrintJobInfo = {
        state: "RECEIVING",
        progressPercent: 15,
        estimatedSecondsRemaining: estSeconds,
        startedAt: Date.now(),
      };
      const updated = await saveSession({
        ...session,
        spooledToPhysical: false,
        stage: "PRINTING",
        printJob,
      });
      return jsonResponse(updated);
    }

    // GET /print-status
    if (req.method === "GET" && route === "/print-status") {
      const sessionId = url.searchParams.get("sessionId");
      if (!sessionId) return errorResponse("sessionId query parameter is required", 400);
      const session = await getSession(sessionId);
      if (!session) return errorResponse("Session not found or has expired", 404);

      if (session.stage === "COMPLETED") {
        const completedJob: PrintJobInfo = {
          state: "COMPLETED",
          progressPercent: 100,
          estimatedSecondsRemaining: 0,
        };
        return jsonResponse({ stage: "COMPLETED", printJob: completedJob, paperEmpty: false, lowInk: false });
      }

      if (session.printJob && ["PAPER_EMPTY", "OUT_OF_INK", "OFFLINE", "ERROR"].includes(session.printJob.state)) {
        return jsonResponse({
          stage: session.stage,
          printJob: session.printJob,
          paperEmpty: session.printJob.state === "PAPER_EMPTY",
          lowInk: session.printJob.state === "OUT_OF_INK",
        });
      }

      if (session.stage === "PRINTING" && session.printJob) {
        const startedAt = session.printJob.startedAt || session.updatedAt;
        const elapsed = (Date.now() - startedAt) / 1000;
        const totalEst = Math.max(10, session.printJob.estimatedSecondsRemaining || 12);

        if (session.spooledToPhysical && elapsed >= totalEst + 10) {
          const completedJob: PrintJobInfo = {
            state: "COMPLETED",
            progressPercent: 100,
            estimatedSecondsRemaining: 0,
          };
          const updated = await saveSession({
            ...session,
            stage: "COMPLETED",
            printJob: completedJob,
          });
          await recordPrintout(updated, true);
          return jsonResponse({ stage: "COMPLETED", printJob: completedJob, paperEmpty: false, lowInk: false });
        }

        if (session.spooledToPhysical && session.printJob.progressPercent !== undefined) {
          return jsonResponse({
            stage: "PRINTING",
            printJob: session.printJob,
            paperEmpty: false,
            lowInk: false,
          });
        }
        const progress = Math.min(90, Math.round(15 + (elapsed / totalEst) * 75));
        const remaining = Math.max(1, Math.ceil(totalEst - elapsed));
        return jsonResponse({
          stage: "PRINTING",
          printJob: {
            state: "PRINTING",
            progressPercent: progress,
            estimatedSecondsRemaining: remaining,
          },
          paperEmpty: false,
          lowInk: false,
        });
      }

      return jsonResponse({ stage: session.stage, printJob: session.printJob, paperEmpty: false, lowInk: false });
    }

    // GET /pending-print-jobs (Polled by laptop's local printer bridge on any Wi-Fi)
    if (req.method === "GET" && route === "/pending-print-jobs") {
      const baseUrl = getBaseUrl(req);
      const store = blobStore(SESSIONS_STORE);
      const { blobs } = await store.list();
      const pendingJobs = [];

      for (const blob of blobs) {
        const s = await getSession(blob.key);
        if (!s) continue;
        if (
          (s.stage === "PRINTING" || s.stage === "COMPLETED" || s.payment?.status === "PAID") &&
          s.file &&
          !s.spooledToPhysical
        ) {
          pendingJobs.push({
            sessionId: s.id,
            originalName: s.file.originalName,
            fileUrl: `${baseUrl}/api/file/${s.id}/preview`,
            totalPages: (s.price?.bwPages || 0) + (s.price?.colorPages || 0) || s.file.pageCount,
            colorMode: s.options?.colorMode || "BW",
            copies: s.options?.copies || 1,
            sides: s.options?.sides || "SINGLE",
            pageRangeMode: s.options?.pageRangeMode || "ALL",
            customPageRange: s.options?.pageRangeMode === "CUSTOM" ? s.options?.customPageRange : undefined,
            pagesPerSheet: s.options?.pagesPerSheet || 1,
          });
        }
      }

      return jsonResponse(pendingJobs);
    }

    // POST /mark-spooled (Called by laptop's local printer bridge to sync physical print progress/completion)
    if (req.method === "POST" && route === "/mark-spooled") {
      const { sessionId, printJob, paperEmpty } = (await req.json()) as {
        sessionId?: string;
        printJob?: PrintJobInfo;
        paperEmpty?: boolean;
      };
      if (sessionId) {
        const session = await getSession(sessionId);
        if (session) {
          const isCompleted = printJob?.state === "COMPLETED" && !paperEmpty;
          const currentElapsedProgress = session.printJob?.startedAt
            ? Math.min(
                90,
                Math.round(
                  15 +
                    ((Date.now() - session.printJob.startedAt) /
                      1000 /
                      Math.max(10, session.printJob.estimatedSecondsRemaining || 12)) *
                      75
                )
              )
            : session.printJob?.progressPercent ?? 0;
          const baseFloor = Math.max(session.printJob?.progressPercent ?? 0, currentElapsedProgress);

          const rawPrintJob: PrintJobInfo = printJob
            ? paperEmpty && printJob.state !== "COMPLETED"
              ? {
                  ...printJob,
                  state: "PAPER_EMPTY",
                  error: "There is no paper in the printing machine. Please insert new printing pages.",
                }
              : printJob
            : session.printJob || {
                state: "PRINTING",
                progressPercent: 40,
                estimatedSecondsRemaining: 8,
              };

          const nextPrintJob: PrintJobInfo =
            !isCompleted && !paperEmpty && rawPrintJob.progressPercent < baseFloor
              ? { ...rawPrintJob, progressPercent: baseFloor }
              : rawPrintJob;

          let trayDeducted = Boolean(session.trayDeducted);
          if (!trayDeducted && !paperEmpty) {
            const sheets = calcSheetsNeeded(session);
            const curTray = await getCloudTrayPaperCount();
            await setCloudTrayPaperCount(Math.max(0, curTray - sheets));
            trayDeducted = true;
          }

          const updated = await saveSession({
            ...session,
            spooledToPhysical: true,
            trayDeducted,
            stage: isCompleted ? "COMPLETED" : "PRINTING",
            printJob: nextPrintJob,
          });
          if (isCompleted) {
            await recordPrintout(updated, true);
          }
        }
      }
      return jsonResponse({ success: true });
    }

    // Real-time printer status endpoints (synced from local kiosk bridge)
    if (req.method === "POST" && route === "/printer-status") {
      const body = (await req.json()) as Record<string, any>;
      await blobStore(PRINTER_STORE).setJSON("latest", {
        ...body,
        bridgeSyncedAt: Date.now(),
      });
      return jsonResponse({ success: true });
    }

    if (req.method === "GET" && route === "/printer-status") {
      const trayPaperCount = await getCloudTrayPaperCount();
      try {
        const latest = (await blobStore(PRINTER_STORE).get("latest", { type: "json" })) as Record<string, any> | null;
        if (!latest || Date.now() - (latest.bridgeSyncedAt || 0) > 20_000) {
          return jsonResponse({
            status: "PRINTER_DISCONNECTED",
            severity: "grey",
            isCritical: true,
            canAcceptPrintJobs: false,
            printerName: latest?.printerName || "Brother DCP-L2530DW series",
            model: latest?.model || "Brother DCP-L2531DW",
            portName: latest?.portName || "USB001",
            connectionStatus: "DISCONNECTED",
            paperStatus: trayPaperCount <= 0 ? "EMPTY" : "UNKNOWN",
            tonerStatus: "UNKNOWN",
            coverStatus: "UNKNOWN",
            tonerSupportNote: "",
            errorMessage: "Local kiosk printer bridge is not connected.",
            lastSuccessfulCommunication: latest?.lastSuccessfulCommunication || null,
            lastCheckedAt: Date.now(),
            activeSpoolerJobs: 0,
            trayPaperCount,
            availablePrinters: latest?.availablePrinters || [],
            capabilities: latest?.capabilities || {
              usbLptStatus: false,
              usb1284Id: false,
              pnpPresence: false,
              spoolerQueue: false,
              idleTonerTelemetry: false,
            },
          });
        }
        if (trayPaperCount <= 0 && latest.status !== "PRINTER_DISCONNECTED") {
          return jsonResponse({
            ...latest,
            status: "PAPER_EMPTY",
            severity: "red",
            isCritical: true,
            canAcceptPrintJobs: false,
            paperStatus: "EMPTY",
            trayPaperCount: 0,
            errorMessage: "Paper tray is empty (0 sheets remaining).",
          });
        }
        return jsonResponse({ ...latest, trayPaperCount });
      } catch {
        return jsonResponse({
          status: trayPaperCount <= 0 ? "PAPER_EMPTY" : "UNKNOWN",
          severity: trayPaperCount <= 0 ? "red" : "grey",
          isCritical: trayPaperCount <= 0,
          canAcceptPrintJobs: trayPaperCount > 0,
          printerName: "Brother DCP-L2530DW series",
          model: "Brother DCP-L2531DW",
          portName: "USB001",
          connectionStatus: "UNKNOWN",
          paperStatus: trayPaperCount <= 0 ? "EMPTY" : "UNKNOWN",
          tonerStatus: "UNKNOWN",
          coverStatus: "UNKNOWN",
          tonerSupportNote: "",
          errorMessage: trayPaperCount <= 0 ? "Paper tray is empty (0 sheets remaining)." : null,
          lastSuccessfulCommunication: null,
          lastCheckedAt: Date.now(),
          activeSpoolerJobs: 0,
          trayPaperCount,
          availablePrinters: [],
          capabilities: {
            usbLptStatus: false,
            usb1284Id: false,
            pnpPresence: false,
            spoolerQueue: false,
            idleTonerTelemetry: false,
          },
        });
      }
    }

    if (req.method === "GET" && route === "/admin/printer-health") {
      const trayPaperCount = await getCloudTrayPaperCount();
      const latest = (await blobStore(PRINTER_STORE).get("latest", { type: "json" }).catch(() => null)) as Record<string, any> | null;
      const isStale = !latest || Date.now() - (latest.bridgeSyncedAt || 0) > 20_000;
      const effectiveStatus = isStale
        ? "PRINTER_DISCONNECTED"
        : trayPaperCount <= 0
        ? "PAPER_EMPTY"
        : latest?.status || "UNKNOWN";
      return jsonResponse({
        printer: {
          ...(latest || {}),
          status: effectiveStatus,
          severity: effectiveStatus === "READY" ? "green" : effectiveStatus === "PAPER_EMPTY" ? "red" : "grey",
          isCritical: effectiveStatus === "PAPER_EMPTY" || effectiveStatus === "PRINTER_DISCONNECTED",
          canAcceptPrintJobs: effectiveStatus === "READY" && trayPaperCount > 0,
          printerName: latest?.printerName || "Brother DCP-L2530DW series",
          model: latest?.model || "Brother DCP-L2531DW",
          portName: latest?.portName || "USB001",
          connectionStatus: isStale ? "DISCONNECTED" : latest?.connectionStatus || "CONNECTED",
          paperStatus: trayPaperCount <= 0 ? "EMPTY" : latest?.paperStatus || "OK",
          tonerStatus: latest?.tonerStatus || "UNKNOWN",
          coverStatus: latest?.coverStatus || "OK",
          tonerSupportNote: latest?.tonerSupportNote || "",
          errorMessage:
            trayPaperCount <= 0
              ? "Paper tray is empty (0 sheets remaining)."
              : isStale
              ? "Local kiosk printer bridge is not connected."
              : latest?.errorMessage || null,
          lastSuccessfulCommunication: latest?.lastSuccessfulCommunication || null,
          lastCheckedAt: Date.now(),
          activeSpoolerJobs: latest?.activeSpoolerJobs || 0,
          trayPaperCount,
          availablePrinters: latest?.availablePrinters || [],
        },
        pendingOrdersCount: 0,
        pendingOrders: [],
        recentLogs: [],
      });
    }

    if (req.method === "POST" && route === "/admin/printer/tray") {
      const { trayPaperCount } = (await req.json()) as { trayPaperCount: number };
      const parsed = Number(trayPaperCount);
      if (!Number.isFinite(parsed) || parsed < 0) {
        return errorResponse("trayPaperCount must be a non-negative number", 400);
      }
      const updated = await setCloudTrayPaperCount(parsed);
      return jsonResponse({ success: true, trayPaperCount: updated });
    }

    // Printer info endpoints (cloud mode)
    if (req.method === "GET" && (route === "/printer-info" || route === "/printers")) {
      return jsonResponse({
        connected: true,
        printerName: "Netlify Cloud Queue -> Local Laptop Printer",
        availablePrinters: ["Netlify Cloud Queue -> Local Laptop Printer"],
        activePrinter: "Netlify Cloud Queue -> Local Laptop Printer",
      });
    }

    if (req.method === "POST" && route === "/printer/select") {
      const { printerName } = (await req.json()) as { printerName: string };
      return jsonResponse({ success: true, activePrinter: printerName });
    }

    // DB Document access code endpoints
    if (req.method === "GET" && route === "/db/documents") {
      const store = blobStore(SESSIONS_STORE);
      const { blobs } = await store.list();
      const docs = [];
      for (const blob of blobs) {
        const s = await getSession(blob.key);
        if (s?.file && s.accessCode) {
          docs.push({
            id: s.id,
            access_code: s.accessCode,
            original_name: s.file.originalName,
            stored_path: s.file.storedPath,
            mime_type: s.file.mimeType,
            size_bytes: s.file.sizeBytes,
            page_count: s.file.pageCount,
            color_page_count: s.file.colorPageCount,
            bw_page_count: s.file.bwPageCount,
            blank_page_count: s.file.blankPageCount,
            orientation: s.file.orientation,
            detected_paper_size: s.file.detectedPaperSize,
            options_json: s.options ? JSON.stringify(s.options) : null,
            price_json: s.price ? JSON.stringify(s.price) : null,
            payment_status: s.payment?.status || "PENDING",
            print_status: s.stage === "COMPLETED" ? "COMPLETED" : "PENDING",
            created_at: s.createdAt,
            updated_at: s.updatedAt,
          });
        }
      }
      return jsonResponse(docs);
    }

    const codeMatch = route.match(/^\/db\/document\/code\/([^/]+)$/);
    if (req.method === "GET" && codeMatch) {
      const sessionId = await blobStore(CODES_STORE).get(codeMatch[1], { type: "text" });
      if (!sessionId) {
        return errorResponse("No document found matching this access code.", 404, "DOCUMENT_NOT_FOUND");
      }
      const s = await getSession(sessionId);
      if (!s?.file) {
        return errorResponse("No document found matching this access code.", 404, "DOCUMENT_NOT_FOUND");
      }
      return jsonResponse({
        id: s.id,
        access_code: s.accessCode,
        original_name: s.file.originalName,
        stored_path: s.file.storedPath,
        mime_type: s.file.mimeType,
        size_bytes: s.file.sizeBytes,
        page_count: s.file.pageCount,
        color_page_count: s.file.colorPageCount,
        bw_page_count: s.file.bwPageCount,
        blank_page_count: s.file.blankPageCount,
        orientation: s.file.orientation,
        detected_paper_size: s.file.detectedPaperSize,
        options_json: s.options ? JSON.stringify(s.options) : null,
        price_json: s.price ? JSON.stringify(s.price) : null,
        payment_status: s.payment?.status || "PENDING",
        print_status: s.stage === "COMPLETED" ? "COMPLETED" : "PENDING",
        created_at: s.createdAt,
        updated_at: s.updatedAt,
      });
    }

    if (req.method === "POST" && route === "/db/load-session") {
      const { accessCode, kioskSessionId } = (await req.json()) as { accessCode: string; kioskSessionId?: string };
      if (!accessCode) return errorResponse("Access code is required", 400);
      const sourceId = await blobStore(CODES_STORE).get(accessCode, { type: "text" });
      if (!sourceId) return errorResponse("Document code not found.", 404, "DOCUMENT_NOT_FOUND");
      const sourceSession = await getSession(sourceId);
      if (!sourceSession?.file) return errorResponse("Document code not found.", 404, "DOCUMENT_NOT_FOUND");

      if (kioskSessionId && kioskSessionId !== sourceId) {
        const target = await getSession(kioskSessionId);
        if (target) {
          const fileData = await blobStore(FILES_STORE).getWithMetadata(sourceId, { type: "arrayBuffer" });
          if (fileData?.data) {
            await blobStore(FILES_STORE).set(kioskSessionId, fileData.data, { metadata: fileData.metadata });
          }
          const updated = await saveSession({
            ...target,
            file: sourceSession.file,
            accessCode: sourceSession.accessCode,
            options: sourceSession.options,
            price: sourceSession.price,
            payment: sourceSession.payment,
            stage: sourceSession.stage,
          });
          return jsonResponse(updated);
        }
      }
      return jsonResponse(sourceSession);
    }

    // GET /printouts — Persistent printout & revenue analytics (daily, weekly, monthly, yearly, all-time)
    if (req.method === "GET" && route === "/printouts") {
      const tzParam = url.searchParams.get("tzOffsetMinutes");
      const tzOffsetMinutes = tzParam !== null && !Number.isNaN(Number(tzParam)) ? Number(tzParam) : -330;

      const printoutsStore = blobStore(PRINTOUTS_STORE);
      const { blobs: printoutBlobs } = await printoutsStore.list();
      const recordMap = new Map<string, PrintoutRecord>();

      for (const blob of printoutBlobs) {
        const rec = (await printoutsStore.get(blob.key, { type: "json" })) as PrintoutRecord | null;
        if (rec) recordMap.set(rec.sessionId || blob.key, { ...rec, fileName: "Print Job" });
      }

      // Also backfill any active paid/completed sessions not yet in PRINTOUTS_STORE
      const sessionsStore = blobStore(SESSIONS_STORE);
      const { blobs: sessionBlobs } = await sessionsStore.list();
      for (const blob of sessionBlobs) {
        if (recordMap.has(blob.key)) continue;
        const s = await getSession(blob.key);
        if (s && s.payment?.status === "PAID" && s.price && (s.stage === "PRINTING" || s.stage === "COMPLETED")) {
          await recordPrintout(s, s.stage === "COMPLETED");
          const rec = (await printoutsStore.get(s.id, { type: "json" })) as PrintoutRecord | null;
          if (rec) recordMap.set(rec.sessionId, rec);
        }
      }

      return jsonResponse(aggregatePrintouts(Array.from(recordMap.values()), tzOffsetMinutes));
    }

    return errorResponse(`Route not found: ${req.method} ${route}`, 404);
  } catch (err: any) {
    console.error("[Netlify API Error]", err);
    return errorResponse(err?.message || "Internal server error", 500);
  }
};

export const config: Config = {
  path: "/api/*",
};

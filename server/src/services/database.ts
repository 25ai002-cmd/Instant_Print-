import path from "path";
import fs from "fs";
import sqlite3 from "sqlite3";
import { Pool } from "pg";
import { KioskSession, PrintOptions, PriceBreakdown } from "../types/session";

const DATA_DIR = path.join(__dirname, "../../data");
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, "printatm.db");
const DATABASE_URL = process.env.DATABASE_URL || "";
const USE_POSTGRES = DATABASE_URL.startsWith("postgres://") || DATABASE_URL.startsWith("postgresql://");

let pgPool: Pool | null = null;
let sqliteDb: sqlite3.Database | null = null;

if (USE_POSTGRES) {
  pgPool = new Pool({ connectionString: DATABASE_URL });
} else {
  const sqlite = sqlite3.verbose();
  sqliteDb = new sqlite.Database(DB_PATH);
}

function toPgPlaceholders(sql: string): string {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

function dbRun(sql: string, params: any[] = []): Promise<void> {
  if (pgPool) {
    return pgPool.query(toPgPlaceholders(sql), params).then(() => undefined);
  }
  return new Promise((resolve, reject) => {
    sqliteDb!.run(sql, params, (err: any) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

function dbGet<T = any>(sql: string, params: any[] = []): Promise<T | undefined> {
  if (pgPool) {
    return pgPool.query(toPgPlaceholders(sql), params).then((res) => (res.rows[0] as T) || undefined);
  }
  return new Promise((resolve, reject) => {
    sqliteDb!.get(sql, params, (err: any, row: any) => {
      if (err) reject(err);
      else resolve(row as T | undefined);
    });
  });
}

function dbAll<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  if (pgPool) {
    return pgPool.query(toPgPlaceholders(sql), params).then((res) => res.rows as T[]);
  }
  return new Promise((resolve, reject) => {
    sqliteDb!.all(sql, params, (err: any, rows: any[]) => {
      if (err) reject(err);
      else resolve((rows || []) as T[]);
    });
  });
}

export interface DbDocumentRecord {
  id: string;
  access_code: string;
  session_id: string;
  original_name: string;
  stored_path: string;
  mime_type: string;
  size_bytes: number;
  page_count: number;
  color_page_count: number;
  bw_page_count: number;
  blank_page_count: number;
  orientation: string;
  detected_paper_size: string;
  options_json?: string;
  price_json?: string;
  payment_status: string;
  print_status: string;
  created_at: number;
  updated_at: number;
}

export async function initDatabase(): Promise<void> {
  await dbRun(`CREATE TABLE IF NOT EXISTS uploaded_documents (
    id TEXT PRIMARY KEY,
    access_code TEXT UNIQUE NOT NULL,
    session_id TEXT NOT NULL,
    original_name TEXT NOT NULL,
    stored_path TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    page_count INTEGER NOT NULL,
    color_page_count INTEGER NOT NULL,
    bw_page_count INTEGER NOT NULL,
    blank_page_count INTEGER NOT NULL,
    orientation TEXT NOT NULL,
    detected_paper_size TEXT NOT NULL,
    options_json TEXT,
    price_json TEXT,
    payment_status TEXT DEFAULT 'NONE',
    print_status TEXT DEFAULT 'AWAITING',
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL
  )`);

  await dbRun(`CREATE TABLE IF NOT EXISTS printout_records (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    file_name TEXT NOT NULL,
    access_code TEXT,
    color_mode TEXT NOT NULL,
    paper_size TEXT NOT NULL,
    sides TEXT NOT NULL,
    copies INTEGER NOT NULL,
    bw_pages INTEGER NOT NULL,
    color_pages INTEGER NOT NULL,
    total_pages INTEGER NOT NULL,
    amount REAL NOT NULL,
    currency TEXT DEFAULT 'INR',
    order_id TEXT,
    payment_status TEXT NOT NULL,
    print_status TEXT NOT NULL,
    error_reason TEXT,
    resolution_note TEXT,
    created_at BIGINT NOT NULL,
    updated_at BIGINT,
    completed_at BIGINT
  )`);

  // Safe migrations for existing SQLite/PostgreSQL databases
  for (const colDef of [
    "error_reason TEXT",
    "resolution_note TEXT",
    "updated_at BIGINT",
  ]) {
    try {
      await dbRun(`ALTER TABLE printout_records ADD COLUMN ${colDef}`);
    } catch {
      // Column already exists
    }
  }

  await dbRun(`CREATE TABLE IF NOT EXISTS printer_status_logs (
    id TEXT PRIMARY KEY,
    printer_name TEXT NOT NULL,
    previous_status TEXT,
    status TEXT NOT NULL,
    connection_status TEXT NOT NULL,
    paper_status TEXT NOT NULL,
    toner_status TEXT NOT NULL,
    cover_status TEXT NOT NULL,
    error_message TEXT,
    created_at BIGINT NOT NULL
  )`);

  await dbRun(`CREATE TABLE IF NOT EXISTS printer_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at BIGINT NOT NULL
  )`);

  const existingTray = await dbGet<{ value: string }>(`SELECT value FROM printer_settings WHERE key = ?`, [
    "tray_paper_count",
  ]);
  if (!existingTray) {
    await dbRun(`INSERT INTO printer_settings (key, value, updated_at) VALUES (?, ?, ?)`, [
      "tray_paper_count",
      "250",
      Date.now(),
    ]);
  }

  console.log(
    USE_POSTGRES
      ? "[Database] PostgreSQL database initialized."
      : `[Database] SQLite database initialized at: ${DB_PATH}`
  );
}

export function generateAccessCode(): string {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

export function saveDocumentRecord(session: KioskSession, accessCode: string): Promise<DbDocumentRecord> {
  const file = session.file;
  if (!file) {
    return Promise.reject(new Error("Cannot save document record without file metadata"));
  }

  const now = Date.now();
  const record: DbDocumentRecord = {
    id: session.id,
    access_code: accessCode,
    session_id: session.id,
    original_name: file.originalName,
    stored_path: file.storedPath,
    mime_type: file.mimeType,
    size_bytes: file.sizeBytes,
    page_count: file.pageCount,
    color_page_count: file.colorPageCount,
    bw_page_count: file.bwPageCount,
    blank_page_count: file.blankPageCount,
    orientation: file.orientation,
    detected_paper_size: file.detectedPaperSize,
    options_json: session.options ? JSON.stringify(session.options) : undefined,
    price_json: session.price ? JSON.stringify(session.price) : undefined,
    payment_status: session.payment?.status ?? "NONE",
    print_status: session.stage === "COMPLETED" ? "COMPLETED" : "READY",
    created_at: session.createdAt || now,
    updated_at: now,
  };

  const sql = `
    INSERT INTO uploaded_documents (
      id, access_code, session_id, original_name, stored_path, mime_type,
      size_bytes, page_count, color_page_count, bw_page_count, blank_page_count,
      orientation, detected_paper_size, options_json, price_json, payment_status,
      print_status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      access_code = excluded.access_code,
      options_json = excluded.options_json,
      price_json = excluded.price_json,
      payment_status = excluded.payment_status,
      print_status = excluded.print_status,
      updated_at = excluded.updated_at
  `;

  const params = [
    record.id,
    record.access_code,
    record.session_id,
    record.original_name,
    record.stored_path,
    record.mime_type,
    record.size_bytes,
    record.page_count,
    record.color_page_count,
    record.bw_page_count,
    record.blank_page_count,
    record.orientation,
    record.detected_paper_size,
    record.options_json || null,
    record.price_json || null,
    record.payment_status,
    record.print_status,
    record.created_at,
    record.updated_at,
  ];

  return dbRun(sql, params).then(() => record);
}

export function getDocumentByAccessCode(accessCode: string): Promise<DbDocumentRecord | undefined> {
  const cleanCode = accessCode.replace(/\s+/g, "");
  return dbGet<DbDocumentRecord>(`SELECT * FROM uploaded_documents WHERE access_code = ?`, [cleanCode]);
}

export function getDocumentById(id: string): Promise<DbDocumentRecord | undefined> {
  return dbGet<DbDocumentRecord>(`SELECT * FROM uploaded_documents WHERE id = ?`, [id]);
}

export function listPendingDocuments(): Promise<DbDocumentRecord[]> {
  return dbAll<DbDocumentRecord>(`SELECT * FROM uploaded_documents ORDER BY updated_at DESC LIMIT 50`, []);
}

export function updateDocumentStatus(
  id: string,
  patch: {
    options?: PrintOptions;
    price?: PriceBreakdown;
    paymentStatus?: string;
    printStatus?: string;
  }
): Promise<void> {
  const fields: string[] = [];
  const params: any[] = [];

  if (patch.options !== undefined) {
    fields.push("options_json = ?");
    params.push(JSON.stringify(patch.options));
  }
  if (patch.price !== undefined) {
    fields.push("price_json = ?");
    params.push(JSON.stringify(patch.price));
  }
  if (patch.paymentStatus !== undefined) {
    fields.push("payment_status = ?");
    params.push(patch.paymentStatus);
  }
  if (patch.printStatus !== undefined) {
    fields.push("print_status = ?");
    params.push(patch.printStatus);
  }

  if (fields.length === 0) return Promise.resolve();

  fields.push("updated_at = ?");
  params.push(Date.now());
  params.push(id);

  return dbRun(`UPDATE uploaded_documents SET ${fields.join(", ")} WHERE id = ?`, params);
}

export function deleteDocumentRecord(id: string): Promise<void> {
  return dbRun(`DELETE FROM uploaded_documents WHERE id = ?`, [id]);
}

export interface DbPrintoutRecord {
  id: string;
  sessionId: string;
  fileName: string;
  accessCode?: string;
  colorMode: string;
  paperSize: string;
  sides: string;
  copies: number;
  bwPages: number;
  colorPages: number;
  totalPages: number;
  amount: number;
  currency: string;
  orderId?: string;
  paymentStatus: string;
  printStatus: string;
  errorReason?: string;
  resolutionNote?: string;
  createdAt: number;
  updatedAt?: number;
  completedAt?: number;
}

export interface PrinterStatusLogRecord {
  id: string;
  printerName: string;
  previousStatus?: string;
  status: string;
  connectionStatus: string;
  paperStatus: string;
  tonerStatus: string;
  coverStatus: string;
  errorMessage?: string;
  createdAt: number;
}

export async function upsertPrintoutRecord(
  session: KioskSession,
  completedOrStatus: boolean | string = false,
  errorReason?: string
): Promise<void> {
  if (!session.price || !session.payment || session.payment.status !== "PAID") {
    return;
  }

  const now = Date.now();
  const bwPages = session.price.bwPages || 0;
  const colorPages = session.price.colorPages || 0;
  const totalPages = Math.max(1, bwPages + colorPages);

  const row = await dbGet<{ created_at: number; completed_at: number | null; print_status: string }>(
    `SELECT created_at, completed_at, print_status FROM printout_records WHERE id = ?`,
    [session.id]
  );

  const createdAt = Number(row?.created_at) || session.createdAt || now;
  const explicitStatus = typeof completedOrStatus === "string" ? completedOrStatus : undefined;
  const isCompleted =
    explicitStatus === "COMPLETED" ||
    completedOrStatus === true ||
    session.stage === "COMPLETED" ||
    row?.print_status === "COMPLETED";

  const printStatus = explicitStatus || (isCompleted ? "COMPLETED" : "PRINTING");
  const completedAt = isCompleted ? Number(row?.completed_at) || now : null;

  const sql = `
    INSERT INTO printout_records (
      id, session_id, file_name, access_code, color_mode, paper_size, sides, copies,
      bw_pages, color_pages, total_pages, amount, currency, order_id, payment_status,
      print_status, error_reason, created_at, updated_at, completed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      payment_status = excluded.payment_status,
      print_status = excluded.print_status,
      error_reason = COALESCE(excluded.error_reason, printout_records.error_reason),
      updated_at = excluded.updated_at,
      completed_at = COALESCE(excluded.completed_at, printout_records.completed_at)
  `;

  const params = [
    session.id,
    session.id,
    "Print Job",
    session.accessCode || session.file?.accessCode || null,
    session.options?.colorMode || "BW",
    session.options?.paperSize || session.file?.detectedPaperSize || "A4",
    session.options?.sides || "SINGLE",
    session.options?.copies || session.price?.copies || 1,
    bwPages,
    colorPages,
    totalPages,
    session.price!.total,
    session.price!.currency || "INR",
    session.payment?.orderId || null,
    session.payment!.status,
    printStatus,
    errorReason || null,
    createdAt,
    now,
    completedAt,
  ];

  await dbRun(sql, params);
}

export async function syncCloudPrintoutRecords(records: DbPrintoutRecord[]): Promise<number> {
  let synced = 0;
  for (const r of records) {
    const id = r.id || r.sessionId;
    if (!id || !r.sessionId) continue;

    const sql = `
      INSERT INTO printout_records (
        id, session_id, file_name, access_code, color_mode, paper_size, sides, copies,
        bw_pages, color_pages, total_pages, amount, currency, order_id, payment_status,
        print_status, error_reason, created_at, updated_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        payment_status = excluded.payment_status,
        print_status = CASE
          WHEN printout_records.print_status = 'COMPLETED' THEN 'COMPLETED'
          ELSE excluded.print_status
        END,
        error_reason = COALESCE(excluded.error_reason, printout_records.error_reason),
        updated_at = MAX(COALESCE(printout_records.updated_at, 0), COALESCE(excluded.updated_at, 0)),
        completed_at = COALESCE(printout_records.completed_at, excluded.completed_at)
    `;

    const now = Date.now();
    await dbRun(sql, [
      id,
      r.sessionId,
      "Print Job",
      r.accessCode || null,
      r.colorMode || "BW",
      r.paperSize || "A4",
      r.sides || "SINGLE",
      Number(r.copies) || 1,
      Number(r.bwPages) || 0,
      Number(r.colorPages) || 0,
      Number(r.totalPages) || 1,
      Number(r.amount) || 0,
      r.currency || "INR",
      r.orderId || null,
      r.paymentStatus || "PAID",
      r.printStatus || "COMPLETED",
      r.errorReason || null,
      Number(r.createdAt) || now,
      Number(r.updatedAt) || Number(r.createdAt) || now,
      r.completedAt ? Number(r.completedAt) : null,
    ]);
    synced += 1;
  }
  return synced;
}

function mapPrintoutRow(r: any): DbPrintoutRecord {
  return {
    id: r.id,
    sessionId: r.session_id,
    fileName: "Print Job",
    accessCode: r.access_code || undefined,
    colorMode: r.color_mode,
    paperSize: r.paper_size,
    sides: r.sides,
    copies: Number(r.copies) || 1,
    bwPages: Number(r.bw_pages) || 0,
    colorPages: Number(r.color_pages) || 0,
    totalPages: Number(r.total_pages) || 0,
    amount: Number(r.amount) || 0,
    currency: r.currency || "INR",
    orderId: r.order_id || undefined,
    paymentStatus: r.payment_status,
    printStatus: r.print_status,
    errorReason: r.error_reason || undefined,
    resolutionNote: r.resolution_note || undefined,
    createdAt: Number(r.created_at),
    updatedAt: r.updated_at ? Number(r.updated_at) : undefined,
    completedAt: r.completed_at ? Number(r.completed_at) : undefined,
  };
}

export async function listPrintoutRecords(): Promise<DbPrintoutRecord[]> {
  const rows = await dbAll(`SELECT * FROM printout_records ORDER BY created_at DESC`, []);
  return rows.map(mapPrintoutRow);
}

export async function getPrintoutRecordById(id: string): Promise<DbPrintoutRecord | undefined> {
  const row = await dbGet(`SELECT * FROM printout_records WHERE id = ?`, [id]);
  return row ? mapPrintoutRow(row) : undefined;
}

export async function listPendingOrUncertainOrders(): Promise<DbPrintoutRecord[]> {
  const rows = await dbAll(
    `SELECT * FROM printout_records
     WHERE payment_status = 'PAID'
       AND print_status IN ('PAID_WAITING', 'SPOOLING', 'PRINTING', 'FAILED_NEEDS_RECOVERY', 'UNCERTAIN_NEEDS_RECONCILIATION', 'REFUND_REQUESTED')
     ORDER BY created_at DESC`,
    []
  );
  return rows.map(mapPrintoutRow);
}

export async function updatePrintOrderStatus(
  id: string,
  printStatus: string,
  errorReason?: string | null,
  resolutionNote?: string | null
): Promise<void> {
  const now = Date.now();
  const completedAt = printStatus === "COMPLETED" ? now : null;
  await dbRun(
    `UPDATE printout_records
     SET print_status = ?,
         error_reason = COALESCE(?, error_reason),
         resolution_note = COALESCE(?, resolution_note),
         updated_at = ?,
         completed_at = COALESCE(?, completed_at)
     WHERE id = ?`,
    [printStatus, errorReason ?? null, resolutionNote ?? null, now, completedAt, id]
  );
}

export async function logPrinterStatusEvent(event: {
  printerName: string;
  previousStatus?: string;
  status: string;
  connectionStatus: string;
  paperStatus: string;
  tonerStatus: string;
  coverStatus: string;
  errorMessage?: string | null;
}): Promise<void> {
  const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  await dbRun(
    `INSERT INTO printer_status_logs (
      id, printer_name, previous_status, status, connection_status,
      paper_status, toner_status, cover_status, error_message, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      event.printerName,
      event.previousStatus || null,
      event.status,
      event.connectionStatus,
      event.paperStatus,
      event.tonerStatus,
      event.coverStatus,
      event.errorMessage || null,
      Date.now(),
    ]
  );
}

export async function listPrinterStatusLogs(limit = 50): Promise<PrinterStatusLogRecord[]> {
  const rows = await dbAll(`SELECT * FROM printer_status_logs ORDER BY created_at DESC LIMIT ?`, [limit]);
  return rows.map((r: any) => ({
    id: r.id,
    printerName: r.printer_name,
    previousStatus: r.previous_status || undefined,
    status: r.status,
    connectionStatus: r.connection_status,
    paperStatus: r.paper_status,
    tonerStatus: r.toner_status,
    coverStatus: r.cover_status,
    errorMessage: r.error_message || undefined,
    createdAt: Number(r.created_at),
  }));
}

export async function getTrayPaperCount(): Promise<number> {
  const row = await dbGet<{ value: string }>(`SELECT value FROM printer_settings WHERE key = ?`, [
    "tray_paper_count",
  ]);
  const parsed = row ? parseInt(row.value, 10) : 250;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 250;
}

export async function setTrayPaperCount(count: number): Promise<number> {
  const safeCount = Math.max(0, Math.min(1000, Math.floor(count)));
  await dbRun(
    `INSERT INTO printer_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ["tray_paper_count", String(safeCount), Date.now()]
  );
  return safeCount;
}

export async function deductTrayPaperCount(sheets: number): Promise<number> {
  const current = await getTrayPaperCount();
  const next = Math.max(0, current - Math.max(0, Math.floor(sheets)));
  return setTrayPaperCount(next);
}

function toLocalParts(ts: number, tzOffsetMinutes: number) {
  const localMs = ts - tzOffsetMinutes * 60 * 1000;
  const d = new Date(localMs);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const day = d.getUTCDate();
  const dow = d.getUTCDay();
  const pad = (n: number) => String(n).padStart(2, "0");
  const dateKey = `${year}-${pad(month + 1)}-${pad(day)}`;
  const monthKey = `${year}-${pad(month + 1)}`;
  const yearKey = `${year}`;
  const diffToMon = dow === 0 ? -6 : 1 - dow;
  const monDate = new Date(Date.UTC(year, month, day + diffToMon));
  const weekKey = `${monDate.getUTCFullYear()}-${pad(monDate.getUTCMonth() + 1)}-${pad(monDate.getUTCDate())}`;
  return { year, month, day, dateKey, monthKey, yearKey, weekKey };
}

export function aggregatePrintouts(records: DbPrintoutRecord[], tzOffsetMinutes = -330) {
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

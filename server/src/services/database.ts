import path from "path";
import fs from "fs";
import sqlite3 from "sqlite3";
import { KioskSession, PrintOptions, PriceBreakdown } from "../types/session";

const DATA_DIR = path.join(__dirname, "../../data");
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, "printatm.db");

const sqlite = sqlite3.verbose();
const db = new sqlite.Database(DB_PATH);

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

export function initDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    db.run(
      `CREATE TABLE IF NOT EXISTS uploaded_documents (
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
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      (err: any) => {
        if (err) {
          console.error("[Database] Error creating uploaded_documents table:", err);
          reject(err);
        } else {
          db.run(
            `CREATE TABLE IF NOT EXISTS printout_records (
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
              created_at INTEGER NOT NULL,
              completed_at INTEGER
            )`,
            (err2: any) => {
              if (err2) {
                console.error("[Database] Error creating printout_records table:", err2);
                reject(err2);
              } else {
                console.log("[Database] SQLite database initialized at:", DB_PATH);
                resolve();
              }
            }
          );
        }
      }
    );
  });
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
    INSERT OR REPLACE INTO uploaded_documents (
      id, access_code, session_id, original_name, stored_path, mime_type,
      size_bytes, page_count, color_page_count, bw_page_count, blank_page_count,
      orientation, detected_paper_size, options_json, price_json, payment_status,
      print_status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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

  return new Promise((resolve, reject) => {
    db.run(sql, params, function (this: any, err: any) {
      if (err) {
        console.error("[Database] Error saving document record:", err);
        reject(err);
      } else {
        resolve(record);
      }
    });
  });
}

export function getDocumentByAccessCode(accessCode: string): Promise<DbDocumentRecord | undefined> {
  const cleanCode = accessCode.replace(/\s+/g, "");
  const sql = `SELECT * FROM uploaded_documents WHERE access_code = ?`;
  return new Promise((resolve, reject) => {
    db.get(sql, [cleanCode], (err: any, row: any) => {
      if (err) {
        reject(err);
      } else {
        resolve(row as DbDocumentRecord | undefined);
      }
    });
  });
}

export function getDocumentById(id: string): Promise<DbDocumentRecord | undefined> {
  const sql = `SELECT * FROM uploaded_documents WHERE id = ?`;
  return new Promise((resolve, reject) => {
    db.get(sql, [id], (err: any, row: any) => {
      if (err) {
        reject(err);
      } else {
        resolve(row as DbDocumentRecord | undefined);
      }
    });
  });
}

export function listPendingDocuments(): Promise<DbDocumentRecord[]> {
  const sql = `SELECT * FROM uploaded_documents ORDER BY updated_at DESC LIMIT 50`;
  return new Promise((resolve, reject) => {
    db.all(sql, [], (err: any, rows: any) => {
      if (err) {
        reject(err);
      } else {
        resolve(rows as DbDocumentRecord[]);
      }
    });
  });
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

  const sql = `UPDATE uploaded_documents SET ${fields.join(", ")} WHERE id = ?`;
  return new Promise((resolve, reject) => {
    db.run(sql, params, (err: any) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

export function deleteDocumentRecord(id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    db.run(`DELETE FROM uploaded_documents WHERE id = ?`, [id], (err: any) => {
      if (err) reject(err);
      else resolve();
    });
  });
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
  createdAt: number;
  completedAt?: number;
}

export function upsertPrintoutRecord(session: KioskSession, completed = false): Promise<void> {
  if (!session.price || !session.payment || session.payment.status !== "PAID") {
    return Promise.resolve();
  }

  const now = Date.now();
  const bwPages = session.price.bwPages || 0;
  const colorPages = session.price.colorPages || 0;
  const totalPages = Math.max(1, bwPages + colorPages);

  return new Promise((resolve, reject) => {
    db.get(`SELECT created_at, completed_at, print_status FROM printout_records WHERE id = ?`, [session.id], (err: any, row: any) => {
      if (err) {
        reject(err);
        return;
      }
      const createdAt = row?.created_at || session.createdAt || now;
      const isCompleted = completed || session.stage === "COMPLETED" || row?.print_status === "COMPLETED";
      const completedAt = isCompleted ? (row?.completed_at || now) : null;
      const printStatus = isCompleted ? "COMPLETED" : "PRINTING";

      const sql = `
        INSERT OR REPLACE INTO printout_records (
          id, session_id, file_name, access_code, color_mode, paper_size, sides, copies,
          bw_pages, color_pages, total_pages, amount, currency, order_id, payment_status,
          print_status, created_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `;
      const params = [
        session.id,
        session.id,
        session.file?.originalName || "Document",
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
        createdAt,
        completedAt,
      ];

      db.run(sql, params, (runErr: any) => {
        if (runErr) reject(runErr);
        else resolve();
      });
    });
  });
}

export function listPrintoutRecords(): Promise<DbPrintoutRecord[]> {
  return new Promise((resolve, reject) => {
    db.all(`SELECT * FROM printout_records ORDER BY created_at DESC`, [], (err: any, rows: any[]) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(
        (rows || []).map((r) => ({
          id: r.id,
          sessionId: r.session_id,
          fileName: r.file_name,
          accessCode: r.access_code || undefined,
          colorMode: r.color_mode,
          paperSize: r.paper_size,
          sides: r.sides,
          copies: r.copies,
          bwPages: r.bw_pages,
          colorPages: r.color_pages,
          totalPages: r.total_pages,
          amount: r.amount,
          currency: r.currency || "INR",
          orderId: r.order_id || undefined,
          paymentStatus: r.payment_status,
          printStatus: r.print_status,
          createdAt: r.created_at,
          completedAt: r.completed_at || undefined,
        }))
      );
    });
  });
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

export type PaperSize = "A4" | "A3" | "Legal" | "Letter";
export type ColorMode = "BW" | "COLOR";
export type SidesMode = "SINGLE" | "DOUBLE";
export type PageRangeMode = "ALL" | "CUSTOM";

export type SessionStage =
  | "CREATED"
  | "AWAITING_UPLOAD"
  | "FILE_UPLOADED"
  | "AWAITING_PAYMENT"
  | "PAYMENT_FAILED"
  | "PRINTING"
  | "COMPLETED"
  | "ERROR"
  | "EXPIRED";

export interface FileMeta {
  originalName: string;
  storedPath: string;
  mimeType: string;
  sizeBytes: number;
  pageCount: number;
  colorPageCount: number;
  bwPageCount: number;
  blankPageCount: number;
  orientation: "PORTRAIT" | "LANDSCAPE" | "MIXED";
  detectedPaperSize: PaperSize;
  accessCode?: string;
}

export interface PrintOptions {
  paperSize: PaperSize;
  copies: number;
  colorMode: ColorMode;
  sides: SidesMode;
  pagesPerSheet?: number;
  pageRangeMode: PageRangeMode;
  customPageRange?: string;
  pagesToPrint: number;
}

export interface PriceBreakdown {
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

export type PaymentStatus = "NONE" | "PENDING" | "PAID" | "FAILED" | "TIMED_OUT";

export interface PaymentInfo {
  orderId: string;
  qrImageDataUrl: string;
  upiIntentUrl: string;
  amount: number;
  status: PaymentStatus;
  createdAt: number;
  expiresAt: number;
}

export type PrinterState =
  | "IDLE"
  | "RECEIVING"
  | "PRINTING"
  | "COMPLETED"
  | "PAPER_EMPTY"
  | "OUT_OF_INK"
  | "OFFLINE"
  | "ERROR"
  | "PAUSED";

export interface PrintJobInfo {
  state: PrinterState;
  progressPercent: number;
  estimatedSecondsRemaining: number;
  error?: string;
}

export interface KioskSession {
  id: string;
  stage: SessionStage;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  accessCode?: string;
  file?: FileMeta;
  options?: PrintOptions;
  price?: PriceBreakdown;
  payment?: PaymentInfo;
  printJob?: PrintJobInfo;
  spooledToPhysical?: boolean;
  attachedClientToken?: string;
  errorMessage?: string;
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

export interface PrintoutRecord {
  id: string;
  sessionId: string;
  fileName: string;
  accessCode?: string;
  colorMode: ColorMode;
  paperSize: PaperSize;
  sides: SidesMode;
  copies: number;
  bwPages: number;
  colorPages: number;
  totalPages: number;
  amount: number;
  currency: "INR";
  orderId?: string;
  paymentStatus: string;
  printStatus: string;
  errorReason?: string;
  resolutionNote?: string;
  createdAt: number;
  updatedAt?: number;
  completedAt?: number;
}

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

export interface PrinterHealthSnapshot {
  status: PrinterHealthStatus;
  severity: "green" | "yellow" | "red" | "grey";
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
  trayPaperCount?: number;
  availablePrinters: string[];
  capabilities: {
    usbLptStatus: boolean;
    usb1284Id: boolean;
    pnpPresence: boolean;
    spoolerQueue: boolean;
    idleTonerTelemetry: boolean;
  };
}

export interface PrinterStatusLog {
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

export interface AdminPrinterHealthResponse {
  printer: PrinterHealthSnapshot;
  pendingOrdersCount: number;
  pendingOrders: PrintoutRecord[];
  recentLogs: PrinterStatusLog[];
}

export interface PrintoutBucketSummary {
  count: number;
  pages: number;
  revenue: number;
}

export interface PrintoutBreakdownRow {
  key: string;
  label: string;
  count: number;
  pages: number;
  revenue: number;
}

export interface PrintoutsAnalyticsResponse {
  summary: {
    today: PrintoutBucketSummary;
    week: PrintoutBucketSummary;
    month: PrintoutBucketSummary;
    year: PrintoutBucketSummary;
    allTime: PrintoutBucketSummary & { startedAt: number | null };
  };
  breakdowns: {
    daily: PrintoutBreakdownRow[];
    weekly: PrintoutBreakdownRow[];
    monthly: PrintoutBreakdownRow[];
    yearly: PrintoutBreakdownRow[];
  };
  records: PrintoutRecord[];
}

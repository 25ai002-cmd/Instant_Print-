import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  CalendarDays,
  CalendarRange,
  CheckCircle2,
  Clock,
  Download,
  FileText,
  IndianRupee,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  TrendingUp,
  Wifi,
  WifiOff,
} from "lucide-react";
import { Logo } from "../components/Logo";
import {
  apiErrorMessage,
  getAdminPrinterHealth,
  getPrintoutsAnalytics,
  reconcileAdminOrder,
  retryAdminOrder,
  updateAdminTrayPaperCount,
} from "../services/api";
import { AdminPrinterHealthResponse, PrintoutBreakdownRow, PrintoutsAnalyticsResponse } from "../types";

type BreakdownTab = "daily" | "weekly" | "monthly" | "yearly";

function formatINR(amount: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(amount || 0);
}

function formatDateTime(ts: number): string {
  return new Date(ts).toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

function formatStartedDate(ts: number | null): string {
  if (!ts) return "No printouts yet";
  return `Since ${new Date(ts).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  })}`;
}

export function PrintoutsDashboard() {
  const [data, setData] = useState<PrintoutsAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<BreakdownTab>("daily");
  const [searchQuery, setSearchQuery] = useState("");
  const [dateFilter, setDateFilter] = useState("");
  const [printerHealth, setPrinterHealth] = useState<AdminPrinterHealthResponse | null>(null);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [trayInput, setTrayInput] = useState<string>("250");
  const [updatingTray, setUpdatingTray] = useState(false);

  const fetchPrinterHealth = useCallback(async () => {
    try {
      const health = await getAdminPrinterHealth();
      setPrinterHealth(health);
      if (typeof health.printer.trayPaperCount === "number") {
        setTrayInput((prev) => (document.activeElement?.id === "tray-count-input" ? prev : String(health.printer.trayPaperCount)));
      }
    } catch {
      // non-fatal if admin endpoint is restricted or temporarily unavailable
    }
  }, []);

  const handleUpdateTray = async (newCount: number) => {
    setUpdatingTray(true);
    setActionMsg(null);
    try {
      const res = await updateAdminTrayPaperCount(newCount);
      setTrayInput(String(res.trayPaperCount));
      setActionMsg(`Tray paper count updated to ${res.trayPaperCount} sheet(s).`);
      await fetchPrinterHealth();
    } catch (err) {
      setActionMsg(apiErrorMessage(err, "Failed to update tray paper count."));
    } finally {
      setUpdatingTray(false);
    }
  };

  const fetchAnalytics = useCallback(async (isRefresh = false) => {
    try {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      const res = await getPrintoutsAnalytics();
      setData(res);
    } catch (err) {
      setError(apiErrorMessage(err, "Failed to load printout analytics."));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchAnalytics(false);
    fetchPrinterHealth();
    const t = setInterval(fetchPrinterHealth, 4000);
    return () => clearInterval(t);
  }, [fetchAnalytics, fetchPrinterHealth]);

  const handleAdminRetry = async (sessionId: string) => {
    setActionBusyId(sessionId);
    setActionMsg(null);
    try {
      await retryAdminOrder(sessionId);
      setActionMsg("Print job safely re-sent once.");
      await Promise.all([fetchPrinterHealth(), fetchAnalytics(true)]);
    } catch (err) {
      setActionMsg(apiErrorMessage(err, "Retry failed."));
    } finally {
      setActionBusyId(null);
    }
  };

  const handleAdminReconcile = async (sessionId: string, action: "COMPLETE" | "REFUND") => {
    setActionBusyId(sessionId);
    setActionMsg(null);
    try {
      await reconcileAdminOrder(sessionId, action);
      setActionMsg(action === "COMPLETE" ? "Order marked as completed." : "Order marked as refunded.");
      await Promise.all([fetchPrinterHealth(), fetchAnalytics(true)]);
    } catch (err) {
      setActionMsg(apiErrorMessage(err, "Reconciliation failed."));
    } finally {
      setActionBusyId(null);
    }
  };

  const activeRows: PrintoutBreakdownRow[] = useMemo(() => {
    if (!data) return [];
    return data.breakdowns[activeTab] || [];
  }, [data, activeTab]);

  const maxRevenue = useMemo(() => {
    return Math.max(1, ...activeRows.map((r) => r.revenue));
  }, [activeRows]);

  const filteredRecords = useMemo(() => {
    if (!data) return [];
    const q = searchQuery.trim().toLowerCase();
    return data.records.filter((r) => {
      if (r.printStatus === "PRINTING" || r.printStatus === "SPOOLING") return false;
      if (dateFilter) {
        const d = new Date(r.createdAt);
        const pad = (n: number) => String(n).padStart(2, "0");
        const localDate = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
        if (localDate !== dateFilter) return false;
      }
      if (!q) return true;
      return (
        r.fileName.toLowerCase().includes(q) ||
        (r.accessCode && r.accessCode.toLowerCase().includes(q)) ||
        (r.orderId && r.orderId.toLowerCase().includes(q)) ||
        r.colorMode.toLowerCase().includes(q) ||
        r.printStatus.toLowerCase().includes(q)
      );
    });
  }, [data, searchQuery, dateFilter]);

  const exportCsv = () => {
    if (!data) return;
    const headers = [
      "Date & Time",
      "Document Name",
      "Access Code",
      "Color Mode",
      "Paper Size",
      "Sides",
      "Copies",
      "B&W Pages",
      "Color Pages",
      "Total Pages",
      "Amount (INR)",
      "Payment Status",
      "Print Status",
      "Session ID",
    ];
    const escape = (val: unknown) => {
      const s = String(val ?? "");
      return `"${s.replace(/"/g, '""')}"`;
    };
    const rows = filteredRecords.map((r) =>
      [
        formatDateTime(r.createdAt),
        r.fileName,
        r.accessCode || "",
        r.colorMode,
        r.paperSize,
        r.sides,
        r.copies,
        r.bwPages,
        r.colorPages,
        r.totalPages,
        r.amount,
        r.paymentStatus,
        r.printStatus,
        r.sessionId,
      ]
        .map(escape)
        .join(",")
    );
    const csv = [headers.map(escape).join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `printatm-printouts-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const summaryCards = data
    ? [
        {
          title: "Today",
          subtitle: new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }),
          bucket: data.summary.today,
          icon: Calendar,
          accent: "bg-blue-50 text-blue-600 border-blue-200",
        },
        {
          title: "This Week",
          subtitle: "Mon – Sun",
          bucket: data.summary.week,
          icon: CalendarDays,
          accent: "bg-indigo-50 text-indigo-600 border-indigo-200",
        },
        {
          title: "This Month",
          subtitle: new Date().toLocaleDateString("en-IN", { month: "long", year: "numeric" }),
          bucket: data.summary.month,
          icon: CalendarRange,
          accent: "bg-violet-50 text-violet-600 border-violet-200",
        },
        {
          title: "This Year",
          subtitle: String(new Date().getFullYear()),
          bucket: data.summary.year,
          icon: TrendingUp,
          accent: "bg-amber-50 text-amber-600 border-amber-200",
        },
        {
          title: "All Time",
          subtitle: formatStartedDate(data.summary.allTime.startedAt),
          bucket: data.summary.allTime,
          icon: IndianRupee,
          accent: "bg-emerald-50 text-emerald-700 border-emerald-200",
        },
      ]
    : [];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Top Header */}
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            <Logo size="md" />
            <div className="h-6 w-px bg-slate-200" />
            <div>
              <h1 className="text-base font-bold text-slate-900 sm:text-lg">Admin Printouts &amp; Revenue</h1>
              <p className="text-xs text-slate-500">Persistent database of all paid printouts &amp; earnings</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => fetchAnalytics(true)}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
              Refresh
            </button>
            <button
              onClick={exportCsv}
              disabled={!data || filteredRecords.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-slate-800 disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </button>
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Kiosk
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {/* Printer Health & Recovery Section */}
        {printerHealth && (
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div className="flex items-center gap-3">
                <div
                  className={`flex h-10 w-10 items-center justify-center rounded-xl border ${
                    printerHealth.printer.severity === "green"
                      ? "bg-emerald-50 text-emerald-600 border-emerald-200"
                      : printerHealth.printer.severity === "yellow"
                      ? "bg-amber-50 text-amber-600 border-amber-200"
                      : printerHealth.printer.severity === "red"
                      ? "bg-red-50 text-red-600 border-red-200"
                      : "bg-slate-100 text-slate-600 border-slate-200"
                  }`}
                >
                  <Printer className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-slate-900">Brother Printer Health</h2>
                  <p className="text-xs text-slate-500">
                    {printerHealth.printer.model} ({printerHealth.printer.printerName} • {printerHealth.printer.portName})
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold ${
                    printerHealth.printer.severity === "green"
                      ? "bg-emerald-100 text-emerald-800"
                      : printerHealth.printer.severity === "yellow"
                      ? "bg-amber-100 text-amber-800"
                      : printerHealth.printer.severity === "red"
                      ? "bg-red-100 text-red-800"
                      : "bg-slate-200 text-slate-700"
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      printerHealth.printer.severity === "green"
                        ? "bg-emerald-600"
                        : printerHealth.printer.severity === "yellow"
                        ? "bg-amber-500"
                        : printerHealth.printer.severity === "red"
                        ? "bg-red-600"
                        : "bg-slate-500"
                    }`}
                  />
                  {printerHealth.printer.status}
                </span>
              </div>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <div className="rounded-xl border border-slate-100 bg-slate-50 p-3">
                <p className="text-[11px] font-semibold uppercase text-slate-400">Connection</p>
                <p className="mt-1 flex items-center gap-1.5 text-sm font-bold text-slate-800">
                  {printerHealth.printer.connectionStatus === "CONNECTED" ? (
                    <Wifi className="h-4 w-4 text-emerald-600" />
                  ) : (
                    <WifiOff className="h-4 w-4 text-slate-500" />
                  )}
                  {printerHealth.printer.connectionStatus}
                </p>
              </div>
              <div className="rounded-xl border border-slate-100 bg-slate-50 p-3">
                <p className="text-[11px] font-semibold uppercase text-slate-400">Paper Status</p>
                <p className="mt-1 text-sm font-bold text-slate-800">{printerHealth.printer.paperStatus}</p>
              </div>
              <div className="rounded-xl border border-slate-100 bg-slate-50 p-3">
                <p className="text-[11px] font-semibold uppercase text-slate-400">Toner Status</p>
                <p className="mt-1 text-sm font-bold text-slate-800" title={printerHealth.printer.tonerSupportNote}>
                  {printerHealth.printer.tonerStatus}
                </p>
              </div>
              <div className="rounded-xl border border-slate-100 bg-slate-50 p-3">
                <p className="text-[11px] font-semibold uppercase text-slate-400">Cover Status</p>
                <p className="mt-1 text-sm font-bold text-slate-800">{printerHealth.printer.coverStatus}</p>
              </div>
              <div className="rounded-xl border border-slate-100 bg-slate-50 p-3">
                <p className="text-[11px] font-semibold uppercase text-slate-400">Pending Print Jobs</p>
                <p className="mt-1 text-sm font-bold text-slate-800">
                  {printerHealth.pendingOrdersCount + printerHealth.printer.activeSpoolerJobs}
                </p>
              </div>
              <div className="rounded-xl border border-slate-100 bg-slate-50 p-3">
                <p className="text-[11px] font-semibold uppercase text-slate-400">Sheets in Tray</p>
                <p
                  className={`mt-1 text-sm font-bold ${
                    (printerHealth.printer.trayPaperCount ?? 0) <= 0
                      ? "text-red-600"
                      : (printerHealth.printer.trayPaperCount ?? 0) <= 20
                      ? "text-amber-600"
                      : "text-emerald-700"
                  }`}
                >
                  {printerHealth.printer.trayPaperCount ?? 0} sheets
                </p>
              </div>
              <div className="rounded-xl border border-slate-100 bg-slate-50 p-3">
                <p className="text-[11px] font-semibold uppercase text-slate-400">Last Comm</p>
                <p className="mt-1 text-xs font-semibold text-slate-700">
                  {printerHealth.printer.lastSuccessfulCommunication
                    ? new Date(printerHealth.printer.lastSuccessfulCommunication).toLocaleTimeString("en-IN")
                    : "Never"}
                </p>
              </div>
            </div>

            {/* Tray Paper Count Management */}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3">
              <div>
                <p className="text-xs font-bold text-slate-800">Paper Tray Counter (Auto-deducts after each print)</p>
                <p className="text-[11px] text-slate-500">
                  Orders needing more sheets than available in the tray are blocked before payment.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  id="tray-count-input"
                  type="number"
                  min={0}
                  max={1000}
                  value={trayInput}
                  onChange={(e) => setTrayInput(e.target.value)}
                  className="w-24 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-900 outline-none focus:border-blue-500"
                />
                <button
                  type="button"
                  disabled={updatingTray}
                  onClick={() => handleUpdateTray(Math.max(0, Number(trayInput) || 0))}
                  className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
                >
                  Set Sheets
                </button>
                <button
                  type="button"
                  disabled={updatingTray}
                  onClick={() => handleUpdateTray(250)}
                  className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-40"
                >
                  Refill 250
                </button>
              </div>
            </div>

            {printerHealth.printer.errorMessage && (
              <div className="mt-3 flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-red-800">
                <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" />
                <span>{printerHealth.printer.errorMessage}</span>
              </div>
            )}

            <p className="mt-2.5 text-[11px] text-slate-500">{printerHealth.printer.tonerSupportNote}</p>

            {actionMsg && (
              <div className="mt-3 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-semibold text-blue-800">
                {actionMsg}
              </div>
            )}

            {printerHealth.pendingOrders.length > 0 && (
              <div className="mt-4 border-t border-slate-100 pt-4">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                  Paid Orders Needing Recovery / Reconciliation ({printerHealth.pendingOrders.length})
                </h3>
                <div className="mt-2 space-y-2">
                  {printerHealth.pendingOrders.map((ord) => (
                    <div
                      key={ord.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/50 p-3 text-xs"
                    >
                      <div>
                        <p className="font-bold text-slate-900">
                          {ord.fileName} • {formatINR(ord.amount)}
                        </p>
                        <p className="text-slate-600">
                          Status: <span className="font-semibold">{ord.printStatus}</span>
                          {ord.errorReason ? ` — ${ord.errorReason}` : ""}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={!printerHealth.printer.canAcceptPrintJobs || actionBusyId === ord.sessionId}
                          onClick={() => handleAdminRetry(ord.sessionId)}
                          className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 font-semibold text-white hover:bg-blue-700 disabled:opacity-40"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          Retry Once
                        </button>
                        <button
                          type="button"
                          disabled={actionBusyId === ord.sessionId}
                          onClick={() => handleAdminReconcile(ord.sessionId, "COMPLETE")}
                          className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
                        >
                          Mark Completed
                        </button>
                        <button
                          type="button"
                          disabled={actionBusyId === ord.sessionId}
                          onClick={() => handleAdminReconcile(ord.sessionId, "REFUND")}
                          className="rounded-lg border border-red-200 bg-white px-3 py-1.5 font-semibold text-red-700 hover:bg-red-50 disabled:opacity-40"
                        >
                          Mark Refunded
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {loading && !data ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-slate-200 bg-white py-20 shadow-sm">
            <RefreshCw className="h-8 w-8 animate-spin text-blue-600" />
            <p className="mt-3 text-sm font-medium text-slate-600">Loading printout database...</p>
          </div>
        ) : error ? (
          <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-center">
            <p className="text-sm font-semibold text-red-700">{error}</p>
            <button
              onClick={() => fetchAnalytics(false)}
              className="mt-3 rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700"
            >
              Try Again
            </button>
          </div>
        ) : data ? (
          <>
            {/* Summary Cards */}
            <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
              {summaryCards.map((card) => {
                const Icon = card.icon;
                return (
                  <div
                    key={card.title}
                    className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:shadow-md"
                  >
                    <div className="flex items-start justify-between">
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">{card.title}</p>
                        <p className="mt-0.5 text-[11px] text-slate-400">{card.subtitle}</p>
                      </div>
                      <div className={`rounded-xl border p-2 ${card.accent}`}>
                        <Icon className="h-4 w-4" />
                      </div>
                    </div>

                    <div className="mt-4">
                      <p className="text-2xl font-extrabold tracking-tight text-slate-900">
                        {formatINR(card.bucket.revenue)}
                      </p>
                      <div className="mt-2 flex items-center gap-3 text-xs text-slate-600">
                        <span className="inline-flex items-center gap-1 font-semibold">
                          <Printer className="h-3.5 w-3.5 text-slate-400" />
                          {card.bucket.count} {card.bucket.count === 1 ? "print" : "prints"}
                        </span>
                        <span className="text-slate-300">•</span>
                        <span>{card.bucket.pages} pages</span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </section>

            {/* Period Breakdown Section */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <h2 className="text-base font-bold text-slate-900">Revenue &amp; Printout Breakdown</h2>
                  <p className="text-xs text-slate-500">View money generated and printouts grouped by date, week, month, or year</p>
                </div>

                <div className="inline-flex rounded-xl bg-slate-100 p-1">
                  {(
                    [
                      { id: "daily", label: "By Date" },
                      { id: "weekly", label: "By Week" },
                      { id: "monthly", label: "By Month" },
                      { id: "yearly", label: "By Year" },
                    ] as { id: BreakdownTab; label: string }[]
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      onClick={() => setActiveTab(tab.id)}
                      className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                        activeTab === tab.id
                          ? "bg-white text-slate-900 shadow-sm"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              {activeRows.length === 0 ? (
                <div className="py-12 text-center text-sm text-slate-500">
                  No printout records found yet for this view.
                </div>
              ) : (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-100 text-xs font-semibold uppercase tracking-wider text-slate-400">
                        <th className="py-2.5 pr-4">Period</th>
                        <th className="py-2.5 px-4 text-right">Printouts</th>
                        <th className="py-2.5 px-4 text-right">Pages</th>
                        <th className="py-2.5 px-4 text-right">Money Generated</th>
                        <th className="py-2.5 pl-4 w-1/3 hidden sm:table-cell">Share</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {activeRows.map((row) => {
                        const pct = Math.max(4, Math.round((row.revenue / maxRevenue) * 100));
                        return (
                          <tr key={row.key} className="hover:bg-slate-50/70">
                            <td className="py-3 pr-4 font-semibold text-slate-800">{row.label}</td>
                            <td className="py-3 px-4 text-right tabular-nums text-slate-700">{row.count}</td>
                            <td className="py-3 px-4 text-right tabular-nums text-slate-600">{row.pages}</td>
                            <td className="py-3 px-4 text-right font-bold tabular-nums text-emerald-700">
                              {formatINR(row.revenue)}
                            </td>
                            <td className="py-3 pl-4 hidden sm:table-cell">
                              <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                                <div
                                  className="h-full rounded-full bg-gradient-to-r from-blue-500 to-emerald-500"
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Detailed Printout History Table */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <h2 className="text-base font-bold text-slate-900">All Saved Printouts ({filteredRecords.length})</h2>
                  <p className="text-xs text-slate-500">Every paid printout transaction stored permanently in the database</p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search file, code, order..."
                      className="rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs text-slate-800 outline-none focus:border-blue-500 focus:bg-white"
                    />
                  </div>
                  <input
                    type="date"
                    value={dateFilter}
                    onChange={(e) => setDateFilter(e.target.value)}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-blue-500 focus:bg-white"
                  />
                  {dateFilter && (
                    <button
                      onClick={() => setDateFilter("")}
                      className="text-xs font-semibold text-blue-600 hover:underline"
                    >
                      Clear date
                    </button>
                  )}
                </div>
              </div>

              {filteredRecords.length === 0 ? (
                <div className="py-12 text-center text-sm text-slate-500">
                  No matching printouts found.
                </div>
              ) : (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-left text-xs sm:text-sm">
                    <thead>
                      <tr className="border-b border-slate-100 text-xs font-semibold uppercase tracking-wider text-slate-400">
                        <th className="py-2.5 pr-3">Date &amp; Time</th>
                        <th className="py-2.5 px-3">Document</th>
                        <th className="py-2.5 px-3">Details</th>
                        <th className="py-2.5 px-3 text-right">Pages</th>
                        <th className="py-2.5 px-3 text-right">Amount</th>
                        <th className="py-2.5 pl-3 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredRecords.map((r) => (
                        <tr key={r.id} className="hover:bg-slate-50/70">
                          <td className="whitespace-nowrap py-3 pr-3 text-xs text-slate-600">
                            {formatDateTime(r.createdAt)}
                          </td>
                          <td className="py-3 px-3">
                            <div className="flex items-center gap-2">
                              <FileText className="h-4 w-4 shrink-0 text-slate-400" />
                              <div className="min-w-0">
                                <p className="max-w-[220px] truncate font-semibold text-slate-800" title={r.fileName}>
                                  {r.fileName}
                                </p>
                                {r.accessCode && (
                                  <p className="text-[11px] font-mono text-slate-400">Code: {r.accessCode}</p>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="whitespace-nowrap py-3 px-3 text-xs text-slate-600">
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-700">
                              {r.colorMode === "COLOR" ? "Color" : "B&W"}
                            </span>{" "}
                            <span>{r.paperSize}</span> •{" "}
                            <span>{r.sides === "DOUBLE" ? "2-sided" : "1-sided"}</span> •{" "}
                            <span>{r.copies}x</span>
                          </td>
                          <td className="py-3 px-3 text-right tabular-nums text-slate-700">{r.totalPages}</td>
                          <td className="py-3 px-3 text-right font-bold tabular-nums text-emerald-700">
                            {formatINR(r.amount)}
                          </td>
                          <td className="py-3 pl-3 text-right">
                            {r.printStatus === "COMPLETED" ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                                <CheckCircle2 className="h-3 w-3" />
                                Completed
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700">
                                <Clock className="h-3 w-3" />
                                {r.printStatus}
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        ) : null}
      </main>
    </div>
  );
}

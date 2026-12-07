using System;
using System.Collections.Generic;
using System.Management;
using System.Printing;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32;

namespace PrintATM.HardwareProbe
{
    public class Program
    {
        private const uint GENERIC_READ = 0x80000000;
        private const uint GENERIC_WRITE = 0x40000000;
        private const uint FILE_SHARE_READ = 0x00000001;
        private const uint FILE_SHARE_WRITE = 0x00000002;
        private const uint OPEN_EXISTING = 3;
        private const uint IOCTL_USBPRINT_GET_LPT_STATUS = 0x00220030;
        private const uint IOCTL_USBPRINT_GET_1284_ID = 0x00220034;

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern IntPtr CreateFile(
            string lpFileName,
            uint dwDesiredAccess,
            uint dwShareMode,
            IntPtr lpSecurityAttributes,
            uint dwCreationDisposition,
            uint dwFlagsAndAttributes,
            IntPtr hTemplateFile);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool DeviceIoControl(
            IntPtr hDevice,
            uint dwIoControlCode,
            IntPtr lpInBuffer,
            uint nInBufferSize,
            byte[] lpOutBuffer,
            uint nOutBufferSize,
            out uint lpBytesReturned,
            IntPtr lpOverlapped);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool WriteFile(
            IntPtr hFile,
            byte[] lpBuffer,
            uint nNumberOfBytesToWrite,
            out uint lpNumberOfBytesWritten,
            IntPtr lpOverlapped);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool ReadFile(
            IntPtr hFile,
            byte[] lpBuffer,
            uint nNumberOfBytesToRead,
            out uint lpNumberOfBytesRead,
            IntPtr lpOverlapped);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr hObject);

        private static string EscapeJson(string s)
        {
            if (s == null) return "null";
            var sb = new StringBuilder();
            sb.Append('"');
            foreach (char c in s)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\b': sb.Append("\\b"); break;
                    case '\f': sb.Append("\\f"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 32) sb.AppendFormat("\\u{0:X4}", (int)c);
                        else sb.Append(c);
                        break;
                }
            }
            sb.Append('"');
            return sb.ToString();
        }

        private static List<string> FindUsbPrintDevicePaths()
        {
            var paths = new List<string>();
            try
            {
                using (var baseKey = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\DeviceClasses\{28d78fad-5a12-11d1-ae5b-0000f803a8c2}"))
                {
                    if (baseKey != null)
                    {
                        foreach (string subName in baseKey.GetSubKeyNames())
                        {
                            if (subName.StartsWith("##?#", StringComparison.OrdinalIgnoreCase))
                            {
                                string devPath = @"\\.\" + subName.Substring(4);
                                paths.Add(devPath);
                            }
                        }
                    }
                }
            }
            catch { }
            return paths;
        }

        public static int Main(string[] args)
        {
            string targetHint = args.Length > 0 ? args[0] : "Brother DCP-L253";

            // 1. Check USB PnP device presence for Brother (VID_04F9)
            bool pnpPresent = false;
            bool pnpOk = false;
            string pnpName = "";
            string pnpStatus = "";
            try
            {
                using (var searcher = new ManagementObjectSearcher(
                    "SELECT Name, Status, PNPDeviceID, Present FROM Win32_PnPEntity WHERE PNPDeviceID LIKE '%VID_04F9%' OR PNPDeviceID LIKE 'USBPRINT\\\\BROTHER%'"))
                {
                    foreach (ManagementObject obj in searcher.Get())
                    {
                        string devId = (obj["PNPDeviceID"] ?? "").ToString();
                        string status = (obj["Status"] ?? "").ToString();
                        string name = (obj["Name"] ?? "").ToString();
                        bool present = true;
                        try { if (obj["Present"] != null) present = Convert.ToBoolean(obj["Present"]); } catch { }

                        if (devId.IndexOf("USBPRINT", StringComparison.OrdinalIgnoreCase) >= 0 ||
                            name.IndexOf("DCP-L253", StringComparison.OrdinalIgnoreCase) >= 0)
                        {
                            if (present) pnpPresent = true;
                            if (string.Equals(status, "OK", StringComparison.OrdinalIgnoreCase) && present)
                            {
                                pnpOk = true;
                            }
                            pnpName = name;
                            pnpStatus = status;
                            if (devId.IndexOf("USBPRINT", StringComparison.OrdinalIgnoreCase) >= 0) break;
                        }
                    }
                }
            }
            catch { }

            // 2. Query USBPRINT kernel driver directly for IEEE-1284 Device ID and LPT Status Byte
            bool usbOpenOk = false;
            bool lptOk = false;
            int lptByte = -1;
            bool lptPaperEmpty = false;
            bool lptSelect = false;
            bool lptNotError = true;
            string ieee1284Id = "";
            string pjlCode = "";
            string pjlDisplay = "";
            string pjlOnline = "";
            int usbErrorCode = 0;
            string matchedUsbPath = "";

            foreach (string path in FindUsbPrintDevicePaths())
            {
                if (path.IndexOf("VID_04F9", StringComparison.OrdinalIgnoreCase) < 0 &&
                    path.IndexOf("Brother", StringComparison.OrdinalIgnoreCase) < 0)
                {
                    continue;
                }

                IntPtr handle = CreateFile(path, GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero);
                if (handle == new IntPtr(-1))
                {
                    handle = CreateFile(path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero);
                }
                if (handle == new IntPtr(-1))
                {
                    usbErrorCode = Marshal.GetLastWin32Error();
                    continue;
                }

                usbOpenOk = true;
                matchedUsbPath = path;
                try
                {
                    byte[] idBuf = new byte[1024];
                    uint ret = 0;
                    if (DeviceIoControl(handle, IOCTL_USBPRINT_GET_1284_ID, IntPtr.Zero, 0, idBuf, (uint)idBuf.Length, out ret, IntPtr.Zero) && ret > 2)
                    {
                        ieee1284Id = Encoding.ASCII.GetString(idBuf, 2, (int)ret - 2).TrimEnd('\0');
                    }

                    byte[] lptBuf = new byte[4];
                    if (DeviceIoControl(handle, IOCTL_USBPRINT_GET_LPT_STATUS, IntPtr.Zero, 0, lptBuf, 4, out ret, IntPtr.Zero) && ret >= 1)
                    {
                        lptOk = true;
                        lptByte = lptBuf[0];
                        lptPaperEmpty = (lptByte & 0x20) != 0;
                        lptSelect = (lptByte & 0x10) != 0;
                        lptNotError = (lptByte & 0x08) != 0;
                    }
                    else
                    {
                        usbErrorCode = Marshal.GetLastWin32Error();
                    }
                }
                finally
                {
                    CloseHandle(handle);
                }

                if (lptOk || !string.IsNullOrEmpty(ieee1284Id)) break;
            }

            // 3. Query Windows Print Spooler (System.Printing + Win32_Printer + Win32_PrintJob)
            string matchedPrinter = "";
            string portName = "";
            string driverName = "";
            bool spoolerFound = false;
            bool isOffline = false;
            bool isOutOfPaper = false;
            bool isPaperJammed = false;
            bool isTonerLow = false;
            bool isDoorOpened = false;
            bool isInError = false;
            bool isPaused = false;
            bool isBusy = false;
            bool isPrinting = false;
            bool hasPaperProblem = false;
            bool needUserIntervention = false;
            int numberOfJobs = 0;
            string queueStatus = "";
            int wmiPrinterState = 0;
            int wmiDetectedErrorState = 0;
            int wmiExtendedErrorState = 0;
            bool wmiWorkOffline = false;
            var availablePrinters = new List<string>();
            var activeJobsJson = new List<string>();

            try
            {
                using (var server = new LocalPrintServer())
                {
                    foreach (PrintQueue pq in server.GetPrintQueues())
                    {
                        try
                        {
                            string name = pq.Name ?? "";
                            if (name.IndexOf("PDF", StringComparison.OrdinalIgnoreCase) < 0 &&
                                name.IndexOf("OneNote", StringComparison.OrdinalIgnoreCase) < 0 &&
                                name.IndexOf("Fax", StringComparison.OrdinalIgnoreCase) < 0 &&
                                name.IndexOf("XPS", StringComparison.OrdinalIgnoreCase) < 0 &&
                                name.IndexOf("PaperPort", StringComparison.OrdinalIgnoreCase) < 0)
                            {
                                availablePrinters.Add(name);
                            }

                            if (!spoolerFound && (
                                name.IndexOf(targetHint, StringComparison.OrdinalIgnoreCase) >= 0 ||
                                name.IndexOf("Brother", StringComparison.OrdinalIgnoreCase) >= 0))
                            {
                                pq.Refresh();
                                spoolerFound = true;
                                matchedPrinter = name;
                                portName = pq.QueuePort != null ? pq.QueuePort.Name : "";
                                driverName = pq.QueueDriver != null ? pq.QueueDriver.Name : "";
                                isOffline = pq.IsOffline;
                                isOutOfPaper = pq.IsOutOfPaper;
                                isPaperJammed = pq.IsPaperJammed;
                                isTonerLow = pq.IsTonerLow;
                                isDoorOpened = pq.IsDoorOpened;
                                isInError = pq.IsInError;
                                isPaused = pq.IsPaused;
                                isBusy = pq.IsBusy;
                                isPrinting = pq.IsPrinting;
                                hasPaperProblem = pq.HasPaperProblem;
                                needUserIntervention = pq.NeedUserIntervention;
                                numberOfJobs = pq.NumberOfJobs;
                                queueStatus = pq.QueueStatus.ToString();
                            }
                        }
                        catch { }
                        finally { pq.Dispose(); }
                    }
                }
            }
            catch { }

            try
            {
                using (var searcher = new ManagementObjectSearcher("SELECT Name, PrinterState, DetectedErrorState, ExtendedDetectedErrorState, WorkOffline, PortName, DriverName FROM Win32_Printer"))
                {
                    foreach (ManagementObject obj in searcher.Get())
                    {
                        string name = (obj["Name"] ?? "").ToString();
                        if (string.IsNullOrEmpty(matchedPrinter) &&
                            (name.IndexOf(targetHint, StringComparison.OrdinalIgnoreCase) >= 0 ||
                             name.IndexOf("Brother", StringComparison.OrdinalIgnoreCase) >= 0))
                        {
                            matchedPrinter = name;
                            spoolerFound = true;
                        }
                        if (string.Equals(name, matchedPrinter, StringComparison.OrdinalIgnoreCase))
                        {
                            try { wmiPrinterState = Convert.ToInt32(obj["PrinterState"] ?? 0); } catch { }
                            try { wmiDetectedErrorState = Convert.ToInt32(obj["DetectedErrorState"] ?? 0); } catch { }
                            try { wmiExtendedErrorState = Convert.ToInt32(obj["ExtendedDetectedErrorState"] ?? 0); } catch { }
                            try { wmiWorkOffline = Convert.ToBoolean(obj["WorkOffline"] ?? false); } catch { }
                            if (string.IsNullOrEmpty(portName)) portName = (obj["PortName"] ?? "").ToString();
                            if (string.IsNullOrEmpty(driverName)) driverName = (obj["DriverName"] ?? "").ToString();
                            break;
                        }
                    }
                }
            }
            catch { }

            try
            {
                using (var searcher = new ManagementObjectSearcher("SELECT Name, JobId, Document, JobStatus, Status, StatusMask, PagesPrinted, TotalPages FROM Win32_PrintJob"))
                {
                    foreach (ManagementObject obj in searcher.Get())
                    {
                        string fullName = (obj["Name"] ?? "").ToString();
                        string jobPrinter = fullName.Split(',')[0].Trim();
                        if (!string.IsNullOrEmpty(matchedPrinter) &&
                            !string.Equals(jobPrinter, matchedPrinter, StringComparison.OrdinalIgnoreCase))
                        {
                            continue;
                        }
                        int jobId = 0;
                        int mask = 0;
                        int pagesPrinted = 0;
                        int totalPages = 0;
                        try { jobId = Convert.ToInt32(obj["JobId"] ?? 0); } catch { }
                        try { mask = Convert.ToInt32(obj["StatusMask"] ?? 0); } catch { }
                        try { pagesPrinted = Convert.ToInt32(obj["PagesPrinted"] ?? 0); } catch { }
                        try { totalPages = Convert.ToInt32(obj["TotalPages"] ?? 0); } catch { }
                        string jobStatus = (obj["JobStatus"] ?? "").ToString();
                        string status = (obj["Status"] ?? "").ToString();
                        string doc = (obj["Document"] ?? "").ToString();

                        activeJobsJson.Add(string.Format(
                            "{{\"jobId\":{0},\"document\":{1},\"jobStatus\":{2},\"status\":{3},\"statusMask\":{4},\"pagesPrinted\":{5},\"totalPages\":{6}}}",
                            jobId, EscapeJson(doc), EscapeJson(jobStatus), EscapeJson(status), mask, pagesPrinted, totalPages));
                    }
                }
            }
            catch { }

            // 4. Query PJL INFO STATUS over USBPRINT when spooler queue is idle (reads live LCD DISPLAY & CODE)
            if (usbOpenOk && !string.IsNullOrEmpty(matchedUsbPath) && numberOfJobs == 0 && !isPrinting)
            {
                IntPtr pjlHandle = CreateFile(matchedUsbPath, GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero);
                if (pjlHandle != new IntPtr(-1))
                {
                    try
                    {
                        byte[] cmd = Encoding.ASCII.GetBytes("\x1B%-12345X@PJL\r\n@PJL INFO STATUS\r\n\x1B%-12345X\r\n");
                        uint written = 0;
                        if (WriteFile(pjlHandle, cmd, (uint)cmd.Length, out written, IntPtr.Zero))
                        {
                            for (int attempt = 0; attempt < 4; attempt++)
                            {
                                Thread.Sleep(150);
                                byte[] rbuf = new byte[2048];
                                uint read = 0;
                                if (ReadFile(pjlHandle, rbuf, (uint)rbuf.Length, out read, IntPtr.Zero) && read > 0)
                                {
                                    string resp = Encoding.ASCII.GetString(rbuf, 0, (int)read);
                                    foreach (string rawLine in resp.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries))
                                    {
                                        string line = rawLine.Trim();
                                        if (line.StartsWith("CODE=", StringComparison.OrdinalIgnoreCase))
                                            pjlCode = line.Substring(5).Trim();
                                        else if (line.StartsWith("DISPLAY=", StringComparison.OrdinalIgnoreCase))
                                            pjlDisplay = line.Substring(8).Trim().Trim('"');
                                        else if (line.StartsWith("ONLINE=", StringComparison.OrdinalIgnoreCase))
                                            pjlOnline = line.Substring(7).Trim();
                                    }
                                    if (!string.IsNullOrEmpty(pjlDisplay) || !string.IsNullOrEmpty(pjlCode)) break;
                                }
                            }
                        }
                    }
                    catch { }
                    finally
                    {
                        CloseHandle(pjlHandle);
                    }
                }
            }

            var outJson = new StringBuilder();
            outJson.Append("{");
            outJson.AppendFormat("\"matchedPrinter\":{0},", EscapeJson(matchedPrinter));
            outJson.AppendFormat("\"portName\":{0},", EscapeJson(portName));
            outJson.AppendFormat("\"driverName\":{0},", EscapeJson(driverName));
            outJson.AppendFormat("\"pnpPresent\":{0},", pnpPresent ? "true" : "false");
            outJson.AppendFormat("\"pnpOk\":{0},", pnpOk ? "true" : "false");
            outJson.AppendFormat("\"pnpName\":{0},", EscapeJson(pnpName));
            outJson.AppendFormat("\"pnpStatus\":{0},", EscapeJson(pnpStatus));
            outJson.AppendFormat("\"usbOpenOk\":{0},", usbOpenOk ? "true" : "false");
            outJson.AppendFormat("\"usbErrorCode\":{0},", usbErrorCode);
            outJson.AppendFormat("\"lptOk\":{0},", lptOk ? "true" : "false");
            outJson.AppendFormat("\"lptByte\":{0},", lptByte);
            outJson.AppendFormat("\"lptPaperEmpty\":{0},", lptPaperEmpty ? "true" : "false");
            outJson.AppendFormat("\"lptSelect\":{0},", lptSelect ? "true" : "false");
            outJson.AppendFormat("\"lptNotError\":{0},", lptNotError ? "true" : "false");
            outJson.AppendFormat("\"ieee1284Id\":{0},", EscapeJson(ieee1284Id));
            outJson.AppendFormat("\"pjlCode\":{0},", EscapeJson(pjlCode));
            outJson.AppendFormat("\"pjlDisplay\":{0},", EscapeJson(pjlDisplay));
            outJson.AppendFormat("\"pjlOnline\":{0},", EscapeJson(pjlOnline));
            outJson.AppendFormat("\"spoolerFound\":{0},", spoolerFound ? "true" : "false");
            outJson.AppendFormat("\"isOffline\":{0},", isOffline ? "true" : "false");
            outJson.AppendFormat("\"isOutOfPaper\":{0},", isOutOfPaper ? "true" : "false");
            outJson.AppendFormat("\"isPaperJammed\":{0},", isPaperJammed ? "true" : "false");
            outJson.AppendFormat("\"isTonerLow\":{0},", isTonerLow ? "true" : "false");
            outJson.AppendFormat("\"isDoorOpened\":{0},", isDoorOpened ? "true" : "false");
            outJson.AppendFormat("\"isInError\":{0},", isInError ? "true" : "false");
            outJson.AppendFormat("\"isPaused\":{0},", isPaused ? "true" : "false");
            outJson.AppendFormat("\"isBusy\":{0},", isBusy ? "true" : "false");
            outJson.AppendFormat("\"isPrinting\":{0},", isPrinting ? "true" : "false");
            outJson.AppendFormat("\"hasPaperProblem\":{0},", hasPaperProblem ? "true" : "false");
            outJson.AppendFormat("\"needUserIntervention\":{0},", needUserIntervention ? "true" : "false");
            outJson.AppendFormat("\"numberOfJobs\":{0},", numberOfJobs);
            outJson.AppendFormat("\"queueStatus\":{0},", EscapeJson(queueStatus));
            outJson.AppendFormat("\"wmiPrinterState\":{0},", wmiPrinterState);
            outJson.AppendFormat("\"wmiDetectedErrorState\":{0},", wmiDetectedErrorState);
            outJson.AppendFormat("\"wmiExtendedErrorState\":{0},", wmiExtendedErrorState);
            outJson.AppendFormat("\"wmiWorkOffline\":{0},", wmiWorkOffline ? "true" : "false");
            outJson.Append("\"availablePrinters\":[");
            for (int i = 0; i < availablePrinters.Count; i++)
            {
                if (i > 0) outJson.Append(",");
                outJson.Append(EscapeJson(availablePrinters[i]));
            }
            outJson.Append("],");
            outJson.Append("\"jobs\":[");
            outJson.Append(string.Join(",", activeJobsJson));
            outJson.Append("]");
            outJson.Append("}");

            Console.WriteLine(outJson.ToString());
            return 0;
        }
    }
}

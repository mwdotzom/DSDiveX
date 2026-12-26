using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace DsdHelper;

internal sealed class WinEntry
{
    public IntPtr Hwnd;
    public int Pid;
    public string App = "";
    public string Title = "";
    public Native.RECT Rect;
    public bool Focused;
}

internal static class Win
{
    private static readonly Dictionary<int, string> NameCache = new();
    private static int _ppid = -1;
    private static int PidOf(IntPtr h) { Native.GetWindowThreadProcessId(h, out uint p); return (int)p; }

    public static int ParentPid()
    {
        if (_ppid > 0) return _ppid;
        try
        {
            var snap = Native.CreateToolhelp32Snapshot(0x2, 0);
            if (snap != IntPtr.Zero && snap != new IntPtr(-1))
            {
                var pe = new Native.PROCESSENTRY32W { dwSize = (uint)Marshal.SizeOf<Native.PROCESSENTRY32W>() };
                uint me = (uint)Environment.ProcessId;
                if (Native.Process32FirstW(snap, ref pe))
                {
                    do
                    {
                        if (pe.th32ProcessID == me) { _ppid = (int)pe.th32ParentProcessID; break; }
                    } while (Native.Process32NextW(snap, ref pe));
                }
                Native.CloseHandle(snap);
            }
        }
        catch { }
        if (_ppid <= 0) _ppid = Environment.ProcessId;
        return _ppid;
    }

    public static string ProcessName(int pid)
    {
        if (pid <= 0) return "";
        lock (NameCache)
        {
            if (NameCache.TryGetValue(pid, out var cached)) return cached;
        }
        string name = "";
        try
        {
            using var p = Process.GetProcessById(pid);
            try
            {
                var desc = p.MainModule?.FileVersionInfo?.FileDescription;
                if (!string.IsNullOrWhiteSpace(desc)) name = desc.Trim();
            }
            catch { }
            if (string.IsNullOrEmpty(name)) name = p.ProcessName;
        }
        catch { }
        lock (NameCache) NameCache[pid] = name;
        return name;
    }

    public static (int w, int h) ScreenSize() => (Math.Max(1, Native.GetSystemMetrics(0)), Math.Max(1, Native.GetSystemMetrics(1)));
    public static double ScaleFactor()
    {
        try { return Math.Max(1.0, Native.GetDpiForSystem() / 96.0); } catch { return 1.0; }
    }

    private static bool IsCloaked(IntPtr hwnd)
    {
        try { return Native.DwmGetWindowAttribute(hwnd, 14, out int cloaked, 4) == 0 && cloaked != 0; } catch { return false; }
    }

    public static List<WinEntry> Entries(int excludePid, HashSet<string> excludeOwners, int minW, int minH, bool includeMinimized = false)
    {
        var list = new List<WinEntry>();
        int fgPid = 0;
        var fg = Native.GetForegroundWindow();
        if (fg != IntPtr.Zero) fgPid = PidOf(fg);
        Native.EnumWindows((hwnd, _) =>
        {
            try
            {
                if (!Native.IsWindowVisible(hwnd)) return true;
                if (IsCloaked(hwnd)) return true;
                bool iconic = Native.IsIconic(hwnd);
                if (Native.GetWindow(hwnd, Native.GW_OWNER) != IntPtr.Zero) return true;
                long ex = Native.GetWindowLongPtr(hwnd, Native.GWL_EXSTYLE).ToInt64();
                if ((ex & Native.WS_EX_TOOLWINDOW) != 0) return true;
                if (!includeMinimized && iconic) return true;
                int len = Native.GetWindowTextLengthW(hwnd);
                if (len <= 0) return true;
                var cls = new StringBuilder(128);
                Native.GetClassNameW(hwnd, cls, cls.Capacity);
                string clsName = cls.ToString();
                if (clsName == "Progman" || clsName == "WorkerW" || clsName == "Shell_TrayWnd" || clsName == "Shell_SecondaryTrayWnd") return true;
                if (!Native.GetWindowRect(hwnd, out var r)) return true;
                if (!iconic && (r.Width < minW || r.Height < minH)) return true;
                Native.GetWindowThreadProcessId(hwnd, out uint pid);
                if ((int)pid == excludePid || pid == 0) return true;
                string app = ProcessName((int)pid);
                if (string.IsNullOrEmpty(app)) app = "pid " + pid;
                if (excludeOwners != null && excludeOwners.Contains(app)) return true;
                var sb = new StringBuilder(len + 2);
                Native.GetWindowTextW(hwnd, sb, sb.Capacity);
                list.Add(new WinEntry
                {
                    Hwnd = hwnd, Pid = (int)pid, App = app, Title = sb.ToString(), Rect = r,
                    Focused = (int)pid == fgPid && hwnd == fg,
                });
            }
            catch { }
            return true;
        }, IntPtr.Zero);
        return list;
    }

    public static bool Activate(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero) return false;
        if (Native.IsIconic(hwnd)) Native.ShowWindow(hwnd, Native.SW_RESTORE);
        var fg = Native.GetForegroundWindow();
        if (fg == hwnd) return true;
        uint fgThread = fg == IntPtr.Zero ? 0 : Native.GetWindowThreadProcessId(fg, out uint _);
        uint cur = Native.GetCurrentThreadId();
        bool attached = fgThread != 0 && fgThread != cur && Native.AttachThreadInput(cur, fgThread, true);
        bool ok = Native.SetForegroundWindow(hwnd);
        if (!ok)
        {
            Native.BringWindowToTop(hwnd);
            Native.SwitchToThisWindow(hwnd, true);
            ok = Native.GetForegroundWindow() == hwnd;
        }
        if (attached) Native.AttachThreadInput(cur, fgThread, false);
        for (int i = 0; i < 12 && Native.GetForegroundWindow() != hwnd; i++) Thread.Sleep(20);
        return Native.GetForegroundWindow() == hwnd;
    }

    private static string WindowTitle(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero) return "";
        try
        {
            int len = Native.GetWindowTextLengthW(hwnd);
            if (len <= 0) return "";
            var sb = new StringBuilder(len + 2);
            Native.GetWindowTextW(hwnd, sb, sb.Capacity);
            return Util.Short(sb.ToString(), 80);
        }
        catch { return ""; }
    }

    // Fast foreground snapshot: no window/process enumeration, just GetForegroundWindow
    // + the cached process name. Used by callers that used to poll quickstate (~160 ms)
    // after every win focus just to check which app is in front.
    public static Dictionary<string, object> Front()
    {
        var fg = Native.GetForegroundWindow();
        int fgPid = fg == IntPtr.Zero ? 0 : PidOf(fg);
        string name = ProcessName(fgPid);
        return new Dictionary<string, object>
        {
            ["ok"] = true,
            ["front"] = new Dictionary<string, object> { ["pid"] = fgPid, ["name"] = name, ["bundle"] = name },
            ["hwnd"] = fg.ToInt64(),
            ["title"] = WindowTitle(fg),
            ["ts_ms"] = J.NowMs(),
        };
    }

    public static Dictionary<string, object> QuickState()
    {
        var parent = ParentPid();
        var fg = Native.GetForegroundWindow();
        int fgPid = 0;
        if (fg != IntPtr.Zero) fgPid = PidOf(fg);
        var entries = Entries(parent, null, 60, 40);
        var winOwnerPids = new HashSet<int>();
        var windows = new List<object>();
        foreach (var e in entries)
        {
            winOwnerPids.Add(e.Pid);
            if (windows.Count < 40)
                windows.Add(new Dictionary<string, object> { ["id"] = e.Hwnd.ToInt64(), ["app"] = e.App, ["title"] = Util.Short(e.Title, 60), ["pid"] = e.Pid });
        }
        var running = RunningApps(parent, winOwnerPids, fgPid, 60);
        return new Dictionary<string, object>
        {
            ["ok"] = true,
            ["front"] = new Dictionary<string, object> { ["pid"] = fgPid, ["name"] = ProcessName(fgPid), ["bundle"] = ProcessName(fgPid) },
            ["running"] = running,
            ["windows"] = windows,
            ["ts_ms"] = J.NowMs(),
        };
    }

    public static List<object> RunningApps(int excludePid, HashSet<int> winOwnerPids, int fgPid, int limit)
    {
        var list = new List<object>();
        var seen = new HashSet<int>();
        foreach (var p in Process.GetProcesses())
        {
            try
            {
                int pid = p.Id;
                if (pid == excludePid || pid == Environment.ProcessId || pid == 4) continue;
                bool hasWin = winOwnerPids != null && winOwnerPids.Contains(pid);
                if (!hasWin && p.MainWindowHandle == IntPtr.Zero) continue;
                string name = ProcessName(pid);
                if (string.IsNullOrEmpty(name)) continue;
                string low = name.ToLowerInvariant();
                if (low.Contains("service") || low.Contains("helper") || low.Contains("agent") || low.Contains("windowmanager") || low.Contains("loginwindow")) continue;
                if (!seen.Add(pid)) continue;
                list.Add(new Dictionary<string, object>
                {
                    ["pid"] = pid, ["name"] = Util.Short(name, 30), ["bundle"] = Util.Short(name, 60),
                    ["dock"] = hasWin, ["menubar"] = false, ["active"] = pid == fgPid, ["hidden"] = false, ["hasWin"] = hasWin,
                });
                if (list.Count >= limit) break;
            }
            catch { }
            finally { try { p.Dispose(); } catch { } }
        }
        return list;
    }

    public static Dictionary<string, object> Info(System.Text.Json.JsonElement obj)
    {
        int excludePid = J.Int(obj, "exclude_pid", -1);
        var excludeOwners = new HashSet<string>();
        if (obj.TryGetProperty("exclude_owners", out var eo) && eo.ValueKind == System.Text.Json.JsonValueKind.Array)
            foreach (var o in eo.EnumerateArray()) if (o.ValueKind == System.Text.Json.JsonValueKind.String) excludeOwners.Add(o.GetString());
        var entries = Entries(excludePid, excludeOwners, 90, 90);
        var fg = Native.GetForegroundWindow();
        int fgPid = 0;
        if (fg != IntPtr.Zero) fgPid = PidOf(fg);
        string wantOwner = J.Str(obj, "owner_contains", "").ToLowerInvariant();
        WinEntry chosen = null;
        if (wantOwner.Length > 0) chosen = entries.Find(w => w.App.ToLowerInvariant().Contains(wantOwner));
        if (chosen == null) chosen = entries.Find(w => w.Pid == fgPid);
        if (chosen == null && entries.Count > 0) chosen = entries[0];
        var (sw, sh) = ScreenSize();
        var (cx, cy) = (0, 0);
        Native.GetCursorPos(out var cp); cx = cp.x; cy = cp.y;
        var caps = new List<string> { "capture", "input", "type", "key", "axtree", "axact", "windows", "apps", "quickstate", "perms", "sequence" };
        var outDict = new Dictionary<string, object>
        {
            ["ok"] = true,
            ["platform"] = "windows",
            ["capabilities"] = caps,
            ["scale_factor"] = ScaleFactor(),
            ["frontmost"] = new Dictionary<string, object> { ["pid"] = fgPid, ["name"] = ProcessName(fgPid), ["bundle"] = ProcessName(fgPid) },
            ["screens"] = new List<object> { new Dictionary<string, object> { ["x"] = 0, ["y"] = 0, ["w"] = sw, ["h"] = sh } },
            ["cursor"] = new Dictionary<string, object> { ["x"] = cx, ["y"] = cy },
            ["trusted"] = true,
            ["screen_recording"] = true,
        };
        outDict["window"] = chosen == null ? null : new Dictionary<string, object>
        {
            ["x"] = chosen.Rect.left, ["y"] = chosen.Rect.top, ["w"] = chosen.Rect.Width, ["h"] = chosen.Rect.Height,
            ["pid"] = chosen.Pid, ["owner"] = chosen.App, ["title"] = chosen.Title,
            ["number"] = chosen.Hwnd.ToInt64(), ["alpha"] = 1.0, ["front"] = chosen.Pid == fgPid,
        };
        return outDict;
    }

    public static Dictionary<string, object> SysInfo()
    {
        var parent = ParentPid();
        var fg = Native.GetForegroundWindow();
        int fgPid = 0;
        if (fg != IntPtr.Zero) fgPid = PidOf(fg);
        var (sw, sh) = ScreenSize();
        var entries = Entries(parent, null, 60, 40);
        var winOwnerPids = new HashSet<int>();
        var windows = new List<object>();
        foreach (var e in entries)
        {
            winOwnerPids.Add(e.Pid);
            if (windows.Count < 14)
                windows.Add(new Dictionary<string, object>
                {
                    ["id"] = e.Hwnd.ToInt64(), ["app"] = e.App, ["title"] = Util.Short(e.Title, 60),
                    ["x"] = (int)Math.Round(e.Rect.left / (double)sw * 1000), ["y"] = (int)Math.Round(e.Rect.top / (double)sh * 1000),
                    ["w"] = (int)Math.Round(e.Rect.Width / (double)sw * 1000), ["h"] = (int)Math.Round(e.Rect.Height / (double)sh * 1000),
                    ["focused"] = e.Pid == fgPid && e.Hwnd == fg,
                });
        }
        var running = RunningApps(parent, winOwnerPids, fgPid, 20);
        var installed = new List<object>();
        foreach (var a in Apps.Installed())
            installed.Add(new Dictionary<string, object> { ["name"] = a.Name, ["bundle"] = a.Bundle });
        string frontName = ProcessName(fgPid);
        return new Dictionary<string, object>
        {
            ["ok"] = true,
            ["front"] = new Dictionary<string, object> { ["pid"] = fgPid, ["name"] = frontName, ["bundle"] = frontName },
            ["installed"] = installed,
            ["running"] = running,
            ["windows"] = windows,
        };
    }

    public static Dictionary<string, object> DoWin(System.Text.Json.JsonElement obj)
    {
        string action = J.Str(obj, "action", "list").ToLowerInvariant();
        var parent = ParentPid();
        var entries = Entries(parent, null, 80, 60);
        var (sw, sh) = ScreenSize();
        if (action == "list")
        {
            var list = new List<object>();
            foreach (var e in entries)
            {
                if (list.Count >= 30) break;
                list.Add(new Dictionary<string, object>
                {
                    ["id"] = e.Hwnd.ToInt64(), ["app"] = e.App, ["title"] = Util.Short(e.Title, 50),
                    ["x"] = (int)Math.Round(e.Rect.left / (double)sw * 1000), ["y"] = (int)Math.Round(e.Rect.top / (double)sh * 1000),
                    ["w"] = (int)Math.Round(e.Rect.Width / (double)sw * 1000), ["h"] = (int)Math.Round(e.Rect.Height / (double)sh * 1000),
                });
            }
            return new Dictionary<string, object> { ["ok"] = true, ["windows"] = list };
        }
        WinEntry Target(List<WinEntry> list)
        {
            long wid = (long)J.Num(obj, "wid", 0);
            if (wid > 0) { var byId = list.Find(w => w.Hwnd.ToInt64() == wid); if (byId != null) return byId; }
            string appName = J.CleanQuery(J.Str(obj, "app", ""));
            if (appName.Length > 0)
            {
                var ql = appName.ToLowerInvariant();
                return list.Find(w => w.App.ToLowerInvariant().Contains(ql) || w.Title.ToLowerInvariant().Contains(ql));
            }
            return null;
        }
        if (action == "restore")
        {
            var all = Entries(parent, null, 80, 60, includeMinimized: true);
            int restored = 0;
            long wid = (long)J.Num(obj, "wid", 0);
            string appName = J.CleanQuery(J.Str(obj, "app", ""));
            var targets = new List<WinEntry>();
            if (wid > 0) { var t = all.Find(w => w.Hwnd.ToInt64() == wid); if (t != null) targets.Add(t); }
            else if (appName.Length > 0)
            {
                var ql = appName.ToLowerInvariant();
                foreach (var w in all) if (w.App.ToLowerInvariant().Contains(ql) || w.Title.ToLowerInvariant().Contains(ql)) targets.Add(w);
            }
            if (targets.Count == 0) return Util.Err("window_or_app_not_found");
            foreach (var t in targets)
            {
                if (Native.IsIconic(t.Hwnd) || Native.IsWindowVisible(t.Hwnd))
                {
                    if (Native.IsIconic(t.Hwnd)) { Native.ShowWindow(t.Hwnd, Native.SW_RESTORE); restored++; }
                }
            }
            Activate(targets[0].Hwnd);
            Thread.Sleep(200);
            return new Dictionary<string, object> { ["ok"] = true, ["restored"] = restored };
        }
        var target = Target(entries);
        if (target == null) return Util.Err("window_not_found", "hint", "先 win list 查看窗口 id");
        long widOut = target.Hwnd.ToInt64();
        Dictionary<string, object> Actual()
        {
            Native.GetWindowRect(target.Hwnd, out var r);
            return new Dictionary<string, object>
            {
                ["x"] = (int)Math.Round(r.left / (double)sw * 1000), ["y"] = (int)Math.Round(r.top / (double)sh * 1000),
                ["w"] = (int)Math.Round(r.Width / (double)sw * 1000), ["h"] = (int)Math.Round(r.Height / (double)sh * 1000),
            };
        }
        switch (action)
        {
            case "focus":
            case "activate":
                {
                    bool active = Activate(target.Hwnd);
                    return new Dictionary<string, object>
                    {
                        ["ok"] = true, ["wid"] = widOut, ["active"] = active,
                        ["front"] = Front()["front"],
                    };
                }
            case "move":
                {
                    int nx = J.Int(obj, "x", 0), ny = J.Int(obj, "y", 0);
                    int px = (int)Math.Round(Math.Max(0, Math.Min(1000, nx)) / 1000.0 * sw);
                    int py = (int)Math.Round(Math.Max(0, Math.Min(1000, ny)) / 1000.0 * sh);
                    Native.GetWindowRect(target.Hwnd, out var r);
                    bool ok = Native.SetWindowPos(target.Hwnd, IntPtr.Zero, px, py, 0, 0, Native.SWP_NOSIZE | Native.SWP_NOZORDER | Native.SWP_NOACTIVATE);
                    Thread.Sleep(120);
                    var res = new Dictionary<string, object> { ["ok"] = ok, ["wid"] = widOut, ["actual"] = Actual() };
                    if (!ok) res["error"] = "win_error";
                    return res;
                }
            case "resize":
                {
                    int nw = J.Int(obj, "w", 0), nh = J.Int(obj, "h", 0);
                    int pw = (int)Math.Round(Math.Max(50, Math.Min(1000, nw)) / 1000.0 * sw);
                    int ph = (int)Math.Round(Math.Max(50, Math.Min(1000, nh)) / 1000.0 * sh);
                    Native.GetWindowRect(target.Hwnd, out var r);
                    bool ok = Native.SetWindowPos(target.Hwnd, IntPtr.Zero, 0, 0, pw, ph, Native.SWP_NOMOVE | Native.SWP_NOZORDER | Native.SWP_NOACTIVATE);
                    Thread.Sleep(120);
                    var res = new Dictionary<string, object> { ["ok"] = ok, ["wid"] = widOut, ["actual"] = Actual() };
                    if (!ok) res["error"] = "win_error";
                    return res;
                }
            case "minimize":
                {
                    bool ok = Native.ShowWindow(target.Hwnd, (int)Native.SW_MINIMIZE);
                    Thread.Sleep(150);
                    return new Dictionary<string, object> { ["ok"] = ok, ["wid"] = widOut };
                }
            case "close":
                {
                    bool ok = Native.PostMessageW(target.Hwnd, 0x0010 /*WM_CLOSE*/, IntPtr.Zero, IntPtr.Zero);
                    Thread.Sleep(200);
                    return new Dictionary<string, object> { ["ok"] = ok, ["wid"] = widOut, ["method"] = "wm_close" };
                }
            case "fill":
            case "maximize":
                {
                    if (Native.IsIconic(target.Hwnd)) Native.ShowWindow(target.Hwnd, Native.SW_RESTORE);
                    var mon = Native.MonitorFromWindow(target.Hwnd, 2 /*MONITOR_DEFAULTTONEAREST*/);
                    var mi = new Native.MONITORINFO { cbSize = Marshal.SizeOf<Native.MONITORINFO>() };
                    Native.GetMonitorInfo(mon, ref mi);
                    bool ok = Native.SetWindowPos(target.Hwnd, IntPtr.Zero, mi.rcWork.left, mi.rcWork.top, mi.rcWork.Width, mi.rcWork.Height, Native.SWP_NOZORDER | Native.SWP_SHOWWINDOW);
                    Thread.Sleep(150);
                    var res = new Dictionary<string, object> { ["ok"] = ok, ["wid"] = widOut, ["actual"] = Actual() };
                    if (!ok) res["error"] = "win_error";
                    return res;
                }
            case "tile":
                return Util.Err("unsupported", "action", "tile");
            default:
                return Util.Err("unknown_action");
        }
    }
}

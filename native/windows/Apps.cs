using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text.Json;
using System.Threading;

namespace DsdHelper;

internal sealed class AppEntry
{
    public string Name = "";
    public string Alias = "";
    public string Bundle = "";
    public string Launch = "";
    public string AppId = "";
}

internal static class Apps
{
    private static List<AppEntry> _cache;

    private static readonly string[] Builtins = new[]
    {
        "文件资源管理器|explorer.exe", "记事本|notepad.exe", "计算器|calc.exe", "命令提示符|cmd.exe",
        "画图|mspaint.exe", "任务管理器|taskmgr.exe", "控制面板|control.exe", "设置|ms-settings:",
    };

    private static void AddUnique(List<AppEntry> list, HashSet<string> seen, AppEntry e)
    {
        var key = (e.Name ?? "").Trim().ToLowerInvariant();
        if (key.Length == 0 || seen.Contains(key)) return;
        seen.Add(key);
        list.Add(e);
    }

    public static List<AppEntry> Installed()
    {
        if (_cache != null) return _cache;
        var list = new List<AppEntry>();
        var seen = new HashSet<string>();

        // 1) Start Menu shortcuts (classic Win32 apps)
        foreach (var dir in new[]
        {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonStartMenu), "Programs"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.StartMenu), "Programs"),
        })
        {
            try
            {
                if (!Directory.Exists(dir)) continue;
                foreach (var f in Directory.EnumerateFiles(dir, "*.lnk", SearchOption.AllDirectories))
                {
                    var name = Path.GetFileNameWithoutExtension(f);
                    var low = name.ToLowerInvariant();
                    if (low.Contains("uninstall") || low.Contains("卸载") || low.Contains("readme") || low.Contains("help") || low.Contains("帮助") || low.Contains("网站") || low.Contains("website")) continue;
                    AddUnique(list, seen, new AppEntry { Name = name, Alias = name, Bundle = name, Launch = f });
                }
            }
            catch { }
        }

        // 2) AppsFolder entries via Get-StartApps (covers packaged/UWP apps and remaining classic entries)
        try
        {
            var psi = new ProcessStartInfo("powershell.exe", "-NoProfile -NonInteractive -Command \"[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-StartApps | ConvertTo-Json -Compress\"")
            {
                UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true,
                StandardOutputEncoding = System.Text.Encoding.UTF8,
            };
            using var p = Process.Start(psi);
            string raw = p.StandardOutput.ReadToEnd();
            if (!p.WaitForExit(5000)) { try { p.Kill(); } catch { } }
            raw = raw.Trim();
            if (raw.StartsWith("["))
            {
                using var doc = JsonDocument.Parse(raw);
                foreach (var el in doc.RootElement.EnumerateArray())
                {
                    var name = J.Str(el, "Name", "");
                    var appId = J.Str(el, "AppID", "");
                    if (name.Length == 0 || appId.Length == 0) continue;
                    AddUnique(list, seen, new AppEntry { Name = name, Alias = name, Bundle = name, Launch = "shell:AppsFolder\\" + appId, AppId = appId });
                }
            }
            else if (raw.StartsWith("{"))
            {
                using var doc = JsonDocument.Parse(raw);
                var name = J.Str(doc.RootElement, "Name", "");
                var appId = J.Str(doc.RootElement, "AppID", "");
                if (name.Length > 0 && appId.Length > 0)
                    AddUnique(list, seen, new AppEntry { Name = name, Alias = name, Bundle = name, Launch = "shell:AppsFolder\\" + appId, AppId = appId });
            }
        }
        catch { }

        // 3) Built-in tools always available even on minimal Start Menus
        foreach (var b in Builtins)
        {
            var parts = b.Split('|');
            AddUnique(list, seen, new AppEntry { Name = parts[0], Alias = parts[0], Bundle = parts[1], Launch = parts[1] });
        }

        list.Sort((a, b) => string.Compare(a.Name, b.Name, StringComparison.CurrentCultureIgnoreCase));
        _cache = list;
        return list;
    }

    private static bool LaunchEntry(AppEntry a)
    {
        var psi = a.Launch.StartsWith("shell:AppsFolder\\")
            ? new ProcessStartInfo("explorer.exe", a.Launch) { UseShellExecute = true }
            : new ProcessStartInfo(a.Launch) { UseShellExecute = true };
        try { Process.Start(psi); return true; } catch { return false; }
    }

    private static Process FindRunning(string query)
    {
        var q = J.CleanQuery(query ?? "").ToLowerInvariant();
        if (q.Length == 0) return null;
        foreach (var p in Process.GetProcesses())
        {
            try
            {
                if (p.Id == Environment.ProcessId || p.Id == Win.ParentPid()) continue;
                string name = Win.ProcessName(p.Id);
                string pn = p.ProcessName;
                bool match = (!string.IsNullOrEmpty(name) && (name.ToLowerInvariant() == q || name.ToLowerInvariant().Contains(q)))
                    || pn.ToLowerInvariant() == q || pn.ToLowerInvariant().Contains(q);
                if (!match) continue;
                if (p.MainWindowHandle != IntPtr.Zero || name.Length > 0) return p;
            }
            catch { }
        }
        return null;
    }

    private static IntPtr FindWindowForPid(int pid)
    {
        var entries = Win.Entries(Win.ParentPid(), null, 40, 30);
        var hit = entries.Find(e => e.Pid == pid);
        if (hit != null) return hit.Hwnd;
        try
        {
            using var p = Process.GetProcessById(pid);
            return p.MainWindowHandle;
        }
        catch { return IntPtr.Zero; }
    }

    public static Dictionary<string, object> OpenApp(string rawName)
    {
        var q = J.CleanQuery(rawName ?? "");
        if (q.Length == 0) return Util.Err("app_not_found", "name", rawName ?? "");
        // already running?
        var run = FindRunning(q);
        if (run != null)
        {
            int pid = run.Id;
            string name = Win.ProcessName(pid);
            try { run.Dispose(); } catch { }
            var hwnd = FindWindowForPid(pid);
            bool active = Win.Activate(hwnd);
            return new Dictionary<string, object> { ["ok"] = true, ["pid"] = pid, ["name"] = name, ["bundle"] = name, ["active"] = active };
        }
        var ql = q.ToLowerInvariant();
        var installed = Installed();
        var hit = installed.Find(a => a.Name.ToLowerInvariant() == ql || a.Alias.ToLowerInvariant() == ql)
            ?? installed.Find(a => a.Name.ToLowerInvariant().Contains(ql) || a.Alias.ToLowerInvariant().Contains(ql));
        if (hit == null) return Util.Err("app_not_found", "name", q);
        var before = new HashSet<int>();
        foreach (var p in Process.GetProcesses()) { try { before.Add(p.Id); } catch { } }
        var t0 = J.NowMs();
        if (!LaunchEntry(hit) && !hit.Launch.StartsWith("shell:AppsFolder\\"))
            return Util.Err("launch_failed", "name", hit.Name);
        int foundPid = 0;
        IntPtr foundHwnd = IntPtr.Zero;
        string foundName = hit.Name;
        while (J.NowMs() - t0 < 4000)
        {
            // match by window title/name first
            foreach (var e in Win.Entries(Win.ParentPid(), null, 40, 30))
            {
                bool nameMatch = e.App.ToLowerInvariant().Contains(ql) || hit.Name.ToLowerInvariant().Contains(e.App.ToLowerInvariant()) || e.Title.ToLowerInvariant().Contains(ql);
                bool newPid = !before.Contains(e.Pid);
                if (nameMatch || newPid) { foundPid = e.Pid; foundHwnd = e.Hwnd; foundName = string.IsNullOrEmpty(e.App) ? hit.Name : e.App; break; }
            }
            if (foundPid > 0) break;
            Thread.Sleep(80);
        }
        if (foundPid <= 0)
            return new Dictionary<string, object> { ["ok"] = false, ["error"] = "launch_timeout", ["name"] = hit.Name };
        bool act = Win.Activate(foundHwnd);
        return new Dictionary<string, object> { ["ok"] = true, ["pid"] = foundPid, ["name"] = foundName, ["bundle"] = foundName, ["active"] = act };
    }

    public static Dictionary<string, object> Dock(JsonElement obj)
    {
        string action = J.Str(obj, "action", "list").ToLowerInvariant();
        var parent = Win.ParentPid();
        var fg = Native.GetForegroundWindow();
        int fgPid = 0;
        if (fg != IntPtr.Zero) { Native.GetWindowThreadProcessId(fg, out uint fgU); fgPid = (int)fgU; }
        if (action == "list")
        {
            var entries = Win.Entries(parent, null, 40, 30);
            var pids = new HashSet<int>();
            foreach (var e in entries) pids.Add(e.Pid);
            var apps = Win.RunningApps(parent, pids, fgPid, 60);
            return new Dictionary<string, object> { ["ok"] = true, ["apps"] = apps };
        }
        string name = J.Str(obj, "name", "");
        var proc = FindRunning(name);
        if (proc == null) return Util.Err("app_not_running");
        string appName = Win.ProcessName(proc.Id);
        if (appName.Length == 0) appName = proc.ProcessName;
        if (action == "quit")
        {
            int pid = proc.Id;
            IntPtr hwnd = proc.MainWindowHandle;
            if (hwnd == IntPtr.Zero) hwnd = FindWindowForPid(pid);
            bool ok = false;
            try { ok = hwnd != IntPtr.Zero ? proc.CloseMainWindow() : false; } catch { }
            if (!ok && hwnd != IntPtr.Zero) ok = Native.PostMessageW(hwnd, 0x0010, IntPtr.Zero, IntPtr.Zero);
            long t0 = J.NowMs();
            bool exited = false;
            while (J.NowMs() - t0 < 1200)
            {
                try { if (proc.HasExited) { exited = true; break; } } catch { exited = true; break; }
                Thread.Sleep(30);
            }
            bool forced = false;
            if (!exited)
            {
                try { proc.Kill(true); forced = true; Thread.Sleep(120); } catch { }
                try { exited = proc.HasExited; } catch { exited = true; }
            }
            try { proc.Dispose(); } catch { }
            return new Dictionary<string, object> { ["ok"] = ok || exited, ["name"] = appName, ["terminated"] = exited, ["forced"] = forced };
        }
        int pid2 = proc.Id;
        try { proc.Dispose(); } catch { }
        var hwnd2 = FindWindowForPid(pid2);
        bool active = Win.Activate(hwnd2);
        return new Dictionary<string, object> { ["ok"] = true, ["name"] = appName, ["activated"] = active, ["pid"] = pid2 };
    }
}

using System;
using System.Collections.Generic;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace DsdHelper;

internal static class Program
{
    private static readonly object OutLock = new();

    public static void Emit(Dictionary<string, object> d)
    {
        lock (OutLock)
        {
            Console.Out.WriteLine(JsonSerializer.Serialize(d));
            Console.Out.Flush();
        }
    }
    public static void EmitEvent(Dictionary<string, object> d) => Emit(d);

    private static readonly (string name, bool available, string inject, string observe)[] ToolCatalog =
    {
        ("capture", true, "", "screenshot with ruler + cursor marker (WGC)"),
        ("click", true, "SendInput absolute move + button", ""),
        ("drag", true, "SendInput move/drag", ""),
        ("scroll", true, "SendInput wheel", "wheel via SendInput"),
        ("type", true, "clipboard paste with restore", ""),
        ("key", true, "SendInput key combos (cmd/primary -> Control)", ""),
        ("win", true, "focus/move/resize/minimize/restore/close/fill/maximize", "win list"),
        ("open_app", true, "Start Menu shortcut / shell:AppsFolder launch", ""),
        ("dock", true, "activate/quit running apps", "dock list"),
        ("info", true, "", "frontmost/window/cursor/screens/scale/capabilities"),
        ("sysinfo", true, "", "installed/running/windows snapshot"),
        ("quickstate", true, "", "lightweight front/running/windows snapshot"),
        ("front", true, "", "fast foreground process/title snapshot (no enumeration)"),
        ("status", true, "", "watcher sequence counters"),
        ("sequence", true, "ordered helper steps in one request (focus/click/wait/capture)", ""),
        ("perms", true, "", "screen/mic/elevation status"),
        ("axtree", true, "", "foreground control tree via UI Automation"),
        ("axact", true, "Invoke/Toggle/SelectionItem/ExpandCollapse/LegacyIAccessible, ValuePattern.SetValue, SetFocus", ""),
        ("spotlight", false, "", "not in first edition (deferred)"),
        ("control_center", false, "", "not in first edition (deferred)"),
    };

    private static Dictionary<string, object> CapabilitiesProbe()
    {
        var caps = new List<string> { "capture", "input", "type", "key", "axtree", "axact", "windows", "apps", "quickstate", "front", "perms", "sequence" };
        var tools = new List<object>();
        foreach (var t in ToolCatalog)
            tools.Add(new Dictionary<string, object> { ["name"] = t.name, ["available"] = t.available, ["inject"] = t.inject, ["observe"] = t.observe });
        return new Dictionary<string, object>
        {
            ["ok"] = true, ["platform"] = "windows", ["version"] = 1, ["capabilities"] = caps, ["tools"] = tools,
            ["methods"] = new Dictionary<string, object>
            {
                ["capture"] = "wgc", ["type"] = "clipboard_paste_restore", ["cursor_marker"] = "ring_crosshair",
                ["key_primary_modifier"] = "control", ["wait_receipts"] = "frame_diff_plus_winevent",
            },
        };
    }

    private static bool IsAdmin()
    {
        try
        {
            using var id = System.Security.Principal.WindowsIdentity.GetCurrent();
            var pr = new System.Security.Principal.WindowsPrincipal(id);
            return pr.IsInRole(System.Security.Principal.WindowsBuiltInRole.Administrator);
        }
        catch { return false; }
    }

    private static Dictionary<string, object> PermStatus() => new()
    {
        ["ok"] = true, ["ax"] = false, ["screen"] = true, ["listen"] = false, ["mic"] = true,
        ["elevated"] = IsAdmin(), ["platform"] = "windows",
    };

    private static readonly HashSet<string> SequenceStepCmds = new(StringComparer.Ordinal)
    {
        "click", "drag", "scroll", "type", "key", "win", "open_app", "dock", "info", "sysinfo",
        "quickstate", "front", "status", "perms", "capture", "axtree", "axact", "activate", "affinity", "sleep",
    };

    private static int SleepMs(JsonElement step)
    {
        double ms = 0;
        if (step.TryGetProperty("ms", out _)) ms = J.Num(step, "ms", 0);
        else if (step.TryGetProperty("sleep_ms", out _)) ms = J.Num(step, "sleep_ms", 0);
        else if (step.TryGetProperty("duration_ms", out _)) ms = J.Num(step, "duration_ms", 0);
        return (int)Math.Round(Math.Max(0, Math.Min(10000, ms)));
    }

    private static Dictionary<string, object> Sequence(JsonElement obj)
    {
        long tSeq = Environment.TickCount64;
        bool continueOnError = J.Bool(obj, "continue_on_error", false);
        if (!obj.TryGetProperty("steps", out var stepsEl) || stepsEl.ValueKind != JsonValueKind.Array)
            return new Dictionary<string, object> { ["ok"] = false, ["error"] = "bad_request", ["message"] = "steps must be an array of 1..64 objects" };
        int stepCount = stepsEl.GetArrayLength();
        if (stepCount < 1 || stepCount > 64)
            return new Dictionary<string, object> { ["ok"] = false, ["error"] = "bad_request", ["message"] = "steps must be an array of 1..64 objects", ["count"] = stepCount };

        // Validate every step up front so a bad step never leaves partial side effects behind.
        int i = 0;
        foreach (var step in stepsEl.EnumerateArray())
        {
            if (step.ValueKind != JsonValueKind.Object)
                return new Dictionary<string, object> { ["ok"] = false, ["error"] = "bad_step", ["index"] = i, ["message"] = "step must be an object" };
            string scmd = J.Str(step, "cmd", "");
            if (!SequenceStepCmds.Contains(scmd))
                return new Dictionary<string, object> { ["ok"] = false, ["error"] = "bad_step", ["index"] = i, ["cmd"] = scmd, ["message"] = "unsupported step cmd" };
            i++;
        }

        var results = new List<object>();
        int failed = 0;
        int failedIndex = -1;
        i = 0;
        foreach (var step in stepsEl.EnumerateArray())
        {
            long tStep = Environment.TickCount64;
            string scmd = J.Str(step, "cmd", "");
            Dictionary<string, object> r;
            if (scmd == "sleep")
            {
                int ms = SleepMs(step);
                if (ms > 0) Thread.Sleep(ms);
                r = new Dictionary<string, object> { ["ok"] = true, ["slept_ms"] = ms };
            }
            else
            {
                try { r = Handle(step); }
                catch (Exception ex) { r = new Dictionary<string, object> { ["ok"] = false, ["error"] = "internal", ["message"] = ex.Message }; }
            }
            r["step_ms"] = Environment.TickCount64 - tStep;
            results.Add(r);
            bool stepOk = r.TryGetValue("ok", out var okv) && okv is bool b && b;
            if (!stepOk)
            {
                failed++;
                if (!continueOnError)
                {
                    failedIndex = i;
                    break;
                }
            }
            i++;
        }

        var top = new Dictionary<string, object>
        {
            ["count"] = results.Count,
            ["results"] = results,
            ["total_ms"] = Environment.TickCount64 - tSeq,
            ["continue_on_error"] = continueOnError,
            ["failed"] = failed,
        };
        if (failed > 0 && !continueOnError)
        {
            top["ok"] = false;
            top["error"] = "step_failed";
            top["failed_index"] = failedIndex;
        }
        else top["ok"] = true;
        return top;
    }

    private static Dictionary<string, object> Handle(JsonElement obj)
    {
        string cmd = J.Str(obj, "cmd", "");
        Dictionary<string, object> WithWait(Dictionary<string, object> r, Watcher.WatchBase baseSeqs, double t0)
        {
            if (obj.TryGetProperty("wait", out var wspec) && wspec.ValueKind == JsonValueKind.Object)
                return Watcher.WithWait(r, wspec, baseSeqs, t0);
            return r;
        }
        switch (cmd)
        {
            case "capabilities": return CapabilitiesProbe();
            case "info": return Win.Info(obj);
            case "sysinfo": return Win.SysInfo();
            case "quickstate": return Win.QuickState();
            case "front": return Win.Front();
            case "status": return Watcher.Status();
            case "sequence": return Sequence(obj);
            case "perms": return PermStatus();
            case "request_perms": return PermStatus();
            case "trusted": return new Dictionary<string, object> { ["ok"] = true, ["trusted"] = true, ["screen_recording"] = true };
            case "capture": return ScreenCapturer.CaptureCommand(obj);
            case "type":
                {
                    var b = Watcher.BeginWait(obj); var t0 = Watcher.NowSec();
                    string text = J.Str(obj, "text", "");
                    var r = Input.TypeText(text);
                    return WithWait(r, b, t0);
                }
            case "key":
                {
                    var b = Watcher.BeginWait(obj); var t0 = Watcher.NowSec();
                    var r = Input.Key(J.Str(obj, "key", "enter"));
                    if (J.Num(obj, "enter", 0) != 0) { }
                    return WithWait(r, b, t0);
                }
            case "click":
                {
                    var b = Watcher.BeginWait(obj); var t0 = Watcher.NowSec();
                    var r = Input.Click(J.Int(obj, "x", 0), J.Int(obj, "y", 0), J.Int(obj, "button", 1), J.Int(obj, "clicks", 1));
                    return WithWait(r, b, t0);
                }
            case "drag":
                {
                    var b = Watcher.BeginWait(obj); var t0 = Watcher.NowSec();
                    var r = Input.Drag(J.Int(obj, "x1", 0), J.Int(obj, "y1", 0), J.Int(obj, "x2", 0), J.Int(obj, "y2", 0), J.Int(obj, "steps", 5), J.Int(obj, "ms", 40));
                    return WithWait(r, b, t0);
                }
            case "scroll":
                {
                    var b = Watcher.BeginWait(obj); var t0 = Watcher.NowSec();
                    var r = Input.Scroll(J.Int(obj, "x", 0), J.Int(obj, "y", 0), J.Str(obj, "dir", "down"), J.Int(obj, "count", 1));
                    return WithWait(r, b, t0);
                }
            case "open_app": return Apps.OpenApp(J.Str(obj, "name", ""));
            case "dock": return Apps.Dock(obj);
            case "win":
                {
                    var b = Watcher.BeginWait(obj); var t0 = Watcher.NowSec();
                    var r = Win.DoWin(obj);
                    return WithWait(r, b, t0);
                }
            case "activate":
                {
                    int pid = J.Int(obj, "pid", -1);
                    bool ok = false;
                    if (pid > 0)
                    {
                        var entries = Win.Entries(Win.ParentPid(), null, 20, 20);
                        var hit = entries.Find(e => e.Pid == pid);
                        ok = Win.Activate(hit != null ? hit.Hwnd : IntPtr.Zero);
                    }
                    return new Dictionary<string, object> { ["ok"] = ok };
                }
            case "affinity":
                {
                    long hwnd = (long)J.Num(obj, "hwnd", J.Num(obj, "wid", 0));
                    bool on = J.Bool(obj, "on", true);
                    bool ok = hwnd != 0 && Native.SetWindowDisplayAffinity(new IntPtr(hwnd), on ? Native.WDA_EXCLUDEFROMCAPTURE : Native.WDA_NONE);
                    return new Dictionary<string, object> { ["ok"] = ok };
                }
            case "axtree": return Ax.Tree(obj);
            case "axact":
                {
                    var b = Watcher.BeginWait(obj); var t0 = Watcher.NowSec();
                    var r = Ax.Act(obj);
                    return WithWait(r, b, t0);
                }
            case "spotlight": return Util.Err("unsupported", "capability", "search");
            case "control_center": return Util.Err("unsupported", "capability", "panel");
            case "quit": return new Dictionary<string, object> { ["ok"] = true, ["_quit"] = true };
            default: return new Dictionary<string, object> { ["ok"] = false, ["error"] = "unknown", ["cmd"] = cmd };
        }
    }

    private static void WriteResponse(JsonElement id, Dictionary<string, object> resp)
    {
        bool quit = resp.TryGetValue("_quit", out var q) && q is bool b && b;
        resp.Remove("_quit");
        if (id.ValueKind != JsonValueKind.Undefined && id.ValueKind != JsonValueKind.Null) resp["id"] = id.Clone();
        Emit(resp);
        if (quit) Environment.Exit(0);
    }

    public static int Main(string[] args)
    {
        try { Console.OutputEncoding = System.Text.Encoding.UTF8; } catch { }
        try { Native.RoInitialize(1); } catch { }
        Watcher.Start();
        Input.StartHooks();
        string line;
        while ((line = Console.In.ReadLine()) != null)
        {
            if (string.IsNullOrWhiteSpace(line)) continue;
            line = line.Trim();
            if (line == "ping") { Emit(new Dictionary<string, object> { ["pong"] = true }); continue; }
            JsonDocument doc;
            try { doc = JsonDocument.Parse(line); }
            catch { Emit(new Dictionary<string, object> { ["ok"] = false, ["error"] = "bad_command" }); continue; }
            var root = doc.RootElement.Clone();
            string cmd = J.Str(root, "cmd", "");
            if (string.IsNullOrEmpty(cmd)) { Emit(new Dictionary<string, object> { ["ok"] = false, ["error"] = "bad_command" }); continue; }
            var id = root.TryGetProperty("id", out var idEl) ? idEl : default;
            // Handle each command on a worker so a slow capture/wait never blocks input dispatch.
            Task.Run(() =>
            {
                try
                {
                    var resp = Handle(root);
                    WriteResponse(id, resp);
                }
                catch (Exception ex)
                {
                    var err = new Dictionary<string, object> { ["ok"] = false, ["error"] = "internal", ["message"] = ex.Message, ["type"] = ex.GetType().FullName, ["stack"] = ex.StackTrace };
                    if (id.ValueKind != JsonValueKind.Undefined) err["id"] = id;
                    Emit(err);
                }
            });
        }
        return 0;
    }
}

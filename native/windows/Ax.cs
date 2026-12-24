using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Windows.Automation;

namespace DsdHelper;

// Foreground-window UI Automation client mirroring the macOS AX tree/action contract:
// axtree returns bounded "eN Role \"Name\" val=\"...\" @x,y,w,h flags [actions]" lines,
// axact resolves cached refs into press/set/focus actions.
internal static class Ax
{
    private const int MaxNodes = 75;
    private const int MaxDepth = 9;
    private const int MaxNameChars = 40;
    private const int MaxValueChars = 28;
    private const int LegacyIaccessiblePatternId = 10018;

    private sealed class CachedControl
    {
        public AutomationElement Element;
        public int Hwnd;
    }

    private static readonly object TreeLock = new();
    private static readonly Dictionary<string, CachedControl> Refs = new(StringComparer.OrdinalIgnoreCase);
    private static readonly object ComLock = new();
    private static IUIAutomationCom _uiaCom;

    public static Dictionary<string, object> Tree(JsonElement obj)
    {
        var lines = new List<string>();
        lock (TreeLock) Refs.Clear();
        var hwnd = Native.GetForegroundWindow();
        if (hwnd == IntPtr.Zero)
            return TreeResult("", 0, "", lines);

        Native.GetWindowThreadProcessId(hwnd, out uint pidRaw);
        int pid = (int)pidRaw;
        string app = pid > 0 ? Win.ProcessName(pid) : "";
        string title = WindowTitle(hwnd);

        // Exclude the helper process and the app that spawned it (the Electron parent).
        int selfPid = Environment.ProcessId;
        int parentPid = Win.ParentPid();
        if (pid <= 0 || pid == selfPid || pid == parentPid)
            return TreeResult(app, pid, title, lines);

        try
        {
            var root = AutomationElement.FromHandle(hwnd);
            if (root == null)
                return TreeResult(app, pid, title, lines);

            var (sw, sh) = Win.ScreenSize();
            if (string.IsNullOrEmpty(title))
            {
                try { title = root.Current.Name ?? ""; } catch { }
            }

            lock (TreeLock)
            {
                Refs.Clear();
                Walk(root, 0, lines, Math.Max(1, sw), Math.Max(1, sh));
            }
        }
        catch
        {
            // UIA can fail on elevated/protected windows; report an empty tree so the caller falls back to vision.
        }
        return TreeResult(app, pid, title, lines);
    }

    private static Dictionary<string, object> TreeResult(string app, int pid, string title, List<string> lines) => new()
    {
        ["ok"] = true,
        ["app"] = app ?? "",
        ["pid"] = pid,
        ["title"] = title ?? "",
        ["lines"] = lines ?? new List<string>(),
    };

    private static string WindowTitle(IntPtr hwnd)
    {
        try
        {
            int len = Native.GetWindowTextLengthW(hwnd);
            if (len <= 0) return "";
            var sb = new StringBuilder(len + 2);
            Native.GetWindowTextW(hwnd, sb, sb.Capacity);
            return sb.ToString();
        }
        catch { return ""; }
    }

    private static void Walk(AutomationElement el, int depth, List<string> lines, int sw, int sh)
    {
        if (el == null || depth > MaxDepth || lines.Count >= MaxNodes) return;

        var line = Describe(el, lines.Count + 1, sw, sh, out int nativeHwnd);
        if (line != null)
        {
            Refs["e" + (lines.Count + 1)] = new CachedControl { Element = el, Hwnd = nativeHwnd };
            lines.Add(line);
        }
        if (lines.Count >= MaxNodes) return;

        AutomationElement child = null;
        try { child = TreeWalker.ControlViewWalker.GetFirstChild(el); } catch { }
        while (child != null && lines.Count < MaxNodes)
        {
            Walk(child, depth + 1, lines, sw, sh);
            if (lines.Count >= MaxNodes) break;
            try { child = TreeWalker.ControlViewWalker.GetNextSibling(child); } catch { child = null; }
        }
    }

    private static string Describe(AutomationElement el, int refIndex, int sw, int sh, out int nativeHwnd)
    {
        nativeHwnd = 0;
        string role;
        try
        {
            var ct = el.Current.ControlType;
            role = ct?.ProgrammaticName ?? "";
            if (role.StartsWith("ControlType.", StringComparison.Ordinal)) role = role.Substring("ControlType.".Length);
        }
        catch { return null; }
        if (string.IsNullOrEmpty(role)) role = "Unknown";

        string name = "";
        try { name = el.Current.Name ?? ""; } catch { }
        if (string.IsNullOrWhiteSpace(name))
        {
            try { name = el.Current.AutomationId ?? ""; } catch { }
        }

        bool enabled = true;
        try { enabled = el.Current.IsEnabled; } catch { }
        bool focused = false;
        try { focused = el.Current.HasKeyboardFocus; } catch { }
        try { nativeHwnd = el.Current.NativeWindowHandle; } catch { nativeHwnd = 0; }

        System.Windows.Rect rect = System.Windows.Rect.Empty;
        try { rect = el.Current.BoundingRectangle; } catch { rect = System.Windows.Rect.Empty; }

        AutomationPattern[] patterns = null;
        try { patterns = el.GetSupportedPatterns(); } catch { patterns = null; }

        bool canPress = patterns != null && (HasPattern(patterns, InvokePattern.Pattern)
            || HasPattern(patterns, TogglePattern.Pattern)
            || HasPattern(patterns, SelectionItemPattern.Pattern)
            || HasPattern(patterns, ExpandCollapsePattern.Pattern));
        if (patterns == null)
        {
            canPress = HasPattern(el, InvokePattern.Pattern)
                || HasPattern(el, TogglePattern.Pattern)
                || HasPattern(el, SelectionItemPattern.Pattern)
                || HasPattern(el, ExpandCollapsePattern.Pattern);
        }
        if (!canPress && nativeHwnd != 0)
            canPress = HasLegacyPattern(nativeHwnd);

        bool canSet = false;
        string val = "";
        if (patterns == null || HasPattern(patterns, ValuePattern.Pattern))
        {
            try
            {
                if (el.TryGetCurrentPattern(ValuePattern.Pattern, out var vpObj) && vpObj is ValuePattern vp)
                {
                    try { val = vp.Current.Value ?? ""; } catch { val = ""; }
                    bool readOnly = false;
                    try { readOnly = vp.Current.IsReadOnly; } catch { readOnly = true; }
                    canSet = !readOnly;
                }
            }
            catch { }
        }

        // Err on the side of advertising focus for every enabled control.
        bool canFocus = enabled;

        var sb = new StringBuilder();
        sb.Append('e').Append(refIndex).Append(' ').Append(role);
        name = Cut(name, MaxNameChars);
        if (name.Length > 0) sb.Append(" \"").Append(Escape(name)).Append('"');
        val = Cut(val, MaxValueChars);
        if (val.Length > 0) sb.Append(" val=\"").Append(Escape(val)).Append('"');
        if (!rect.IsEmpty && rect.Width >= 0 && rect.Height >= 0)
        {
            int nx = Clamp01k(rect.X / sw * 1000.0);
            int ny = Clamp01k(rect.Y / sh * 1000.0);
            int nw = Clamp01k(rect.Width / sw * 1000.0);
            int nh = Clamp01k(rect.Height / sh * 1000.0);
            sb.Append(" @").Append(nx).Append(',').Append(ny).Append(',').Append(nw).Append(',').Append(nh);
        }
        if (!enabled) sb.Append(" disabled");
        if (focused) sb.Append(" focused");
        var actions = new List<string>(3);
        if (canPress) actions.Add("press");
        if (canSet) actions.Add("set");
        if (canFocus) actions.Add("focus");
        if (actions.Count > 0) sb.Append(" [").Append(string.Join(",", actions)).Append(']');
        return sb.ToString();
    }

    private static bool HasPattern(AutomationPattern[] patterns, AutomationPattern target)
    {
        foreach (var p in patterns)
            if (p != null && (ReferenceEquals(p, target) || p.Equals(target))) return true;
        return false;
    }

    private static bool HasPattern(AutomationElement el, AutomationPattern pattern)
    {
        try { return el.TryGetCurrentPattern(pattern, out _); } catch { return false; }
    }

    private static int Clamp01k(double v)
    {
        if (double.IsNaN(v) || double.IsInfinity(v)) return 0;
        int n = (int)Math.Round(v);
        return Math.Max(0, Math.Min(1000, n));
    }

    private static string Cut(string s, int max)
    {
        if (string.IsNullOrEmpty(s)) return "";
        string flat = s.Replace('\r', ' ').Replace('\n', ' ').Replace('\t', ' ');
        return flat.Length <= max ? flat : flat.Substring(0, max);
    }

    private static string Escape(string s)
    {
        if (string.IsNullOrEmpty(s)) return "";
        var sb = new StringBuilder(s.Length);
        foreach (char c in s)
        {
            if (c == '"') sb.Append("\\\"");
            else if (c == '\\') sb.Append("\\\\");
            else if (c == '\n') sb.Append("\\n");
            else if (c == '\r') sb.Append("\\r");
            else if (c == '\t') sb.Append(' ');
            else if (!char.IsControl(c)) sb.Append(c);
        }
        return sb.ToString();
    }

    public static Dictionary<string, object> Act(JsonElement obj)
    {
        try
        {
            string refName = J.Str(obj, "ref", "").Trim();
            string act = J.Str(obj, "act", "press").Trim().ToLowerInvariant();
            string text = J.Str(obj, "text", "");

            CachedControl ctrl = null;
            lock (TreeLock)
            {
                if (refName.Length > 0) Refs.TryGetValue(refName, out ctrl);
            }
            if (ctrl == null || ctrl.Element == null) return Util.Err("stale_ref");

            switch (act)
            {
                case "press":
                    return DoPress(ctrl);
                case "set":
                    return DoSet(ctrl.Element, text);
                case "focus":
                    return DoFocus(ctrl.Element);
                default:
                    return new Dictionary<string, object> { ["ok"] = false, ["error"] = "unsupported_action", ["act"] = act };
            }
        }
        catch (Exception ex)
        {
            return new Dictionary<string, object> { ["ok"] = false, ["error"] = "action_failed", ["message"] = ex.Message };
        }
    }

    private static Dictionary<string, object> DoPress(CachedControl ctrl)
    {
        var el = ctrl.Element;
        string lastError = null;
        bool anySupported = false;

        try
        {
            if (el.TryGetCurrentPattern(InvokePattern.Pattern, out var p) && p is InvokePattern invoke)
            {
                anySupported = true;
                invoke.Invoke();
                return new Dictionary<string, object> { ["ok"] = true, ["method"] = "invoke" };
            }
        }
        catch (Exception ex) { lastError = ex.Message; }

        try
        {
            if (el.TryGetCurrentPattern(TogglePattern.Pattern, out var p) && p is TogglePattern toggle)
            {
                anySupported = true;
                toggle.Toggle();
                return new Dictionary<string, object> { ["ok"] = true, ["method"] = "toggle" };
            }
        }
        catch (Exception ex) { lastError = ex.Message; }

        try
        {
            if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var p) && p is SelectionItemPattern sel)
            {
                anySupported = true;
                sel.Select();
                return new Dictionary<string, object> { ["ok"] = true, ["method"] = "select" };
            }
        }
        catch (Exception ex) { lastError = ex.Message; }

        try
        {
            if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out var p) && p is ExpandCollapsePattern ec)
            {
                anySupported = true;
                ec.Expand();
                return new Dictionary<string, object> { ["ok"] = true, ["method"] = "expand" };
            }
        }
        catch (Exception ex) { lastError = ex.Message; }

        // LegacyIAccessiblePattern has no managed wrapper in .NET 8; fall back to the COM pattern.
        if (ctrl.Hwnd != 0 && TryGetLegacyPattern(ctrl.Hwnd, out var legacy, out lastError))
        {
            try
            {
                anySupported = true;
                legacy.DoDefaultAction();
                return new Dictionary<string, object> { ["ok"] = true, ["method"] = "legacy_default" };
            }
            catch (Exception ex) { lastError = ex.Message; }
            finally { Release(legacy); }
        }

        if (!anySupported) return Util.Err("unsupported_action");
        var err = new Dictionary<string, object> { ["ok"] = false, ["error"] = "action_failed" };
        if (!string.IsNullOrEmpty(lastError)) err["message"] = lastError;
        return err;
    }

    private static Dictionary<string, object> DoSet(AutomationElement el, string text)
    {
        try
        {
            if (!el.TryGetCurrentPattern(ValuePattern.Pattern, out var p) || p is not ValuePattern vp)
                return Util.Err("unsupported_action");
            bool readOnly = false;
            try { readOnly = vp.Current.IsReadOnly; } catch { readOnly = true; }
            if (readOnly) return Util.Err("read_only");
            vp.SetValue(text ?? "");
            return new Dictionary<string, object> { ["ok"] = true, ["method"] = "value_set" };
        }
        catch (Exception ex)
        {
            return new Dictionary<string, object> { ["ok"] = false, ["error"] = "action_failed", ["message"] = ex.Message };
        }
    }

    private static Dictionary<string, object> DoFocus(AutomationElement el)
    {
        try
        {
            el.SetFocus();
            return new Dictionary<string, object> { ["ok"] = true, ["method"] = "focus" };
        }
        catch (Exception ex)
        {
            return new Dictionary<string, object> { ["ok"] = false, ["error"] = "focus_failed", ["message"] = ex.Message };
        }
    }

    // ---- minimal COM interop for IUIAutomationLegacyAccessiblePattern (no managed wrapper on .NET 8) ----

    private static IUIAutomationCom GetUiaCom()
    {
        lock (ComLock)
        {
            if (_uiaCom != null) return _uiaCom;
            try
            {
                var clsid = new Guid("ff48dba4-60ef-4201-aa87-54103eef594e");
                var type = Type.GetTypeFromCLSID(clsid);
                if (type != null) _uiaCom = (IUIAutomationCom)Activator.CreateInstance(type);
            }
            catch { _uiaCom = null; }
            return _uiaCom;
        }
    }

    private static bool HasLegacyPattern(int hwnd)
    {
        if (!TryGetLegacyPattern(hwnd, out var legacy, out _)) return false;
        Release(legacy);
        return true;
    }

    private static bool TryGetLegacyPattern(int hwnd, out IUIAutomationLegacyCom pattern, out string error)
    {
        pattern = null;
        error = null;
        if (hwnd == 0) return false;
        var com = GetUiaCom();
        if (com == null) { error = "uia_com_unavailable"; return false; }

        IUIAutomationElementCom element = null;
        try
        {
            int hr = com.ElementFromHandle(new IntPtr(hwnd), out element);
            if (hr != 0 || element == null)
            {
                error = "legacy_element_unavailable";
                return false;
            }
            var iid = typeof(IUIAutomationLegacyCom).GUID;
            hr = element.GetCurrentPatternAs(LegacyIaccessiblePatternId, ref iid, out pattern);
            if (hr != 0 || pattern == null)
            {
                error = "legacy_pattern_unavailable";
                pattern = null;
                return false;
            }
            return true;
        }
        catch (Exception ex)
        {
            error = ex.Message;
            pattern = null;
            return false;
        }
        finally
        {
            Release(element);
        }
    }

    private static void Release(object comObject)
    {
        if (comObject == null) return;
        try { if (Marshal.IsComObject(comObject)) Marshal.FinalReleaseComObject(comObject); } catch { }
    }

    [ComImport, Guid("30cbe57d-d9d0-452a-ab13-7ac5ac4825ee"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IUIAutomationCom
    {
        void CompareElements();
        void CompareRuntimeIds();
        void GetRootElement();
        [PreserveSig] int ElementFromHandle(IntPtr hwnd, [MarshalAs(UnmanagedType.Interface)] out IUIAutomationElementCom element);
    }

    [ComImport, Guid("d22108aa-8ac5-49a5-837b-37bbb3d7591e"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IUIAutomationElementCom
    {
        void SetFocus();
        void GetRuntimeId();
        void FindFirst();
        void FindAll();
        void FindFirstBuildCache();
        void FindAllBuildCache();
        void BuildUpdatedCache();
        void GetCurrentPropertyValue();
        void GetCurrentPropertyValueEx();
        void GetCachedPropertyValue();
        void GetCachedPropertyValueEx();
        [PreserveSig] int GetCurrentPatternAs(int patternId, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IUIAutomationLegacyCom pattern);
    }

    [ComImport, Guid("828055ad-355b-4435-86d5-3b51c14a9b1b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IUIAutomationLegacyCom
    {
        void Select(int flagsSelect);
        void DoDefaultAction();
    }
}

using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;

namespace DsdHelper;

internal static class Input
{
    private static readonly object InputLock = new();

    private static uint LastErr() => (uint)Marshal.GetLastWin32Error();

    private static Native.INPUT MouseInput(uint flags, int dx = 0, int dy = 0, uint data = 0)
        => new Native.INPUT { type = Native.INPUT_MOUSE, mi = new Native.MOUSEINPUT { dx = dx, dy = dy, mouseData = data, dwFlags = flags, time = 0, dwExtraInfo = IntPtr.Zero } };

    private static Native.INPUT KeyInput(ushort vk, bool up)
        => new Native.INPUT { type = Native.INPUT_KEYBOARD, ki = new Native.KEYBDINPUT { wVk = vk, wScan = (ushort)Native.MapVirtualKeyW(vk, 0), dwFlags = up ? Native.KEYEVENTF_KEYUP : 0, time = 0, dwExtraInfo = IntPtr.Zero } };

    private static bool Send(params Native.INPUT[] inputs)
    {
        uint sent = Native.SendInput((uint)inputs.Length, inputs, Marshal.SizeOf<Native.INPUT>());
        return sent == inputs.Length;
    }

    private static (int dx, int dy) Abs(int x, int y)
    {
        int sw = Math.Max(1, Native.GetSystemMetrics(0));
        int sh = Math.Max(1, Native.GetSystemMetrics(1));
        int dx = (int)Math.Round(Math.Max(0, Math.Min(sw - 1, x)) * 65535.0 / Math.Max(1, sw - 1));
        int dy = (int)Math.Round(Math.Max(0, Math.Min(sh - 1, y)) * 65535.0 / Math.Max(1, sh - 1));
        return (dx, dy);
    }

    private static bool MoveTo(int x, int y)
    {
        var (dx, dy) = Abs(x, y);
        return Send(MouseInput(Native.MOUSEEVENTF_MOVE | Native.MOUSEEVENTF_ABSOLUTE, dx, dy));
    }

    private static bool Button(uint downFlag, uint upFlag)
        => Send(MouseInput(downFlag)) && Send(MouseInput(upFlag));

    public static Dictionary<string, object> Click(int x, int y, int button, int clicks)
    {
        lock (InputLock)
        {
            if (!MoveTo(x, y)) return Util.Err("injection_blocked");
            Thread.Sleep(8);
            clicks = Math.Max(1, Math.Min(3, clicks));
            if (button == 1)
            {
                for (int i = 0; i < clicks; i++)
                {
                    if (!Button(Native.MOUSEEVENTF_LEFTDOWN, Native.MOUSEEVENTF_LEFTUP)) return Util.Err("injection_blocked");
                    if (i < clicks - 1) Thread.Sleep(50);
                }
            }
            else
            {
                if (!Button(Native.MOUSEEVENTF_RIGHTDOWN, Native.MOUSEEVENTF_RIGHTUP)) return Util.Err("injection_blocked");
            }
            Thread.Sleep(2);
            return new Dictionary<string, object> { ["ok"] = true, ["trusted"] = true, ["clicks"] = button == 1 ? clicks : 1 };
        }
    }

    public static Dictionary<string, object> Drag(int x1, int y1, int x2, int y2, int steps, int ms)
    {
        lock (InputLock)
        {
            steps = Math.Max(1, steps);
            ms = Math.Max(10, ms);
            if (!MoveTo(x1, y1)) return Util.Err("injection_blocked");
            Thread.Sleep(10);
            if (!Send(MouseInput(Native.MOUSEEVENTF_LEFTDOWN))) return Util.Err("injection_blocked");
            Thread.Sleep(12);
            int per = Math.Max(2, ms / steps);
            for (int i = 1; i <= steps; i++)
            {
                double t = (double)i / steps;
                int px = (int)Math.Round(x1 + (x2 - x1) * t);
                int py = (int)Math.Round(y1 + (y2 - y1) * t);
                MoveTo(px, py);
                Thread.Sleep(per);
            }
            Thread.Sleep(16);
            Send(MouseInput(Native.MOUSEEVENTF_LEFTUP));
            Thread.Sleep(2);
            return new Dictionary<string, object> { ["ok"] = true, ["trusted"] = true };
        }
    }

    public static Dictionary<string, object> Scroll(int x, int y, string dir, int count)
    {
        lock (InputLock)
        {
            if (!MoveTo(x, y)) return Util.Err("injection_blocked");
            Thread.Sleep(8);
            count = Math.Max(1, count);
            int delta = dir == "down" ? -120 : 120;
            for (int i = 0; i < count; i++)
            {
                if (!Send(MouseInput(Native.MOUSEEVENTF_WHEEL, 0, 0, unchecked((uint)delta)))) return Util.Err("injection_blocked");
                Thread.Sleep(16);
            }
            return new Dictionary<string, object> { ["ok"] = true, ["trusted"] = true };
        }
    }

    private static readonly Dictionary<string, ushort> KeyMap = BuildKeyMap();
    private static Dictionary<string, ushort> BuildKeyMap()
    {
        var m = new Dictionary<string, ushort>();
        for (char c = 'a'; c <= 'z'; c++) m[c.ToString()] = (ushort)char.ToUpperInvariant(c);
        for (char c = '0'; c <= '9'; c++) m[c.ToString()] = (ushort)c;
        m["="] = 0xBB; m["-"] = 0xBD; m["]"] = 0xDD; m["["] = 0xDB; m["'"] = 0xDE; m[";"] = 0xBA;
        m["\\"] = 0xDC; m[","] = 0xBC; m["/"] = 0xBF; m["."] = 0xBE; m["`"] = 0xC0;
        m["enter"] = 0x0D; m["return"] = 0x0D; m["tab"] = 0x09; m["space"] = 0x20;
        m["backspace"] = 0x08; m["delete"] = 0x2E; m["forwarddelete"] = 0x2E;
        m["escape"] = 0x1B; m["esc"] = 0x1B;
        m["f1"] = 0x70; m["f2"] = 0x71; m["f3"] = 0x72; m["f4"] = 0x73; m["f5"] = 0x74; m["f6"] = 0x75;
        m["f7"] = 0x76; m["f8"] = 0x77; m["f9"] = 0x78; m["f10"] = 0x79; m["f11"] = 0x7A; m["f12"] = 0x7B;
        m["home"] = 0x24; m["pageup"] = 0x21; m["end"] = 0x23; m["pagedown"] = 0x22;
        m["left"] = 0x25; m["up"] = 0x26; m["right"] = 0x27; m["down"] = 0x28;
        m["insert"] = 0x2D; m["capslock"] = 0x14;
        return m;
    }

    private static void PressCombo(ushort baseVk, List<ushort> mods)
    {
        foreach (var mod in mods) Send(KeyInput(mod, false));
        Thread.Sleep(8);
        Send(KeyInput(baseVk, false));
        Thread.Sleep(18);
        Send(KeyInput(baseVk, true));
        Thread.Sleep(8);
        for (int i = mods.Count - 1; i >= 0; i--) { Send(KeyInput(mods[i], true)); Thread.Sleep(8); }
        Thread.Sleep(6);
    }

    public static Dictionary<string, object> Key(string spec)
    {
        var clean = J.CleanQuery(spec ?? "enter").ToLowerInvariant();
        var parts = clean.Replace(" ", "+").Split('+', StringSplitOptions.RemoveEmptyEntries);
        var mods = new List<ushort>();
        string baseName = "";
        foreach (var p in parts)
        {
            switch (p)
            {
                // portable primary modifier token(s) map to Control on Windows
                case "cmd": case "command": case "commandorcontrol": case "primary": case "ctrl": case "control": mods.Add(0x11); break;
                case "shift": mods.Add(0x10); break;
                case "alt": case "option": case "opt": mods.Add(0x12); break;
                case "win": case "super": case "meta": case "winkey": case "windows": mods.Add(0x5B); break;
                default: baseName = p; break;
            }
        }
        if (!KeyMap.TryGetValue(baseName, out var vk)) return Util.Err("unknown_key", "key", clean);
        lock (InputLock)
        {
            PressCombo(vk, mods);
            return new Dictionary<string, object> { ["ok"] = true, ["key"] = clean };
        }
    }

    // ---- clipboard paste with restore ----
    private static string ReadClipboardText()
    {
        for (int i = 0; i < 10; i++)
        {
            if (Native.OpenClipboard(IntPtr.Zero))
            {
                try
                {
                    if (Native.IsClipboardFormatAvailable(Native.CF_UNICODETEXT))
                    {
                        var h = Native.GetClipboardData(Native.CF_UNICODETEXT);
                        if (h != IntPtr.Zero) return Marshal.PtrToStringUni(h) ?? "";
                    }
                    return null;
                }
                finally { Native.CloseClipboard(); }
            }
            Thread.Sleep(20);
        }
        return null;
    }
    private static bool WriteClipboardText(string text)
    {
        for (int i = 0; i < 10; i++)
        {
            if (Native.OpenClipboard(IntPtr.Zero))
            {
                try
                {
                    Native.EmptyClipboard();
                    if (text == null) return true;
                    int bytes = (text.Length + 1) * 2;
                    var hGlobal = Native.GlobalAlloc(Native.GMEM_MOVEABLE, (UIntPtr)bytes);
                    if (hGlobal == IntPtr.Zero) return false;
                    var ptr = Native.GlobalLock(hGlobal);
                    if (ptr == IntPtr.Zero) { Native.GlobalFree(hGlobal); return false; }
                    Marshal.Copy(text.ToCharArray(), 0, ptr, text.Length);
                    Marshal.WriteInt16(ptr, text.Length * 2, 0);
                    Native.GlobalUnlock(hGlobal);
                    Native.SetClipboardData(Native.CF_UNICODETEXT, hGlobal);
                    return true;
                }
                finally { Native.CloseClipboard(); }
            }
            Thread.Sleep(20);
        }
        return false;
    }

    public static Dictionary<string, object> TypeText(string text)
    {
        if (string.IsNullOrEmpty(text)) return Util.Err("empty");
        string old = ReadClipboardText();
        if (!WriteClipboardText(text)) return Util.Err("clipboard_busy");
        Thread.Sleep(30);
        lock (InputLock)
        {
            // Ctrl+V paste
            Send(KeyInput(0x11, false));
            Thread.Sleep(8);
            Send(KeyInput(0x56, false));
            Thread.Sleep(10);
            Send(KeyInput(0x56, true));
            Thread.Sleep(8);
            Send(KeyInput(0x11, true));
        }
        Thread.Sleep(90);
        Task.Run(() =>
        {
            Thread.Sleep(900);
            try { WriteClipboardText(old); } catch { }
        });
        // count Unicode scalar-ish chars approximately as text.Length (C# UTF-16 length; matches Swift .count for BMP)
        return new Dictionary<string, object> { ["ok"] = true, ["chars"] = text.Length, ["method"] = "paste" };
    }

    // ---- double-Esc hook (never consumes keys) ----
    private static long _lastEscDown;
    private static IntPtr _kbHook;
    private static readonly Native.LowLevelKeyboardProc KbProc = OnKeyboard;
    public static void StartHooks()
    {
        if (Environment.GetEnvironmentVariable("DSD_NO_WATCH") == "1") return;
        var t = new Thread(() =>
        {
            _kbHook = Native.SetWindowsHookEx(Native.WH_KEYBOARD_LL, KbProc, Native.GetModuleHandleW(null), 0);
            while (Native.GetMessageW(out var msg, IntPtr.Zero, 0, 0) > 0)
            {
                Native.TranslateMessage(ref msg);
                Native.DispatchMessageW(ref msg);
            }
        });
        t.IsBackground = true;
        t.Start();
    }
    private static IntPtr OnKeyboard(int nCode, IntPtr wParam, IntPtr lParam)
    {
        try
        {
            int msg = wParam.ToInt32();
            if (nCode >= 0 && (msg == Native.WM_KEYDOWN || msg == Native.WM_SYSKEYDOWN))
            {
                var info = Marshal.PtrToStructure<Native.KBDLLHOOKSTRUCT>(lParam);
                if (info.vkCode == 0x1B)
                {
                    long now = J.NowMs();
                    if (now - _lastEscDown <= 700 && _lastEscDown != 0)
                    {
                        _lastEscDown = 0;
                        Program.EmitEvent(new Dictionary<string, object> { ["event"] = "double_esc" });
                    }
                    else _lastEscDown = now;
                }
            }
        }
        catch { }
        return Native.CallNextHookEx(_kbHook, nCode, wParam, lParam);
    }
}

using System;
using System.Text.Json;
using System.Threading;

namespace DsdHelper;

// Change counters + wait receipts: lazy frame-diff (8x8 luminance over downscaled screen grab)
// and WinEvent-driven foreground/window events, mirroring the macOS watcher contract.
// Frame sampling only runs while a wait receipt is actually waiting; idle helper CPU is ~0.
internal static class Watcher
{
    private static readonly object Lock = new();
    private static readonly object SampleLock = new();
    private static long _frameSeq, _winSeq;
    private static double _lastChangeAt;
    private static volatile bool _frameReady;
    private static IntPtr _hookFg, _hookShow, _hookMin, _hookLoc;
    private static readonly Native.WinEventDelegate Cb = OnWinEvent;

    private const int W = 256, H = 166;
    private static IntPtr _sampleScreenDc, _sampleMemDc, _sampleBmp, _sampleOldBmp;
    private static byte[] _sampleBits;
    private static int _sampleSw, _sampleSh;

    public static double NowSec() => J.NowMs() / 1000.0;

    public sealed class WatchBase
    {
        public long F;
        public long W;
        public int[] Lum;
    }

    public static void Bump(int which)
    {
        lock (Lock)
        {
            if (which == 0) _frameSeq++; else _winSeq++;
            _lastChangeAt = NowSec();
        }
    }
    private static (long f, long w, double last) Snapshot()
    {
        lock (Lock) return (_frameSeq, _winSeq, _lastChangeAt);
    }

    private static IntPtr OnWinEvent(IntPtr hWin, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time)
    {
        try
        {
            if (ev == Native.EVENT_OBJECT_LOCATIONCHANGE)
            {
                var fg = Native.GetForegroundWindow();
                if (hwnd != fg && hwnd != Native.GetWindow(fg, 4)) return IntPtr.Zero;
            }
            Bump(1);
        }
        catch { }
        return IntPtr.Zero;
    }

    public static void Start()
    {
        if (Environment.GetEnvironmentVariable("DSD_NO_WATCH") == "1") return;
        var hooksThread = new Thread(() =>
        {
            _hookFg = Native.SetWinEventHook(Native.EVENT_SYSTEM_FOREGROUND, Native.EVENT_SYSTEM_FOREGROUND, IntPtr.Zero, Cb, 0, 0, Native.WINEVENT_OUTOFCONTEXT | Native.WINEVENT_SKIPOWNPROCESS);
            _hookMin = Native.SetWinEventHook(Native.EVENT_SYSTEM_MINIMIZESTART, Native.EVENT_SYSTEM_MINIMIZEEND, IntPtr.Zero, Cb, 0, 0, Native.WINEVENT_OUTOFCONTEXT | Native.WINEVENT_SKIPOWNPROCESS);
            _hookShow = Native.SetWinEventHook(Native.EVENT_OBJECT_SHOW, Native.EVENT_OBJECT_HIDE, IntPtr.Zero, Cb, 0, 0, Native.WINEVENT_OUTOFCONTEXT | Native.WINEVENT_SKIPOWNPROCESS);
            _hookLoc = Native.SetWinEventHook(Native.EVENT_OBJECT_LOCATIONCHANGE, Native.EVENT_OBJECT_LOCATIONCHANGE, IntPtr.Zero, Cb, 0, 0, Native.WINEVENT_OUTOFCONTEXT | Native.WINEVENT_SKIPOWNPROCESS);
            while (Native.GetMessageW(out var msg, IntPtr.Zero, 0, 0) > 0)
            {
                Native.TranslateMessage(ref msg);
                Native.DispatchMessageW(ref msg);
            }
        });
        hooksThread.IsBackground = true;
        hooksThread.Start();
    }

    private static void ReleaseSampler()
    {
        try { if (_sampleMemDc != IntPtr.Zero && _sampleOldBmp != IntPtr.Zero) Native.SelectObject(_sampleMemDc, _sampleOldBmp); } catch { }
        try { if (_sampleBmp != IntPtr.Zero) Native.DeleteObject(_sampleBmp); } catch { }
        try { if (_sampleMemDc != IntPtr.Zero) Native.DeleteDC(_sampleMemDc); } catch { }
        try { if (_sampleScreenDc != IntPtr.Zero) Native.ReleaseDC(IntPtr.Zero, _sampleScreenDc); } catch { }
        _sampleScreenDc = _sampleMemDc = _sampleBmp = _sampleOldBmp = IntPtr.Zero;
        _sampleBits = null;
        _sampleSw = _sampleSh = 0;
    }

    // One 256x166 downscale + 8x8 block luminance sample. Called only for wait receipts
    // (once before the action as a baseline, then while waiting for change/settle).
    // No CAPTUREBLT: layered windows are intentionally excluded so desktop overlays do
    // not create false visual changes, and the BitBlt stays cheap.
    private static int[] SampleLuminance()
    {
        lock (SampleLock)
        {
            try
            {
                int sw = Native.GetSystemMetrics(0), sh = Native.GetSystemMetrics(1);
                if (sw < 1 || sh < 1) return null;
                if (_sampleBits == null || _sampleMemDc == IntPtr.Zero || _sampleSw != sw || _sampleSh != sh)
                {
                    ReleaseSampler();
                    _sampleScreenDc = Native.GetDC(IntPtr.Zero);
                    _sampleMemDc = Native.CreateCompatibleDC(_sampleScreenDc);
                    _sampleBmp = Native.CreateCompatibleBitmap(_sampleScreenDc, W, H);
                    _sampleOldBmp = Native.SelectObject(_sampleMemDc, _sampleBmp);
                    _sampleBits = new byte[W * H * 4];
                    _sampleSw = sw;
                    _sampleSh = sh;
                }
                if (!Native.StretchBlt(_sampleMemDc, 0, 0, W, H, _sampleScreenDc, 0, 0, sw, sh, Native.SRCCOPY)) return null;
                var bi = new Native.BITMAPINFOHEADER { biSize = 40, biWidth = W, biHeight = -H, biPlanes = 1, biBitCount = 32, biCompression = 0 };
                var hdr = new Native.BITMAPINFO { bmiHeader = bi };
                Native.GetDIBits(_sampleMemDc, _sampleBmp, 0, (uint)H, _sampleBits, ref hdr, 0);
                var cur = new int[64];
                for (int by = 0; by < 8; by++)
                    for (int bx = 0; bx < 8; bx++)
                    {
                        int sum = 0, n = 0;
                        int y0 = by * H / 8, x0 = bx * W / 8;
                        int yStep = Math.Max(1, (H / 8) / 4), xStep = Math.Max(1, (W / 8) / 4);
                        for (int sy = 0; sy < 4; sy++)
                            for (int sx = 0; sx < 4; sx++)
                            {
                                int yy = Math.Min(H - 1, y0 + sy * yStep);
                                int xx = Math.Min(W - 1, x0 + sx * xStep);
                                int off = (yy * W + xx) * 4;
                                int lum = (_sampleBits[off] * 29 + _sampleBits[off + 1] * 150 + _sampleBits[off + 2] * 77) >> 8;
                                sum += lum; n++;
                            }
                        cur[by * 8 + bx] = sum / Math.Max(1, n);
                    }
                _frameReady = true;
                return cur;
            }
            catch { return null; }
        }
    }

    private static int DiffBlocks(int[] a, int[] b)
    {
        int changed = 0;
        for (int i = 0; i < 64; i++) if (Math.Abs(a[i] - b[i]) > 8) changed++;
        return changed;
    }

    public static Dictionary<string, object> Status()
    {
        var s = Snapshot();
        return new Dictionary<string, object>
        {
            ["ok"] = true, ["frame_seq"] = s.f, ["ax_seq"] = 0, ["ws_seq"] = s.w, ["frame_ready"] = _frameReady,
        };
    }

    public static Dictionary<string, object> WaitForChange(JsonElement waitSpec, WatchBase baseSeqs, double t0)
    {
        double maxMs = Math.Min(400.0, Math.Max(20.0, J.Num(waitSpec, "max_ms", 400)));
        double stableMs = Math.Min(maxMs, Math.Max(20.0, J.Num(waitSpec, "stable_ms", 70)));
        double nochangeMs = Math.Min(maxMs, Math.Max(40.0, J.Num(waitSpec, "nochange_ms", 200)));
        double deadline = t0 + maxMs / 1000.0;
        bool sawChange = false;
        double firstChangeAt = 0;
        string source = "";
        var prevLum = baseSeqs.Lum;
        while (true)
        {
            double now = NowSec();
            // Sample only while a wait receipt is in flight. The baseline was captured just
            // before the action, so the first sample sees any visual result of the action.
            if (prevLum != null)
            {
                var cur = SampleLuminance();
                if (cur != null)
                {
                    if (DiffBlocks(prevLum, cur) >= 2) Bump(0);
                    prevLum = cur;
                }
            }
            var s = Snapshot();
            bool changed = s.f != baseSeqs.F || s.w != baseSeqs.W;
            if (changed && !sawChange)
            {
                sawChange = true;
                firstChangeAt = now;
                source = s.f != baseSeqs.F ? "visual" : "app";
            }
            if (sawChange)
            {
                if (now - s.last >= stableMs / 1000.0 && now - firstChangeAt >= stableMs / 1000.0)
                    return new Dictionary<string, object> { ["status"] = "confirmed", ["source"] = source, ["elapsed_ms"] = (int)Math.Round((now - t0) * 1000), ["changed"] = true };
            }
            else if ((now - t0) * 1000.0 >= nochangeMs)
            {
                return new Dictionary<string, object> { ["status"] = "no_change", ["source"] = "none", ["elapsed_ms"] = (int)Math.Round((now - t0) * 1000), ["changed"] = false };
            }
            if (now >= deadline)
            {
                return new Dictionary<string, object>
                {
                    ["status"] = sawChange ? "animating" : "no_change", ["source"] = source.Length == 0 ? "none" : source,
                    ["elapsed_ms"] = (int)Math.Round((now - t0) * 1000), ["changed"] = sawChange,
                };
            }
            Thread.Sleep(8);
        }
    }

    public static Dictionary<string, object> WithWait(Dictionary<string, object> resp, JsonElement spec, WatchBase baseSeqs, double t0)
    {
        if (spec.ValueKind == JsonValueKind.Object && !(resp.TryGetValue("ok", out var okv) && okv is bool b && !b))
            resp["wait"] = WaitForChange(spec, baseSeqs, t0);
        return resp;
    }

    // Capture baseline seqs before the action. Only commands carrying a `wait` spec take
    // one baseline screen sample here; commands without a wait stay completely idle.
    public static WatchBase BeginWait(JsonElement obj)
    {
        int[] lum = null;
        if (obj.ValueKind == JsonValueKind.Object && obj.TryGetProperty("wait", out var wspec) && wspec.ValueKind == JsonValueKind.Object)
        {
            try { lum = SampleLuminance(); } catch { }
        }
        var s = Snapshot();
        return new WatchBase { F = s.f, W = s.w, Lum = lum };
    }
}

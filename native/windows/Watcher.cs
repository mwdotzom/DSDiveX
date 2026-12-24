using System;
using System.Text.Json;
using System.Threading;

namespace DsdHelper;

// Change counters + wait receipts: frame-diff (8x8 luminance over downscaled screen grab) and
// WinEvent-driven foreground/window events, mirroring the macOS watcher contract.
internal static class Watcher
{
    private static readonly object Lock = new();
    private static long _frameSeq, _winSeq;
    private static double _lastChangeAt;
    private static volatile bool _frameReady;
    private static IntPtr _hookFg, _hookShow, _hookMin, _hookLoc;
    private static readonly Native.WinEventDelegate Cb = OnWinEvent;
    public static double NowSec() => J.NowMs() / 1000.0;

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
        var frameThread = new Thread(FrameLoop) { IsBackground = true };
        frameThread.Start();
    }

    private static void FrameLoop()
    {
        const int W = 256, H = 166;
        var prev = new int[64];
        var cur = new int[64];
        bool havePrev = false;
        IntPtr screenDc = Native.GetDC(IntPtr.Zero);
        IntPtr memDc = Native.CreateCompatibleDC(screenDc);
        IntPtr bmp = Native.CreateCompatibleBitmap(screenDc, W, H);
        var old = Native.SelectObject(memDc, bmp);
        int sw = Native.GetSystemMetrics(0), sh = Native.GetSystemMetrics(1);
        try
        {
            while (true)
            {
                try
                {
                    if (Native.StretchBlt(memDc, 0, 0, W, H, screenDc, 0, 0, sw, sh, Native.SRCCOPY | Native.CAPTUREBLT))
                    {
                        // read bitmap pixels via GetDIBits would need P/Invoke; use GetPixel-free path:
                        // instead re-stretch into 64x64? Keep simple: copy screen via LockBits not available in GDI P/Invoke.
                        // Use GetDIBits for reliable pixel access.
                        var bits = new byte[W * H * 4];
                        var bi = new Native.BITMAPINFOHEADER { biSize = 40, biWidth = W, biHeight = -H, biPlanes = 1, biBitCount = 32, biCompression = 0 };
                        var hdr = new Native.BITMAPINFO { bmiHeader = bi };
                        Native.GetDIBits(memDc, bmp, 0, (uint)H, bits, ref hdr, 0);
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
                                        int lum = (bits[off] * 29 + bits[off + 1] * 150 + bits[off + 2] * 77) >> 8;
                                        sum += lum; n++;
                                    }
                                cur[by * 8 + bx] = sum / Math.Max(1, n);
                            }
                        if (havePrev)
                        {
                            int changed = 0;
                            for (int i = 0; i < 64; i++) if (Math.Abs(cur[i] - prev[i]) > 8) changed++;
                            if (changed >= 2) Bump(0);
                        }
                        Array.Copy(cur, prev, 64);
                        havePrev = true;
                        _frameReady = true;
                    }
                }
                catch { }
                Thread.Sleep(25);
            }
        }
        finally
        {
            Native.SelectObject(memDc, old);
            Native.DeleteObject(bmp);
            Native.DeleteDC(memDc);
            Native.ReleaseDC(IntPtr.Zero, screenDc);
        }
    }

    public static Dictionary<string, object> Status()
    {
        var s = Snapshot();
        return new Dictionary<string, object>
        {
            ["ok"] = true, ["frame_seq"] = s.f, ["ax_seq"] = 0, ["ws_seq"] = s.w, ["frame_ready"] = _frameReady,
        };
    }

    public static Dictionary<string, object> WaitForChange(JsonElement waitSpec, (long f, long w, long _) baseSeqs, double t0)
    {
        double maxMs = Math.Min(400.0, Math.Max(20.0, J.Num(waitSpec, "max_ms", 400)));
        double stableMs = Math.Min(maxMs, Math.Max(20.0, J.Num(waitSpec, "stable_ms", 70)));
        double nochangeMs = Math.Min(maxMs, Math.Max(40.0, J.Num(waitSpec, "nochange_ms", 200)));
        double deadline = t0 + maxMs / 1000.0;
        bool sawChange = false;
        double firstChangeAt = 0;
        string source = "";
        while (true)
        {
            double now = NowSec();
            var s = Snapshot();
            bool changed = s.f != baseSeqs.f || s.w != baseSeqs.w;
            if (changed && !sawChange)
            {
                sawChange = true;
                firstChangeAt = now;
                source = s.f != baseSeqs.f ? "visual" : "app";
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

    public static Dictionary<string, object> WithWait(Dictionary<string, object> resp, JsonElement spec, (long f, long w, long _) baseSeqs, double t0)
    {
        if (spec.ValueKind == JsonValueKind.Object && !(resp.TryGetValue("ok", out var okv) && okv is bool b && !b))
            resp["wait"] = WaitForChange(spec, baseSeqs, t0);
        return resp;
    }

    public static (long f, long w, long _) BaseSeqs()
    {
        var s = Snapshot();
        return (s.f, s.w, 0);
    }
}

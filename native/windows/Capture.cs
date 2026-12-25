using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Text.Json;
using Vortice.Direct3D;
using Vortice.Direct3D11;
using Vortice.DXGI;
using Windows.Graphics.Capture;
using Windows.Graphics.DirectX;
using Windows.Graphics.DirectX.Direct3D11;
using WinRT;

namespace DsdHelper;

[System.Runtime.InteropServices.ComImport]
[System.Runtime.InteropServices.Guid("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356")]
[System.Runtime.InteropServices.InterfaceType(System.Runtime.InteropServices.ComInterfaceType.InterfaceIsIUnknown)]
internal interface IGraphicsCaptureItemInterop
{
    [System.Runtime.InteropServices.PreserveSig]
    int CreateForWindow(IntPtr window, ref Guid iid, out IntPtr result);
    [System.Runtime.InteropServices.PreserveSig]
    int CreateForMonitor(IntPtr monitor, ref Guid iid, out IntPtr result);
}

[System.Runtime.InteropServices.ComImport]
[System.Runtime.InteropServices.Guid("A9B3D012-3DF2-4EE3-B8D1-8695F457D3C1")]
[System.Runtime.InteropServices.InterfaceType(System.Runtime.InteropServices.ComInterfaceType.InterfaceIsIUnknown)]
internal interface IDirect3DDxgiInterfaceAccess
{
    [System.Runtime.InteropServices.PreserveSig]
    int GetInterface(ref Guid iid, out IntPtr p);
}

internal sealed class ScreenCapturer
{
    private readonly object _lock = new();
    private ID3D11Device _device;
    private ID3D11DeviceContext _ctx;
    private IDXGIDevice _dxgi;
    private IDirect3DDevice _winrtDevice;
    private Direct3D11CaptureFramePool _pool;
    private GraphicsCaptureSession _session;
    private GraphicsCaptureItem _item;
    private ID3D11Texture2D _staging;
    private byte[] _buffer;
    private int _w, _h;
    private readonly AutoResetEvent _frameEvent = new(false);
    private readonly object _grabLock = new();
    private volatile bool _wantFrame;
    private volatile bool _started;
    private bool _baseReady;
    private System.Threading.Timer _idleTimer;
    private long _lastGrabTicks;
    private const int IdleStopMs = 10000;
    private readonly object _initLock = new();
    public bool IsStarted => _started;

    public static ScreenCapturer Instance { get; } = new();

    private void EnsureInit()
    {
        if (_started) return;
        lock (_initLock)
        {
            if (_started) return;
            try { Native.RoInitialize(1); } catch { }
            EnsureBaseLocked();
            EnsureSessionLocked();
        }
    }

    // Device, staging texture and capture item stay allocated for the helper lifetime;
    // only the frame pool / capture session are started on demand and stopped when idle.
    private unsafe void EnsureBaseLocked()
    {
        if (_baseReady) return;
        {
            var hmon = Native.MonitorFromPoint(new Native.POINT { x = 0, y = 0 }, 1 /*MONITOR_DEFAULTTOPRIMARY*/);
            var mi = new Native.MONITORINFO { cbSize = Marshal.SizeOf<Native.MONITORINFO>() };
            Native.GetMonitorInfo(hmon, ref mi);
            int mw = mi.rcMonitor.Width, mh = mi.rcMonitor.Height;

            // activation factory for GraphicsCaptureItem -> IGraphicsCaptureItemInterop
            var classId = "Windows.Graphics.Capture.GraphicsCaptureItem";
            Native.WindowsCreateString(classId, classId.Length, out var hstr);
            var interopIid = typeof(IGraphicsCaptureItemInterop).GUID;
            int hr = Native.RoGetActivationFactory(hstr, ref interopIid, out var factoryPtr);
            if (hr != 0 || factoryPtr == IntPtr.Zero) throw new InvalidOperationException("WGC activation failed hr=" + hr);
            var itemIid = new Guid("79C3F95B-31F7-4EC2-A464-632EF5D30760");
            IntPtr itemPtr;
            unsafe
            {
                var vtbl = *(void***)factoryPtr;
                var createForMonitor = (delegate* unmanaged[Stdcall]<IntPtr, IntPtr, Guid*, IntPtr*, int>)vtbl[4];
                hr = createForMonitor(factoryPtr, hmon, &itemIid, &itemPtr);
            }
            if (hr != 0 || itemPtr == IntPtr.Zero) throw new InvalidOperationException("WGC CreateForMonitor failed hr=" + hr);
            _item = MarshalInspectable<GraphicsCaptureItem>.FromAbi(itemPtr);
            var sz = _item.Size;
            _w = sz.Width; _h = sz.Height;
            if (_w <= 0 || _h <= 0) { _w = mw; _h = mh; }

            _device = D3D11.D3D11CreateDevice(DriverType.Hardware, DeviceCreationFlags.BgraSupport, null);
            _ctx = _device.ImmediateContext;
            _dxgi = _device.QueryInterface<IDXGIDevice>();
            int dhr = Native.CreateDirect3D11DeviceFromDXGIDevice(_dxgi.NativePointer, out var d3dInspectable);
            if (dhr != 0 || d3dInspectable == IntPtr.Zero) throw new InvalidOperationException("CreateDirect3D11DeviceFromDXGIDevice failed hr=" + dhr);
            _winrtDevice = MarshalInspectable<IDirect3DDevice>.FromAbi(d3dInspectable);

            var desc = new Texture2DDescription
            {
                Width = (uint)_w,
                Height = (uint)_h,
                MipLevels = 1,
                ArraySize = 1,
                Format = Format.B8G8R8A8_UNorm,
                SampleDescription = new SampleDescription(1, 0),
                Usage = ResourceUsage.Staging,
                BindFlags = BindFlags.None,
                CPUAccessFlags = CpuAccessFlags.Read,
                MiscFlags = ResourceOptionFlags.None,
            };
            _staging = _device.CreateTexture2D(desc);
            _buffer = new byte[_w * _h * 4];
            _baseReady = true;
        }
    }

    private void EnsureSessionLocked()
    {
        if (_started) return;
        var pool = Direct3D11CaptureFramePool.CreateFreeThreaded(_winrtDevice, DirectXPixelFormat.B8G8R8A8UIntNormalized, 2, new Windows.Graphics.SizeInt32 { Width = _w, Height = _h });
        pool.FrameArrived += (p, _) =>
        {
            try
            {
                // Idle helpers must stay at ~0 CPU: drop every frame unless a Grab is waiting.
                // Copying the full 2560x1440 surface on every frame burned ~1 core continuously
                // after the first capture, even while the app sat idle.
                if (!_wantFrame)
                {
                    using var dropped = p.TryGetNextFrame();
                    return;
                }
                using var frame = p.TryGetNextFrame();
                if (frame == null) return;
                lock (_lock)
                {
                    CopySurfaceToBuffer(frame.Surface);
                    _wantFrame = false;
                    _frameEvent.Set();
                }
            }
            catch { /* transient frame error; next frame retries */ }
        };
        var session = pool.CreateCaptureSession(_item);
        try { session.IsCursorCaptureEnabled = true; } catch { }
        session.StartCapture();
        _pool = pool;
        _session = session;
        _started = true;
    }

    private void StopSessionLocked()
    {
        _started = false;
        _wantFrame = false;
        _frameEvent.Reset();
        var session = _session; _session = null;
        var pool = _pool; _pool = null;
        try { session?.Dispose(); } catch { }
        try { pool?.Dispose(); } catch { }
    }

    private void ScheduleIdleStop()
    {
        _lastGrabTicks = Environment.TickCount64;
        var t = _idleTimer;
        if (t == null) _idleTimer = new System.Threading.Timer(_ => CheckIdleStop(), null, IdleStopMs, Timeout.Infinite);
        else t.Change(IdleStopMs, Timeout.Infinite);
    }

    private void CheckIdleStop()
    {
        lock (_initLock)
        {
            if (!_started) return;
            if (Environment.TickCount64 - _lastGrabTicks < IdleStopMs - 100) return;
            StopSessionLocked();
        }
    }

    private unsafe void CopySurfaceToBuffer(IDirect3DSurface surface)
    {
        var access = surface.As<IDirect3DDxgiInterfaceAccess>();
        var iid = typeof(ID3D11Texture2D).GUID;
        int hr = access.GetInterface(ref iid, out var texPtr);
        if (hr != 0 || texPtr == IntPtr.Zero) throw new InvalidOperationException("surface QI failed hr=" + hr);
        using var tex = new ID3D11Texture2D(texPtr);
        _ctx.CopyResource(_staging, tex);
        var mapped = _ctx.Map(_staging, 0, MapMode.Read, Vortice.Direct3D11.MapFlags.None);
        try
        {
            int rowBytes = _w * 4;
            for (int y = 0; y < _h; y++)
                Marshal.Copy((IntPtr)(mapped.DataPointer + y * mapped.RowPitch), _buffer, y * rowBytes, rowBytes);
        }
        finally { _ctx.Unmap(_staging, 0); }
    }

    // Grab latest frame as fresh BGRA copy; waits up to 350ms for a new frame, then reuses latest buffer.
    public byte[] Grab(out int w, out int h, out long captureMs)
    {
        var t0 = Environment.TickCount64;
        EnsureInit();
        lock (_grabLock)
        {
            ScheduleIdleStop();
            _frameEvent.Reset();
            _wantFrame = true;
            if (!_frameEvent.WaitOne(350)) _wantFrame = false;
            _wantFrame = false;
            byte[] copy;
            lock (_lock)
            {
                copy = new byte[_buffer.Length];
                Buffer.BlockCopy(_buffer, 0, copy, 0, _buffer.Length);
                w = _w; h = _h;
            }
            captureMs = Environment.TickCount64 - t0;
            return copy;
        }
    }

    public static Bitmap BgraToBitmap(byte[] buf, int w, int h)
    {
        var bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb);
        var data = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
        try
        {
            for (int y = 0; y < h; y++)
                Marshal.Copy(buf, y * w * 4, data.Scan0 + y * data.Stride, w * 4);
        }
        finally { bmp.UnlockBits(data); }
        return bmp;
    }

    public static byte[] EncodeJpeg(Bitmap bmp, long quality)
    {
        ImageCodecInfo jpeg = null;
        foreach (var c in ImageCodecInfo.GetImageEncoders()) if (c.FormatID == ImageFormat.Jpeg.Guid) { jpeg = c; break; }
        using var ms = new MemoryStream();
        if (jpeg != null)
        {
            using var ep = new EncoderParameters(1);
            ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
            bmp.Save(ms, jpeg, ep);
        }
        else bmp.Save(ms, ImageFormat.Jpeg);
        return ms.ToArray();
    }

    // ---- capture command: full-res grab + resize + ruler + cursor marker + JPEG q68 ----
    public static Dictionary<string, object> CaptureCommand(JsonElement obj)
    {
        long tAll = Environment.TickCount64;
        bool fast = J.Bool(obj, "fast", false);
        bool noRulers = obj.TryGetProperty("no_rulers", out _) ? J.Bool(obj, "no_rulers", false) : fast;
        bool noSnapshot = obj.TryGetProperty("no_snapshot", out _) ? J.Bool(obj, "no_snapshot", false) : fast;
        int quality = Math.Max(1, Math.Min(100, J.Int(obj, "quality", 68)));
        var cap = Instance;
        var raw = cap.Grab(out int fw, out int fh, out long capMs);
        using var full = BgraToBitmap(raw, fw, fh);
        Native.GetCursorPos(out var cp);
        int sw = Math.Max(1, fw), sh = Math.Max(1, fh);

        if (Environment.GetEnvironmentVariable("DSD_CAPTURE_RAW") == "1")
        {
            using var msRaw = new MemoryStream();
            full.Save(msRaw, ImageFormat.Png);
            var rawBytes = msRaw.ToArray();
            int mpxRaw = Math.Max(0, Math.Min(fw, cp.x));
            int mpyRaw = Math.Max(0, Math.Min(fh, cp.y));
            var rawResp = new Dictionary<string, object>
            {
                ["ok"] = true, ["desktop_dim"] = new[] { fw, fh }, ["canvas_dim"] = new[] { fw, fh },
                ["desktop_bytes"] = rawBytes.Length, ["desktop_b64"] = Convert.ToBase64String(rawBytes), ["mime"] = "image/png",
                ["mouse_px"] = new[] { mpxRaw, mpyRaw }, ["full_px"] = new[] { fw, fh },
            };
            if (!noSnapshot) rawResp["app_snapshot"] = Win.QuickState();
            rawResp["no_ruler"] = true;
            rawResp["capture_ms"] = capMs;
            rawResp["total_ms"] = Environment.TickCount64 - tAll;
            return rawResp;
        }

        // Downscale to the vision model's sweet spot (~1152px reference on standard displays)
        int ideal = (int)Math.Round(sw * 1152.0 / 1264.0);
        int outW = Math.Max(640, Math.Min(fw, Math.Min(1920, ideal)));
        int outH = Math.Max(1, (int)Math.Round(outW * (double)sh / sw));
        double kRef = Math.Max(640, Math.Min(sw, Math.Min(1536, (int)Math.Round(sw * 1024.0 / 1264.0))));
        double k = Math.Max(1.0, outW / kRef);

        using var canvas = new Bitmap(outW, outH, PixelFormat.Format32bppArgb);
        using (var g = Graphics.FromImage(canvas))
        {
            g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBilinear;
            g.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.Half;
            g.DrawImage(full, new Rectangle(0, 0, outW, outH));
            if (!noRulers)
            {
                DrawRulers(g, outW, outH, sw, k);
                int mpx = (int)Math.Round(cp.x * outW / (double)sw);
                int mpy = (int)Math.Round(cp.y * outH / (double)sh);
                DrawCursorMarker(g, mpx, mpy, k);
            }
        }
        byte[] jpeg = EncodeJpeg(canvas, quality);
        int mouseX = (int)Math.Round(cp.x * outW / (double)sw);
        int mouseY = (int)Math.Round(cp.y * outH / (double)sh);
        var resp = new Dictionary<string, object>
        {
            ["ok"] = true, ["desktop_dim"] = new[] { outW, outH }, ["canvas_dim"] = new[] { outW, outH },
            ["desktop_bytes"] = jpeg.Length, ["desktop_b64"] = Convert.ToBase64String(jpeg),
            ["mouse_px"] = new[] { mouseX, mouseY }, ["full_px"] = new[] { fw, fh },
        };
        if (!noSnapshot) resp["app_snapshot"] = Win.QuickState();
        resp["capture_ms"] = capMs;
        resp["total_ms"] = Environment.TickCount64 - tAll;
        return resp;
    }

    private static void DrawRulers(Graphics g, int w, int h, int scaleFactor, double k)
    {
        // Mirrors macOS helper drawRulers: translucent plates along the top/left edges,
        // ticks every 50 normalized units, labels every 100 (0..1000, 0 at top/left).
        int L = (int)Math.Round(42.0 * k), T = (int)Math.Round(24.0 * k);
        using (var plate = new SolidBrush(Color.FromArgb((int)Math.Round(255 * 0.42), 51, 56, 66)))
        {
            g.FillRectangle(plate, 0, 0, w, T);
            g.FillRectangle(plate, 0, 0, L, h);
        }
        g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
        float lineW = (float)(1.6 * k);
        using var pen = new Pen(Color.White, lineW);
        using var font = new Font("Arial", (float)(12.0 * k), FontStyle.Bold, GraphicsUnit.Pixel);
        using var fg = new SolidBrush(Color.White);
        for (int n = 0; n <= 1000; n += 50)
        {
            float cx = (float)(n * w / 1000.0);
            bool isLong = n % 100 == 0;
            float tickLen = (float)((isLong ? 5 : 2) * k);
            g.DrawLine(pen, cx, 0, cx, tickLen);
            if (isLong)
            {
                var s = n.ToString();
                float tw = g.MeasureString(s, font).Width;
                float tx = Math.Min(w - tw - 2, Math.Max(2, cx - tw / 2));
                g.DrawString(s, font, fg, tx, 2);
            }
        }
        for (int n = 0; n <= 1000; n += 50)
        {
            float cy = (float)(n * h / 1000.0);
            bool isLong = n % 100 == 0;
            float tickLen = (float)((isLong ? 5 : 2) * k);
            g.DrawLine(pen, 0, cy, tickLen, cy);
            if (isLong)
            {
                var s = n.ToString();
                float tw = g.MeasureString(s, font).Width;
                float tx = Math.Max(2, L - 8 * (float)k - tw);
                float ty = Math.Min(h - 3, Math.Max(2, cy - 4 * (float)k));
                g.DrawString(s, font, fg, tx, ty);
            }
        }
    }

    private static void DrawCursorMarker(Graphics g, int x, int y, double k)
    {
        // Mirrors macOS drawMouseMarker: magnified classic arrow pointer (white fill,
        // black outline, soft drop shadow) whose tip sits exactly on the mouse pixel.
        float s = (float)(3.0 * Math.Max(1.0, k));
        float lineW = 1.6f * s;
        float hw = lineW / 2f;
        float ox = hw * 0.375f;
        float oy = -hw * 0.927f;
        float cx = x + ox;
        float cy = y + oy;
        var shape = new[]
        {
            new PointF(0, 0), new PointF(0, 17.0f), new PointF(4.0f, 13.2f), new PointF(6.9f, 19.6f),
            new PointF(9.6f, 18.4f), new PointF(6.8f, 12.2f), new PointF(11.8f, 12.2f),
        };
        var pts = new PointF[shape.Length];
        for (int i = 0; i < shape.Length; i++) pts[i] = new PointF(cx + shape[i].X * s, cy + shape[i].Y * s);
        using var path = new System.Drawing.Drawing2D.GraphicsPath();
        path.AddPolygon(pts);
        g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;

        float dx = 2.0f * s / 3.0f, dy = 3.0f * s / 3.0f;
        var shPts = new PointF[shape.Length];
        for (int i = 0; i < shape.Length; i++) shPts[i] = new PointF(pts[i].X + dx, pts[i].Y + dy);
        using (var shadowPath = new System.Drawing.Drawing2D.GraphicsPath())
        using (var shadowBrush = new SolidBrush(Color.FromArgb(150, 0, 0, 0)))
        {
            shadowPath.AddPolygon(shPts);
            g.FillPath(shadowBrush, shadowPath);
        }

        using (var fill = new SolidBrush(Color.White))
        using (var outline = new Pen(Color.FromArgb(255, 8, 8, 13), lineW))
        {
            outline.LineJoin = System.Drawing.Drawing2D.LineJoin.Round;
            g.FillPath(fill, path);
            g.DrawPath(outline, path);
        }
    }
}

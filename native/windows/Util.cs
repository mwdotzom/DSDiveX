using System;
using System.Collections.Generic;
using System.Text.Json;

namespace DsdHelper;

internal static class J
{
    public static double Num(JsonElement e, string k, double def = 0)
    {
        if (!e.TryGetProperty(k, out var v)) return def;
        if (v.ValueKind == JsonValueKind.Number) return v.GetDouble();
        if (v.ValueKind == JsonValueKind.String && double.TryParse(v.GetString(), out var d)) return d;
        return def;
    }
    public static int Int(JsonElement e, string k, int def = 0) => (int)Math.Round(Num(e, k, def));
    public static string Str(JsonElement e, string k, string def = "")
    {
        if (!e.TryGetProperty(k, out var v)) return def;
        return v.ValueKind == JsonValueKind.String ? v.GetString() ?? def : v.ToString();
    }
    public static bool Bool(JsonElement e, string k, bool def = false)
    {
        if (!e.TryGetProperty(k, out var v)) return def;
        if (v.ValueKind == JsonValueKind.True) return true;
        if (v.ValueKind == JsonValueKind.False) return false;
        if (v.ValueKind == JsonValueKind.Number) return v.GetDouble() != 0;
        return def;
    }
    public static string CleanQuery(string s)
    {
        var q = (s ?? "").Trim();
        if (q.Length >= 2 && ((q.StartsWith("\"") && q.EndsWith("\"")) || (q.StartsWith("“") && q.EndsWith("”")) || (q.StartsWith("'") && q.EndsWith("'"))))
            q = q.Substring(1, q.Length - 2);
        return q.Trim();
    }
    public static long NowMs() => Environment.TickCount64;
}

internal static class Util
{
    public static Dictionary<string, object> Err(string error, string extraKey = null, object extraVal = null)
    {
        var d = new Dictionary<string, object> { ["ok"] = false, ["error"] = error };
        if (extraKey != null) d[extraKey] = extraVal;
        return d;
    }
    public static string Short(string s, int n) => string.IsNullOrEmpty(s) ? "" : (s.Length <= n ? s : s.Substring(0, n));
}

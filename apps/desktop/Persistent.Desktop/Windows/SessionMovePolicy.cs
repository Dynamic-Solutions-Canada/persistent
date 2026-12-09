namespace Persistent.Desktop.Windows;

/// <summary>
/// The pure rules of the page-requested move from the original address to the public one
/// (`moveOrigin`, docs/host-bridge-contract.md; "Moving sessions to the public address" in
/// docs/auth-architecture.md). Both addresses are fixed here: the page never names a target,
/// and a custom server address is never moved. Pure, so the portable harness can test it.
/// </summary>
public static class SessionMovePolicy
{
    /// <summary>The original public address, which installs saved before the move still use.</summary>
    public const string LegacyOrigin = "https://persistent.dynamic-solutions.ca";

    /// <summary>The public address the session moves to.</summary>
    public const string TargetOrigin = "https://persistent-reminders.app";

    /// <summary>The target's host, the domain the copied cookie is written for.</summary>
    public const string TargetHost = "persistent-reminders.app";

    /// <summary>The session cookie the server sets (`apps/api/src/lib/auth-session.ts`).</summary>
    public const string SessionCookieName = "persistent_auth";

    /// <summary>The prefix every carried-preferences fragment starts with.</summary>
    public const string CarryPrefix = "persistent-move=";

    /// <summary>The longest carry accepted, matching the contract's 8 KB bound.</summary>
    public const int MaxCarryLength = 8192;

    /// <summary>
    /// The lifetime given to the copy when the source cookie has no expiry, matching the
    /// server's sliding seven-day session; the server refreshes it on the next request.
    /// </summary>
    public static readonly TimeSpan FallbackLifetime = TimeSpan.FromDays(7);

    /// <summary>
    /// True when the configured server is exactly the original address: https, that host,
    /// the default port, no user info and no path beyond "/". Host case is ignored; any other
    /// server, including a self-hosted one, is left alone.
    /// </summary>
    /// <param name="server">The configured server (EffectiveServerUrl).</param>
    public static bool AppliesTo(string? server)
    {
        if (string.IsNullOrWhiteSpace(server)) return false;
        if (!Uri.TryCreate(server.Trim(), UriKind.Absolute, out var parsed)) return false;

        return parsed.Scheme == Uri.UriSchemeHttps
            && parsed.UserInfo.Length == 0
            && parsed.IsDefaultPort
            && parsed.Host.Equals("persistent.dynamic-solutions.ca", StringComparison.OrdinalIgnoreCase)
            && (parsed.AbsolutePath == "/" || parsed.AbsolutePath.Length == 0)
            && parsed.Query.Length == 0
            && parsed.Fragment.Length == 0;
    }

    /// <summary>
    /// The carry when it is well formed: the `persistent-move=` prefix, then one or more
    /// base64url characters, at most <see cref="MaxCarryLength"/> in total. Anything else
    /// returns null, and the caller still moves the session without it: the session is what
    /// matters, and the device preferences are a convenience the page can lose.
    /// </summary>
    /// <param name="carry">The `carry` field of the page's message, untrusted.</param>
    public static string? ValidCarry(string? carry)
    {
        if (carry is null || carry.Length > MaxCarryLength) return null;
        if (!carry.StartsWith(CarryPrefix, StringComparison.Ordinal)) return null;

        var payload = carry.AsSpan(CarryPrefix.Length);
        if (payload.Length == 0) return null;
        foreach (char c in payload)
        {
            bool base64Url = c is >= 'A' and <= 'Z' or >= 'a' and <= 'z' or >= '0' and <= '9' or '-' or '_';
            if (!base64Url) return null;
        }
        return carry;
    }

    /// <summary>The page to load after the move: the target root, with the carry as its fragment when valid.</summary>
    /// <param name="carry">A carry already accepted by <see cref="ValidCarry"/>, or null.</param>
    public static string TargetUrl(string? carry) =>
        carry is null ? $"{TargetOrigin}/" : $"{TargetOrigin}/#{carry}";

    /// <summary>
    /// The expiry for the copied cookie, in seconds since the UNIX epoch (the WebView2 cookie
    /// representation): the source cookie's own expiry, or now plus
    /// <see cref="FallbackLifetime"/> when the source is a session cookie or has already lapsed.
    /// </summary>
    /// <param name="sourceExpires">The source cookie's expiry, in seconds since the UNIX epoch.</param>
    /// <param name="sourceIsSession">True when the source cookie has no expiry.</param>
    /// <param name="nowUtc">The current time, injected for tests.</param>
    public static double CopyExpires(double sourceExpires, bool sourceIsSession, DateTimeOffset nowUtc)
    {
        double now = nowUtc.ToUnixTimeMilliseconds() / 1000.0;
        if (!sourceIsSession && sourceExpires > now) return sourceExpires;
        return now + FallbackLifetime.TotalSeconds;
    }
}

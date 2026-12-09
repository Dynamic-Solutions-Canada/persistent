using Microsoft.Web.WebView2.Core;
using Persistent.Desktop.Classes.Settings;

namespace Persistent.Desktop.Windows;

/// <summary>
/// Moves this PC's session from the original address to the public one when the page asks
/// (`moveOrigin`, docs/host-bridge-contract.md). The session cookie is host-only, but the
/// server accepts its secret on either host, so the move is a local cookie copy in the
/// WebView2 profile: nothing crosses the server, and the original cookie is kept.
///
/// <para>The order is what makes a failure harmless: the copy is written and read back before
/// anything else changes, so a failed or partial copy leaves the server address, the
/// notification connection and the page exactly as they were. The rules themselves (which
/// server moves, the target, the carry) are in <see cref="SessionMovePolicy"/>.</para>
/// </summary>
internal static class SessionMove
{
    private static readonly NLog.Logger Logger = NLog.LogManager.GetCurrentClassLogger();

    /// <summary>
    /// Copy the session cookie to the target and switch the configured server to it.
    /// Must run on the flyout's UI thread, since the cookie manager is apartment-bound.
    /// </summary>
    /// <param name="cookies">The flyout profile's cookie manager.</param>
    /// <returns>
    /// True when the server address now points at the target and the caller should load it;
    /// false when nothing changed (not the original address, no session, or the copy failed).
    /// </returns>
    public static async Task<bool> TryMoveAsync(CoreWebView2CookieManager cookies)
    {
        if (!SessionMovePolicy.AppliesTo(SettingsManager.Current.EffectiveServerUrl))
        {
            Logger.Info("Ignoring a session move: the configured server is not the original address");
            return false;
        }

        try
        {
            // 1. The source session. Without one there is nothing to move, and the page
            //    should not have asked; stay where we are.
            var source = (await cookies.GetCookiesAsync(SessionMovePolicy.LegacyOrigin))
                .FirstOrDefault(c => c.Name == SessionMovePolicy.SessionCookieName);
            if (source is null || string.IsNullOrEmpty(source.Value))
            {
                Logger.Warn("Session move skipped: no session cookie for the original address");
                return false;
            }

            // 2. The copy, with the attributes the server itself sets.
            var copy = cookies.CreateCookie(
                SessionMovePolicy.SessionCookieName,
                source.Value,
                SessionMovePolicy.TargetHost,
                "/");
            copy.IsHttpOnly = true;
            copy.IsSecure = true;
            copy.SameSite = CoreWebView2CookieSameSiteKind.Lax;
            copy.Expires = SessionMovePolicy.CopyExpires(source.Expires, source.IsSession, DateTimeOffset.UtcNow);
            cookies.AddOrUpdateCookie(copy);

            // 3. Read it back before trusting it: AddOrUpdateCookie reports nothing.
            var written = (await cookies.GetCookiesAsync(SessionMovePolicy.TargetOrigin))
                .FirstOrDefault(c => c.Name == SessionMovePolicy.SessionCookieName);
            if (written?.Value != source.Value)
            {
                Logger.Warn("Session move abandoned: the copied cookie did not read back");
                return false;
            }
        }
        catch (Exception ex)
        {
            Logger.Warn(ex, "Session move failed while copying the cookie; staying on the original address");
            return false;
        }

        // 4. Only now switch the server, the same way the Connection page saves one.
        SettingsManager.Current.ServerUrl = SessionMovePolicy.TargetOrigin;
        SettingsManager.SaveSettings();
        Logger.Info("Session moved to the public address");
        return true;
    }
}

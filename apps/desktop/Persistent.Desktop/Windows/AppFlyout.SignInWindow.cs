using Microsoft.UI.Windowing;
using Persistent.Desktop.Classes;
using Persistent.Desktop.Classes.Settings;
using System.Diagnostics;
using System.Text.Json;
using static Persistent.Desktop.Classes.NativeMethods;

namespace Persistent.Desktop.Windows;

/// <summary>
/// The signed-out half of <see cref="AppFlyout"/>: the same window and warm WebView2 shown as
/// an ordinary window. It is placed once, then belongs to the user: opening it again only
/// restores and focuses it, and never moves or resizes it.
/// </summary>
public sealed partial class AppFlyout
{
    /// <summary>How long a reload of a signed-in page may take to confirm the session before
    /// the window falls back to the sign-in presentation. Longer than the page's own limit
    /// (eleven seconds, `loadSession.ts`), so a slow check never flashes the other window.</summary>
    private const int SessionConfirmationMs = 15_000;

    /// <summary>The window's bounds are the sign-in window's own, not left over from the flyout.</summary>
    private bool _signInPlaced;

    /// <summary>Waits for a reloaded page to confirm its session; see <see cref="AwaitSessionConfirmation"/>.</summary>
    private Microsoft.UI.Dispatching.DispatcherQueueTimer? _sessionTimer;

    /// <summary>How long the user has to finish signing in with the browser.</summary>
    private static readonly TimeSpan BrowserSignInTimeout = TimeSpan.FromMinutes(10);

    /// <summary>The browser sign-in in progress, if any.</summary>
    private BrowserSignIn? _browserSignIn;

    /// <summary>The browser just handed over a sign-in, so the next flyout must be seen.</summary>
    private bool _returningFromBrowser;

    private OverlappedPresenterState WindowState =>
        (_appWindow.Presenter as OverlappedPresenter)?.State ?? OverlappedPresenterState.Restored;

    /// <summary>Open the signed-out window, or bring it back from wherever it is.</summary>
    private void ShowSignInWindow()
    {
        bool wasVisible = _visible;
        if (!wasVisible)
        {
            PlaceSignInWindow();
            if (_webViewReady && _sleptWhileHidden) _openingCloak.Begin();
            _visible = true;
            _shownAtTicks = Environment.TickCount64;
            SetWebViewIdle(false);
        }

        // Restoring a minimized window returns it to its previous state, maximized included.
        if (WindowState == OverlappedPresenterState.Minimized)
            ((OverlappedPresenter)_appWindow.Presenter).Restore();

        Activate();
        TakeForeground();
        WebView.Focus(Microsoft.UI.Xaml.FocusState.Programmatic);
        if (!wasVisible) Logger.Info("Sign-in window shown");
    }

    /// <summary>
    /// Centre the window at its default size the first time, and again only if the display it
    /// was left on is gone. Otherwise leaves it exactly where the user put it.
    /// </summary>
    private void PlaceSignInWindow()
    {
        // A maximized or minimized window's bounds are not its own; Windows keeps those on screen.
        if (_signInPlaced && WindowState != OverlappedPresenterState.Restored) return;

        if (_signInPlaced)
        {
            var current = new SignInWindowPlacement.Bounds(
                _appWindow.Position.X, _appWindow.Position.Y, _appWindow.Size.Width, _appWindow.Size.Height);
            var centre = new POINT { X = current.X + current.Width / 2, Y = current.Y + current.Height / 2 };
            if (!TryGetWorkArea(centre, out var currentArea)
                || SignInWindowPlacement.IsReachable(current, currentArea, DpiAt(centre, _hwnd))) return;
        }

        if (!MainWindow.TryGetTrayIconCenter(out var anchor)) GetCursorPos(out anchor);
        if (!TryGetWorkArea(anchor, out var workArea)) return;

        var bounds = SignInWindowPlacement.Centered(workArea, DpiAt(anchor, _hwnd));
        _appWindow.MoveAndResize(new global::Windows.Graphics.RectInt32(
            bounds.X, bounds.Y, bounds.Width, bounds.Height));
        _signInPlaced = true;
    }

    /// <summary>The work area of the display nearest <paramref name="point"/>, in physical pixels.</summary>
    private static bool TryGetWorkArea(POINT point, out SignInWindowPlacement.Bounds workArea)
    {
        workArea = default;
        var mi = new MONITORINFOEX { cbSize = System.Runtime.InteropServices.Marshal.SizeOf<MONITORINFOEX>() };
        if (!GetMonitorInfo(MonitorFromPoint(point, MONITOR_DEFAULTTONEAREST), ref mi)) return false;

        workArea = new SignInWindowPlacement.Bounds(
            mi.rcWork.Left, mi.rcWork.Top, mi.rcWork.Right - mi.rcWork.Left, mi.rcWork.Bottom - mi.rcWork.Top);
        return true;
    }

    /// <summary>
    /// Give the window the bounds of the presentation it just changed to, so neither inherits
    /// the other's size or place. A hidden window is placed when it next opens instead.
    /// </summary>
    /// <param name="previousState">The window's state before its presenter was replaced.</param>
    private void PlaceAfterModeChange(OverlappedPresenterState previousState)
    {
        _signInPlaced = false;
        if (!_visible) return;

        if (!_signedIn)
        {
            PlaceSignInWindow();
            return;
        }

        // The user had put the window away; do not raise an always-on-top flyout over their work.
        if (previousState == OverlappedPresenterState.Minimized)
        {
            HideFlyout("signed in while minimized");
            return;
        }

        if (!MainWindow.TryGetTrayIconCenter(out var anchor)) GetCursorPos(out anchor);
        _appWindow.MoveAndResize(OpeningRect(anchor));
        if (_returningFromBrowser) TakeForeground();
    }

    /// <summary>
    /// Open the system browser to sign in, wait for it, and give the result to the page, which
    /// redeems it for this app's own session. While an attempt is waiting, this opens the same
    /// one again, so a tab that is already open keeps working.
    /// </summary>
    private async Task SignInWithBrowserAsync()
    {
        var waiting = _browserSignIn;
        BrowserSignIn? attempt = waiting;
        try
        {
            attempt ??= new BrowserSignIn(SettingsManager.Current.EffectiveServerUrl, BrowserSignInTimeout);
            _browserSignIn = attempt;
            Process.Start(new ProcessStartInfo(attempt.BrowserUrl) { UseShellExecute = true });
        }
        catch (Exception ex)
        {
            // The address carries this attempt's state, so it stays out of the log.
            Logger.Warn(ex, "Could not open the browser to sign in");
            attempt?.Dispose();
            _browserSignIn = null;
            PostToPage("{\"type\":\"browserSignInFailed\"}");
            return;
        }

        // The call that began the attempt is the one waiting for its result.
        if (waiting != null) return;

        string? code = await attempt.WaitForCodeAsync();
        // Cancelled: the page moved on (signed in another way, or reloaded).
        if (_browserSignIn != attempt) return;
        _browserSignIn = null;

        if (code == null)
        {
            Logger.Info("Browser sign-in timed out");
            PostToPage("{\"type\":\"browserSignInFailed\"}");
            return;
        }

        _returningFromBrowser = true;
        ShowSignInWindow();
        PostToPage(JsonSerializer.Serialize(new { type = "browserSignIn", code, verifier = attempt.Verifier }));
        Logger.Info("Browser sign-in returned to the app");
    }

    /// <summary>Stop waiting for the browser, without telling the page.</summary>
    private void CancelBrowserSignIn()
    {
        var attempt = _browserSignIn;
        _browserSignIn = null;
        attempt?.Dispose();
    }

    /// <summary>
    /// Keep the flyout up while a signed-in page reloads, instead of flashing the sign-in
    /// window for the second it takes to confirm the session again. The page only ever
    /// confirms a session, so no answer in time means signed out or offline.
    /// </summary>
    private void AwaitSessionConfirmation()
    {
        if (!_signedIn) return;
        if (_sessionTimer == null)
        {
            _sessionTimer = DispatcherQueue.CreateTimer();
            _sessionTimer.IsRepeating = false;
            _sessionTimer.Interval = TimeSpan.FromMilliseconds(SessionConfirmationMs);
            _sessionTimer.Tick += (_, _) => SetSignedIn(false);
        }
        _sessionTimer.Stop();
        _sessionTimer.Start();
    }
}

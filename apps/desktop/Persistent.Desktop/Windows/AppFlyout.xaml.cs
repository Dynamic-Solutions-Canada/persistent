using Persistent.Localization;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Microsoft.Web.WebView2.Core;
using Persistent.Desktop.Classes;
using Persistent.Desktop.Classes.Settings;
using Persistent.WindowsWidget;
using System.Diagnostics;
using System.IO;
using System.Text.Json;
using WinRT.Interop;
using static Persistent.Desktop.Classes.NativeMethods;

namespace Persistent.Desktop.Windows;

/// <summary>
/// The flyout: a borderless window near the tray that hosts the real Persistent
/// PWA in a WebView2.
///
/// It is created ONCE at startup and shown/hidden thereafter (never rebuilt per
/// open) so opening is instant and lands the user where they left off. A cold
/// WebView2 plus a page load is a visible pause on every tray click.
///
/// Because the hosted page is the same bundle the web and Android clients run, the
/// user gets sign-in (including passkeys via Windows Hello, which the Android
/// WebView cannot do), Done/Snooze/De-escalate and the editor with no native
/// reimplementation, and no way for this surface to drift from
/// docs/notification-behavior.md.
///
/// It still does NOT provide the hard persistence guarantee: the host can persist
/// and ring Windows notifications while its process and the PC are awake, but owns
/// no exact wake schedule for sleep or shutdown. Optional Windows notifications
/// (<see cref="Notifications.NotificationService"/>, off by default) are raised by
/// the host from server-computed alarm data, not by this page. The WebView is
/// suspended while the flyout is hidden, so nothing in here can be relied on to
/// deliver anything. See docs/desktop-architecture.md.
/// </summary>
public sealed partial class AppFlyout : Window
{
    private static readonly NLog.Logger Logger = NLog.LogManager.GetCurrentClassLogger();

    private static AppFlyout? _instance;

    private readonly IntPtr _hwnd;
    private readonly AppWindow _appWindow;
    private readonly WindowIcon _icon;
    private bool _webViewReady;
    private bool _visible;
    private bool _signedIn;

    /// <summary>The tray-side corner currently held fixed during resizing.</summary>
    private bool _anchorRight = true;
    private bool _anchorBottom = true;

    /// <summary>The page is suspended while hidden; see <see cref="SetWebViewIdle"/>.</summary>
    private bool _suspended;

    /// <summary>Hides an open until the waking page has replaced its stale image.</summary>
    private readonly CloakUntilPainted _openingCloak;

    /// <summary>
    /// The WebView was put to sleep by <see cref="SetWebViewIdle"/>, so it holds the
    /// image from before the flyout hid and a live page will draw over it on wake.
    /// Not set when <see cref="ShowError"/> collapsed it: no page would ever report
    /// a fresh frame, and every open would wait out the cloak's fallback.
    /// </summary>
    private bool _sleptWhileHidden;

    /// <summary>
    /// Set when the page announces itself (`pageReady`), meaning its host-message
    /// listener is attached and a posted message will be acted on. Distinct from
    /// <see cref="_webViewReady"/>, which only says the control exists. Reset on
    /// every navigation, since a reload starts a page that has not subscribed yet.
    /// </summary>
    private bool _pageListening;

    /// <summary>A screen requested before the page was listening; see <see cref="NavigateTo"/>.</summary>
    private string? _pendingPath;

    /// <summary>A widget refresh held until the newly loaded page attaches its bridge listener.</summary>
    private bool _pendingWidgetRefresh;

    /// <summary>Stops a hidden WebView staying awake if a widget refresh cannot complete.</summary>
    private Microsoft.UI.Dispatching.DispatcherQueueTimer? _widgetRefreshTimer;

    /// <summary>Re-asks the light-dismiss question after the window has settled.</summary>
    private Microsoft.UI.Dispatching.DispatcherQueueTimer? _dismissTimer;

    /// <summary>Mid drag-to-resize; see the grip handlers at the end of this file.</summary>
    private bool _resizing;
    private POINT _resizeStartCursor;
    private global::Windows.Graphics.RectInt32 _resizeStartRect;
    private bool _moving;
    private POINT _moveStartCursor;
    private POINT _moveStartPosition;
    private bool _moved;
    private EventHandler<object>? _openingFrame;

    /// <summary>
    /// Smallest the user can drag the flyout. Matches the repair floor in
    /// <see cref="ViewModels.UserSettings.CompleteInitialization"/>, so a dragged
    /// size is never one that file would silently rewrite on the next launch.
    /// </summary>
    private const int MinFlyoutWidth = 320;
    private const int MinFlyoutHeight = 400;

    /// <summary>When the flyout was last hidden, for the tray-click toggle below.</summary>
    private long _hiddenAtTicks;

    /// <summary>When it was last shown; see <see cref="SettleMs"/>.</summary>
    private long _shownAtTicks;

    /// <summary>
    /// How long after opening the flyout refuses to light-dismiss.
    ///
    /// Activation does not settle instantly: the window is shown, activated and
    /// then asked for the foreground, and Windows can deliver a Deactivated in the
    /// middle of that. Without this grace the flyout answers that transient by
    /// closing itself, which is a flyout that vanishes the instant it appears and
    /// cannot be used at all. Nobody clicks away inside this window, so the only
    /// dismissal it can swallow is one the user did not mean.
    /// </summary>
    private const long SettleMs = 500;

    /// <summary>How long after a dismiss a tray click still counts as part of it.
    /// Long enough to cover the gap between losing focus and the click arriving,
    /// short enough that a deliberate second click still opens the flyout.</summary>
    private const long ReopenSuppressionMs = 500;

    public static AppFlyout? GetCurrent() => _instance;

    /// <summary>Build the flyout and start loading the page, without showing it.</summary>
    public static void EnsureCreated()
    {
        if (_instance != null) return;
        _instance = new AppFlyout();
    }

    public static void Show()
    {
        EnsureCreated();
        _instance?.ShowNearTray();
    }

    public static void Hide()
    {
        if (_instance is { _visible: true }) _instance.HideFlyout("Hide() called");
    }

    /// <summary>
    /// Wake the hidden page just long enough to refresh the display-only widget
    /// snapshot. The page still owns the Upcoming selection and formatting rules.
    /// </summary>
    public static void RefreshWidgetSnapshot()
    {
        EnsureCreated();
        _instance?.RequestWidgetSnapshot();
    }

    /// <summary>
    /// Tray left-click: open if closed, close if open.
    ///
    /// The subtlety is that clicking the tray icon *while the flyout is open*
    /// deactivates it, so light dismiss has already hidden it by the time the click
    /// message arrives: `_visible` reads false and a naive toggle would reopen the
    /// window the user was trying to dismiss. So a click landing immediately after a
    /// dismiss is treated as the closing half of that same gesture and does nothing.
    ///
    /// Only <see cref="Toggle"/> suppresses. <see cref="Show"/> (the tray menu, a
    /// second launch) is an explicit request and always opens.
    /// </summary>
    public static void Toggle()
    {
        EnsureCreated();
        if (_instance == null) return;

        if (_instance._visible && !_instance._signedIn)
        {
            _instance.ShowSignInWindow();
            return;
        }

        if (_instance._visible)
        {
            // A DOUBLE-click on the tray icon delivers LBUTTONUP, LBUTTONDBLCLK,
            // LBUTTONUP, so the second "up" toggles closed the window the first one
            // just opened, and the flyout appears and vanishes. `ReopenSuppressionMs`
            // below guards the mirror case (hide, then click) but not this one.
            // Nobody deliberately closes a flyout within half a second of opening it.
            if (Environment.TickCount64 - _instance._shownAtTicks < SettleMs) return;
            _instance.HideFlyout("tray click while open");
            return;
        }

        if (Environment.TickCount64 - _instance._hiddenAtTicks < ReopenSuppressionMs)
        {
            // Light dismiss already closed it as part of this same click. Clear the
            // stamp so the next click opens normally rather than being swallowed too.
            _instance._hiddenAtTicks = 0;
            return;
        }

        _instance.ShowNearTray();
    }

    public static void Reload() => _instance?.NavigateToApp();

    /// <summary>
    /// Move the session to the public address and load it there, the same switch the
    /// Connection page makes when the user saves a server: the setting changes, then the
    /// flyout reloads. Notifications follow on their next reconnect, since they read the
    /// server and the session cookie per call and the original address keeps answering
    /// meanwhile. Runs on the UI thread; a move that does not happen changes nothing.
    /// </summary>
    /// <param name="carry">The page's preferences fragment, already validated, or null.</param>
    private async Task MoveSessionAsync(string? carry)
    {
        if (!_webViewReady) return;
        bool moved;
        try
        {
            moved = await SessionMove.TryMoveAsync(WebView.CoreWebView2.CookieManager);
        }
        catch (Exception ex)
        {
            Logger.Warn(ex, "Session move failed");
            return;
        }
        if (moved) NavigateToApp(SessionMovePolicy.TargetUrl(carry));
    }

    /// <summary>
    /// Re-read the pin setting after the page changed it. The pin is the one
    /// setting with two controls (this title-bar toggle and the one on the page's
    /// Settings screen), so each has to answer the other, or the flyout ends up
    /// showing a pin state it is not honoring.
    /// </summary>
    private void SyncPinState() => PinButton.IsChecked = SettingsManager.Current.PinFlyout;

    /// <summary>
    /// Forget this PC's session: clears the WebView2 profile (cookies, storage, the
    /// service-worker cache) and reloads, which lands the user back on sign-in.
    /// Nothing server-side is touched: this is a local sign-out, not an account
    /// action. Returns false when the WebView isn't up yet and there is nothing to
    /// clear, so the caller can say so rather than claiming success.
    /// </summary>
    public static async Task<bool> ClearBrowsingDataAsync()
    {
        var instance = _instance;
        if (instance is not { _webViewReady: true }) return false;
        try
        {
            instance.SetSignedIn(false);
            await instance.WebView.CoreWebView2.Profile.ClearBrowsingDataAsync();
            instance.NavigateToApp();
            return true;
        }
        catch (Exception ex)
        {
            Logger.Warn(ex, "Could not clear the WebView2 profile");
            return false;
        }
    }

    /// <summary>Really close it: only on app exit.</summary>
    public static void CloseForExit()
    {
        var instance = _instance;
        _instance = null;
        instance?.Close();
    }

    /// <summary>
    /// The session cookie for the app origin, formatted as a `Cookie:` header, or
    /// null when the WebView isn't up or the user is signed out.
    ///
    /// <para>This is how the optional toast feature authenticates without holding a
    /// credential of its own: the session lives in the WebView2 profile (the
    /// browser's own store) and is borrowed per call, so a refreshed session is
    /// picked up automatically and a sign-out simply makes this return null. Never
    /// cache the result; that would outlive the session it came from.</para>
    ///
    /// <para>CookieManager is apartment-bound, so this hops to the flyout's UI
    /// thread and back regardless of which thread asks.</para>
    /// </summary>
    public static Task<string?> GetSessionCookieAsync()
    {
        var instance = _instance;
        if (instance is not { _webViewReady: true }) return Task.FromResult<string?>(null);

        var completion = new TaskCompletionSource<string?>();
        bool queued = instance.DispatcherQueue.TryEnqueue(async () =>
        {
            try
            {
                var cookies = await instance.WebView.CoreWebView2.CookieManager
                    .GetCookiesAsync(SettingsManager.Current.EffectiveServerUrl);
                var header = string.Join("; ", cookies.Select(c => $"{c.Name}={c.Value}"));
                completion.TrySetResult(header.Length == 0 ? null : header);
            }
            catch (Exception ex)
            {
                Logger.Warn(ex, "Could not read the session cookie from the WebView2 profile");
                completion.TrySetResult(null);
            }
        });
        if (!queued) completion.TrySetResult(null);
        return completion.Task;
    }

    /// <summary>
    /// Open the flyout on one reminder's detail view, where a toast body click
    /// lands.
    ///
    /// <para>Sent as a page message rather than a navigation: the host does not own
    /// the app's routes, and re-navigating the WebView would throw away the page
    /// state and the user's place in it. The page decides what the path means
    /// (`apps/web/src/native/desktopBridge.ts`), the same way it already owns Back.</para>
    /// </summary>
    public static void NavigateToReminder(string reminderId) =>
        // Ids are server-minted cuids, but this string ends up inside JSON that the
        // page will act on, so it is escaped rather than trusted.
        NavigateTo("/reminders/" + Uri.EscapeDataString(reminderId));

    /// <summary>
    /// Ask the page to show one of its own screens.
    ///
    /// Held until the page says it is listening, rather than posted and lost.
    /// `_webViewReady` is not that moment: it is set the instant the control is
    /// built, before the page has even navigated, let alone mounted and subscribed.
    /// Both callers are explicit user requests (a toast click, and the settings
    /// window's "Open Persistent settings") and a message posted into a page with
    /// no listener leaves the user on whatever screen they were last on, with
    /// nothing to say the button did anything. Only the latest is kept: two requests
    /// inside that window still mean one destination.
    /// </summary>
    public static void NavigateTo(string path)
    {
        var instance = _instance;
        if (instance == null) return;
        if (!instance._pageListening)
        {
            instance._pendingPath = path;
            return;
        }
        instance.DispatcherQueue.TryEnqueue(() => instance.PostNavigate(path));
    }

    /// <summary>
    /// Post a message to the page, but only while the loaded document is on the app's origin
    /// (gap #9): the flyout can also be showing Google's sign-in page. Returns whether it was sent.
    /// </summary>
    private bool PostToPage(string json)
    {
        if (!_webViewReady) return false;
        if (!IsAppUrl(WebView.CoreWebView2.Source))
        {
            Logger.Debug("Held a page message while another origin is loaded");
            return false;
        }
        WebView.CoreWebView2.PostWebMessageAsJson(json);
        return true;
    }

    private void PostNavigate(string path)
    {
        if (!_webViewReady) return;
        try
        {
            PostToPage(JsonSerializer.Serialize(new { type = "navigate", path }));
        }
        catch (Exception ex)
        {
            Logger.Warn(ex, "Could not ask the page to open {0}", path);
        }
    }

    private AppFlyout()
    {
        InitializeComponent();

        _hwnd = WindowNative.GetWindowHandle(this);
        _appWindow = AppWindow.GetFromWindowId(Microsoft.UI.Win32Interop.GetWindowIdFromWindow(_hwnd));
        // The settle window behind light dismiss and the early-close guard starts when
        // the user can first see the flyout, not when it was shown cloaked.
        _openingCloak = new CloakUntilPainted(_hwnd, DispatcherQueue, () => _shownAtTicks = Environment.TickCount64);
        // The sign-in window has a taskbar button and caption, so it needs the app's icon.
        _icon = new WindowIcon(_hwnd);
        _icon.Load(App.IconPath);
        ApplyWindowMode();
        _appWindow.Closing += (_, args) =>
        {
            if (_instance != this) return; // CloseForExit clears the instance first.
            args.Cancel = true;
            HideFlyout("window close button");
        };

        // Signed-out windows use the system caption. The signed-in presenter has
        // no non-client frame; its existing client strip handles moving.
        // Opaque chrome avoids acrylic gaps. Until the page sends its resolved
        // preference, initialize the frame and loading background from the OS.
        var systemForeground = new global::Windows.UI.ViewManagement.UISettings()
            .GetColorValue(global::Windows.UI.ViewManagement.UIColorType.Foreground);
        bool dark = systemForeground.R > 128;
        var background = dark
            ? global::Windows.UI.Color.FromArgb(255, 23, 23, 23)
            : global::Windows.UI.Color.FromArgb(255, 245, 245, 245);
        Classes.FlyoutAppearance.Apply(Root, WebView, _hwnd, dark, background);

        // Rounded corners ONLY. No manual DWMWA_BORDER_COLOR or DWMWA_CAPTION_COLOR:
        // the same convention the sibling tray app documents. Those attributes
        // colour a frame this window no longer has, and setting them was what
        // produced (and then thickened) the hairline they were meant to remove.
        int round = DWMWCP_ROUND;
        DwmSetWindowAttribute(_hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, ref round, sizeof(int));

        PinButton.IsChecked = SettingsManager.Current.PinFlyout;

        // The grips are invisible, so the cursor is the only thing that says they are
        // there. Set here rather than in XAML because `ProtectedCursor` is protected,
        // which is the whole reason ResizeGrip is its own type.
        ResizeHeightEdge.SetCursor(Microsoft.UI.Input.InputSystemCursorShape.SizeNorthSouth);
        ResizeWidthEdge.SetCursor(Microsoft.UI.Input.InputSystemCursorShape.SizeWestEast);
        ResizeCorner.SetCursor(Microsoft.UI.Input.InputSystemCursorShape.SizeNorthwestSoutheast);
        // ThemeManager owns only the separate settings window. The page owns
        // this frame's appearance and sends colors through the display-only bridge.

        _appWindow.Hide();
        Activated += OnActivated;
        Closed += OnClosed;
        Classes.StartupDiagnostics.Mark("Flyout window constructed");

        _ = InitializeWebViewAsync();
    }

    /// <summary>Keep sign-in in an ordinary window without replacing the warm WebView.</summary>
    private void SetSignedIn(bool signedIn)
    {
        _sessionTimer?.Stop();
        if (_signedIn == signedIn) return;
        _signedIn = signedIn;
        _dismissTimer?.Stop();
        StopOpeningAnimation();
        var previousState = WindowState;
        ApplyWindowMode();
        PlaceAfterModeChange(previousState);
        // Changing presenters can happen after focus has already left the sign-in
        // window. Windows need not deliver another Deactivated for that change.
        // Returning from the browser is different: the user is meant to see the result, even if
        // Windows kept the browser in front.
        if (_signedIn && _visible && !_returningFromBrowser) ScheduleDismissCheck(SettleMs);
        _returningFromBrowser = false;
        CancelBrowserSignIn();
        Logger.Info("Window presentation changed to {0}", signedIn ? "flyout" : "sign-in window");
    }

    private void ApplyWindowMode()
    {
        // A presenter swap keeps a minimized or maximized window that way, which the other
        // presentation must not inherit. Minimized first: it may restore to maximized.
        bool restored = false;
        if (WindowState == OverlappedPresenterState.Minimized)
        {
            ((OverlappedPresenter)_appWindow.Presenter).Restore(activateWindow: false);
            restored = true;
        }
        if (WindowState == OverlappedPresenterState.Maximized)
        {
            ((OverlappedPresenter)_appWindow.Presenter).Restore(activateWindow: false);
            restored = true;
        }
        // Restoring shows the window, so put a hidden one back.
        if (restored && !_visible) _appWindow.Hide();
        _appWindow.IsShownInSwitchers = !_signedIn;
        var presenter = _signedIn
            ? OverlappedPresenter.CreateForContextMenu()
            : OverlappedPresenter.Create();
        // Only the signed-in popup removes the frame. Its resize grips avoid
        // reintroducing the context-menu presenter's non-client border.
        presenter.SetBorderAndTitleBar(!_signedIn, !_signedIn);
        presenter.IsAlwaysOnTop = _signedIn;
        _appWindow.SetPresenter(presenter);
        TitleBar.Visibility = _signedIn ? Visibility.Visible : Visibility.Collapsed;
        SignedOutSettingsButton.Visibility = _signedIn ? Visibility.Collapsed : Visibility.Visible;
        ResizeHeightEdge.Visibility = _signedIn ? Visibility.Visible : Visibility.Collapsed;
        ResizeWidthEdge.Visibility = _signedIn ? Visibility.Visible : Visibility.Collapsed;
        ResizeCorner.Visibility = _signedIn ? Visibility.Visible : Visibility.Collapsed;
    }

    // ── WebView2 ────────────────────────────────────────────────────
    private async Task InitializeWebViewAsync()
    {
        try
        {
            // An explicit, stable user-data folder is what keeps the user signed in
            // across restarts (the session cookie lives there, in the browser's own
            // store) and lets the PWA's service worker cache render offline. Never
            // point this at a temp folder.
            Directory.CreateDirectory(SettingsManager.WebViewDataDirectory);
            // CreateWithOptionsAsync, not CreateAsync: in the WinRT projection the
            // latter is parameterless, so the folder would silently fall back to
            // the default profile beside the exe.
            var environment = await CoreWebView2Environment.CreateWithOptionsAsync(
                string.Empty, // empty = use the installed Evergreen runtime
                SettingsManager.WebViewDataDirectory,
                new CoreWebView2EnvironmentOptions());
            await WebView.EnsureCoreWebView2Async(environment);
        }
        catch (Exception ex)
        {
            // Overwhelmingly "the Evergreen runtime isn't installed", which is a
            // fixable user-facing condition, not a crash.
            Logger.Error(ex, "WebView2 could not be initialized");
            Classes.StartupDiagnostics.Mark($"WebView2 init failed: {ex.Message}");
            ShowError("WebView2 is unavailable", UiText.Get("Persistent needs the Microsoft Edge WebView2 runtime, which is missing or failed to start."));
            return;
        }

        var core = WebView.CoreWebView2;
        core.Settings.IsWebMessageEnabled = true;
        core.Settings.AreDevToolsEnabled = false;
        // Left enabled deliberately: the PWA has text fields, and cut/copy/paste
        // lives on this menu.
        core.Settings.AreDefaultContextMenusEnabled = true;
        core.Settings.IsStatusBarEnabled = false;

        core.WebMessageReceived += OnWebMessageReceived;
        core.NavigationStarting += OnNavigationStarting;
        core.NewWindowRequested += OnNewWindowRequested;
        core.NavigationCompleted += OnNavigationCompleted;
        // A new document (including the page reloading itself after a web update) has not
        // subscribed yet; hold navigate and widget refreshes until its pageReady (gap #13).
        core.ContentLoading += (_, _) => _pageListening = false;
        core.ProcessFailed += OnProcessFailed;

        _webViewReady = true;
        NavigateToApp();
    }

    /// <summary>
    /// Load the app from the configured server, signed-out window first until the page says
    /// otherwise.
    /// </summary>
    /// <param name="url">
    /// A page on the configured server to load instead of its root: only the session move
    /// passes one, to carry the device preferences in its fragment.
    /// </param>
    private void NavigateToApp(string? url = null)
    {
        if (!_webViewReady) return;
        AwaitSessionConfirmation();
        CancelBrowserSignIn();
        HideError();
        // The page about to be replaced is the one that was listening; the next one
        // has not subscribed yet and says so itself when it has.
        _pageListening = false;
        try
        {
            WebView.CoreWebView2.Navigate(url ?? SettingsManager.Current.EffectiveServerUrl);
        }
        catch (Exception ex)
        {
            Logger.Warn(ex, "Navigation to the app URL failed");
            ShowError("Can't reach Persistent", SettingsManager.Current.EffectiveServerUrl);
        }
    }

    /// <summary>
    /// Messages from the page. Shape is defined by
    /// `apps/web/src/native/desktopBridge.ts`; anything else is ignored rather than
    /// trusted, since web content is not a privileged caller.
    /// </summary>
    private void OnWebMessageReceived(CoreWebView2 sender, CoreWebView2WebMessageReceivedEventArgs args)
    {
        // Only ever act on messages from our own origin.
        if (!IsAppUrl(args.Source)) return;

        try
        {
            using var document = JsonDocument.Parse(args.WebMessageAsJson);
            var root = document.RootElement;
            if (!root.TryGetProperty("type", out var type)) return;

            switch (type.GetString())
            {
                case "locale":
                    if (root.TryGetProperty("locale", out var locale)) UiText.Apply(locale);
                    break;
                case "appearance":
                    if (!Classes.FlyoutAppearance.TryRead(root, out bool dark, out var background))
                    {
                        Logger.Warn("Ignoring an invalid appearance message");
                        break;
                    }
                    DispatcherQueue.TryEnqueue(() => Classes.FlyoutAppearance.Apply(Root, WebView, _hwnd, dark, background));
                    break;
                // Back ran out of hierarchy to walk; the flyout's equivalent of
                // Back leaving the app on Android.
                // A close arriving in the first moments of opening is not the user
                // pressing Back to leave: it is the page reacting to the open
                // itself. That happened for real: a bundle whose host-message
                // handler fell through treated the host's `checkForUpdate` (posted
                // on every resume) as a Back press, and Back from the root screen
                // asks the host to close. The flyout then shut instantly on every
                // open, which also stopped the page ever staying up long enough to
                // fetch the fixed bundle: the app wedged itself. The host refusing
                // an instant close breaks that loop, whatever the page happens to
                // be running.
                case "close":
                    DispatcherQueue.TryEnqueue(() =>
                    {
                        if (Environment.TickCount64 - _shownAtTicks < SettleMs)
                        {
                            Logger.Warn("Ignoring a close request {0}ms after opening - the page may be a stale build",
                                Environment.TickCount64 - _shownAtTicks);
                            return;
                        }
                        HideFlyout("page requested close");
                    });
                    break;

                // The page's host-message listener is attached, so anything held
                // back for it can go now. Posted on every mount, including after a
                // reload, which is why the pending path is cleared as it is sent.
                case "pageReady":
                    DispatcherQueue.TryEnqueue(() =>
                    {
                        _pageListening = true;
                        string? pending = _pendingPath;
                        _pendingPath = null;
                        if (pending != null) PostNavigate(pending);
                        if (_pendingWidgetRefresh) PostWidgetRefresh();
                    });
                    break;

                // The page has presented a frame since it became visible again, so the
                // image left from before the flyout hid is gone; see CloakUntilPainted.
                case "foregroundPainted":
                    DispatcherQueue.TryEnqueue(() => _openingCloak.Reveal());
                    break;

                case "widgetSnapshot":
                    if (!root.TryGetProperty("snapshot", out var widgetSnapshot)) break;
                    var snapshot = widgetSnapshot.Clone();
                    DispatcherQueue.TryEnqueue(() => StoreWidgetSnapshot(snapshot));
                    break;

                case "signedIn":
                    DispatcherQueue.TryEnqueue(() => SetSignedIn(true));
                    break;

                // The signed-out page asking to sign in through the system browser.
                case "startBrowserSignIn":
                    DispatcherQueue.TryEnqueue(() => _ = SignInWithBrowserAsync());
                    break;

                case "signedOut":
                    DispatcherQueue.TryEnqueue(() => SetSignedIn(false));
                    Notifications.NotificationService.UserSignedOut();
                    break;

                // The page's Settings screen showing this app's own settings; see
                // `Classes/Settings/HostSettings.cs`.
                case "getHostSettings":
                    DispatcherQueue.TryEnqueue(() => _ = PostHostSettingsAsync());
                    break;

                case "setHostSettings":
                    if (!root.TryGetProperty("settings", out var patch)) break;
                    // Cloned, because `document` is disposed the moment this handler
                    // returns, long before the apply below gets to read it.
                    var settings = patch.Clone();
                    DispatcherQueue.TryEnqueue(() => _ = ApplyHostSettingsAsync(settings));
                    break;

                // The page on the original address asking this PC to move its session to the
                // public one (SessionMove). The target is fixed by the host, never taken from
                // the page; an unreadable carry is dropped and the session still moves.
                case "moveOrigin":
                    string? carry = root.TryGetProperty("carry", out var carryValue) && carryValue.ValueKind == JsonValueKind.String
                        ? SessionMovePolicy.ValidCarry(carryValue.GetString())
                        : null;
                    DispatcherQueue.TryEnqueue(() => _ = MoveSessionAsync(carry));
                    break;

                // The page asking for the native window, which still owns the server
                // address and About. Hidden afterwards for the same reason the old
                // cog did it: the window would otherwise open behind a flyout that
                // is always on top.
                case "openHostSettings":
                    DispatcherQueue.TryEnqueue(() =>
                    {
                        MainWindow.ShowSettings();
                        HideFlyout("page asked for the settings window");
                    });
                    break;
            }
        }
        catch (Exception ex)
        {
            Logger.Warn(ex, "Ignoring an unparseable web message");
        }
    }

    /// <summary>
    /// Keep app navigation inside the flyout and send everything else to the real
    /// browser: a tray flyout is the wrong place to land on GitHub or a privacy
    /// policy. Google's sign-in origin is the deliberate exception.
    /// </summary>
    private void OnNavigationStarting(CoreWebView2 sender, CoreWebView2NavigationStartingEventArgs args)
    {
        if (IsAppUrl(args.Uri) || IsSignInUrl(args.Uri)) return;
        args.Cancel = true;
        OpenExternally(args.Uri);
    }

    /// <summary>
    /// Popups. Sign in with Google works by opening a popup that posts the
    /// credential back to the opener (the server sets
    /// `Cross-Origin-Opener-Policy: same-origin-allow-popups` for exactly this), so
    /// that one must stay in-app: handing it to the default browser breaks the
    /// hand-back and sign-in silently fails. Everything else opens externally.
    /// </summary>
    private void OnNewWindowRequested(CoreWebView2 sender, CoreWebView2NewWindowRequestedEventArgs args)
    {
        if (IsSignInUrl(args.Uri)) return; // leave Handled=false: WebView2 makes the popup itself
        args.Handled = true;
        OpenExternally(args.Uri);
    }

    private void OnNavigationCompleted(CoreWebView2 sender, CoreWebView2NavigationCompletedEventArgs args)
    {
        if (args.IsSuccess)
        {
            HideError();
            return;
        }

        // A cancelled navigation is our own doing (an external link), not a failure.
        if (args.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled) return;

        Logger.Warn("Navigation failed: {Status}", args.WebErrorStatus);
        ShowError("Can't reach Persistent", $"{SettingsManager.Current.EffectiveServerUrl} ({args.WebErrorStatus})");
    }

    private void OnProcessFailed(CoreWebView2 sender, CoreWebView2ProcessFailedEventArgs args)
    {
        Logger.Error("WebView2 process failed: {Kind}", args.ProcessFailedKind);
        ShowError("Persistent stopped responding", UiText.Get("The embedded browser process ended. Reload to start it again."));
    }

    private static bool IsAppUrl(string? uri) =>
        FlyoutUrlPolicy.IsAppUrl(uri, SettingsManager.Current.EffectiveServerUrl);

    private static bool IsSignInUrl(string? uri) => FlyoutUrlPolicy.IsSignInUrl(uri);

    /// <summary>Hand an https link to the default browser; any other scheme is dropped (gap #10).</summary>
    private static void OpenExternally(string uri)
    {
        if (!FlyoutUrlPolicy.IsBrowserUrl(uri))
        {
            Logger.Info("Dropped a link that is not https: {Uri}", uri);
            return;
        }
        try
        {
            Process.Start(new ProcessStartInfo(uri) { UseShellExecute = true });
        }
        catch (Exception ex)
        {
            Logger.Warn(ex, "Could not hand {Uri} to the default browser", uri);
        }
    }

    private void ShowError(string title, string detail)
    {
        // The flyout's frame has no route to the server address; the regular window does.
        SetSignedIn(false);
        Classes.Localize.SetText(ErrorTitle, title);
        ErrorDetail.Text = detail;
        ErrorPanel.Visibility = Visibility.Visible;
        WebView.Visibility = Visibility.Collapsed;
        _sleptWhileHidden = false;
    }

    private void HideError()
    {
        ErrorPanel.Visibility = Visibility.Collapsed;
        WebView.Visibility = Visibility.Visible;
    }

    // ── Show / hide ─────────────────────────────────────────────────
    private void ShowNearTray()
    {
        if (!_signedIn)
        {
            ShowSignInWindow();
            return;
        }
        // Ask the shell for the real icon position. A cursor fallback still puts a
        // direct tray click on the correct monitor if Explorer cannot return the
        // rectangle, such as while it is rebuilding the notification area.
        if (!MainWindow.TryGetTrayIconCenter(out var anchor)) GetCursorPos(out anchor);
        var destination = OpeningRect(anchor);
        StopOpeningAnimation();
        // A WebView that slept while hidden still holds the image from before it hid,
        // so keep the window cloaked until the page has drawn over it. The first open
        // after launch has no such image and shows straight away.
        if (_webViewReady && _sleptWhileHidden) _openingCloak.Begin();
        bool animate = new global::Windows.UI.ViewManagement.UISettings().AnimationsEnabled;
        int offset = _anchorBottom ? 20 : -20;
        _appWindow.MoveAndResize(new global::Windows.Graphics.RectInt32(
            destination.X, destination.Y + (animate ? offset : 0),
            destination.Width, destination.Height));
        _visible = true;
        _shownAtTicks = Environment.TickCount64;
        SetWebViewIdle(false);
        Activate();
        TakeForeground();
        WebView.Focus(Microsoft.UI.Xaml.FocusState.Programmatic);
        if (animate) BeginOpeningAnimation(destination, offset);
        Logger.Info("Flyout shown");
        LogChromeMetrics();
    }

    /// <summary>Choose a location on the tray icon's monitor and keep a saved
    /// position visible when the monitor layout or display scaling has changed.</summary>
    private global::Windows.Graphics.RectInt32 OpeningRect(POINT anchor)
    {
        var trayRect = TrayRect(anchor);
        var settings = SettingsManager.Current;
        if (settings.FlyoutPlacement == "tray" ||
            (settings.FlyoutPlacement == "last" && !settings.HasFlyoutPosition)) return trayRect;

        var desired = settings.FlyoutPlacement == "last"
            ? new POINT { X = settings.FlyoutX, Y = settings.FlyoutY }
            : anchor;
        var mi = new MONITORINFOEX { cbSize = System.Runtime.InteropServices.Marshal.SizeOf<MONITORINFOEX>() };
        if (!GetMonitorInfo(MonitorFromPoint(desired, MONITOR_DEFAULTTONEAREST), ref mi)) return trayRect;

        // Size for the monitor the window is going to, which for "last" and "center"
        // need not be the tray icon's monitor or the one it was last shown on.
        var (width, height, _) = FittedSize(DpiAt(desired, _hwnd), mi);
        int x = settings.FlyoutPlacement == "center"
            ? mi.rcWork.Left + (mi.rcWork.Right - mi.rcWork.Left - width) / 2
            : settings.FlyoutX;
        int y = settings.FlyoutPlacement == "center"
            ? mi.rcWork.Top + (mi.rcWork.Bottom - mi.rcWork.Top - height) / 2
            : settings.FlyoutY;
        return new global::Windows.Graphics.RectInt32(
            Math.Clamp(x, mi.rcWork.Left, mi.rcWork.Right - width),
            Math.Clamp(y, mi.rcWork.Top, mi.rcWork.Bottom - height), width, height);
    }

    /// <summary>Slide the complete window, including WebView2, into place. Moving
    /// only the XAML root makes the browser surface paint a frame behind the chrome.</summary>
    private void BeginOpeningAnimation(global::Windows.Graphics.RectInt32 destination, int offset)
    {
        var elapsed = Stopwatch.StartNew();
        EventHandler<object>? frame = null;
        frame = (_, _) =>
        {
            if (!_visible || _openingFrame != frame) return;

            double progress = Math.Clamp(elapsed.Elapsed.TotalMilliseconds / 180, 0, 1);
            double eased = 1 - Math.Pow(1 - progress, 3);
            int y = destination.Y + (int)Math.Round(offset * (1 - eased));
            _appWindow.Move(new global::Windows.Graphics.PointInt32(destination.X, y));

            if (progress < 1) return;
            StopOpeningAnimation();
        };
        _openingFrame = frame;
        CompositionTarget.Rendering += frame;
    }

    /// <summary>Cancel pending motion before closing, reopening, or dragging.</summary>
    private void StopOpeningAnimation()
    {
        if (_openingFrame == null) return;
        CompositionTarget.Rendering -= _openingFrame;
        _openingFrame = null;
    }

    /// <summary>
    /// Where the flyout goes: the configured size in physical pixels, clamped to the
    /// work area, tucked into whichever corner is nearest the tray icon at
    /// <paramref name="anchor"/> and inset so it clears the taskbar.
    ///
    /// <para>The scale comes from the anchor's monitor, not this window: while hidden
    /// it still has the DPI of wherever it was last shown, so a display with
    /// different scaling would get the previous display's pixel size.</para>
    /// </summary>
    private global::Windows.Graphics.RectInt32 TrayRect(
        POINT anchor,
        bool? anchorRightOverride = null,
        bool? anchorBottomOverride = null)
    {
        var settings = SettingsManager.Current;
        uint dpi = DpiAt(anchor, _hwnd);

        int w = DisplayScale.ToPixels(settings.FlyoutWidth, dpi);
        int h = DisplayScale.ToPixels(settings.FlyoutHeight, dpi);

        var mi = new MONITORINFOEX { cbSize = System.Runtime.InteropServices.Marshal.SizeOf<MONITORINFOEX>() };
        int x = anchor.X, y = anchor.Y;
        if (GetMonitorInfo(MonitorFromPoint(anchor, MONITOR_DEFAULTTONEAREST), ref mi))
        {
            (w, h, int margin) = FittedSize(dpi, mi);
            int anchorX = anchor.X;
            int anchorY = anchor.Y;
            bool anchorRight = anchorRightOverride ??
                anchorX >= mi.rcMonitor.Left + (mi.rcMonitor.Right - mi.rcMonitor.Left) / 2;
            bool anchorBottom = anchorBottomOverride ??
                anchorY >= mi.rcMonitor.Top + (mi.rcMonitor.Bottom - mi.rcMonitor.Top) / 2;

            x = anchorRight ? mi.rcWork.Right - w - margin : mi.rcWork.Left + margin;
            y = anchorBottom ? mi.rcWork.Bottom - h - margin : mi.rcWork.Top + margin;
            _anchorRight = anchorRight;
            _anchorBottom = anchorBottom;
            ConfigureResizeGrips(anchorRight, anchorBottom);
        }

        return new global::Windows.Graphics.RectInt32(x, y, w, h);
    }

    /// <summary>
    /// The configured flyout size in physical pixels for a monitor at <paramref name="dpi"/>,
    /// and the 12-DIP inset at that scale. Never wider or taller than the work area less
    /// that inset on each side, or the flyout runs off small displays and the PWA's bottom
    /// nav becomes unreachable.
    /// </summary>
    private static (int Width, int Height, int Margin) FittedSize(uint dpi, MONITORINFOEX mi)
    {
        var settings = SettingsManager.Current;
        int margin = DisplayScale.ToPixels(12, dpi);
        int width = Math.Min(
            DisplayScale.ToPixels(settings.FlyoutWidth, dpi),
            mi.rcWork.Right - mi.rcWork.Left - margin * 2);
        int height = Math.Min(
            DisplayScale.ToPixels(settings.FlyoutHeight, dpi),
            mi.rcWork.Bottom - mi.rcWork.Top - margin * 2);
        return (width, height, margin);
    }

    /// <summary>
    /// Put the resize grips on the two edges away from the tray. Resizing then
    /// keeps the tray-side corner fixed, regardless of which taskbar edge Windows
    /// is using.
    /// </summary>
    private void ConfigureResizeGrips(bool anchorRight, bool anchorBottom)
    {
        ResizeWidthEdge.HorizontalAlignment = anchorRight
            ? Microsoft.UI.Xaml.HorizontalAlignment.Left
            : Microsoft.UI.Xaml.HorizontalAlignment.Right;
        ResizeWidthEdge.MovesLeftEdge = anchorRight;

        ResizeHeightEdge.VerticalAlignment = anchorBottom
            ? Microsoft.UI.Xaml.VerticalAlignment.Top
            : Microsoft.UI.Xaml.VerticalAlignment.Bottom;
        ResizeHeightEdge.MovesTopEdge = anchorBottom;

        ResizeCorner.HorizontalAlignment = ResizeWidthEdge.HorizontalAlignment;
        ResizeCorner.VerticalAlignment = ResizeHeightEdge.VerticalAlignment;
        ResizeCorner.MovesLeftEdge = anchorRight;
        ResizeCorner.MovesTopEdge = anchorBottom;
        ResizeCorner.SetCursor(anchorRight == anchorBottom
            ? Microsoft.UI.Input.InputSystemCursorShape.SizeNorthwestSoutheast
            : Microsoft.UI.Input.InputSystemCursorShape.SizeNortheastSouthwest);
    }

    /// <summary>
    /// Re-apply the size while the flyout is open, so changing it from the page
    /// takes effect in front of the user. The control now lives inside the very
    /// window it resizes: without this it would look like it did nothing until the
    /// next open.
    ///
    /// Anchored on the flyout's own centre rather than the cursor, unlike an open:
    /// nothing says the pointer is over this window when the setting changes, and
    /// the flyout should not hop monitors because the mouse was parked elsewhere.
    /// </summary>
    private void ApplyFlyoutSize()
    {
        if (!_visible || !_signedIn) return;
        var here = new POINT
        {
            X = _appWindow.Position.X + _appWindow.Size.Width / 2,
            Y = _appWindow.Position.Y + _appWindow.Size.Height / 2
        };
        if (SettingsManager.Current.FlyoutPlacement == "tray")
        {
            _appWindow.MoveAndResize(TrayRect(here, _anchorRight, _anchorBottom));
        }
        else
        {
            // Preserve the window's current location outside tray mode.
            var size = TrayRect(here, _anchorRight, _anchorBottom);
            _appWindow.Resize(new global::Windows.Graphics.SizeInt32(size.Width, size.Height));
            if (SettingsManager.Current.FlyoutPlacement == "last") SaveFlyoutPosition();
        }
    }

    // ── Host settings, shown on the page's own Settings screen ──────
    /// <summary>
    /// Send the page this app's settings. Posted in reply to its request, after
    /// every write, and whenever the host changes one of them itself, so the
    /// Settings screen can never show a value the host is not using.
    ///
    /// Silent when the WebView isn't up: the page asks again on mount, and a page
    /// that never hears back hides the section rather than showing dead controls.
    /// </summary>
    private async Task PostHostSettingsAsync()
    {
        if (!_webViewReady) return;
        try
        {
            string json = await HostSettings.BuildMessageJsonAsync();
            PostToPage(json);
        }
        catch (Exception ex)
        {
            Logger.Warn(ex, "Could not send the host settings to the page");
        }
    }

    /// <summary>
    /// Apply a settings patch from the page, act on the parts that need this window,
    /// then echo what the host actually holds.
    /// </summary>
    private async Task ApplyHostSettingsAsync(JsonElement patch)
    {
        try
        {
            var applied = await HostSettings.ApplyAsync(patch);
            if (applied.PinChanged) SyncPinState();
            if (applied.FlyoutSizeChanged) ApplyFlyoutSize();
            if (applied.FlyoutPlacementChanged && _visible && _signedIn)
            {
                if (!MainWindow.TryGetTrayIconCenter(out var anchor)) GetCursorPos(out anchor);
                _appWindow.MoveAndResize(OpeningRect(anchor));
            }
        }
        catch (Exception ex)
        {
            Logger.Warn(ex, "Could not apply the host settings the page sent");
        }
        // Echoed even after a failure, so the page shows what the host holds rather
        // than assuming its write landed.
        await PostHostSettingsAsync();
    }

    /// <summary>
    /// Record how much non-client area the window actually has.
    ///
    /// This window is meant to be entirely client area: every pixel painted by the
    /// app. A white strip along the top edge that survived removing the acrylic
    /// backdrop and then the extended title bar means something is still drawing
    /// chrome we do not control, and guessing at which attribute owns it has cost
    /// two rounds. The gap between the outer window rect and the client origin says
    /// it outright: a non-zero `top` is chrome, and its height identifies what.
    /// Logged once per open, to startup.log.
    /// </summary>
    private void LogChromeMetrics()
    {
        try
        {
            if (!GetWindowRect(_hwnd, out var outer)) return;
            if (!GetClientRect(_hwnd, out var client)) return;
            var origin = new POINT { X = 0, Y = 0 };
            if (!ClientToScreen(_hwnd, ref origin)) return;

            int top = origin.Y - outer.Top;
            int left = origin.X - outer.Left;
            int bottom = (outer.Bottom - outer.Top) - (client.Bottom - client.Top) - top;
            Classes.StartupDiagnostics.Mark(
                $"flyout chrome: window {outer.Right - outer.Left}x{outer.Bottom - outer.Top}, " +
                $"client {client.Right - client.Left}x{client.Bottom - client.Top}, " +
                $"non-client top={top} left={left} bottom={bottom}");
        }
        catch (Exception ex)
        {
            Logger.Debug(ex, "Could not measure window chrome");
        }
    }

    /// <summary>
    /// Hide the flyout, recording WHY.
    ///
    /// Logged at Info, not Debug, because `NLog.config` floors the file target at
    /// Info: a Debug line here exists only for an attached debugger, which is no
    /// use on a user's machine. Every caller passes a distinct reason: "it closes
    /// immediately" has several possible causes that look identical from outside
    /// (light dismiss, a second tray click, the page asking), and guessing between
    /// them has already cost two wrong fixes. The log should just say.
    /// </summary>
    private void HideFlyout(string reason)
    {
        StopOpeningAnimation();
        _openingCloak.Cancel();
        _visible = false;
        _hiddenAtTicks = Environment.TickCount64;
        _appWindow.Hide();
        SetWebViewIdle(true);
    }

    /// <summary>
    /// Put the WebView to sleep while the flyout is off-screen, and wake it on show.
    ///
    /// This is possible because no background feature consumes the page continuously.
    /// While the tray icon carried a due-count badge the page's `/ws` socket had to
    /// stay live to feed it, so the most that could be done was stop rendering;
    /// with the badge gone there is no reason to run a browser engine continuously
    /// for a window nobody is looking at. A widget refresh wakes it only briefly.
    ///
    /// Order matters: `TrySuspendAsync` refuses while the controller is visible, so
    /// collapse first. Suspending freezes JavaScript and timers and lets the
    /// renderer's memory be reclaimed; `Resume` restores the page as it was, so the
    /// user still reopens on the screen they left. The socket drops while suspended
    /// and the web client reconnects on resume, which it already handles: that is
    /// the same path as a laptop waking from sleep.
    /// </summary>
    private void SetWebViewIdle(bool idle)
    {
        try
        {
            if (!idle)
            {
                _sleptWhileHidden = false;
                WebView.Visibility = Visibility.Visible;
                if (_webViewReady && _suspended)
                {
                    WebView.CoreWebView2.Resume();
                    _suspended = false;
                }
                NudgeUpdateCheck();
                return;
            }

            WebView.Visibility = Visibility.Collapsed;
            _sleptWhileHidden = ErrorPanel.Visibility != Visibility.Visible;
            if (!_webViewReady || _suspended) return;
            _ = SuspendWebViewAsync();
        }
        catch (Exception ex)
        {
            // Purely an optimisation; never let it stop the flyout showing.
            Logger.Debug(ex, "Could not change the WebView idle state");
        }
    }

    /// <summary>
    /// Tell the page it has just been resumed, so it can look for a new build.
    ///
    /// This host is the worst case for service-worker updates: the WebView
    /// navigates once at startup and is never rebuilt, so the browser's
    /// on-navigation check happens exactly once in the life of the process, and
    /// suspending freezes the ~24h fallback timer too. Left alone, a tray app
    /// running for a fortnight would still be serving the bundle it started with.
    ///
    /// The page also listens for `visibilitychange`, which collapsing the
    /// controller is supposed to drive: this message exists because that link is
    /// the one part of the chain that cannot be verified outside Windows, and the
    /// page's check is idempotent, so saying it twice costs nothing.
    /// </summary>
    private void NudgeUpdateCheck()
    {
        if (!_webViewReady) return;
        try
        {
            PostToPage("{\"type\":\"checkForUpdate\"}");
        }
        catch (Exception ex)
        {
            // Worst case the page updates on the next restart, as it did before.
            Logger.Debug(ex, "Could not ask the page to check for an update");
        }
    }

    /// <summary>
    /// Resume the WebView without showing the flyout, then ask its authenticated
    /// app to refetch Upcoming. A timeout restores suspension if navigation,
    /// connectivity or sign-in prevents a reply.
    /// </summary>
    private void RequestWidgetSnapshot()
    {
        if (!_visible) SetWebViewIdle(false);
        _pendingWidgetRefresh = true;

        _widgetRefreshTimer ??= DispatcherQueue.CreateTimer();
        _widgetRefreshTimer.Stop();
        _widgetRefreshTimer.IsRepeating = false;
        _widgetRefreshTimer.Interval = TimeSpan.FromSeconds(15);
        _widgetRefreshTimer.Tick -= OnWidgetRefreshTimedOut;
        _widgetRefreshTimer.Tick += OnWidgetRefreshTimedOut;
        _widgetRefreshTimer.Start();

        if (_pageListening) PostWidgetRefresh();
    }

    /// <summary>Post the refresh only after the page has announced its listener.</summary>
    private void PostWidgetRefresh()
    {
        if (!_webViewReady || !_pageListening) return;

        try
        {
            if (PostToPage("{\"type\":\"refreshWidgetSnapshot\"}")) _pendingWidgetRefresh = false;
        }
        catch (Exception ex)
        {
            Logger.Debug(ex, "Could not ask the page to refresh the widget snapshot");
        }
    }

    /// <summary>Validate and persist one web-produced snapshot, then restore idle state.</summary>
    private void StoreWidgetSnapshot(JsonElement element)
    {
        try
        {
            if (!WidgetSnapshotStorage.TryParse(element, out var snapshot))
            {
                Logger.Warn("Ignoring an invalid widget snapshot from the page");
                return;
            }

            WidgetSnapshotStorage.Save(snapshot);
            Logger.Info("Widget snapshot updated with {0} upcoming reminders", snapshot.Items.Count);
        }
        catch (Exception ex)
        {
            Logger.Warn(ex, "Could not store the widget snapshot");
        }
        finally
        {
            _widgetRefreshTimer?.Stop();
            if (!_visible) SetWebViewIdle(true);
        }
    }

    /// <summary>Restore suspension after an unanswered background refresh.</summary>
    private void OnWidgetRefreshTimedOut(
        Microsoft.UI.Dispatching.DispatcherQueueTimer sender,
        object args)
    {
        sender.Stop();
        _pendingWidgetRefresh = false;
        if (!_visible) SetWebViewIdle(true);
        Logger.Debug("Widget snapshot refresh timed out");
    }

    /// <summary>
    /// Suspend once the controller has actually gone invisible. Failure is fine:
    /// the page simply keeps running, which is what it did before.
    /// </summary>
    private async Task SuspendWebViewAsync()
    {
        try
        {
            _suspended = await WebView.CoreWebView2.TrySuspendAsync();
        }
        catch (Exception ex)
        {
            Logger.Debug(ex, "Could not suspend the WebView");
            _suspended = false;
        }
    }

    /// <summary>
    /// Light dismiss, done by hand.
    ///
    /// The obvious version (hide on any Deactivated) is wrong here: focus moving
    /// into the hosted WebView2 can surface as a top-level deactivation, which would
    /// close the flyout the instant the user clicked into the page. So re-check on
    /// the next dispatcher turn (by which time the foreground window has actually
    /// settled) and stay open if the foreground window is still ours.
    /// </summary>
    /// <summary>
    /// Light dismiss: close when focus genuinely leaves the flyout.
    ///
    /// Two things stop this from closing a flyout the user is still opening. The
    /// re-check on the next dispatcher turn is for focus moving *into* the hosted
    /// WebView2, which can surface as a top-level deactivation; by then the
    /// foreground window has settled and is still us. <see cref="SettleMs"/> is for
    /// the opening itself: showing, activating and taking the foreground is not
    /// atomic, and a Deactivated arriving mid-sequence used to close the window
    /// immediately, every time.
    /// </summary>
    private void OnActivated(object sender, WindowActivatedEventArgs args)
    {
        if (args.WindowActivationState != WindowActivationState.Deactivated) return;
        if (!_signedIn || SettingsManager.Current.PinFlyout) return;
        if (!_visible) return;
        // Never dismiss mid-resize. The drag repeatedly moves and resizes the window,
        // and closing it out from under the pointer would end the gesture by making
        // the thing being dragged disappear.
        if (_resizing) return;
        // Deferred until the window has settled, NOT dropped.
        //
        // Dropping it is what left the flyout stuck open: click away within the first
        // half-second of opening and this returned, and because the window was
        // already deactivated by that click, no second Deactivated was ever coming.
        // Nothing re-asked the question, so it stayed open however many times the
        // user clicked outside it. The delay only decides WHEN to look; the
        // foreground test below is what actually answers, and it is just as correct
        // late as it would have been early.
        long sinceShown = Environment.TickCount64 - _shownAtTicks;
        ScheduleDismissCheck(sinceShown < SettleMs ? SettleMs - sinceShown : 0);
    }

    /// <summary>
    /// Ask <see cref="CheckLightDismiss"/> again in <paramref name="delayMs"/>. One
    /// timer, restarted: several deactivations in quick succession are the same
    /// question, and only the last answer matters.
    /// </summary>
    private void ScheduleDismissCheck(long delayMs)
    {
        if (_dismissTimer == null)
        {
            _dismissTimer = DispatcherQueue.CreateTimer();
            _dismissTimer.IsRepeating = false;
            _dismissTimer.Tick += (timer, _) =>
            {
                timer.Stop();
                CheckLightDismiss();
            };
        }
        _dismissTimer.Stop();
        // Zero would never tick; 1ms is still the next turn of the loop, which is
        // what the original code used a plain enqueue for.
        _dismissTimer.Interval = TimeSpan.FromMilliseconds(Math.Max(delayMs, 1));
        _dismissTimer.Start();
    }

    /// <summary>
    /// Close if focus has genuinely left the flyout. Focus moving *into* the hosted
    /// WebView2 can surface as a top-level deactivation, so the question is not "did
    /// we deactivate" but "is the foreground window still ours".
    /// </summary>
    private void CheckLightDismiss()
    {
        if (!_signedIn || !_visible || SettingsManager.Current.PinFlyout || _resizing) return;
        IntPtr foreground = GetForegroundWindow();
        if (foreground != IntPtr.Zero && GetAncestor(foreground, GA_ROOT) == _hwnd) return;
        // Logged because a flyout that closes when it shouldn't is invisible in
        // every other way: this names the window that took the foreground, which
        // is the only thing that distinguishes "the user clicked away" from
        // "we never had focus in the first place".
        Logger.Info("Light dismiss: foreground={0:X} root={1:X} self={2:X}",
            foreground.ToInt64(),
            foreground == IntPtr.Zero ? 0 : GetAncestor(foreground, GA_ROOT).ToInt64(),
            _hwnd.ToInt64());
        HideFlyout("light dismiss");
    }

    /// <summary>
    /// Actually get the foreground, which a plain <c>SetForegroundWindow</c> often
    /// cannot from a tray app.
    ///
    /// Windows only lets the foreground process (or the one that owns the latest
    /// input) set it; a tray click leaves the shell foreground, so the call returns
    /// false and the flyout comes up unfocused, which the light-dismiss check then
    /// reads as "focus is elsewhere" and closes. Attaching to the foreground
    /// thread's input queue for the duration lifts the restriction.
    /// </summary>
    private void TakeForeground()
    {
        try
        {
            if (SetForegroundWindow(_hwnd)) return;

            IntPtr foreground = GetForegroundWindow();
            uint foregroundThread = foreground == IntPtr.Zero ? 0 : GetWindowThreadProcessId(foreground, out _);
            uint self = GetCurrentThreadId();
            if (foregroundThread == 0 || foregroundThread == self)
            {
                Logger.Debug("Could not take the foreground and have no thread to attach to");
                return;
            }

            if (!AttachThreadInput(foregroundThread, self, true))
            {
                Logger.Debug("AttachThreadInput refused; the flyout may open without focus");
                return;
            }
            try
            {
                BringWindowToTop(_hwnd);
                if (!SetForegroundWindow(_hwnd)) Logger.Debug("SetForegroundWindow still refused after attaching");
            }
            finally
            {
                AttachThreadInput(foregroundThread, self, false);
            }
        }
        catch (Exception ex)
        {
            // Never let focus plumbing stop the window appearing.
            Logger.Warn(ex, "Taking the foreground failed");
        }
    }

    private void OnClosed(object sender, WindowEventArgs args)
    {
        _icon.Dispose();
        if (_instance == this) _instance = null;
    }

    // ── Chrome handlers ─────────────────────────────────────────────
    private void SignedOutSettingsButton_Click(object sender, RoutedEventArgs e) => MainWindow.ShowSettings();

    private void PinButton_Click(object sender, RoutedEventArgs e)
    {
        SettingsManager.Current.PinFlyout = PinButton.IsChecked == true;
        SettingsManager.SaveSettings();
        // The page's Settings screen offers the same pin, so tell it what happened.
        _ = PostHostSettingsAsync();
    }

    /// <summary>
    /// Close the flyout. An explicit close, so unlike light dismiss it ignores the
    /// pin: pinning says "don't vanish when I click elsewhere", not "refuse to shut".
    /// </summary>
    private void CloseButton_Click(object sender, RoutedEventArgs e) => HideFlyout("close button");

    private void BrowserButton_Click(object sender, RoutedEventArgs e)
    {
        MainWindow.OpenInBrowser();
        HideFlyout("opened in browser");
    }

    /// <summary>
    /// The error panel's way into the native settings window. Same sequence as the
    /// page's own "More Windows app settings" button, and the only one available
    /// when the page is the thing that is broken.
    /// </summary>
    private void ErrorSettingsButton_Click(object sender, RoutedEventArgs e)
    {
        MainWindow.ShowSettings();
        HideFlyout("error panel asked for the settings window");
    }

    private void RetryButton_Click(object sender, RoutedEventArgs e) => NavigateToApp();

    /// <summary>
    /// Ask the page to go back one level in its own hierarchy.
    ///
    /// Deliberately a message rather than `CoreWebView2.GoBack()`: browser history
    /// is the trail of every hop the user made, which is exactly the model the app
    /// rejected on Android (see `native/useNativeBack.ts`). The page walks its
    /// screen hierarchy instead and tells us if it ran out, at which point it asks
    /// for the flyout to close.
    /// </summary>
    private void BackButton_Click(object sender, RoutedEventArgs e)
    {
        if (!_webViewReady) return;
        try
        {
            PostToPage("{\"type\":\"back\"}");
        }
        catch (Exception ex)
        {
            Logger.Warn(ex, "Could not post the back message");
        }
    }

    // ── Drag the frameless header ──────────────────────────────────
    /// <summary>Move from physical cursor coordinates so the shifting window
    /// never changes the drag's frame of reference.</summary>
    private void TitleBar_PointerPressed(object sender, PointerRoutedEventArgs e)
    {
        StopOpeningAnimation();
        GetCursorPos(out _moveStartCursor);
        _moveStartPosition = new POINT { X = _appWindow.Position.X, Y = _appWindow.Position.Y };
        _moved = false;
        _moving = TitleBar.CapturePointer(e.Pointer);
        e.Handled = true;
    }

    private void TitleBar_PointerMoved(object sender, PointerRoutedEventArgs e)
    {
        if (!_moving) return;
        GetCursorPos(out var cursor);
        int x = _moveStartPosition.X + cursor.X - _moveStartCursor.X;
        int y = _moveStartPosition.Y + cursor.Y - _moveStartCursor.Y;
        if (x == _appWindow.Position.X && y == _appWindow.Position.Y) return;

        // Do not clamp to the pointer's current monitor during the drag. That
        // would teleport the flyout across the boundary between two screens.
        // OpeningRect repairs saved coordinates if the display layout later changes.
        _appWindow.MoveAndResize(new global::Windows.Graphics.RectInt32(
            x, y, _appWindow.Size.Width, _appWindow.Size.Height));
        _moved = true;
        e.Handled = true;
    }

    /// <summary>Remember the location even in tray or center mode, so choosing
    /// "Where I left it" later uses the place the user actually dragged to.</summary>
    private void TitleBar_PointerReleased(object sender, PointerRoutedEventArgs e)
    {
        if (!_moving) return;
        _moving = false;
        TitleBar.ReleasePointerCapture(e.Pointer);
        if (_moved)
        {
            SaveFlyoutPosition();
        }
        e.Handled = true;
    }

    /// <summary>Persist the current physical position after a move or a size
    /// change that should become the next saved-position opening.</summary>
    private void SaveFlyoutPosition()
    {
        var settings = SettingsManager.Current;
        settings.FlyoutX = _appWindow.Position.X;
        settings.FlyoutY = _appWindow.Position.Y;
        settings.HasFlyoutPosition = true;
        SettingsManager.SaveSettings();
    }

    private void TitleBar_PointerCaptureLost(object sender, PointerRoutedEventArgs e) =>
        TitleBar_PointerReleased(sender, e);

    // ── Drag to resize ──────────────────────────────────────────────
    /// <summary>
    /// Resizing is implemented against <see cref="AppWindow.MoveAndResize"/> rather
    /// than by making the presenter resizable, because the system version costs a
    /// frame this window is specifically built not to have (see the presenter note
    /// in the constructor). The price is doing the arithmetic here.
    ///
    /// <para>The corner nearest the tray is held still. Which two edges move is
    /// assigned when the flyout is positioned, so this remains true for taskbars
    /// on the top, bottom, left, or right.</para>
    /// </summary>
    private void Grip_PointerPressed(object sender, PointerRoutedEventArgs e)
    {
        if (sender is not Controls.ResizeGrip grip) return;
        GetCursorPos(out _resizeStartCursor);
        _resizeStartRect = new global::Windows.Graphics.RectInt32(
            _appWindow.Position.X, _appWindow.Position.Y, _appWindow.Size.Width, _appWindow.Size.Height);
        _resizing = grip.CapturePointer(e.Pointer);
        e.Handled = true;
    }

    private void Grip_PointerMoved(object sender, PointerRoutedEventArgs e)
    {
        if (!_resizing || sender is not Controls.ResizeGrip grip) return;

        // Screen coordinates from the OS, not from the event. The window moves out
        // from under the pointer as it is dragged, so an element-relative position
        // is measured against a frame of reference that is itself moving, and the
        // drag runs away from the cursor.
        GetCursorPos(out var cursor);

        uint dpi = GetDpiForWindow(_hwnd);
        double scale = dpi / 96.0;
        int width = _resizeStartRect.Width;
        int height = _resizeStartRect.Height;
        if (grip.ResizesWidth)
        {
            int delta = cursor.X - _resizeStartCursor.X;
            width = Math.Max(
                (int)Math.Ceiling(MinFlyoutWidth * scale),
                _resizeStartRect.Width + (grip.MovesLeftEdge ? -delta : delta));
        }
        if (grip.ResizesHeight)
        {
            int delta = cursor.Y - _resizeStartCursor.Y;
            height = Math.Max(
                (int)Math.Ceiling(MinFlyoutHeight * scale),
                _resizeStartRect.Height + (grip.MovesTopEdge ? -delta : delta));
        }

        // Never past the edge of the work area, for the same reason the opening size
        // is clamped: a flyout taller than the screen puts the PWA's bottom nav off
        // the bottom of it, and dragging is the easiest way to get there.
        var mi = new MONITORINFOEX { cbSize = System.Runtime.InteropServices.Marshal.SizeOf<MONITORINFOEX>() };
        if (GetMonitorInfo(MonitorFromPoint(cursor, MONITOR_DEFAULTTONEAREST), ref mi))
        {
            width = Math.Min(width, grip.MovesLeftEdge
                ? _resizeStartRect.X + _resizeStartRect.Width - mi.rcWork.Left
                : mi.rcWork.Right - _resizeStartRect.X);
            height = Math.Min(height, grip.MovesTopEdge
                ? _resizeStartRect.Y + _resizeStartRect.Height - mi.rcWork.Top
                : mi.rcWork.Bottom - _resizeStartRect.Y);
        }

        int x = grip.MovesLeftEdge
            ? _resizeStartRect.X + _resizeStartRect.Width - width
            : _resizeStartRect.X;
        int y = grip.MovesTopEdge
            ? _resizeStartRect.Y + _resizeStartRect.Height - height
            : _resizeStartRect.Y;
        _appWindow.MoveAndResize(new global::Windows.Graphics.RectInt32(
            x, y, width, height));
        e.Handled = true;
    }

    /// <summary>
    /// Store what the drag arrived at, in DIPs, and tell the page: its Settings
    /// screen shows this size, and after a drag it is a size no preset describes.
    /// </summary>
    private void Grip_PointerReleased(object sender, PointerRoutedEventArgs e)
    {
        if (!_resizing) return;
        _resizing = false;
        if (sender is Controls.ResizeGrip grip) grip.ReleasePointerCapture(e.Pointer);

        double scale = GetDpiForWindow(_hwnd) / 96.0;
        var settings = SettingsManager.Current;
        settings.FlyoutWidth = (int)Math.Round(_appWindow.Size.Width / scale);
        settings.FlyoutHeight = (int)Math.Round(_appWindow.Size.Height / scale);
        if (settings.FlyoutPlacement == "last") SaveFlyoutPosition();
        else SettingsManager.SaveSettings();
        Logger.Info("Flyout resized to {0}x{1}", settings.FlyoutWidth, settings.FlyoutHeight);
        _ = PostHostSettingsAsync();
        e.Handled = true;
    }

    /// <summary>
    /// Capture can be taken away mid-drag (an alt-tab, a display change). Treated as
    /// a release rather than ignored, so the flyout keeps the size it had reached
    /// instead of staying stuck in a drag that no longer receives moves.
    /// </summary>
    private void Grip_PointerCaptureLost(object sender, PointerRoutedEventArgs e) =>
        Grip_PointerReleased(sender, e);
}

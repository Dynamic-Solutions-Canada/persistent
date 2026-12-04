using Microsoft.UI.Dispatching;

namespace Persistent.Desktop.Classes;

/// <summary>
/// Keeps a shown window invisible until its page has drawn a fresh frame.
///
/// <para>The flyout's page sleeps while it is hidden, and a sleeping WebView2 keeps the
/// last image it presented: the reminder list as it was when the flyout closed. On
/// the next open Windows draws that image before anything else in the window, then
/// the page wakes and shows its loading screen, then the fresh list, which reads as
/// the window flashing. Covering the page with XAML cannot help, because the native
/// title bar is drawn after the stale image too (60 fps capture, 2026-12-03).</para>
///
/// <para>So the whole window is cloaked with DWM while it opens. A cloaked window is
/// still shown as far as the app is concerned, so the page wakes and draws as usual;
/// only the screen does not show it. The page posts `foregroundPainted` once it has
/// presented a frame after becoming visible, and the window is revealed then. A page
/// that never says so (an older build, or a browser process that has just died) is
/// revealed after <see cref="FallbackMs"/> anyway, so the window can never stay
/// invisible.</para>
/// </summary>
internal sealed class CloakUntilPainted
{
    /// <summary>The longest an open waits for the page before showing whatever it has.</summary>
    public const int FallbackMs = 300;

    private static readonly NLog.Logger Logger = NLog.LogManager.GetCurrentClassLogger();

    private readonly IntPtr _hwnd;
    private readonly DispatcherQueueTimer _fallback;
    private readonly Action _revealed;
    private bool _cloaked;

    /// <param name="hwnd">The window to cloak.</param>
    /// <param name="queue">The window's UI thread queue, which runs the fallback timer.</param>
    /// <param name="revealed">Called on the UI thread each time a pending window is revealed.</param>
    public CloakUntilPainted(IntPtr hwnd, DispatcherQueue queue, Action revealed)
    {
        _hwnd = hwnd;
        _revealed = revealed;
        _fallback = queue.CreateTimer();
        _fallback.IsRepeating = false;
        _fallback.Interval = TimeSpan.FromMilliseconds(FallbackMs);
        _fallback.Tick += (_, _) =>
        {
            if (!_cloaked) return;
            Logger.Info("Revealing the flyout before the page reported a fresh frame");
            Reveal();
        };
    }

    /// <summary>True while the window is shown but still cloaked.</summary>
    public bool Pending => _cloaked;

    /// <summary>Cloak the window before it is shown, and start the fallback clock.</summary>
    public void Begin()
    {
        if (!SetCloak(true)) return;
        _cloaked = true;
        _fallback.Stop();
        _fallback.Start();
    }

    /// <summary>Uncloak the window if an open is waiting on it. Safe to call at any time.</summary>
    public void Reveal()
    {
        if (!_cloaked) return;
        _fallback.Stop();
        _cloaked = false;
        SetCloak(false);
        _revealed();
    }

    /// <summary>
    /// Drop a pending reveal without notifying, for a window being hidden mid-open.
    /// The cloak is still removed, so a later open that does not cloak shows normally.
    /// </summary>
    public void Cancel()
    {
        if (!_cloaked) return;
        _fallback.Stop();
        _cloaked = false;
        SetCloak(false);
    }

    /// <summary>Apply or remove the cloak, reporting whether DWM accepted it.</summary>
    private bool SetCloak(bool cloak)
    {
        int value = cloak ? 1 : 0;
        int result = NativeMethods.DwmSetWindowAttribute(_hwnd, NativeMethods.DWMWA_CLOAK, ref value, sizeof(int));
        if (result == 0) return true;
        Logger.Warn("Could not {0} the flyout (HRESULT 0x{1:X8})", cloak ? "cloak" : "uncloak", result);
        return false;
    }
}

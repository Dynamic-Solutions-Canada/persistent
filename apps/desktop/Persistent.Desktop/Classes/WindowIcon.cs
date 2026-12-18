using static Persistent.Desktop.Classes.NativeMethods;

namespace Persistent.Desktop.Classes;

/// <summary>
/// The app icon on one window's caption, taskbar button and Alt+Tab entry. Owns the icon
/// handles, which must outlive their use by the window: dispose it when the window closes.
/// </summary>
internal sealed class WindowIcon(IntPtr hwnd) : IDisposable
{
    private IntPtr _small, _big;

    /// <summary>
    /// Load the icon and give it to the window. Generous frames let the shell downscale
    /// (crisp) at any DPI rather than upscale a 16 or 32 pixel one.
    /// </summary>
    public void Load(string icoPath)
    {
        Dispose();
        _small = LoadImage(IntPtr.Zero, icoPath, IMAGE_ICON, 32, 32, LR_LOADFROMFILE);
        _big = LoadImage(IntPtr.Zero, icoPath, IMAGE_ICON, 64, 64, LR_LOADFROMFILE);
        Apply();
    }

    /// <summary>Set the loaded icons again, after something else may have replaced them.</summary>
    public void Apply()
    {
        if (_small != IntPtr.Zero) SendMessage(hwnd, WM_SETICON, new IntPtr(ICON_SMALL), _small);
        if (_big != IntPtr.Zero) SendMessage(hwnd, WM_SETICON, new IntPtr(ICON_BIG), _big);
    }

    public void Dispose()
    {
        if (_small != IntPtr.Zero) { DestroyIcon(_small); _small = IntPtr.Zero; }
        if (_big != IntPtr.Zero) { DestroyIcon(_big); _big = IntPtr.Zero; }
    }
}

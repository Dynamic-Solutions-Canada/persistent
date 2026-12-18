namespace Persistent.Desktop.Classes;

/// <summary>
/// Size and position of the signed-out window, which is an ordinary window and shares
/// nothing with the flyout's saved size or tray placement. Pure arithmetic in physical
/// pixels, so the portable host tests can cover it.
/// </summary>
internal static class SignInWindowPlacement
{
    /// <summary>Default size in DIPs: wide enough to read as a normal window, and tall
    /// enough for every sign-in option without scrolling.</summary>
    public const int DefaultWidth = 800;
    public const int DefaultHeight = 760;

    /// <summary>Gap in DIPs kept between a default-sized window and a small work area's edges.</summary>
    private const int Margin = 12;

    /// <summary>How much of the caption, in DIPs, must be on screen for the user to grab it.</summary>
    private const int ReachableWidth = 120;
    private const int ReachableHeight = 32;

    /// <summary>A rectangle in physical screen pixels.</summary>
    public readonly record struct Bounds(int X, int Y, int Width, int Height);

    /// <summary>The default window, centred on a work area at <paramref name="dpi"/>.</summary>
    public static Bounds Centered(Bounds workArea, uint dpi)
    {
        int inset = DisplayScale.ToPixels(Margin, dpi) * 2;
        int width = Math.Min(DisplayScale.ToPixels(DefaultWidth, dpi), workArea.Width - inset);
        int height = Math.Min(DisplayScale.ToPixels(DefaultHeight, dpi), workArea.Height - inset);

        return new Bounds(
            workArea.X + (workArea.Width - width) / 2,
            workArea.Y + (workArea.Height - height) / 2,
            width,
            height);
    }

    /// <summary>
    /// Whether enough of the window's caption is inside the work area to move it. False when
    /// the display it was left on is gone, in which case it should be centred again.
    /// </summary>
    /// <param name="window">Where the window is now.</param>
    /// <param name="workArea">The work area of the display nearest the window.</param>
    /// <param name="dpi">That display's DPI.</param>
    public static bool IsReachable(Bounds window, Bounds workArea, uint dpi)
    {
        int visibleWidth = Math.Min(window.X + window.Width, workArea.X + workArea.Width)
            - Math.Max(window.X, workArea.X);
        int captionBottom = window.Y + DisplayScale.ToPixels(ReachableHeight, dpi);

        return visibleWidth >= DisplayScale.ToPixels(ReachableWidth, dpi)
            && captionBottom > workArea.Y
            && captionBottom <= workArea.Y + workArea.Height;
    }
}

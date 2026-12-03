namespace Persistent.Desktop.Classes;

/// <summary>
/// Conversions between device-independent pixels (DIPs) and physical pixels at a
/// given display DPI. Pure arithmetic so the portable host tests can cover it.
///
/// <para>Callers must pass the DPI of the display a window is about to appear on,
/// not the window's own DPI. A hidden window keeps the DPI of the display it was
/// last shown on until after it moves, so sizing from it opens the window at the
/// previous display's scale.</para>
/// </summary>
internal static class DisplayScale
{
    /// <summary>The DPI Windows treats as 100% scaling.</summary>
    public const uint BaseDpi = 96;

    /// <summary>
    /// Physical pixels for a length in DIPs, rounded up so a minimum is never
    /// undershot. An unknown (zero) DPI is treated as 100%.
    /// </summary>
    public static int ToPixels(int dips, uint dpi) =>
        (int)Math.Ceiling(dips * (double)EffectiveDpi(dpi) / BaseDpi);

    /// <summary>DIPs for a length in physical pixels, rounded to the nearest DIP.</summary>
    public static int ToDips(int pixels, uint dpi) =>
        (int)Math.Round(pixels * (double)BaseDpi / EffectiveDpi(dpi));

    /// <summary>
    /// Convert a physical length saved at <paramref name="savedDpi"/> to the same
    /// apparent size at <paramref name="targetDpi"/>. A zero <paramref name="savedDpi"/>
    /// means the value predates recording the DPI, so it is returned unchanged rather
    /// than guessed at.
    /// </summary>
    public static int Rescale(int pixels, uint savedDpi, uint targetDpi)
    {
        if (savedDpi == 0 || targetDpi == 0) return pixels;
        return (int)Math.Round(pixels * (double)targetDpi / savedDpi);
    }

    private static uint EffectiveDpi(uint dpi) => dpi == 0 ? BaseDpi : dpi;
}

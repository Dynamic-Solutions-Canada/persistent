using Persistent.Desktop.Classes;
using Persistent.Desktop.Pages;
using Persistent.Desktop.Windows;

static void Check(bool condition, string message)
{
    if (!condition) throw new InvalidOperationException(message);
}

const string server = "https://persistent.dynamic-solutions.ca";

// The page the bridge talks to: the server's origin only (gap #9).
Check(FlyoutUrlPolicy.IsAppUrl($"{server}/settings", server), "The app's own page is the app origin.");
Check(FlyoutUrlPolicy.IsAppUrl("https://PERSISTENT.dynamic-solutions.ca:443/", server), "Host case and the default port are the same origin.");
foreach (var other in new[] {
    "https://accounts.google.com/signin",
    "https://persistent.dynamic-solutions.ca.evil.example/",
    "https://user:pass@persistent.dynamic-solutions.ca/",
    "http://persistent.dynamic-solutions.ca/",
    "https://persistent.dynamic-solutions.ca:8443/",
    "about:blank",
    "",
})
{
    Check(!FlyoutUrlPolicy.IsAppUrl(other, server), $"Not the app origin: {other}");
}

// Google sign-in stays in the flyout only on its exact https origin (gap #10).
Check(FlyoutUrlPolicy.IsSignInUrl("https://accounts.google.com/o/oauth2/v2/auth"), "Google sign-in is recognised.");
foreach (var other in new[] {
    "http://accounts.google.com/",
    "https://accounts.google.com:8443/",
    "https://evil@accounts.google.com/",
    "https://accounts.google.com.evil.example/",
    "ftp://accounts.google.com/",
})
{
    Check(!FlyoutUrlPolicy.IsSignInUrl(other), $"Not Google sign-in: {other}");
}

// Only https links reach the default browser (gap #10).
Check(FlyoutUrlPolicy.IsBrowserUrl("https://play.google.com/store/apps"), "An https link opens in the browser.");
foreach (var other in new[] {
    "http://example.com/",
    "file:///C:/Windows/System32/calc.exe",
    "ms-settings:privacy",
    "mailto:someone@example.com",
    "https://user:pass@example.com/",
    "javascript:alert(1)",
    "relative/path",
})
{
    Check(!FlyoutUrlPolicy.IsBrowserUrl(other), $"Not handed to the browser: {other}");
}

// About links (BRAND-8, D-086).
var repository = new Uri("https://github.com/Dynamic-Solutions-Canada/persistent");
Check(AboutLinks.Support(repository).AbsoluteUri == "https://github.com/Dynamic-Solutions-Canada/persistent/issues", "Support goes to the issues.");
Check(AboutLinks.License(repository).AbsoluteUri == "https://github.com/Dynamic-Solutions-Canada/persistent/blob/main/LICENSE", "License links the LICENSE.");
Check(AboutLinks.BundledThirdPartyNotices(Path.Combine("C:", "Program Files", "App"))
    == Path.Combine("C:", "Program Files", "App", "THIRD-PARTY-NOTICES.txt"),
    "Third-party notices open the file shipped beside the executable.");

// Window sizes follow the scaling of the display they open on.
Check(DisplayScale.ToPixels(420, 192) == 840, "420 DIPs is 840 pixels at 200%.");
Check(DisplayScale.ToPixels(420, 144) == 630, "420 DIPs is 630 pixels at 150%.");
Check(DisplayScale.ToPixels(849, 144) == 1274, "A fractional pixel rounds up, so a minimum is never undershot.");
Check(DisplayScale.ToPixels(420, 0) == 420, "An unknown DPI is treated as 100%.");
Check(DisplayScale.ToDips(1274, 144) == 849, "Pixels convert back to the DIPs they came from.");
Check(DisplayScale.Rescale(1140, 144, 96) == 760, "A size saved at 150% keeps its apparent size at 100%.");
Check(DisplayScale.Rescale(760, 96, 192) == 1520, "A size saved at 100% keeps its apparent size at 200%.");
Check(DisplayScale.Rescale(1140, 0, 96) == 1140, "A size saved before its DPI was recorded is used as it is.");

// The page-requested session move (moveOrigin): only the original address moves, to a fixed target.
Check(SessionMovePolicy.AppliesTo("https://persistent.dynamic-solutions.ca"), "The original address moves.");
Check(SessionMovePolicy.AppliesTo("https://PERSISTENT.dynamic-solutions.ca/"), "Host case and a trailing slash still match.");
foreach (var other in new[] {
    "https://persistent-reminders.app",
    "https://persistent.dynamic-solutions.ca.evil.example",
    "https://user@persistent.dynamic-solutions.ca",
    "http://persistent.dynamic-solutions.ca",
    "https://persistent.dynamic-solutions.ca:8443",
    "https://persistent.dynamic-solutions.ca/app",
    "https://reminders.example.com",
    "",
    null,
})
{
    Check(!SessionMovePolicy.AppliesTo(other), $"Never moved: {other ?? "(null)"}");
}

Check(SessionMovePolicy.ValidCarry("persistent-move=eyJhIjoiYiJ9") == "persistent-move=eyJhIjoiYiJ9", "A base64url carry is kept.");
foreach (var bad in new[] {
    null,
    "",
    "persistent-move=",
    "other=eyJhIjoiYiJ9",
    "persistent-move=eyJ hIjoiYiJ9",
    "persistent-move=abc+/=",
    "persistent-move=abc#x",
    "persistent-move=" + new string('a', SessionMovePolicy.MaxCarryLength),
})
{
    string preview = bad is null ? "(null)" : bad[..Math.Min(bad.Length, 40)];
    Check(SessionMovePolicy.ValidCarry(bad) is null, $"Carry rejected: {preview}");
}
Check(SessionMovePolicy.TargetUrl(null) == "https://persistent-reminders.app/", "Without a carry the target root loads.");
Check(SessionMovePolicy.TargetUrl("persistent-move=abc") == "https://persistent-reminders.app/#persistent-move=abc", "The carry rides in the fragment.");
Check(FlyoutUrlPolicy.IsAppUrl(SessionMovePolicy.TargetUrl("persistent-move=abc"), SessionMovePolicy.TargetOrigin),
    "The target page is the app origin once the server is switched, so it stays in the flyout.");

var moveNow = DateTimeOffset.FromUnixTimeSeconds(1_800_000_000);
Check(SessionMovePolicy.CopyExpires(1_800_100_000, false, moveNow) == 1_800_100_000, "A persistent cookie keeps its own expiry.");
Check(SessionMovePolicy.CopyExpires(-1, true, moveNow) == 1_800_000_000 + 7 * 24 * 3600, "A session cookie gets the server's seven days.");
Check(SessionMovePolicy.CopyExpires(1_799_000_000, false, moveNow) == 1_800_000_000 + 7 * 24 * 3600, "A lapsed expiry is not copied.");

Console.WriteLine("Host tests passed.");

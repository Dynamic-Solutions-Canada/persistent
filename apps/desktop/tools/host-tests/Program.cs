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

// The sign-in window is an ordinary window: a default size, centred, and left alone while reachable.
var workArea = new SignInWindowPlacement.Bounds(0, 0, 1920, 1040);
Check(SignInWindowPlacement.Centered(workArea, 96) == new SignInWindowPlacement.Bounds(560, 140, 800, 760), "The sign-in window opens centred at its default size.");
Check(SignInWindowPlacement.Centered(new(-2560, 0, 2560, 1400), 144) == new SignInWindowPlacement.Bounds(-1880, 130, 1200, 1140), "It scales with, and stays on, the display it opens on.");
Check(SignInWindowPlacement.Centered(new(0, 0, 1280, 680), 96) == new SignInWindowPlacement.Bounds(240, 12, 800, 656), "It fits a small work area.");
Check(SignInWindowPlacement.IsReachable(new(1700, 900, 800, 760), workArea, 96), "A window partly off screen stays where the user put it.");
Check(!SignInWindowPlacement.IsReachable(new(2500, 100, 800, 760), workArea, 96), "A window left on a missing display is not reachable.");
Check(!SignInWindowPlacement.IsReachable(new(1850, 100, 800, 760), workArea, 96), "A sliver of caption is not enough to grab.");
Check(!SignInWindowPlacement.IsReachable(new(200, -900, 800, 760), workArea, 96), "A caption above the screen is not reachable.");
Check(!SignInWindowPlacement.IsReachable(new(200, 1030, 800, 760), workArea, 96), "A caption below the work area is not reachable.");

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

// Signing in through the browser: only the reply to this attempt finishes it.
{
    const string appServer = "https://persistent.example";
    string code = new('c', 43);
    using var http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false });

    static Dictionary<string, string> Query(string url) => new Uri(url).Query.TrimStart('?').Split('&')
        .Select(pair => pair.Split('=', 2)).ToDictionary(pair => pair[0], pair => pair[1]);
    static string Callback(string url, string code, string? state = null) =>
        $"http://127.0.0.1:{Query(url)["port"]}/signed-in?code={code}&state={state ?? Query(url)["state"]}";

    using var attempt = new BrowserSignIn(appServer, TimeSpan.FromMinutes(1));
    var asked = Query(attempt.BrowserUrl);
    string challenge = Convert.ToBase64String(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.ASCII.GetBytes(attempt.Verifier)))
        .TrimEnd('=').Replace('+', '-').Replace('/', '_');
    Check(attempt.BrowserUrl.StartsWith($"{appServer}/desktop-sign-in?"), "The browser opens the configured server.");
    Check(asked["challenge"] == challenge, "The browser gets the hash of the secret.");
    Check(!attempt.BrowserUrl.Contains(attempt.Verifier), "The secret itself never leaves the app.");

    foreach (var bad in new[] {
        Callback(attempt.BrowserUrl, code, new string('s', 43)),
        Callback(attempt.BrowserUrl, code, ""),
        Callback(attempt.BrowserUrl, "short"),
        Callback(attempt.BrowserUrl, code).Replace("/signed-in", "/"),
    })
    {
        Check((int)(await http.GetAsync(bad)).StatusCode == 404, $"Refused: {bad}");
    }

    // Browsers open spare connections that send nothing; one must not hold up the real reply.
    using var idle = new System.Net.Sockets.TcpClient();
    await idle.ConnectAsync("127.0.0.1", int.Parse(asked["port"]));
    var reply = await http.GetAsync(Callback(attempt.BrowserUrl, code));
    Check((int)reply.StatusCode == 302, "The browser is sent on.");
    Check(reply.Headers.Location?.ToString() == $"{appServer}/desktop-sign-in?result=done", "It lands on the page that says so.");
    Check(await attempt.WaitForCodeAsync() == code, "The app receives the code.");

    var replaced = new BrowserSignIn(appServer, TimeSpan.FromMinutes(1));
    replaced.Dispose();
    Check(await replaced.WaitForCodeAsync() is null, "A replaced attempt ends without a code.");
    using var expired = new BrowserSignIn(appServer, TimeSpan.FromMilliseconds(50));
    Check(await expired.WaitForCodeAsync() is null, "An attempt ends by itself when time runs out.");
}

Console.WriteLine("Host tests passed.");

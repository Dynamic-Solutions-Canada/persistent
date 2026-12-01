namespace Persistent.Desktop.Pages;

/// <summary>
/// Where the About page's support, licence and notices links go (BRAND-8, D-086). Pure, so the
/// portable harness can check them.
/// </summary>
public static class AboutLinks
{
    /// <summary>
    /// The third-party notices' file name. The packaging scripts (Persistent.DesktopMSIX/build-msix.ps1
    /// and publish-portable.ps1) write it beside the app's executable with winui-app-kit's generator;
    /// it is never committed (HYG-3).
    /// </summary>
    public const string NoticesFileName = "THIRD-PARTY-NOTICES.txt";

    /// <summary>Support goes to the repository's issues, which carry the issue template.</summary>
    public static Uri Support(Uri repository) => new($"{repository.AbsoluteUri.TrimEnd('/')}/issues");

    /// <summary>The licence the app ships under.</summary>
    public static Uri License(Uri repository) => new($"{repository.AbsoluteUri.TrimEnd('/')}/blob/main/LICENSE");

    /// <summary>
    /// The notices file shipped beside the executable in <paramref name="appDirectory"/>: the install
    /// folder when packaged, the portable folder otherwise. Read-only in an installed package, which is
    /// fine, because the About page only opens it for reading.
    /// </summary>
    /// <param name="appDirectory">The folder holding the app's executable, normally <see cref="AppContext.BaseDirectory"/>.</param>
    public static string BundledThirdPartyNotices(string appDirectory) => Path.Combine(appDirectory, NoticesFileName);
}

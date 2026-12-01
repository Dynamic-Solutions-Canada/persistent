# Writes the Windows app's third-party notices (HYG-3) beside the executable in a
# publish folder, with winui-app-kit's generator (external/winui-app-kit/build/notices.ps1).
# The file is generated on every package and portable build and never committed: a
# committed copy went stale on every package update. Dot-sourced by
# Persistent.DesktopMSIX/build-msix.ps1 and publish-portable.ps1; defines functions only.
#
# ASCII ONLY (Windows PowerShell 5.1 reads a BOM-less .ps1 as ANSI).

. (Join-Path $PSScriptRoot 'external\winui-app-kit\build\notices.ps1')

# Write THIRD-PARTY-NOTICES.txt into $Destination from the restores of the projects in
# $Projects (paths to .csproj files that have just been published, so their restore
# is current). Throws, writing nothing, when a package's licence cannot be shipped.
function Write-DesktopNotices([string]$Destination, [string[]]$Projects) {
    # The name in the file's heading.
    $config = [pscustomobject]@{ notices = [pscustomobject]@{ product_name = 'Persistent for Windows' } }
    $assets = @($Projects | ForEach-Object { Join-Path (Split-Path -Parent $_) 'obj\project.assets.json' })
    $count = Write-ThirdPartyNotices $PSScriptRoot $config (Join-Path $Destination $NoticesFileName) $assets
    Write-Host "Wrote $NoticesFileName ($count packages)."
}

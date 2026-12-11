<#
Capture Persistent's four Microsoft Store tray-flyout views for ONE listing locale, in the test VM's
desktop session (windows-build-tools app-test; run through app_test_ui by
scripts/dev/capture-desktop-store-locale.sh, the per-language hook of windows-build-tools'
capture-locales.sh, never on a personal desktop). Run on the VM at 200% in every listing locale
(November 26, 2026).

Every language runs in the same throwaway session, so this first resets what the previous language
left: it empties its output folder, restarts the app with the local origin in its settings, signs the
flyout in to the demo account when it is not already, and sets Enjoy Dark, doodles off, no language
or format override and the native-app promotion dismissed.

Nothing here looks an element up by its English name. Native parts are found by automation ID or
class (the tray icon by AutomationId NotifyItemIcon and the app's non-localized tooltip
"Persistent"), and the flyout's web content is driven through the WebView2 debug port by URL,
with the reminder ids from store-assets/fixture.json, so the same script works in every Windows
display language.

Inputs come from C:\apptest\capture-inputs.json (app_test_ui passes no arguments):
  locale      the listing locale, which must also be Windows' display language and the app's
  serverUrl   the local development origin the guest reaches through the hook's SSH tunnel
  demoEmail   the only account it signs in to (demo mode returns the code; it is never printed)
  debugPort   the WebView2 remote debugging port the HKLM policy enables (the setup hook sets it)
  scale       the display scale every capture must report (200)
  reminders   { "outTheDoor": id, "vitamin": id } from fixture.json
  hour12      true for en-US (the approved 12-hour look); false lets the locale decide
Writes C:\apptest\out\<locale>\0N-<view>-dark.png and .json, through Save-DesktopCapture, and
0N-<view>-dark.text.txt with the page's visible text.
#>
$ErrorActionPreference = 'Stop'
. C:\apptest\ui-lib.ps1

$inputs = Get-Content C:\apptest\capture-inputs.json -Raw -Encoding utf8 | ConvertFrom-Json
$locale = [string]$inputs.locale
$UiOut = "C:\apptest\out\$locale"
# A rerun of this language must never hand back an earlier run's files.
Remove-Item -Recurse -Force $UiOut -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $UiOut | Out-Null

<#
The one page target in the flyout's WebView2, as a connected CDP session object. Waits up to 30
seconds for the page, since a freshly started app opens its WebView2 a moment after its flyout.
#>
function Connect-Flyout([int]$Port) {
    $page = $null
    for ($attempt = 0; $attempt -lt 15 -and -not $page; $attempt++) {
        try {
            $targets = Invoke-RestMethod "http://127.0.0.1:$Port/json"
            $page = @($targets | Where-Object { $_.type -eq 'page' }) | Select-Object -First 1
        } catch {
            $page = $null
        }
        if (-not $page) { Start-Sleep -Seconds 2 }
    }
    if (-not $page) { throw "No WebView2 page on debug port $Port; is the debug policy set and the app running?" }
    $socket = New-Object System.Net.WebSockets.ClientWebSocket
    $socket.ConnectAsync([Uri]$page.webSocketDebuggerUrl, [Threading.CancellationToken]::None).Wait()
    [pscustomobject]@{ Socket = $socket; NextId = 1 }
}

<#
Evaluate a JavaScript expression in the flyout page and return its value (awaiting a promise).
Throws on a JavaScript exception, so a missing route or element fails the run.
#>
function Invoke-FlyoutScript($Session, [string]$Expression) {
    $id = $Session.NextId++
    $message = @{ id = $id; method = 'Runtime.evaluate'; params = @{ expression = $Expression; awaitPromise = $true; returnByValue = $true } } |
        ConvertTo-Json -Depth 5 -Compress
    $bytes = [Text.Encoding]::UTF8.GetBytes($message)
    $Session.Socket.SendAsync([ArraySegment[byte]]$bytes, 'Text', $true, [Threading.CancellationToken]::None).Wait()

    # Read frames until the reply with our id (events may arrive in between).
    $buffer = New-Object byte[] 65536
    while ($true) {
        $text = New-Object Text.StringBuilder
        do {
            $result = $Session.Socket.ReceiveAsync([ArraySegment[byte]]$buffer, [Threading.CancellationToken]::None).Result
            [void]$text.Append([Text.Encoding]::UTF8.GetString($buffer, 0, $result.Count))
        } while (-not $result.EndOfMessage)
        $reply = $text.ToString() | ConvertFrom-Json
        if ($reply.id -ne $id) { continue }
        if ($reply.result.exceptionDetails) { throw "Flyout script failed: $($reply.result.exceptionDetails.text) in: $Expression" }
        return $reply.result.result.value
    }
}

<# Navigate the single-page app to a route without a reload, then let it render. #>
function Open-FlyoutRoute($Session, [string]$Path) {
    Invoke-FlyoutScript $Session "history.pushState({}, '', '$Path'); dispatchEvent(new PopStateEvent('popstate')); true" | Out-Null
    Start-Sleep -Seconds 3
}

<# The flyout: Persistent.Desktop's visible top-level window nearest the bottom-right of the work area. #>
function Get-FlyoutWindow {
    $work = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    @(Get-AppWindows 'Persistent.Desktop') |
        Where-Object { -not $_.Current.IsOffscreen -and $_.Current.BoundingRectangle.Width -gt 0 } |
        Sort-Object { ($work.Right - $_.Current.BoundingRectangle.Right) + ($work.Bottom - $_.Current.BoundingRectangle.Bottom) } |
        Select-Object -First 1
}

<#
Whether a Windows language tag is the listing locale. Windows reports some without the region or
with a script ("ja" for ja-JP, "zh-Hans-CN" for zh-CN), so the language must match and the region,
when the tag names one, too.
#>
function Test-LanguageTag([string]$Tag, [string]$Locale) {
    $wanted = $Locale.Split('-')
    $parts = $Tag.Split('-')
    if ($parts[0] -ne $wanted[0]) { return $false }
    $region = $parts | Select-Object -Skip 1 | Where-Object { $_.Length -eq 2 }
    return (-not $region) -or ($region -eq $wanted[1])
}

<#
Quit a running app through its tray menu's Exit (command ID 5 in MainWindow.xaml.cs), so its tray icon
goes with it; a killed process leaves a dead icon in the tray until the pointer passes over it. Kills
it only when Exit did not end it within 15 seconds.
#>
function Stop-App {
    if (-not (Get-Process Persistent.Desktop -ErrorAction SilentlyContinue)) { return }
    $icon = Find-TrayIcon 'Persistent'
    if ($icon) {
        $r = $icon.Current.BoundingRectangle
        [UiNative]::SetCursorPos([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2)) | Out-Null
        Start-Sleep -Milliseconds 150
        [UiNative]::mouse_event(8, 0, 0, 0, [UIntPtr]::Zero)
        [UiNative]::mouse_event(0x10, 0, 0, 0, [UIntPtr]::Zero)
        Start-Sleep -Seconds 1
        Invoke-MenuItem -Id 5 | Out-Null
    }
    for ($attempt = 0; $attempt -lt 15 -and (Get-Process Persistent.Desktop -ErrorAction SilentlyContinue); $attempt++) {
        Start-Sleep -Seconds 1
    }
    Get-Process Persistent.Desktop -ErrorAction SilentlyContinue | Stop-Process -Force
}

<#
Restart the packaged app with ServerUrl set to the local origin and the first-run flyout already
shown (this script opens the flyout itself), and wait up to a minute for its tray icon. An MSIX app
reads %AppData% from its package's LocalCache\Roaming, so the settings go there.
#>
function Restart-App([string]$ServerUrl) {
    Stop-App
    Start-Sleep -Seconds 2

    $family = (Get-AppxPackage Persistent.Desktop).PackageFamilyName
    if (-not $family) { throw 'The Persistent.Desktop dev package is not installed.' }
    $folder = "$env:LOCALAPPDATA\Packages\$family\LocalCache\Roaming\Persistent"
    $file = "$folder\settings.json"
    New-Item -ItemType Directory -Force $folder | Out-Null
    $settings = if (Test-Path $file) { Get-Content $file -Raw -Encoding utf8 | ConvertFrom-Json } else { [pscustomobject]@{} }
    $settings | Add-Member -NotePropertyName ServerUrl -NotePropertyValue $ServerUrl -Force
    $settings | Add-Member -NotePropertyName HasLaunchedBefore -NotePropertyValue $true -Force
    [IO.File]::WriteAllText($file, ($settings | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding $false))

    Start-Process "shell:AppsFolder\$family!App"
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        $icon = Find-TrayIcon 'Persistent'
        if ($icon) { return $icon }
        Start-Sleep -Seconds 2
    }
    throw 'No Persistent tray icon a minute after starting the app.'
}

# 0. Start from a known app: restarted, on the local origin (this language's reset).
$icon = Restart-App ([string]$inputs.serverUrl)

# 1. Windows must already be in this locale (capture-locales.sh switches it between locales).
$windowsLanguage = (Get-WinUserLanguageList)[0].LanguageTag
if (-not (Test-LanguageTag $windowsLanguage $locale)) { throw "Windows' display language is $windowsLanguage, not $locale. Switch it first." }

<#
Open the flyout fresh from the tray icon: a flyout that was not just opened from the icon can sit
mid-screen at 200% (seen on the VM, November 26, 2026), outside the tray crop, and a click on the
icon closes an open flyout, so it is closed first. Signed out, the same window shows as the sign-in
window instead.
#>
function Open-Flyout($Icon) {
    if (Get-FlyoutWindow) {
        Invoke-Click $Icon
        Start-Sleep -Seconds 2
    }
    Invoke-Click $Icon
    # Park the pointer on empty desktop, so the tray icon's hover and (on the VM's software cursor)
    # the pointer itself stay out of the captures.
    $screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    [UiNative]::SetCursorPos([int]($screen.Width * 0.2), [int]($screen.Height * 0.3)) | Out-Null
    Start-Sleep -Seconds 2
    $window = Get-FlyoutWindow
    if (-not $window) { throw 'The flyout did not open.' }
    $window
}

# 2. Open the flyout from the tray icon, found by automation ID and the product-name tooltip.
$flyout = Open-Flyout $icon

# 3. The demo account must be signed in. The WebView2 profile keeps the session across restarts, so
#    this signs in only once a session; the demo-mode code stays inside the page and is never printed.
$session = Connect-Flyout ([int]$inputs.debugPort)
$email = [string]$inputs.demoEmail
if ($email -ne 'demo@example.test') { throw "Refusing to sign in to $email; only the demo account is a capture fixture." }
$signIn = Invoke-FlyoutScript $session @"
(async () => {
  const me = await fetch('/api/auth/me', { credentials: 'same-origin' })
  if (me.ok) return 'already signed in'
  const post = (path, body) => fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const requested = await post('/api/auth/request-code', { email: '$email' })
  if (!requested.ok) throw new Error('Requesting a sign-in code failed (HTTP ' + requested.status + ')')
  const { previewCode } = await requested.json()
  if (!previewCode) throw new Error('The server returned no code: demo mode is off')
  const verified = await post('/api/auth/verify-code', { email: '$email', code: previewCode })
  if (!verified.ok) throw new Error('Verifying the code failed (HTTP ' + verified.status + ')')
  return 'signed in'
})()
"@
Write-Output "demo account: $signIn"

# 4. The web app must follow the device: no per-device language or format override, and the app's
#    wording in this locale, in Enjoy Dark without doodles. en-US keeps the approved 12-hour look;
#    other locales use their own.
$hour12 = if ($inputs.hour12) { 'true' } else { 'false' }
Invoke-FlyoutScript $session @"
(() => {
  const key = 'persistent-settings'
  const settings = JSON.parse(localStorage.getItem(key) || '{}')
  delete settings.languageOverride
  delete settings.formattingLocaleOverride
  settings.themeId = 'enjoy-dark'
  settings.doodles = false
  if ($hour12) { settings.timeFormat = '12h'; settings.timeFormatChosen = true }
  else { delete settings.timeFormat; settings.timeFormatChosen = false }
  localStorage.setItem(key, JSON.stringify(settings))
  // The native-app promotion is dismissed in every capture (README, "Prepare the demo").
  localStorage.setItem('persistent-hide-native-apps-banner', '1')
  location.reload()
  return true
})()
"@ | Out-Null
Start-Sleep -Seconds 5
$session.Socket.Dispose()
$session = Connect-Flyout ([int]$inputs.debugPort)
$pageLanguage = Invoke-FlyoutScript $session 'document.documentElement.lang || navigator.language'
if (-not ([string]$pageLanguage).StartsWith($locale.Split('-')[0])) {
    throw "The flyout shows $pageLanguage, not $locale; the capture would mix languages."
}

# Reopen the flyout from the tray, so a session that just signed in shows the signed-in flyout at
# the tray rather than the sign-in window it opened as.
$flyout = Open-Flyout $icon

# 5. The four views, in manifest order, each by route and fixture id.
$views = @(
    @{ name = '01-current-dark'; path = '/' },
    @{ name = '02-checklist-dark'; path = "/reminders/$($inputs.reminders.outTheDoor)" },
    @{ name = '03-medication-dark'; path = "/reminders/$($inputs.reminders.vitamin)/edit" },
    @{ name = '04-assigned-dark'; path = '/assigned' }
)
foreach ($view in $views) {
    # Load each view fresh at its route. A reminder dialog lives outside the routes, so a route change
    # alone left the vitamin reminder's dialog open over Assigned by me; a reload closes it.
    Invoke-FlyoutScript $session "location.replace('$($view.path)'); true" | Out-Null
    Start-Sleep -Seconds 6
    $session.Socket.Dispose()
    $session = Connect-Flyout ([int]$inputs.debugPort)
    $flyout = Get-FlyoutWindow
    Save-DesktopCapture $view.name $flyout
    # The flyout's web content is out of UI Automation's reach, so its element dump is empty; save the
    # page's visible text beside the capture for the localization checks instead (not committed).
    $text = Invoke-FlyoutScript $session 'document.body.innerText'
    [IO.File]::WriteAllText("$UiOut\$($view.name).text.txt", [string]$text, (New-Object Text.UTF8Encoding $false))

    # Every capture must be at the agreed display scale, or the renderer's crop is wrong.
    $sidecar = Get-Content "$UiOut\$($view.name).json" -Raw | ConvertFrom-Json
    if ([int]$sidecar.scale -ne [int]$inputs.scale) {
        throw "$($view.name) was captured at $($sidecar.scale)%, not $($inputs.scale)%."
    }
}

# Leave the flyout on Current for the next locale, and close the debug connection.
Open-FlyoutRoute $session '/'
$session.Socket.Dispose()
Write-Output "captured: $locale ($($views.Count) views)"

# Once-per-session setup hook for windows-build-tools' vm/app-test/capture-locales.sh, started by
# scripts/dev/capture-desktop-store.sh. Sourced in the driver's own shell after app_test_use win11,
# with the shared guest scripts already in C:\apptest and the 200% desktop prepared, so it uses
# `return 1` to stop, never `exit`, `cd` or an EXIT trap (the driver's trap ends the session).
#
# It turns on the WebView2 debug port for Persistent.Desktop.exe (the HKLM AdditionalBrowserArguments
# policy, the only route that enables it for the packaged app), installs the Windows App Runtime and
# the dev package, and copies the guest capture script in. The app's origin, sign-in, theme and
# capture state are set per language by the capture hook and capture-desktop-store.ps1, since a
# language switch restarts the guest and the app with it.

capture_msix="${CAPTURE_MSIX:-}"
if [[ -z "$capture_msix" ]]; then
    capture_msix="$(ls -t .artifacts/windows-build/*/artifacts/Persistent.Desktop_*_x64.msix 2>/dev/null | head -1 || true)"
fi
if [[ ! -f "$capture_msix" ]]; then
    log "no dev package; run npm run package:desktop:dev or set CAPTURE_MSIX"
    return 1
fi
log "package $(basename "$capture_msix")"

# The debug port, before the app first starts: WebView2 reads the policy when it launches.
app_test_ssh "reg add \"HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments\" /v Persistent.Desktop.exe /t REG_SZ /d --remote-debugging-port=${WEBVIEW2_DEBUG_PORT:-9222} /f" >/dev/null || {
    log "could not set the WebView2 debug policy"
    return 1
}

app_test_put_runtime
app_test_put "$capture_msix" persistent.msix
app_test_run '& C:\apptest\install-package.ps1 -Msix C:\apptest\persistent.msix' | tr -d '\r' | tail -2
capture_family="$(app_test_ssh 'powershell -NoProfile -Command "(Get-AppxPackage Persistent.Desktop).PackageFamilyName"' | tr -d '\r')"
if [[ "$capture_family" != Persistent.Desktop_* ]]; then
    log "the dev package did not install"
    return 1
fi
log "installed $capture_family"

app_test_put scripts/dev/capture-desktop-store.ps1

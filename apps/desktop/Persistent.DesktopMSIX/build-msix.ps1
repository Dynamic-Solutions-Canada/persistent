# Publishes Persistent.Desktop and packages it as an MSIX.
#
# ASCII ONLY (Windows PowerShell 5.1 reads a BOM-less .ps1 as ANSI).
#
#   .\build-msix.ps1                 signed sideload build (dev cert, updates in place)
#                                    (signed modes need -CertPath and -CertPassword)
#   .\build-msix.ps1 -Store          unsigned, real Store identity, for Partner Center
#   .\build-msix.ps1 -StoreIdentity  signed Release bundle, updates the Store installation
#   .\build-msix.ps1 -Upload         both architectures in a verified bundle and upload container
#   .\build-msix.ps1 -Platform ARM64 override the auto-detected architecture
#
# The two modes differ in IDENTITY, not just signing. A Store package must carry
# the Partner Center Name/Publisher verbatim and stays unsigned (the Store
# re-signs it); anything else it would be signed with here is thrown away. A
# sideload package is rewritten to a local identity and dev-signed, so repeat
# installs update in place. Explicit -StoreIdentity instead retains the Store
# identity and requires its matching certificate to update that installation.

[CmdletBinding()]
param(
    [ValidateSet('x64', 'ARM64')]
    [string]$Platform,
    [switch]$Store,
    [switch]$StoreIdentity,
    [switch]$Upload,
    # Signing material is always passed in (the build tooling supplies the shared
    # dev certificate), never defaulted, so no password lives in this file.
    [string]$CertPath = "",
    [string]$CertPassword = ""
)

$ErrorActionPreference = 'Stop'

# The third-party notices generator and the package check for its file.
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'write-notices.ps1')
# The check that the manifest asks for the Windows App Runtime the build needs.
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'external\winui-app-kit\build\runtime-dependency.ps1')

# -Upload is only ever a Store artifact, so it implies -Store rather than making
# the caller remember both. Sideloading takes the single .msix matching the
# machine; there is nothing a dev-signed container would be for.
if ($Upload) { $Store = $true }
if ($Upload -and $Platform) { throw '-Upload builds both architectures; drop -Platform.' }
if ($StoreIdentity -and $Store) { throw '-StoreIdentity cannot be combined with -Store or -Upload.' }
# Every build except -Store signs, so check the signing inputs before any work.
# There is no fallback: no default certificate, password or self-signed cert.
if (-not $Store) {
    if ([string]::IsNullOrEmpty($CertPath) -or -not (Test-Path $CertPath)) {
        throw 'No signing certificate. Pass -CertPath and -CertPassword (the build tooling does), or use -Store for an unsigned package.'
    }
    if ([string]::IsNullOrEmpty($CertPassword)) {
        throw 'No signing certificate password. Pass -CertPassword with -CertPath (the build tooling does), or use -Store for an unsigned package.'
    }
}

$msixDir    = $PSScriptRoot
$root       = Split-Path -Parent $msixDir
$project    = Join-Path $root 'Persistent.Desktop\Persistent.Desktop.csproj'
$widgetProject = Join-Path $root 'Persistent.Widget\Persistent.Widget.csproj'
$layout     = Join-Path $msixDir 'layout'
$imagesDir  = Join-Path $msixDir 'Images'

if (-not $Platform) {
    $Platform = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'ARM64' } else { 'x64' }
}
$rid = if ($Platform -eq 'ARM64') { 'win-arm64' } else { 'win-x64' }

# --- Version (single source of truth: Directory.Build.props) -------------
[xml]$props = Get-Content (Join-Path $root 'Directory.Build.props')
$version = ($props.Project.PropertyGroup | Where-Object { $_.Version } | Select-Object -First 1).Version
if (-not $version) { throw 'Could not read <Version> from Directory.Build.props' }
# MSIX needs 4 parts and the Store requires the revision to be 0.
$manifestVersion = if ($version -match '^\d+\.\d+\.\d+$') { "$version.0" } else { $version }
Write-Host "Version $version (manifest $manifestVersion), platform $Platform"

if (-not (Test-Path $imagesDir)) {
    throw "Images\ is missing. Run npm run icons from the repository root."
}

# --- SDK packaging tools --------------------------------------------------
function Resolve-SdkTool([string]$name) {
    $cmd = Get-Command $name -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }

    $sdkRoots = @(
        "${env:ProgramFiles(x86)}\Windows Kits\10\bin",
        "$env:ProgramFiles\Windows Kits\10\bin"
    ) | Where-Object { Test-Path $_ }
    foreach ($sdkRoot in $sdkRoots) {
        $found = Get-ChildItem -Path $sdkRoot -Filter $name -Recurse -ErrorAction SilentlyContinue |
                 Where-Object { $_.FullName -match "\\$Platform\\|\\x64\\" } |
                 Sort-Object FullName -Descending | Select-Object -First 1
        if ($found) { return $found.FullName }
    }

    # Fall back to the BuildTools NuGet package, acquiring it if needed.
    $pkgRoot = Join-Path $env:TEMP 'PersistentSdkTools'
    $installed = Get-ChildItem -Path $pkgRoot -Filter $name -Recurse -ErrorAction SilentlyContinue |
                 Select-Object -First 1
    if (-not $installed) {
        Write-Host "Acquiring Microsoft.Windows.SDK.BuildTools..."
        New-Item -ItemType Directory -Force -Path $pkgRoot | Out-Null
        & nuget install Microsoft.Windows.SDK.BuildTools -OutputDirectory $pkgRoot -ExcludeVersion 2>$null
        if ($LASTEXITCODE -ne 0) {
            & dotnet tool run nuget 2>$null
            throw "Could not find $name and could not acquire the SDK BuildTools. Install the Windows SDK."
        }
        $installed = Get-ChildItem -Path $pkgRoot -Filter $name -Recurse | Select-Object -First 1
    }
    return $installed.FullName
}

$makeappx = Resolve-SdkTool 'makeappx.exe'
$makepri = Resolve-SdkTool 'makepri.exe'
$signtool = if ($Store) { $null } else { Resolve-SdkTool 'signtool.exe' }

# --- Upload: build both architectures into one real MSIX bundle -----------
# The Store CLI accepted a .msixupload containing two loose .msix files, but
# Partner Center treated the 0.5.5 upload as x64 only. A real .msixbundle gives
# the Store one package with both architectures. Keep the loose .msix files for
# manual Partner Center uploads; the CLI consumes the bundled .msixupload.
if ($Upload) {
    foreach ($p in @('x64', 'ARM64')) {
        Write-Host ""
        Write-Host "=== $p ==="
        # No $LASTEXITCODE check: that variable belongs to the last *native*
        # command, so after a script call it still holds whatever makeappx or
        # signtool last set, and reading it here reports a stale result either
        # way. A failure inside propagates as a throw ($ErrorActionPreference).
        & $PSCommandPath -Platform $p -Store
    }

    $packages = @('x64', 'ARM64') | ForEach-Object {
        $path = Join-Path $msixDir "Persistent.Desktop_${version}_$_.msix"
        if (-not (Test-Path $path)) { throw "Expected package is missing: $path" }
        $path
    }

    $bundlePath = Join-Path $msixDir "Persistent.Desktop_$version.msixbundle"
    $uploadPath = Join-Path $msixDir "Persistent.Desktop_$version.msixupload"
    $zipPath = [System.IO.Path]::ChangeExtension($uploadPath, '.zip')
    foreach ($stale in @($bundlePath, $uploadPath, $zipPath)) {
        if (Test-Path $stale) { Remove-Item $stale -Force }
    }

    $bundleInput = Join-Path $env:TEMP "PersistentBundle-$version-$([guid]::NewGuid().ToString('N'))"
    $bundleCheck = Join-Path $env:TEMP "PersistentBundleCheck-$version-$([guid]::NewGuid().ToString('N'))"
    try {
        New-Item -ItemType Directory -Path $bundleInput | Out-Null
        foreach ($package in $packages) { Copy-Item $package -Destination $bundleInput }

        & $makeappx bundle /d $bundleInput /p $bundlePath /bv $manifestVersion
        if ($LASTEXITCODE -ne 0) { throw "MakeAppx failed to bundle both architectures" }

        # Unbundle once before upload so a malformed or single-architecture
        # container never reaches Partner Center unnoticed.
        & $makeappx unbundle /p $bundlePath /d $bundleCheck
        if ($LASTEXITCODE -ne 0) { throw "MakeAppx could not verify the Store bundle" }
        foreach ($package in $packages) {
            $unbundled = Join-Path $bundleCheck (Split-Path -Leaf $package)
            if (-not (Test-Path $unbundled)) { throw "Bundle is missing $unbundled" }
        }
    } finally {
        foreach ($temporary in @($bundleInput, $bundleCheck)) {
            if (Test-Path $temporary) { Remove-Item $temporary -Recurse -Force }
        }
    }

    # A .msixupload is a zip containing the bundle. Compress-Archive requires a
    # .zip destination, so rename it only after the archive is complete.
    Compress-Archive -Path $bundlePath -DestinationPath $zipPath -Force
    Move-Item $zipPath $uploadPath -Force

    Write-Host ""
    foreach ($p in $packages) { Write-Host "Built $p" }
    Write-Host "Built $bundlePath"
    Write-Host "Built $uploadPath"
    Write-Host "Partner Center UI: upload the two .msix files. msstore publish: the .msixupload."
    return
}

# --- Publish --------------------------------------------------------------
if (Test-Path $layout) { Remove-Item $layout -Recurse -Force }
New-Item -ItemType Directory -Force -Path $layout | Out-Null

# NOT -p:WindowsPackageType=MSIX. That belongs to the single-project MSIX model,
# where the csproj itself owns Package.appxmanifest as an <AppxManifest> item; the
# SDK enforces it with
#   Error Condition="'$(WindowsPackageType)' != 'None' and '@(AppxManifest)'==''"
# (Microsoft.Windows.SDK.BuildTools.MSIX.Packaging.targets), whose message reads
# backwards but means "you asked for a packaged build and gave me no manifest".
# This script packages EXTERNALLY instead - publish a plain layout, drop the
# manifest in below, then makeappx - so the project stays unpackaged here and the
# flag only broke the publish.
Write-Host "Publishing $rid..."
# WindowsAppSdkBootstrapInitialize=false is required and not cosmetic. The project
# is WindowsPackageType=None (it has to be - see the note above), which injects the
# Windows App SDK auto-initializer: a bootstrapper whose whole job is finding the
# framework for an UNPACKAGED process. Inside a packaged app it has no business
# running, and the package carries Microsoft.WindowsAppRuntime.Bootstrap.dll with
# nothing legitimate to do. The sibling apps suppress it by publishing with
# WindowsPackageType=MSIX; that route is closed here because EnableMsixTooling is
# on, which makes the SDK demand an <AppxManifest> item the project deliberately
# does not have. This property is the same suppression without the conflict.
& dotnet publish $project `
    -c Release `
    -r $rid `
    -p:Platform=$Platform `
    -p:SelfContained=true `
    -p:WindowsAppSdkBootstrapInitialize=false `
    -o $layout
if ($LASTEXITCODE -ne 0) { throw 'dotnet publish failed' }

# Widget providers only work from an installed package. Publish the provider
# into a subdirectory so its .NET runtime and projection assemblies cannot
# collide with the tray app. Both use the Windows App Runtime framework the package
# manifest requires, so neither carries a copy of it.
$widgetLayout = Join-Path $layout 'Widget'
& dotnet publish $widgetProject `
    -c Release `
    -r $rid `
    -p:Platform=$Platform `
    -p:SelfContained=true `
    -p:WindowsAppSdkBootstrapInitialize=false `
    -o $widgetLayout
if ($LASTEXITCODE -ne 0) { throw 'widget dotnet publish failed' }

# A kit update can raise the Windows App SDK without touching the manifest. Windows would
# then install the package beside an older runtime and the app would not start.
foreach ($shipped in @($project, $widgetProject)) {
    $assets = Join-Path (Split-Path -Parent $shipped) 'obj\project.assets.json'
    $requirement = Get-WindowsAppRuntimeRequirement $assets
    $runtimeError = Test-WindowsAppRuntimeDependency (Join-Path $msixDir 'Package.appxmanifest') $requirement
    if ($runtimeError) { throw $runtimeError }
    Write-Host "Manifest requires $($requirement.Name) $($requirement.Version) or later."
}

# The notices list both projects' packages, since both ship in the package.
Write-DesktopNotices $layout @($project, $widgetProject)

# --- Assemble the layout --------------------------------------------------

# Compiled XAML, copied by hand because `dotnet publish` does not emit it.
#
# This is the bug that made every MSIX this script has ever produced unusable, and
# it is invisible until you install one: the package builds, signs and installs
# perfectly, then the process dies in the App constructor when InitializeComponent
# cannot find its .xbf. That is before OnLaunched, so before NLog and before
# StartupDiagnostics - no crash dialog, no event log entry, no startup.log, just a
# process that exits in under a second. It went unnoticed because CI's packaging
# step is continue-on-error and nobody had installed the result.
#
# The .xbf files exist in the RID build directory; only the publish output lacks
# them. Their layout under bin/ mirrors the package, so the relative paths carry
# over as-is. The RID folder is located by search rather than by a composed path,
# so a target-framework bump does not silently break the copy.
$releaseDir = Join-Path (Split-Path -Parent $project) "bin\$Platform\Release"
$buildDir = (Get-ChildItem $releaseDir -Directory -Recurse -Filter $rid -ErrorAction SilentlyContinue |
             Select-Object -First 1).FullName
if (-not $buildDir) { throw "Build output not found for the XAML copy: no '$rid' folder under $releaseDir" }

$xbf = @(Get-ChildItem $buildDir -Filter *.xbf -Recurse)
if ($xbf.Count -eq 0) { throw "No compiled XAML (.xbf) under $buildDir - the package would not start." }
foreach ($file in $xbf) {
    $relative = $file.FullName.Substring($buildDir.Length).TrimStart('\')
    $target = Join-Path $layout $relative
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
    Copy-Item $file.FullName $target -Force
}
Write-Host "Copied $($xbf.Count) compiled XAML file(s) into the layout."

Copy-Item $imagesDir (Join-Path $layout 'Images') -Recurse -Force

$manifestOut = Join-Path $layout 'AppxManifest.xml'
(Get-Content (Join-Path $msixDir 'Package.appxmanifest') -Raw) `
    -replace 'VERSION_PLACEHOLDER', $manifestVersion `
    -replace 'ARCH_PLACEHOLDER', $Platform.ToLower() |
    Set-Content $manifestOut -Encoding UTF8

# Default sideload builds use a local identity. Explicit Store-identity updates
# retain the existing family and require its matching publisher certificate.
#
# Both attributes have to move together. The package family name is a hash of
# Name + Publisher, and Windows refuses to install a package whose declared
# Publisher is not the subject of the certificate that signed it - so leaving the
# Partner Center Publisher in place while signing with a dev cert produces a
# package that builds, signs, and then fails at install with a bare
# "publisher name doesn't match".
if (-not $Store) {
    # The certificate was checked at the top; load it to read its subject.
    $secure = ConvertTo-SecureString $CertPassword -AsPlainText -Force
    $cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($CertPath, $secure)

    # Edited through the XML DOM, not a -replace: Name="..." also appears on
    # TargetDeviceFamily and on every Capability, so a string substitution broad
    # enough to catch the identity is broad enough to corrupt those.
    [xml]$doc = Get-Content $manifestOut -Raw
    if ($StoreIdentity) {
        if ($doc.Package.Identity.Publisher -ne $cert.Subject) {
            throw 'The signing certificate does not match the Store publisher.'
        }
        Write-Host "Signed Store identity: $($doc.Package.Identity.Name) / $($cert.Subject)"
    } else {
        $doc.Package.Identity.SetAttribute('Name', 'Persistent.Desktop')
        $doc.Package.Identity.SetAttribute('Publisher', $cert.Subject)
        $doc.Save($manifestOut)
        Write-Host "Sideload identity: Persistent.Desktop / $($cert.Subject)"
    }
} else {
    [xml]$doc = Get-Content $manifestOut -Raw
    Write-Host "Store identity: $($doc.Package.Identity.Name) / $($doc.Package.Identity.Publisher)"
}

# --- Package resource index ------------------------------------------------
# Resolve the same canonical/prepared catalog directory as the native projects.
$catalogDirectory = (& dotnet msbuild $project -nologo -getProperty:LocalizationCatalogDirectory | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $catalogDirectory)) { throw 'Could not resolve LocalizationCatalogDirectory.' }
$resourceScript = Join-Path $msixDir 'package-resources.ps1'
$resourceEvidence = Join-Path $root "artifacts\package-resources\$Platform"
& $resourceScript -CatalogDirectory $catalogDirectory -Layout $layout -MakePri $makepri -EvidenceDirectory $resourceEvidence

# --- Package --------------------------------------------------------------
$outName = "Persistent.Desktop_${version}_$Platform.msix"
$outPath = Join-Path $msixDir $outName
if (Test-Path $outPath) { Remove-Item $outPath -Force }

& $makeappx pack /d $layout /p $outPath /o
if ($LASTEXITCODE -ne 0) { throw 'makeappx failed' }

# The packed file, not the layout, is what ships: fail when it lacks the notices.
$noticesError = Test-PackageNotices $outPath
if ($noticesError) { throw $noticesError }
Write-Host "Package contains $NoticesFileName."

# Reopen the finished package: a key in some other PRI is not manifest resolution.
& $resourceScript -CatalogDirectory $catalogDirectory -Layout $layout -MakePri $makepri `
    -EvidenceDirectory (Join-Path $resourceEvidence 'packaged') -PackagePath $outPath -MakeAppx $makeappx


if (-not $Store) {
    # Store installations are bundles. Preserve that package shape for an
    # in-place Release sideload, with one architecture and one signed artifact.
    if ($StoreIdentity) {
        $bundleInput = Join-Path $env:TEMP "PersistentSideload-$([guid]::NewGuid().ToString('N'))"
        $bundlePath = [System.IO.Path]::ChangeExtension($outPath, '.msixbundle')
        try {
            New-Item -ItemType Directory -Path $bundleInput | Out-Null
            Copy-Item $outPath -Destination $bundleInput
            & $makeappx bundle /d $bundleInput /p $bundlePath /bv $manifestVersion /o
            if ($LASTEXITCODE -ne 0) { throw 'MakeAppx failed to bundle the Release sideload.' }
        } finally {
            if (Test-Path $bundleInput) { Remove-Item $bundleInput -Recurse -Force }
        }
        Remove-Item $outPath -Force
        $outPath = $bundlePath
    }
    & $signtool sign /fd SHA256 /a /f $CertPath /p $CertPassword $outPath
    if ($LASTEXITCODE -ne 0) { throw 'signtool failed' }
    Write-Host "Signed."
    Write-Host "Sideload installs need the dev certificate trusted once:"
    Write-Host "  Import-Certificate -FilePath <exported .cer> -CertStoreLocation Cert:\LocalMachine\Root"
} else {
    # Left unsigned on purpose: the Store re-signs at ingestion, and a package
    # signed with anything else here would have that signature thrown away.
    Write-Host "Unsigned (the Store signs it)."
}

Write-Host ""
Write-Host "Built $outPath"

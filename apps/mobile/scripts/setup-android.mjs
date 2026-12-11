#!/usr/bin/env node
/**
 * Wire the custom native AlarmPlugin into the generated Capacitor Android
 * project. Run after `cap add android`; idempotent, so it's safe to re-run after
 * `cap sync` regenerates files.
 *
 * It performs the three manual steps the README used to describe:
 *   1. Copy android-plugin/*.kt into the app's java/ca/persistent/app/alarm/.
 *   2. Merge android-plugin/AndroidManifest.additions.xml into the app manifest
 *      (permissions as <manifest> children, components inside <application>),
 *      guarded by marker comments.
 *   3. Replace the generated MainActivity with one that registers AlarmPlugin.
 *
 * Requires the Android project to exist (a JDK + Android SDK are needed to then
 * build it; this script only edits source files).
 */
import {
  existsSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  readdirSync,
  rmSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const mobileRoot = join(here, '..')
const pluginDir = join(mobileRoot, 'android-plugin')
const androidApp = join(mobileRoot, 'android', 'app', 'src', 'main')
const appPkgDir = join(androidApp, 'java', 'ca', 'persistent', 'app')
const alarmPkgDir = join(appPkgDir, 'alarm')

const BEGIN_PERMS = '<!-- BEGIN persistent-alarm permissions -->'
const END_PERMS = '<!-- END persistent-alarm permissions -->'
const BEGIN_COMP = '<!-- BEGIN persistent-alarm components -->'
const END_COMP = '<!-- END persistent-alarm components -->'

function fail(message) {
  console.error(`\n[setup-android] ${message}\n`)
  process.exit(1)
}

if (!existsSync(join(mobileRoot, 'android'))) {
  fail(
    'No android/ project found. Run `npx cap add android` first (needs the Android SDK).',
  )
}

// Shared JSON catalogs are the source for every runtime; never translate generated android/ files.
const localizationAssets = join(androidApp, 'assets', 'localization')
mkdirSync(localizationAssets, { recursive: true })
for (const file of readdirSync(
  join(mobileRoot, '../../packages/shared/src/messages'),
).filter((name) => name.endsWith('.json'))) {
  copyFileSync(
    join(mobileRoot, '../../packages/shared/src/messages', file),
    join(localizationAssets, file),
  )
}

// --- 1. Copy the Kotlin sources ---------------------------------------------
// Most sources are shared. The exceptions belong to the `direct` flavor's source set
// rather than main (see step 1b), each because Google Play would object to it:
//   - UpdatePlugin installs downloaded APKs, which Play forbids outright.
//   - The Android Auto car screen must declare one of Auto's approved app categories,
//     and a reminder app is none of them — so it stays out of the reviewed build
//     rather than risking a rejection. The notification mirror rides along with it:
//     both are the one `<uses name="template"/>` claim, and that claim needs a category.
/**
 * The Android Auto app descriptor, relative to `android-res/`. Direct-only for the same
 * reason as the car screen, and now for literally the same declaration. See 1c below.
 */
const AUTO_DESC_REL = join('xml', 'automotive_app_desc.xml')
const DIRECT_ONLY_RES = [
  AUTO_DESC_REL,
  join('drawable', 'ic_action_done.xml'),
  join('drawable', 'ic_action_snooze.xml'),
]

const DIRECT_ONLY_KT = new Set([
  'UpdatePlugin.kt',
  'CarProjection.kt',
  'CarNotificationProjection.kt',
  'CarListRefresh.kt',
  'ReminderCarAppService.kt',
  'ReminderListScreen.kt',
  'ReminderDetailScreen.kt',
  'CarSnoozeScreen.kt',
  'CarReminders.kt',
])

mkdirSync(alarmPkgDir, { recursive: true })
const kotlinFiles = readdirSync(pluginDir)
  .filter((f) => f.endsWith('.kt'))
  .filter((f) => !DIRECT_ONLY_KT.has(f))
for (const file of kotlinFiles) {
  copyFileSync(join(pluginDir, file), join(alarmPkgDir, file))
}
// Native JVM tests and pure Java test helpers live beside the overlay, outside the generated project.
const nativeTestsDir = join(mobileRoot, 'android-tests')
const generatedTestsDir = join(
  mobileRoot,
  'android/app/src/test/java/ca/persistent/app/alarm',
)
mkdirSync(generatedTestsDir, { recursive: true })
for (const file of readdirSync(nativeTestsDir).filter(
  (name) => name.endsWith('.kt') || name.endsWith('.java'),
)) {
  copyFileSync(join(nativeTestsDir, file), join(generatedTestsDir, file))
}
// Regex initialization must also run on Android: desktop JVM regex semantics differ from ICU.
const deviceTestsDir = join(nativeTestsDir, 'device')
const generatedDeviceTestsDir = join(
  mobileRoot,
  'android/app/src/androidTest/java/ca/persistent/app/alarm',
)
mkdirSync(generatedDeviceTestsDir, { recursive: true })
for (const file of readdirSync(deviceTestsDir).filter((name) =>
  name.endsWith('.kt'),
)) {
  copyFileSync(join(deviceTestsDir, file), join(generatedDeviceTestsDir, file))
}
// A pre-flavor checkout put UpdatePlugin.kt in main; leaving it there would
// compile it into the play flavor too, so drop any stale copy.
for (const file of DIRECT_ONLY_KT) {
  const stale = join(alarmPkgDir, file)
  if (existsSync(stale)) {
    rmSync(stale)
    console.log(
      `[setup-android] removed stale ${file} from src/main (now direct-only)`,
    )
  }
}
console.log(
  `[setup-android] copied ${kotlinFiles.length} Kotlin sources -> ${alarmPkgDir}`,
)

// --- 1b. Flavor source sets (play | direct) ---------------------------------
// `play`   — the Play Store build: no updater marker, never REQUEST_INSTALL_PACKAGES.
// `direct`: legacy/local build; registers the empty UpdatePlugin marker only.
// Both provide ca.persistent.app.FlavorPlugins so the shared MainActivity can
// call it without naming a class that only exists in one flavor.
const flavorSrcDir = join(pluginDir, 'flavor')
for (const flavor of ['play', 'direct']) {
  const srcDir = join(flavorSrcDir, flavor)
  if (!existsSync(srcDir)) fail(`Missing flavor sources at ${srcDir}`)
  const destPkg = join(
    mobileRoot,
    'android',
    'app',
    'src',
    flavor,
    'java',
    'ca',
    'persistent',
    'app',
  )
  mkdirSync(destPkg, { recursive: true })
  copyFileSync(
    join(srcDir, 'FlavorPlugins.java'),
    join(destPkg, 'FlavorPlugins.java'),
  )

  const flavorManifestSrc = join(srcDir, 'AndroidManifest.xml')
  if (existsSync(flavorManifestSrc)) {
    const destRoot = join(mobileRoot, 'android', 'app', 'src', flavor)
    mkdirSync(destRoot, { recursive: true })
    copyFileSync(flavorManifestSrc, join(destRoot, 'AndroidManifest.xml'))
  }

  // Flavor implementations that shared code calls without importing a library that
  // does not belong in the other artifact (for example the Play no-op projection).
  const flavorAlarmPkg = join(destPkg, 'alarm')
  for (const file of readdirSync(srcDir).filter((name) =>
    name.endsWith('.kt'),
  )) {
    mkdirSync(flavorAlarmPkg, { recursive: true })
    copyFileSync(join(srcDir, file), join(flavorAlarmPkg, file))
  }
}
// UpdatePlugin only exists in the direct flavor.
const directAlarmPkg = join(
  mobileRoot,
  'android',
  'app',
  'src',
  'direct',
  'java',
  'ca',
  'persistent',
  'app',
  'alarm',
)
mkdirSync(directAlarmPkg, { recursive: true })
for (const file of DIRECT_ONLY_KT) {
  copyFileSync(join(pluginDir, file), join(directAlarmPkg, file))
}

// --- 1c. The Android Auto declaration is direct-only -------------------------
// `com.google.android.gms.car.application` (flavor/direct/AndroidManifest.xml) opts an
// app into Auto. A reminder app has no approved templated-app category, and its earlier
// notification declaration caused a messaging-app review it could not pass. Every Auto
// declaration and resource therefore lives in `direct`.
const directRes = join(mobileRoot, 'android', 'app', 'src', 'direct', 'res')
for (const resource of DIRECT_ONLY_RES) {
  const destination = join(directRes, resource)
  mkdirSync(dirname(destination), { recursive: true })
  copyFileSync(join(mobileRoot, 'android-res', resource), destination)

  // Earlier checkouts copied the Auto descriptor and action icons into src/main,
  // where they would ship in the Play AAB even though no Play code uses them.
  const stale = join(androidApp, 'res', resource)
  if (existsSync(stale)) {
    rmSync(stale)
    console.log(
      `[setup-android] removed stale ${resource} from src/main (now direct-only)`,
    )
  }
}

console.log('[setup-android] installed play/direct flavor source sets')

// --- 2. Merge the manifest additions ----------------------------------------
const manifestPath = join(androidApp, 'AndroidManifest.xml')
if (!existsSync(manifestPath)) fail(`Manifest not found at ${manifestPath}`)

const additions = readFileSync(
  join(pluginDir, 'AndroidManifest.additions.xml'),
  'utf8',
)
const appMarker = '<!-- ===== inside <application> ===== -->'
const [permsRaw, compsRaw] = additions.split(appMarker)
const permissions = permsRaw
  .split('\n')
  .filter(
    (line) =>
      line.trim().startsWith('<uses-permission') ||
      line.trim().startsWith('<uses-feature') ||
      line.trim().startsWith('<uses-sdk'),
  )
  .join('\n')
const components = compsRaw.trim()

let manifest = readFileSync(manifestPath, 'utf8')

function replaceBlock(source, begin, end, body) {
  const block = `${begin}\n${body}\n${end}`
  if (source.includes(begin) && source.includes(end)) {
    const re = new RegExp(`${escapeRe(begin)}[\\s\\S]*?${escapeRe(end)}`)
    return source.replace(re, block)
  }
  return null // signal: not yet inserted
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Permissions: refresh existing block, else insert right after the <manifest ...> tag.
const permsBlock = `${BEGIN_PERMS}\n${permissions}\n${END_PERMS}`
const permsReplaced = replaceBlock(
  manifest,
  BEGIN_PERMS,
  END_PERMS,
  permissions,
)
if (permsReplaced) {
  manifest = permsReplaced
} else {
  manifest = manifest.replace(
    /(<manifest\b[^>]*>)/,
    `$1\n    ${permsBlock.replace(/\n/g, '\n    ')}`,
  )
}

// Components: refresh existing block, else insert right before </application>.
const compsBlock = `${BEGIN_COMP}\n${components}\n${END_COMP}`
const compsReplaced = replaceBlock(manifest, BEGIN_COMP, END_COMP, components)
if (compsReplaced) {
  manifest = compsReplaced
} else {
  manifest = manifest.replace(
    /(<\/application>)/,
    `    ${compsBlock.replace(/\n/g, '\n    ')}\n$1`,
  )
}

// The components block uses tools:node="remove" (to drop Capacitor's FCM service
// in favour of our FcmService), which needs the tools namespace on <manifest>.
if (!manifest.includes('xmlns:tools=')) {
  manifest = manifest.replace(
    /<manifest\b/,
    '<manifest xmlns:tools="http://schemas.android.com/tools"',
  )
}

// Predictive back is ON, and it is written here explicitly rather than left to the
// targetSdk default, because this is a guarantee decision rather than a styling one.
//
// An activity that gets predictive back stops receiving `onBackPressed()` and
// `KEYCODE_BACK` entirely, and two of this app's back behaviours were built on exactly
// those: `AlarmActivity` did nothing on Back, which is what stops it dismissing a
// ringing alarm's full-screen surface (only Done/Snooze leave it), and
// `SnoozePickerActivity` used it to step out of the custom-duration view. Both are
// plain `android.app.Activity` subclasses, so nothing bridged the old API to the new
// one for them; both now register with `OnBackInvokedDispatcher` through
// `BackInterception`, keeping `onBackPressed` for API 22 to 32.
//
// The web hierarchy in `native/useNativeBack.ts` needed no migration: Capacitor's
// `@capacitor/app` already dispatches `backButton` from an `OnBackPressedCallback` on
// the activity's `OnBackPressedDispatcher`, which AndroidX bridges itself.
//
// This was `false` for one release (0.21.1, the targetSdk 36 compliance bump), so the
// API level could move without the behaviour moving with it. Do not set it back
// without also reverting `BackInterception`: with the callbacks registered and the
// attribute false, `onBackPressed` runs AND nothing consumes the gesture on 33+.
// See docs/alarm-architecture.md (Predictive back).
if (!manifest.includes('android:enableOnBackInvokedCallback')) {
  manifest = manifest.replace(
    /<application\b/,
    '<application android:enableOnBackInvokedCallback="true"',
  )
  console.log(
    '[setup-android] opted in to predictive back (see the note in this script)',
  )
} else {
  // An earlier run of this script wrote the opt-out into a generated project that is
  // gitignored and therefore long-lived. Move it forward rather than leaving a stale
  // `false` to quietly disagree with the code.
  manifest = manifest.replace(
    /android:enableOnBackInvokedCallback="false"/,
    'android:enableOnBackInvokedCallback="true"',
  )
}

// Android backup is off. Every reminder lives on the server and the app re-syncs
// from it on sign-in, so a Google backup would copy cloud data the account already
// holds; all it adds is a Data Safety obligation and a second copy of reminder
// content (including the doses on pre-existing medication reminders) somewhere the
// user never chose to put it. Written here rather than in the manifest because the
// Capacitor template ships `true` and the generated project is gitignored, so a
// hand edit would not survive a re-run.
//
// This covers cloud backup only. On API 31+ device-to-device transfer is governed
// separately by `android:dataExtractionRules`, left alone deliberately: a
// phone-to-phone copy never reaches Google, and the app re-syncs either way.
if (manifest.includes('android:allowBackup=')) {
  manifest = manifest.replace(
    /android:allowBackup="true"/,
    'android:allowBackup="false"',
  )
} else {
  manifest = manifest.replace(
    /<application\b/,
    '<application android:allowBackup="false"',
  )
}

// Explicit catalog declaration avoids advertising unrelated dependency resource languages.
manifest = manifest.replace(/android:localeConfig="[^"]*"/g, '')
manifest = manifest.replace(
  /<application\b/,
  '<application android:localeConfig="@xml/locale_config"',
)
// Keep the live hosted editor mounted when the system per-app language changes.
manifest = manifest.replace(
  /android:configChanges="([^"]*)"/g,
  (_match, flags) => {
    const values = [
      ...new Set([...flags.split('|'), 'locale', 'layoutDirection']),
    ]
    return `android:configChanges="${values.join('|')}"`
  },
)
const localeConfigDir = join(androidApp, 'res', 'xml')
mkdirSync(localeConfigDir, { recursive: true })
const localeIds = [
  'en-US',
  'en-CA',
  'es-ES',
  'fr-FR',
  'fr-CA',
  'de-DE',
  'zh-CN',
  'pt-BR',
  'ja-JP',
]
writeFileSync(
  join(localeConfigDir, 'locale_config.xml'),
  `<?xml version="1.0" encoding="utf-8"?>
<locale-config xmlns:android="http://schemas.android.com/apk/res/android">
${localeIds.map((locale) => `    <locale android:name="${locale}" />`).join('\n')}
</locale-config>
`,
)

writeFileSync(manifestPath, manifest)
console.log(
  '[setup-android] merged permissions + components into AndroidManifest.xml',
)

// --- 3. Register the plugin via MainActivity --------------------------------
mkdirSync(appPkgDir, { recursive: true })
// Remove a generated Kotlin MainActivity if present, to avoid a duplicate class.
const generatedKt = join(appPkgDir, 'MainActivity.kt')
if (existsSync(generatedKt)) rmSync(generatedKt)
copyFileSync(
  join(pluginDir, 'MainActivity.java'),
  join(appPkgDir, 'MainActivity.java'),
)
console.log(
  '[setup-android] installed MainActivity.java (registers AlarmPlugin)',
)

// --- 4. Enable Kotlin -------------------------------------------------------
// The plugin sources are Kotlin but Capacitor's generated app module is
// Java-only, so apply the Kotlin Gradle plugin (idempotent). Kotlin 1.9.24 still
// builds with the AGP 8.13 / Gradle 8.14.3 toolchain pinned below; Capacitor 8's
// guide suggests 2.2.20 for Kotlin projects, which is a separate change.
const KOTLIN_VERSION = '1.9.24'
const rootGradlePath = join(mobileRoot, 'android', 'build.gradle')
const appGradlePath = join(mobileRoot, 'android', 'app', 'build.gradle')

let rootGradle = readFileSync(rootGradlePath, 'utf8')
if (!rootGradle.includes('kotlin-gradle-plugin')) {
  rootGradle = rootGradle.replace(
    /(classpath 'com\.android\.tools\.build:gradle:[^']+')/,
    `$1\n        classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin:${KOTLIN_VERSION}'`,
  )
  writeFileSync(rootGradlePath, rootGradle)
  console.log('[setup-android] added Kotlin classpath to android/build.gradle')
}

let appGradle = readFileSync(appGradlePath, 'utf8')
if (!appGradle.includes("apply plugin: 'kotlin-android'")) {
  appGradle = appGradle.replace(
    /(apply plugin: 'com\.android\.application'\n)/,
    `$1apply plugin: 'kotlin-android'\n`,
  )
  writeFileSync(appGradlePath, appGradle)
  console.log(
    '[setup-android] applied kotlin-android plugin in android/app/build.gradle',
  )
}

// Play requires this package name for the listing. applicationId is independent of
// the Kotlin/Java namespace, so the sources stay under ca.persistent.app and only
// the installed identity of the Play build changes.
const PLAY_APPLICATION_ID = 'ca.dynamicsolutions.persistent'

// --- 4a1. SDK level + toolchain ---------------------------------------------
// Capacitor 8's template already ships compileSdk/targetSdk 36, AGP 8.13.0 and
// Gradle 8.14.3, but the pins stay here so a template change cannot move them: Google
// Play requires updates to target the API level of the last Android release (36 from
// 2026-08-30). The three versions move together or not
// at all — AGP caps the compileSdk it will build (8.6 stops at 35, 8.13 reaches 36.1),
// and each AGP needs its own minimum Gradle (8.13 needs Gradle 8.13; the pin follows Capacitor 8's template, 8.14.3). Each patch is
// idempotent (it matches the old value only).
// Play automatic protection requires Android 7.0+. Keep both distributions on
// the same supported floor rather than inheriting the template's default (API 24 in
// Capacitor 8, API 22 before it), so a template change cannot move the floor.
const MIN_SDK = 24
const TARGET_SDK = 36
const AGP_VERSION = '8.13.2'
const GRADLE_VERSION = '8.14.3'

{
  const variablesPath = join(mobileRoot, 'android', 'variables.gradle')
  if (!existsSync(variablesPath)) {
    fail(
      'Cannot locate android/variables.gradle to set the supported SDK floor.',
    )
  }
  if (existsSync(variablesPath)) {
    let v = readFileSync(variablesPath, 'utf8')
    const before = v
    if (!/minSdkVersion\s*=\s*\d+/.test(v)) {
      fail('Cannot locate minSdkVersion in android/variables.gradle.')
    }
    v = v.replace(/minSdkVersion\s*=\s*\d+/, `minSdkVersion = ${MIN_SDK}`)
    v = v.replace(
      /compileSdkVersion\s*=\s*\d+/,
      `compileSdkVersion = ${TARGET_SDK}`,
    )
    v = v.replace(
      /targetSdkVersion\s*=\s*\d+/,
      `targetSdkVersion = ${TARGET_SDK}`,
    )
    if (v !== before) {
      writeFileSync(variablesPath, v)
      console.log(
        `[setup-android] set minSdk to ${MIN_SDK}, compileSdk/targetSdk to ${TARGET_SDK}`,
      )
    }
  }

  let rg = readFileSync(rootGradlePath, 'utf8')
  const agpBefore = rg
  rg = rg.replace(
    /classpath 'com\.android\.tools\.build:gradle:[^']+'/,
    `classpath 'com.android.tools.build:gradle:${AGP_VERSION}'`,
  )
  if (rg !== agpBefore) {
    writeFileSync(rootGradlePath, rg)
    console.log(`[setup-android] set Android Gradle Plugin to ${AGP_VERSION}`)
  }

  const wrapperPath = join(
    mobileRoot,
    'android',
    'gradle',
    'wrapper',
    'gradle-wrapper.properties',
  )
  if (existsSync(wrapperPath)) {
    let w = readFileSync(wrapperPath, 'utf8')
    const wBefore = w
    w = w.replace(/gradle-[\d.]+-all\.zip/, `gradle-${GRADLE_VERSION}-all.zip`)
    if (w !== wBefore) {
      writeFileSync(wrapperPath, w)
      console.log(`[setup-android] set Gradle wrapper to ${GRADLE_VERSION}`)
    }
  }
}

// --- 4a2. Product flavors (play | direct) -----------------------------------
// The flavors differ in what Play would reject: `direct` carries the Android Auto
// declarations and the UpdatePlugin presence marker, `play` neither. The in-app
// updater and REQUEST_INSTALL_PACKAGES are retired from both. Legacy/local direct
// installs use a different applicationId and cannot be replaced in place by the Play app.
{
  let g = readFileSync(appGradlePath, 'utf8')
  // A project generated before the applicationId override already has the flavor
  // block, so the "add it once" path below would skip it forever and the Play
  // build would keep the wrong package name. Patch the existing block too.
  if (g.includes('flavorDimensions') && !g.includes(PLAY_APPLICATION_ID)) {
    g = g.replace(
      /(play\s*\{\s*\n\s*dimension "distribution")/,
      `$1\n            applicationId "${PLAY_APPLICATION_ID}"`,
    )
    writeFileSync(appGradlePath, g)
    console.log(
      `[setup-android] set play applicationId to ${PLAY_APPLICATION_ID}`,
    )
  }
  if (!g.includes('flavorDimensions')) {
    g = g.replace(
      /(\n\s*buildTypes\s*\{)/,
      `
    flavorDimensions "distribution"
    productFlavors {
        play {
            dimension "distribution"
            // Play requires this package name for the listing. applicationId is
            // independent of the Kotlin/Java namespace, so the sources stay under
            // ca.persistent.app and only the installed identity changes.
            applicationId "${PLAY_APPLICATION_ID}"
        }
        direct {
            dimension "distribution"
        }
    }
$1`,
    )
    writeFileSync(appGradlePath, g)
    console.log('[setup-android] added play/direct product flavors')
  }
}

// --- 4b. Launcher icons -----------------------------------------------------
// Overlay our app icon (the bell, generated by devkit-icons from assets/brand/
// into android-res/) onto the generated res/, replacing Capacitor's default icon.
const iconOverlay = join(mobileRoot, 'android-res')

/**
 * Icon files the overlay must not leave behind, relative to res/. The template's
 * `drawable-v24` foreground would win over our `drawable/` one on every supported
 * API level (minSdk 24), showing Capacitor's art; the mipmap foreground PNGs and
 * `ic_stat_bell` are from the template or the previous hand-made icon set. The
 * overlay copy only adds files, so each is removed here.
 */
const STALE_ICON_RES = [
  'drawable-v24/ic_launcher_foreground.xml',
  'drawable/ic_stat_bell.xml',
  ...['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'].map(
    (density) => `mipmap-${density}/ic_launcher_foreground.png`,
  ),
]
for (const resource of STALE_ICON_RES) {
  const stale = join(androidApp, 'res', resource)
  if (existsSync(stale)) {
    rmSync(stale)
    console.log(`[setup-android] removed stale icon ${resource}`)
  }
}

if (existsSync(iconOverlay)) {
  // Everything except Android Auto resources, which belong to the `direct` flavor
  // along with the code and manifest entry that use them (see 1c).
  cpSync(iconOverlay, join(androidApp, 'res'), {
    recursive: true,
    filter: (src) =>
      !DIRECT_ONLY_RES.some((resource) => src.endsWith(resource)),
  })
  console.log('[setup-android] applied custom launcher icons')
}

// --- 4c. Credential Manager (passkeys in the WebView) -----------------------
// androidx.credentials lets PasskeyPlugin bridge WebAuthn to the system passkey
// UI (the WebView has no navigator.credentials).
{
  let g = readFileSync(appGradlePath, 'utf8')
  if (!g.includes('androidx.credentials:credentials')) {
    g = g.replace(
      /dependencies\s*\{/,
      `dependencies {
    implementation "androidx.credentials:credentials:1.3.0"
    implementation "androidx.credentials:credentials-play-services-auth:1.3.0"
    implementation "com.google.android.libraries.identity.googleid:googleid:1.1.1"`,
    )
    writeFileSync(appGradlePath, g)
    console.log('[setup-android] added androidx.credentials dependencies')
  }
}

// --- 4d. Firebase Cloud Messaging (FcmService) ------------------------------
// FcmService subclasses @capacitor/push-notifications' MessagingService, so the
// app module needs firebase-messaging on its own compile classpath (the plugin
// declares it `implementation`, which doesn't leak transitively). The version
// tracks the one the push plugin resolves. The google-services plugin still only
// applies when google-services.json is present (handled in the generated
// app/build.gradle), so FCM stays inert until the operator drops that file in.
{
  let g = readFileSync(appGradlePath, 'utf8')
  if (!g.includes('com.google.firebase:firebase-messaging')) {
    g = g.replace(
      /dependencies\s*\{/,
      `dependencies {
    implementation "com.google.firebase:firebase-messaging:25.0.1"`,
    )
    writeFileSync(appGradlePath, g)
    console.log('[setup-android] added firebase-messaging dependency')
  }
}

// --- 4e. WorkManager (autonomous background sync) ---------------------------
// SyncWorker keeps the on-device alarm set fresh from the server without the
// WebView or a server push (see docs/alarm-architecture.md); WorkManager isn't a
// default Capacitor dependency, so the app module needs work-runtime on its
// compile classpath. WorkManager self-initializes via androidx-startup (no
// manifest wiring needed).
{
  let g = readFileSync(appGradlePath, 'utf8')
  if (!g.includes('androidx.work:work-runtime')) {
    g = g.replace(
      /dependencies\s*\{/,
      `dependencies {
    implementation "androidx.work:work-runtime-ktx:2.9.1"`,
    )
    writeFileSync(appGradlePath, g)
    console.log('[setup-android] added androidx.work (WorkManager) dependency')
  }
}

// --- 4f. Android Auto (CarConnection projection detection) ------------------
// CarProjection observes androidx.car.app's CarConnection to tell when the phone is
// projecting to Android Auto, and CarNotificationProjection adds CarAppExtender metadata.
// Both implementations and this dependency are direct-only. 1.4.0 is compatible with
// the compileSdk/AGP this script pins above and its minSdk 23 is below our API 24
// floor. (It named compileSdk 34 / AGP 8.2.1 until those pins moved on without it.)
{
  let g = readFileSync(appGradlePath, 'utf8')
  const sharedCarDependency =
    /^\s*implementation\s+["']androidx\.car\.app:app:[^"']+["']\s*$/m
  if (sharedCarDependency.test(g)) {
    g = g.replace(
      sharedCarDependency,
      '    directImplementation "androidx.car.app:app:1.4.0"',
    )
    writeFileSync(appGradlePath, g)
    console.log(
      '[setup-android] moved androidx.car.app dependency to direct flavor',
    )
  } else if (!g.includes('androidx.car.app:app')) {
    g = g.replace(
      /dependencies\s*\{/,
      `dependencies {
    directImplementation "androidx.car.app:app:1.4.0"`,
    )
    writeFileSync(appGradlePath, g)
    console.log(
      '[setup-android] added androidx.car.app (Android Auto) dependency',
    )
  }
}

// --- 4g. ViewPager2 (the full-screen alarm's queue) -------------------------
// Several occurrences can ring at once (they are independent — see
// notification-behavior.md §4), so AlarmActivity pages through them rather than
// showing one and losing the rest. ViewPager2 brings recyclerview transitively;
// the pages are plain views from a RecyclerView.Adapter, so no fragment/AppCompat
// dependency comes with it (AlarmActivity is a bare android.app.Activity).
{
  let g = readFileSync(appGradlePath, 'utf8')
  if (!g.includes('androidx.viewpager2:viewpager2')) {
    g = g.replace(
      /dependencies\s*\{/,
      `dependencies {
    implementation "androidx.viewpager2:viewpager2:1.1.0"`,
    )
    writeFileSync(appGradlePath, g)
    console.log(
      '[setup-android] added androidx.viewpager2 (alarm surface paging) dependency',
    )
  }
}

// --- 4h. Third-party notices (HYG-3) ----------------------------------------
// AboutLibraries collects each dependency's licence and android-plugin/
// third-party-notices.gradle renders it into every variant's assets; see that
// file for what fails the build. Pinned exactly: the notices must not change
// with an unreviewed plugin release.
const ABOUT_LIBRARIES_VERSION = '15.3.0'
{
  let root = readFileSync(rootGradlePath, 'utf8')
  if (!root.includes('aboutlibraries-plugin')) {
    root = root
      .replace(
        /(buildscript\s*\{\s*repositories\s*\{[^}]*?mavenCentral\(\))/,
        '$1\n        gradlePluginPortal()',
      )
      .replace(
        /(classpath 'com\.android\.tools\.build:gradle:[^']+')/,
        `$1\n        classpath 'com.mikepenz.aboutlibraries.plugin:aboutlibraries-plugin:${ABOUT_LIBRARIES_VERSION}'`,
      )
    writeFileSync(rootGradlePath, root)
    console.log('[setup-android] added the AboutLibraries plugin classpath')
  }

  copyFileSync(
    join(mobileRoot, 'android-plugin', 'third-party-notices.gradle'),
    join(mobileRoot, 'android', 'app', 'third-party-notices.gradle'),
  )
  let g = readFileSync(appGradlePath, 'utf8')
  if (!g.includes("apply plugin: 'com.mikepenz.aboutlibraries.plugin'")) {
    g = g.replace(
      /(apply plugin: 'kotlin-android'\n)/,
      `$1apply plugin: 'com.mikepenz.aboutlibraries.plugin'\napply from: 'third-party-notices.gradle'\n`,
    )
    writeFileSync(appGradlePath, g)
    console.log('[setup-android] applied third-party notices generation')
  }
}

// --- 4i. DataStore with a 16 KB-safe native library -------------------------
// Firebase and Play services pull in AndroidX DataStore 1.1.x, whose
// libdatastore_shared_counter.so (built with NDK r25c) ends GNU_RELRO off a 16 KB
// boundary; Play Console flags it ("compiled using an older Android NDK
// version"). 1.2.1 ships the library rebuilt with RELRO 16 KB aligned on every
// ABI, and still needs only kotlin-stdlib 2.0.21, which the Kotlin 1.9.24 compiler
// pinned above can read. 1.3.0 needs kotlin-stdlib 2.2.20 and fails to compile
// until Kotlin moves to 2.x. DataStore's modules form an atomic version group, so
// these two direct dependencies raise every transitive DataStore module with them.
{
  let g = readFileSync(appGradlePath, 'utf8')
  if (!g.includes('androidx.datastore:datastore-preferences')) {
    g = g.replace(
      /dependencies\s*\{/,
      `dependencies {
    implementation "androidx.datastore:datastore:1.2.1"
    implementation "androidx.datastore:datastore-preferences:1.2.1"`,
    )
    writeFileSync(appGradlePath, g)
    console.log(
      '[setup-android] added DataStore 1.2.1 (16 KB-aligned native library)',
    )
  }
}

// --- 5. Release signing (when a keystore is provided via env) ---------------
// Local builds set ANDROID_KEYSTORE_* in .env; CI decodes the keystore secret to
// a file and sets the same vars. Passwords are read by Gradle from the env at
// build time (never written into the project).
const keystoreEnv = process.env.ANDROID_KEYSTORE_FILE
if (keystoreEnv) {
  // Relative keystore paths (local .env) are resolved from the repo root, two
  // levels above apps/mobile; CI passes an absolute path.
  const ksSrc = keystoreEnv.startsWith('/')
    ? keystoreEnv
    : join(mobileRoot, '..', '..', keystoreEnv)
  if (existsSync(ksSrc)) {
    copyFileSync(ksSrc, join(mobileRoot, 'android', 'app', 'release.keystore'))
    let g = readFileSync(appGradlePath, 'utf8')
    if (!g.includes('signingConfigs')) {
      g = g.replace(
        /android\s*\{/,
        `android {
    signingConfigs {
        release {
            storeFile file("release.keystore")
            storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD")
            keyAlias System.getenv("ANDROID_KEY_ALIAS")
            keyPassword System.getenv("ANDROID_KEY_PASSWORD")
        }
    }`,
      )
      g = g.replace(
        /(buildTypes\s*\{\s*\n\s*release\s*\{)/,
        `$1\n            signingConfig signingConfigs.release`,
      )
      writeFileSync(appGradlePath, g)
      console.log('[setup-android] configured release signing')
    }
  } else {
    console.log(
      `[setup-android] ANDROID_KEYSTORE_FILE set but not found: ${ksSrc}`,
    )
  }
}

// --- 6. App version from env (CI derives it from the git tag) ----------------
if (process.env.ANDROID_VERSION_NAME || process.env.ANDROID_VERSION_CODE) {
  let g = readFileSync(appGradlePath, 'utf8')
  if (process.env.ANDROID_VERSION_CODE) {
    g = g.replace(
      /versionCode\s+\d+/,
      `versionCode ${Number(process.env.ANDROID_VERSION_CODE)}`,
    )
  }
  if (process.env.ANDROID_VERSION_NAME) {
    g = g.replace(
      /versionName\s+"[^"]*"/,
      `versionName "${process.env.ANDROID_VERSION_NAME}"`,
    )
  }
  writeFileSync(appGradlePath, g)
  console.log('[setup-android] set app version from env')
}

console.log(
  '\n[setup-android] done. Next: `npm run sync` then build in Android Studio.\n',
)

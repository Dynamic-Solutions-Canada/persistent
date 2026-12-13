#!/usr/bin/env node
/**
 * Wire Persistent's Swift sources into the generated Capacitor iOS project. Run after
 * `cap add ios` and after every `cap sync ios`, which rewrites the package file; safe to run
 * again at any time.
 *
 *   1. Copy ios-plugin/*.swift and ios-tests/*.swift into the project, replacing Capacitor's
 *      app and scene delegates. Xcode picks up everything in those two folders by itself.
 *   2. Set the store identity, the iOS 26 floor and the version in the project file, and add
 *      the unit-test target.
 *   3. Add the Info.plist entries and entitlements the app needs, and the iOS 26 floor to the
 *      package file.
 *   4. Write the native words in every language, and the notices of what the shell ships.
 *   5. Draw the app icon from assets/brand/icon-maskable.svg.
 *
 * Edits files only; building needs Xcode.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'
import { Resvg } from '@resvg/resvg-js'

const BUNDLE_ID = 'ca.dynamicsolutions.persistent'
const TEAM_ID = 'G2YFY823CJ'
const MINIMUM_IOS = '26.0'

const mobileRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const app = join(mobileRoot, 'ios', 'App')
const { version } = JSON.parse(
  readFileSync(join(mobileRoot, 'ios-plugin', 'version.json'), 'utf8'),
)

if (!existsSync(app)) {
  console.error(
    '[setup-ios] No ios/ project found. Run `npx cap add ios` first.',
  )
  process.exit(1)
}

/** Replace `from` with `to`, unless `to` is already there. Fails if neither is found. */
function swap(text, from, to, what) {
  if (text.includes(to)) return text
  if (!text.includes(from))
    throw new Error(`[setup-ios] ${what}: Capacitor's template has changed`)
  return text.replaceAll(from, to)
}

for (const [source, target] of [
  ['ios-plugin', join(app, 'App', 'Persistent')],
  ['ios-tests', join(app, 'AppTests')],
]) {
  rmSync(target, { recursive: true, force: true })
  mkdirSync(target, { recursive: true })
  for (const file of readdirSync(join(mobileRoot, source)))
    if (file.endsWith('.swift'))
      cpSync(join(mobileRoot, source, file), join(target, file))
}
for (const name of ['AppDelegate.swift', 'SceneDelegate.swift'])
  rmSync(join(app, 'App', name), { force: true })

const projectFile = join(app, 'App.xcodeproj', 'project.pbxproj')
let project = readFileSync(projectFile, 'utf8')
project = project
  .replace(
    /PRODUCT_BUNDLE_IDENTIFIER = ca\.persistent\.app;/g,
    `PRODUCT_BUNDLE_IDENTIFIER = ${BUNDLE_ID};\n\t\t\t\tDEVELOPMENT_TEAM = ${TEAM_ID};`,
  )
  // Apart from the line above, so a project set up before entitlements existed gains it too.
  .replace(
    /(INFOPLIST_FILE = App\/Info\.plist;)(?!\n\t\t\t\tCODE_SIGN_ENT)/g,
    '$1\n\t\t\t\tCODE_SIGN_ENTITLEMENTS = App/App.entitlements;',
  )
  .replace(
    /IPHONEOS_DEPLOYMENT_TARGET = [\d.]+;/g,
    `IPHONEOS_DEPLOYMENT_TARGET = ${MINIMUM_IOS};`,
  )
  .replace(/MARKETING_VERSION = [\d.]+;/g, `MARKETING_VERSION = ${version};`)
  // Folders Xcode keeps in step with the disk need this project format.
  .replace('objectVersion = 60;', 'objectVersion = 77;')
  .replace('compatibilityVersion = "Xcode 8.0";\n', '')
  .split('\n')
  .filter(
    (line) => !/\/\* (App|Scene)Delegate\.swift( in Sources)? \*\//.test(line),
  )
  .join('\n')

const IDS = {
  sources: '5045AA0000000000000000A1',
  tests: '5045AA0000000000000000A2',
  testTarget: '5045AA0000000000000000B1',
  testProduct: '5045AA0000000000000000B2',
  testSources: '5045AA0000000000000000B3',
  testConfigs: '5045AA0000000000000000B4',
  testDebug: '5045AA0000000000000000B5',
  testRelease: '5045AA0000000000000000B6',
  testDependency: '5045AA0000000000000000B7',
  testProxy: '5045AA0000000000000000B8',
}
const APP_TARGET = '504EC3031FED79650016851F'
const PROJECT = '504EC2FC1FED79650016851F'

if (!project.includes(IDS.sources)) {
  const testSettings = `{
				BUNDLE_LOADER = "$(TEST_HOST)";
				CODE_SIGN_STYLE = Automatic;
				DEVELOPMENT_TEAM = ${TEAM_ID};
				GENERATE_INFOPLIST_FILE = YES;
				IPHONEOS_DEPLOYMENT_TARGET = ${MINIMUM_IOS};
				PRODUCT_BUNDLE_IDENTIFIER = ${BUNDLE_ID}.tests;
				PRODUCT_NAME = "$(TARGET_NAME)";
				SWIFT_VERSION = 5.0;
				TARGETED_DEVICE_FAMILY = "1,2";
				TEST_HOST = "$(BUILT_PRODUCTS_DIR)/App.app/App";
			}`
  project = swap(
    project,
    '/* Begin PBXFrameworksBuildPhase section */',
    `/* Begin PBXContainerItemProxy section */
		${IDS.testProxy} = {isa = PBXContainerItemProxy; containerPortal = ${PROJECT}; proxyType = 1; remoteGlobalIDString = ${APP_TARGET}; remoteInfo = App; };
/* End PBXContainerItemProxy section */

/* Begin PBXTargetDependency section */
		${IDS.testDependency} = {isa = PBXTargetDependency; target = ${APP_TARGET}; targetProxy = ${IDS.testProxy}; };
/* End PBXTargetDependency section */

/* Begin PBXFileSystemSynchronizedRootGroup section */
		${IDS.sources} /* Persistent */ = {isa = PBXFileSystemSynchronizedRootGroup; path = Persistent; sourceTree = "<group>"; };
		${IDS.tests} /* AppTests */ = {isa = PBXFileSystemSynchronizedRootGroup; path = AppTests; sourceTree = "<group>"; };
/* End PBXFileSystemSynchronizedRootGroup section */

/* Begin PBXFrameworksBuildPhase section */`,
    'folders',
  )
  project = swap(
    project,
    '/* End PBXFileReference section */',
    `		${IDS.testProduct} /* AppTests.xctest */ = {isa = PBXFileReference; explicitFileType = wrapper.cfbundle; includeInIndex = 0; path = AppTests.xctest; sourceTree = BUILT_PRODUCTS_DIR; };
/* End PBXFileReference section */ `,
    'test product',
  )
  project = swap(
    project,
    '				504EC3131FED79650016851F /* Info.plist */,\n',
    `				504EC3131FED79650016851F /* Info.plist */,\n				${IDS.sources} /* Persistent */,\n`,
    'source group',
  )
  project = swap(
    project,
    '				504EC3061FED79650016851F /* App */,\n',
    `				504EC3061FED79650016851F /* App */,\n				${IDS.tests} /* AppTests */,\n`,
    'test group',
  )
  project = swap(
    project,
    '				504EC3041FED79650016851F /* App.app */,\n',
    `				504EC3041FED79650016851F /* App.app */,\n				${IDS.testProduct} /* AppTests.xctest */,\n`,
    'products',
  )
  project = swap(
    project,
    '			name = App;\n			packageProductDependencies',
    `			fileSystemSynchronizedGroups = (\n				${IDS.sources} /* Persistent */,\n			);\n			name = App;\n			packageProductDependencies`,
    'app target',
  )
  project = swap(
    project,
    '/* End PBXNativeTarget section */',
    `		${IDS.testTarget} /* AppTests */ = {
			isa = PBXNativeTarget;
			buildConfigurationList = ${IDS.testConfigs};
			buildPhases = (
				${IDS.testSources},
			);
			buildRules = (
			);
			dependencies = (
				${IDS.testDependency},
			);
			fileSystemSynchronizedGroups = (
				${IDS.tests} /* AppTests */,
			);
			name = AppTests;
			productName = AppTests;
			productReference = ${IDS.testProduct} /* AppTests.xctest */;
			productType = "com.apple.product-type.bundle.unit-test";
		};
/* End PBXNativeTarget section */ `,
    'test target',
  )
  project = swap(
    project,
    '			targets = (\n				504EC3031FED79650016851F /* App */,\n',
    `			targets = (\n				504EC3031FED79650016851F /* App */,\n				${IDS.testTarget} /* AppTests */,\n`,
    'target list',
  )
  project = swap(
    project,
    '/* End PBXSourcesBuildPhase section */',
    `		${IDS.testSources} = {isa = PBXSourcesBuildPhase; buildActionMask = 2147483647; files = (); runOnlyForDeploymentPostprocessing = 0; };\n/* End PBXSourcesBuildPhase section */ `,
    'test sources',
  )
  project = swap(
    project,
    '/* End XCBuildConfiguration section */',
    `		${IDS.testDebug} /* Debug */ = {isa = XCBuildConfiguration; buildSettings = ${testSettings}; name = Debug; };\n		${IDS.testRelease} /* Release */ = {isa = XCBuildConfiguration; buildSettings = ${testSettings}; name = Release; };\n/* End XCBuildConfiguration section */ `,
    'test settings',
  )
  project = swap(
    project,
    '/* End XCConfigurationList section */',
    `		${IDS.testConfigs} = {isa = XCConfigurationList; buildConfigurations = (${IDS.testDebug} /* Debug */, ${IDS.testRelease} /* Release */, ); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release; };\n/* End XCConfigurationList section */ `,
    'test configurations',
  )
}
writeFileSync(projectFile, project)

// A shared scheme, so `xcodebuild test` finds the tests without opening Xcode.
const schemes = join(app, 'App.xcodeproj', 'xcshareddata', 'xcschemes')
mkdirSync(schemes, { recursive: true })
const reference = (id, product, name) =>
  `<BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="${id}" BuildableName="${product}" BlueprintName="${name}" ReferencedContainer="container:App.xcodeproj"/>`
const appReference = reference(APP_TARGET, 'App.app', 'App')
writeFileSync(
  join(schemes, 'App.xcscheme'),
  `<?xml version="1.0" encoding="UTF-8"?>
<Scheme version="1.7">
  <BuildAction><BuildActionEntries><BuildActionEntry buildForTesting="YES" buildForRunning="YES" buildForProfiling="YES" buildForArchiving="YES" buildForAnalyzing="YES">${appReference}</BuildActionEntry></BuildActionEntries></BuildAction>
  <TestAction buildConfiguration="Debug" selectedDebuggerIdentifier="Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier="Xcode.DebuggerFoundation.Launcher.LLDB"><Testables><TestableReference skipped="NO">${reference(IDS.testTarget, 'AppTests.xctest', 'AppTests')}</TestableReference></Testables></TestAction>
  <LaunchAction buildConfiguration="Debug" selectedDebuggerIdentifier="Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier="Xcode.DebuggerFoundation.Launcher.LLDB"><BuildableProductRunnable>${appReference}</BuildableProductRunnable></LaunchAction>
  <ArchiveAction buildConfiguration="Release" revealArchiveInOrganizer="YES"/>
</Scheme>
`,
)

// `cap sync` writes `.v26`, which the package format it declares does not know; a string works.
const packageFile = join(app, 'CapApp-SPM', 'Package.swift')
writeFileSync(
  packageFile,
  readFileSync(packageFile, 'utf8').replace(
    /\.iOS\(\.v\d+\)/,
    `.iOS("${MINIMUM_IOS}")`,
  ),
)

// Words shown without the page, from the shared catalogs. A missing key stops the build.
const ALARM_PERMISSION = 'ios.alarm-permission'
const NATIVE_KEYS = ['Done', 'Open reminder', 'Snooze {{minutes}} min', 'Stop']
const messages = join(mobileRoot, '../../packages/shared/src/messages')
const catalogs = Object.fromEntries(
  readdirSync(messages)
    .filter((file) => file.endsWith('.json'))
    .map((file) => {
      const all = JSON.parse(readFileSync(join(messages, file), 'utf8'))
      const kept = [ALARM_PERMISSION, ...NATIVE_KEYS].map((key) => {
        if (!all[key]) throw new Error(`[setup-ios] ${file} has no "${key}"`)
        return [key, all[key]]
      })
      return [file.replace('.json', ''), Object.fromEntries(kept)]
    }),
)
const resources = join(app, 'App', 'Persistent')
writeFileSync(join(resources, 'native-text.json'), JSON.stringify(catalogs))

// iOS names languages its own way; these folders also give the app its language picker in Settings.
const IOS_LANGUAGES = {
  'en-US': 'en',
  'de-DE': 'de',
  'es-ES': 'es',
  'fr-FR': 'fr',
  'ja-JP': 'ja',
  'pt-BR': 'pt-BR',
  'zh-CN': 'zh-Hans',
}
for (const [locale, words] of Object.entries(catalogs)) {
  const folder = join(resources, `${IOS_LANGUAGES[locale]}.lproj`)
  if (!IOS_LANGUAGES[locale])
    throw new Error(`[setup-ios] ${locale} has no iOS language name`)
  mkdirSync(folder, { recursive: true })
  writeFileSync(
    join(folder, 'InfoPlist.strings'),
    `NSAlarmKitUsageDescription = ${JSON.stringify(words[ALARM_PERMISSION])};\n`,
  )
}

// What the shell ships besides our own code: Capacitor, the plugins the package file links and
// Cordova's compatibility classes. Each must bring its licence.
const modules = join(mobileRoot, 'node_modules')
const shipped = [
  '@capacitor/ios',
  ...[
    ...readFileSync(join(app, 'CapApp-SPM', 'Package.swift'), 'utf8').matchAll(
      /path: "[./]*node_modules\/([^"]+)"/g,
    ),
  ].map((match) => match[1]),
]
const notices = shipped.map((name) => {
  const { version, license } = JSON.parse(
    readFileSync(join(modules, name, 'package.json'), 'utf8'),
  )
  if (license !== 'MIT')
    throw new Error(
      `[setup-ios] Read the licence of ${name} (${license}) first`,
    )
  const text = readFileSync(join(modules, name, 'LICENSE'), 'utf8').trim()
  return `${name} ${version} (${license})\n\n${text}`
})
writeFileSync(
  join(resources, 'third-party-notices.txt'),
  [
    'Persistent for iPhone and iPad: third-party notices',
    ...notices,
    `Apache Cordova classes in @capacitor/ios (Apache-2.0)\n\n${readFileSync(
      join(
        modules,
        '@capacitor/ios/CapacitorCordova/CapacitorCordova/Classes/Public/CDVPlugin.m',
      ),
      'utf8',
    )
      .match(/\/\*([\s\S]*?)\*\//)[1]
      .trim()}`,
  ].join('\n\n' + '-'.repeat(72) + '\n\n') + '\n',
)

const plistFile = join(app, 'App', 'Info.plist')
let plist = readFileSync(plistFile, 'utf8')
plist = swap(
  plist,
  '<string>armv7</string>',
  '<string>arm64</string>',
  'device capabilities',
)
const entries = {
  NSAlarmKitUsageDescription: `<string>${catalogs['en-US'][ALARM_PERMISSION]}</string>`,
  ITSAppUsesNonExemptEncryption: '<false/>',
  // Background refresh and silent pushes, which keep the alarms in step (ios-plugin/AlarmSync.swift).
  UIBackgroundModes:
    '<array><string>fetch</string><string>remote-notification</string></array>',
  BGTaskSchedulerPermittedIdentifiers: `<array><string>${BUNDLE_ID}.refresh</string></array>`,
}
for (const [key, value] of Object.entries(entries)) {
  // Replaced rather than kept, so a changed value reaches a project set up earlier.
  const existing = new RegExp(
    `\\t<key>${key}</key>\\n\\t(<array>[\\s\\S]*?</array>|<string>.*</string>|<false/>)\\n`,
  )
  plist = plist
    .replace(existing, '')
    .replace(
      '</dict>\n</plist>',
      `\t<key>${key}</key>\n\t${value}\n</dict>\n</plist>`,
    )
}
writeFileSync(plistFile, plist)

// Xcode turns `development` into `production` when it exports for the App Store.
writeFileSync(
  join(app, 'App', 'App.entitlements'),
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>com.apple.developer.applesignin</key>
	<array><string>Default</string></array>
	<key>aps-environment</key>
	<string>development</string>
</dict>
</plist>
`,
)
/** An RGB PNG: the App Store refuses an icon with an alpha channel, which resvg always writes. */
function opaquePng({ width, height, pixels }) {
  const rows = Buffer.alloc(height * (width * 3 + 1))
  for (let y = 0, at = 0; y < height; y++) {
    rows[at++] = 0
    for (let x = 0; x < width; x++, at += 3)
      pixels.copy(rows, at, (y * width + x) * 4, (y * width + x) * 4 + 3)
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

// A plain launch screen in the system background, instead of Capacitor's logo.
const launch = join(app, 'App', 'Base.lproj', 'LaunchScreen.storyboard')
writeFileSync(
  launch,
  readFileSync(launch, 'utf8')
    .replace(
      /<imageView key="view"[^>]*>([\s\S]*?)<\/imageView>/,
      '<view key="view" contentMode="scaleToFill" id="snD-IY-ifK">$1</view>',
    )
    .replace(/\s*<image name="Splash"[^>]*\/>/, ''),
)
rmSync(join(app, 'App', 'Assets.xcassets', 'Splash.imageset'), {
  recursive: true,
  force: true,
})

// The maskable master keeps Android's wide safe margin; iOS masks far less, so crop into it.
const icon = new Resvg(
  readFileSync(
    join(mobileRoot, '..', '..', 'assets', 'brand', 'icon-maskable.svg'),
    'utf8',
  ).replace('viewBox="0 0 108 108"', 'viewBox="14 14 80 80"'),
  { fitTo: { mode: 'width', value: 1024 } },
).render()
writeFileSync(
  join(
    app,
    'App',
    'Assets.xcassets',
    'AppIcon.appiconset',
    'AppIcon-512@2x.png',
  ),
  opaquePng(icon),
)
console.log(`[setup-ios] Persistent ${version} is set up in ios/.`)

package ca.persistent.app.alarm

import android.content.Context
import com.getcapacitor.CapConfig
import org.json.JSONObject
import java.io.File

/**
 * Applies [LaunchOrigin] to Capacitor's configuration before the bridge starts.
 *
 * Capacitor reads `server.url` from the bundled `capacitor.config.json` once, when
 * BridgeActivity creates the bridge, and builds its allowed origins and native-bridge injection
 * from it. To load a different origin, MainActivity hands BridgeActivity a config read from a
 * copy of that file with only `server.url` (and, once after a move, `server.appStartPath`)
 * changed (`CapConfig.loadFromFile`, the public loader), so every other setting stays exactly as
 * bundled.
 */
object LaunchConfig {
    private const val TAG = "PersistLaunch"
    private const val CONFIG_FILE = "capacitor.config.json"
    private const val CONFIG_DIR = "launch-origin"

    /**
     * The config this launch needs, or null to use the bundled one unchanged.
     *
     * Two things can call for one: an install still signed in on the original address loads it
     * ([LaunchOrigin]), and the first launch after a move to the public address opens with the
     * carried preferences as the page's fragment (`server.appStartPath`), once.
     *
     * Any failure returns null: the app then loads the bundled address, which is safe, whereas
     * a half-read config would load nothing.
     */
    fun launchConfig(context: Context): CapConfig? = runCatching {
        val json = JSONObject(
            context.assets.open(CONFIG_FILE).bufferedReader().use { it.readText() },
        )
        val server = json.optJSONObject("server") ?: return null
        val bundled = server.optString("url", "")
        val chosen = LaunchOrigin.choose(
            bundled,
            storedOrigin = AlarmStore.apiBaseUrl(context),
            storedCookie = AlarmStore.authCookie(context),
        )
        val fragment = AlarmStore.takeLaunchFragment(context)
        if (chosen == bundled && fragment == null) return null

        // Write the edited copy where Capacitor's file loader can read it. No-backup storage,
        // since it is derived and rewritten at every launch that needs it.
        server.put("url", chosen)
        if (fragment != null) server.put("appStartPath", "/#$fragment")
        val dir = File(context.noBackupFilesDir, CONFIG_DIR).apply { mkdirs() }
        File(dir, CONFIG_FILE).writeText(json.toString())

        // loadFromFile logs and returns an empty config on a read error; refuse that rather
        // than start a bridge with no server url, which would load the offline bundle.
        val config = CapConfig.loadFromFile(context, dir.absolutePath)
        if (config.serverUrl != chosen) return null

        if (chosen != bundled) {
            android.util.Log.i(TAG, "loading the legacy origin this install is signed in on")
        }
        config
    }.getOrElse { error ->
        android.util.Log.w(TAG, "launch config fell back to the bundled origin", error)
        null
    }
}

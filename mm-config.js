/* MagicMirror config wrapper: OpenSky's own config + the Weather page.
 *
 * MagicMirror loads it through a link inside its own config folder, <MagicMirror>/config/opensky-weather.js, with
 * MM_CONFIG_FILE pointing at that link. (The link is needed because MagicMirror lints the config file and its linter
 * refuses files outside MagicMirror's directory.) install.sh sets both up in a systemd override for opensky.service,
 * which re-creates the link on every start. OpenSky's config.js stays exactly as released, so `opensky update` keeps
 * working.
 *
 * What it does:
 *   1. builds OpenSky's config the normal way (MagicMirror's config/config.js, a link to ~/OpenSky/config/config.js)
 *   2. adds the Weather page: the module, a sidebar button, and a page entry for MMM-pages, at the place
 *      weather.json → "after" names (default: after "wordgame", else before "timer", else last)
 *   3. hands the result to MagicMirror
 * If anything about OpenSky's config isn't what this expects (a future OpenSky changed it), it logs why and uses
 * OpenSky's config unchanged: the screen keeps working, only without the Weather button.
 *
 * Note: MagicMirror replaces "${NAME}" in this file's text with environment variables, so there are no template
 * literals here.
 */
const fs = require("fs");
const path = require("path");

const MODULE = "MMM-OpenSky-Weather";
const ROOT = global.root_path || path.resolve(__dirname, "..", "..");
const OPENSKY_CONFIG = process.env.OPENSKY_MM_CONFIG || path.join(ROOT, "config", "config.js");

function configDir() {
  if (process.env.OPENSKY_SETTINGS) return path.dirname(process.env.OPENSKY_SETTINGS);
  try { return path.dirname(fs.realpathSync(OPENSKY_CONFIG)); } catch (e) { return path.join(ROOT, "config"); }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) {
    if (e.code !== "ENOENT") console.error("[" + MODULE + "] " + file + ": " + e.message + " (Weather page uses its defaults)");
    return null;
  }
}

function addWeatherPage(config) {
  const w = readJson(process.env.OPENSKY_WEATHER_CONFIG || path.join(configDir(), "weather.json")) || {};
  if (w.enabled === false) return config;

  const mods = config.modules || [];
  const pagesMod = mods.find((m) => m.module === "MMM-pages");
  const sidebar = mods.find((m) => m.module === "MMM-OpenSky-Sidebar");
  if (!pagesMod || !pagesMod.config || !Array.isArray(pagesMod.config.modules)) throw new Error("no MMM-pages page list");
  if (!sidebar || !sidebar.config || !Array.isArray(sidebar.config.pages)) throw new Error("no sidebar page list");
  if (sidebar.config.pages.length !== pagesMod.config.modules.length) throw new Error("sidebar and page lists differ in length");
  if (mods.some((m) => m.module === MODULE)) return config;   // already there (e.g. OpenSky added its own one day)

  // where the button goes
  const keys = sidebar.config.pages.map((p) => p.key);
  let at = keys.length;
  const after = typeof w.after === "string" ? w.after : "wordgame";
  if (after === "first") at = 0;
  else if (keys.includes(after)) at = keys.indexOf(after) + 1;
  else if (keys.includes("timer")) at = keys.indexOf("timer");

  // 1) MMM-pages: the page's list of modules
  pagesMod.config.modules.splice(at, 0, [MODULE]);
  // 2) the sidebar button (OpenSkyIcons has a "cloud" icon)
  sidebar.config.pages.splice(at, 0, { key: "weather", index: at, label: String(w.label || "Weather"), icon: "cloud" });
  sidebar.config.pages.forEach((p, i) => { p.index = i; });
  // 3) settings elsewhere that point at a page by its number
  mods.forEach((m) => {
    if (m.module === "MMM-OpenSky-Home" && m.config && Number.isInteger(m.config.listsPage) && m.config.listsPage >= at) m.config.listsPage += 1;
  });
  // 4) the module itself. Its settings (cities, sections…) are read by its node_helper, not passed here.
  mods.push({ module: MODULE, position: "fullscreen_above", config: {} });
  return config;
}

// OpenSky's config, built fresh (it reads opensky.json when it runs)
delete require.cache[require.resolve(OPENSKY_CONFIG)];
let config = require(OPENSKY_CONFIG);
try {
  config = addWeatherPage(config);
} catch (e) {
  console.error("[" + MODULE + "] couldn't add the Weather page (" + e.message + "): using OpenSky's config unchanged");
}

/*************** DO NOT EDIT THE LINE BELOW ***************/
if (typeof module !== "undefined") { module.exports = config; }

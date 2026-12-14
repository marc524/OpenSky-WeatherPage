/* MMM-OpenSky-Weather node helper: reads the page's settings and fetches the forecast for the Weather page.
 *
 *   WX_PAGE_FETCH {} → WX_PAGE_RESULT {ok, settings, now, hourly, daily, cities, fetchedAt} | {ok:false, settings, error}
 *   WX_CITY_SEARCH {query, reqId} → WX_CITY_RESULTS {reqId, results: [{name, region, latitude, longitude}] | error}
 *   WX_CITY_ADD {city: {name, region, latitude, longitude}} → WX_CITY_SAVED {ok | error}, then a fresh WX_PAGE_RESULT
 *   WX_CITY_REMOVE {index, name} → WX_CITY_SAVED {ok | error}, then a fresh WX_PAGE_RESULT
 *     Add/remove change only "cities" in weather.json (other keys kept; the old file is kept as weather.json.bak).
 *     A weather.json that isn't valid JSON is never overwritten.
 *
 * Settings are read fresh on every fetch, so edits apply at the next refresh (or a browser reload), no restart:
 *   weather.json   this page's own file, next to opensky.json (or $OPENSKY_WEATHER_CONFIG):
 *                  hours, days, sections, details, cities, refreshMinutes (+ label/after, used by mm-config.js)
 *   opensky.json   OpenSky's settings ($OPENSKY_SETTINGS): location, units, language/time format; read only
 *
 * Always Open-Meteo (free, no key): it has the hourly data, rain chances, wind and sunrise that OpenSky's shared
 * lib/weather.js doesn't return. Condition codes go through lib/weather.js's wmoToId, the same ids the header uses,
 * so both pick icons the same way. Cities: up to 6 of "Name", "Name, State/Country" or {name, latitude, longitude};
 * names are looked up once with Open-Meteo's geocoding (cached) and all cities come in one request. A city that
 * can't be found or fetched comes back with an error and doesn't stop the rest of the page.
 */
const NodeHelper = require("node_helper");
const fs = require("fs");
const path = require("path");
// shared library at <MagicMirror>/modules/opensky-lib (resolve from MagicMirror's root: this folder is a link)
const { wmoToId } = require(path.join(global.root_path, "modules", "opensky-lib", "weather.js"));

// OpenSky's config folder: where opensky.json is, else wherever MagicMirror's config.js link points (~/OpenSky/config)
function configDir() {
  if (process.env.OPENSKY_SETTINGS) return path.dirname(process.env.OPENSKY_SETTINGS);
  try { return path.dirname(fs.realpathSync(path.join(global.root_path, "config", "config.js"))); } catch (e) { return path.join(global.root_path, "config"); }
}
const SETTINGS_FILE = process.env.OPENSKY_SETTINGS || path.join(configDir(), "opensky.json");
const WEATHER_FILE = process.env.OPENSKY_WEATHER_CONFIG || path.join(configDir(), "weather.json");

const SECTIONS = ["now", "hourly", "daily", "cities"];
const DETAILS = ["feelsLike", "wind", "humidity", "rain", "uv", "sunrise", "sunset"];

// {value} or {error} (a missing file is fine: defaults)
function readJson(file) {
  try { return { value: JSON.parse(fs.readFileSync(file, "utf8")) }; } catch (e) {
    return e.code === "ENOENT" ? { value: null } : { error: `${path.basename(file)}: ${e.message}` };
  }
}

function loadSettings() {
  const o = readJson(SETTINGS_FILE), w = readJson(WEATHER_FILE);
  const s = (o.value && typeof o.value === "object") ? o.value : {};
  const wp = (w.value && typeof w.value === "object" && !Array.isArray(w.value)) ? w.value : {};
  const loc = s.location || {}, locale = s.locale || {};
  const list = (v, ok, d) => (Array.isArray(v) ? v.filter((x) => ok.includes(x)) : d);
  const int = (v, lo, hi, d) => (Number.isInteger(v) && v >= lo && v <= hi ? v : d);
  const cities = (Array.isArray(wp.cities) ? wp.cities : [])
    .filter((c) => (typeof c === "string" && c.trim()) || (c && typeof c === "object" && (c.name || (Number.isFinite(c.latitude) && Number.isFinite(c.longitude)))))
    .slice(0, 6);
  const configError = w.error || o.error || null;
  if (configError) console.error(`[MMM-OpenSky-Weather] ${configError} (using defaults until it's fixed)`);
  return {
    settings: {
      latitude: Number.isFinite(loc.latitude) ? loc.latitude : null,
      longitude: Number.isFinite(loc.longitude) ? loc.longitude : null,
      locationName: String(loc.name || ""),
      units: locale.units === "metric" ? "metric" : "imperial",
      locale: locale.locale || "en-US",
      timeFormat: locale.timeFormat === 24 ? 24 : 12,
      hours: int(wp.hours, 4, 24, 12),
      days: int(wp.days, 3, 16, 8),
      sections: list(wp.sections, SECTIONS, SECTIONS),
      details: list(wp.details, DETAILS, ["feelsLike", "wind", "humidity", "rain", "sunrise", "sunset"]),
      refreshMinutes: int(wp.refreshMinutes, 5, 120, 15),
      configError
    },
    cities
  };
}

const TIMEOUT = 20000;

// WMO weather code → words for the page
function describe(code) {
  if (code === 0) return "Clear";
  if (code === 1) return "Mostly clear";
  if (code === 2) return "Partly cloudy";
  if (code === 3) return "Cloudy";
  if (code === 45 || code === 48) return "Fog";
  if (code >= 51 && code <= 55) return "Drizzle";
  if (code === 56 || code === 57) return "Freezing drizzle";
  if (code === 61) return "Light rain";
  if (code === 63) return "Rain";
  if (code === 65) return "Heavy rain";
  if (code === 66 || code === 67) return "Freezing rain";
  if (code === 71) return "Light snow";
  if (code === 73) return "Snow";
  if (code === 75) return "Heavy snow";
  if (code === 77) return "Snow grains";
  if (code >= 80 && code <= 82) return "Rain showers";
  if (code === 85 || code === 86) return "Snow showers";
  if (code === 95) return "Thunderstorms";
  if (code === 96 || code === 99) return "Thunderstorms with hail";
  return "";
}

const round = (v) => (Number.isFinite(v) ? Math.round(v) : null);

async function fetchForecast({ latitude, longitude, units, hours, days }) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) throw new Error("no location set");
  const imperial = units !== "metric";
  const url = "https://api.open-meteo.com/v1/forecast" +
    `?latitude=${latitude}&longitude=${longitude}` +
    "&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,wind_direction_10m,weather_code,is_day" +
    "&hourly=temperature_2m,precipitation_probability,weather_code,is_day" +
    "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset,uv_index_max" +
    (imperial ? "&temperature_unit=fahrenheit&wind_speed_unit=mph" : "&wind_speed_unit=kmh") +
    `&timezone=auto&forecast_days=${Math.min(16, Math.max(days, 2))}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT) });
  if (!res.ok) throw new Error(`Open-Meteo answered HTTP ${res.status}`);
  const j = await res.json();

  const c = j.current || {};
  const d = j.daily || {};
  const h = j.hourly || {};

  // times are local to the location ("2026-12-13T16:15"); the hourly list starts at midnight, so skip to this hour
  const thisHour = String(c.time || "").slice(0, 13);
  let start = (h.time || []).findIndex((t) => t.slice(0, 13) >= thisHour);
  if (start < 0) start = 0;
  const hourly = (h.time || []).slice(start, start + hours).map((t, k) => {
    const i = start + k;
    return {
      time: t,
      temp: round(h.temperature_2m[i]),
      rain: round(h.precipitation_probability[i]),
      id: wmoToId(h.weather_code[i]),
      day: h.is_day[i] === 1
    };
  });

  const daily = (d.time || []).slice(0, days).map((date, i) => ({
    date,
    high: round(d.temperature_2m_max[i]),
    low: round(d.temperature_2m_min[i]),
    rain: round(d.precipitation_probability_max[i]),
    id: wmoToId(d.weather_code[i]),
    text: describe(d.weather_code[i])
  }));

  const today = daily[0] || {};
  return {
    now: {
      temp: round(c.temperature_2m),
      feelsLike: round(c.apparent_temperature),
      humidity: round(c.relative_humidity_2m),
      wind: round(c.wind_speed_10m),
      windDir: Number.isFinite(c.wind_direction_10m) ? c.wind_direction_10m : null,
      id: wmoToId(c.weather_code),
      text: describe(c.weather_code),
      day: c.is_day === 1,
      high: today.high ?? null,
      low: today.low ?? null,
      rain: today.rain ?? null,
      uv: Number.isFinite(d.uv_index_max && d.uv_index_max[0]) ? Math.round(d.uv_index_max[0]) : null,
      sunrise: (d.sunrise && d.sunrise[0]) || null,
      sunset: (d.sunset && d.sunset[0]) || null
    },
    hourly,
    daily,
    units: imperial ? "imperial" : "metric"
  };
}

// WMO code → the main kind of weather, in one or two words (the Other cities box)
function mainType(code, day) {
  if (code === 0 || code === 1) return day ? "Sunny" : "Clear";
  if (code === 2) return "Partly cloudy";
  if (code === 3) return "Cloudy";
  if (code === 45 || code === 48) return "Fog";
  if (code >= 51 && code <= 55) return "Drizzle";
  if (code === 56 || code === 57 || code === 66 || code === 67) return "Freezing rain";
  if ((code >= 61 && code <= 65) || (code >= 80 && code <= 82)) return "Rain";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "Snow";
  if (code >= 95) return "Storms";
  return "";
}

const US_STATES = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut",
  DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois",
  IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
  MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana",
  NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York",
  NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania",
  RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming"
};

const STATE_ABBR = Object.fromEntries(Object.entries(US_STATES).map(([abbr, name]) => [name.toLowerCase(), abbr]));

// What goes after the city's name on its tile: the state's abbreviation in the US ("IL"), else the country ("Italy").
// From what the lookup found, or for a saved place its region/country (older saves: region "Oregon, United States").
function placeSuffix(p) {
  let region = String(p.region || "").trim(), country = String(p.country || "").trim();
  if (!country && region.includes(",")) { const parts = region.split(",").map((x) => x.trim()); country = parts.pop(); region = parts.join(", "); }
  const us = String(p.countryCode || "").toUpperCase() === "US" || /^(united states|usa|us)$/i.test(country);
  if (us) return STATE_ABBR[region.toLowerCase()] || "";
  return country;
}

const geoCache = new Map();   // "portland, or" → {name, latitude, longitude}

// "Portland, OR" / "Paris, France" / "Tokyo" → coordinates. The part after the comma picks among same-named places
// (a US state abbreviation or name, a country name or a 2-letter country code); without it, the biggest place wins.
async function geocode(query) {
  const key = query.toLowerCase().replace(/\s+/g, " ").trim();
  if (geoCache.has(key)) return geoCache.get(key);
  const [name, ...rest] = query.split(",").map((x) => x.trim());
  const hint = rest.join(", ").toLowerCase();
  const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=20&language=en&format=json`,
    { signal: AbortSignal.timeout(TIMEOUT) });
  if (!res.ok) throw new Error(`city lookup answered HTTP ${res.status}`);
  const results = (await res.json()).results || [];
  const state = US_STATES[hint.toUpperCase()];
  const hit = !hint ? results[0] : results.find((r) => {
    const admin = String(r.admin1 || "").toLowerCase(), country = String(r.country || "").toLowerCase(), cc = String(r.country_code || "").toLowerCase();
    return (state && r.country_code === "US" && admin === state.toLowerCase()) || admin === hint || country === hint || cc === hint;
  });
  if (!hit) throw new Error("not found");
  const place = { name: hit.name, latitude: hit.latitude, longitude: hit.longitude, region: hit.admin1 || "", country: hit.country || "", countryCode: hit.country_code || "" };
  geoCache.set(key, place);
  return place;
}

async function fetchCities(cities, units) {
  if (!Array.isArray(cities) || !cities.length) return [];
  // 1) where each city is (looked up once, then cached)
  const places = await Promise.all(cities.slice(0, 6).map(async (c) => {
    const label = String((c && c.label) || (typeof c === "string" ? c.split(",")[0] : c && c.name) || "").trim();
    try {
      // a saved place: its suffix from its own region/country; a "label" of your own is shown as it is
      if (c && typeof c === "object" && Number.isFinite(c.latitude) && Number.isFinite(c.longitude)) return { label, place: c.label ? "" : placeSuffix(c), latitude: c.latitude, longitude: c.longitude };
      const q = typeof c === "string" ? c : String((c && c.name) || "");
      if (!q.trim()) throw new Error("no name");
      const p = await geocode(q);
      return { label: label || p.name, place: c && c.label ? "" : placeSuffix(p), latitude: p.latitude, longitude: p.longitude };
    } catch (e) {
      return { label: label || "?", error: e.message };
    }
  }));
  // 2) current weather for every city found, in one request
  const found = places.filter((p) => !p.error);
  if (found.length) {
    const imperial = units !== "metric";
    const url = "https://api.open-meteo.com/v1/forecast" +
      `?latitude=${found.map((p) => p.latitude).join(",")}&longitude=${found.map((p) => p.longitude).join(",")}` +
      "&current=temperature_2m,weather_code,is_day" + (imperial ? "&temperature_unit=fahrenheit" : "") + "&timezone=auto";
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      const list = Array.isArray(j) ? j : [j];   // one location → one object, several → a list
      found.forEach((p, i) => {
        const c = (list[i] && list[i].current) || {};
        p.temp = round(c.temperature_2m);
        p.id = wmoToId(c.weather_code);
        p.day = c.is_day === 1;
        p.text = mainType(c.weather_code, p.day);
      });
    } catch (e) {
      found.forEach((p) => { p.error = e.message; });
    }
  }
  // name: the city as weather.json names it (also how the page asks to remove it); place: "IL" / "Italy" for display
  return places.map(({ label, place, temp, id, day, text, error }) => (error ? { name: label, error } : { name: label, place: place || "", temp, id, day, text }));
}

/* ---------------- editing the cities list from the screen ---------------- */

const MAX_CITIES = 6;
const cityOk = (c) => (typeof c === "string" && c.trim()) || (c && typeof c === "object" && (c.name || (Number.isFinite(c.latitude) && Number.isFinite(c.longitude))));
const cityLabel = (c) => String((c && c.label) || (typeof c === "string" ? c.split(",")[0] : c && c.name) || "").trim();

// places matching what was typed, for the Add city popup
async function searchPlaces(query) {
  const q = String(query || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const name = q.split(",")[0].trim();
  if (name.length < 2) return [];
  const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=10&language=en&format=json`,
    { signal: AbortSignal.timeout(TIMEOUT) });
  if (!res.ok) throw new Error(`city search answered HTTP ${res.status}`);
  const seen = new Set();
  return ((await res.json()).results || []).map((r) => ({
    name: r.name,
    region: r.admin1 || "",
    country: r.country || "",
    countryCode: r.country_code || "",
    latitude: Math.round(r.latitude * 10000) / 10000,
    longitude: Math.round(r.longitude * 10000) / 10000
  })).filter((r) => { const k = `${r.name}|${r.region}|${r.country}`; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 6);
}

// weather.json → change its cities with fn(cities) → write it back (the old one as .bak). Throws a message for the page.
function changeCities(fn) {
  let obj = {};
  if (fs.existsSync(WEATHER_FILE)) {
    try { obj = JSON.parse(fs.readFileSync(WEATHER_FILE, "utf8")); } catch (e) {
      throw new Error(`weather.json has a mistake in it (${e.message}). Fix it first, then try again.`);
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("weather.json isn't a settings object. Fix it first.");
  }
  const cities = Array.isArray(obj.cities) ? obj.cities.slice() : [];
  obj.cities = fn(cities);
  if (fs.existsSync(WEATHER_FILE)) fs.copyFileSync(WEATHER_FILE, `${WEATHER_FILE}.bak`);
  const tmp = `${WEATHER_FILE}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + "\n");
  fs.renameSync(tmp, WEATHER_FILE);
}

function addCity(city) {
  const lat = Number(city && city.latitude), lon = Number(city && city.longitude);
  const name = String((city && city.name) || "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!name || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new Error("That place couldn't be added");
  changeCities((cities) => {
    const valid = cities.filter(cityOk);
    if (valid.length >= MAX_CITIES) throw new Error(`There's room for ${MAX_CITIES} cities. Remove one first.`);
    if (valid.some((c) => c && typeof c === "object" && Math.abs(c.latitude - lat) < 0.01 && Math.abs(c.longitude - lon) < 0.01)) throw new Error(`${name} is already on the list`);
    const entry = { name };
    // region/country: shown after the name ("Portland, OR", "Rome, Italy"), and they make the file readable
    const clean = (v, n) => String(v || "").replace(/\s+/g, " ").trim().slice(0, n);
    if (clean(city.region, 80)) entry.region = clean(city.region, 80);
    if (clean(city.country, 80)) entry.country = clean(city.country, 80);
    if (/^[A-Za-z]{2}$/.test(String(city.countryCode || ""))) entry.countryCode = String(city.countryCode).toUpperCase();
    entry.latitude = lat;
    entry.longitude = lon;
    return [...cities, entry];
  });
}

// index = position among the cities the page shows (invalid entries are skipped there); name double-checks it
function removeCity(index, name) {
  changeCities((cities) => {
    const shown = cities.map((c, i) => (cityOk(c) ? i : -1)).filter((i) => i >= 0).slice(0, MAX_CITIES);
    let at = shown[index];
    if (at === undefined || cityLabel(cities[at]) !== name) at = cities.findIndex((c) => cityOk(c) && cityLabel(c) === name);
    if (at < 0) throw new Error(`${name || "That city"} isn't on the list any more`);
    return cities.filter((_, i) => i !== at);
  });
}

module.exports = NodeHelper.create({
  async socketNotificationReceived(n, p) {
    if (n === "WX_PAGE_FETCH") return this.sendPage();
    if (n === "WX_CITY_SEARCH") {
      const reqId = p && p.reqId;
      try {
        this.sendSocketNotification("WX_CITY_RESULTS", { reqId, results: await searchPlaces(p && p.query) });
      } catch (e) {
        this.sendSocketNotification("WX_CITY_RESULTS", { reqId, results: [], error: e.message });
      }
      return;
    }
    if (n === "WX_CITY_ADD" || n === "WX_CITY_REMOVE") {
      try {
        if (n === "WX_CITY_ADD") addCity(p && p.city); else removeCity(Number(p && p.index), String((p && p.name) || ""));
        console.log(`[MMM-OpenSky-Weather] ${n === "WX_CITY_ADD" ? "added" : "removed"} a city (weather.json)`);
        this.sendSocketNotification("WX_CITY_SAVED", { ok: true, action: n === "WX_CITY_ADD" ? "add" : "remove" });
        return this.sendPage();
      } catch (e) {
        this.sendSocketNotification("WX_CITY_SAVED", { ok: false, action: n === "WX_CITY_ADD" ? "add" : "remove", error: e.message });
      }
    }
  },

  async sendPage() {
    const { settings, cities } = loadSettings();
    try {
      const [w, cityWeather] = await Promise.all([
        fetchForecast(settings),
        settings.sections.includes("cities") ? fetchCities(cities, settings.units) : []
      ]);
      this.sendSocketNotification("WX_PAGE_RESULT", { ok: true, settings, ...w, cities: cityWeather, fetchedAt: Date.now() });
    } catch (e) {
      this.sendSocketNotification("WX_PAGE_RESULT", { ok: false, settings, error: e.message });
    }
  }
});

/* MMM-OpenSky-Weather: the full-screen Weather page (sidebar button "Weather").
 *
 * Layout: four sections in two columns (MMM-OpenSky-Weather.css → .wx-grid): now + hourly on the left, daily +
 * cities on the right. The cities box is as tall as its rows of tiles; the daily forecast takes the rest.
 *   now     big current conditions + detail tiles
 *   hourly  the next few hours: time, icon, temperature, chance of rain
 *   daily   one row per day: icon, words, chance of rain, low, a bar showing the day's range within the week, high
 *   cities  up to 6 other cities in two columns: name + state (US) or country, current temperature, kind of weather.
 *           "Edit" in its header shows × on each city and an "+ Add city" tile; adding opens a search popup
 *           (OpenSky's on-screen keyboard appears by itself for the text box). Saved to weather.json by node_helper.js.
 *
 * Settings aren't passed in by MagicMirror's config: node_helper.js reads them on every fetch, from weather.json
 * (sections, hours, days, tiles, cities) and OpenSky's opensky.json (location, units, time format), and sends them
 * with each result. So editing weather.json shows up at the next refresh, or right away after a browser reload.
 * The sidebar button itself is added by mm-config.js. No emoji anywhere (the Pi has no color-emoji font): SVG icons.
 */
Module.register("MMM-OpenSky-Weather", {
  // only used until the first answer from node_helper.js, which replaces them with the real settings
  defaults: {
    latitude: null,
    longitude: null,
    locationName: "",
    units: "imperial",
    locale: "en-US",
    timeFormat: 12,
    hours: 12,
    days: 8,
    sections: ["now", "hourly", "daily", "cities"],
    details: ["feelsLike", "wind", "humidity", "rain", "sunrise", "sunset"],
    refreshMinutes: 15
  },

  getStyles() { return ["MMM-OpenSky-Weather.css"]; },
  getScripts() { return ["modules/opensky-lib/client/opensky-client.js"]; },

  start() {
    this.wx = null;          // last good result
    this.wxError = null;
    this.wxFetchedAt = 0;
    this.wxLoaded = false;   // true once node_helper.js has sent settings
    this.wxEditing = false;  // cities box in edit mode (× on each city, "+ Add city")
    this.wxRemoving = null;  // index of the city being removed (dimmed until saved)
    this.wxSearchId = 0;     // latest city search; older answers are ignored
    this.fetchForecast();
    // once a minute: fetch again when the data is older than refreshMinutes (from weather.json)
    this.wxTimer = setInterval(() => { if (this.isStale()) this.fetchForecast(); }, 60 * 1000);
  },

  hasLocation() { return Number.isFinite(this.config.latitude) && Number.isFinite(this.config.longitude); },
  isStale() { return Date.now() - this.wxFetchedAt > Math.max(5, this.config.refreshMinutes) * 60 * 1000; },

  fetchForecast() { this.sendSocketNotification("WX_PAGE_FETCH", {}); },

  // the page was opened: refresh if the data is old
  resume() { if (this.isStale()) this.fetchForecast(); },
  // the page was left (another page, the idle return to Home, sleep): leave edit mode, close the popup
  suspend() {
    this.closeCityPopup();
    if (this.wxEditing) { this.wxEditing = false; this.renderPage(); }
  },

  socketNotificationReceived(n, p) {
    if (n === "WX_CITY_RESULTS") return this.showCityResults(p);
    if (n === "WX_CITY_SAVED") return this.citySaved(p);
    if (n !== "WX_PAGE_RESULT" || !p) return;
    clearTimeout(this.wxRetry);
    if (p.settings) { Object.assign(this.config, p.settings); this.wxLoaded = true; }
    if (p.ok) {
      this.wx = p;
      this.wxError = null;
      this.wxFetchedAt = p.fetchedAt || Date.now();
    } else {
      this.wxError = p.error || "unknown error";
      Log.warn(`${this.name}: forecast failed: ${this.wxError} (retrying in 1 minute)`);
      this.wxRetry = setTimeout(() => this.fetchForecast(), 60 * 1000);
    }
    this.renderPage();
  },

  getDom() {
    if (!this.wxRoot) {
      this.wxRoot = document.createElement("div");
      this.wxRoot.className = "wx-root";
      // buttons in the cities box (the page is re-drawn often, so one listener on the root)
      this.wxRoot.addEventListener("click", (e) => {
        const b = e.target.closest && e.target.closest("[data-wx]");
        if (!b || !this.wxRoot.contains(b)) return;
        if (b.dataset.wx === "edit") { this.wxEditing = !this.wxEditing; this.renderPage(); }
        else if (b.dataset.wx === "add") this.openCityPopup();
        else if (b.dataset.wx === "remove") this.removeCity(Number(b.dataset.index), b.dataset.name);
      });
    }
    this.renderPage();
    return this.wxRoot;
  },

  /* ---------------- rendering ---------------- */

  renderPage() {
    if (!this.wxRoot) return;
    const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
    const cloud = window.OpenSkyIcons ? window.OpenSkyIcons.svg("cloud") : "";
    const updated = this.wx ? `Updated ${this.fmtTime(new Date(this.wxFetchedAt))}` : "";
    const head = `
      <header class="wx-head">
        <span class="wx-title">${cloud}Weather</span>
        <span class="wx-meta">${this.config.configError ? `<span class="wx-config-error">${esc(this.config.configError)}</span> · ` : ""}${esc(this.config.locationName)}${this.config.locationName && updated ? " · " : ""}${updated}</span>
      </header>`;

    let body;
    if (this.wxLoaded && !this.hasLocation()) {
      body = `<div class="wx-msg">No location set. Go to <b>Settings</b> → <b>Set up from your phone</b> and enter your town.</div>`;
    } else if (!this.wx) {
      body = this.wxError
        ? `<div class="wx-msg">The forecast isn't available right now (${esc(this.wxError)}). Trying again in a minute.</div>`
        : `<div class="wx-msg">Loading the forecast…</div>`;
    } else {
      const parts = { now: () => this.renderNow(), hourly: () => this.renderHourly(), daily: () => this.renderDaily(), cities: () => this.renderCities(esc) };
      // two columns, each in the order "sections" lists them; a column with nothing in it is left out
      const col = (names, cls) => { const html = this.config.sections.filter((s) => names.includes(s) && parts[s]).map((s) => parts[s]()).join(""); return html ? `<div class="wx-col ${cls}">${html}</div>` : ""; };
      body = `<div class="wx-grid">${col(["now", "hourly"], "wx-col-main")}${col(["daily", "cities"], "wx-col-side")}</div>`;
    }
    this.wxRoot.innerHTML = head + body;
  },

  renderNow() {
    const n = this.wx.now;
    const speed = this.wx.units === "metric" ? "km/h" : "mph";
    const tiles = {
      feelsLike: ["Feels like", this.deg(n.feelsLike)],
      wind: ["Wind", n.wind == null ? "–" : `${n.wind} ${speed}${n.windDir == null ? "" : ` ${this.compass(n.windDir)}`}`],
      humidity: ["Humidity", n.humidity == null ? "–" : `${n.humidity}%`],
      rain: ["Rain / snow", n.rain == null ? "–" : `${n.rain}%`],
      uv: ["UV index", n.uv == null ? "–" : String(n.uv)],
      sunrise: ["Sunrise", n.sunrise ? this.fmtTime(new Date(n.sunrise)) : "–"],
      sunset: ["Sunset", n.sunset ? this.fmtTime(new Date(n.sunset)) : "–"]
    };
    const details = this.config.details.filter((k) => tiles[k])
      .map((k) => `<div class="wx-tile"><span class="wx-tile-label">${tiles[k][0]}</span><span class="wx-tile-value">${tiles[k][1]}</span></div>`).join("");
    return `
      <section class="wx-card wx-now">
        <div class="wx-now-main">
          <span class="wx-now-icon">${this.icon(n.id, n.day)}</span>
          <div class="wx-now-text">
            <span class="wx-now-temp">${this.deg(n.temp)}</span>
            <span class="wx-now-cond">${n.text || ""}</span>
            <span class="wx-now-hilo">High ${this.deg(n.high)} · Low ${this.deg(n.low)}</span>
          </div>
        </div>
        ${details ? `<div class="wx-tiles">${details}</div>` : ""}
      </section>`;
  },

  renderHourly() {
    const cells = this.wx.hourly.map((h, i) => `
      <div class="wx-hour${i === 0 ? " wx-hour-now" : ""}">
        <span class="wx-hour-time">${i === 0 ? "Now" : this.fmtHour(new Date(h.time))}</span>
        <span class="wx-hour-icon">${this.icon(h.id, h.day)}</span>
        <span class="wx-hour-temp">${this.deg(i === 0 && this.wx.now.temp != null ? this.wx.now.temp : h.temp)}</span>
        <span class="wx-rain${h.rain >= 20 ? " wx-rain-likely" : ""}">${this.dropSvg()}${h.rain == null ? "–" : `${h.rain}%`}</span>
      </div>`).join("");
    return `
      <section class="wx-card wx-hourly">
        <h2 class="wx-card-title">Next ${this.wx.hourly.length} hours</h2>
        <div class="wx-hours" style="--wx-hours:${this.wx.hourly.length}">${cells}</div>
      </section>`;
  },

  renderDaily() {
    const days = this.wx.daily;
    const lows = days.map((d) => d.low).filter(Number.isFinite), highs = days.map((d) => d.high).filter(Number.isFinite);
    const min = Math.min(...lows), max = Math.max(...highs), span = Math.max(1, max - min);
    const rows = days.map((d, i) => {
      const [y, m, day] = d.date.split("-").map(Number);
      const label = i === 0 ? "Today" : new Date(y, m - 1, day).toLocaleDateString(this.config.locale, { weekday: "short" });
      const left = Number.isFinite(d.low) ? ((d.low - min) / span) * 100 : 0;
      const width = Number.isFinite(d.low) && Number.isFinite(d.high) ? ((d.high - d.low) / span) * 100 : 0;
      return `
        <div class="wx-day${i === 0 ? " wx-day-today" : ""}">
          <span class="wx-day-name">${label}</span>
          <span class="wx-day-icon">${this.icon(d.id, true)}</span>
          <span class="wx-day-text">${d.text || ""}</span>
          <span class="wx-rain${d.rain >= 20 ? " wx-rain-likely" : ""}">${this.dropSvg()}${d.rain == null ? "–" : `${d.rain}%`}</span>
          <span class="wx-day-low">${this.deg(d.low)}</span>
          <span class="wx-range"><span class="wx-range-fill" style="left:${left}%;width:${width}%"></span></span>
          <span class="wx-day-high">${this.deg(d.high)}</span>
        </div>`;
    }).join("");
    return `
      <section class="wx-card wx-daily">
        <h2 class="wx-card-title">${days.length}-day forecast</h2>
        <div class="wx-days">${rows}</div>
      </section>`;
  },

  renderCities(esc) {
    const cities = this.wx.cities || [];
    const editing = this.wxEditing;
    const x = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>`;
    const plus = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`;
    const pencil = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L18.5 9.5a2.1 2.1 0 0 0-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>`;
    const tiles = cities.map((c, i) => {
      const remove = editing ? `<button class="wx-city-remove" data-wx="remove" data-index="${i}" data-name="${esc(c.name)}" aria-label="Remove ${esc(c.name)}">${x}</button>` : "";
      const busy = this.wxRemoving === i ? " wx-city-busy" : "";
      return c.error
        ? `<div class="wx-city wx-city-error${busy}">
             <span class="wx-city-icon"></span>
             <span class="wx-city-text"><span class="wx-city-name">${esc(c.name)}</span><span class="wx-city-cond">${c.error === "not found" ? "City not found" : "Not available"}</span></span>
             <span class="wx-city-temp">–</span>${remove}
           </div>`
        : `<div class="wx-city${busy}">
             <span class="wx-city-icon">${this.icon(c.id, c.day)}</span>
             <span class="wx-city-text"><span class="wx-city-name">${esc(c.name)}${c.place ? `<span class="wx-city-place">, ${esc(c.place)}</span>` : ""}</span><span class="wx-city-cond">${esc(c.text)}</span></span>
             <span class="wx-city-temp">${this.deg(c.temp)}</span>${remove}
           </div>`;
    }).join("");
    const addTile = editing && cities.length < 6 ? `<button class="wx-city wx-city-add" data-wx="add">${plus}<span>Add city</span></button>` : "";
    const editBtn = cities.length || editing
      ? `<button class="wx-edit-btn${editing ? " wx-edit-on" : ""}" data-wx="edit">${editing ? "Done" : `${pencil}Edit`}</button>` : "";
    const empty = `<div class="wx-cities-empty">
        <span>No other cities yet.</span>
        <button class="wx-add-btn" data-wx="add">${plus}<span>Add city</span></button>
      </div>`;
    return `
      <section class="wx-card wx-cities${editing ? " wx-cities-editing" : ""}">
        <div class="wx-card-head"><h2 class="wx-card-title">Other cities</h2>${editBtn}</div>
        ${cities.length || editing ? `<div class="wx-city-grid">${tiles}${addTile}</div>` : empty}
      </section>`;
  },

  /* ---------------- adding / removing cities ---------------- */

  removeCity(index, name) {
    if (this.wxRemoving !== null) return;
    this.wxRemoving = index;
    this.renderPage();
    this.sendSocketNotification("WX_CITY_REMOVE", { index, name });
  },

  citySaved(p) {
    if (!p) return;
    if (p.action === "remove") {
      this.wxRemoving = null;
      if (!p.ok) { this.toast(p.error || "Couldn't remove that city", "error"); this.renderPage(); }
      return;   // on success a fresh WX_PAGE_RESULT follows and re-draws the box
    }
    const pop = this.wxPopup;
    if (!pop) return;
    if (p.ok) { const name = pop.adding; this.closeCityPopup(); this.toast(`Added ${name}`); return; }
    pop.adding = null;
    pop.el.querySelectorAll(".wx-result").forEach((b) => { b.disabled = false; });
    this.popupMessage(p.error || "Couldn't add that city", true);
  },

  openCityPopup() {
    this.closeCityPopup();
    const overlay = document.createElement("div");
    overlay.className = "wx-overlay";
    overlay.innerHTML = `
      <div class="wx-modal" role="dialog" aria-label="Add a city">
        <div class="wx-modal-head"><span class="wx-modal-title">Add a city</span><button class="wx-modal-x" aria-label="Close">×</button></div>
        <input type="text" class="wx-input" maxlength="80" autocomplete="off" placeholder="Type a city name, like Portland" />
        <div class="wx-pop-msg">Type at least 2 letters, then tap the right place.</div>
        <div class="wx-results"></div>
      </div>`;
    const input = overlay.querySelector(".wx-input");
    this.wxPopup = { el: overlay, results: [], adding: null, timer: null };
    input.addEventListener("input", () => {
      clearTimeout(this.wxPopup.timer);
      this.wxPopup.timer = setTimeout(() => this.searchCities(input.value), 350);
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { const first = overlay.querySelector(".wx-result"); if (first) first.click(); }
      if (e.key === "Escape") this.closeCityPopup();
    });
    overlay.querySelector(".wx-results").addEventListener("click", (e) => {
      const b = e.target.closest(".wx-result");
      if (!b || this.wxPopup.adding) return;
      const city = this.wxPopup.results[Number(b.dataset.i)];
      if (!city) return;
      this.wxPopup.adding = city.name;
      overlay.querySelectorAll(".wx-result").forEach((x) => { x.disabled = true; });
      this.popupMessage(`Adding ${city.name}…`);
      this.sendSocketNotification("WX_CITY_ADD", { city });
    });
    overlay.querySelector(".wx-modal-x").onclick = () => this.closeCityPopup();
    // a tap outside closes it, only when the press started outside too (same rule as OpenSky's own popups)
    let pressedOutside = false;
    overlay.addEventListener("pointerdown", (e) => { pressedOutside = e.target === overlay; });
    overlay.addEventListener("click", (e) => { if (e.target === overlay && pressedOutside && !this.wxPopup.adding) this.closeCityPopup(); });
    document.body.appendChild(overlay);
    setTimeout(() => input.focus(), 50);   // (the on-screen keyboard follows the focus)
  },

  closeCityPopup() {
    if (!this.wxPopup) return;
    clearTimeout(this.wxPopup.timer);
    this.wxPopup.el.remove();
    this.wxPopup = null;
  },

  searchCities(text) {
    if (!this.wxPopup) return;
    const q = String(text || "").trim();
    this.wxPopup.el.querySelector(".wx-results").innerHTML = "";
    if (q.length < 2) { this.popupMessage("Type at least 2 letters, then tap the right place."); return; }
    this.popupMessage("Searching…");
    this.sendSocketNotification("WX_CITY_SEARCH", { query: q, reqId: ++this.wxSearchId });
  },

  showCityResults(p) {
    if (!this.wxPopup || !p || p.reqId !== this.wxSearchId) return;   // closed, or an older search
    const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
    const results = Array.isArray(p.results) ? p.results : [];
    this.wxPopup.results = results;
    this.wxPopup.el.querySelector(".wx-results").innerHTML = results.map((r, i) => `
      <button class="wx-result" data-i="${i}"><b>${esc(r.name)}</b><span>${esc([r.region, r.country].filter(Boolean).join(", "))}</span></button>`).join("");
    if (p.error) this.popupMessage(`The search isn't working right now (${p.error}).`, true);
    else if (!results.length) this.popupMessage("No places found. Check the spelling.", true);
    else this.popupMessage("Tap the right place:");
  },

  popupMessage(text, isError) {
    if (!this.wxPopup) return;
    const m = this.wxPopup.el.querySelector(".wx-pop-msg");
    m.textContent = text;
    m.classList.toggle("wx-pop-error", !!isError);
  },

  toast(text, type) { if (window.OpenSkyToast) window.OpenSkyToast(text, type || "info"); },

  /* ---------------- formatting ---------------- */

  deg(v) { return v == null ? "–" : `${v}°`; },
  fmtTime(d) { return d.toLocaleTimeString(this.config.locale, { hour: "numeric", minute: "2-digit", hour12: this.config.timeFormat !== 24 }); },
  fmtHour(d) { return d.toLocaleTimeString(this.config.locale, { hour: "numeric", hour12: this.config.timeFormat !== 24 }); },
  compass(deg) { return ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(deg / 45) % 8]; },

  /* ---------------- icons (24×24, full color; same condition ids as the header) ---------------- */

  dropSvg() {
    return `<svg class="wx-drop" viewBox="0 0 24 24"><path d="M12 3c3.5 4.6 6 8 6 11a6 6 0 0 1-12 0c0-3 2.5-6.4 6-11z" fill="currentColor"/></svg>`;
  },

  icon(id, day) {
    const sun = `<circle cx="12" cy="12" r="5" fill="#FFA726"/><g stroke="#FFB74D" stroke-width="2" stroke-linecap="round"><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8"/></g>`;
    const moon = `<path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z" fill="#B0BEC5"/>`;
    const cloud = (fill = "#90A4AE", y = 0) => `<path transform="translate(0 ${y})" d="M6.5 19h10a4 4 0 0 0 .4-8 5.5 5.5 0 0 0-10.5 1.4A3.3 3.3 0 0 0 6.5 19z" fill="${fill}"/>`;
    const drops = `<g stroke="#42A5F5" stroke-width="2" stroke-linecap="round"><path d="M9 17v3.5M12.5 17v4.5M16 17v3.5"/></g>`;
    const flakes = `<g fill="#90CAF9"><circle cx="9" cy="19" r="1.4"/><circle cx="13" cy="21" r="1.4"/><circle cx="16.5" cy="18.5" r="1.4"/></g>`;
    const bolt = `<path d="M12.5 14 9.5 19.5h3l-1.5 4 5-6.5h-3l1.5-3z" fill="#FFCA28"/>`;
    const fog = `<path d="M4 9h16M3 12.5h18M4 16h16M6 19.5h12" stroke="#B0BEC5" stroke-width="2" stroke-linecap="round"/>`;
    // the clouds over rain/snow/storms sit higher so the drops fit below
    const wrap = (inner) => `<svg viewBox="0 0 24 24" width="100%" height="100%">${inner}</svg>`;
    const sky = day ? sun : moon;
    if (id >= 200 && id < 300) return wrap(cloud("#675e68", -4) + bolt);
    if (id >= 300 && id < 600) return wrap(cloud("#90A4AE", -4) + drops);
    if (id >= 600 && id < 700) return wrap(cloud("#cbe2ff", -4) + flakes);
    if (id >= 700 && id < 800) return wrap(fog);
    if (id === 800) return wrap(sky);
    if (id === 801 || id === 802) return wrap(`<g transform="translate(-3 -3) scale(.8)">${sky}</g>` + cloud("#CFD8DC", 1));
    return wrap(cloud());
  }
});

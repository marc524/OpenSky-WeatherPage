# MMM-OpenSky-Weather

A full-page **Weather** screen for [OpenSky](https://github.com/CosmoJM/OpenSky), the MagicMirror²-based family
calendar. It shows:

- current conditions, with detail tiles
- the next few hours
- an 8-day forecast
- up to 6 other cities

It adds its own sidebar button **without changing any OpenSky file**, so `opensky update` keeps working.

The forecast comes from [Open-Meteo](https://open-meteo.com/), which is free and needs no account or key. It uses
the location, units and time format already set in OpenSky's `opensky.json`.

## Install on a Raspberry Pi

Install OpenSky first. Then, the same way as OpenSky's own installer:

```bash
git clone https://github.com/marc524/OpenSky-WeatherPage.git ~/opensky-weather
cd ~/opensky-weather && ./install.sh
```

| Command | What it does |
|---|---|
| `./install.sh` | install / update, then asks to restart OpenSky |
| `./install.sh --yes` | no questions |
| `./install.sh --no-services` | link the module and create `weather.json` only: no systemd override, no restart |
| `./install.sh --opensky DIR` / `--home DIR` | OpenSky somewhere other than `~/OpenSky` / `~/.local/share/opensky` |
| `./install.sh --uninstall` | remove the Weather page (`weather.json` is kept) |
| `./install.sh --help` | this list |

It links the module into `~/OpenSky/modules/`, creates `~/OpenSky/config/weather.json` from `weather.example.json`,
and adds a systemd override for `opensky.service` that loads OpenSky's config through `mm-config.js`.
It's safe to run again.

**Updating:**
- this page: `git pull && ./install.sh`
- OpenSky: `opensky update`, as usual. Nothing to re-run: OpenSky's files aren't changed, its installer re-links
  every `MMM-OpenSky-*` module, and the override stays in place.

## Settings: `config/weather.json`

In OpenSky's config folder, next to `opensky.json`. Changes show at the next refresh, or right away when the page is
reloaded. `label`, `after` and `enabled` need `opensky restart`.

| Key | Default | What it does |
|---|---|---|
| `label` | `"Weather"` | sidebar button text |
| `after` | `"wordgame"` | the page the button goes after (`"first"` for the top). Not found: before `timer`, else last |
| `enabled` | `true` | `false` removes the page and button |
| `hours` | `12` | hours in the hourly strip (4–24) |
| `days` | `8` | days in the forecast (3–16) |
| `sections` | `["now", "hourly", "daily", "cities"]` | which sections show |
| `details` | `["feelsLike", "wind", "humidity", "rain", "sunrise", "sunset"]` | tiles under the current temperature (`"uv"` also available) |
| `cities` | `[]` | up to 6, see below |
| `refreshMinutes` | `15` | how often it fetches (5–120) |

**Adding and removing cities on the screen:** tap **Edit** in the Other cities box.
- Each city gets a red **×** to remove it.
- While there are fewer than 6, an **+ Add city** tile appears. It opens a search box, the on-screen keyboard comes
  up, and you tap the right match (e.g. "Portland — Oregon, United States").
- Tap **Done**, or leave the page, to finish.

Changes are saved to `weather.json`, with exact coordinates for added cities. Saving rewrites the file in standard
JSON layout, keeps every other setting, and keeps the previous version as `weather.json.bak`. If `weather.json`
has a typo, the screen won't overwrite it and asks you to fix it first.

**Cities by hand** in `weather.json`:
- **Plain name** (`"Denver"`): picks the biggest place with that name.
- **Name with a US state or country** (`"Portland, OR"`, `"Springfield, Illinois"`, `"Paris, France"`): picks the
  right one when several places share a name.
- **Exact coordinates** (`{ "name": "Cabin", "latitude": 45.1, "longitude": -89.6 }`): for a place without a
  findable name.

Each tile shows the city's name with its US state abbreviation ("Chicago, IL"), or its country outside the US
("Rome, Italy"). Cities added on the screen are saved with `region`, `country` and `countryCode` for this. A
coordinates entry with neither shows just its name. Add `"label": "Lake cabin"` to any object entry to show exactly that. A name it can't find shows "City not found".

If `weather.json` isn't valid JSON, the page uses its defaults and shows the error in red at the top right.

## Layout

- **Arranging the sections:** two columns, now + hourly on the left, daily + cities on the right (`.wx-grid`,
  `.wx-col-main`, `.wx-col-side` in `MMM-OpenSky-Weather.css`; the comment at the top of the file explains them).
  The cities box is as tall as its rows of cities (one row per two), and the daily forecast fills the rest of the column.
- **What each section contains:** `MMM-OpenSky-Weather.js` (`renderNow`, `renderHourly`, `renderDaily`,
  `renderCities`).

Sizes are for OpenSky's 1920×1080 design; OpenSky scales the whole screen to fit. After an edit, run
`opensky restart`.

## How it works

| File | Role |
|---|---|
| `mm-config.js` | Config wrapper. Builds OpenSky's normal config, then adds this module, a sidebar button and an MMM-pages page entry. It also bumps Home's link to the Lists page when the button lands before Lists. If OpenSky's config ever looks different from what it expects, it logs why and uses OpenSky's config unchanged. |
| `node_helper.js` | Reads `weather.json` and `opensky.json` on every fetch, and saves on-screen city changes to `weather.json`. Fetches current, hourly and daily weather, and the cities: names are looked up once, then all cities come in one request. |
| `MMM-OpenSky-Weather.js` / `.css` | The page. |
| `install.sh` | Pi setup and uninstall (above). |

**Why a link?** MagicMirror lints its config file and only accepts files inside its own folder. So
`MM_CONFIG_FILE` points at `<MagicMirror>/config/opensky-weather.js`, a link to `mm-config.js` that the systemd
override re-creates on every start.

It uses two things from OpenSky:
- the shared weather code's `wmoToId`, for the same condition icons as the top bar
- the client library's `cloud` icon

## Uninstall

```bash
cd ~/opensky-weather && ./install.sh --uninstall
```

`~/OpenSky/config/weather.json` is kept; delete it if you like.

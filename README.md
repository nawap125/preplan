# Preplan

<p align="center"><img src="assets/preplan-logo.svg" alt="Preplan truck logo" width="96" height="96" /></p>

Truck trip planner for the USA, Canada, and Mexico. Paste a carrier
dispatch message (or enter from/to) and get the truck route with a backup
alternate, pay per mile against your minimum, an hours-of-service plan
(11h drive / 14h shift / 30-min break / 70h cycle), destination local
time with sunrise/sunset and first/last light for the arrival day,
arrival-time weather from each country's official service, road news with
sources, and parking / fuel / weigh stops with backups.

**Open in Safari (standalone, no account):**
https://nawap125.github.io/preplan/ — Add to Home Screen for an
app-like icon. Loads/settings save in that browser (localStorage);
nothing is uploaded to a Preplan server, because there isn't one.

**Planning only — not truck GPS.** Truck restrictions come from
OpenStreetMap tags where they exist. Verify signs, clearances, and your
ELD before and while driving.

## Data and privacy

- Loads and settings save in the app; a copy also stays on your phone so
  it opens offline. An unsaved paste/manual draft also stays on the phone
  across leaving and re-entering — exiting never deletes it; it clears
  only when saved as a load or cleared by hand. Pasting again appends
  another chunk (duplicates are skipped) and chaotic, abbreviated,
  out-of-order dispatch fragments are combined into one load. A backup is one JSON file you save where you choose
  (phone Files, Drive, email) and restore from the same place. No account
  or cloud connection is required or made. Directions can also save the
  route as a GPX file (built on the phone) for offline nav apps such as
  OsmAnd or Organic Maps.
- Your location is used on the phone only for the blue dot. It is not
  sent to the server or stored. Destination time and sun times are also
  calculated on the phone from the saved destination coordinates; they
  work offline and those coordinates are not sent to a time-zone or sun
  service.
- Pickup/delivery names and route coordinates go to the public data
  sources below to compute the route, weather, stops, and news. The
  dispatch text you paste goes to an AI extraction step. No ads, no
  analytics.

## Sources

Live, keyless, nothing scraped. Counts are the honest limit without paid
keys/licenses; the app shows them per layer under Settings → Sources.

- Routing (open-source engines): Valhalla truck profile (OpenStreetMap)
  + OSRM car cross-check; Nominatim for place lookup and stops, Photon (OSM) fallback when Nominatim blocks the browser.
- Destination local time and sun times (bundled, offline):
  `@photostructure/tz-lookup` 9.0.0 for the coordinate-to-zone lookup and
  SunCalc 1.9.0 for sunrise/sunset and civil dawn/dusk. An official zone
  from NWS (US) or CONAGUA's UTC offset (Mexico) wins when the weather
  fetch provides one, because tz-lookup is approximate near zone borders.
- Weather: NWS/NOAA (US), Environment Canada, CONAGUA/SMN (Mexico),
  MET Norway destination-temperature check.
- Road news: web publishers (corroborated across sources), NWS alerts,
  USDOT WZDx state-DOT work-zone feeds, DriveBC Open511.
- Fuel: EIA weekly diesel (US + regions); FRED republication as a check.
- Map views toggle inside the app (Regular/Light/Dark/Grayscale, plus
  Satellite in the standalone build via Esri World Imagery; the Muse
  map has no satellite). In the standalone build highways are
  highlighted and state/city names show in every view except Clean
  (the former Gray view: highways/shields only, no names), using
  keyless Esri World Transportation + World Boundaries and Places
  reference overlays on Dark/Satellite/Clean and boosted OSM on Light.
- Links only (no data pulled): Google Maps (directions, reviews), Apple
  Maps, FHWA road conditions, NRCan diesel, FMCSA hours summary.

Attribution: © OpenStreetMap contributors (ODbL); NWS/NOAA; Environment
Canada; CONAGUA/SMN; MET Norway (CC BY 4.0); EIA; FRED (Federal Reserve
Bank of St. Louis); USDOT/FHWA WZDx; DriveBC Open511; tz-lookup (CC0);
SunCalc (BSD 2-Clause, © Vladimir Agafonkin). Respect each
service's usage policy and rate limits — the public Valhalla/OSRM/
Nominatim services are community infrastructure, not production hosting.

## Running it

### Standalone (Safari / GitHub Pages)

Live at https://nawap125.github.io/preplan/ (GitHub Pages: deploy
from branch `main`, folder `/docs`; `standalone/pages-workflow.yml`
is an equivalent Actions deploy if you prefer). Same client and route/weather/stops
logic as the Muse build, with the runtime pieces replaced in
`standalone/shims/`: Leaflet map (keyless OSM/Esri basemap and satellite, no API key —
satellite works in this build), localStorage instead of SQLite, an
on-device regex parser instead of AI dispatch extraction (paste is
never sent out; check the decoded places/pay and edit if a messy
message parses wrong), and road news from official feeds only
(NWS alerts, state-DOT WZDx, DriveBC — no web-search API). EIA/FRED
diesel may be blocked by browser CORS; the app then shows no diesel
price rather than a made-up one. Offline: the app shell and your last
saved state open with no signal; tiles and new routes/weather need
signal.

Rebuild the single-file app (`index.html` at repo root and in `docs/`):

```sh
bun install
bun run build:pages
```

### Muse runtime

Preplan is also built as a Muse web artifact (React client + typed
server actions + SQLite) and depends on the Muse space runtime
(`@hatch/space-sdk`: map, inference, web search, action hosting), which
is not published to npm and is therefore not listed in `package.json`.

Inside the Muse runtime:

```sh
bun install   # registry dependencies in package.json
bun run build # server actions + client bundle
bun run typecheck
```

The database starts empty: apply `drizzle/*.sql` in order (schema only,
no seed rows), then add your first load from the app. No API keys or
accounts are needed — every live data source is keyless (see Sources).

## Redesign

Decision-first: verdict banner, Pay/Hours/Weather/Parking/Roads/Steps jumps, bigger numbers. See [RESEARCH.md](RESEARCH.md) — 64 parameters checked, honestly counted.

## Known limits

- Destination time is calculated offline; tz-lookup can be approximate
  near a time-zone border, so an official NWS/CONAGUA zone replaces it
  when available. If no destination coordinates are saved, ETA is labeled
  "your time" rather than guessed.
- Parking availability is never guaranteed; found places only.
- No satellite imagery in the Muse map (the standalone build has
  Esri satellite), no live station-level fuel prices or commercial
  traffic without paid licenses, and reviews link out instead.
- Offline shows the last saved copy; destination time, sun times, and the
  GPX export work on-phone. Map tiles and new routes/weather/news need
  signal.

## Bug reports

Found a bug or a wrong route/weather/stop? Open a GitHub issue with the
bug-report template. Please do not paste real dispatch messages, load
numbers, or private addresses — example cities are enough to reproduce.

## License

MIT — see [LICENSE](LICENSE). Third-party data and libraries keep their
own licenses; see the attributions under Sources.

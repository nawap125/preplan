import {
defineAction,
z,
type ActionsModule,
type Ctx,
} from "@hatch/space-sdk";
import { desc, eq } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";

// ---------- shared shapes ----------

const placeSchema = z.object({
  label: z.string(),
  query: z.string(),
  lat: z.number().nullable(),
  lng: z.number().nullable(),
  resolvedName: z.string().nullable(),
  // "us" | "ca" | "mx" — this app only covers those three countries.
  country: z.string().nullable(),
});
type Place = z.infer<typeof placeSchema>;

const decodedSchema = z.object({
  loadId: z.string().nullable(),
  pickupName: z.string().nullable(),
  pickupPlace: z.string().nullable(),
  pickupTime: z.string().nullable(),
  deliveryName: z.string().nullable(),
  deliveryPlace: z.string().nullable(),
  deliveryTime: z.string().nullable(),
  revenue: z.number().nullable(),
  loadedMiles: z.number().nullable(),
  deadheadMiles: z.number().nullable(),
  commodity: z.string().nullable(),
  weightLbs: z.number().nullable(),
  trailer: z.string().nullable(),
  temperature: z.string().nullable(),
  notes: z.string().nullable(),
  accepted: z.boolean().default(false),
});
type Decoded = z.infer<typeof decodedSchema>;

const maneuverSchema = z.object({
  instruction: z.string(),
  miles: z.number(),
  minutes: z.number(),
});

const backupRouteSchema = z.object({
  miles: z.number(),
  driveMinutes: z.number(),
  hasToll: z.boolean(),
  hasHighway: z.boolean(),
  shape: z.array(z.tuple([z.number(), z.number()])),
  maneuvers: z.array(maneuverSchema),
});
type BackupRoute = z.infer<typeof backupRouteSchema>;

const routeSchema = z.object({
  from: placeSchema,
  to: placeSchema,
  miles: z.number(),
  driveMinutes: z.number(),
  hasToll: z.boolean(),
  hasHighway: z.boolean(),
  // [lng, lat] pairs, downsampled
  shape: z.array(z.tuple([z.number(), z.number()])),
  maneuvers: z.array(maneuverSchema),
  backup: backupRouteSchema.nullable(),
  // Second-engine cross-check (OSRM car route; ignores truck limits).
  crossCheck: z
    .object({ osrmMiles: z.number(), osrmMinutes: z.number() })
    .nullable()
    .default(null),
  error: z.string().nullable(),
});
type Route = z.infer<typeof routeSchema>;

const weatherPointSchema = z.object({
  label: z.string(),
  milesFromStart: z.number(),
  lat: z.number(),
  lng: z.number(),
  temperature: z.number().nullable(),
  unit: z.string(),
  description: z.string(),
  wind: z.string().nullable(),
  precipChance: z.number().nullable(),
  alerts: z.array(z.string()),
  error: z.string().nullable(),
  etaHours: z.number(),
  sourceTitle: z.string().nullable(),
  sourceUrl: z.string().nullable(),
  timeZone: z.string().nullable().default(null),
  // Destination-only second opinion (MET Norway), °F at arrival time.
  checkTemp: z.number().nullable().default(null),
  checkSource: z.string().nullable().default(null),
});
type WeatherPoint = z.infer<typeof weatherPointSchema>;

const settingsSchema = z.object({
  heightFt: z.number().min(8).max(16),
  widthFt: z.number().min(6).max(10),
  lengthFt: z.number().min(20).max(80),
  weightLbs: z.number().min(10000).max(120000),
  driveLimitHrs: z.number().min(1).max(16),
  shiftLimitHrs: z.number().min(1).max(20),
  breakAfterHrs: z.number().min(1).max(14),
  cycleLimitHrs: z.number().min(40).max(80),
  ratePerMile: z.number().min(0).max(20),
  truckType: z.enum(["reefer", "dry-van", "flatbed", "tanker", "hazmat", "other"]),
  trailerCount: z.number().int().min(1).max(3),
  hazmat: z.boolean(),
  mpg: z.number().min(0).max(20),
  fuelPrice: z.number().min(0).max(20),
  targetRatePerMile: z.number().min(0).max(20),
  driveLeftHrs: z.number().min(0).max(16),
  shiftLeftHrs: z.number().min(0).max(20),
  cycleLeftHrs: z.number().min(0).max(80),
  sinceBreakHrs: z.number().min(0).max(14),
  units: z.enum(["mi", "km"]),
  tempUnit: z.enum(["F", "C"]),
  alertsOn: z.boolean(),
  autoRefresh: z.boolean(),
  refreshMins: z.number().int().min(5).max(120),
  mapStyle: z.enum(["auto", "light", "dark", "grayscale"]),
});
type Settings = z.infer<typeof settingsSchema>;

const DEFAULT_SETTINGS: Settings = {
  heightFt: 13.5,
  widthFt: 8.5,
  lengthFt: 72,
  weightLbs: 80000,
  driveLimitHrs: 11,
  shiftLimitHrs: 14,
  breakAfterHrs: 8,
  cycleLimitHrs: 70,
  ratePerMile: 0,
  truckType: "reefer",
  trailerCount: 1,
  hazmat: false,
  mpg: 0,
  fuelPrice: 0,
  targetRatePerMile: 0,
  driveLeftHrs: 11,
  shiftLeftHrs: 14,
  cycleLeftHrs: 70,
  sinceBreakHrs: 0,
  units: "mi",
  tempUnit: "F",
  alertsOn: true,
  autoRefresh: true,
  refreshMins: 15,
  mapStyle: "auto",
};

const poiSchema = z.object({
  name: z.string(),
  lat: z.number(),
  lng: z.number(),
  milesAway: z.number(),
});
type Poi = z.infer<typeof poiSchema>;

const stopAreaSchema = z.object({
  label: z.string(),
  milesFromStart: z.number(),
  lat: z.number(),
  lng: z.number(),
  parking: z.array(poiSchema),
  fuel: z.array(poiSchema),
  weigh: z.array(poiSchema),
});
type StopArea = z.infer<typeof stopAreaSchema>;

const dieselSchema = z
  .object({
    price: z.number(),
    asOf: z.string(),
    sourceUrl: z.string(),
    // Cross-checks: EIA PADD regions + FRED republication of EIA.
    checks: z
      .array(
        z.object({
          label: z.string(),
          price: z.number(),
          asOf: z.string(),
          sourceUrl: z.string(),
        }),
      )
      .default([]),
  })
  .nullable();
type Diesel = z.infer<typeof dieselSchema>;

const newsItemSchema = z.object({
  kind: z.enum(["accident", "construction", "hazard", "closure", "other"]),
  text: z.string(),
  sourceTitle: z.string().nullable(),
  sourceUrl: z.string().nullable(),
  // high = official feed or 2+ distinct sources; medium = 1 dated source;
  // low = 1 undated/weak source. Never upgraded without corroboration.
  confidence: z.enum(["high", "medium", "low"]).default("medium"),
  sources: z
    .array(z.object({ title: z.string(), url: z.string().nullable() }))
    .default([]),
});
type NewsItem = z.infer<typeof newsItemSchema>;

const loadSchema = z.object({
  id: z.number(),
  rawMessage: z.string(),
  decoded: decodedSchema,
  route: routeSchema.nullable(),
  weather: z.array(weatherPointSchema),
  weatherAsOf: z.string().nullable(),
  stops: z.array(stopAreaSchema).default([]),
  stopsAsOf: z.string().nullable().default(null),
  diesel: dieselSchema.default(null),
  news: z.array(newsItemSchema).default([]),
  // Labels of source families actually checked on the last news refresh.
  newsChecked: z.array(z.string()).default([]),
  newsAsOf: z.string().nullable(),
  revenue: z.number().nullable(),
  isActive: z.boolean(),
  createdAt: z.string(),
});
type LoadOut = z.infer<typeof loadSchema>;

const stateResponse = z.object({
  loads: z.array(loadSchema),
  trashed: z.array(loadSchema),
  settings: settingsSchema,
});

// A backup file the driver saved on their phone (or in Drive, if they
// chose to put it there): same shape as state, minus row ids, which are
// reassigned on restore. No cloud account is involved.
const backupLoadSchema = loadSchema.omit({ id: true });

// ---------- helpers ----------

function parseJson<T>(text: string | null, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

const EMPTY_DECODED: Decoded = {
  loadId: null, pickupName: null, pickupPlace: null, pickupTime: null,
  deliveryName: null, deliveryPlace: null, deliveryTime: null,
  revenue: null, loadedMiles: null, deadheadMiles: null, commodity: null,
  weightLbs: null, trailer: null, temperature: null, notes: null,
  accepted: false,
};

async function getSettings(ctx: Ctx): Promise<Settings> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.settings).limit(1);
  const row = rows[0];
  if (!row) return DEFAULT_SETTINGS;
  const parsed = settingsSchema.safeParse({
    ...DEFAULT_SETTINGS,
    ...parseJson<Partial<Settings>>(row.data, {}),
  });
  return parsed.success ? parsed.data : DEFAULT_SETTINGS;
}

function rowToLoad(row: typeof schema.loads.$inferSelect): LoadOut {
  const storedRoute = parseJson<Route | null>(row.route, null);
  const storedDiesel = parseJson<{ diesel?: Diesel }>(row.stops, {}).diesel ?? null;
  // News column: old rows are a bare array; new rows carry checked labels.
  const storedNews = parseJson<
    NewsItem[] | { items?: NewsItem[]; checked?: string[] }
  >(row.news, []);
  const newsItems = Array.isArray(storedNews) ? storedNews : (storedNews.items ?? []);
  return {
    id: row.id,
    rawMessage: row.rawMessage,
    decoded: { ...EMPTY_DECODED, ...parseJson<Partial<Decoded>>(row.decoded, {}) },
    // Rows saved before the country field existed get country: null.
    route: storedRoute
      ? {
          ...storedRoute,
          backup: storedRoute.backup ?? null,
          crossCheck: storedRoute.crossCheck ?? null,
          from: { ...storedRoute.from, country: storedRoute.from.country ?? null },
          to: { ...storedRoute.to, country: storedRoute.to.country ?? null },
        }
      : null,
    weather: parseJson<Array<Partial<WeatherPoint>>>(row.weather, []).map((w) => ({
      label: w.label ?? "",
      milesFromStart: w.milesFromStart ?? 0,
      lat: w.lat ?? 0,
      lng: w.lng ?? 0,
      temperature: w.temperature ?? null,
      unit: w.unit ?? "F",
      description: w.description ?? "",
      wind: w.wind ?? null,
      precipChance: w.precipChance ?? null,
      alerts: w.alerts ?? [],
      error: w.error ?? null,
      etaHours: w.etaHours ?? 0,
      sourceTitle: w.sourceTitle ?? null,
      sourceUrl: w.sourceUrl ?? null,
      timeZone: w.timeZone ?? null,
      checkTemp: w.checkTemp ?? null,
      checkSource: w.checkSource ?? null,
    })),
    weatherAsOf: row.weatherAsOf ? row.weatherAsOf.toISOString() : null,
    stops: parseJson<{ areas?: StopArea[] }>(row.stops, {}).areas ?? [],
    stopsAsOf: row.stopsAsOf ? row.stopsAsOf.toISOString() : null,
    diesel: storedDiesel ? { ...storedDiesel, checks: storedDiesel.checks ?? [] } : null,
    news: newsItems.map((n) => ({
      ...n,
      confidence: n.confidence ?? "medium",
      sources:
        n.sources ??
        (n.sourceTitle || n.sourceUrl
          ? [{ title: n.sourceTitle ?? "Source", url: n.sourceUrl ?? null }]
          : []),
    })),
    newsChecked: Array.isArray(storedNews) ? [] : (storedNews.checked ?? []),
    newsAsOf: row.newsAsOf ? row.newsAsOf.toISOString() : null,
    revenue: row.revenue,
    isActive: row.isActive === 1,
    createdAt: row.createdAt.toISOString(),
  };
}

async function getState(ctx: Ctx): Promise<z.infer<typeof stateResponse>> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.loads)
    .orderBy(desc(schema.loads.id))
    .limit(100);
  return {
    loads: rows.filter((r) => !r.deletedAt).map(rowToLoad),
    trashed: rows.filter((r) => r.deletedAt).map(rowToLoad),
    settings: await getSettings(ctx),
  };
}

const UA = { "User-Agent": "TruckMap/1.0 (personal truck trip planner)" };

// USA, Canada, Mexico only — no other countries are searched, routed, or
// fetched for weather. Bounds are a sanity gate (mainland + AK/HI); the
// country code from geocoding is the real check.
const ALLOWED_COUNTRIES = new Set(["us", "ca", "mx"]);
const NA_BOUNDS = { minLat: 14, maxLat: 72, minLng: -170, maxLng: -52 };
function inNorthAmerica(lat: number, lng: number): boolean {
  return (
    lat >= NA_BOUNDS.minLat && lat <= NA_BOUNDS.maxLat &&
    lng >= NA_BOUNDS.minLng && lng <= NA_BOUNDS.maxLng
  );
}

// State / province / Mexican-state names for "City, XX" disambiguation.
// A code can mean two places (NL = Newfoundland or Nuevo León); list both.
const REGION_NAMES: Record<string, string[]> = {
  AL: ["Alabama"], AK: ["Alaska"], AZ: ["Arizona"], AR: ["Arkansas"],
  CA: ["California"], CO: ["Colorado"], CT: ["Connecticut"], DE: ["Delaware"],
  DC: ["District of Columbia"], FL: ["Florida"], GA: ["Georgia"], HI: ["Hawaii"],
  ID: ["Idaho"], IL: ["Illinois"], IN: ["Indiana"], IA: ["Iowa"], KS: ["Kansas"],
  KY: ["Kentucky"], LA: ["Louisiana"], ME: ["Maine"], MD: ["Maryland"],
  MA: ["Massachusetts"], MI: ["Michigan"], MN: ["Minnesota"], MS: ["Mississippi"],
  MO: ["Missouri"], MT: ["Montana"], NE: ["Nebraska"], NV: ["Nevada"],
  NH: ["New Hampshire"], NJ: ["New Jersey"], NM: ["New Mexico"], NY: ["New York"],
  NC: ["North Carolina"], ND: ["North Dakota"], OH: ["Ohio"], OK: ["Oklahoma"],
  OR: ["Oregon"], PA: ["Pennsylvania"], RI: ["Rhode Island"], SC: ["South Carolina"],
  SD: ["South Dakota"], TN: ["Tennessee"], TX: ["Texas"], UT: ["Utah"],
  VT: ["Vermont"], VA: ["Virginia"], WA: ["Washington"], WV: ["West Virginia"],
  WI: ["Wisconsin"], WY: ["Wyoming"],
  AB: ["Alberta"], BC: ["British Columbia"], MB: ["Manitoba"],
  NB: ["New Brunswick"], NL: ["Newfoundland and Labrador", "Nuevo León"],
  NS: ["Nova Scotia"], NT: ["Northwest Territories"], NU: ["Nunavut"],
  ON: ["Ontario"], PE: ["Prince Edward Island"], QC: ["Quebec", "Québec"],
  SK: ["Saskatchewan"], YT: ["Yukon"],
  AG: ["Aguascalientes"], BJ: ["Baja California"], BS: ["Baja California Sur"],
  CH: ["Chihuahua"], CL: ["Coahuila"], CM: ["Colima"], CS: ["Chiapas"],
  DF: ["Ciudad de México", "Mexico City"], DG: ["Durango"], GJ: ["Guanajuato"],
  GR: ["Guerrero"], HG: ["Hidalgo"], JA: ["Jalisco"], MC: ["México", "Estado de México"],
  MI2: ["Michoacán"], MO2: ["Morelos"], NA: ["Nayarit"], OA: ["Oaxaca"],
  PU: ["Puebla"], QE: ["Querétaro"], QR: ["Quintana Roo"], SL: ["San Luis Potosí"],
  SI: ["Sinaloa"], SO: ["Sonora"], TB: ["Tabasco"], TM: ["Tamaulipas"],
  TL: ["Tlaxcala"], VE: ["Veracruz"], YU: ["Yucatán"], ZA: ["Zacatecas"],
};

interface NominatimHit {
  lat: string;
  lon: string;
  display_name: string;
  address?: { country_code?: string };
}

const OUTSIDE_COUNTRY_NAMES =
  "england|scotland|wales|ireland|united kingdom|uk|france|germany|spain|italy|portugal|netherlands|belgium|switzerland|austria|poland|sweden|norway|denmark|finland|greece|turkey|russia|ukraine|china|japan|india|pakistan|korea|vietnam|thailand|australia|new zealand|brazil|argentina|chile|peru|colombia|venezuela|guatemala|honduras|nicaragua|costa rica|panama|cuba|jamaica|bahamas|dominican republic|puerto rico|iceland|morocco|egypt|nigeria|kenya|south africa|saudi arabia|uae|dubai|qatar|israel|iran|iraq|afghanistan|nepal|bangladesh|sri lanka|indonesia|malaysia|singapore|philippines";
// "London, England" / "Paris, France" must not become a same-named town in
// US/CA/MX — but "Turkey, TX", "Peru, IN", "Cuba, MO" are real US towns, so
// an outside country only blocks as the region after the comma, or when it
// is the whole query.
const OUTSIDE_COUNTRIES = new RegExp(
  `^\\s*(${OUTSIDE_COUNTRY_NAMES})\\s*$|,\\s*(${OUTSIDE_COUNTRY_NAMES})\\b`,
  "i",
);

async function geocode(query: string): Promise<Place> {
  const base: Place = { label: query, query, lat: null, lng: null, resolvedName: null, country: null };
  // "London, England" must not silently become London, Ontario.
  if (OUTSIDE_COUNTRIES.test(query)) return base;
  try {
    // countrycodes + bounded viewbox keep the search inside US/CA/MX, so a
    // same-named town overseas never resolves and no data is spent on it.
    const params = new URLSearchParams({
      format: "json",
      limit: "5",
      countrycodes: "us,ca,mx",
      addressdetails: "1",
      viewbox: `${NA_BOUNDS.minLng},${NA_BOUNDS.maxLat},${NA_BOUNDS.maxLng},${NA_BOUNDS.minLat}`,
      bounded: "1",
      q: query,
    });
    const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
      headers: UA,
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return photonGeocode(base, query);
    const data = ((await res.json()) as NominatimHit[]).filter((d) =>
      ALLOWED_COUNTRIES.has(d.address?.country_code ?? ""),
    );
    const code = query.match(/,\s*([A-Za-z]{2})\b/)?.[1]?.toUpperCase();
    const regionNames = code ? REGION_NAMES[code] : undefined;
    // "City, MX" / "City, US" name the country outright (CA stays
    // California — "Toronto, CA" still resolves via relevance below).
    const namedCountry = code === "MX" ? "mx" : code === "US" ? "us" : null;
    const hit =
      (namedCountry
        ? data.find((d) => d.address?.country_code === namedCountry)
        : undefined) ??
      (regionNames
        ? data.find((d) => regionNames.some((n) => d.display_name.includes(n)))
        : undefined) ??
      data[0];
    if (!hit) return photonGeocode(base, query);
    const lat = Number(hit.lat);
    const lng = Number(hit.lon);
    if (!inNorthAmerica(lat, lng)) return base;
    return {
      ...base,
      lat,
      lng,
      resolvedName: hit.display_name,
      country: hit.address?.country_code ?? null,
    };
  } catch {
    return photonGeocode(base, query);
  }
}

// Keyless fallback geocoder (Photon, OpenStreetMap data). Nominatim
// blocks some browser requests (403 without an identifying UA, which
// browsers forbid setting); Photon allows CORS and needs no key.
async function photonGeocode(base: Place, query: string): Promise<Place> {
  try {
    const params = new URLSearchParams({
      q: query,
      limit: "10",
      bbox: `${NA_BOUNDS.minLng},${NA_BOUNDS.minLat},${NA_BOUNDS.maxLng},${NA_BOUNDS.maxLat}`,
    });
    const res = await fetch(`https://photon.komoot.io/api/?${params}`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return base;
    const data = (await res.json()) as {
      features?: Array<{
        geometry?: { coordinates?: [number, number] };
        properties?: {
          name?: string; city?: string; county?: string; state?: string;
          country?: string; countrycode?: string;
        };
      }>;
    };
    const hits = (data.features ?? []).filter((f) =>
      ALLOWED_COUNTRIES.has((f.properties?.countrycode ?? "").toLowerCase()),
    );
    const code = query.match(/,\s*([A-Za-z]{2})\b/)?.[1]?.toUpperCase();
    const regionNames = code ? REGION_NAMES[code] : undefined;
    const hit =
      (regionNames
        ? hits.find((f) => regionNames.some((n) => f.properties?.state === n))
        : undefined) ?? hits[0];
    const coords = hit?.geometry?.coordinates;
    if (!hit || !coords) return base;
    const [lng, lat] = coords;
    if (!inNorthAmerica(lat, lng)) return base;
    const pr = hit.properties ?? {};
    const resolvedName = [pr.name ?? pr.city, pr.county, pr.state, pr.country]
      .filter(Boolean)
      .join(", ");
    return {
      ...base,
      lat,
      lng,
      resolvedName: resolvedName || null,
      country: (pr.countrycode ?? "").toLowerCase() || null,
    };
  } catch {
    return base;
  }
}

/** Town label + country for a route point; country picks the weather source. */
async function reversePlace(
  lat: number,
  lng: number,
): Promise<{ label: string | null; country: string | null }> {
  if (!inNorthAmerica(lat, lng)) return { label: null, country: null };
  const photon = await photonReverse(lat, lng);
  if (photon.label && photon.country) return photon;
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=json&zoom=10&addressdetails=1&lat=${lat}&lon=${lng}`;
    const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return photon;
    const data = (await res.json()) as {
      address?: Record<string, string>;
      display_name?: string;
    };
    const a = data.address ?? {};
    const country = ALLOWED_COUNTRIES.has(a.country_code ?? "") ? (a.country_code ?? null) : null;
    if (!country) return { label: null, country: null };
    const town = a.city ?? a.town ?? a.village ?? a.county;
    const state = a.state;
    const label = town && state ? `${town}, ${state}` : (town ?? data.display_name ?? null);
    return { label, country };
  } catch {
    return photonReverse(lat, lng);
  }
}

async function photonReverse(
  lat: number,
  lng: number,
): Promise<{ label: string | null; country: string | null }> {
  try {
    const res = await fetch(
      `https://photon.komoot.io/reverse?lon=${lng}&lat=${lat}`,
      { signal: AbortSignal.timeout(10000) },
    );
    if (!res.ok) return { label: null, country: null };
    const data = (await res.json()) as {
      features?: Array<{ properties?: { city?: string; county?: string; state?: string; countrycode?: string } }>;
    };
    const pr = data.features?.[0]?.properties;
    const country = (pr?.countrycode ?? "").toLowerCase();
    if (!pr || !ALLOWED_COUNTRIES.has(country)) return { label: null, country: null };
    const town = pr.city ?? pr.county;
    return {
      label: town && pr.state ? `${town}, ${pr.state}` : (town ?? null),
      country,
    };
  } catch {
    return { label: null, country: null };
  }
}

// Valhalla shape is polyline with 6 decimal places.
function decodePolyline6(encoded: string): Array<[number, number]> {
  const coords: Array<[number, number]> = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    for (const which of [0, 1] as const) {
      let result = 0;
      let shift = 0;
      let byte = 0;
      do {
        byte = encoded.charCodeAt(index++) - 63;
        result |= (byte & 0x1f) << shift;
        shift += 5;
      } while (byte >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += delta;
      else lng += delta;
    }
    coords.push([lng / 1e6, lat / 1e6]);
  }
  return coords;
}

function downsample(
  points: Array<[number, number]>,
  maxPoints: number,
): Array<[number, number]> {
  if (points.length <= maxPoints) return points;
  const step = (points.length - 1) / (maxPoints - 1);
  const out: Array<[number, number]> = [];
  for (let i = 0; i < maxPoints; i++) {
    const p = points[Math.round(i * step)];
    if (p) out.push([Number(p[0].toFixed(5)), Number(p[1].toFixed(5))]);
  }
  return out;
}

interface ValhallaTrip {
  summary?: { length?: number; time?: number; has_toll?: boolean; has_highway?: boolean };
  legs?: Array<{
    shape?: string;
    maneuvers?: Array<{ instruction?: string; length?: number; time?: number }>;
  }>;
}
interface ValhallaResponse {
  trip?: ValhallaTrip;
  alternates?: Array<{ trip?: ValhallaTrip }>;
  error?: string;
}

function tripToBackup(trip: ValhallaTrip | undefined): BackupRoute | null {
  const leg = trip?.legs?.[0];
  if (!trip?.summary || !leg?.shape) return null;
  return {
    miles: Number((trip.summary.length ?? 0).toFixed(1)),
    driveMinutes: Math.round((trip.summary.time ?? 0) / 60),
    hasToll: trip.summary.has_toll === true,
    hasHighway: trip.summary.has_highway === true,
    shape: downsample(decodePolyline6(leg.shape), 500),
    maneuvers: (leg.maneuvers ?? [])
      .filter((m) => m.instruction)
      .slice(0, 120)
      .map((m) => ({
        instruction: m.instruction ?? "",
        miles: Number((m.length ?? 0).toFixed(2)),
        minutes: Math.round((m.time ?? 0) / 60),
      })),
  };
}

async function computeRoute(
  fromQuery: string,
  toQuery: string,
  settings: Settings,
): Promise<Route> {
  const [from, to] = await Promise.all([geocode(fromQuery), geocode(toQuery)]);
  const empty: Route = {
    from, to, miles: 0, driveMinutes: 0, hasToll: false, hasHighway: false,
    shape: [], maneuvers: [], backup: null, crossCheck: null, error: null,
  };
  if (fromQuery.trim().toLowerCase() === toQuery.trim().toLowerCase()) {
    return { ...empty, error: "From and To are the same." };
  }
  if (from.lat == null || from.lng == null) {
    return { ...empty, error: `Could not find "${fromQuery}" in US/CA/MX. Add city + state.` };
  }
  if (to.lat == null || to.lng == null) {
    return { ...empty, error: `Could not find "${toQuery}" in US/CA/MX. Add city + state.` };
  }
  // Second engine cross-check, in parallel: OSRM public demo (car profile —
  // ignores truck limits, so it only checks miles/time plausibility).
  // Other truck routers (HERE/TomTom/Mapbox/GraphHopper/ORS) need API keys
  // this app does not have; Valhalla truck + OSRM car is the honest count.
  const osrmPromise = (async (): Promise<Route["crossCheck"]> => {
    try {
      const res = await fetch(
        `https://router.project-osrm.org/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=false`,
        { headers: UA, signal: AbortSignal.timeout(8000) },
      );
      if (!res.ok) return null;
      const data = (await res.json()) as {
        routes?: Array<{ distance?: number; duration?: number }>;
      };
      const r = data.routes?.[0];
      if (!r?.distance || !r.duration) return null;
      return {
        osrmMiles: Number((r.distance / 1609.344).toFixed(1)),
        osrmMinutes: Math.round(r.duration / 60),
      };
    } catch {
      return null;
    }
  })();
  // Public Valhalla caps path distance at 1,500 km — a long haul
  // (Turkey, TX -> Dunn, NC) fails whole. Split long routes at points
  // on the OSRM road geometry (straight-line midpoints as fallback),
  // route each segment truck-legal, merge. Backup alternate only on
  // single-segment routes; long routes honestly have none.
  const straightMi = haversineMiles([from.lng, from.lat], [to.lng, to.lat]);
  // 920 mi = 1,480 km, under the 1,500 km cap.
  const segCount = Math.max(1, Math.ceil(straightMi / 920));
  let waypoints: Array<{ lat: number; lon: number }> = [];
  if (segCount > 1) {
    try {
      const res = await fetch(
        `https://router.project-osrm.org/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson`,
        { headers: UA, signal: AbortSignal.timeout(10000) },
      );
      const data = (await res.json()) as {
        routes?: Array<{ geometry?: { coordinates?: Array<[number, number]> } }>;
      };
      const coords = data.routes?.[0]?.geometry?.coordinates ?? [];
      for (let i = 1; i < segCount; i++) {
        const c = coords[Math.floor((coords.length * i) / segCount)];
        if (c) waypoints.push({ lat: c[1], lon: c[0] });
      }
    } catch { /* straight-line fallback below */ }
    if (waypoints.length !== segCount - 1) {
      waypoints = Array.from({ length: segCount - 1 }, (_, i) => ({
        lat: from.lat! + ((to.lat! - from.lat!) * (i + 1)) / segCount,
        lon: from.lng! + ((to.lng! - from.lng!) * (i + 1)) / segCount,
      }));
    }
  }
  const points = [{ lat: from.lat, lon: from.lng }, ...waypoints, { lat: to.lat, lon: to.lng }];
  const segment = async (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
    const res = await fetch("https://valhalla1.openstreetmap.de/route", {
      method: "POST",
      signal: AbortSignal.timeout(30000),
      headers: { "Content-Type": "application/json", ...UA },
      body: JSON.stringify({
        locations: [a, b],
        costing: "truck",
        costing_options: {
          truck: {
            height: settings.heightFt * 0.3048,
            width: settings.widthFt * 0.3048,
            length: settings.lengthFt * 0.3048,
            weight: settings.weightLbs * 0.000453592,
            hazmat: settings.hazmat || settings.truckType === "hazmat",
          },
        },
        directions_options: { units: "miles" },
        alternates: segCount === 1 ? 1 : 0,
      }),
    });
    return { ok: res.ok, data: (await res.json()) as ValhallaResponse };
  };
  try {
    const parts = await Promise.all(
      points.slice(0, -1).map((a, i) => segment(a, points[i + 1]!)),
    );
    const bad = parts.find((x) => !x.ok || !x.data.trip?.summary || !x.data.trip.legs?.[0]?.shape);
    if (bad) {
      return {
        ...empty,
        error: bad.data.error ? `Routing failed: ${bad.data.error}` : "No route. Retry.",
      };
    }
    const trips = parts.map((x) => x.data.trip!);
    const shape = downsample(
      trips.flatMap((t) => decodePolyline6(t.legs![0]!.shape!)),
      700,
    );
    const maneuvers = trips
      .flatMap((t) => t.legs![0]!.maneuvers ?? [])
      .filter((m) => m.instruction)
      .slice(0, 160)
      .map((m) => ({
        instruction: m.instruction ?? "",
        miles: Number((m.length ?? 0).toFixed(2)),
        minutes: Math.round((m.time ?? 0) / 60),
      }));
    const mainMiles = Number(trips.reduce((n, t) => n + (t.summary!.length ?? 0), 0).toFixed(1));
    const hasToll = trips.some((t) => t.summary!.has_toll === true);
    // Backup: first alternate that is actually different (miles or tolls).
    const backup =
      segCount === 1
        ? ((parts[0]!.data.alternates ?? [])
            .map((a) => tripToBackup(a.trip))
            .find(
              (b) =>
                b != null &&
                (Math.abs(b.miles - mainMiles) >= 5 || b.hasToll !== hasToll),
            ) ?? null)
        : null;
    return {
      from,
      to,
      miles: mainMiles,
      driveMinutes: Math.round(trips.reduce((n, t) => n + (t.summary!.time ?? 0), 0) / 60),
      hasToll,
      hasHighway: trips.some((t) => t.summary!.has_highway === true),
      shape,
      maneuvers,
      backup,
      crossCheck: await osrmPromise,
      error: null,
    };
  } catch {
    return { ...empty, error: "Routing offline. Retry." };
  }
}

function haversineMiles(a: [number, number], b: [number, number]): number {
  const R = 3958.8;
  const dLat = ((b[1] - a[1]) * Math.PI) / 180;
  const dLng = ((b[0] - a[0]) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a[1] * Math.PI) / 180) *
      Math.cos((b[1] * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

// ---------- weather: official sources only ----------
// No licensed Weather Channel feed is available to this app, so weather
// comes straight from each country's official service: NWS/NOAA (USA),
// Environment Canada (Canada), CONAGUA/SMN (Mexico). Forecasts are picked
// for the driver's arrival time at each point, not for right now.

interface OfficialWeather {
  temperature: number | null; // °F, converted where the source uses °C
  description: string;
  wind: string | null; // mph
  precipChance: number | null;
  alerts: string[];
  sourceTitle: string;
  sourceUrl: string | null;
  label: string | null; // source's own place name, when it has one
  timeZone: string | null; // IANA zone from the official source, when it gives one
}

const cToF = (c: number) => Math.round((c * 9) / 5 + 32);
const kmhToMph = (kmh: number) => Math.round(kmh * 0.621371);

async function fetchJson<T>(url: string, headers: Record<string, string> = {}): Promise<T | null> {
  try {
    const res = await fetch(url, {
      headers: { ...UA, ...headers },
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

// --- USA: National Weather Service (api.weather.gov) ---

interface NwsPeriod {
  startTime: string;
  endTime: string;
  temperature: number;
  temperatureUnit: string;
  probabilityOfPrecipitation?: { value: number | null };
  windSpeed?: string;
  windDirection?: string;
  shortForecast?: string;
}

async function nwsWeather(lat: number, lng: number, arrival: Date): Promise<OfficialWeather | null> {
  const point = await fetchJson<{
    properties?: { forecastHourly?: string; timeZone?: string };
  }>(`https://api.weather.gov/points/${lat.toFixed(4)},${lng.toFixed(4)}`, {
    Accept: "application/geo+json",
  });
  const hourlyUrl = point?.properties?.forecastHourly;
  if (!hourlyUrl || !hourlyUrl.startsWith("https://api.weather.gov/")) return null;
  const [hourly, alertsData] = await Promise.all([
    fetchJson<{ properties?: { periods?: NwsPeriod[] } }>(hourlyUrl, {
      Accept: "application/geo+json",
    }),
    fetchJson<{
      features?: Array<{ properties?: { event?: string; ends?: string | null; expires?: string } }>;
    }>(`https://api.weather.gov/alerts/active?point=${lat.toFixed(4)},${lng.toFixed(4)}`, {
      Accept: "application/geo+json",
    }),
  ]);
  const periods = hourly?.properties?.periods ?? [];
  const slot =
    periods.find(
      (per) => arrival >= new Date(per.startTime) && arrival < new Date(per.endTime),
    ) ?? periods.find((per) => new Date(per.startTime) > arrival);
  if (!slot) return null;
  const alerts = (alertsData?.features ?? [])
    .map((f) => f.properties?.event)
    .filter((e): e is string => !!e)
    .slice(0, 3);
  return {
    temperature: slot.temperatureUnit === "C" ? cToF(slot.temperature) : slot.temperature,
    description: slot.shortForecast ?? "",
    wind: slot.windSpeed ? `${slot.windSpeed}${slot.windDirection ? ` ${slot.windDirection}` : ""}` : null,
    precipChance: slot.probabilityOfPrecipitation?.value ?? null,
    alerts,
    timeZone: point?.properties?.timeZone ?? null,
    sourceTitle: "NWS",
    sourceUrl: `https://forecast.weather.gov/MapClick.php?lat=${lat.toFixed(4)}&lon=${lng.toFixed(4)}`,
    label: null,
  };
}

// --- Canada: Environment Canada city-page weather (api.weather.gc.ca) ---

type Bilingual<T> = { en?: T; fr?: T };
interface EcFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    name?: Bilingual<string>;
    url?: Bilingual<string>;
    warnings?: unknown;
    hourlyForecastGroup?: {
      hourlyForecasts?: Array<{
        timestamp: string;
        condition?: Bilingual<string>;
        temperature?: { value?: Bilingual<number> };
        lop?: { value?: Bilingual<number> };
        wind?: {
          speed?: { value?: Bilingual<number> };
          direction?: { value?: Bilingual<string> };
        };
      }>;
    };
    forecastGroup?: {
      forecasts?: Array<{
        period?: { value?: Bilingual<string> };
        abbreviatedForecast?: { textSummary?: Bilingual<string> };
        cloudPrecip?: Bilingual<string>;
        temperatures?: {
          temperature?: Array<{ value?: Bilingual<number> }>;
        };
        winds?: {
          periods?: Array<{
            speed?: { value?: Bilingual<number> };
            direction?: { value?: Bilingual<string> };
          }>;
        };
      }>;
    };
  };
}

function ecWarnings(warnings: unknown): string[] {
  if (!Array.isArray(warnings)) return [];
  const out: string[] = [];
  for (const w of warnings) {
    if (typeof w === "string" && w) out.push(w);
    else if (w && typeof w === "object") {
      const rec = w as Record<string, unknown>;
      for (const key of ["description", "type", "name", "text"]) {
        const v = rec[key];
        if (typeof v === "string" && v) { out.push(v); break; }
        if (v && typeof v === "object") {
          const en = (v as Bilingual<string>).en;
          if (en) { out.push(en); break; }
        }
      }
    }
  }
  return [...new Set(out)].slice(0, 3);
}

async function ecWeather(lat: number, lng: number, arrival: Date): Promise<OfficialWeather | null> {
  // Nearest city-page point; widen the box in rural areas. Small boxes keep
  // the payload (and data use) down.
  let feature: EcFeature | null = null;
  for (const half of [0.35, 1, 2.5]) {
    const params = new URLSearchParams({
      f: "json",
      bbox: `${lng - half},${lat - half},${lng + half},${lat + half}`,
      limit: "10",
    });
    const data = await fetchJson<{ features?: EcFeature[] }>(
      `https://api.weather.gc.ca/collections/citypageweather-realtime/items?${params}`,
    );
    const features = (data?.features ?? []).filter((f) => f.geometry?.coordinates);
    if (features.length > 0) {
      feature = features.reduce((best, f) => {
        const c = f.geometry?.coordinates ?? [0, 0];
        const b = best.geometry?.coordinates ?? [0, 0];
        return haversineMiles([lng, lat], c) < haversineMiles([lng, lat], b) ? f : best;
      });
      break;
    }
  }
  const props = feature?.properties;
  if (!props) return null;
  const common = {
    alerts: ecWarnings(props.warnings),
    timeZone: null,
    sourceTitle: "Environment Canada",
    sourceUrl: props.url?.en ?? null,
    label: props.name?.en ?? null,
  };
  const hourly = props.hourlyForecastGroup?.hourlyForecasts ?? [];
  const slot = hourly.find(
    (h) => new Date(h.timestamp).getTime() >= arrival.getTime() - 30 * 60000,
  );
  if (slot && arrival.getTime() <= new Date(hourly[hourly.length - 1]?.timestamp ?? 0).getTime() + 3600000) {
    const tempC = slot.temperature?.value?.en;
    const windKmh = slot.wind?.speed?.value?.en;
    return {
      ...common,
      temperature: tempC != null ? cToF(tempC) : null,
      description: slot.condition?.en ?? "",
      wind: windKmh != null ? `${kmhToMph(windKmh)} mph ${slot.wind?.direction?.value?.en ?? ""}`.trim() : null,
      precipChance: slot.lop?.value?.en ?? null,
    };
  }
  // Beyond the 24h hourly window: the multi-day period for the arrival
  // weekday (local time approximated from longitude).
  const localArrival = new Date(arrival.getTime() + Math.round(lng / 15) * 3600000);
  const weekday = localArrival.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
  const isNight = localArrival.getUTCHours() < 6 || localArrival.getUTCHours() >= 18;
  const forecasts = props.forecastGroup?.forecasts ?? [];
  const period =
    forecasts.find((f) => f.period?.value?.en === (isNight ? `${weekday} night` : weekday)) ??
    forecasts.find((f) => f.period?.value?.en?.startsWith(weekday));
  if (!period) return null;
  const tempC = period.temperatures?.temperature?.[0]?.value?.en;
  const windKmh = period.winds?.periods?.[0]?.speed?.value?.en;
  const precipMatch = period.cloudPrecip?.en?.match(/(\d+)\s*percent chance/i);
  return {
    ...common,
    temperature: tempC != null ? cToF(tempC) : null,
    description: period.abbreviatedForecast?.textSummary?.en ?? "",
    wind: windKmh != null ? `${kmhToMph(windKmh)} mph` : null,
    precipChance: precipMatch ? Number(precipMatch[1]) : null,
  };
}

// --- Mexico: CONAGUA / SMN municipal forecast ---
// The hourly file is ~7 MB gzipped; the daily municipal file (~0.3 MB,
// cached here for an hour and shared across points) is the data-light
// official option. It carries high/low, sky, precip chance, and wind.

interface SmnRecord {
  ides: string; idmun: string; nes: string; nmun: string;
  dloc: string; dh: string; tmax: string; tmin: string;
  desciel: string; probprec: string; velvien: string; dirvienc: string;
  lat: string; lon: string;
}

let smnCache: { at: number; records: SmnRecord[] } | null = null;
let smnInflight: Promise<SmnRecord[] | null> | null = null;

async function smnRecords(): Promise<SmnRecord[] | null> {
  if (smnCache && Date.now() - smnCache.at < 55 * 60000) return smnCache.records;
  if (smnInflight) return smnInflight;
  smnInflight = (async () => {
    try {
      const res = await fetch("https://smn.conagua.gob.mx/tools/GUI/webservices/?method=1", {
        headers: UA,
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) return null;
      const buf = await res.arrayBuffer();
      let text: string;
      try {
        text = await new Response(
          new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip")),
        ).text();
      } catch {
        text = new TextDecoder().decode(buf);
      }
      const records = JSON.parse(text) as SmnRecord[];
      smnCache = { at: Date.now(), records };
      return records;
    } catch {
      return null;
    } finally {
      smnInflight = null;
    }
  })();
  return smnInflight;
}

const SMN_SKY: Record<string, string> = {
  "despejado": "Clear",
  "cielo despejado": "Clear",
  "medio nublado": "Partly cloudy",
  "poco nuboso": "Partly cloudy",
  "mayormente nublado": "Mostly cloudy",
  "lluvias dispersas": "Scattered rain",
  "cielo medio nublado": "Partly cloudy",
  "cielo nublado": "Cloudy",
  "nublado": "Cloudy",
  "cielo cubierto": "Overcast",
  "lluvia": "Rain",
  "lluvias": "Rain",
  "tormentas": "Storms",
  "niebla": "Fog",
  "neblina": "Mist",
};
const SMN_DIR: Record<string, string> = {
  "norte": "N", "noreste": "NE", "este": "E", "sureste": "SE",
  "sur": "S", "suroeste": "SW", "oeste": "W", "noroeste": "NW",
  "variable": "variable",
};

async function smnWeather(lat: number, lng: number, arrival: Date): Promise<OfficialWeather | null> {
  const records = await smnRecords();
  if (!records || records.length === 0) return null;
  let nearest: SmnRecord | null = null;
  let nearestMi = Infinity;
  for (const r of records) {
    const d = haversineMiles([lng, lat], [Number(r.lon), Number(r.lat)]);
    if (d < nearestMi) { nearestMi = d; nearest = r; }
  }
  if (!nearest) return null;
  const mine = records.filter((r) => r.ides === nearest.ides && r.idmun === nearest.idmun);
  const offsetHrs = Number(nearest.dh) || 6;
  const localArrival = new Date(arrival.getTime() - offsetHrs * 3600000);
  const dateKey =
    `${localArrival.getUTCFullYear()}` +
    `${String(localArrival.getUTCMonth() + 1).padStart(2, "0")}` +
    `${String(localArrival.getUTCDate()).padStart(2, "0")}`;
  const day = mine.find((r) => r.dloc.startsWith(dateKey));
  if (!day) return null; // arrival beyond the official forecast window
  const localHour = localArrival.getUTCHours();
  const daytime = localHour >= 7 && localHour < 19;
  const tempC = Number(daytime ? day.tmax : day.tmin);
  const windKmh = Number(day.velvien);
  const sky = SMN_SKY[day.desciel.trim().toLowerCase()] ?? day.desciel;
  return {
    temperature: Number.isFinite(tempC) ? cToF(tempC) : null,
    description: `${sky} (${daytime ? "high" : "low"})`,
    wind: Number.isFinite(windKmh)
      ? `${kmhToMph(windKmh)} mph ${SMN_DIR[day.dirvienc.trim().toLowerCase()] ?? ""}`.trim()
      : null,
    precipChance: Number.isFinite(Number(day.probprec)) ? Math.round(Number(day.probprec)) : null,
    alerts: [],
    // SMN's own UTC offset for the municipality (dh = hours behind UTC).
    // Mexico keeps no daylight saving, so a fixed-offset zone is exact.
    timeZone:
      Number.isInteger(offsetHrs) && offsetHrs >= 5 && offsetHrs <= 8
        ? `Etc/GMT+${offsetHrs}`
        : null,
    sourceTitle: "CONAGUA SMN",
    sourceUrl: "https://smn.conagua.gob.mx/es/web-service-api",
    label: `${day.nmun}, ${day.nes}`,
  };
}

// Wall-clock minutes to reach a driven-minutes point, including required
// 30m break / 10h reset / 34h restart from the driver's hours left.
// Mirrors the client Hours planner so weather and ETA agree.
function eldElapsedMinutes(driveTargetMin: number, st: Settings): number {
  let driven = 0, wall = 0;
  let driveLeft = Math.min(st.driveLimitHrs, Math.max(0, st.driveLeftHrs)) * 60;
  let shiftLeft = Math.min(st.shiftLimitHrs, Math.max(0, st.shiftLeftHrs)) * 60;
  let sinceBreak = Math.min(st.breakAfterHrs, Math.max(0, st.sinceBreakHrs)) * 60;
  let cycleLeft = Math.min(st.cycleLimitHrs, Math.max(0, st.cycleLeftHrs)) * 60;
  const breakAfter = st.breakAfterHrs * 60;
  let guard = 0;
  while (driven < driveTargetMin && guard++ < 100) {
    const untilBreak = breakAfter - sinceBreak;
    const chunk = Math.min(driveTargetMin - driven, driveLeft, shiftLeft, cycleLeft, Math.max(untilBreak, 0));
    if (chunk > 0) {
      driven += chunk; wall += chunk;
      driveLeft -= chunk; shiftLeft -= chunk; cycleLeft -= chunk; sinceBreak += chunk;
      if (driven >= driveTargetMin) break;
    }
    if (cycleLeft <= 0) {
      wall += 2040;
      driveLeft = st.driveLimitHrs * 60; shiftLeft = st.shiftLimitHrs * 60;
      cycleLeft = st.cycleLimitHrs * 60; sinceBreak = 0;
    } else if (driveLeft <= 0 || shiftLeft <= 0 || (untilBreak <= 0 && shiftLeft <= 30)) {
      wall += 600;
      driveLeft = st.driveLimitHrs * 60; shiftLeft = st.shiftLimitHrs * 60; sinceBreak = 0;
    } else {
      wall += 30; shiftLeft -= 30; sinceBreak = 0;
      if (shiftLeft <= 0 && driven < driveTargetMin) {
        wall += 600;
        driveLeft = st.driveLimitHrs * 60; shiftLeft = st.shiftLimitHrs * 60; sinceBreak = 0;
      }
    }
  }
  return wall;
}

// Second opinion at the destination: MET Norway locationforecast (public,
// keyless). Open-Meteo was tested too but its shared-IP daily limit was
// already exceeded, so it is not counted as a source here.
async function metNorwayTempF(lat: number, lng: number, arrival: Date): Promise<number | null> {
  const data = await fetchJson<{
    properties?: {
      timeseries?: Array<{
        time: string;
        data?: { instant?: { details?: { air_temperature?: number } } };
      }>;
    };
  }>(
    `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${lat.toFixed(4)}&lon=${lng.toFixed(4)}`,
  );
  const series = data?.properties?.timeseries ?? [];
  let best: { diff: number; tempC: number } | null = null;
  for (const slot of series) {
    const tempC = slot.data?.instant?.details?.air_temperature;
    if (tempC == null) continue;
    const diff = Math.abs(new Date(slot.time).getTime() - arrival.getTime());
    if (!best || diff < best.diff) best = { diff, tempC };
  }
  return best ? cToF(best.tempC) : null;
}

// Destination time zone: the server stores only an official zone when
// the weather source gives one (NWS for the USA, CONAGUA's offset for
// Mexico; Environment Canada gives none). The client bundles tz-lookup
// and SunCalc, so destination time and sun times calculate on the phone
// offline and destination coordinates are never sent to a time-zone
// lookup service.

async function weatherAlongRoute(route: Route, settings: Settings): Promise<WeatherPoint[]> {
  if (route.error || route.shape.length < 2) return [];
  // Sample pickup, delivery, and roughly every 200 miles between.
  const cumulative: number[] = [0];
  for (let i = 1; i < route.shape.length; i++) {
    const prev = route.shape[i - 1];
    const cur = route.shape[i];
    cumulative.push((cumulative[i - 1] ?? 0) + (prev && cur ? haversineMiles(prev, cur) : 0));
  }
  const totalShape = cumulative[cumulative.length - 1] ?? route.miles;
  const targets: number[] = [0];
  for (let m = 200; m < route.miles - 60; m += 200) targets.push(m);
  targets.push(route.miles);

  const points = targets.map((targetMiles) => {
    const frac = route.miles > 0 ? targetMiles / route.miles : 0;
    const want = frac * totalShape;
    let idx = cumulative.findIndex((c) => c >= want);
    if (idx < 0) idx = route.shape.length - 1;
    const p = route.shape[idx] ?? route.shape[route.shape.length - 1] ?? [0, 0];
    return { targetMiles: Math.round(targetMiles), lng: p[0], lat: p[1] };
  });

  const now = Date.now();
  const results = await Promise.all(points.map(async (pt, i): Promise<WeatherPoint> => {
      const isFirst = i === 0;
      const isLast = i === points.length - 1;
      // Hours of driving to reach this point: weather is for when he rolls
      // through, not for right now (stops/ELD add more; UI says so).
      const driveMin = route.miles > 0 ? (pt.targetMiles / route.miles) * route.driveMinutes : 0;
      const etaHours = eldElapsedMinutes(driveMin, settings) / 60;
      const arrival = new Date(now + etaHours * 3600000);
      const endpoint = isFirst ? route.from : isLast ? route.to : null;
      let label = endpoint?.label ?? `Mile ${pt.targetMiles}`;
      let country = endpoint?.country ?? null;
      if (!country || !endpoint) {
        const rev = await reversePlace(pt.lat, pt.lng);
        country = rev.country;
        if (!endpoint && rev.label) label = rev.label;
      }
      const base: WeatherPoint = {
        label,
        milesFromStart: pt.targetMiles,
        lat: pt.lat,
        lng: pt.lng,
        temperature: null,
        unit: "F",
        description: "",
        wind: null,
        precipChance: null,
        alerts: [],
        error: null,
        etaHours: Number(etaHours.toFixed(1)),
        timeZone: null,
        sourceTitle: null,
        sourceUrl: null,
        checkTemp: null,
        checkSource: null,
      };
      if (!country || !inNorthAmerica(pt.lat, pt.lng)) {
        return { ...base, error: "Outside US/CA/MX." };
      }
      try {
        const [w, checkTemp] = await Promise.all([
          country === "us"
            ? nwsWeather(pt.lat, pt.lng, arrival)
            : country === "ca"
              ? ecWeather(pt.lat, pt.lng, arrival)
              : smnWeather(pt.lat, pt.lng, arrival),
          isLast ? metNorwayTempF(pt.lat, pt.lng, arrival) : Promise.resolve(null),
        ]);
        if (!w) {
          return {
            ...base,
            error: "Unavailable.",
            checkTemp,
            checkSource: checkTemp != null ? "MET Norway" : null,
          };
        }
        return {
          ...base,
          label: endpoint ? label : (w.label ?? label),
          temperature: w.temperature,
          description: w.description,
          wind: w.wind,
          precipChance: w.precipChance,
          alerts: w.alerts,
          timeZone: w.timeZone,
          sourceTitle: w.sourceTitle,
          sourceUrl: w.sourceUrl,
          checkTemp,
          checkSource: checkTemp != null ? "MET Norway" : null,
        };
      } catch {
        return { ...base, error: "Unavailable." };
      }
    }));
  return results;
}


// ---------- stops: parking, fuel, weigh stations (OpenStreetMap) ----------
// Found places only — availability is never claimed. Search links in the
// UI cover areas where OSM has nothing mapped.

type PoiKind = "truck" | "rest" | "weigh";

// Only real places, never road names. Live test 2026-12-15: unfiltered
// search returned parking named "I 77", "1", "Truck Stop Lane"; Photon
// "truck stop" returns nothing, while "travel center" / "Love's" /
// "CAT scale" return the real stops (highway=services/rest_area,
// amenity=fuel/weighbridge). Filter on OSM class/type + name shape.
function goodPoi(kind: PoiKind, key: string, value: string, name: string): boolean {
  const n = name.trim();
  if (n.length < 3) return false;
  if (/^(i|us|sr|cr|route|highway|exit)?[\s-]*\d+$/i.test(n)) return false;
  const truckName = /love'?s|pilot|flying j|\bta\b|petro|travel (center|centre|plaza|stop)|truck stop/i.test(n);
  if (/\b(lane|road|street|avenue|boulevard|drive|parkway|trail|levee)$/i.test(n) && !truckName && !/rest area/i.test(n)) return false;
  if (kind === "weigh") return value === "weighbridge" || /weigh|cat scale/i.test(n);
  if (key === "highway" && (value === "services" || value === "rest_area")) return true;
  if (key === "amenity" && (value === "fuel" || value === "parking")) return kind === "truck" || /rest|travel|truck/i.test(n);
  if ((key === "shop" || key === "building") && truckName) return true;
  if (kind === "rest" && /rest area|service cent/i.test(n)) return true;
  return truckName && kind === "truck";
}

function mergePois(lists: Poi[][], limit = 3): Poi[] {
  const out: Poi[] = [];
  for (const poi of lists.flat().sort((a, b) => a.milesAway - b.milesAway)) {
    const dup = out.some(
      (x) =>
        haversineMiles([x.lng, x.lat], [poi.lng, poi.lat]) < 0.6 &&
        (x.name.toLowerCase() === poi.name.toLowerCase() ||
          x.name.toLowerCase().includes(poi.name.toLowerCase()) ||
          poi.name.toLowerCase().includes(x.name.toLowerCase())),
    );
    if (!dup) out.push(poi);
    if (out.length >= limit) break;
  }
  return out;
}

async function poiSearch(
  query: string,
  kind: PoiKind,
  lat: number,
  lng: number,
): Promise<Poi[]> {
  const params = new URLSearchParams({
    format: "json",
    limit: "10",
    countrycodes: "us,ca,mx",
    addressdetails: "1",
    viewbox: `${lng - 0.55},${lat + 0.42},${lng + 0.55},${lat - 0.42}`,
    bounded: "1",
    q: query,
  });
  const photon = await photonPoi(query, kind, lat, lng);
  if (photon.length) return photon;
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
      headers: UA,
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as Array<{
      lat: string; lon: string; name?: string; display_name: string;
      class?: string; type?: string;
      address?: { country_code?: string };
    }>;
    const pois = data
      .filter((d) => ALLOWED_COUNTRIES.has(d.address?.country_code ?? ""))
      .map((d) => ({
        name: d.name || d.display_name.split(",")[0] || query,
        lat: Number(d.lat),
        lng: Number(d.lon),
        milesAway: Number(haversineMiles([lng, lat], [Number(d.lon), Number(d.lat)]).toFixed(1)),
        key: d.class ?? "",
        value: d.type ?? "",
      }))
      .filter((poi) => inNorthAmerica(poi.lat, poi.lng) && goodPoi(kind, poi.key, poi.value, poi.name))
      .map(({ key: _k, value: _v, ...poi }) => poi);
    return mergePois([pois]);
  } catch {
    return [];
  }
}

async function photonPoi(query: string, kind: PoiKind, lat: number, lng: number): Promise<Poi[]> {
  try {
    const params = new URLSearchParams({
      q: query,
      limit: "10",
      lat: String(lat),
      lon: String(lng),
      bbox: `${lng - 0.55},${lat - 0.42},${lng + 0.55},${lat + 0.42}`,
    });
    const res = await fetch(`https://photon.komoot.io/api/?${params}`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      features?: Array<{
        geometry?: { coordinates?: [number, number] };
        properties?: { name?: string; countrycode?: string; osm_key?: string; osm_value?: string };
      }>;
    };
    const pois = (data.features ?? [])
      .filter((f) => ALLOWED_COUNTRIES.has((f.properties?.countrycode ?? "").toLowerCase()))
      .map((f) => {
        const [plng, plat] = f.geometry?.coordinates ?? [0, 0];
        return {
          name: f.properties?.name || query,
          lat: plat,
          lng: plng,
          milesAway: Number(haversineMiles([lng, lat], [plng, plat]).toFixed(1)),
          key: f.properties?.osm_key ?? "",
          value: f.properties?.osm_value ?? "",
        };
      })
      .filter((poi) => poi.lat !== 0 && inNorthAmerica(poi.lat, poi.lng) && goodPoi(kind, poi.key, poi.value, poi.name))
      .map(({ key: _k, value: _v, ...poi }) => poi);
    return mergePois([pois]);
  } catch {
    return [];
  }
}

function pointAtRouteMile(route: Route, mile: number): [number, number] | null {
  if (route.shape.length < 2 || route.miles <= 0) return null;
  const cumulative: number[] = [0];
  for (let i = 1; i < route.shape.length; i++) {
    const prev = route.shape[i - 1];
    const cur = route.shape[i];
    cumulative.push((cumulative[i - 1] ?? 0) + (prev && cur ? haversineMiles(prev, cur) : 0));
  }
  const total = cumulative[cumulative.length - 1] ?? route.miles;
  const want = (Math.min(Math.max(mile, 0), route.miles) / route.miles) * total;
  let idx = cumulative.findIndex((c) => c >= want);
  if (idx < 0) idx = route.shape.length - 1;
  return route.shape[idx] ?? null;
}

async function routeStops(route: Route): Promise<StopArea[]> {
  if (route.error || route.shape.length < 2) return [];
  // Sample up to 4 areas along the route (roughly every 300 mi), all in
  // parallel: sequential areas took ~20s live, parallel is one round trip.
  const count = Math.max(1, Math.min(4, Math.round(route.miles / 300)));
  const jobs = Array.from({ length: count }, (_, i) => Math.round((route.miles * (i + 1)) / (count + 1)));
  const areas = await Promise.all(
    jobs.map(async (mile): Promise<StopArea | null> => {
      const pt = pointAtRouteMile(route, mile);
      if (!pt) return null;
      const [lng, lat] = pt;
      const rev = await reversePlace(lat, lng);
      const country = rev.country ?? route.from.country ?? "us";
      const queries: Record<PoiKind, string[]> =
        country === "mx"
          ? { truck: ["gasolinera"], rest: ["área de descanso"], weigh: ["báscula pública"] }
          : country === "ca"
            ? { truck: ["travel centre", "truck stop"], rest: ["service centre", "rest area"], weigh: ["weigh station", "CAT scale"] }
            : { truck: ["travel center", "Love's"], rest: ["rest area"], weigh: ["CAT scale", "weigh station"] };
      const [truckLists, restLists, weighLists] = await Promise.all([
        Promise.all(queries.truck.map((q) => poiSearch(q, "truck", lat, lng))),
        Promise.all(queries.rest.map((q) => poiSearch(q, "rest", lat, lng))),
        Promise.all(queries.weigh.map((q) => poiSearch(q, "weigh", lat, lng))),
      ]);
      const truckStops = mergePois(truckLists);
      const parking = mergePois([truckStops, mergePois(restLists)]);
      return {
        label: rev.label ?? `Mile ${mile}`,
        milesFromStart: mile,
        lat,
        lng,
        parking,
        fuel: truckStops,
        weigh: mergePois(weighLists),
      };
    }),
  );
  return areas.filter((a): a is StopArea => a != null);
}

// --- Diesel: official cross-checked averages ---
// Live sources without an API key or scraping: EIA weekly retail diesel
// (US + 5 PADD regions = 6 series, 1 publisher) and FRED's republication
// of the same EIA series (independent fetch path, same underlying data).
// Station-level US/CA prices (GasBuddy/AAA/OPIS) are licensed or have no
// public API; Canada NRCan and Mexico CNE publish tables/files with no
// usable keyless API found (CNE endpoint 404, datos.gob.mx blocked,
// Profeco 401) — those stay outbound links in the UI, never scraped.

let dieselCache: { at: number; diesel: Diesel } | null = null;

const EIA_SERIES: Array<{ label: string; series: string }> = [
  { label: "EIA US", series: "EMD_EPD2D_PTE_NUS_DPG" },
  { label: "EIA East Coast", series: "EMD_EPD2D_PTE_R10_DPG" },
  { label: "EIA Midwest", series: "EMD_EPD2D_PTE_R20_DPG" },
  { label: "EIA Gulf Coast", series: "EMD_EPD2D_PTE_R30_DPG" },
  { label: "EIA Rocky Mtn", series: "EMD_EPD2D_PTE_R40_DPG" },
  { label: "EIA West Coast", series: "EMD_EPD2D_PTE_R50_DPG" },
];

async function eiaSeries(
  label: string,
  series: string,
): Promise<{ label: string; price: number; asOf: string; sourceUrl: string } | null> {
  const url = `https://www.eia.gov/dnav/pet/hist/LeafHandler.ashx?n=PET&s=${series}&f=W`;
  try {
    const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const html = await res.text();
    const text = html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");
    const pairs = [...text.matchAll(/(\d{2})\/(\d{2})\s+(\d\.\d{3})/g)];
    const last = pairs[pairs.length - 1];
    if (!last) return null;
    const price = Number(last[3]);
    if (!(price > 1 && price < 12)) return null;
    const years = [...text.slice(0, last.index).matchAll(/(\d{4})-[A-Z][a-z]{2}/g)];
    const year = years[years.length - 1]?.[1] ?? String(new Date().getFullYear());
    return { label, price, asOf: `${year}-${last[1]}-${last[2]}`, sourceUrl: url };
  } catch {
    return null;
  }
}

async function fredDiesel(): Promise<{ label: string; price: number; asOf: string; sourceUrl: string } | null> {
  const url = "https://fred.stlouisfed.org/graph/fredgraph.csv?id=GASDESW";
  try {
    const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const lines = (await res.text()).trim().split("\n");
    for (let i = lines.length - 1; i > 0; i--) {
      const [date, value] = (lines[i] ?? "").split(",");
      const price = Number(value);
      if (date && price > 1 && price < 12) {
        return { label: "FRED (EIA via Fed)", price, asOf: date, sourceUrl: url };
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function eiaDiesel(): Promise<Diesel> {
  if (dieselCache && Date.now() - dieselCache.at < 12 * 3600000) return dieselCache.diesel;
  const [us, ...rest] = await Promise.all([
    ...EIA_SERIES.map((s) => eiaSeries(s.label, s.series)),
    fredDiesel(),
  ]);
  if (!us) return dieselCache?.diesel ?? null;
  const diesel: Diesel = {
    price: us.price,
    asOf: us.asOf,
    sourceUrl: us.sourceUrl,
    checks: rest.filter((c): c is NonNullable<typeof c> => c != null),
  };
  dieselCache = { at: Date.now(), diesel };
  return diesel;
}

// ---------- route news: accidents, construction, hazards, closures ----------
// Sources, all legitimate and keyless: (1) web search from three angles
// (accidents/closures, construction, official DOT/511), deduped by URL and
// corroborated across distinct publishers; (2) NWS active alerts at route
// sample points (official, USA); (3) USDOT WZDx work-zone feeds from state
// DOTs on the route that need no API key (registry: datahub.transportation
// .gov); (4) DriveBC Open511 events when the route is in British Columbia.
// Most state 511 APIs and all commercial traffic feeds (TomTom/HERE/Google
// traffic) require keys/licenses this app does not have — not scraped, not
// invented. Confidence: high = official feed or 2+ distinct sources,
// medium = one dated source, low = one undated source.

interface NewsResult {
  items: NewsItem[];
  checked: string[];
}

const CONF_RANK = { high: 0, medium: 1, low: 2 } as const;

function isOfficialUrl(url: string | null): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return (
      host.endsWith(".gov") ||
      host.endsWith(".gc.ca") ||
      host.endsWith(".gob.mx") ||
      host.includes("511") ||
      host.endsWith(".dot.gov")
    );
  } catch {
    return false;
  }
}

/** Registry/search-supplied URLs are fetched or linked; only public https. */
function isSafePublicHttpsUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".local") || host === "::1") return false;
    const v4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
    if (v4) {
      const [a, b] = [Number(v4[1]), Number(v4[2])];
      if (a === 10 || a === 127 || a === 0) return false;
      if (a === 192 && b === 168) return false;
      if (a === 172 && b >= 16 && b <= 31) return false;
      if (a === 169 && b === 254) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function domainOf(url: string | null): string {
  if (!url) return "";
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

const NEWS_STOP = new Set([
  "the", "a", "an", "on", "in", "at", "near", "of", "to", "and", "for",
  "road", "traffic", "today", "closed", "closure", "accident", "crash",
]);
function newsTokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length > 2 && !NEWS_STOP.has(t)),
  );
}

/** Merge near-duplicate items, unioning their sources; keep best confidence. */
function dedupeNews(items: NewsItem[]): NewsItem[] {
  const out: NewsItem[] = [];
  for (const item of items) {
    const tokens = newsTokens(item.text);
    const match = out.find((o) => {
      if (o.kind !== item.kind) return false;
      const other = newsTokens(o.text);
      const shared = [...tokens].filter((t) => other.has(t)).length;
      const union = new Set([...tokens, ...other]).size;
      return union > 0 && shared / union >= 0.45;
    });
    if (!match) {
      out.push({ ...item, sources: [...item.sources] });
      continue;
    }
    for (const s of item.sources) {
      if (!match.sources.some((x) => (x.url ?? x.title) === (s.url ?? s.title))) {
        match.sources.push(s);
      }
    }
    if (CONF_RANK[item.confidence] < CONF_RANK[match.confidence]) {
      match.confidence = item.confidence;
      match.text = item.text;
    }
    // Two distinct publishers saying the same thing = corroborated.
    const domains = new Set(match.sources.map((s) => domainOf(s.url)).filter(Boolean));
    if (domains.size >= 2) match.confidence = "high";
    match.sourceTitle = match.sources[0]?.title ?? match.sourceTitle;
    match.sourceUrl = match.sources[0]?.url ?? match.sourceUrl;
  }
  return out.sort((a, b) => CONF_RANK[a.confidence] - CONF_RANK[b.confidence]);
}

/** Rough miles from a point to the route shape (sampled). */
function milesToRoute(route: Route, lat: number, lng: number): number {
  let best = Infinity;
  for (let i = 0; i < route.shape.length; i += 4) {
    const p = route.shape[i];
    if (!p) continue;
    const d = haversineMiles([lng, lat], p);
    if (d < best) best = d;
  }
  return best;
}

function flattenCoords(node: unknown, out: Array<[number, number]>, cap = 40): void {
  if (out.length >= cap || !Array.isArray(node)) return;
  if (
    node.length >= 2 &&
    typeof node[0] === "number" &&
    typeof node[1] === "number"
  ) {
    out.push([node[0], node[1]]);
    return;
  }
  for (const child of node) flattenCoords(child, out, cap);
}

// --- NWS alerts (official, USA) ---

async function nwsAlertItems(route: Route): Promise<NewsItem[]> {
  const idx = [0, Math.floor(route.shape.length / 2), route.shape.length - 1];
  const seen = new Set<string>();
  const items: NewsItem[] = [];
  await Promise.all(
    idx.map(async (i) => {
      const p = route.shape[i];
      if (!p) return;
      const data = await fetchJson<{
        features?: Array<{
          properties?: { event?: string; areaDesc?: string; severity?: string };
        }>;
      }>(`https://api.weather.gov/alerts/active?point=${p[1].toFixed(4)},${p[0].toFixed(4)}`, {
        Accept: "application/geo+json",
      });
      for (const f of data?.features ?? []) {
        const event = f.properties?.event ?? "";
        if (!/winter|snow|ice|flood|wind|tornado|hurricane|fog|fire|dust|storm/i.test(event)) continue;
        const area = (f.properties?.areaDesc ?? "").split(";")[0]?.trim() ?? "";
        const key = `${event}|${area}`;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({
          kind: "hazard",
          text: area ? `${event} — ${area}` : event,
          sourceTitle: "NWS alerts",
          sourceUrl: `https://forecast.weather.gov/MapClick.php?lat=${p[1].toFixed(4)}&lon=${p[0].toFixed(4)}`,
          confidence: "high",
          sources: [
            {
              title: "NWS alerts",
              url: `https://forecast.weather.gov/MapClick.php?lat=${p[1].toFixed(4)}&lon=${p[0].toFixed(4)}`,
            },
          ],
        });
      }
    }),
  );
  return items.slice(0, 2);
}

// --- USDOT WZDx work-zone feeds (official state DOTs, no-key feeds only) ---

interface WzdxFeed {
  state: string;
  org: string;
  url: string;
}
let wzdxCache: { at: number; feeds: WzdxFeed[] } | null = null;

async function wzdxRegistry(): Promise<WzdxFeed[]> {
  if (wzdxCache && Date.now() - wzdxCache.at < 24 * 3600000) return wzdxCache.feeds;
  const data = await fetchJson<
    Array<{
      state?: string;
      issuingorganization?: string;
      url?: { url?: string };
      needapikey?: boolean;
      active?: boolean;
    }>
  >("https://datahub.transportation.gov/resource/69qe-yiui.json?$limit=100&needapikey=false");
  const feeds = (data ?? [])
    .filter(
      (f) =>
        f.active !== false &&
        f.url?.url &&
        !f.url.url.includes("<") &&
        isSafePublicHttpsUrl(f.url.url),
    )
    .map((f) => ({
      state: (f.state ?? "").toLowerCase(),
      org: f.issuingorganization ?? "State DOT",
      url: f.url?.url ?? "",
    }));
  if (feeds.length > 0) wzdxCache = { at: Date.now(), feeds };
  return feeds;
}

async function wzdxItems(
  route: Route,
  states: Set<string>,
): Promise<{ items: NewsItem[]; orgs: string[] }> {
  if (states.size === 0) return { items: [], orgs: [] };
  const registry = await wzdxRegistry();
  const feeds = registry
    .filter((f) => [...states].some((s) => f.state.includes(s)))
    .slice(0, 3);
  const now = Date.now();
  const items: NewsItem[] = [];
  await Promise.all(
    feeds.map(async (feed) => {
      try {
        const res = await fetch(feed.url, {
          headers: UA,
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) return;
        const text = await res.text();
        if (text.length > 12_000_000) return; // data-light: skip huge feeds
        const data = JSON.parse(text) as {
          features?: Array<{
            geometry?: { coordinates?: unknown };
            properties?: {
              core_details?: {
                road_names?: string[];
                direction?: string;
                description?: string;
              };
              start_date?: string;
              end_date?: string;
              vehicle_impact?: string;
            };
          }>;
        };
        const near: Array<{ dist: number; item: NewsItem }> = [];
        for (const feature of data.features ?? []) {
          const props = feature.properties;
          const start = props?.start_date ? new Date(props.start_date).getTime() : 0;
          const end = props?.end_date ? new Date(props.end_date).getTime() : Infinity;
          if (start > now + 48 * 3600000 || end < now) continue;
          const coords: Array<[number, number]> = [];
          flattenCoords(feature.geometry?.coordinates, coords);
          if (coords.length === 0) continue;
          const dist = Math.min(...coords.map((c) => milesToRoute(route, c[1], c[0])));
          if (dist > 5) continue;
          const road = props?.core_details?.road_names?.[0]?.trim() ?? "Work zone";
          const desc0 = props?.core_details?.description ?? "";
          const dirRaw = props?.core_details?.direction ?? "";
          // Some feeds carry a direction that contradicts their own
          // description ("westbound" vs "I-64 East between..."). Trust the
          // description; drop the derived direction when they conflict.
          const dirWord = dirRaw.replace(/bound$/i, "");
          const dir =
            dirWord && new RegExp(`\\b(east|west|north|south)\\b`, "i").test(desc0) &&
            !new RegExp(`\\b${dirWord}\\b`, "i").test(desc0)
              ? ""
              : dirRaw;
          const impactRaw = (props?.vehicle_impact ?? "").replace(/-/g, " ");
          const impact = impactRaw === "unknown" ? "" : impactRaw;
          const desc = (props?.core_details?.description ?? "").replace(/\s+/g, " ").trim();
          const label = `${road}${dir && dir !== "undefined" ? ` ${dir}` : ""}${impact ? ` · ${impact}` : ""}`;
          near.push({
            dist,
            item: {
              kind: "construction",
              text: desc ? `${label} — ${desc}`.slice(0, 160) : label.slice(0, 160),
              sourceTitle: `${feed.org} (WZDx feed)`,
              sourceUrl: feed.url,
              confidence: "high",
              sources: [
                {
                  title: `${feed.org} (WZDx feed)`,
                  url: feed.url,
                },
              ],
            },
          });
        }
        near.sort((a, b) => a.dist - b.dist);
        items.push(...near.slice(0, 3).map((n) => n.item));
      } catch {
        /* feed down: other sources still count */
      }
    }),
  );
  return { items, orgs: feeds.map((f) => f.org) };
}

// --- DriveBC Open511 (official, British Columbia) ---

async function driveBcItems(route: Route): Promise<NewsItem[]> {
  const lngs = route.shape.map((p) => p[0]);
  const lats = route.shape.map((p) => p[1]);
  const bbox = [
    Math.max(-139, Math.min(...lngs) - 0.3),
    Math.max(48, Math.min(...lats) - 0.3),
    Math.min(-114, Math.max(...lngs) + 0.3),
    Math.min(60, Math.max(...lats) + 0.3),
  ];
  if (bbox[0]! >= bbox[2]! || bbox[1]! >= bbox[3]!) return [];
  const data = await fetchJson<{
    events?: Array<{
      headline?: string;
      description?: string;
      status?: string;
      severity?: string;
      geography?: { coordinates?: unknown };
      roads?: Array<{ name?: string; from?: string; to?: string }>;
    }>;
  }>(
    `https://api.open511.gov.bc.ca/events?format=json&limit=50&bbox=${bbox.map((n) => n.toFixed(3)).join(",")}`,
  );
  const items: NewsItem[] = [];
  for (const e of data?.events ?? []) {
    if (e.status && e.status !== "ACTIVE") continue;
    const coords: Array<[number, number]> = [];
    flattenCoords(e.geography?.coordinates, coords);
    if (coords.length === 0) continue;
    const dist = Math.min(...coords.map((c) => milesToRoute(route, c[1], c[0])));
    if (dist > 10) continue;
    const road = e.roads?.[0]?.name ?? "";
    const headline = (e.headline ?? "Road event").toLowerCase();
    const kind: NewsItem["kind"] = /closed|closure/.test(
      `${headline} ${e.description ?? ""}`.toLowerCase(),
    )
      ? "closure"
      : /construction/.test(headline)
        ? "construction"
        : /accident|incident/.test(headline)
          ? "accident"
          : "hazard";
    items.push({
      kind,
      text: `${road ? `${road}: ` : ""}${(e.description ?? e.headline ?? "").replace(/\s+/g, " ").trim()}`.slice(0, 160),
      sourceTitle: "DriveBC Open511",
      sourceUrl: "https://api.open511.gov.bc.ca/events?format=json",
      confidence: "high",
      sources: [
        { title: "DriveBC Open511", url: "https://api.open511.gov.bc.ca/events?format=json" },
      ],
    });
    if (items.length >= 3) break;
  }
  return items;
}

// --- Web search, three angles, corroborated ---

async function webNewsItems(
  ctx: Ctx,
  route: Route,
  corridor: string,
): Promise<{ items: NewsItem[]; publishers: number }> {
  const queries = [
    `${corridor} accident crash closure today ${route.from.label} ${route.to.label}`,
    `${corridor} construction work zone lane closure road conditions ${route.to.label}`,
    `${corridor} DOT 511 road conditions closures official ${route.from.label} ${route.to.label}`,
  ];
  const byKey = new Map<
    string,
    { title: string; url: string | null; source: string | null; snippet: string | null; published_at: string | null }
  >();
  await Promise.all(
    queries.map(async (q) => {
      try {
        const found = await ctx.tool.web_search(q);
        for (const r of found.content.results.slice(0, 8)) {
          const key = r.url ?? r.title;
          if (!byKey.has(key)) byKey.set(key, r);
        }
      } catch {
        /* one angle down: others still count */
      }
    }),
  );
  const results = [...byKey.values()].slice(0, 16);
  const publishers = new Set(results.map((r) => domainOf(r.url)).filter(Boolean)).size;
  if (results.length === 0) return { items: [], publishers: 0 };
  const schema = z.object({
    items: z
      .array(
        z.object({
          kind: z.enum(["accident", "construction", "hazard", "closure", "other"]),
          text: z.string().max(140),
          sourceIndices: z.array(z.number().int().min(0)).min(1).max(4),
        }),
      )
      .max(6),
  });
  try {
    const out = await ctx.inference.complete(
      [
        `Route: ${route.from.label} to ${route.to.label} via ${corridor}. Today is ${new Date().toISOString().slice(0, 10)}.`,
        "From the search results below, list only current accidents, construction, hazards, or closures on or near this route. Short text: place + what + direction if given. The same event reported by several results is ONE item listing all their indices. Skip old, unrelated, or undated items. Empty list if none clearly apply. Never invent.",
        "",
        ...results.map(
          (r, i) =>
            `[${i}] ${r.title} (${r.source ?? "unknown"}, ${r.published_at ?? "no date"})\n${r.snippet ?? ""}`,
        ),
      ].join("\n"),
      { schema },
    );
    const items = out.items
      .map((item): NewsItem | null => {
        const cited = item.sourceIndices
          .map((i) => results[i])
          .filter((r): r is NonNullable<typeof r> => !!r);
        if (cited.length === 0) return null;
        const domains = new Set(cited.map((r) => domainOf(r.url)).filter(Boolean));
        const official = cited.some((r) => isOfficialUrl(r.url));
        const dated = cited.some((r) => {
          if (!r.published_at) return false;
          const age = Date.now() - new Date(r.published_at).getTime();
          return age >= -86400000 && age <= 3 * 86400000;
        });
        const confidence: NewsItem["confidence"] =
          official || domains.size >= 2 ? "high" : dated ? "medium" : "low";
        const sources = cited.map((r) => ({
          title: r.source ?? domainOf(r.url) ?? "Source",
          url: r.url,
        }));
        return {
          kind: item.kind,
          text: item.text,
          sourceTitle: sources[0]?.title ?? null,
          sourceUrl: sources[0]?.url ?? null,
          confidence,
          sources,
        };
      })
      .filter((i): i is NewsItem => i != null);
    return { items, publishers };
  } catch {
    return { items: [], publishers };
  }
}

async function routeNews(
  ctx: Ctx,
  route: Route,
  weatherLabels: string[] = [],
): Promise<NewsResult> {
  if (route.error || route.shape.length < 2) return { items: [], checked: [] };
  const highwayMiles = new Map<string, number>();
  for (const m of route.maneuvers) {
    for (const h of m.instruction.match(/\b(?:I|US|CA|ON|QC|Hwy|Highway|Autopista)[- ]?\d{1,3}\b/g) ?? []) {
      const key = h.replace(/\s+/g, "-");
      highwayMiles.set(key, (highwayMiles.get(key) ?? 0) + m.miles);
    }
  }
  const highways = [...highwayMiles.entries()]
    .sort((a, b) => {
      const ai = a[0].startsWith("I-") ? 1 : 0;
      const bi = b[0].startsWith("I-") ? 1 : 0;
      return bi - ai || b[1] - a[1];
    })
    .slice(0, 4)
    .map(([h]) => h);
  const corridor =
    highways.length > 0 ? highways.join(" ") : `${route.from.label} to ${route.to.label}`;

  // States/provinces on the route, from weather point labels + endpoints.
  const states = new Set<string>();
  for (const label of [
    ...weatherLabels,
    route.from.resolvedName ?? "",
    route.to.resolvedName ?? "",
  ]) {
    const tail = label.split(",").map((s) => s.trim()).filter(Boolean);
    for (const part of tail.slice(-2)) {
      if (part.length > 2 && !/^\d+$/.test(part) && !/united states|canada|mexico/i.test(part)) {
        states.add(part.toLowerCase());
      }
    }
  }
  const inBc = states.has("british columbia");
  const inUs = route.from.country === "us" || route.to.country === "us";

  const [web, nws, wzdx, bc] = await Promise.all([
    webNewsItems(ctx, route, corridor),
    inUs ? nwsAlertItems(route) : Promise.resolve([] as NewsItem[]),
    wzdxItems(route, states),
    inBc ? driveBcItems(route) : Promise.resolve([] as NewsItem[]),
  ]);

  const checked: string[] = [];
  if (web.publishers > 0) checked.push(`Web · ${web.publishers} publishers`);
  if (inUs) checked.push("NWS alerts");
  for (const org of wzdx.orgs) checked.push(`${org} WZDx`);
  if (inBc) checked.push("DriveBC Open511");

  const items = dedupeNews([...wzdx.items, ...bc, ...nws, ...web.items]).slice(0, 8);
  return { items, checked };
}

async function saveLoad(
  ctx: Ctx,
  input: {
    rawMessage: string;
    decoded: Decoded;
    route: Route | null;
    weather: WeatherPoint[];
    revenue: number | null;
  },
): Promise<number> {
  const db = ctx.db<typeof schema>();
  await db.update(schema.loads).set({ isActive: 0 });
  const [inserted] = await db
    .insert(schema.loads)
    .values({
      rawMessage: input.rawMessage,
      decoded: JSON.stringify(input.decoded),
      route: input.route ? JSON.stringify(input.route) : null,
      weather: JSON.stringify(input.weather),
      weatherAsOf: input.weather.some((w) => !w.error) ? new Date() : null,
      revenue: input.revenue,
      isActive: 1,
    })
    .returning();
  if (!inserted) throw new Error("Save failed.");
  ctx.invalidateQueries();
  return inserted.id;
}


// Chaotic dispatch text fallback: inference does the main extraction, but
// a labeled PU/DEL fragment with a plain "City, ST" must never be lost
// just because the message was messy, abbreviated, or pasted in chunks.
// This only fills fields inference left null; it never overrides it.
const REGION_CODES = new Set([
  "AL","AK","AZ","AR","CA","CO","CT","DE","DC","FL","GA","HI","ID","IL","IN","IA","KS","KY","LA","ME","MD","MA","MI","MN","MS","MO","MT","NE","NV","NH","NJ","NM","NY","NC","ND","OH","OK","OR","PA","RI","SC","SD","TN","TX","UT","VT","VA","WA","WV","WI","WY",
  "AB","BC","MB","NB","NL","NS","NT","NU","ON","PE","QC","SK","YT",
  "AG","BJ","BS","CM","CS","CH","CO","DF","DG","GT","GR","HG","JA","MX","MI","MO","NA","NL","OA","PU","QE","QR","SP","SL","SR","TB","TM","TL","VE","YU","ZA",
]);
function cityStateIn(text: string): string | null {
  const re = /\b([A-Za-z][A-Za-z.'-]*(?: [A-Za-z][A-Za-z.'-]*){0,3}),\s*([A-Za-z]{2})\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const city = (m[1] ?? "").trim();
    const code = (m[2] ?? "").toUpperCase();
    if (REGION_CODES.has(code) && city.length >= 2) {
      // Drop leading label words the regex may have swallowed.
      const cleaned = city.replace(/^(?:pu|pickup|del|delivery|dest|destination|shipper|consignee|receiver|origin|at|in|to|from)\s+/i, "");
      return `${cleaned.replace(/\b\w/g, (c) => c.toUpperCase())}, ${code}`;
    }
  }
  // No-comma form: "Dunn NC", "Kansas City MO" (state code uppercase).
  const re2 = /\b([A-Z][A-Za-z.'-]*(?: [A-Z][A-Za-z.'-]*){0,3}) ([A-Z]{2})\b/g;
  while ((m = re2.exec(text)) !== null) {
    const city = (m[1] ?? "").trim();
    const code = (m[2] ?? "").toUpperCase();
    if (REGION_CODES.has(code) && city.length >= 2 && !/^(PU|DEL)$/.test(city)) {
      const cleaned = city.replace(/^(?:PU|PICKUP|DEL|DELIVERY|DEST|DESTINATION|SHIPPER|CONSIGNEE|RECEIVER|ORIGIN)\s+/i, "");
      return `${cleaned}, ${code}`;
    }
  }
  return null;
}
function labeledSegment(message: string, labels: string[]): string | null {
  const pattern = new RegExp(
    `(?:^|[\\n;|]|\\s)(?:${labels.join("|")})\\b\\s*[:\\-]?\\s*([^\\n;|]{0,180})`,
    "i",
  );
  const m = message.match(pattern);
  const seg = m?.[1]?.trim();
  if (!seg) return null;
  // One-line messages: cut the segment at the next label.
  return seg.split(/\b(?:PU|PICKUP|DEL|DELIVERY|DEST|DESTINATION|CONSIGNEE|RECEIVER)\b/i)[0]?.trim() || seg;
}
function fillMissingPlaces(message: string, decoded: Decoded): Decoded {
  const out = { ...decoded };
  if (!out.pickupPlace) {
    const seg = labeledSegment(message, ["PU", "PICKUP", "PICK UP", "ORIGIN", "SHIPPER", "SHIP FROM", "LOAD AT"]);
    if (seg) out.pickupPlace = cityStateIn(seg);
  }
  if (!out.deliveryPlace) {
    const seg = labeledSegment(message, ["DEL", "DELIVERY", "DEST", "DESTINATION", "CONSIGNEE", "RECEIVER", "DELIVER TO", "DROP"]);
    if (seg) out.deliveryPlace = cityStateIn(seg);
  }
  // Two plain City, ST mentions in order, and nothing labeled: first is
  // the pickup, last is the delivery. Only when both are missing, so a
  // stray chatter city cannot invent one end of the route.
  if (!out.pickupPlace && !out.deliveryPlace) {
    const found: string[] = [];
    const re = /\b([A-Za-z][A-Za-z.'-]*(?: [A-Za-z][A-Za-z.'-]*){0,3}),\s*([A-Za-z]{2})\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(message)) !== null) {
      const code = (m[2] ?? "").toUpperCase();
      if (REGION_CODES.has(code)) {
        const place = cityStateIn(m[0]);
        if (place && !found.includes(place)) found.push(place);
      }
    }
    if (found.length >= 2) {
      out.pickupPlace = found[0] ?? null;
      out.deliveryPlace = found[found.length - 1] ?? null;
    }
  }
  if (out.revenue == null) {
    const rev = message.match(/(?:revenue|est(?:imated)?\s*pay|total\s*pay|linehaul|pay)\D{0,24}\$?\s*([0-9][0-9,]{2,}(?:\.\d{2})?)/i);
    if (rev?.[1]) {
      const n = Number(rev[1].replace(/,/g, ""));
      if (Number.isFinite(n) && n > 0 && n <= 1000000) out.revenue = n;
    }
  }
  return out;
}

// ---------- actions ----------

export const Actions = {
  getState: defineAction({
    description: "Returns saved loads (newest first) and the truck/ELD settings.",
    request: z.object({}),
    response: stateResponse,
    async handler(ctx) {
      return getState(ctx);
    },
  }),

  decodeMessage: defineAction({
    description:
      "Preplans a pasted carrier dispatch message: pickup, delivery, times, revenue, truck route with backup, and official arrival weather.",
    request: z.object({ message: z.string().trim().min(1).max(30000) }),
    response: stateResponse,
    async handler(ctx, args) {
      const settings = await getSettings(ctx);
      const extracted = await ctx.inference.complete(
        [
          "Extract the load details from this carrier dispatch text for a truck driver.",
          "The text may be chaotic: multiple pasted fragments (often separated by ---), out of order, duplicated, abbreviated, ALL CAPS, missing punctuation, mixed with chatter, updates, and corrections. Combine the fragments into ONE load. When fragments conflict, the latest correction wins. Ignore greetings, fuel stops, the driver's current location, and any previous load unless clearly labeled as this load's pickup or delivery.",
          "Abbreviations: PU = pickup, DEL = delivery, ORIG = origin, DEST = destination, SHIP = shipper, CONS = consignee/receiver, LD = loaded miles, DH/MT = deadhead/empty miles, APPT = appointment, FCFS = first come first served, TRLR = trailer, TEMP = reefer set point, REF/PO = reference numbers (notes unless they are the load id).",
          "Facility pattern example: 'FOOD LION DC4 DUNN NC 12/15 1500' means deliveryName 'Food Lion DC4', deliveryPlace 'Dunn, NC', deliveryTime '12/15 1500'. A facility or DC/store number is a name, never a city.",
          "pickupPlace and deliveryPlace must be a mappable place in the USA, Canada, or Mexico only: street address with city/state if given, otherwise \"City, ST\" (state/province code). If a place is in any other country, use null for it. Include the facility name in pickupName/deliveryName, not in the place.",
          "pickupTime/deliveryTime: copy the appointment date and time exactly as written, including any time zone or window (e.g. \"12/15 1500\", \"Dec 17 8:00 AM CT\", \"12/15 0600-1200 FCFS\").",
          "revenue: estimated revenue / total pay in USD as a number only if a total is stated. A per-mile rate alone is not revenue; put it in notes and leave revenue null. loadedMiles/deadheadMiles as numbers if stated (do not split a total into loaded/deadhead unless stated). weightLbs as a number if stated.",
          "temperature: reefer set point as written. notes: anything important that fits nowhere else (seal, lumper, dock/gate directions, contact, reference numbers), kept short.",
          "Use null for anything not in the text. Never guess a city, price, or time.",
          "",
          "MESSAGE:",
          args.message,
        ].join("\n"),
        { schema: decodedSchema, timeout_secs: 120 },
      );
      // Inference output is untrusted: trim/cap strings, drop impossible
      // numbers, then let the labeled-fragment fallback fill any place
      // or total pay the messy text still clearly states.
      const clean = (v: string | null, max = 300) => {
        const t = v?.trim().slice(0, max);
        return t ? t : null;
      };
      const sane = (v: number | null, max: number) =>
        v != null && Number.isFinite(v) && v >= 0 && v <= max ? v : null;
      const decoded = fillMissingPlaces(args.message, {
        ...extracted,
        loadId: clean(extracted.loadId, 80),
        pickupName: clean(extracted.pickupName),
        pickupPlace: clean(extracted.pickupPlace, 200),
        pickupTime: clean(extracted.pickupTime, 120),
        deliveryName: clean(extracted.deliveryName),
        deliveryPlace: clean(extracted.deliveryPlace, 200),
        deliveryTime: clean(extracted.deliveryTime, 120),
        commodity: clean(extracted.commodity),
        trailer: clean(extracted.trailer, 120),
        temperature: clean(extracted.temperature, 80),
        notes: clean(extracted.notes, 1000),
        revenue: sane(extracted.revenue, 1000000),
        loadedMiles: sane(extracted.loadedMiles, 10000),
        deadheadMiles: sane(extracted.deadheadMiles, 10000),
        weightLbs: sane(extracted.weightLbs, 200000),
        accepted: false,
      });
      let route: Route | null = null;
      let weather: WeatherPoint[] = [];
      if (decoded.pickupPlace && decoded.deliveryPlace) {
        route = await computeRoute(decoded.pickupPlace, decoded.deliveryPlace, settings);
        weather = await weatherAlongRoute(route, settings);
      }
      await saveLoad(ctx, {
        rawMessage: args.message,
        decoded,
        route,
        weather,
        revenue: decoded.revenue,
      });
      return getState(ctx);
    },
  }),

  planRoute: defineAction({
    description:
      "Truck-routes a manually entered from/to pair and fetches weather along the route.",
    request: z.object({
      from: z.string().trim().min(1).max(200),
      to: z.string().trim().min(1).max(200),
      revenue: z.number().min(0).max(1000000).nullable().default(null),
    }),
    response: stateResponse,
    async handler(ctx, args) {
      const settings = await getSettings(ctx);
      const route = await computeRoute(args.from, args.to, settings);
      const weather = await weatherAlongRoute(route, settings);
      const decoded: Decoded = {
        ...EMPTY_DECODED,
        pickupPlace: args.from,
        deliveryPlace: args.to,
        revenue: args.revenue,
      };
      await saveLoad(ctx, {
        rawMessage: "",
        decoded,
        route,
        weather,
        revenue: args.revenue,
      });
      return getState(ctx);
    },
  }),

  updateLoad: defineAction({
    description:
      "Corrects a saved load's pickup/delivery/revenue and re-routes it with fresh weather.",
    request: z.object({
      id: z.number().int().positive(),
      pickupPlace: z.string().trim().min(1).max(200),
      deliveryPlace: z.string().trim().min(1).max(200),
      revenue: z.number().min(0).max(1000000).nullable(),
    }),
    response: stateResponse,
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.loads).where(eq(schema.loads.id, args.id)).limit(1);
      const row = rows[0];
      if (!row) throw new Error("Load gone.");
      const decoded: Decoded = {
        ...EMPTY_DECODED,
        ...parseJson<Partial<Decoded>>(row.decoded, {}),
        pickupPlace: args.pickupPlace,
        deliveryPlace: args.deliveryPlace,
        revenue: args.revenue,
      };
      const settings = await getSettings(ctx);
      const route = await computeRoute(args.pickupPlace, args.deliveryPlace, settings);
      const weather = await weatherAlongRoute(route, settings);
      await db.update(schema.loads).set({ isActive: 0 });
      await db
        .update(schema.loads)
        .set({
          decoded: JSON.stringify(decoded),
          route: JSON.stringify(route),
          weather: JSON.stringify(weather),
          weatherAsOf: weather.some((w) => !w.error) ? new Date() : null,
          stops: null, stopsAsOf: null, news: null, newsAsOf: null,
          revenue: args.revenue,
          isActive: 1,
          deletedAt: null,
        })
        .where(eq(schema.loads.id, args.id));
      ctx.invalidateQueries();
      return getState(ctx);
    },
  }),

  refreshWeather: defineAction({
    description: "Refetches current weather along a saved load's route.",
    request: z.object({ id: z.number().int().positive() }),
    response: stateResponse,
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.loads).where(eq(schema.loads.id, args.id)).limit(1);
      const row = rows[0];
      if (!row) throw new Error("Load gone.");
      const route = parseJson<Route | null>(row.route, null);
      if (!route || route.error) throw new Error("No route yet.");
      const settings = await getSettings(ctx);
      const weather = await weatherAlongRoute(route, settings);
      const freshOk = weather.some((w) => !w.error);
      const hadGood = parseJson<Array<{ error?: string | null }>>(row.weather, []).some(
        (w) => !w.error,
      );
      // A total weather outage must not wipe the last good forecast.
      if (freshOk || !hadGood) {
        await db
          .update(schema.loads)
          .set({
            weather: JSON.stringify(weather),
            weatherAsOf: freshOk ? new Date() : row.weatherAsOf,
          })
          .where(eq(schema.loads.id, args.id));
      }
      ctx.invalidateQueries();
      return getState(ctx);
    },
  }),

  swapRoute: defineAction({
    description: "Swaps the main truck route with its backup alternate and refreshes weather.",
    request: z.object({ id: z.number().int().positive() }),
    response: stateResponse,
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.loads).where(eq(schema.loads.id, args.id)).limit(1);
      const row = rows[0];
      if (!row) throw new Error("Load gone.");
      const route = parseJson<Route | null>(row.route, null);
      if (!route || route.error || !route.backup) throw new Error("No backup route.");
      const settings = await getSettings(ctx);
      const swapped: Route = {
        ...route,
        miles: route.backup.miles,
        driveMinutes: route.backup.driveMinutes,
        hasToll: route.backup.hasToll,
        hasHighway: route.backup.hasHighway,
        shape: route.backup.shape,
        maneuvers: route.backup.maneuvers,
        backup: {
          miles: route.miles,
          driveMinutes: route.driveMinutes,
          hasToll: route.hasToll,
          hasHighway: route.hasHighway,
          shape: route.shape,
          maneuvers: route.maneuvers,
        },
      };
      const weather = await weatherAlongRoute(swapped, settings);
      await db
        .update(schema.loads)
        .set({
          route: JSON.stringify(swapped),
          weather: JSON.stringify(weather),
          weatherAsOf: weather.some((w) => !w.error) ? new Date() : row.weatherAsOf,
          stops: null, stopsAsOf: null, news: null, newsAsOf: null,
        })
        .where(eq(schema.loads.id, args.id));
      ctx.invalidateQueries();
      return getState(ctx);
    },
  }),

  refreshStops: defineAction({
    description:
      "Finds truck parking (with backups), fuel stops, and weigh stations along a load's route, plus the EIA US diesel average.",
    request: z.object({ id: z.number().int().positive() }),
    response: stateResponse,
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.loads).where(eq(schema.loads.id, args.id)).limit(1);
      const row = rows[0];
      if (!row) throw new Error("Load gone.");
      const route = parseJson<Route | null>(row.route, null);
      if (!route || route.error) throw new Error("No route yet.");
      // Parking must not wait on a slow diesel page: 5s race, cache fills later.
      const [areas, diesel] = await Promise.all([
        routeStops(route),
        Promise.race([
          eiaDiesel(),
          new Promise<null>((r) => setTimeout(() => r(null), 5000)),
        ]),
      ]);
      await db
        .update(schema.loads)
        .set({
          stops: JSON.stringify({ areas, diesel }),
          stopsAsOf: new Date(),
        })
        .where(eq(schema.loads.id, args.id));
      ctx.invalidateQueries();
      return getState(ctx);
    },
  }),

  refreshNews: defineAction({
    description:
      "Searches current accidents, construction, hazards, and closures on a load's route and summarizes them short, with sources.",
    request: z.object({ id: z.number().int().positive() }),
    response: stateResponse,
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.loads).where(eq(schema.loads.id, args.id)).limit(1);
      const row = rows[0];
      if (!row) throw new Error("Load gone.");
      const route = parseJson<Route | null>(row.route, null);
      if (!route || route.error) throw new Error("No route yet.");
      const weatherLabels = parseJson<Array<{ label?: string }>>(row.weather, []).map(
        (w) => w.label ?? "",
      );
      const news = await routeNews(ctx, route, weatherLabels);
      await db
        .update(schema.loads)
        .set({ news: JSON.stringify(news), newsAsOf: new Date() })
        .where(eq(schema.loads.id, args.id));
      ctx.invalidateQueries();
      return getState(ctx);
    },
  }),

  setActiveLoad: defineAction({
    description: "Makes a saved load the active one shown on the map.",
    request: z.object({ id: z.number().int().positive() }),
    response: stateResponse,
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.update(schema.loads).set({ isActive: 0 });
      await db.update(schema.loads).set({ isActive: 1 }).where(eq(schema.loads.id, args.id));
      ctx.invalidateQueries();
      return getState(ctx);
    },
  }),

  acceptLoad: defineAction({
    description: "Accepts and saves a load.",
    request: z.object({ id: z.number().int().positive() }),
    response: stateResponse,
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.loads).where(eq(schema.loads.id, args.id)).limit(1);
      const row = rows[0];
      if (row) {
        const decoded = { ...EMPTY_DECODED, ...parseJson<Partial<Decoded>>(row.decoded, {}), accepted: true };
        await db.update(schema.loads).set({ decoded: JSON.stringify(decoded) }).where(eq(schema.loads.id, args.id));
      }
      ctx.invalidateQueries();
      return getState(ctx);
    },
  }),

  deleteLoad: defineAction({
    description: "Moves a saved load to trash, where it can be restored.",
    request: z.object({ id: z.number().int().positive() }),
    response: stateResponse,
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.loads).where(eq(schema.loads.id, args.id)).limit(1);
      const row = rows[0];
      await db
        .update(schema.loads)
        .set({ deletedAt: new Date(), isActive: 0 })
        .where(eq(schema.loads.id, args.id));
      if (row?.isActive === 1) {
        // promote the newest remaining load so the map is never orphaned
        const rest = await db.select().from(schema.loads).orderBy(desc(schema.loads.id)).limit(100);
        const nextActive = rest.find((r) => !r.deletedAt && r.id !== args.id);
        if (nextActive) {
          await db.update(schema.loads).set({ isActive: 1 }).where(eq(schema.loads.id, nextActive.id));
        }
      }
      ctx.invalidateQueries();
      return getState(ctx);
    },
  }),

  restoreLoad: defineAction({
    description: "Restores a trashed load and puts it back on the map.",
    request: z.object({ id: z.number().int().positive() }),
    response: stateResponse,
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.update(schema.loads).set({ isActive: 0 });
      await db
        .update(schema.loads)
        .set({ deletedAt: null, isActive: 1 })
        .where(eq(schema.loads.id, args.id));
      ctx.invalidateQueries();
      return getState(ctx);
    },
  }),

  purgeLoad: defineAction({
    description: "Permanently deletes a load that is already in trash.",
    request: z.object({ id: z.number().int().positive() }),
    response: stateResponse,
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.loads).where(eq(schema.loads.id, args.id)).limit(1);
      if (!rows[0]?.deletedAt) throw new Error("Trash first.");
      await db.delete(schema.loads).where(eq(schema.loads.id, args.id));
      ctx.invalidateQueries();
      return getState(ctx);
    },
  }),

  importBackup: defineAction({
    description:
      "Restores loads, trash, and settings from a Preplan backup file saved on the driver's phone or in Drive, replacing current data.",
    request: z.object({
      // Partial so a backup from an older app version still restores;
      // missing fields fall back to defaults below.
      settings: settingsSchema.partial(),
      loads: z.array(backupLoadSchema).max(100),
      trashed: z.array(backupLoadSchema).max(100),
    }),
    response: stateResponse,
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const all = [
        ...args.loads.map((l) => ({ ...l, trashed: false })),
        ...args.trashed.map((l) => ({ ...l, trashed: true })),
      ].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      // Exactly one active load: the newest flagged one, else the newest.
      let activeIdx = -1;
      all.forEach((l, i) => {
        if (!l.trashed && l.isActive) activeIdx = i;
      });
      if (activeIdx < 0) {
        all.forEach((l, i) => {
          if (!l.trashed) activeIdx = i;
        });
      }
      const asDate = (iso: string | null): Date | null => {
        if (!iso) return null;
        const d = new Date(iso);
        return Number.isNaN(d.getTime()) ? null : d;
      };
      const restoredSettings: Settings = { ...DEFAULT_SETTINGS, ...args.settings };
      const statements: BatchItem<"sqlite">[] = [
        db.delete(schema.loads),
      ];
      if (all.length > 0) {
        statements.push(db.insert(schema.loads).values(
          all.map((l, i) => ({
            rawMessage: l.rawMessage.slice(0, 30000),
            decoded: JSON.stringify(l.decoded),
            route: l.route ? JSON.stringify(l.route) : null,
            weather: JSON.stringify(l.weather),
            weatherAsOf: asDate(l.weatherAsOf),
            stops: JSON.stringify({ areas: l.stops, diesel: l.diesel }),
            stopsAsOf: asDate(l.stopsAsOf),
            news: JSON.stringify({ items: l.news, checked: l.newsChecked }),
            newsAsOf: asDate(l.newsAsOf),
            revenue: l.revenue,
            isActive: i === activeIdx ? 1 : 0,
            deletedAt: l.trashed ? new Date() : null,
            createdAt: asDate(l.createdAt) ?? new Date(),
          })),
        ));
      }
      statements.push(
        db
          .insert(schema.settings)
          .values({ id: 1, data: JSON.stringify(restoredSettings) })
          .onConflictDoUpdate({
            target: schema.settings.id,
            set: { data: JSON.stringify(restoredSettings) },
          }),
      );
      // Atomic: a failed restore must never leave current data deleted.
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      ctx.invalidateQueries();
      return getState(ctx);
    },
  }),

  saveSettings: defineAction({
    description:
      "Saves truck dimensions, ELD limits, and the fallback rate per mile used for revenue estimates.",
    request: settingsSchema,
    response: stateResponse,
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const prev = await getSettings(ctx);
      await db
        .insert(schema.settings)
        .values({ id: 1, data: JSON.stringify(args) })
        .onConflictDoUpdate({ target: schema.settings.id, set: { data: JSON.stringify(args) } });
      // Re-route only when something the route or arrival-weather timing
      // actually depends on changed (truck size/weight/hazmat, ELD
      // limits/hours left). A map-view, units, alerts, or pay-only save
      // must not re-route the load or wipe its stops/news.
      const routeRelevant = [
        "heightFt", "widthFt", "lengthFt", "weightLbs", "hazmat", "truckType",
        "driveLimitHrs", "shiftLimitHrs", "breakAfterHrs",
        "driveLeftHrs", "shiftLeftHrs", "sinceBreakHrs",
      ] as const;
      if (!routeRelevant.some((k) => prev[k] !== args[k])) {
        ctx.invalidateQueries();
        return getState(ctx);
      }
      // rerouteActive: new dimensions/hazmat must apply to the load on the map
      const rows = await db.select().from(schema.loads).orderBy(desc(schema.loads.id)).limit(100);
      const activeRow = rows.find((r) => !r.deletedAt && r.isActive === 1) ?? rows.find((r) => !r.deletedAt);
      if (activeRow) {
        const decoded = { ...EMPTY_DECODED, ...parseJson<Partial<Decoded>>(activeRow.decoded, {}) };
        if (decoded.pickupPlace && decoded.deliveryPlace) {
          const route = await computeRoute(decoded.pickupPlace, decoded.deliveryPlace, args);
          const oldRoute = parseJson<Route | null>(activeRow.route, null);
          // Settings are already saved; a routing outage here must not
          // destroy the working route on the map.
          if (!route.error || !oldRoute || oldRoute.error) {
            const weather = await weatherAlongRoute(route, args);
            const freshOk = weather.some((w) => !w.error);
            const hadGood = parseJson<Array<{ error?: string | null }>>(
              activeRow.weather,
              [],
            ).some((w) => !w.error);
            await db
              .update(schema.loads)
              .set({
                route: JSON.stringify(route),
                ...(freshOk || !hadGood
                  ? {
                      weather: JSON.stringify(weather),
                      weatherAsOf: freshOk ? new Date() : activeRow.weatherAsOf,
                    }
                  : {}),
                stops: null, stopsAsOf: null, news: null, newsAsOf: null,
              })
              .where(eq(schema.loads.id, activeRow.id));
          }
        }
      }
      ctx.invalidateQueries();
      return getState(ctx);
    },
  }),
} satisfies ActionsModule;

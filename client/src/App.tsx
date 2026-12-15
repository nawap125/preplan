import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MapViewer, type MapViewerPlace } from "@hatch/space-sdk/map";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import tzLookup from "@photostructure/tz-lookup";
import SunCalc from "suncalc";
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();

type State = ApiResponse<typeof api, "getState">;
type Load = State["loads"][number];
type Settings = State["settings"];

// ---------- your data: phone copy + backup file (Drive optional) ----------
// Loads/settings save in the app; a copy also stays on this phone
// (localStorage) so it opens with no signal. A backup is one file the
// driver saves where they choose — Files on the phone, Drive, email.
// The app never connects to Drive or any cloud account.

const PHONE_COPY_KEY = "preplan-state";
const PHONE_COPY_META_KEY = "preplan-state-meta";

type BackupPayload = {
  settings: Settings;
  loads: Array<Omit<Load, "id">>;
  trashed: Array<Omit<Load, "id">>;
};

/** Fill fields an older phone copy may lack so it can never crash the UI. */
function normalizeState(raw: unknown): State | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Partial<State>;
  if (!Array.isArray(r.loads) || !r.settings || typeof r.settings !== "object") {
    return undefined;
  }
  const fixLoad = (l: Load): Load => ({
    ...l,
    weather: Array.isArray(l.weather) ? l.weather : [],
    stops: Array.isArray(l.stops) ? l.stops : [],
    news: Array.isArray(l.news) ? l.news : [],
    newsChecked: Array.isArray(l.newsChecked) ? l.newsChecked : [],
    diesel: l.diesel ?? null,
    route: l.route
      ? { ...l.route, backup: l.route.backup ?? null, crossCheck: l.route.crossCheck ?? null }
      : null,
    decoded: { ...l.decoded, accepted: l.decoded?.accepted ?? false },
  });
  return {
    loads: r.loads.map(fixLoad),
    trashed: Array.isArray(r.trashed) ? r.trashed.map(fixLoad) : [],
    settings: r.settings,
  };
}

function readPhoneCopy(): State | undefined {
  try {
    const raw = localStorage.getItem(PHONE_COPY_KEY);
    return raw ? normalizeState(JSON.parse(raw)) : undefined;
  } catch {
    return undefined;
  }
}

function savePhoneCopy(data: State): boolean {
  const write = (text: string) => {
    localStorage.setItem(PHONE_COPY_KEY, text);
    localStorage.setItem(
      PHONE_COPY_META_KEY,
      JSON.stringify({ savedAt: new Date().toISOString(), bytes: text.length }),
    );
  };
  try {
    const text = JSON.stringify(data);
    // Same data (e.g. the copy we just opened from): don't rewrite it or
    // bump the "saved" time — that time must mean when fresh data landed.
    if (localStorage.getItem(PHONE_COPY_KEY) === text) return true;
    write(text);
    return true;
  } catch {
    // Storage full: keep a trimmed copy (trash routes are the bulk) rather
    // than leaving a stale copy that opens with old loads.
    try {
      const trimmed: State = {
        ...data,
        trashed: data.trashed.map((l) => ({ ...l, route: null, weather: [], stops: [], news: [] })),
      };
      write(JSON.stringify(trimmed));
      return true;
    } catch {
      return false; // blocked entirely
    }
  }
}

/** Only http(s) links render; a source-supplied URL can never be script. */
function safeHref(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

function readPhoneCopyMeta(): { savedAt: string | null; bytes: number } | null {
  try {
    const raw = localStorage.getItem(PHONE_COPY_KEY);
    if (!raw) return null;
    const meta = JSON.parse(localStorage.getItem(PHONE_COPY_META_KEY) ?? "null") as
      | { savedAt?: string; bytes?: number }
      | null;
    return { savedAt: meta?.savedAt ?? null, bytes: meta?.bytes ?? raw.length };
  } catch {
    return null;
  }
}


// ---------- intake draft: never deleted on exit ----------
// The paste/manual draft lives in localStorage on this phone, saved on
// every keystroke and paste. Leaving the app, closing the panel, or a
// dead battery cannot delete it. It clears only when a load is saved
// from it or the driver taps Clear draft. Saved loads themselves live
// in the app database plus the phone copy above.

const DRAFT_KEY = "preplan-intake-draft";

interface IntakeDraft {
  mode: "paste" | "manual";
  message: string;
  from: string;
  to: string;
  revenue: string;
}

const EMPTY_DRAFT: IntakeDraft = { mode: "paste", message: "", from: "", to: "", revenue: "" };

function readDraft(): IntakeDraft {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return EMPTY_DRAFT;
    const d = JSON.parse(raw) as Partial<IntakeDraft>;
    return {
      mode: d.mode === "manual" ? "manual" : "paste",
      message: typeof d.message === "string" ? d.message.slice(0, 30000) : "",
      from: typeof d.from === "string" ? d.from.slice(0, 200) : "",
      to: typeof d.to === "string" ? d.to.slice(0, 200) : "",
      revenue: typeof d.revenue === "string" ? d.revenue.slice(0, 40) : "",
    };
  } catch {
    return EMPTY_DRAFT;
  }
}

function saveDraft(draft: IntakeDraft): void {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // Storage full/blocked: the in-memory draft still works this session.
  }
}

function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// ---------- formatting ----------

const money = (n: number) =>
  !Number.isFinite(n)
    ? "—"
    : n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: n % 1 ? 2 : 0 });

/** "$2,450" / "2450.50" -> 2450.5 ; blank -> null ; junk -> NaN (caller errors). */
function parseMoney(raw: string): number | null {
  const cleaned = raw.replace(/[$,\s]/g, "");
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) && n >= 0 ? n : NaN;
}

function fmtDur(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes < 0) return "—";
  const total = Math.round(minutes);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m}m`;
  return m ? `${h}h ${m}m` : `${h}h`;
}

function fmtClock(d: Date): string {
  return d.toLocaleString("en-US", {
    weekday: "short",
    month: "short", day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
}

// ---------- destination time + sun, bundled for offline ----------
// tz-lookup and SunCalc run on the phone: no signal, no account, and the
// destination coordinates are not sent anywhere for these two answers.
// An official zone from the weather source (NWS for the USA, CONAGUA's
// offset for Mexico) still wins when present, because tz-lookup trades
// some border accuracy for its small bundled dataset. Canada and any
// load whose weather has not loaded use the bundled lookup.

function validTimeZone(zone: string | null | undefined): string | null {
  if (!zone) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return null;
  }
}

function offlineTimeZone(lat: number | null, lng: number | null): string | null {
  if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    return null;
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  try {
    return validTimeZone(tzLookup(lat, lng));
  } catch {
    return null;
  }
}

function destinationTimeZone(load: Load): string | null {
  const lastWeather = load.weather[load.weather.length - 1];
  return (
    validTimeZone(lastWeather?.timeZone) ??
    offlineTimeZone(load.route?.to.lat ?? null, load.route?.to.lng ?? null) ??
    offlineTimeZone(lastWeather?.lat ?? null, lastWeather?.lng ?? null)
  );
}

function fmtZonedDateTime(d: Date, timeZone: string): string {
  return d.toLocaleString("en-US", {
    weekday: "short", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit", timeZone, timeZoneName: "short",
  });
}

function fmtZonedTime(d: Date, timeZone: string): string {
  return d.toLocaleTimeString("en-US", {
    hour: "numeric", minute: "2-digit", timeZone, timeZoneName: "short",
  });
}

interface DestinationSun {
  dawn: Date | null; // first light (civil dawn)
  sunrise: Date | null;
  sunset: Date | null;
  dusk: Date | null; // last light (civil dusk)
  daylightMinutes: number | null;
}

/** Sun times for the destination's arrival day, calculated on-phone. */
function destinationSun(load: Load, arrival: Date): DestinationSun | null {
  const lastWeather = load.weather[load.weather.length - 1];
  const lat = load.route?.to.lat ?? lastWeather?.lat ?? null;
  const lng = load.route?.to.lng ?? lastWeather?.lng ?? null;
  if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    return null;
  }
  try {
    const times = SunCalc.getTimes(arrival, lat, lng);
    const valid = (d: Date) => (Number.isNaN(d.getTime()) ? null : d);
    const sunrise = valid(times.sunrise);
    const sunset = valid(times.sunset);
    return {
      dawn: valid(times.dawn),
      sunrise,
      sunset,
      dusk: valid(times.dusk),
      daylightMinutes:
        sunrise && sunset && sunset > sunrise
          ? Math.round((sunset.getTime() - sunrise.getTime()) / 60000)
          : null,
    };
  } catch {
    return null;
  }
}

// ETA includes required breaks/resets (same plan as Hours), shown in
// destination local time. If neither an official zone nor destination
// coordinates are available, the ETA is labeled as your time instead of
// guessing.
function etaInfo(load: Load, settings: Settings): { text: string; label: string } | null {
  const route = load.route;
  if (!route || route.error) return null;
  const plan = planEld(
    route.driveMinutes,
    route.miles,
    Math.min(settings.driveLimitHrs, Math.max(0, settings.driveLeftHrs)),
    Math.min(settings.shiftLimitHrs, Math.max(0, settings.shiftLeftHrs)),
    Math.min(settings.breakAfterHrs, Math.max(0, settings.sinceBreakHrs)),
    Math.min(settings.cycleLimitHrs, Math.max(0, settings.cycleLeftHrs)),
    settings,
  );
  const at = new Date(Date.now() + plan.totalMinutes * 60000);
  const tz = destinationTimeZone(load);
  if (tz) return { text: fmtZonedDateTime(at, tz), label: "destination time" };
  return { text: fmtClock(at), label: "your time" };
}

function fmtDist(miles: number, units: Settings["units"]): string {
  return units === "km"
    ? `${Math.round(miles * 1.60934).toLocaleString()} km`
    : `${Math.round(miles).toLocaleString()} mi`;
}
function fmtTemp(f: number, unit: Settings["tempUnit"]): string {
  return unit === "C" ? `${Math.round(((f - 32) * 5) / 9)}°C` : `${Math.round(f)}°F`;
}
function isStale(iso: string | null, mins: number): boolean {
  return !!iso && Date.now() - new Date(iso).getTime() > mins * 60000;
}
function fmtUpdated(iso: string | null): string {
  if (!iso) return "";
  return `Updated ${new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
}

function mapsSearchUrl(query: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

function directionsUrl(from: string, to: string): string {
  return `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(from)}&destination=${encodeURIComponent(to)}&travelmode=driving`;
}


/** The numbers the verdict is built on, shared by the sheet header and detail. */
function loadMath(load: Load, settings: Settings) {
  const route = load.route && !load.route.error ? load.route : null;
  const estRevenue =
    load.revenue == null && route && settings.ratePerMile > 0
      ? settings.ratePerMile * route.miles
      : null;
  const shownRevenue = load.revenue ?? estRevenue;
  const totalMiles = route ? route.miles + (load.decoded.deadheadMiles ?? 0) : 0;
  const perMile = shownRevenue != null && totalMiles > 0 ? shownRevenue / totalMiles : null;
  const verdict =
    perMile == null || settings.targetRatePerMile <= 0
      ? null
      : perMile >= settings.targetRatePerMile
        ? ("Worth it" as const)
        : perMile >= settings.targetRatePerMile * 0.9
          ? ("Marginal" as const)
          : ("Pass" as const);
  return { route, estRevenue, shownRevenue, totalMiles, perMile, verdict };
}

// ---------- ELD planning ----------

interface EldSegment {
  kind: "drive" | "break" | "reset" | "restart";
  startMin: number;
  minutes: number;
  milesAtStart: number;
  milesAtEnd: number;
  note: string;
}

interface EldPlan {
  segments: EldSegment[];
  totalMinutes: number;
  stops: Array<{ kind: "break" | "reset" | "restart"; atMinute: number; miles: number; minutes: number }>;
}

function planEld(
  driveMinutes: number,
  routeMiles: number,
  driveLeftHrs: number,
  shiftLeftHrs: number,
  drivenSinceBreakHrs: number,
  cycleLeftHrs: number,
  settings: Settings,
): EldPlan {
  const segments: EldSegment[] = [];
  const stops: EldPlan["stops"] = [];
  let driven = 0;
  let wall = 0;
  let driveLeft = driveLeftHrs * 60;
  let shiftLeft = shiftLeftHrs * 60;
  let sinceBreak = drivenSinceBreakHrs * 60;
  let cycleLeft = cycleLeftHrs * 60;
  const breakAfter = settings.breakAfterHrs * 60;
  let guard = 0;

  const milesAt = (drivenMin: number) =>
    driveMinutes > 0 ? Math.round((drivenMin / driveMinutes) * routeMiles) : 0;

  while (driven < driveMinutes && guard++ < 100) {
    const untilBreak = breakAfter - sinceBreak;
    const chunk = Math.min(driveMinutes - driven, driveLeft, shiftLeft, cycleLeft, Math.max(untilBreak, 0));
    if (chunk > 0) {
      segments.push({
        kind: "drive",
        startMin: wall,
        minutes: chunk,
        milesAtStart: milesAt(driven),
        milesAtEnd: milesAt(driven + chunk),
        note: `Drive ${fmtDur(chunk)}`,
      });
      driven += chunk;
      wall += chunk;
      driveLeft -= chunk;
      shiftLeft -= chunk;
      cycleLeft -= chunk;
      sinceBreak += chunk;
      if (driven >= driveMinutes) break;
    }
    if (cycleLeft <= 0) {
      // 70h/8-day cycle used up: 34h restart (FMCSA).
      segments.push({
        kind: "restart",
        startMin: wall,
        minutes: 2040,
        milesAtStart: milesAt(driven),
        milesAtEnd: milesAt(driven),
        note: "Restart 34h",
      });
      stops.push({ kind: "restart", atMinute: wall, miles: milesAt(driven), minutes: 2040 });
      wall += 2040;
      driveLeft = settings.driveLimitHrs * 60;
      shiftLeft = settings.shiftLimitHrs * 60;
      cycleLeft = settings.cycleLimitHrs * 60;
      sinceBreak = 0;
    } else if (driveLeft <= 0 || shiftLeft <= 0 || (untilBreak <= 0 && shiftLeft <= 30)) {
      segments.push({
        kind: "reset",
        startMin: wall,
        minutes: 600,
        milesAtStart: milesAt(driven),
        milesAtEnd: milesAt(driven),
        note: "Reset 10h",
      });
      stops.push({ kind: "reset", atMinute: wall, miles: milesAt(driven), minutes: 600 });
      wall += 600;
      driveLeft = settings.driveLimitHrs * 60;
      shiftLeft = settings.shiftLimitHrs * 60;
      sinceBreak = 0;
    } else {
      segments.push({
        kind: "break",
        startMin: wall,
        minutes: 30,
        milesAtStart: milesAt(driven),
        milesAtEnd: milesAt(driven),
        note: "Break 30m",
      });
      stops.push({ kind: "break", atMinute: wall, miles: milesAt(driven), minutes: 30 });
      wall += 30;
      shiftLeft -= 30;
      sinceBreak = 0;
      if (shiftLeft <= 0 && driven < driveMinutes) {
        segments.push({
          kind: "reset",
          startMin: wall,
          minutes: 600,
          milesAtStart: milesAt(driven),
          milesAtEnd: milesAt(driven),
          note: "Reset 10h",
        });
        stops.push({ kind: "reset", atMinute: wall, miles: milesAt(driven), minutes: 600 });
        wall += 600;
        driveLeft = settings.driveLimitHrs * 60;
        shiftLeft = settings.shiftLimitHrs * 60;
      }
    }
  }
  return { segments, totalMinutes: wall, stops };
}

function haversineMilesClient(a: [number, number], b: [number, number]): number {
  const R = 3958.8;
  const dLat = ((b[1] - a[1]) * Math.PI) / 180;
  const dLng = ((b[0] - a[0]) * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a[1] * Math.PI) / 180) * Math.cos((b[1] * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** USA, Canada, Mexico only — mirrors the server gate. */
function inNorthAmerica(lat: number, lng: number): boolean {
  return lat >= 14 && lat <= 72 && lng >= -170 && lng <= -52;
}

function pointAtMile(shape: Array<[number, number]>, routeMiles: number, mile: number): [number, number] | null {
  if (shape.length < 2 || routeMiles <= 0) return null;
  const cumulative: number[] = [0];
  for (let i = 1; i < shape.length; i++) {
    const prev = shape[i - 1];
    const cur = shape[i];
    cumulative.push((cumulative[i - 1] ?? 0) + (prev && cur ? haversineMilesClient(prev, cur) : 0));
  }
  const total = cumulative[cumulative.length - 1] ?? routeMiles;
  const want = (Math.min(Math.max(mile, 0), routeMiles) / routeMiles) * total;
  let idx = cumulative.findIndex((c) => c >= want);
  if (idx < 0) idx = shape.length - 1;
  return shape[idx] ?? null;
}

// ---------- icons (SF Symbols style, drawn inline) ----------

function Icon({ d, className = "h-5 w-5" }: { d: React.ReactNode; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {d}
    </svg>
  );
}

const I = {
  truck: (
    <>
      <path d="M2 6a1 1 0 0 1 1-1h10v11H3a1 1 0 0 1-1-1V6Z" />
      <path d="M13 9h4.2L21 13v3h-8" />
      <circle cx="6.5" cy="17.5" r="1.8" />
      <circle cx="17" cy="17.5" r="1.8" />
      <path d="M8.3 17.5h6.9" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  directions: (
    <>
      <path d="M12 3v13" />
      <path d="m6.5 8.5 5.5-5.5 5.5 5.5" />
      <path d="M5 21h14" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  cloud: (
    <path d="M7 18h9.5a4 4 0 0 0 .8-7.9A5.5 5.5 0 0 0 6.6 8.6 4.5 4.5 0 0 0 7 18Z" />
  ),
  sunrise: (
    <>
      <path d="M6.5 18a5.5 5.5 0 0 1 11 0" />
      <path d="M12 3v4M9.5 5.5 12 3l2.5 2.5" />
      <path d="M3 18h18M5 21h14" />
    </>
  ),
  sunset: (
    <>
      <path d="M6.5 18a5.5 5.5 0 0 1 11 0" />
      <path d="M12 3v4M9.5 4.5 12 7l2.5-2.5" />
      <path d="M3 18h18M5 21h14" />
    </>
  ),
  list: (
    <>
      <path d="M9 6h11M9 12h11M9 18h11" />
      <circle cx="4.5" cy="6" r="1" fill="currentColor" stroke="none" />
      <circle cx="4.5" cy="12" r="1" fill="currentColor" stroke="none" />
      <circle cx="4.5" cy="18" r="1" fill="currentColor" stroke="none" />
    </>
  ),
  dollar: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 6.5v11M15 8.8c-.6-.8-1.7-1.2-3-1.2-1.7 0-3 .9-3 2.2 0 3 6.2 1.6 6.2 4.3 0 1.3-1.4 2.3-3.2 2.3-1.4 0-2.6-.6-3.2-1.5" />
    </>
  ),
  folder: (
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
  ),
  gear: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M17.9 10.0 L18.1 11.0 L21.1 10.5 L21.1 13.5 L18.1 13.0 L17.9 14.0 L17.5 14.8 L17.0 15.6 L19.5 17.4 L17.4 19.5 L15.6 17.0 L14.8 17.5 L14.0 17.9 L13.0 18.1 L13.5 21.1 L10.5 21.1 L11.0 18.1 L10.0 17.9 L9.2 17.5 L8.4 17.0 L6.6 19.5 L4.5 17.4 L7.0 15.6 L6.5 14.8 L6.1 14.0 L5.9 13.0 L2.9 13.5 L2.9 10.5 L5.9 11.0 L6.1 10.0 L6.5 9.2 L7.0 8.4 L4.5 6.6 L6.6 4.5 L8.4 7.0 L9.2 6.5 L10.0 6.1 L11.0 5.9 L10.5 2.9 L13.5 2.9 L13.0 5.9 L14.0 6.1 L14.8 6.5 L15.6 7.0 L17.4 4.5 L19.5 6.6 L17.0 8.4 L17.5 9.2 Z" />
    </>
  ),
  alert: (
    <>
      <path d="M12 4 2.8 20h18.4L12 4Z" />
      <path d="M12 10v4.5" />
      <circle cx="12" cy="17.2" r="0.6" fill="currentColor" stroke="none" />
    </>
  ),
  chevron: <path d="m9 5 7 7-7 7" />,
  refresh: (
    <>
      <path d="M20 12a8 8 0 1 1-2.3-5.6" />
      <path d="M20 3.5V8h-4.5" />
    </>
  ),
  trash: (
    <>
      <path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6.5 7l.8 12a2 2 0 0 0 2 1.8h5.4a2 2 0 0 0 2-1.8l.8-12" />
    </>
  ),
  pin: (
    <>
      <path d="M12 21s-6.5-5.3-6.5-10.5a6.5 6.5 0 0 1 13 0C18.5 15.7 12 21 12 21Z" />
      <circle cx="12" cy="10.5" r="2.3" />
    </>
  ),
  // SF "location" arrow, outline and filled.
  locate: <path d="M12 2.8 19.2 21.2 12 16.9 4.8 21.2 12 2.8Z" />,
  locateFill: <path d="M12 2.8 19.2 21.2 12 16.9 4.8 21.2 12 2.8Z" fill="currentColor" stroke="none" />,
  // SF "square.3.layers.3d" style stacked layers, for Map / Satellite.
  layers: (
    <>
      <path d="M12 3.5 20.5 8 12 12.5 3.5 8 12 3.5Z" />
      <path d="m4.5 12.5 7.5 4 7.5-4" />
      <path d="m4.5 16.5 7.5 4 7.5-4" />
    </>
  ),
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  phone: (
    <>
      <rect x="7" y="2.5" width="10" height="19" rx="2.5" />
      <path d="M10.5 18.5h3" />
    </>
  ),
  external: (
    <>
      <path d="M14 5h5v5" />
      <path d="M19 5l-7 7" />
      <path d="M19 13.5V19a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19V8a1.5 1.5 0 0 1 1.5-1.5H12" />
    </>
  ),
};


// ---------- Preplan logo: professional truck head ----------
// Flat front-cab mark, fully inside its rounded square with padding on
// every side — nothing cropped. Name is always spelled Preplan.

function TruckHeadLogo({ className = "h-10 w-10" }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} role="img" aria-label="Preplan truck logo">
      <rect x="2" y="2" width="60" height="60" rx="15" fill="#007aff" />
      {/* mirrors */}
      <path d="M14 24h4M46 24h4" stroke="#ffffff" strokeWidth="3" strokeLinecap="round" />
      <rect x="10.5" y="20" width="4" height="9" rx="2" fill="#ffffff" />
      <rect x="49.5" y="20" width="4" height="9" rx="2" fill="#ffffff" />
      {/* cab */}
      <path
        d="M18 50V22.5c0-2.5 2-4.5 4.5-4.5h19c2.5 0 4.5 2 4.5 4.5V50"
        fill="#ffffff"
      />
      {/* windshield */}
      <path d="M21.5 31v-7.2c0-1.5 1.2-2.8 2.8-2.8h15.4c1.6 0 2.8 1.3 2.8 2.8V31Z" fill="#0a2a4a" />
      <path d="M32 21v10" stroke="#ffffff" strokeWidth="1.6" />
      {/* grille + headlights */}
      <rect x="26" y="37" width="12" height="7" rx="1.6" fill="#0a2a4a" />
      <path d="M27.5 39.3h9M27.5 41.7h9" stroke="#ffffff" strokeWidth="1.3" strokeLinecap="round" />
      <circle cx="21.8" cy="40.5" r="2.3" fill="#ffcc00" />
      <circle cx="42.2" cy="40.5" r="2.3" fill="#ffcc00" />
      {/* bumper + wheels */}
      <rect x="17" y="47" width="30" height="3.4" rx="1.7" fill="#0a2a4a" />
      <rect x="20" y="50.4" width="6" height="4" rx="1.4" fill="#0a2a4a" />
      <rect x="38" y="50.4" width="6" height="4" rx="1.4" fill="#0a2a4a" />
    </svg>
  );
}

// ---------- small UI ----------

const btnPrimary =
  "flex min-h-12 items-center justify-center gap-2 rounded-[14px] bg-[var(--accent)] px-4 text-[17px] font-semibold text-[var(--on-accent)] disabled:opacity-40";
const btnGray =
  "flex min-h-12 items-center justify-center gap-2 rounded-[14px] bg-[var(--fill)] px-4 text-[17px] font-semibold text-[var(--accent)] disabled:opacity-40";
const btnPlain =
  "inline-flex min-h-11 items-center gap-1 rounded-full px-2 text-[15px] font-medium text-[var(--accent)] disabled:opacity-40";
// Every floating map control is the same 44px glass circle, aligned to
// the same 12px edge rails (settings/alert left, locate/zoom/view right).
const floatingBtn =
  "glass flex h-11 w-11 shrink-0 items-center justify-center rounded-full shadow-lg shadow-black/10";
const inputCls =
  "w-full rounded-[10px] border-0 bg-[var(--fill)] px-3 py-2.5 text-[17px] text-[var(--text)] placeholder:text-[var(--dim)]";
const labelCls = "mb-1.5 block text-[13px] font-medium text-[var(--dim)]";

function Section({
  title,
  icon,
  children,
  action,
  sectionRef,
}: {
  title: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
  action?: React.ReactNode;
  sectionRef?: React.RefObject<HTMLElement | null>;
}) {
  return (
    <section ref={sectionRef} id={`sec-${title.toLowerCase().replace(/[^a-z0-9]+/g,"-")}`} className="mt-7 scroll-mt-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="flex min-w-0 items-center gap-2 text-[20px] font-bold tracking-tight">
          {icon && <span className="shrink-0 text-[var(--accent)]">{icon}</span>}
          <span className="break-words">{title}</span>
        </h2>
        <span className="shrink-0">{action}</span>
      </div>
      {children}
    </section>
  );
}

function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`rounded-[20px] bg-[var(--surface2)] p-4 ${className}`}>{children}</div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className={labelCls}>{label}</span>
      {children}
    </label>
  );
}

/** iOS grouped-list row: label left, value right. */
function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2.5">
      <dt className="text-[15px] text-[var(--dim)]">{label}</dt>
      <dd className={`tnum text-right text-[15px] ${strong ? "font-semibold" : "font-medium"}`}>{value}</dd>
    </div>
  );
}

function VerdictPill({ verdict }: { verdict: "Worth it" | "Marginal" | "Pass" }) {
  const style =
    verdict === "Worth it"
      ? { color: "var(--ok)", background: "color-mix(in srgb, var(--ok-fill) 16%, transparent)" }
      : verdict === "Marginal"
        ? { color: "var(--warn)", background: "color-mix(in srgb, var(--warn-fill) 18%, transparent)" }
        : { color: "var(--danger)", background: "color-mix(in srgb, var(--danger-fill) 14%, transparent)" };
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-[14px] font-semibold"
      style={style}
    >
      <span className="h-2 w-2 rounded-full" style={{ background: "currentColor" }} aria-hidden="true" />
      {verdict}
    </span>
  );
}

// ---------- current location ----------

interface UserPos {
  lat: number;
  lng: number;
  accuracy: number;
}

type LocateStatus = "idle" | "locating" | "located" | "denied" | "error";

/**
 * The blue dot. Position lives only in this page's memory — never sent to
 * the server or saved. Updates are gated to ~0.5 mi / 20 s because the map
 * control redraws on every pin move; a raw GPS stream would remount it
 * constantly while driving.
 */
function useCurrentLocation() {
  const [pos, setPos] = useState<UserPos | null>(null);
  const [status, setStatus] = useState<LocateStatus>("idle");
  const posRef = useRef<UserPos | null>(null);
  const lastUpdateRef = useRef(0);
  const watchRef = useRef<number | null>(null);

  const accept = (coords: GeolocationCoordinates, force: boolean) => {
    const next: UserPos = {
      lat: coords.latitude,
      lng: coords.longitude,
      accuracy: coords.accuracy,
    };
    const prev = posRef.current;
    const movedMi = prev
      ? haversineMilesClient([prev.lng, prev.lat], [next.lng, next.lat])
      : Infinity;
    if (!force && prev && (movedMi < 0.5 || Date.now() - lastUpdateRef.current < 20000)) {
      return;
    }
    posRef.current = next;
    lastUpdateRef.current = Date.now();
    setPos(next);
    setStatus("located");
  };

  const startWatch = () => {
    if (watchRef.current != null || !("geolocation" in navigator)) return;
    watchRef.current = navigator.geolocation.watchPosition(
      (p) => accept(p.coords, false),
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          setStatus("denied");
          if (watchRef.current != null) navigator.geolocation.clearWatch(watchRef.current);
          watchRef.current = null;
        }
        // Transient timeouts keep the last known dot.
      },
      { enableHighAccuracy: true, maximumAge: 15000, timeout: 20000 },
    );
  };

  const locate = () => {
    if (!("geolocation" in navigator)) {
      setStatus("error");
      return;
    }
    setStatus((s) => (s === "located" ? s : "locating"));
    navigator.geolocation.getCurrentPosition(
      (p) => {
        accept(p.coords, true);
        startWatch();
      },
      (err) => setStatus(err.code === err.PERMISSION_DENIED ? "denied" : "error"),
      { enableHighAccuracy: true, maximumAge: 30000, timeout: 12000 },
    );
  };

  // If permission was already granted, show the dot on open without a tap
  // (and without a prompt). First time, the locate button asks.
  useEffect(() => {
    let cancelled = false;
    navigator.permissions
      ?.query({ name: "geolocation" })
      .then((perm) => {
        if (!cancelled && perm.state === "granted") locate();
      })
      .catch(() => { /* permissions API unsupported; button still works */ });
    return () => {
      cancelled = true;
      if (watchRef.current != null) navigator.geolocation.clearWatch(watchRef.current);
      watchRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { pos, status, locate };
}

/** Material change worth alerting: new alerts/news, big weather shifts,
 *  parking change, diesel jump. Returns short text or null. */
function materialChange(prev: Load | null, next: Load | null): string | null {
  if (!prev || !next || prev.id !== next.id) return null;
  const prevAlerts = new Set(prev.weather.flatMap((w) => w.alerts));
  for (const w of next.weather) {
    for (const a of w.alerts) {
      if (!prevAlerts.has(a)) return `Alert: ${w.label} — ${a}`;
    }
    const before = prev.weather.find((x) => x.milesFromStart === w.milesFromStart);
    if (before && before.temperature != null && w.temperature != null &&
        Math.abs(w.temperature - before.temperature) >= 10) {
      return `Weather changed: ${w.label} ${Math.round(before.temperature)}° → ${Math.round(w.temperature)}°`;
    }
    if (before && (before.precipChance ?? 0) < 60 && (w.precipChance ?? 0) >= 60) {
      return `Weather changed: ${w.label} ${w.precipChance}% precip`;
    }
  }
  const prevNews = new Set(prev.news.map((n) => n.text));
  for (const n of next.news) {
    if (!prevNews.has(n.text)) return `Road news: ${n.text}`;
  }
  const prevParking = new Set(prev.stops.map((a) => a.parking[0]?.name).filter(Boolean));
  if (prev.stops.length > 0) {
    for (const a of next.stops) {
      const name = a.parking[0]?.name;
      if (name && !prevParking.has(name)) return `Parking changed: ${name}`;
    }
  }
  if (prev.diesel && next.diesel && Math.abs(next.diesel.price - prev.diesel.price) >= 0.1) {
    return `Diesel avg $${prev.diesel.price.toFixed(2)} → $${next.diesel.price.toFixed(2)}`;
  }
  if (prev.route && next.route && Math.abs(next.route.miles - prev.route.miles) >= 10) {
    return `Route changed: ${Math.round(prev.route.miles)} → ${Math.round(next.route.miles)} mi`;
  }
  return null;
}

// ---------- main: full-screen map + panel behind a round + button ----------
// Tap the circular + (bottom-right) to open the panel; tap the map to
// close it. The map is the home screen; essentials live in the panel.

export function App() {
  const queryClient = useQueryClient();
  const state = useQuery({
    queryKey: ["state"],
    queryFn: () => api.getState({}),
    // Bad signal: last saved copy opens instantly; fresh data replaces it.
    initialData: readPhoneCopy,
  });
  useEffect(() => {
    if (state.data) savePhoneCopy(state.data);
  }, [state.data]);
  const [notice, setNotice] = useState("");
  const [panelOpen, setPanelOpen] = useState(false);
  // Settings opens settings only; + opens Preplan only. Separate views.
  const [panelView, setPanelView] = useState<"preplan" | "settings" | "sources" | "privacy" | "data">("preplan");
  const panelScrollRef = useRef<HTMLDivElement>(null);
  const intakeRef = useRef<HTMLElement>(null);
  const weatherRef = useRef<HTMLElement>(null);
  const settingsRef = useRef<HTMLElement>(null);

  const apply = (data: State) => queryClient.setQueryData(["state"], data);
  const fail = (e: unknown) => setNotice(e instanceof Error ? e.message : "Failed. Retry.");

  const openPanelTop = () => {
    setPanelView("preplan");
    setPanelOpen(true);
    requestAnimationFrame(() => panelScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" }));
  };
  const openSettings = () => {
    setPanelView("settings");
    setPanelOpen(true);
    requestAnimationFrame(() => panelScrollRef.current?.scrollTo({ top: 0 }));
  };
  const goToSection = (ref: React.RefObject<HTMLElement | null>) => {
    setPanelView("preplan");
    setPanelOpen(true);
    window.setTimeout(
      () => ref.current?.scrollIntoView({ behavior: "smooth", block: "start" }),
      420,
    );
  };

  const decode = useMutation({
    mutationFn: (message: string) => api.decodeMessage({ message }),
    onSuccess: (d) => { apply(d); setNotice(""); openPanelTop(); },
    onError: fail,
  });
  const plan = useMutation({
    mutationFn: (v: { from: string; to: string; revenue: number | null }) => api.planRoute(v),
    onSuccess: (d) => { apply(d); setNotice(""); openPanelTop(); },
    onError: fail,
  });
  const update = useMutation({
    mutationFn: (v: { id: number; pickupPlace: string; deliveryPlace: string; revenue: number | null }) =>
      api.updateLoad(v),
    onSuccess: (d) => { apply(d); setNotice(""); openPanelTop(); },
    onError: fail,
  });
  const applyChecked = (d: State, id: number) => {
    const prev = queryClient.getQueryData<State>(["state"])?.loads.find((l) => l.id === id) ?? null;
    const next = d.loads.find((l) => l.id === id) ?? null;
    apply(d);
    const change = materialChange(prev, next);
    if (change && d.settings.alertsOn) setNotice(change);
  };
  const refreshWx = useMutation({
    mutationFn: (v: { id: number; auto?: boolean }) => api.refreshWeather({ id: v.id }),
    onSuccess: (d, v) => applyChecked(d, v.id),
    onError: (e, v) => { if (!v.auto) fail(e); },
  });
  const refreshStops = useMutation({
    mutationFn: (v: { id: number; auto?: boolean }) => api.refreshStops({ id: v.id }),
    onSuccess: (d, v) => applyChecked(d, v.id),
    onError: (e, v) => { if (!v.auto) fail(e); },
  });
  const refreshNews = useMutation({
    mutationFn: (v: { id: number; auto?: boolean }) => api.refreshNews({ id: v.id }),
    onSuccess: (d, v) => applyChecked(d, v.id),
    onError: (e, v) => { if (!v.auto) fail(e); },
  });
  const swapRoute = useMutation({
    mutationFn: (id: number) => api.swapRoute({ id }),
    onSuccess: (d) => { apply(d); setNotice("Backup route on."); },
    onError: fail,
  });
  const setActive = useMutation({
    mutationFn: (id: number) => api.setActiveLoad({ id }),
    onSuccess: (d) => { apply(d); openPanelTop(); },
    onError: fail,
  });
  const [lastDeletedId, setLastDeletedId] = useState<number | null>(null);
  const remove = useMutation({
    mutationFn: (id: number) => api.deleteLoad({ id }),
    onSuccess: (d, id) => { apply(d); setLastDeletedId(id); },
    onError: fail,
  });
  const accept = useMutation({
    mutationFn: (id: number) => api.acceptLoad({ id }),
    onSuccess: (d) => { apply(d); setNotice("Saved."); },
    onError: fail,
  });
  const restore = useMutation({
    mutationFn: (id: number) => api.restoreLoad({ id }),
    onSuccess: (d) => { apply(d); setLastDeletedId(null); openPanelTop(); },
    onError: fail,
  });
  const purge = useMutation({
    mutationFn: (id: number) => api.purgeLoad({ id }),
    onSuccess: apply,
    onError: fail,
  });
  const saveSettings = useMutation({
    mutationFn: async (v: Settings | { settings: Settings; silent?: boolean }) =>
      api.saveSettings("settings" in v ? v.settings : v),
    onSuccess: (d, v) => {
      apply(d);
      if (!("settings" in v && v.silent)) setNotice("Saved.");
    },
    onError: fail,
  });
  const importBackup = useMutation({
    mutationFn: (p: BackupPayload) => api.importBackup(p),
    onSuccess: (d) => {
      apply(d);
      savePhoneCopy(d);
      setNotice("Restored from backup file.");
      setPanelView("settings");
    },
    onError: fail,
  });

  const data = state.data;
  const active = data?.loads.find((l) => l.isActive) ?? data?.loads[0] ?? null;
  const busy = decode.isPending || plan.isPending || update.isPending;
  const math = active && data ? loadMath(active, data.settings) : null;
  const route = math?.route ?? null;
  const weatherAlerts = (active?.weather ?? []).flatMap((w) =>
    w.alerts.map((a) => ({ place: w.label, text: a })),
  );
  const panelInitRef = useRef(false);
  useEffect(() => {
    if (data && !panelInitRef.current) {
      panelInitRef.current = true;
      if (data.loads.length === 0) setPanelOpen(true);
    }
  }, [data]);

  // Auto-update: on reopen, on return to the app, and every refreshMins
  // while open. Weather/news/stops refresh when stale; material changes
  // alert via applyChecked. Attempts are throttled so failures don't loop.
  const autoAttemptRef = useRef({ weather: 0, stops: 0, news: 0 });
  const activeId = active?.id ?? null;
  const activeRouteOk = !!route;
  const weatherAsOf = active?.weatherAsOf ?? null;
  const stopsAsOf = active?.stopsAsOf ?? null;
  const newsAsOf = active?.newsAsOf ?? null;
  const autoOn = data?.settings.autoRefresh ?? true;
  const refreshMins = data?.settings.refreshMins ?? 15;
  useEffect(() => {
    if (!autoOn || !activeId || !activeRouteOk) return;
    const check = () => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      const stale = (iso: string | null, mins: number) =>
        !iso || now - new Date(iso).getTime() > mins * 60000;
      const attempt = autoAttemptRef.current;
      if (stale(weatherAsOf, refreshMins) && now - attempt.weather > 5 * 60000) {
        attempt.weather = now;
        refreshWx.mutate({ id: activeId, auto: true });
      }
      if (stale(newsAsOf, Math.max(refreshMins, 30)) && now - attempt.news > 10 * 60000) {
        attempt.news = now;
        refreshNews.mutate({ id: activeId, auto: true });
      }
      if (stale(stopsAsOf, 360) && now - attempt.stops > 15 * 60000) {
        attempt.stops = now;
        refreshStops.mutate({ id: activeId, auto: true });
      }
    };
    check();
    const timer = window.setInterval(check, 60000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOn, activeId, activeRouteOk, weatherAsOf, stopsAsOf, newsAsOf, refreshMins]);

  // Current location: blue dot always (once known); camera centers on it
  // when the locate button is on. With a route on the map the first fix
  // just joins the frame so the load stays in view; with no route the map
  // opens on the driver, like Apple Maps.
  const location = useCurrentLocation();
  const [cameraMe, setCameraMe] = useState(false);
  const [locateMsgDismissed, setLocateMsgDismissed] = useState(false);
  const hadPosRef = useRef(false);
  const posOutside = !!location.pos && !inNorthAmerica(location.pos.lat, location.pos.lng);
  useEffect(() => {
    if (location.pos && !hadPosRef.current) {
      hadPosRef.current = true;
      if (!route && inNorthAmerica(location.pos.lat, location.pos.lng)) setCameraMe(true);
    }
    if (location.status === "located") setLocateMsgDismissed(false);
  }, [location.pos, location.status, route]);

  const onLocateTap = () => {
    setLocateMsgDismissed(false);
    if (!location.pos) {
      location.locate();
      setCameraMe(true);
    } else if (!cameraMe) {
      location.locate(); // refresh the fix while centering
      setCameraMe(true);
    } else {
      setCameraMe(false); // back to the whole route
    }
  };

  // Map view switch, inside the app. The Muse map offers regular
  // (auto/light/dark) and grayscale basemaps; satellite imagery is not
  // available in it and no substitute tile source may be used, so the
  // menu says that plainly instead of handing off to Google Maps.
  const [layersOpen, setLayersOpen] = useState(false);
  const mapViewOptions: Array<{
    value: Settings["mapStyle"];
    label: string;
    note: string;
  }> = [
    { value: "auto", label: "Regular", note: "Follows phone" },
    { value: "light", label: "Light", note: "Regular, bright" },
    { value: "dark", label: "Dark", note: "Regular, night" },
    { value: "grayscale", label: "Grayscale", note: "Route stands out" },
  ];
  const pickMapView = (value: Settings["mapStyle"]) => {
    setLayersOpen(false);
    if (data && data.settings.mapStyle !== value) {
      saveSettings.mutate({
        settings: { ...data.settings, mapStyle: value },
        silent: true,
      });
    }
  };
  useEffect(() => {
    if (panelOpen) setLayersOpen(false);
  }, [panelOpen]);

  // Panel height drives the map attribution offset so the credit stays
  // visible above the open panel; closed, it sits at the map's edge.
  const sheetH = panelOpen ? "82dvh" : "0px";

  const title = active
    ? `${active.decoded.pickupPlace ?? "?"} → ${active.decoded.deliveryPlace ?? "?"}`
    : "Preplan";
  const lastUpdated = [active?.weatherAsOf, active?.newsAsOf, active?.stopsAsOf]
    .filter((x): x is string => !!x)
    .sort()
    .pop() ?? null;
  const subtitle = route
    ? `${fmtDist(route.miles, data?.settings.units ?? "mi")} · ${fmtDur(route.driveMinutes)} drive${active && data ? ` · ETA ${etaInfo(active, data.settings)?.text ?? "—"} (${etaInfo(active, data.settings)?.label ?? ""})` : ""}${route.hasToll ? " · tolls" : ""}${lastUpdated ? ` · ${fmtUpdated(lastUpdated)}` : ""}`
    : active
      ? "No route yet"
      : "";

  return (
    <div
      className="relative overflow-hidden bg-[var(--bg)] text-[var(--text)]"
      style={
        {
          height:
            "calc(100dvh - var(--header-height, 0px) - max(var(--bottom-padding, 0px), var(--twsa-safe-area-inset-bottom, 0px)))",
          "--sheet-h": sheetH,
        } as React.CSSProperties
      }
    >
      {/* The map is the whole screen; everything else floats over it. */}
      <MapHero
        // Remount on view change so the basemap switch always takes
        // effect immediately, even if the map component would
        // otherwise keep its first style.
        key={`${active?.id ?? "none"}-${data?.settings.mapStyle ?? "auto"}`}
        load={active}
        userPos={location.pos}
        cameraMe={cameraMe}
        mapStyle={data?.settings.mapStyle ?? "auto"}
        onMapTap={() => { setPanelOpen(false); setLayersOpen(false); }}
      />

      {/* Locate button, Apple Maps style: labeled until the first fix so
          it's obvious, then a filled arrow while centered on you. */}
      <div
        className={`absolute top-3 right-3 z-20 flex-col items-end gap-2 ${panelOpen ? "hidden md:flex" : "flex"}`}
      >
        <button
          type="button"
          onClick={onLocateTap}
          aria-busy={location.status === "locating"}
          aria-label={
            location.status === "locating"
              ? "Finding your location"
              : !location.pos
                ? "Show my current location"
                : cameraMe
                  ? "Centered on your location. Tap to show the whole route."
                  : "Center the map on my current location"
          }
          className={`${floatingBtn} text-[var(--accent)]`}
        >
          <span className={location.status === "locating" ? "animate-pulse" : ""}>
            <Icon d={cameraMe && location.pos ? I.locateFill : I.locate} className="h-5 w-5" />
          </span>

        </button>
        {/* View button: in-app Regular / Light / Dark / Grayscale.
            mt clears the enlarged 44px zoom +/− group under the locate
            button (control-rail rule in theme.css), so the right rail
            reads locate, zoom, view — all 44px, one aligned edge. */}
        <button
          type="button"
          onClick={() => setLayersOpen((v) => !v)}
          aria-expanded={layersOpen}
          aria-haspopup="true"
          aria-label="Map view: Regular, Light, Dark, or Grayscale"
          className={`${floatingBtn} mt-24 ${layersOpen ? "text-[var(--accent)]" : "text-[var(--text)]"}`}
        >
          <Icon d={I.layers} className="h-5 w-5" />
        </button>
        {layersOpen && (
          <div
            role="group"
            aria-label="Map view"
            className="anim-pop glass w-[min(15rem,calc(100vw-1.5rem))] rounded-[20px] p-1.5 shadow-xl shadow-black/15"
          >
            {mapViewOptions.map((opt) => {
              const current = (data?.settings.mapStyle ?? "auto") === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={current}
                  aria-label={`${opt.label} map view${current ? ", current" : ""}`}
                  disabled={!data}
                  onClick={() => pickMapView(opt.value)}
                  className="flex min-h-11 w-full items-center gap-2.5 rounded-[14px] px-3 text-left disabled:opacity-40"
                >
                  <span className="flex w-5 shrink-0 justify-center text-[var(--accent)]">
                    {current && <Icon d={I.check} className="h-5 w-5" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[16px] font-semibold">{opt.label}</span>
                    <span className="block text-[13px] text-[var(--dim)]">{opt.note}</span>
                  </span>
                </button>
              );
            })}
            <div
              aria-disabled="true"
              className="flex min-h-11 w-full items-center gap-2.5 rounded-[14px] px-3 text-left opacity-50"
            >
              <span className="w-5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="block text-[16px] font-semibold">Satellite</span>
                <span className="block text-[13px] text-[var(--dim)]">
                  Unavailable in Muse map
                </span>
              </span>
            </div>
          </div>
        )}
        {((location.status === "denied" || location.status === "error") || posOutside) &&
          !locateMsgDismissed && (
            <div
              role="status"
              className="anim-fade-up glass flex w-[min(17.5rem,calc(100vw-1.5rem))] items-start gap-2 rounded-[16px] px-3.5 py-2.5 text-[13px] leading-snug shadow-lg shadow-black/10"
            >
              <span className="min-w-0 flex-1">
                {posOutside
                  ? "Outside US · Canada · Mexico."
                  : location.status === "denied"
                    ? "Location off. Enable in Settings."
                    : "No location. Try again."}
              </span>
              <button
                type="button"
                aria-label="Dismiss location message"
                className="shrink-0 px-0.5 text-[var(--dim)]"
                onClick={() => setLocateMsgDismissed(true)}
              >
                ✕
              </button>
            </div>
          )}
      </div>

      {/* Settings button at top. Truck info is inside Settings. */}
      {data && !(panelOpen && panelView === "settings") && (
        <button
          type="button"
          onClick={openSettings}
          aria-label="Settings, including truck information"
          className={`${floatingBtn} absolute top-3 left-3 z-20 ${panelOpen ? "md:left-[428px] xl:left-[468px]" : ""}`}
        >
          <span className="text-[var(--accent)]">
            <Icon d={I.gear} className="h-6 w-6" />
          </span>
        </button>
      )}

      {/* Weather alert floating over the map, Apple Maps style. */}
      {weatherAlerts.length > 0 && (data?.settings.alertsOn ?? true) && (
        <button
          type="button"
          onClick={() => goToSection(weatherRef)}
          aria-label={`Weather alert: ${weatherAlerts[0]?.text}. Show weather along the route.`}
          className={`anim-fade-up glass absolute top-16 left-3 z-20 min-h-11 max-w-[calc(100%-6rem)] items-center gap-2 rounded-full py-2 pr-4 pl-3 text-left text-[14px] font-semibold text-[var(--danger)] shadow-lg shadow-black/10 ${panelOpen ? "hidden md:left-[428px] md:flex md:max-w-[calc(100%-456px)] xl:left-[468px] xl:max-w-[calc(100%-496px)]" : "flex"}`}
        >
          <Icon d={I.alert} className="h-5 w-5 shrink-0" />
          <span className="truncate">
            {weatherAlerts[0]?.place}: {weatherAlerts[0]?.text}
          </span>
        </button>
      )}

      {/* Toast: errors and undo, floating just above the sheet. */}
      {(notice || lastDeletedId != null) && (
        <div
          role="status"
          className="anim-fade-up glass absolute right-3 bottom-[92px] left-3 z-30 flex items-center gap-3 rounded-[20px] px-4 py-3 text-[15px] shadow-xl shadow-black/15 sm:right-auto sm:max-w-md md:right-3 md:left-[428px] md:max-w-none xl:left-[468px] xl:max-w-md"
        >
          <span className="min-w-0 flex-1">
            {lastDeletedId != null ? "In trash." : notice}
          </span>
          {lastDeletedId != null && (
            <button
              type="button"
              className="shrink-0 font-semibold text-[var(--accent)]"
              onClick={() => restore.mutate(lastDeletedId)}
            >
              Undo
            </button>
          )}
          <button
            type="button"
            aria-label="Dismiss"
            className="shrink-0 px-1 text-[var(--dim)]"
            onClick={() => { setNotice(""); setLastDeletedId(null); }}
          >
            ✕
          </button>
        </div>
      )}

      {/* Circular + button, bottom-right. Opens the panel; while open it
          becomes ✕. Tapping the map also closes the panel. */}
      <button
        type="button"
        onClick={() => {
          if (panelOpen && panelView === "preplan") setPanelOpen(false);
          else openPanelTop();
        }}
        aria-expanded={panelOpen && panelView === "preplan"}
        aria-label={panelOpen && panelView === "preplan" ? "Close Preplan" : "Start Preplan"}
        className="absolute right-3 bottom-5 z-40 flex h-14 w-14 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--on-accent)] shadow-xl shadow-black/25"
      >
        <span className={`transition-transform duration-300 ${panelOpen && panelView === "preplan" ? "rotate-45" : ""}`}>
          <Icon d={I.plus} className="h-7 w-7" />
        </span>
      </button>

      {/* Panel: bottom sheet on phones, floating card on desktop. Opens
          from the round + button; tapping the map closes it. */}
      <div
        data-panel
        inert={!panelOpen}
        aria-hidden={!panelOpen}
        className={`glass absolute inset-x-0 bottom-0 z-10 flex h-[88dvh] flex-col rounded-t-[28px] shadow-[0_-8px_40px_rgba(0,0,0,0.18)] transition-transform duration-[420ms] ease-[cubic-bezier(0.32,0.72,0,1)] md:inset-x-auto md:top-4 md:bottom-4 md:left-4 md:h-auto md:w-[400px] md:rounded-[28px] md:shadow-[0_12px_48px_rgba(0,0,0,0.22)] xl:w-[440px] ${
          panelOpen ? "translate-y-0 md:translate-x-0" : "pointer-events-none translate-y-full md:translate-y-0 md:-translate-x-[calc(100%+2rem)]"
        }`}
      >
        <div aria-hidden="true" className="mx-auto mt-2 h-[5px] w-9 shrink-0 rounded-full bg-[var(--fill-strong)]" />
        <div className="shrink-0 px-5 pt-3">
          <div className="flex items-start justify-between gap-3">
            <TruckHeadLogo className="mt-0.5 h-10 w-10 shrink-0" />
            <div className="min-w-0 flex-1">
              <h1 className="text-[22px] leading-tight font-bold tracking-tight break-words sm:text-[24px]">
                {panelView === "settings" ? "Settings" : panelView === "sources" ? "Sources" : panelView === "privacy" ? "Privacy" : panelView === "data" ? "Your data" : title}
              </h1>
              {panelView === "preplan" && subtitle && (
                <p className="tnum mt-1 text-[15px] text-[var(--dim)]">{subtitle}</p>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {(panelView === "sources" || panelView === "privacy" || panelView === "data") && (
                <button
                  type="button"
                  aria-label="Back to Settings"
                  className="flex h-11 items-center rounded-full bg-[var(--fill)] px-3.5 text-[15px] font-semibold text-[var(--accent)]"
                  onClick={() => setPanelView("settings")}
                >
                  ‹ Settings
                </button>
              )}
              {panelView === "preplan" && math?.verdict && <VerdictPill verdict={math.verdict} />}
              <button
                type="button"
                aria-label="Close panel"
                className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--fill)] text-[15px] font-semibold text-[var(--dim)]"
                onClick={() => setPanelOpen(false)}
              >
                ✕
              </button>
            </div>
          </div>
        </div>

        {/* Directions only — Preplan starts from the circular + button. */}
        {panelView === "preplan" && active && route && (
          <div className="flex shrink-0 gap-2.5 px-5 pt-4">
            <a
              className={`${btnPrimary} flex-1`}
              href={directionsUrl(route.from.query, route.to.query)}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Open directions in maps. Car directions — verify the truck route."
            >
              <Icon d={I.directions} />
              Directions
            </a>
          </div>
        )}

        {panelView === "preplan" && active && !active.decoded.accepted && (
          <div className="flex shrink-0 gap-2.5 px-5 pt-3">
            <button
              type="button"
              disabled={accept.isPending}
              aria-label="Accept and save this load"
              className="min-h-12 flex-1 rounded-[14px] bg-[var(--ok-fill)] px-4 text-[16px] font-semibold text-white disabled:opacity-40"
              onClick={() => accept.mutate(active.id)}
            >
              Accept
            </button>
            <button
              type="button"
              disabled={remove.isPending}
              aria-label="Decline this load, move it to trash"
              className="min-h-12 flex-1 rounded-[14px] bg-[var(--fill)] px-4 text-[16px] font-semibold text-[var(--danger)] disabled:opacity-40"
              onClick={() => remove.mutate(active.id)}
            >
              Decline
            </button>
          </div>
        )}

        {/* Scrolling detail. */}
        <div
          ref={panelScrollRef}
          className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-5 pb-24 md:pb-8"
        >
          {state.isPending && (
            <p className="py-14 text-center text-[15px] text-[var(--dim)]">Loading…</p>
          )}
          {state.error && data && (
            <p className="mt-4 rounded-[14px] bg-[var(--fill)] px-3.5 py-2.5 text-[14px] text-[var(--dim)]">
              Offline — showing the copy saved on this phone.
            </p>
          )}
          {state.error && !data && (
            <Card className="mt-6">
              <p className="text-[15px]">Couldn't load.</p>
              <button
                type="button"
                className={`${btnPrimary} mt-4 w-full`}
                onClick={() => state.refetch()}
              >
                Retry
              </button>
            </Card>
          )}

          {panelView === "sources" && (
            <div className="anim-view"><SourcesPage /></div>
          )}
          {panelView === "privacy" && (
            <div className="anim-view"><PrivacyPage /></div>
          )}
          {data && panelView === "data" && (
            <div className="anim-view">
              <DataPage
                data={data}
                importing={importBackup.isPending}
                onImport={(p) => importBackup.mutate(p)}
              />
            </div>
          )}

          {data && panelView !== "preplan" && (
            <div className={panelView === "settings" ? "anim-view" : "hidden"}>
            <SettingsCard
              key={JSON.stringify(data.settings)}
              sectionRef={settingsRef}
              settings={data.settings}
              saving={saveSettings.isPending}
              onSave={(s) => saveSettings.mutate(s)}
              onShowData={() => {
                setPanelView("data");
                requestAnimationFrame(() =>
                  panelScrollRef.current?.scrollTo({ top: 0 }),
                );
              }}
              onShowSources={() => {
                setPanelView("sources");
                requestAnimationFrame(() =>
                  panelScrollRef.current?.scrollTo({ top: 0 }),
                );
              }}
              onShowPrivacy={() => {
                setPanelView("privacy");
                requestAnimationFrame(() =>
                  panelScrollRef.current?.scrollTo({ top: 0 }),
                );
              }}
              defaultOpen
              />
            </div>
          )}

          {data && (
            <div className={panelView === "preplan" ? "" : "hidden"}>
              {active ? (
                <LoadDetail
                  key={active.id}
                  load={active}
                  settings={data.settings}
                  busy={busy}
                  refreshingWx={refreshWx.isPending}
                  refreshingStops={refreshStops.isPending}
                  refreshingNews={refreshNews.isPending}
                  swapping={swapRoute.isPending}
                  weatherRef={weatherRef}
                  onUpdate={(v) => update.mutate({ id: active.id, ...v })}
                  onRefreshWx={() => refreshWx.mutate({ id: active.id })}
                  onRefreshStops={() => refreshStops.mutate({ id: active.id })}
                  onRefreshNews={() => refreshNews.mutate({ id: active.id })}
                  onSwapRoute={() => swapRoute.mutate(active.id)}
                />
              ) : null}

              <Intake
                showTitle={!!active}
                sectionRef={intakeRef}
                busy={busy}
                decoding={decode.isPending}
                onDecode={async (m) => { await decode.mutateAsync(m); }}
                onPlan={async (v) => { await plan.mutateAsync(v); }}
              />

              {data.loads.length > 0 && (
                <Section title="Saved" icon={<Icon d={I.folder} />}>
                  <div className="overflow-hidden rounded-[20px] bg-[var(--surface2)]">
                    {data.loads.map((l, i) => (
                      <div
                        key={l.id}
                        className={`flex items-center gap-2 pr-3 pl-5 ${i > 0 ? "border-t border-[var(--border)]" : ""}`}
                      >
                        <button
                          type="button"
                          className="min-w-0 flex-1 py-3.5 text-left"
                          aria-label={`Show load ${l.decoded.pickupPlace ?? ""} to ${l.decoded.deliveryPlace ?? ""}`}
                          onClick={() => setActive.mutate(l.id)}
                        >
                          <span className="flex items-center gap-2 font-semibold">
                            <span className="truncate">
                              {l.decoded.pickupPlace ?? "?"} → {l.decoded.deliveryPlace ?? "?"}
                            </span>
                            {l.isActive && (
                              <span className="shrink-0 rounded-full bg-[var(--fill)] px-2 py-0.5 text-[12px] font-semibold text-[var(--accent)]">
                                On map
                              </span>
                            )}
                          </span>
                          <span className="tnum mt-0.5 block text-[14px] text-[var(--dim)]">
                            {l.route && !l.route.error
                              ? `${fmtDist(l.route.miles, data.settings.units)} · ${fmtDur(l.route.driveMinutes)}`
                              : "No route"}
                            {l.revenue != null ? ` · ${money(l.revenue)} est.` : ""}
                          </span>
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete load to ${l.decoded.deliveryPlace ?? ""}`}
                          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--danger)]"
                          onClick={() => remove.mutate(l.id)}
                        >
                          <Icon d={I.trash} />
                        </button>
                      </div>
                    ))}
                  </div>
                </Section>
              )}

              {data.trashed.length > 0 && (
                <Section title="Trash" icon={<Icon d={I.trash} />}>
                  <div className="overflow-hidden rounded-[20px] bg-[var(--surface2)]">
                    {data.trashed.map((l, i) => (
                      <div
                        key={l.id}
                        className={`px-5 py-3.5 ${i > 0 ? "border-t border-[var(--border)]" : ""}`}
                      >
                        <p className="truncate font-semibold">
                          {l.decoded.pickupPlace ?? "?"} → {l.decoded.deliveryPlace ?? "?"}
                        </p>
                        {l.revenue != null && (
                          <p className="tnum mt-0.5 text-[14px] text-[var(--dim)]">{money(l.revenue)} est.</p>
                        )}
                        <div className="mt-2 flex gap-2">
                          <button
                            type="button"
                            aria-label={`Restore load to ${l.decoded.deliveryPlace ?? ""}`}
                            className="min-h-11 flex-1 rounded-[12px] bg-[var(--fill)] px-3 text-[15px] font-semibold text-[var(--accent)]"
                            onClick={() => restore.mutate(l.id)}
                          >
                            Restore
                          </button>
                          <button
                            type="button"
                            aria-label={`Delete forever load to ${l.decoded.deliveryPlace ?? ""}`}
                            className="min-h-11 flex-1 rounded-[12px] bg-[var(--fill)] px-3 text-[15px] font-semibold text-[var(--danger)]"
                            onClick={() => purge.mutate(l.id)}
                          >
                            Delete forever
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </Section>
              )}

              <p className="mt-8 text-[13px] leading-relaxed text-[var(--dim)]">
                Planning only — not truck GPS. Verify signs.{" "}
                <a
                  className="font-medium text-[var(--accent)]"
                  href="https://www.fmcsa.dot.gov/regulations/hours-service/summary-hours-service-regulations"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  FMCSA hours
                </a>
                {" · "}US · Canada · Mexico only.{" · "}Location stays on phone.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------- map ----------

function MapHero({
  load,
  userPos,
  cameraMe,
  mapStyle,
  onMapTap,
}: {
  load: Load | null;
  userPos: UserPos | null;
  cameraMe: boolean;
  mapStyle: Settings["mapStyle"];
  onMapTap: () => void;
}) {
  const [unavailable, setUnavailable] = useState(false);
  const [systemLight, setSystemLight] = useState(
    () => typeof window !== "undefined" && !window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const on = () => setSystemLight(!mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  const light = mapStyle === "auto" ? systemLight : mapStyle !== "dark";
  const route = load?.route && !load.route.error ? load.route : null;

  const places: MapViewerPlace[] = useMemo(() => {
    const out: MapViewerPlace[] = [];
    if (route) {
      if (route.from.lat != null && route.from.lng != null && inNorthAmerica(route.from.lat, route.from.lng))
        out.push({ label: `Pickup · ${route.from.label}`, lat: route.from.lat, lng: route.from.lng });
      for (const w of load?.weather ?? []) {
        if (w.milesFromStart > 0 && w.milesFromStart < route.miles && inNorthAmerica(w.lat, w.lng))
          out.push({ label: w.label, lat: w.lat, lng: w.lng });
      }
      if (route.to.lat != null && route.to.lng != null && inNorthAmerica(route.to.lat, route.to.lng))
        out.push({ label: `Delivery · ${route.to.label}`, lat: route.to.lat, lng: route.to.lng });
    }
    // Last, so route pin numbering doesn't shift. With no fixed camera the
    // map frames every place, so the dot is always in view. Outside
    // US/Canada/Mexico the dot is not plotted, so the map never frames
    // another part of the world.
    if (userPos && inNorthAmerica(userPos.lat, userPos.lng))
      out.push({ label: "You are here", lat: userPos.lat, lng: userPos.lng });
    return out;
  }, [route, load, userPos]);

  const overlays = useMemo(() => {
    if (!route || route.shape.length < 2) return [];
    const backupOverlay =
      route.backup && route.backup.shape.length >= 2
        ? [
            {
              id: "backup-line",
              data: {
                type: "Feature",
                geometry: { type: "LineString", coordinates: route.backup.shape },
                properties: {},
              },
              layers: [
                {
                  id: "backup-line-main",
                  type: "line",
                  source: "backup-line",
                  layout: { "line-cap": "round", "line-join": "round" },
                  paint: {
                    "line-color": light ? "#8e8e93" : "#aeaeb2",
                    "line-width": 4,
                    "line-dasharray": [2, 2],
                    "line-opacity": 0.85,
                  },
                },
              ],
            },
          ]
        : [];
    return [
      ...backupOverlay,
      {
        id: "route-line",
        data: {
          type: "Feature",
          geometry: { type: "LineString", coordinates: route.shape },
          properties: {},
        },
        layers: [
          {
            id: "route-line-casing",
            type: "line",
            source: "route-line",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: {
              "line-color": light ? "#ffffff" : "#1c1c1e",
              "line-width": 9,
              "line-opacity": 0.9,
            },
          },
          {
            id: "route-line-main",
            type: "line",
            source: "route-line",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": light ? "#007aff" : "#409cff", "line-width": 5.5 },
          },
        ],
      },
    ];
  }, [route, light]);

  // Default frame zoom: USA + Canada + Mexico, sized to the screen.
  const [naZoom] = useState(() =>
    typeof window === "undefined" ? 3.2 : window.innerWidth < 640 ? 3.0 : window.innerWidth < 1024 ? 3.6 : 4.2,
  );

  if (unavailable) {
    return (
      <div className="absolute inset-0 flex items-start justify-center bg-[var(--bg)] px-8 pt-40 text-center">
        <div>
          <TruckHeadLogo className="mx-auto h-16 w-16" />
          <p className="mt-4 text-[17px] font-semibold">No map</p>
          <p className="mt-1 text-[15px] text-[var(--dim)]">Details below.</p>
        </div>
      </div>
    );
  }

  const meInNA = !!userPos && inNorthAmerica(userPos.lat, userPos.lng);
  return (
    <MapViewer
      places={places}
      overlays={overlays}
      baseStyle={mapStyle === "grayscale" ? "grayscale" : light ? "light" : "dark"}
      onSelectPlace={(index) => {
        // Tap on the map (not a pin) closes the panel.
        if (index === null) onMapTap();
      }}
      center={
        cameraMe && meInNA && userPos
          ? { lat: userPos.lat, lng: userPos.lng }
          : route
            ? undefined
            : { lat: 40, lng: -100 }
      }
      zoom={cameraMe && meInNA ? 13 : route ? undefined : naZoom}
      onUnavailable={() => setUnavailable(true)}
      className="absolute inset-0 h-full w-full"
      marker={(place, index) => {
        if (place.label === "You are here") {
          // The familiar blue dot with a soft accuracy halo.
          const wrap = document.createElement("div");
          wrap.style.cssText =
            "position:relative;width:44px;height:44px;display:flex;align-items:center;justify-content:center";
          const halo = document.createElement("div");
          halo.className = "locate-halo";
          halo.style.cssText =
            "position:absolute;inset:0;border-radius:999px;background:rgba(0,122,255,.18);border:1px solid rgba(0,122,255,.35)";
          const dot = document.createElement("div");
          dot.style.cssText =
            "position:relative;width:18px;height:18px;border-radius:999px;background:#007aff;" +
            "border:3px solid #ffffff;box-shadow:0 1px 6px rgba(0,0,0,.4)";
          wrap.append(halo, dot);
          wrap.title = "You are here";
          return wrap;
        }
        const el = document.createElement("div");
        const isPickup = place.label.startsWith("Pickup");
        const isDelivery = place.label.startsWith("Delivery");
        const isEnd = isPickup || isDelivery;
        el.textContent = isPickup ? "PU" : isDelivery ? "DEL" : String(index);
        const bg = isPickup ? "#34c759" : isDelivery ? "#007aff" : "#ffffff";
        const fg = isEnd ? "#ffffff" : "#007aff";
        el.style.cssText =
          `display:flex;align-items:center;justify-content:center;` +
          `min-width:${isEnd ? 38 : 26}px;height:26px;padding:0 7px;border-radius:999px;` +
          `background:${bg};color:${fg};` +
          `font:700 12px -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;` +
          `border:2.5px solid #ffffff;box-shadow:0 2px 10px rgba(0,0,0,.35)`;
        el.title = place.label;
        return el;
      }}
    />
  );
}

// ---------- intake ----------

function Intake({
  busy,
  decoding,
  onDecode,
  onPlan,
  sectionRef,
  showTitle = true,
}: {
  busy: boolean;
  decoding: boolean;
  showTitle?: boolean;
  onDecode: (message: string) => Promise<void>;
  onPlan: (v: { from: string; to: string; revenue: number | null }) => Promise<void>;
  sectionRef?: React.RefObject<HTMLElement | null>;
}) {
  // Draft restores from this phone on re-entry and saves on every
  // change. Nothing here clears on unmount/exit — only a saved load or
  // the explicit Clear draft button clears it.
  const [draft, setDraft] = useState<IntakeDraft>(readDraft);
  const { mode, message, from, to, revenue } = draft;
  const [error, setError] = useState("");
  const [pasteNote, setPasteNote] = useState("");
  useEffect(() => {
    saveDraft(draft);
  }, [draft]);
  const patchDraft = (patch: Partial<IntakeDraft>) =>
    setDraft((d) => ({ ...d, ...patch }));
  const setMode = (mode: IntakeDraft["mode"]) => patchDraft({ mode });
  const setMessage = (message: string) => patchDraft({ message });
  const setFrom = (from: string) => patchDraft({ from });
  const setTo = (to: string) => patchDraft({ to });
  const setRevenue = (revenue: string) => patchDraft({ revenue });
  const hasDraft = !!(message.trim() || from.trim() || to.trim() || revenue.trim());

  // Multiple pastes combine: pasting again appends the new chunk below
  // the old text instead of replacing it, so a pickup fragment, a
  // delivery fragment, and a pay fragment can arrive in any order.
  // An identical chunk already in the draft is not duplicated.
  const onPasteMessage = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const chunk = e.clipboardData.getData("text");
    if (!chunk.trim() || !message.trim()) return; // first paste: native
    e.preventDefault();
    if (message.includes(chunk.trim())) {
      setPasteNote("Already in draft — not duplicated.");
      return;
    }
    const combined = `${message.replace(/\s+$/, "")}\n\n---\n${chunk.trim()}`;
    if (combined.length > 30000) {
      // Never silently truncate a pasted chunk: keep the draft as-is
      // and say why the new chunk was not added.
      setPasteNote("Draft full (30,000 chars) — chunk not added. Trim old text first.");
      return;
    }
    setMessage(combined);
    setPasteNote("Added. Chunks combine into one load.");
    setError("");
  };

  const body = (
    <>
      {/* iOS segmented control */}
      <div
        className="mb-4 flex rounded-[10px] bg-[var(--fill)] p-[2px]"
        role="group"
        aria-label="Load entry mode"
      >
        {(["paste", "manual"] as const).map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={mode === m}
            className={`min-h-11 flex-1 rounded-[8px] text-[14px] font-semibold ${
              mode === m
                ? "bg-[var(--surface)] text-[var(--text)] shadow-sm"
                : "text-[var(--dim)]"
            }`}
            onClick={() => setMode(m)}
          >
            {m === "paste" ? "Paste" : "Manual"}
          </button>
        ))}
      </div>

      {mode === "paste" ? (
        <>
          <Field label="Dispatch message">
            <textarea
              {...FIELDS.decodeMessage.message}
              aria-label="carrier dispatch message. Paste again to add another chunk; chunks combine."
              className={`${inputCls} min-h-32 resize-y leading-relaxed`}
              placeholder="Paste message… paste again to add more"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onPaste={onPasteMessage}
            />
          </Field>
          <div className="mt-1 flex min-h-11 items-center justify-between gap-3">
            <p className="tnum min-w-0 text-[13px] text-[var(--dim)]" role="status">
              {pasteNote ||
                (message.trim()
                  ? `Draft saved on phone · ${message.length.toLocaleString()} chars`
                  : "Draft saves on phone as you paste.")}
            </p>
            {hasDraft && (
              <button
                type="button"
                aria-label="Clear draft"
                className="min-h-11 shrink-0 rounded-full px-3 text-[14px] font-semibold text-[var(--danger)]"
                onClick={() => {
                  setDraft(EMPTY_DRAFT);
                  setPasteNote("");
                  setError("");
                }}
              >
                Clear draft
              </button>
            )}
          </div>
          {error && <p className="mt-2 text-[15px] text-[var(--danger)]">{error}</p>}
          <button
            type="button"
            disabled={busy}
            className={`${btnPrimary} mt-4 w-full`}
            onClick={async () => {
              if (!message.trim()) { setError("Paste message first."); return; }
              if (message.length > 30000) {
                setError("Too long — trim old chunks. Draft kept.");
                return;
              }
              setError("");
              try {
                await onDecode(message.trim());
                // Saved as a load: only now does the paste draft clear.
                setMessage("");
                setPasteNote("");
              } catch { /* toast shows the failure; draft stays saved */ }
            }}
          >
            {decoding ? "Preplanning…" : "Preplan"}
          </button>
        </>
      ) : (
        <>
          <div className="grid gap-4">
            <Field label="From">
              <input {...FIELDS.planRoute.from} aria-label="From, in the USA, Canada, or Mexico" className={inputCls} placeholder="Dunn, NC" value={from} onChange={(e) => setFrom(e.target.value)} />
            </Field>
            <Field label="To">
              <input {...FIELDS.planRoute.to} aria-label="To, in the USA, Canada, or Mexico" className={inputCls} placeholder="Kansas City, MO" value={to} onChange={(e) => setTo(e.target.value)} />
            </Field>
            <Field label="Est. pay $">
              <input {...FIELDS.planRoute.revenue} aria-label="Estimated pay in dollars, optional" className={inputCls} inputMode="decimal" placeholder="2450" value={revenue} onChange={(e) => setRevenue(e.target.value)} />
            </Field>
          </div>
          <div className="mt-1 flex min-h-11 items-center justify-between gap-3">
            <p className="min-w-0 text-[13px] text-[var(--dim)]" role="status">
              {hasDraft ? "Draft saved on phone." : "Draft saves on phone as you type."}
            </p>
            {hasDraft && (
              <button
                type="button"
                aria-label="Clear draft"
                className="min-h-11 shrink-0 rounded-full px-3 text-[14px] font-semibold text-[var(--danger)]"
                onClick={() => {
                  setDraft(EMPTY_DRAFT);
                  setPasteNote("");
                  setError("");
                }}
              >
                Clear draft
              </button>
            )}
          </div>
          {error && <p className="mt-2 text-[15px] text-[var(--danger)]">{error}</p>}
          <button
            type="button"
            disabled={busy}
            className={`${btnPrimary} mt-4 w-full`}
            onClick={async () => {
              if (!from.trim() || !to.trim()) { setError("Enter From + To."); return; }
              const rev = parseMoney(revenue);
              if (rev != null && Number.isNaN(rev)) { setError("Est. pay: number only."); return; }
              setError("");
              try {
                await onPlan({ from: from.trim(), to: to.trim(), revenue: rev });
                setFrom(""); setTo(""); setRevenue("");
              } catch { /* keep the entries */ }
            }}
          >
            {busy ? "Routing…" : "Route"}
          </button>
        </>
      )}
    </>
  );
  return showTitle ? (
    <Section title="Preplan" icon={<TruckHeadLogo className="h-7 w-7" />} sectionRef={sectionRef}>
      {body}
    </Section>
  ) : (
    <section ref={sectionRef} aria-label="Preplan" className="mt-5 scroll-mt-4">
      {body}
    </section>
  );
}

// ---------- load detail ----------

function LoadDetail({
  load,
  settings,
  busy,
  refreshingWx,
  refreshingStops,
  refreshingNews,
  swapping,
  weatherRef,
  onUpdate,
  onRefreshWx,
  onRefreshStops,
  onRefreshNews,
  onSwapRoute,
}: {
  load: Load;
  settings: Settings;
  busy: boolean;
  refreshingWx: boolean;
  refreshingStops: boolean;
  refreshingNews: boolean;
  swapping: boolean;
  weatherRef?: React.RefObject<HTMLElement | null>;
  onUpdate: (v: { pickupPlace: string; deliveryPlace: string; revenue: number | null }) => void;
  onRefreshWx: () => void;
  onRefreshStops: () => void;
  onRefreshNews: () => void;
  onSwapRoute: () => void;
}) {
  const d = load.decoded;
  const route = load.route;
  const [editing, setEditing] = useState(false);
  const [pickup, setPickup] = useState(d.pickupPlace ?? "");
  const [delivery, setDelivery] = useState(d.deliveryPlace ?? "");
  const [revenue, setRevenue] = useState(load.revenue != null ? String(load.revenue) : "");
  const [editError, setEditError] = useState("");

  const { estRevenue, shownRevenue, totalMiles, perMile, verdict } = loadMath(load, settings);
  const fuelGallons = settings.mpg > 0 && totalMiles > 0 ? totalMiles / settings.mpg : null;
  const dieselPrice = settings.fuelPrice > 0 ? settings.fuelPrice : (load.diesel?.price ?? 0);
  const fuelCost = fuelGallons != null && dieselPrice > 0 ? fuelGallons * dieselPrice : null;
  const netAfterFuel = shownRevenue != null && fuelCost != null ? shownRevenue - fuelCost : null;
  const perDriveHour =
    shownRevenue != null && route && !route.error && route.driveMinutes > 0
      ? shownRevenue / (route.driveMinutes / 60)
      : null;

  const facts: Array<[string, string]> = [];
  if (d.loadId) facts.push(["Load", d.loadId]);
  if (d.pickupName) facts.push(["Pickup", d.pickupName]);
  if (d.pickupTime) facts.push(["Pickup appt", d.pickupTime]);
  if (d.deliveryName) facts.push(["Delivery", d.deliveryName]);
  if (d.deliveryTime) facts.push(["Delivery appt", d.deliveryTime]);
  if (d.commodity) facts.push(["Commodity", d.commodity]);
  if (d.weightLbs != null) facts.push(["Weight", `${d.weightLbs.toLocaleString()} lb`]);
  if (d.trailer) facts.push(["Trailer", d.trailer]);
  if (d.temperature) facts.push(["Reefer", d.temperature]);
  if (d.loadedMiles != null) facts.push(["Loaded mi", String(d.loadedMiles)]);
  if (d.deadheadMiles != null) facts.push(["Deadhead mi", String(d.deadheadMiles)]);

  const jump=(id:string)=>document.getElementById(id)?.scrollIntoView({behavior:"smooth",block:"start"});
  return (
    <>
      <div className="sticky top-0 z-10 -mx-1 mt-4 flex gap-2 overflow-x-auto bg-[var(--glass)] px-1 py-2" aria-label="Jump to">
        {[["Pay","sec-pay"],["Hours","sec-hours"],["Weather","sec-weather"],["Parking","sec-parking"],["Roads","sec-road-news"],["Steps","sec-directions"]].map(([label,id])=>(
          <button key={id} type="button" onClick={()=>jump(id)} className="min-h-11 shrink-0 rounded-full bg-[var(--fill)] px-4 text-[15px] font-semibold">{label}</button>
        ))}
      </div>
      {(verdict || perMile != null) && (
        <p className="mt-3 rounded-[20px] bg-[var(--surface2)] px-4 py-3 text-[17px] font-semibold">
          {verdict
            ? verdict==="Worth it"?"Take it — pay clears your minimum.":verdict==="Marginal"?"Think — pay is close to your minimum.":"Pass — pay is under your minimum."
            : `$${perMile!.toFixed(2)}/mi — set Min $/mi in Settings for Take / Pass.`}
          {netAfterFuel!=null?` Net after fuel ${money(netAfterFuel)}.`:""}
        </p>
      )}
      <Section
        title="Pay"
        icon={<Icon d={I.dollar} />}
        action={
          <button type="button" className={btnPlain} aria-label={editing ? "Close edit" : "Edit pickup, delivery, estimated pay"} onClick={() => setEditing((v) => !v)}>
            {editing ? "Close" : "Edit"}
          </button>
        }
      >
        {route?.error && (
          <p className="mb-3 flex gap-2 rounded-[16px] bg-[var(--surface2)] px-4 py-3 text-[15px] text-[var(--danger)]">
            <Icon d={I.alert} className="mt-0.5 h-5 w-5 shrink-0" />
            {route.error}
          </p>
        )}
        {!route && (
          <p className="mb-3 text-[15px] text-[var(--dim)]">Add pickup + delivery in Edit.</p>
        )}

        {/* The four numbers that decide the load. */}
        <div className="grid grid-cols-2 gap-2.5">
          <Stat label="Est. pay" value={shownRevenue != null ? money(shownRevenue) : "—"} accent />
          <Stat
            label={settings.units === "km" ? "$/km" : "$/mi"}
            value={perMile != null ? `$${(settings.units === "km" ? perMile / 1.60934 : perMile).toFixed(2)}` : "—"}
          />
          <Stat label={settings.units === "km" ? "Km" : "Miles"} value={route && !route.error ? fmtDist(route.miles, settings.units).replace(/ (mi|km)$/, "") : "—"} />
          <Stat label="Drive" value={route && !route.error ? fmtDur(route.driveMinutes) : "—"} />
        </div>

        <Card className="mt-2.5">
          {verdict ? (
            <p className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <VerdictPill verdict={verdict} />
              <span className="tnum text-[15px] text-[var(--dim)]">
                ${(settings.units === "km" ? (perMile ?? 0) / 1.60934 : (perMile ?? 0)).toFixed(2)}/${settings.units === "km" ? "km" : "mi"} · min ${settings.targetRatePerMile.toFixed(2)}/mi
                {totalMiles > (route && !route.error ? route.miles : 0) ? " · incl. deadhead" : ""}
              </span>
            </p>
          ) : (
            <p className="text-[15px] text-[var(--dim)]">
              {shownRevenue == null ? "Add est. pay + Min $/mi." : "Set Min $/mi in Settings."}
            </p>
          )}
          <dl className="mt-3 divide-y divide-[var(--border)] border-t border-[var(--border)]">
            <Row
              label="Fuel"
              value={
                fuelCost != null
                  ? `${money(fuelCost)} · ${fuelGallons?.toFixed(0)} gal @ $${dieselPrice.toFixed(2)}${settings.fuelPrice > 0 ? "" : " EIA avg"}`
                  : "Set MPG + diesel"
              }
            />
            <Row label="Net" value={netAfterFuel != null ? money(netAfterFuel) : "—"} strong />
            <Row label="$/drive hr" value={perDriveHour != null ? money(perDriveHour) : "—"} />
            <Row
              label="ETA"
              value={(() => {
                const e = etaInfo(load, settings);
                return e ? `${e.text} · ${e.label}` : "—";
              })()}
            />
            <Row
              label="Tolls"
              value={route && !route.error ? (route.hasToll ? "Yes" : "None") : "—"}
            />
            {route && !route.error && route.crossCheck && (
              <Row
                label="Route check"
                value={`OSRM car ${fmtDist(route.crossCheck.osrmMiles, settings.units)} · ${fmtDur(route.crossCheck.osrmMinutes)}${Math.abs(route.crossCheck.osrmMiles - route.miles) / route.miles > 0.07 ? " · routes disagree — verify" : ""}`}
              />
            )}
            {route?.backup && (
              <div className="flex items-center justify-between gap-4 py-2.5">
                <dt className="text-[15px] text-[var(--dim)]">Backup</dt>
                <dd className="flex items-center gap-2">
                  <span className="tnum text-[15px] font-medium">
                    {fmtDist(route.backup.miles, settings.units)} · {fmtDur(route.backup.driveMinutes)}
                    {route.backup.hasToll ? " · tolls" : " · no tolls"}
                  </span>
                  <button
                    type="button"
                    disabled={swapping}
                    aria-label="Use backup route"
                    className="min-h-11 rounded-full bg-[var(--fill)] px-3 text-[14px] font-semibold text-[var(--accent)] disabled:opacity-40"
                    onClick={onSwapRoute}
                  >
                    {swapping ? "…" : "Use"}
                  </button>
                </dd>
              </div>
            )}
          </dl>
          {load.revenue == null && estRevenue == null && (
            <p className="mt-3 text-[14px] text-[var(--dim)]">No est. pay in message.</p>
          )}
          {estRevenue != null && (
            <p className="mt-3 text-[14px] text-[var(--dim)]">
              Est. ${settings.ratePerMile.toFixed(2)}/mi
            </p>
          )}
        </Card>

        {facts.length > 0 && (
          <Card className="mt-2.5 py-2.5">
            <dl className="divide-y divide-[var(--border)]">
              {facts.map(([k, v]) => (
                <Row key={k} label={k} value={v} />
              ))}
            </dl>
            {d.notes && <p className="py-2.5 text-[15px] text-[var(--dim)]">{d.notes}</p>}
          </Card>
        )}
        {facts.length === 0 && d.notes && (
          <p className="mt-3 px-1 text-[15px] text-[var(--dim)]">{d.notes}</p>
        )}

        {editing && (
          <Card className="mt-2.5">
            <div className="grid gap-4">
              <Field label="Pickup">
                <input {...FIELDS.updateLoad.pickupPlace} aria-label="Pickup place, in the USA, Canada, or Mexico" className={inputCls} value={pickup} onChange={(e) => setPickup(e.target.value)} />
              </Field>
              <Field label="Delivery">
                <input {...FIELDS.updateLoad.deliveryPlace} aria-label="Delivery place, in the USA, Canada, or Mexico" className={inputCls} value={delivery} onChange={(e) => setDelivery(e.target.value)} />
              </Field>
              <Field label="Est. pay $">
                <input {...FIELDS.updateLoad.revenue} aria-label="Revenue dollars" className={inputCls} inputMode="decimal" value={revenue} onChange={(e) => setRevenue(e.target.value)} />
              </Field>
            </div>
            {editError && <p className="mt-2 text-[15px] text-[var(--danger)]">{editError}</p>}
            <button
              type="button"
              disabled={busy || !pickup.trim() || !delivery.trim()}
              className={`${btnPrimary} mt-4 w-full`}
              onClick={() => {
                const rev = parseMoney(revenue);
                if (rev != null && Number.isNaN(rev)) {
                  setEditError("Est. pay: number only.");
                  return;
                }
                setEditError("");
                onUpdate({ pickupPlace: pickup.trim(), deliveryPlace: delivery.trim(), revenue: rev });
              }}
            >
              {busy ? "Saving…" : "Save"}
            </button>
          </Card>
        )}
      </Section>

      {route && !route.error && (
        <>
          <DestinationSection load={load} settings={settings} />
          <EldPlanner
            key={`${settings.driveLeftHrs}-${settings.shiftLeftHrs}-${settings.cycleLeftHrs}-${settings.sinceBreakHrs}`}
            load={load}
            settings={settings}
          />
          <WeatherSection
            load={load}
            settings={settings}
            refreshing={refreshingWx}
            onRefresh={onRefreshWx}
            sectionRef={weatherRef}
          />
          <NewsSection load={load} refreshing={refreshingNews} onRefresh={onRefreshNews} />
          <StopsSection
            load={load}
            settings={settings}
            refreshing={refreshingStops}
            onRefresh={onRefreshStops}
          />
          <DirectionsSection load={load} settings={settings} />
        </>
      )}
    </>
  );
}

function Stat({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className="rounded-[20px] bg-[var(--surface2)] p-4">
      <p className="text-[13px] font-medium text-[var(--dim)]">{label}</p>
      <p
        className={`tnum mt-0.5 truncate text-[32px] leading-tight font-bold tracking-tight ${
          accent ? "text-[var(--accent)]" : ""
        }`}
      >
        {value}
      </p>
    </div>
  );
}

// ---------- destination: link out, never scrape reviews ----------

function DestinationSection({ load, settings }: { load: Load; settings: Settings }) {
  const d = load.decoded;
  const dest = d.deliveryName
    ? `${d.deliveryName} ${d.deliveryPlace ?? ""}`.trim()
    : (d.deliveryPlace ?? "");
  if (!dest) return null;
  const lastStop = load.stops[load.stops.length - 1];
  const parking = lastStop?.parking[0];
  const destLat = load.route?.to.lat ?? null;
  const destLng = load.route?.to.lng ?? null;
  const parkingFromDest =
    parking && destLat != null && destLng != null
      ? (() => {
          const R = 3959;
          const dLat = ((parking.lat - destLat) * Math.PI) / 180;
          const dLng = ((parking.lng - destLng) * Math.PI) / 180;
          const a =
            Math.sin(dLat / 2) ** 2 +
            Math.cos((destLat * Math.PI) / 180) * Math.cos((parking.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
          return 2 * R * Math.asin(Math.sqrt(a));
        })()
      : null;
  const link = (label: string, query: string, aria: string) => (
    <a
      className="flex min-h-11 min-w-0 items-center justify-end truncate text-right text-[15px] font-medium text-[var(--accent)]"
      href={mapsSearchUrl(query)}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={aria}
    >
      {label} ↗
    </a>
  );
  const row = (label: string, value: React.ReactNode) => (
    <div className="flex min-h-11 items-center justify-between gap-3 py-2">
      <span className="shrink-0 text-[14px] text-[var(--dim)]">{label}</span>
      {value}
    </div>
  );
  return (
    <Section title="Destination" icon={<Icon d={I.pin} />}>
      <Card>
        {row("Rating / reviews", link("Maps", dest, `Open ${dest} in maps for rating and reviews`))}
        {row(
          "Apple Maps",
          <a
            className="flex min-h-11 items-center text-[15px] font-medium text-[var(--accent)]"
            href={`https://maps.apple.com/?q=${encodeURIComponent(dest)}`}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open ${dest} in Apple Maps`}
          >
            Open ↗
          </a>,
        )}
        {row(
          "Parking",
          parking
            ? link(
                parkingFromDest != null
                  ? `${parking.name} · ${fmtDist(parkingFromDest, settings.units)} away`
                  : parking.name,
                `${parking.name} ${parking.lat},${parking.lng}`,
                `Nearest found parking: ${parking.name}. Open in maps.`,
              )
            : link("Search", `truck parking near ${dest}`, "Search truck parking near destination in maps"),
        )}
        {row("Overnight", link("Search", `truck stop overnight parking near ${dest}`, "Search overnight truck parking near destination in maps"))}
        {row("Restrooms", link("Search", `truck stop restrooms near ${dest}`, "Search truck stops with restrooms near destination in maps"))}
        {row(
          "Dock / gate",
          <span className="min-w-0 truncate text-right text-[15px]">{d.notes ?? "—"}</span>,
        )}
        {d.deliveryTime &&
          row("Appt", <span className="tnum text-[15px] font-medium">{d.deliveryTime}</span>)}
      </Card>
    </Section>
  );
}

// ---------- ELD + stops ----------

function EldPlanner({ load, settings }: { load: Load; settings: Settings }) {
  const route = load.route;
  const [departure, setDeparture] = useState(() => {
    const now = new Date();
    now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
    return now.toISOString().slice(0, 16);
  });
  const [driveLeft, setDriveLeft] = useState(String(settings.driveLeftHrs));
  const [shiftLeft, setShiftLeft] = useState(String(settings.shiftLeftHrs));
  const [sinceBreak, setSinceBreak] = useState(String(settings.sinceBreakHrs));
  const [cycleLeft, setCycleLeft] = useState(String(settings.cycleLeftHrs));

  const eldError =
    driveLeft.trim() === "" || shiftLeft.trim() === "" || sinceBreak.trim() === "" || cycleLeft.trim() === ""
      ? "Enter clock hours."
      : [driveLeft, shiftLeft, sinceBreak, cycleLeft].some((v) => Number.isNaN(Number(v)) || Number(v) < 0)
        ? "Hours only, e.g. 6.5"
        : "";
  const plan = useMemo(() => {
    if (!route || route.error) return null;
    return planEld(
      route.driveMinutes,
      route.miles,
      Math.min(settings.driveLimitHrs, Math.max(0, Number(driveLeft) || 0)),
      Math.min(settings.shiftLimitHrs, Math.max(0, Number(shiftLeft) || 0)),
      Math.min(settings.breakAfterHrs, Math.max(0, Number(sinceBreak) || 0)),
      Math.min(settings.cycleLimitHrs, Math.max(0, Number(cycleLeft) || 0)),
      settings,
    );
  }, [route, driveLeft, shiftLeft, sinceBreak, cycleLeft, settings]);

  if (!route || route.error || !plan) return null;
  const parsedDepart = new Date(departure);
  const departAt = Number.isNaN(parsedDepart.getTime()) ? new Date() : parsedDepart;
  const arriveAt = new Date(departAt.getTime() + plan.totalMinutes * 60000);
  const destTz = destinationTimeZone(load);
  const sun = destTz ? destinationSun(load, arriveAt) : null;
  const resets = plan.stops.filter((s) => s.kind === "reset" || s.kind === "restart").length;
  const breaks = plan.stops.filter((s) => s.kind === "break").length;

  const wxNear = (mile: number) =>
    load.weather.find(
      (w) => Math.abs(w.milesFromStart - mile) <= 120 && (w.alerts.length > 0 || (w.precipChance ?? 0) >= 60),
    );

  return (
    <Section title="Hours" icon={<Icon d={I.clock} />}>
      <Card>
        <p className="text-[13px] font-medium text-[var(--dim)]">
          Arrive · {destTz ? "destination time" : "your time"}
        </p>
        <p className="tnum text-[32px] leading-tight font-bold tracking-tight">
          {destTz ? fmtZonedDateTime(arriveAt, destTz) : fmtClock(arriveAt)}
        </p>
        <p className="tnum mt-1 text-[15px] text-[var(--dim)]">
          {fmtDur(plan.totalMinutes)} total · {fmtDur(route.driveMinutes)} drive
          {breaks ? ` · ${breaks} break${breaks > 1 ? "s" : ""}` : ""}
          {resets ? ` · ${resets} reset${resets > 1 ? "s" : ""}` : ""}
        </p>
        {load.decoded.deliveryTime && (
          <p className="mt-2 text-[15px] text-[var(--dim)]">
            Appt:{" "}
            <span className="font-semibold text-[var(--text)]">{load.decoded.deliveryTime}</span>
          </p>
        )}

        {sun && destTz && (
          <div className="mt-4" aria-label="Sun times at destination on arrival day">
            <p className="text-[13px] font-medium text-[var(--dim)]">
              Sun at destination ·{" "}
              {arriveAt.toLocaleDateString("en-US", {
                weekday: "short", month: "short", day: "numeric", timeZone: destTz,
              })}
            </p>
            <div className="mt-2 grid grid-cols-2 gap-2.5">
              <div className="rounded-[16px] bg-[var(--fill)] p-3">
                <p className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--dim)]">
                  <Icon d={I.sunrise} className="h-4.5 w-4.5 text-[var(--warn)]" />
                  Sunrise
                </p>
                <p className="tnum mt-1 text-[20px] leading-tight font-bold tracking-tight">
                  {sun.sunrise ? fmtZonedTime(sun.sunrise, destTz) : "—"}
                </p>
                <p className="tnum mt-0.5 text-[13px] text-[var(--dim)]">
                  First light {sun.dawn ? fmtZonedTime(sun.dawn, destTz) : "—"}
                </p>
              </div>
              <div className="rounded-[16px] bg-[var(--fill)] p-3">
                <p className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--dim)]">
                  <Icon d={I.sunset} className="h-4.5 w-4.5 text-[var(--warn)]" />
                  Sunset
                </p>
                <p className="tnum mt-1 text-[20px] leading-tight font-bold tracking-tight">
                  {sun.sunset ? fmtZonedTime(sun.sunset, destTz) : "—"}
                </p>
                <p className="tnum mt-0.5 text-[13px] text-[var(--dim)]">
                  Last light {sun.dusk ? fmtZonedTime(sun.dusk, destTz) : "—"}
                </p>
              </div>
            </div>
            <p className="tnum mt-2 text-[13px] text-[var(--dim)]">
              {sun.daylightMinutes != null
                ? `Daylight ${fmtDur(sun.daylightMinutes)} · `
                : "No sunrise/sunset that day · "}
              Calculated offline
            </p>
          </div>
        )}

        <div className="mt-5 grid grid-cols-2 gap-4">
          <div className="col-span-2">
            <Field label="Depart">
              <input aria-label="Departure time" type="datetime-local" className={inputCls} value={departure} onChange={(e) => setDeparture(e.target.value)} />
            </Field>
          </div>
          <Field label={`Drive left / ${settings.driveLimitHrs}h`}>
            <input aria-label="Drive hours left" className={inputCls} inputMode="decimal" value={driveLeft} onChange={(e) => setDriveLeft(e.target.value)} />
          </Field>
          <Field label={`Shift left / ${settings.shiftLimitHrs}h`}>
            <input aria-label="Shift hours left" className={inputCls} inputMode="decimal" value={shiftLeft} onChange={(e) => setShiftLeft(e.target.value)} />
          </Field>
          <Field label="Since break h">
            <input aria-label="Hours driven since last break" className={inputCls} inputMode="decimal" value={sinceBreak} onChange={(e) => setSinceBreak(e.target.value)} />
          </Field>
          <Field label={`Cycle left / ${settings.cycleLimitHrs}h`}>
            <input aria-label="Cycle hours left" className={inputCls} inputMode="decimal" value={cycleLeft} onChange={(e) => setCycleLeft(e.target.value)} />
          </Field>
        </div>
        {eldError && <p className="mt-2 text-[15px] text-[var(--danger)]">{eldError}</p>}

        <ol className="mt-6">
          {plan.segments.map((seg, i) => {
            const at = new Date(departAt.getTime() + seg.startMin * 60000);
            const isStop = seg.kind !== "drive";
            const trouble = isStop ? wxNear(seg.milesAtEnd) : undefined;
            const pt = isStop ? pointAtMile(route.shape, route.miles, seg.milesAtEnd) : null;
            return (
              <li key={i} className="relative flex gap-3.5 pb-4 last:pb-0">
                <div className="flex flex-col items-center">
                  <span
                    className="mt-1.5 h-3 w-3 shrink-0 rounded-full ring-4 ring-[var(--surface2)]"
                    style={{
                      background:
                        seg.kind === "drive"
                          ? "var(--accent)"
                          : seg.kind === "break"
                            ? "var(--warn-fill)"
                            : "var(--danger-fill)",
                    }}
                  />
                  <span className="w-px flex-1 bg-[var(--border)]" aria-hidden="true" />
                </div>
                <div className="min-w-0 flex-1 pb-1">
                  <p className="tnum text-[15px]">
                    <span className="font-semibold">{fmtClock(at)}</span>
                    <span className="text-[var(--dim)]"> · {fmtDist(seg.milesAtStart, settings.units)}</span>
                  </p>
                  <p className={`text-[15px] ${isStop ? "font-semibold" : "text-[var(--dim)]"}`}>{seg.note}</p>
                  {trouble && (
                    <p className="mt-1 flex gap-1.5 text-[15px] text-[var(--danger)]">
                      <Icon d={I.alert} className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>
                        {trouble.label}:{" "}
                        {trouble.alerts[0] ?? `${trouble.precipChance}% precip`}
                      </span>
                    </p>
                  )}
                  {pt && (
                    <a
                      className="mt-2 inline-flex min-h-11 items-center gap-1.5 rounded-[12px] bg-[var(--fill)] px-3.5 text-[15px] font-semibold text-[var(--accent)]"
                      href={mapsSearchUrl(`truck stop near ${pt[1]},${pt[0]}`)}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <Icon d={I.pin} className="h-4.5 w-4.5" />
                      Truck stops
                    </a>
                  )}
                </div>
              </li>
            );
          })}
          <li className="relative flex gap-3.5">
            <div className="flex flex-col items-center">
              <span
                className="mt-1.5 h-3 w-3 shrink-0 rounded-full ring-4 ring-[var(--surface2)]"
                style={{ background: "var(--ok-fill)" }}
              />
            </div>
            <div>
              <p className="tnum text-[15px]">
                <span className="font-semibold">
                  {destTz ? fmtZonedDateTime(arriveAt, destTz) : fmtClock(arriveAt)}
                </span>
                <span className="text-[var(--dim)]"> · {fmtDist(route.miles, settings.units)}</span>
              </p>
              <p className="text-[15px] font-semibold">Arrive {route.to.label}</p>
            </div>
          </li>
        </ol>
        <p className="mt-4 text-[13px] text-[var(--dim)]">No traffic/dock time. Pad ETA.</p>
      </Card>
    </Section>
  );
}

// ---------- weather ----------

function WeatherSection({
  load,
  settings,
  refreshing,
  onRefresh,
  sectionRef,
}: {
  load: Load;
  settings: Settings;
  refreshing: boolean;
  onRefresh: () => void;
  sectionRef?: React.RefObject<HTMLElement | null>;
}) {
  return (
    <Section
      title="Weather"
      icon={<Icon d={I.cloud} />}
      sectionRef={sectionRef}
      action={
        <button
          type="button"
          disabled={refreshing}
          className={btnPlain}
          onClick={onRefresh}
        >
          <Icon d={I.refresh} className="h-4 w-4" />
          {refreshing ? "…" : "Refresh"}
        </button>
      }
    >
      {load.weather.length === 0 ? (
        <Card>
          <p className="text-[15px] text-[var(--dim)]">No weather.</p>
        </Card>
      ) : (
        <div className="grid grid-cols-2 gap-2.5">
          {load.weather.map((w, i) => {
            const trouble = w.alerts.length > 0 || (w.precipChance ?? 0) >= 60;
            return (
              <div
                key={i}
                className={`rounded-[20px] p-4 ${i === load.weather.length - 1 && load.weather.length % 2 === 1 ? "col-span-2" : ""} ${
                  trouble
                    ? "bg-[color-mix(in_srgb,var(--danger-fill)_10%,var(--surface2))]"
                    : "bg-[var(--surface2)]"
                }`}
              >
                <p className="truncate text-[15px] font-semibold">{w.label}</p>
                <p className="tnum text-[13px] text-[var(--dim)]">
                  {fmtDist(w.milesFromStart, settings.units)} ·{" "}
                  {w.etaHours < 1 ? "now" : `in ~${Math.round(w.etaHours)}h`}
                </p>
                {w.error ? (
                  <p className="mt-2 text-[14px] text-[var(--dim)]">{w.error}</p>
                ) : (
                  <>
                    <p className="tnum mt-2 text-[34px] leading-none font-light tracking-tight">
                      {w.temperature != null ? fmtTemp(w.temperature, settings.tempUnit).replace(/°[FC]$/, "°") : "—"}
                      <span className="text-[17px] text-[var(--dim)]">{settings.tempUnit}</span>
                    </p>
                    <p className="mt-1.5 text-[15px] font-medium">{w.description}</p>
                    <p className="tnum mt-0.5 text-[14px] text-[var(--dim)]">
                      {w.wind ?? ""}
                      {w.precipChance != null ? `${w.wind ? " · " : ""}${w.precipChance}% precip` : ""}
                    </p>
                    {w.alerts.map((a) => (
                      <p key={a} className="mt-2 flex gap-1.5 text-[14px] font-semibold text-[var(--danger)]">
                        <Icon d={I.alert} className="mt-0.5 h-4 w-4 shrink-0" />
                        {a}
                      </p>
                    ))}
                    {trouble && w.alerts.length === 0 && (
                      <p className="mt-2 text-[14px] font-semibold text-[var(--danger)]">
                        Heavy precip.
                      </p>
                    )}
                    {safeHref(w.sourceUrl) && (
                      <a
                        className="mt-1 inline-flex min-h-11 items-center text-[13px] font-medium text-[var(--accent)]"
                        href={safeHref(w.sourceUrl) ?? undefined}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {w.sourceTitle ?? "Source"} ↗
                      </a>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
      <p className="tnum mt-3 px-1 text-[13px] text-[var(--dim)]">
        At arrival time.{load.weatherAsOf ? ` ${fmtUpdated(load.weatherAsOf)}.` : ""}
        {(() => {
          const last = load.weather[load.weather.length - 1];
          return last?.checkTemp != null && last.temperature != null ? (
            <>
              {" "}
              Dest check: {last.checkSource} {fmtTemp(last.checkTemp, settings.tempUnit)} vs{" "}
              {last.sourceTitle ?? "official"} {fmtTemp(last.temperature, settings.tempUnit)}
              {Math.abs(last.checkTemp - last.temperature) >= 8
                ? " — sources disagree, plan for worse."
                : "."}
            </>
          ) : null;
        })()}
      </p>
    </Section>
  );
}


// ---------- road news ----------

const NEWS_LABEL: Record<Load["news"][number]["kind"], string> = {
  accident: "Accident",
  construction: "Construction",
  hazard: "Hazard",
  closure: "Closure",
  other: "Road",
};

function NewsSection({
  load,
  refreshing,
  onRefresh,
}: {
  load: Load;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const inUs =
    load.route?.from.country === "us" ||
    load.route?.to.country === "us" ||
    load.weather.some((w) => w.sourceTitle === "NWS");
  return (
    <Section
      title="Road news"
      icon={<Icon d={I.alert} />}
      action={
        <button type="button" disabled={refreshing} className={btnPlain} onClick={onRefresh}>
          <Icon d={I.refresh} className="h-4 w-4" />
          {refreshing ? "…" : "Refresh"}
        </button>
      }
    >
      <Card className="py-2.5">
        {(load.newsChecked ?? []).length > 0 && (
          <p className="pt-2 text-[13px] text-[var(--dim)]">
            Checked: {(load.newsChecked ?? []).join(" · ")}
          </p>
        )}
        {load.news.length === 0 ? (
          <p className="py-2 text-[15px] text-[var(--dim)]">
            {load.newsAsOf ? "No route news found." : "No route news yet — Refresh."}
          </p>
        ) : (
          <ul className="divide-y divide-[var(--border)]">
            {load.news.map((n, i) => (
              <li key={i} className="py-2.5">
                <p className="text-[15px] leading-snug">
                  <span className="font-semibold text-[var(--danger)]">{NEWS_LABEL[n.kind]}: </span>
                  {n.text}
                </p>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px]">
                  <span
                    className="rounded-full px-2 py-0.5 font-semibold"
                    style={{
                      background: "var(--fill)",
                      color:
                        n.confidence === "high"
                          ? "var(--ok)"
                          : n.confidence === "medium"
                            ? "var(--warn)"
                            : "var(--dim)",
                    }}
                  >
                    {n.confidence === "high"
                      ? "High confidence"
                      : n.confidence === "medium"
                        ? "Medium confidence"
                        : "Low confidence"}
                    {(n.sources ?? []).length > 1 ? ` · ${(n.sources ?? []).length} sources` : ""}
                  </span>
                  {((n.sources ?? []).length > 0
                    ? n.sources
                    : n.sourceUrl
                      ? [{ title: n.sourceTitle ?? "Source", url: n.sourceUrl }]
                      : []
                  ).map((src, j) =>
                    safeHref(src.url) ? (
                      <a
                        key={j}
                        className="inline-flex min-h-11 items-center font-medium text-[var(--accent)]"
                        href={safeHref(src.url) ?? undefined}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {src.title} ↗
                      </a>
                    ) : (
                      <span key={j} className="text-[var(--dim)]">{src.title}</span>
                    ),
                  )}
                </p>
              </li>
            ))}
          </ul>
        )}
        <p className="tnum pt-2 text-[13px] text-[var(--dim)]">
          {load.newsAsOf ? `${fmtUpdated(load.newsAsOf)}${isStale(load.newsAsOf, 120) ? " · stale — refresh" : ""}. ` : ""}
          {load.news.some((n) => n.confidence === "low") ? "Low-confidence items unconfirmed. " : ""}
          {inUs && (
            <a
              className="font-medium text-[var(--accent)]"
              href="https://ops.fhwa.dot.gov/weather/resources/links.htm"
              target="_blank"
              rel="noopener noreferrer"
            >
              Road conditions ↗
            </a>
          )}
        </p>
      </Card>
    </Section>
  );
}

// ---------- stops: parking + backups, fuel, weigh ----------

function PoiLine({
  label,
  poi,
  searchQuery,
  units,
}: {
  label: string;
  poi: Load["stops"][number]["parking"][number] | undefined;
  searchQuery: string;
  units: Settings["units"];
}) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-3 py-2">
      <span className="shrink-0 text-[14px] text-[var(--dim)]">{label}</span>
      {poi ? (
        <a
          className="flex min-h-11 min-w-0 items-center justify-end truncate text-right text-[15px] font-medium text-[var(--accent)]"
          href={mapsSearchUrl(`${poi.name} ${poi.lat},${poi.lng}`)}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`${label}: ${poi.name}, ${fmtDist(poi.milesAway, units)} away. Open in maps.`}
        >
          {poi.name} · {fmtDist(poi.milesAway, units)} ↗
        </a>
      ) : (
        <a
          className="flex min-h-11 items-center text-[15px] font-medium text-[var(--accent)]"
          href={mapsSearchUrl(searchQuery)}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Search ${label.toLowerCase()} near this point in maps`}
        >
          Search ↗
        </a>
      )}
    </div>
  );
}

function StopsSection({
  load,
  settings,
  refreshing,
  onRefresh,
}: {
  load: Load;
  settings: Settings;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <Section
      title="Parking"
      icon={<Icon d={I.pin} />}
      action={
        <button type="button" disabled={refreshing} className={btnPlain} onClick={onRefresh}>
          <Icon d={I.refresh} className="h-4 w-4" />
          {refreshing ? "…" : "Refresh"}
        </button>
      }
    >
      {load.diesel && (
        <Card className="mb-2.5 py-3">
          <p className="tnum text-[15px]">
            Diesel avg{" "}
            <span className="font-bold">${load.diesel.price.toFixed(2)}/gal</span>{" "}
            <span className="text-[var(--dim)]">
              US ·{" "}
              <a
                className="font-medium text-[var(--accent)]"
                href={safeHref(load.diesel.sourceUrl) ?? undefined}
                target="_blank"
                rel="noopener noreferrer"
              >
                EIA ↗
              </a>{" "}
              · {load.diesel.asOf}
              {Date.now() - new Date(`${load.diesel.asOf}T00:00:00`).getTime() > 10 * 86400000
                ? " · stale"
                : ""}
              {settings.fuelPrice > 0 ? ` · yours $${settings.fuelPrice.toFixed(2)}` : ""}
            </span>
          </p>
          {(load.diesel.checks ?? []).length > 0 && (
            <p className="tnum mt-1.5 text-[13px] leading-relaxed text-[var(--dim)]">
              {(() => {
                // EIA is ONE source (US + regional series). Range uses only
                // regions the route crosses, from weather-point states.
                const padd: Record<string, string> = {
                  "North Carolina": "EIA East Coast", Virginia: "EIA East Coast",
                  "West Virginia": "EIA East Coast", Kentucky: "EIA Midwest",
                  Indiana: "EIA Midwest", Illinois: "EIA Midwest",
                  Missouri: "EIA Midwest", Tennessee: "EIA Gulf Coast",
                  Texas: "EIA Gulf Coast", Kansas: "EIA Midwest",
                  Nebraska: "EIA Midwest", Iowa: "EIA Midwest",
                  Minnesota: "EIA Midwest", Wisconsin: "EIA Midwest",
                  Michigan: "EIA Midwest", Ohio: "EIA Midwest",
                  Pennsylvania: "EIA East Coast", "New York": "EIA East Coast",
                  Georgia: "EIA East Coast", Florida: "EIA East Coast",
                  Colorado: "EIA Rocky Mtn", Wyoming: "EIA Rocky Mtn",
                  Utah: "EIA Rocky Mtn", Montana: "EIA Rocky Mtn",
                  California: "EIA West Coast", Oregon: "EIA West Coast",
                  Washington: "EIA West Coast", Arizona: "EIA West Coast",
                  Nevada: "EIA West Coast", Idaho: "EIA West Coast",
                };
                // Exact state = last comma part of a weather label, so
                // "Washington County, Illinois" is Illinois, not Washington.
                const statesOnRoute = new Set(
                  load.weather.map((w) => w.label.split(",").pop()?.trim() ?? ""),
                );
                const regions = new Set(
                  Object.entries(padd)
                    .filter(([state]) => statesOnRoute.has(state))
                    .map(([, region]) => region),
                );
                const relevant = (load.diesel.checks ?? []).filter(
                  (c) => regions.size === 0 || regions.has(c.label) || c.label.startsWith("FRED"),
                );
                const prices = [load.diesel.price, ...relevant.map((c) => c.price)];
                return `EIA regions on route (1 source): $${Math.min(...prices).toFixed(2)}–$${Math.max(...prices).toFixed(2)} · `;
              })()}
              {(load.diesel.checks ?? []).map((c, i) => (
                <span key={c.label}>
                  {i > 0 ? " · " : ""}
                  <a
                    className="font-medium text-[var(--accent)]"
                    href={safeHref(c.sourceUrl) ?? undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {c.label} ${c.price.toFixed(2)} ↗
                  </a>
                </span>
              ))}
            </p>
          )}
          {(load.route?.from.country === "ca" || load.route?.to.country === "ca") && (
            <p className="mt-1.5 text-[13px] text-[var(--dim)]">
              Canada:{" "}
              <a
                className="font-medium text-[var(--accent)]"
                href="https://natural-resources.canada.ca/domestic-international-markets/diesel-prices"
                target="_blank"
                rel="noopener noreferrer"
              >
                NRCan diesel ↗
              </a>
            </p>
          )}
        </Card>
      )}
      {load.stops.length === 0 ? (
        <Card>
          <p className="text-[15px] text-[var(--dim)]">{refreshing ? "Finding stops…" : "No stops yet."}</p>
        </Card>
      ) : (
        <div className="grid gap-2.5">
          {load.stops.map((area) => (
            <Card key={area.milesFromStart} className="py-3">
              <p className="truncate text-[15px] font-semibold">
                {area.label}{" "}
                <span className="tnum font-medium text-[var(--dim)]">
                  · {fmtDist(area.milesFromStart, settings.units)}
                  {load.route && !load.route.error && load.route.miles > 0
                    ? ` · ~${fmtDur((area.milesFromStart / load.route.miles) * load.route.driveMinutes)} drive`
                    : ""}
                </span>
              </p>
              <div className="mt-1 divide-y divide-[var(--border)]">
                <PoiLine label="Parking" poi={area.parking[0]} units={settings.units} searchQuery={`truck parking near ${area.lat},${area.lng}`} />
                <PoiLine label="Backup" poi={area.parking[1]} units={settings.units} searchQuery={`rest area near ${area.lat},${area.lng}`} />
                <PoiLine label="Fuel" poi={area.fuel[0]} units={settings.units} searchQuery={`truck stop diesel near ${area.lat},${area.lng}`} />
                <PoiLine label="Weigh" poi={area.weigh[0]} units={settings.units} searchQuery={`weigh station near ${area.lat},${area.lng}`} />
              </div>
            </Card>
          ))}
        </div>
      )}
      <p className="tnum mt-3 px-1 text-[13px] text-[var(--dim)]">
        {load.stopsAsOf ? `${fmtUpdated(load.stopsAsOf)}${isStale(load.stopsAsOf, 360) ? " · stale — refresh" : ""}. ` : ""}
        Parking not guaranteed — keep a backup, verify signs.
      </p>
    </Section>
  );
}

// ---------- directions ----------

/** GPX 1.1: the open route format offline nav apps (OsmAnd, Organic
 *  Maps, …) import. Track = truck route, waypoints = pickup, delivery,
 *  and found parking/fuel/weigh stops. Built on the phone from the saved
 *  load, so it works with no signal. */
function routeGpx(load: Load): string | null {
  const route = load.route;
  if (!route || route.error || route.shape.length < 2) return null;
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const wpt = (lat: number, lng: number, name: string, sym: string) =>
    `  <wpt lat="${lat.toFixed(6)}" lon="${lng.toFixed(6)}"><name>${esc(name)}</name><sym>${sym}</sym></wpt>`;
  const points: string[] = [];
  if (route.from.lat != null && route.from.lng != null)
    points.push(wpt(route.from.lat, route.from.lng, `Pickup: ${route.from.label}`, "Flag, Green"));
  if (route.to.lat != null && route.to.lng != null)
    points.push(wpt(route.to.lat, route.to.lng, `Delivery: ${route.to.label}`, "Flag, Red"));
  for (const area of load.stops) {
    for (const p of area.parking) points.push(wpt(p.lat, p.lng, `Parking: ${p.name}`, "Parking Area"));
    for (const p of area.fuel) points.push(wpt(p.lat, p.lng, `Fuel: ${p.name}`, "Gas Station"));
    for (const p of area.weigh) points.push(wpt(p.lat, p.lng, `Weigh: ${p.name}`, "Truck Stop"));
  }
  const track = route.shape
    .map(([lng, lat]) => `      <trkpt lat="${lat.toFixed(6)}" lon="${lng.toFixed(6)}"/>`)
    .join("\n");
  const backup = route.backup
    ? `\n  <trk><name>${esc(`Backup route to ${route.to.label}`)}</name><trkseg>\n${route.backup.shape
        .map(([lng, lat]) => `      <trkpt lat="${lat.toFixed(6)}" lon="${lng.toFixed(6)}"/>`)
        .join("\n")}\n    </trkseg></trk>`
    : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Preplan" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${esc(`${route.from.label} to ${route.to.label}`)}</name></metadata>
${points.join("\n")}
  <trk><name>${esc(`Truck route to ${route.to.label}`)}</name><trkseg>
${track}
    </trkseg></trk>${backup}
</gpx>
`;
}

function DirectionsSection({ load, settings }: { load: Load; settings: Settings }) {
  const route = load.route;
  const [open, setOpen] = useState(false);
  const [gpxMsg, setGpxMsg] = useState("");
  if (!route || route.error) return null;

  const saveGpx = async () => {
    const gpx = routeGpx(load);
    if (!gpx) return;
    const slug = `${route.from.label}-to-${route.to.label}`
      .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
    const name = `preplan-${slug || "route"}.gpx`;
    const file = new File([gpx], name, { type: "application/gpx+xml" });
    if (typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: "Preplan route (GPX)" });
        setGpxMsg("GPX ready — open it in OsmAnd, Organic Maps, or Files.");
        return;
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") return;
      }
    }
    const url = URL.createObjectURL(new Blob([gpx], { type: "application/gpx+xml" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    setGpxMsg(`Saved ${name} — import it in your offline nav app.`);
  };
  const shown = open ? route.maneuvers : [];
  return (
    <Section title="Directions" icon={<Icon d={I.list} />}>
      <Card className="py-2.5">
        {route.maneuvers.length === 0 && (
          <p className="py-2 text-[15px] text-[var(--dim)]">No steps.</p>
        )}
        <ol className="divide-y divide-[var(--border)]">
          {shown.map((m, i) => (
            <li key={i} className="flex gap-4 py-3 text-[15px]">
              <span className="tnum w-16 shrink-0 pt-px text-right font-semibold text-[var(--dim)]">
                {m.miles >= 0.1 ? fmtDist(m.miles, settings.units) : ""}
              </span>
              <span className="leading-snug">{m.instruction}</span>
            </li>
          ))}
        </ol>
        {route.maneuvers.length > 0 && (
          <button
            type="button"
            className={`flex min-h-11 w-full items-center justify-center gap-1 text-[15px] font-semibold text-[var(--accent)] ${open ? "border-t border-[var(--border)]" : ""}`}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? "Less" : `${route.maneuvers.length} steps`}
            <span className={`transition-transform ${open ? "-rotate-90" : "rotate-90"}`}>
              <Icon d={I.chevron} className="h-4 w-4" />
            </span>
          </button>
        )}
        <button
          type="button"
          className={`${btnGray} mt-2 w-full`}
          aria-label="Save this route as a GPX file for an offline navigation app"
          onClick={() => void saveGpx()}
        >
          Save route (GPX, offline)
        </button>
        {gpxMsg && <p className="pt-2 text-[14px] font-medium text-[var(--ok)]">{gpxMsg}</p>}
      </Card>
    </Section>
  );
}

// ---------- settings ----------

const TRUCK_TYPES: Array<[Settings["truckType"], string]> = [
  ["reefer", "Reefer"],
  ["dry-van", "Dry van"],
  ["flatbed", "Flatbed"],
  ["tanker", "Tanker"],
  ["hazmat", "Hazmat"],
  ["other", "Other"],
];

/** iOS switch. */
function Switch({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (v: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="relative flex h-11 min-h-11 w-[51px] shrink-0 items-center disabled:opacity-40"
    >
      <span
        className="absolute inset-x-0 top-1/2 h-[31px] -translate-y-1/2 rounded-full"
        style={{
          background: checked ? "var(--ok-fill)" : "var(--fill-strong)",
          transition: "background-color 0.25s ease",
        }}
        aria-hidden="true"
      />
      <span
        className="absolute top-1/2 left-[2px] h-[27px] w-[27px] -translate-y-1/2 rounded-full bg-white shadow"
        style={{
          transform: `translate(${checked ? 20 : 0}px, -50%)`,
          transition: "transform 0.25s cubic-bezier(0.32, 0.72, 0, 1)",
        }}
        aria-hidden="true"
      />
    </button>
  );
}

// ---------- sources + privacy page (inside Settings) ----------

const SOURCE_LAYERS: Array<{
  layer: string;
  count: string;
  items: Array<[string, string, string]>;
  limit: string;
}> = [
  {
    layer: "Weather",
    count: "2 live per route",
    items: [
      ["NWS (US)", "https://api.weather.gov", "Official forecast + alerts"],
      ["Environment Canada", "https://api.weather.gc.ca", "Official forecast + warnings"],
      ["CONAGUA SMN (MX)", "https://smn.conagua.gob.mx/es/web-service-api", "Official daily forecast"],
      ["MET Norway", "https://api.met.no", "Destination temp check"],
    ],
    limit: "One official source per country + 1 check. Disagreement ≥8° flagged.",
  },
  {
    layer: "Roads",
    count: "2 open-source engines + lookup",
    items: [
      ["Valhalla / OSM", "https://valhalla1.openstreetmap.de", "Open-source truck route + backup"],
      ["OSRM", "https://router.project-osrm.org", "Open-source car route check"],
      ["Nominatim / OSM", "https://nominatim.openstreetmap.org", "Open data place lookup"],
    ],
    limit: "Truck limits only where OSM tags them. Other routers need paid keys. Verify signs.",
  },
  {
    layer: "News / traffic",
    count: "3+ live families",
    items: [
      ["Web publishers", "", "3 search angles, corroborated"],
      ["NWS alerts", "https://api.weather.gov", "Official, US"],
      ["State DOT WZDx", "https://datahub.transportation.gov/Roadways-and-Bridges/Work-Zone-Data-Feed-Registry/69qe-yiui", "Work zones, no-key feeds"],
      ["DriveBC Open511", "https://api.open511.gov.bc.ca/events?format=json", "BC only"],
      ["FHWA conditions", "https://ops.fhwa.dot.gov/weather/resources/links.htm", "Link only"],
    ],
    limit: "High = official or 2+ sources. Medium = 1 dated. Low = unconfirmed. Commercial traffic needs a license — not used.",
  },
  {
    layer: "Fuel",
    count: "1 live source",
    items: [
      ["EIA diesel", "https://www.eia.gov/dnav/pet/hist/LeafHandler.ashx?n=PET&s=EMD_EPD2D_PTE_NUS_DPG&f=W", "US + regions, weekly"],
      ["FRED", "https://fred.stlouisfed.org/graph/fredgraph.csv?id=GASDESW", "EIA republication, when reachable"],
      ["NRCan (CA)", "https://natural-resources.canada.ca/domestic-international-markets/diesel-prices", "Link only"],
    ],
    limit: "No live station, Canada, or Mexico price without scraping or a license. Range = route regions only.",
  },
  {
    layer: "Stops",
    count: "1 live + links",
    items: [
      ["OpenStreetMap", "https://nominatim.openstreetmap.org", "Parking / fuel / weigh"],
      ["Google Maps search", "https://www.google.com/maps", "Fallback link"],
    ],
    limit: "Found places only. Parking space never guaranteed — keep a backup.",
  },
  {
    layer: "Map view / reviews",
    count: "in-app views, 2 links",
    items: [
      ["Regular / Light / Dark / Grayscale", "", "Switch in the app, layers button"],
      ["Satellite", "", "Unavailable in the Muse map"],
      ["Google Maps", "https://www.google.com/maps", "Reviews, parking (link)"],
      ["Apple Maps", "https://maps.apple.com", "Destination (link)"],
    ],
    limit: "Map views toggle inside Preplan. Satellite imagery is not available in the Muse map, so there is no satellite handoff. Reviews/ratings are not pulled into the app.",
  },
  {
    layer: "Hours / destination time / sun",
    count: "bundled offline + official zone",
    items: [
      ["tz-lookup", "https://github.com/photostructure/tz-lookup", "Open-source zone lookup, on phone"],
      ["SunCalc", "https://github.com/mourner/suncalc", "Open-source sunrise/sunset, on phone"],
      ["NWS zone (US)", "https://api.weather.gov", "Official zone wins when present"],
      ["CONAGUA offset (MX)", "https://smn.conagua.gob.mx/es/web-service-api", "Official offset wins when present"],
      ["FMCSA summary", "https://www.fmcsa.dot.gov/regulations/hours-service/summary-hours-service-regulations", "Rules reference"],
    ],
    limit: "ETA, sunrise/sunset, and first/last light are calculated on the phone for the arrival day — no signal needed. tz-lookup is approximate near time-zone borders, so an official weather zone replaces it when available. Planner math is in-app from your hours left. ELD is the record.",
  },
  {
    layer: "Offline",
    count: "phone copy + GPX + time/sun",
    items: [
      ["Phone copy", "", "Last state opens with no signal"],
      ["Destination time + sun", "", "Bundled tz-lookup + SunCalc"],
      ["GPX route file", "", "Directions → Save route; OsmAnd / Organic Maps"],
    ],
    limit: "The in-app map needs signal for tiles. Offline: saved load, directions, weather, and stops from the phone copy; destination time and sun times still calculate on the phone; plus the GPX track in an offline nav app.",
  },
];

function SourcesPage() {
  return (
    <div className="pt-4">
      <p className="text-[15px] leading-relaxed text-[var(--dim)]">
        Every source, by layer. Five independent live sources per layer do
        not exist without paid keys/licenses — counts below are the honest
        limit. Nothing is scraped.
      </p>
      {SOURCE_LAYERS.map((group) => (
        <Section key={group.layer} title={`${group.layer} · ${group.count}`}>
          <Card className="py-2.5">
            <ul className="divide-y divide-[var(--border)]">
              {group.items.map(([label, url, note]) => (
                <li key={label} className="flex items-center justify-between gap-3 py-1">
                  {url ? (
                    <a
                      className="flex min-h-11 shrink-0 items-center text-[15px] font-medium text-[var(--accent)]"
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {label} ↗
                    </a>
                  ) : (
                    <span className="shrink-0 text-[15px] font-medium">{label}</span>
                  )}
                  <span className="text-right text-[13px] text-[var(--dim)]">{note}</span>
                </li>
              ))}
            </ul>
            <p className="pt-2 text-[13px] leading-relaxed text-[var(--dim)]">{group.limit}</p>
          </Card>
        </Section>
      ))}

    </div>
  );
}

function PrivacyPage() {
  return (
    <div className="pt-4">
      <Section title="What is stored and sent">
        <Card>
          <div className="space-y-2.5 text-[15px] leading-relaxed">
            <p>
              <strong>Stored in this app:</strong> loads you save (including
              the dispatch text you paste), routes, weather/news/stops
              results, and your truck, hours, and money settings. A copy of
              the last state is also kept on this phone so it opens offline.
              An unsaved paste/manual draft is kept on this phone only,
              across leaving and re-entering, until it becomes a saved
              load or you tap Clear draft — exiting never deletes it.
              Trash keeps deleted loads until you purge them.
            </p>
            <p>
              <strong>No Drive or cloud account:</strong> the app never
              connects to Google Drive or asks for a login. Backup is one
              file you save where you choose — on this phone, in Drive, or
              anywhere else — under Settings → Your data. Restoring reads
              that file back; nothing is uploaded anywhere else.
            </p>
            <p>
              <strong>Sent out, only to run the app:</strong> pickup/delivery
              names and route coordinates go to the map, weather, news, and
              fuel sources above; the dispatch text you paste and news
              search results go to the AI decode/summary step. Auto-refresh
              repeats those same requests. Destination time and sun times
              are calculated on this phone from the saved destination
              coordinates — they are not sent out for that. The GPX route
              file is built on this phone and goes only where you share it.
            </p>
            <p>
              <strong>Your location:</strong> used on this phone only for
              the blue dot. It is not sent to the app server and not stored.
              If you tap a Maps link, that link carries the point you
              chose to Google/Apple. Map views (Regular/Light/Dark/
              Grayscale) switch inside the app; satellite imagery is not
              available in the Muse map.
            </p>
            <p>
              <strong>Not in the app:</strong> no accounts, no ads, no
              analytics code. Data is used only to plan your load.
            </p>
          </div>
        </Card>
      </Section>
    </div>
  );
}

// ---------- your data: phone copy + backup file (Drive optional) ----------

function DataPage({
  data,
  importing,
  onImport,
}: {
  data: State;
  importing: boolean;
  onImport: (p: BackupPayload) => void;
}) {
  const [meta, setMeta] = useState(readPhoneCopyMeta);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [pending, setPending] = useState<{
    payload: BackupPayload;
    exportedAt: string | null;
    name: string;
  } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const stripId = (l: Load): Omit<Load, "id"> => {
    const { id: _id, ...rest } = l;
    return rest;
  };

  const exportBackup = async () => {
    setError("");
    const payload = {
      app: "preplan",
      version: 1,
      exportedAt: new Date().toISOString(),
      settings: data.settings,
      loads: data.loads.map(stripId),
      trashed: data.trashed.map(stripId),
    };
    const text = JSON.stringify(payload, null, 2);
    const name = `preplan-backup-${new Date().toISOString().slice(0, 10)}.json`;
    const file = new File([text], name, { type: "application/json" });
    // Phone share sheet first: save to Files, Drive, email — driver's pick.
    if (typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: "Preplan backup" });
        setMsg("Backup file ready. Keep it where you like — phone, Drive, email.");
        return;
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") return;
        // share failed for another reason: fall through to download
      }
    }
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    setMsg(`Backup file saved: ${name}`);
  };

  const pickFile = async (file: File) => {
    setError("");
    setMsg("");
    try {
      const parsed = JSON.parse(await file.text()) as {
        app?: string;
        exportedAt?: string;
        settings?: Settings;
        loads?: Load[];
        trashed?: Load[];
      };
      if (
        parsed.app !== "preplan" ||
        !parsed.settings ||
        !Array.isArray(parsed.loads) ||
        !Array.isArray(parsed.trashed)
      ) {
        setError("That file isn't a Preplan backup.");
        return;
      }
      if (parsed.loads.length > 100 || parsed.trashed.length > 100) {
        setError("That backup has too many loads to restore.");
        return;
      }
      setPending({
        payload: {
          settings: parsed.settings,
          loads: parsed.loads.map(stripId),
          trashed: parsed.trashed.map(stripId),
        },
        exportedAt: parsed.exportedAt ?? null,
        name: file.name,
      });
    } catch {
      setError("Couldn't read that file. Pick the backup .json file.");
    }
  };

  return (
    <div className="pt-4">
      <p className="text-[15px] leading-relaxed text-[var(--dim)]">
        No Drive or account needed. Your loads and settings save in the app,
        and a copy stays on this phone so it opens with no signal.
      </p>

      <Section title="On this phone" icon={<Icon d={I.phone} />}>
        <Card>
          <dl className="divide-y divide-[var(--border)]">
            <Row
              label="Phone copy"
              value={meta ? `Saved · ${fmtBytes(meta.bytes)}` : "Not saved yet"}
              strong={!meta}
            />
            {meta?.savedAt && (
              <Row label="Saved" value={fmtClock(new Date(meta.savedAt))} />
            )}
            <Row
              label="Loads"
              value={`${data.loads.length} saved · ${data.trashed.length} in trash`}
            />
          </dl>
          <button
            type="button"
            className={`${btnPrimary} mt-4 w-full`}
            aria-label="Save a copy of your data on this phone now"
            onClick={() => {
              setError("");
              if (savePhoneCopy(data)) {
                setMeta(readPhoneCopyMeta());
                setMsg("Saved on this phone.");
              } else {
                setError("Couldn't save — phone storage is full or blocked.");
              }
            }}
          >
            Save copy now
          </button>
          {meta && !confirmClear && (
            <button
              type="button"
              className={`${btnGray} mt-2.5 w-full !text-[var(--danger)]`}
              aria-label="Clear the copy stored on this phone"
              onClick={() => setConfirmClear(true)}
            >
              Clear phone copy
            </button>
          )}
          {confirmClear && (
            <div className="mt-3 rounded-[14px] bg-[var(--fill)] p-3.5">
              <p className="text-[15px] leading-relaxed">
                Clear the phone copy? Your loads stay in the app; the copy
                re-saves next time fresh data loads.
              </p>
              <div className="mt-3 flex gap-2.5">
                <button
                  type="button"
                  className="min-h-11 flex-1 rounded-[12px] bg-[var(--danger-fill)] px-4 text-[16px] font-semibold text-white"
                  onClick={() => {
                    try {
                      localStorage.removeItem(PHONE_COPY_KEY);
                      localStorage.removeItem(PHONE_COPY_META_KEY);
                    } catch { /* already gone */ }
                    setMeta(null);
                    setConfirmClear(false);
                    setMsg("Phone copy cleared.");
                  }}
                >
                  Clear it
                </button>
                <button
                  type="button"
                  className="min-h-11 flex-1 rounded-[12px] bg-[var(--surface)] px-4 text-[16px] font-semibold"
                  onClick={() => setConfirmClear(false)}
                >
                  Keep it
                </button>
              </div>
            </div>
          )}
        </Card>
      </Section>

      <Section title="Backup file" icon={<Icon d={I.folder} />}>
        <Card>
          <p className="text-[15px] leading-relaxed text-[var(--dim)]">
            One file with your loads, trash, and settings. Keep it on this
            phone, in Drive, or in email — your choice. Drive is optional;
            the app never connects to it.
          </p>
          <button
            type="button"
            className={`${btnPrimary} mt-4 w-full`}
            aria-label="Save a backup file of your loads and settings"
            onClick={() => void exportBackup()}
          >
            Save backup file
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            aria-label="Choose a Preplan backup file to restore"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void pickFile(file);
            }}
          />
          <button
            type="button"
            className={`${btnGray} mt-2.5 w-full`}
            aria-label="Restore from a backup file"
            disabled={importing}
            onClick={() => fileRef.current?.click()}
          >
            {importing ? "Restoring…" : "Restore from file"}
          </button>

          {pending && (
            <div className="mt-3 rounded-[14px] bg-[var(--fill)] p-3.5">
              <p className="text-[15px] leading-relaxed">
                Replace current data with{" "}
                <strong>{pending.name}</strong>? It has{" "}
                {pending.payload.loads.length} loads and{" "}
                {pending.payload.trashed.length} in trash
                {pending.exportedAt
                  ? `, saved ${fmtClock(new Date(pending.exportedAt))}`
                  : ""}
                . Current data ({data.loads.length} loads) is replaced.
              </p>
              <div className="mt-3 flex gap-2.5">
                <button
                  type="button"
                  disabled={importing}
                  className="min-h-11 flex-1 rounded-[12px] bg-[var(--danger-fill)] px-4 text-[16px] font-semibold text-white disabled:opacity-40"
                  onClick={() => onImport(pending.payload)}
                >
                  {importing ? "Restoring…" : "Replace"}
                </button>
                <button
                  type="button"
                  disabled={importing}
                  className="min-h-11 flex-1 rounded-[12px] bg-[var(--surface)] px-4 text-[16px] font-semibold disabled:opacity-40"
                  onClick={() => setPending(null)}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
          {msg && <p className="mt-3 text-[15px] font-medium text-[var(--ok)]">{msg}</p>}
          {error && <p className="mt-3 text-[15px] text-[var(--danger)]">{error}</p>}
        </Card>
      </Section>

      <Section title="Drive (optional)">
        <Card>
          <p className="text-[15px] leading-relaxed text-[var(--dim)]">
            Want a copy in Drive too? Save the backup file there yourself —
            from the share sheet above, pick Drive or Files. Nothing is
            created in Drive automatically, and no Google login is asked
            for. To restore, pick that same file with Restore from file.
          </p>
        </Card>
      </Section>
    </div>
  );
}

function SettingsCard({
  settings,
  saving,
  onSave,
  onShowData,
  onShowSources,
  onShowPrivacy,
  sectionRef,
  defaultOpen = false,
}: {
  settings: Settings;
  saving: boolean;
  onSave: (s: Settings) => void;
  onShowData?: () => void;
  onShowSources?: () => void;
  onShowPrivacy?: () => void;
  sectionRef?: React.RefObject<HTMLElement | null>;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [settingsError, setSettingsError] = useState("");
  const [truckType, setTruckType] = useState<Settings["truckType"]>(settings.truckType);
  const [trailerCount, setTrailerCount] = useState(String(settings.trailerCount));
  const [hazmat, setHazmat] = useState(settings.hazmat);
  const [units, setUnits] = useState<Settings["units"]>(settings.units);
  const [tempUnit, setTempUnit] = useState<Settings["tempUnit"]>(settings.tempUnit);
  const [alertsOn, setAlertsOn] = useState(settings.alertsOn);
  const [autoRefresh, setAutoRefresh] = useState(settings.autoRefresh);
  const [refreshMins, setRefreshMins] = useState(String(settings.refreshMins));
  const [mapStyle, setMapStyle] = useState<Settings["mapStyle"]>(settings.mapStyle);
  const [form, setForm] = useState<Record<string, string>>(() => ({
    heightFt: String(settings.heightFt),
    widthFt: String(settings.widthFt),
    lengthFt: String(settings.lengthFt),
    weightLbs: String(settings.weightLbs),
    driveLimitHrs: String(settings.driveLimitHrs),
    shiftLimitHrs: String(settings.shiftLimitHrs),
    breakAfterHrs: String(settings.breakAfterHrs),
    cycleLimitHrs: String(settings.cycleLimitHrs),
    ratePerMile: String(settings.ratePerMile),
    mpg: String(settings.mpg),
    fuelPrice: String(settings.fuelPrice),
    targetRatePerMile: String(settings.targetRatePerMile),
    driveLeftHrs: String(settings.driveLeftHrs),
    shiftLeftHrs: String(settings.shiftLeftHrs),
    cycleLeftHrs: String(settings.cycleLeftHrs),
    sinceBreakHrs: String(settings.sinceBreakHrs),
  }));
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  const truckFields: Array<[keyof typeof form, string, object]> = [
    ["heightFt", "Height ft", FIELDS.saveSettings.heightFt],
    ["widthFt", "Width ft", FIELDS.saveSettings.widthFt],
    ["lengthFt", "Length ft", FIELDS.saveSettings.lengthFt],
    ["weightLbs", "Weight lb", FIELDS.saveSettings.weightLbs],
  ];
  const moneyFields: Array<[keyof typeof form, string, object]> = [
    ["targetRatePerMile", "Min $/mi", FIELDS.saveSettings.targetRatePerMile],
    ["ratePerMile", "Rate $/mi", FIELDS.saveSettings.ratePerMile],
    ["mpg", "MPG", FIELDS.saveSettings.mpg],
    ["fuelPrice", "Diesel $/gal", FIELDS.saveSettings.fuelPrice],
  ];
  const hoursFields: Array<[keyof typeof form, string, object]> = [
    ["driveLeftHrs", "Drive left h", FIELDS.saveSettings.driveLeftHrs],
    ["shiftLeftHrs", "Shift left h", FIELDS.saveSettings.shiftLeftHrs],
    ["cycleLeftHrs", "Cycle left h", FIELDS.saveSettings.cycleLeftHrs],
    ["sinceBreakHrs", "Since break h", FIELDS.saveSettings.sinceBreakHrs],
    ["driveLimitHrs", "Drive limit h", FIELDS.saveSettings.driveLimitHrs],
    ["shiftLimitHrs", "Shift limit h", FIELDS.saveSettings.shiftLimitHrs],
    ["cycleLimitHrs", "Cycle limit h", FIELDS.saveSettings.cycleLimitHrs],
    ["breakAfterHrs", "Break after h", FIELDS.saveSettings.breakAfterHrs],
  ];
  const fields = [...truckFields, ...moneyFields, ...hoursFields];
  const ranges: Record<string, [number, number]> = {
    heightFt: [8, 16], widthFt: [6, 10], lengthFt: [20, 80], weightLbs: [10000, 120000],
    driveLimitHrs: [1, 16], shiftLimitHrs: [1, 20], breakAfterHrs: [1, 14], cycleLimitHrs: [40, 80],
    ratePerMile: [0, 20], mpg: [0, 20], fuelPrice: [0, 20], targetRatePerMile: [0, 20],
    driveLeftHrs: [0, 16], shiftLeftHrs: [0, 20], cycleLeftHrs: [0, 80], sinceBreakHrs: [0, 14],
  };
  const typeLabel = TRUCK_TYPES.find(([v]) => v === settings.truckType)?.[1] ?? settings.truckType;
  const hazmatOn = hazmat || truckType === "hazmat";

  return (
    <Section
      title="Truck · Hours · Money"
      icon={<Icon d={I.gear} />}
      sectionRef={sectionRef}
      action={
        <button type="button" className={btnPlain} aria-label={open ? "Close settings" : "Edit settings"} onClick={() => setOpen((v) => !v)}>
          {open ? "Close" : "Edit"}
        </button>
      }
    >
      <Card>
        <dl className="divide-y divide-[var(--border)]">
          <Row
            label="Truck"
            value={`${typeLabel} · ${settings.heightFt} ft · ${settings.weightLbs.toLocaleString()} lb${settings.hazmat || settings.truckType === "hazmat" ? " · hazmat" : ""}`}
          />
          <Row
            label="Hours"
            value={`${settings.driveLimitHrs}h drive · ${settings.shiftLimitHrs}h shift · ${settings.cycleLimitHrs}h cycle`}
          />
          <Row
            label="Min $/mi"
            value={settings.targetRatePerMile > 0 ? `$${settings.targetRatePerMile.toFixed(2)}` : "—"}
            strong={settings.targetRatePerMile <= 0}
          />
          <Row
            label="Hours left"
            value={`${settings.driveLeftHrs}h drive · ${settings.shiftLeftHrs}h shift · ${settings.cycleLeftHrs}h cycle`}
          />
          <Row
            label="App"
            value={`${settings.mapStyle} map · ${settings.units} · °${settings.tempUnit} · alerts ${settings.alertsOn ? "on" : "off"} · auto ${settings.autoRefresh ? `${settings.refreshMins}m` : "off"}`}
          />
          <Row label="Data" value="Phone copy · backup file" />
        </dl>

        {open && (
          <>
            <div className="mt-5 grid grid-cols-2 gap-4">
              <Field label="Type">
                <select
                  aria-label="Truck type"
                  className={inputCls}
                  value={truckType}
                  onChange={(e) => setTruckType(e.target.value as Settings["truckType"])}
                >
                  {TRUCK_TYPES.map(([v, label]) => (
                    <option key={v} value={v}>{label}</option>
                  ))}
                </select>
              </Field>
              <Field label="Trailers">
                <select
                  aria-label="Trailer count"
                  className={inputCls}
                  value={trailerCount}
                  onChange={(e) => setTrailerCount(e.target.value)}
                >
                  <option value="1">1</option>
                  <option value="2">2 doubles</option>
                  <option value="3">3 triples</option>
                </select>
              </Field>
            </div>
            <div className="mt-4 flex min-h-11 items-center justify-between gap-4">
              <span className="text-[17px]">Hazmat</span>
              <Switch
                label="Hazmat load routing"
                checked={hazmatOn}
                disabled={truckType === "hazmat"}
                onChange={setHazmat}
              />
            </div>
            {(
              [
                ["Truck size", truckFields],
                ["Money", moneyFields],
                ["Hours", hoursFields],
              ] as const
            ).map(([group, groupFields]) => (
              <div key={group} className="mt-5">
                <h3 className="mb-2 text-[15px] font-semibold">{group}</h3>
                <div className="grid grid-cols-2 gap-4">
                  {groupFields.map(([k, label, fieldProps]) => (
                    <Field key={k} label={label}>
                      <input {...fieldProps} aria-label={label} className={inputCls} inputMode="decimal" value={form[k]} onChange={set(k)} />
                    </Field>
                  ))}
                </div>
              </div>
            ))}
            <div className="mt-5">
              <h3 className="mb-2 text-[15px] font-semibold">App</h3>
              <div className="grid grid-cols-2 gap-4">
                <Field label="Units">
                  <select aria-label="Distance units" className={inputCls} value={units} onChange={(e) => setUnits(e.target.value as Settings["units"])}>
                    <option value="mi">Miles</option>
                    <option value="km">Km</option>
                  </select>
                </Field>
                <Field label="Temp">
                  <select aria-label="Temperature unit" className={inputCls} value={tempUnit} onChange={(e) => setTempUnit(e.target.value as Settings["tempUnit"])}>
                    <option value="F">°F</option>
                    <option value="C">°C</option>
                  </select>
                </Field>
                <Field label="Auto-refresh">
                  <select aria-label="Auto-refresh interval" className={inputCls} value={refreshMins} onChange={(e) => setRefreshMins(e.target.value)}>
                    <option value="15">15 min</option>
                    <option value="30">30 min</option>
                    <option value="60">60 min</option>
                  </select>
                </Field>
              </div>
              <Field label="Map">
                <div className="flex rounded-[10px] bg-[var(--fill)] p-[2px]" role="group" aria-label="Map style">
                  {(["auto", "light", "dark", "grayscale"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      aria-pressed={mapStyle === m}
                      aria-label={`${m === "auto" ? "Regular, follows phone" : m === "grayscale" ? "Grayscale" : m} map view`}
                      className={`min-h-11 min-w-0 flex-1 rounded-[8px] px-1 text-[14px] font-semibold capitalize ${
                        mapStyle === m
                          ? "bg-[var(--surface)] text-[var(--text)] shadow-sm"
                          : "text-[var(--dim)]"
                      }`}
                      onClick={() => setMapStyle(m)}
                    >
                      {m === "auto" ? "Regular" : m === "grayscale" ? "Gray" : m}
                    </button>
                  ))}
                </div>
              </Field>
              <p className="mt-1.5 text-[13px] text-[var(--dim)]">Views switch in the app (layers button). Satellite imagery isn't available in the Muse map.</p>
              <div className="mt-4 grid gap-2">
                {onShowData && (
                  <button
                    type="button"
                    aria-label="Open Your data page: phone copy and backup file"
                    className="flex min-h-12 w-full items-center justify-between rounded-[12px] bg-[var(--fill)] px-4 text-[17px] font-medium"
                    onClick={onShowData}
                  >
                    Your data
                    <span className="text-[var(--dim)]" aria-hidden="true">›</span>
                  </button>
                )}
                {onShowSources && (
                  <button
                    type="button"
                    aria-label="Open Sources page"
                    className="flex min-h-12 w-full items-center justify-between rounded-[12px] bg-[var(--fill)] px-4 text-[17px] font-medium"
                    onClick={onShowSources}
                  >
                    Sources
                    <span className="text-[var(--dim)]" aria-hidden="true">›</span>
                  </button>
                )}
                {onShowPrivacy && (
                  <button
                    type="button"
                    aria-label="Open Privacy page"
                    className="flex min-h-12 w-full items-center justify-between rounded-[12px] bg-[var(--fill)] px-4 text-[17px] font-medium"
                    onClick={onShowPrivacy}
                  >
                    Privacy
                    <span className="text-[var(--dim)]" aria-hidden="true">›</span>
                  </button>
                )}
              </div>
              <div className="mt-2 flex min-h-11 items-center justify-between gap-4">
                <span className="text-[17px]">Alerts</span>
                <Switch label="Change alerts" checked={alertsOn} onChange={setAlertsOn} />
              </div>
              <div className="flex min-h-11 items-center justify-between gap-4">
                <span className="text-[17px]">Auto-refresh</span>
                <Switch label="Auto-refresh weather, news, stops" checked={autoRefresh} onChange={setAutoRefresh} />
              </div>
            </div>
            {settingsError && <p className="mt-3 text-[15px] text-[var(--danger)]">{settingsError}</p>}
            <button
              type="button"
              disabled={saving}
              className={`${btnPrimary} mt-5 w-full`}
              onClick={() => {
                for (const [k, label] of fields) {
                  const v = Number(form[k]);
                  const range = ranges[k];
                  if (!range || form[k]?.trim() === "" || Number.isNaN(v) || v < range[0] || v > range[1]) {
                    setSettingsError(`${label}: ${range?.[0]}–${range?.[1]}`);
                    return;
                  }
                }
                setSettingsError("");
                onSave({
                  heightFt: Number(form.heightFt),
                  widthFt: Number(form.widthFt),
                  lengthFt: Number(form.lengthFt),
                  weightLbs: Number(form.weightLbs),
                  driveLimitHrs: Number(form.driveLimitHrs),
                  shiftLimitHrs: Number(form.shiftLimitHrs),
                  breakAfterHrs: Number(form.breakAfterHrs),
                  cycleLimitHrs: Number(form.cycleLimitHrs),
                  ratePerMile: Number(form.ratePerMile),
                  truckType,
                  trailerCount: Number(trailerCount),
                  hazmat: hazmatOn,
                  mpg: Number(form.mpg),
                  fuelPrice: Number(form.fuelPrice),
                  targetRatePerMile: Number(form.targetRatePerMile),
                  driveLeftHrs: Number(form.driveLeftHrs),
                  shiftLeftHrs: Number(form.shiftLeftHrs),
                  cycleLeftHrs: Number(form.cycleLeftHrs),
                  sinceBreakHrs: Number(form.sinceBreakHrs),
                  units,
                  tempUnit,
                  alertsOn,
                  autoRefresh,
                  refreshMins: Number(refreshMins),
                  mapStyle,
                });
              }}
            >
              {saving ? "Saving…" : "Save"}
            </button>
          </>
        )}
      </Card>
    </Section>
  );
}

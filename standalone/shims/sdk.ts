// Standalone (Safari / GitHub Pages) replacements for the Muse space
// runtime pieces server/src/actions.ts uses: defineAction, ctx.db,
// ctx.inference, ctx.tool.web_search, ctx.invalidateQueries.
// Everything runs on the phone: loads/settings live in localStorage,
// dispatch text is parsed on-device (no AI call), and road news uses
// the official feeds only (NWS alerts, state-DOT WZDx, DriveBC).
import { z } from "zod";

export { z };
export type ActionsModule = Record<string, unknown>;
export type Ctx = ReturnType<typeof makeCtx>;

export function defineAction(def: {
  description?: string;
  request: unknown;
  response: unknown;
  handler: (ctx: Ctx, args: never) => Promise<unknown>;
}) {
  return def;
}

// ---- fake drizzle tables (identity only; see schema shim in build) ----
export const loadsTable = { __table: "loads", id: { field: "id" } };
export const settingsTable = { __table: "settings", id: { field: "id" } };

// ---- localStorage store ----
const DB_KEY = "preplan-db-v1";
type Row = Record<string, unknown> & { id: number };
interface Store {
  loads: Row[];
  settings: Row[];
  nextId: number;
}
let store: Store | null = null;
function loadStore(): Store {
  if (store) return store;
  try {
    const raw = localStorage.getItem(DB_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Store;
      if (Array.isArray(parsed.loads) && Array.isArray(parsed.settings)) {
        store = { loads: parsed.loads, settings: parsed.settings, nextId: parsed.nextId ?? 1 };
        return store;
      }
    }
  } catch {
    /* fresh store below */
  }
  store = { loads: [], settings: [], nextId: 1 };
  return store;
}
function persist() {
  try {
    localStorage.setItem(DB_KEY, JSON.stringify(store));
  } catch {
    /* quota: app still works for this session */
  }
}
// Dates are stored as ISO strings in JSON; revive the timestamp fields
// rowToLoad expects as Date objects.
const DATE_FIELDS = ["weatherAsOf", "stopsAsOf", "newsAsOf", "deletedAt", "createdAt"];
function revive(row: Row): Row {
  const out: Row = { ...row };
  for (const f of DATE_FIELDS) {
    const v = out[f];
    out[f] = v ? new Date(v as string) : null;
  }
  if (!out.createdAt) out.createdAt = new Date();
  return out;
}
function tableRows(table: { __table: string }): Row[] {
  const s = loadStore();
  return table.__table === "settings" ? s.settings : s.loads;
}

type Cond = { field: string; value: unknown } | undefined;
function matches(row: Row, cond: Cond): boolean {
  return !cond || row[cond.field] === cond.value;
}

function makeDb() {
  return {
    select() {
      return {
        from(table: { __table: string }) {
          let cond: Cond;
          let descField: string | null = null;
          let limitN = Infinity;
          const run = () => {
            let rows = tableRows(table).filter((r) => matches(r, cond));
            if (descField) rows = [...rows].sort((a, b) => Number(b[descField!]) - Number(a[descField!]));
            return rows.slice(0, limitN).map(revive);
          };
          const chain = {
            where(c: Cond) { cond = c; return chain; },
            orderBy(o: { descField?: string }) { descField = o?.descField ?? null; return chain; },
            limit(n: number) { limitN = n; return chain; },
            then<T>(resolve: (rows: Row[]) => T) { return Promise.resolve(run()).then(resolve); },
          };
          return chain;
        },
      };
    },
    update(table: { __table: string }) {
      return {
        set(values: Record<string, unknown>) {
          let cond: Cond;
          const run = () => {
            for (const row of tableRows(table)) {
              if (matches(row, cond)) Object.assign(row, values);
            }
            persist();
          };
          const chain = {
            where(c: Cond) { cond = c; return chain; },
            then<T>(resolve: (v: undefined) => T) { run(); return Promise.resolve(undefined).then(resolve); },
          };
          return chain;
        },
      };
    },
    insert(table: { __table: string }) {
      return {
        values(v: Record<string, unknown> | Array<Record<string, unknown>>) {
          const rowsIn = Array.isArray(v) ? v : [v];
          let conflictUpdate: Record<string, unknown> | null = null;
          const run = (): Row[] => {
            const s = loadStore();
            const rows = tableRows(table);
            const inserted: Row[] = [];
            for (const input of rowsIn) {
              const existing =
                conflictUpdate && input.id != null
                  ? rows.find((r) => r.id === input.id)
                  : undefined;
              if (existing) {
                Object.assign(existing, conflictUpdate);
                inserted.push(revive(existing));
                continue;
              }
              const row: Row = {
                rawMessage: "", decoded: "{}", route: null, weather: null,
                weatherAsOf: null, stops: null, stopsAsOf: null, news: null,
                newsAsOf: null, revenue: null, isActive: 0, deletedAt: null,
                createdAt: new Date().toISOString(),
                ...input,
                id: typeof input.id === "number" ? input.id : s.nextId++,
              } as Row;
              if (row.id >= s.nextId) s.nextId = row.id + 1;
              rows.push(row);
              inserted.push(revive(row));
            }
            persist();
            return inserted;
          };
          const chain = {
            onConflictDoUpdate(o: { set: Record<string, unknown> }) {
              conflictUpdate = o.set;
              return chain;
            },
            returning() { return Promise.resolve(run()); },
            then<T>(resolve: (rows: Row[]) => T) { return Promise.resolve(run()).then(resolve); },
          };
          return chain;
        },
      };
    },
    delete(table: { __table: string }) {
      let cond: Cond;
      const run = () => {
        const s = loadStore();
        const kept = tableRows(table).filter((r) => !matches(r, cond));
        if (table.__table === "settings") s.settings = kept;
        else s.loads = kept;
        persist();
      };
      const chain = {
        where(c: Cond) { cond = c; return chain; },
        then<T>(resolve: (v: undefined) => T) { run(); return Promise.resolve(undefined).then(resolve); },
      };
      return chain;
    },
    async batch(statements: Array<PromiseLike<unknown>>) {
      for (const st of statements) await st;
    },
  };
}

// ---- on-device dispatch parser (replaces the AI extraction step) ----
// Deliberately conservative: labeled fields and plain patterns only.
// fillMissingPlaces() in actions.ts then fills City, ST ends + revenue.
function parseDispatch(message: string) {
  const text = message.replace(/\r/g, "");
  const grab = (re: RegExp): string | null => {
    const m = text.match(re);
    const v = m?.[1]?.trim().replace(/\s+/g, " ");
    return v ? v.slice(0, 300) : null;
  };
  const num = (re: RegExp): number | null => {
    const v = grab(re);
    if (!v) return null;
    const n = Number(v.replace(/,/g, ""));
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const seg = (labels: string[]): string | null =>
    grab(new RegExp(`(?:^|[\\n;|])\\s*(?:${labels})\\b[^:\\n]{0,24}[:\\-]?\\s*([^\\n;|]{2,180})`, "i"));
  const REGION = new Set("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY AB BC MB NB NL NS NT NU ON PE QC SK YT".split(" "));
  // First "City, ST" with a real state/province code, plus where it starts
  // in the segment — so "Kansas City, MO" has no facility name before it
  // and "Food Lion DC4, Dunn, NC" keeps the facility, comma stripped.
  const cityMatch = (s: string | null) => {
    if (!s) return null;
    const re = /([A-Za-z][A-Za-z.'-]*(?: [A-Za-z][A-Za-z.'-]*){0,3}),\s*([A-Za-z]{2})\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s)) !== null) {
      if (REGION.has(m[2]!.toUpperCase())) return m;
    }
    return null;
  };
  const cityState = (s: string | null): string | null => {
    const m = cityMatch(s);
    return m ? `${m[1]!.trim()}, ${m[2]!.toUpperCase()}` : null;
  };
  const nameBeforeCity = (s: string | null): string | null => {
    const m = cityMatch(s);
    if (!s || !m || m.index === 0) return null;
    const v = s.slice(0, m.index).trim().replace(/[\s,;|]+$/, "").replace(/^(?:at|to|from|in)\s+/i, "");
    return v.length >= 2 && !/^(pu|pickup|del|delivery)$/i.test(v) ? v.slice(0, 60) : null;
  };
  const puSeg = seg("PU|PICKUP|PICK UP|ORIGIN|SHIPPER|SHIP FROM|LOAD AT");
  const delSeg = seg("DEL|DELIVERY|DEST|DESTINATION|CONSIGNEE|RECEIVER|DELIVER TO|DROP");
  const timeIn = (s: string | null): string | null =>
    s ? (s.match(/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\s*(?:\d{3,4}|\d{1,2}:\d{2}\s*(?:am|pm)?)?/i)?.[0]?.trim() ?? null) : null;
  return {
    loadId: grab(/(?:load|order|ref(?:erence)?|po|so)\s*(?:#|no\.?|number|id)?\s*[:#]?\s*([A-Za-z0-9][A-Za-z0-9-]{3,30})/i),
    pickupName: nameBeforeCity(puSeg),
    pickupPlace: cityState(puSeg),
    pickupTime: timeIn(puSeg) ?? grab(/(?:pu|pickup)[^\n]{0,40}?(\d{1,2}\/\d{1,2}[^\n,;]{0,20})/i),
    deliveryName: nameBeforeCity(delSeg),
    deliveryPlace: cityState(delSeg),
    deliveryTime: timeIn(delSeg) ?? grab(/(?:del|delivery|appt|appointment)[^\n]{0,40}?(\d{1,2}\/\d{1,2}[^\n,;]{0,20})/i),
    revenue: num(/(?:revenue|est(?:imated)?\s*pay|total\s*pay|linehaul|pay)\D{0,24}\$?\s*([0-9][0-9,]{2,}(?:\.\d{2})?)/i),
    loadedMiles: num(/(?:loaded|ld)\s*(?:miles|mi)?\D{0,12}([0-9][0-9,]{1,6})/i),
    deadheadMiles: num(/(?:deadhead|dh|empty|mt)\s*(?:miles|mi)?\D{0,12}([0-9][0-9,]{1,6})/i),
    commodity: grab(/commodity\s*[:\-]\s*([^\n;|]{2,80})/i),
    weightLbs: num(/(?:weight|wt|total weight)\D{0,16}([0-9][0-9,]{2,6})\s*(?:lbs?|pounds)?/i)
      ?? num(/\b([0-9][0-9,]{3,6})\s*lbs?\b/i),
    trailer: grab(/(?:trailer|trlr)\s*(?:#|no\.?)?\s*[:#]?\s*([A-Za-z0-9-]{2,30})/i),
    // [^0-9-] not \D: \D eats the minus in "reefer -10".
    temperature: grab(/(?:temp(?:erature)?|set ?point|reefer)[^0-9-]{0,16}(-?\d{1,3}\s*(?:°\s*)?[fc]?)/i),
    notes: null,
    accepted: false,
  };
}

export function makeCtx() {
  return {
    db: <T>() => makeDb() as unknown as T,
    invalidateQueries: () => {},
    inference: {
      async complete(prompt: string): Promise<unknown> {
        const marker = "\nMESSAGE:\n";
        const idx = prompt.lastIndexOf(marker);
        if (idx >= 0) return parseDispatch(prompt.slice(idx + marker.length));
        // News summarization has no standalone equivalent; web search
        // below returns nothing, so this path is not reached. Return an
        // empty item list rather than inventing road news.
        return { items: [] };
      },
    },
    tool: {
      async web_search(): Promise<{ content: { results: never[] } }> {
        // No web-search API in the standalone build. Official feeds
        // (NWS / WZDx / DriveBC) still run in routeNews().
        return { content: { results: [] } };
      },
    },
  };
}

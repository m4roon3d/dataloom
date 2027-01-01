import { mulberry32 } from "./samples";
import type { Column, Table } from "./types";

const FIRST = ["Aarav", "Priya", "Liam", "Olivia", "Noah", "Ananya", "Mateo", "Sofia", "Ethan", "Isha", "Lucas", "Mia", "Kabir", "Emma", "Rohan", "Chloe", "Arjun", "Zara", "Leo", "Meera", "Hana", "Omar", "Yuki", "Ines"];
const LAST = ["Sharma", "Patel", "Smith", "Garcia", "Iyer", "Chen", "Nair", "Müller", "Brown", "Rao", "Kim", "Silva", "Khan", "Martin", "Reddy", "Lopez", "Das", "Tanaka"];
const COMPANIES = ["Acme", "Globex", "Initech", "Umbrella", "Stark", "Wayne", "Hooli", "Vandelay", "Soylent", "Tyrell", "Cyberdyne", "Wonka", "Pied Piper", "Gringotts", "Monarch", "Oscorp", "Massive", "Nimbus", "Zenith", "Aperture"];
const SUFFIX = ["Labs", "Corp", "Systems", "Analytics", "Cloud", "Logistics", "Retail", "Health", "Foods", "Capital"];
const COUNTRIES = ["IN", "US", "GB", "DE", "SG", "AE", "AU", "CA", "FR", "JP", "BR", "NL"];
const CITIES = ["Bengaluru", "Mumbai", "New York", "London", "Berlin", "Singapore", "Dubai", "Sydney", "Toronto", "Paris", "Tokyo", "São Paulo", "Austin", "Pune", "Chennai"];
const CATEGORIES = ["Electronics", "Home", "Fashion", "Beauty", "Sports", "Books", "Grocery", "Toys"];
const BRANDS = ["Northwind", "Contoso", "Fabrikam", "Lumen", "Orbit", "Kestrel", "Aurora", "Basil"];
const NOUNS = ["Headphones", "Blender", "Sneakers", "Backpack", "Desk Lamp", "Yoga Mat", "Water Bottle", "Smartwatch", "Novel", "Coffee Maker", "Jacket", "Board Game", "Serum", "Keyboard", "Kettle"];
const MERCHANTS = ["Amazon", "Swiggy", "Uber", "Netflix", "Zomato", "Flipkart", "Starbucks", "Apple", "Spotify", "Shell", "IKEA", "Airbnb"];
const INDUSTRIES = ["Retail", "Fintech", "Healthcare", "SaaS", "Logistics", "Media", "Education", "Manufacturing"];
const REGIONS = ["North", "South", "East", "West", "Central"];
const CURRENCIES = ["INR", "USD", "EUR", "GBP", "SGD"];
const PLATFORMS = ["web", "ios", "android"];
const CARRIERS = ["Swift Freight", "Blue Line Haulage", "Northstar Logistics", "Delhivery Freight", "Maersk Inland", "Ridgeway Carriers", "Coastal Express", "Atlas Trucking", "VRL Cargo", "Summit LTL"];
const DOW = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const DAY = 86400000;
const START = Date.UTC(2025, 0, 1);
const END = Date.UTC(2026, 11, 29);

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Values listed in a column comment: "placed, shipped or delivered" */
export function enumFromComment(comment?: string): string[] | null {
  if (!comment) return null;
  const cleaned = comment.replace(/\.$/, "");
  if (!/,|\bor\b/.test(cleaned) || cleaned.split(/\s+/).length > 16) return null;
  const parts = cleaned.split(/,\s*|\s+or\s+|\s+and\s+/).map((s) => s.trim()).filter((s) => /^[\w-]+$/.test(s));
  return parts.length >= 2 ? parts : null;
}

const fmtDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** The strftime parts that mapping rules use. */
const fmtAs = (ms: number, f: string) => {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  const mon = d.toLocaleString("en-US", { month: "long", timeZone: "UTC" });
  const part: Record<string, string> = { Y: String(d.getUTCFullYear()), y: p(d.getUTCFullYear() % 100), m: p(d.getUTCMonth() + 1), d: p(d.getUTCDate()), H: p(d.getUTCHours()), I: p(d.getUTCHours() % 12 || 12), M: p(d.getUTCMinutes()), S: p(d.getUTCSeconds()), p: d.getUTCHours() < 12 ? "AM" : "PM", b: mon.slice(0, 3), B: mon };
  return f.replace(/%([A-Za-z])/g, (all, c) => part[c] ?? all);
};
const fmtTs = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

function levelOf(t: Table, byName: Map<string, Table>, seen = new Set<string>()): number {
  if (seen.has(t.name)) return 0;
  seen.add(t.name);
  let lvl = 0;
  for (const c of t.columns) {
    if (c.fk && c.fk.table !== t.name) {
      const p = byName.get(c.fk.table);
      if (p) lvl = Math.max(lvl, 1 + levelOf(p, byName, seen));
    }
  }
  return lvl;
}

export interface SynthOptions {
  scale?: number; // 1 = default sizes
}

/** Generate FK-consistent synthetic rows for every table. Deterministic per table name. */
export function synthesize(tables: Table[], opts: SynthOptions = {}): Record<string, Record<string, unknown>[]> {
  const scale = opts.scale ?? 1;
  const byName = new Map(tables.map((t) => [t.name, t]));
  const referenced = new Set<string>();
  tables.forEach((t) => t.columns.forEach((c) => c.fk && referenced.add(c.fk.table)));
  const order = [...tables].sort((a, b) => levelOf(a, byName) - levelOf(b, byName));
  const data: Record<string, Record<string, unknown>[]> = {};
  const pkValues: Record<string, Map<string, unknown[]>> = {};

  for (const t of order) {
    const rnd = mulberry32(hash(t.name));
    const pick = <T,>(arr: T[]) => arr[Math.floor(rnd() * arr.length)];
    const skewPick = <T,>(arr: T[]) => arr[Math.min(arr.length - 1, Math.floor(arr.length * Math.pow(rnd(), 1.7)))];
    const lvl = levelOf(t, byName);
    const isFact = !referenced.has(t.name) && t.columns.some((c) => c.fk);
    const datePk = t.columns.find((c) => c.pk && (c.category === "date"));
    let n = Math.round(Math.min(2500, 80 * Math.pow(4, lvl) * (isFact ? 3 : 1)) * scale);
    if (datePk) n = Math.round((END - START) / DAY) + 3;
    // a key that is also a foreign key means at most one row per parent
    const oneToOne = t.columns.filter((c) => c.pk).length === 1 ? t.columns.find((c) => c.pk && c.fk && pkValues[c.fk.table]?.get(c.fk.column)?.length) : undefined;
    const parents = oneToOne ? pkValues[oneToOne.fk!.table].get(oneToOne.fk!.column)! : [];
    if (oneToOne) n = Math.round(parents.length * 0.7);
    n = Math.max(5, n);
    const rows: Record<string, unknown>[] = [];
    for (let i = 0; i < n; i++) {
      const row: Record<string, unknown> = {};
      let anchor: number | null = null; // a date generated earlier in this row
      for (const c of t.columns) row[c.name] = gen(c, i);
      rows.push(row);

      function gen(c: Column, i: number): unknown {
        const ln = c.name.toLowerCase();
        if (c === oneToOne && i < parents.length) return parents[i];
        if (c.pk && c.category === "date") {
          const ms = START + i * DAY;
          anchor = ms;
          return fmtDate(ms);
        }
        if (c.pk && c.category === "number") return i + 1;
        if (c.pk) return `${t.name.slice(0, 3)}_${String(i + 1).padStart(5, "0")}`;
        if (c.fk && byName.has(c.fk.table)) {
          const vals = pkValues[c.fk.table]?.get(c.fk.column);
          // a declared key can still point at a column of another type; those values would not load
          if (vals?.length && !(c.category === "number" && typeof vals[0] === "string" && isNaN(Number(vals[0])))) {
            if (c.category === "date" || c.category === "timestamp") {
              // trend: later dates are more frequent
              const v = vals[Math.min(vals.length - 1, Math.floor(vals.length * Math.pow(rnd(), 0.75)))];
              anchor = Date.parse(String(v));
              return v;
            }
            return skewPick(vals);
          }
        }
        if (datePk) {
          // derived calendar attributes
          const d = new Date(anchor ?? START + i * DAY);
          if (ln === "year") return d.getUTCFullYear();
          if (ln === "quarter") return Math.floor(d.getUTCMonth() / 3) + 1;
          if (ln === "month") return d.getUTCMonth() + 1;
          if (/day_of_week|weekday|dow/.test(ln)) return DOW[d.getUTCDay()];
          if (/weekend/.test(ln)) return d.getUTCDay() === 0 || d.getUTCDay() === 6;
          if (ln === "day" || ln === "day_of_month") return d.getUTCDate();
        }
        if (c.nullable && !c.fk && c.category === "string" && rnd() < 0.03) return null;
        if (c.dateText) return fmtAs(START + Math.floor(rnd() * ((END - START) / 60000)) * 60000, c.dateText);
        const en = enumFromComment(c.comment);
        if (en) return en[Math.min(en.length - 1, Math.floor(en.length * Math.pow(rnd(), 1.4)))];
        switch (c.category) {
          case "boolean":
            return rnd() < 0.82;
          case "date":
          case "timestamp": {
            let ms: number;
            if (/cancel|churn|end|closed/.test(ln)) {
              if (rnd() < 0.78) return null;
              ms = (anchor ?? START) + Math.floor(rnd() * 200) * DAY;
              if (ms > END) ms = END;
            } else if (/last_seen|updated|modified|posted/.test(ln) && anchor) {
              ms = Math.min(END, anchor + Math.floor(rnd() * (ln.includes("posted") ? 2 : 120)) * DAY);
            } else if (anchor && /deliver|arriv|eta/.test(ln)) {
              ms = Math.min(END, anchor + (1 + Math.floor(rnd() * 5)) * DAY);
            } else if (anchor && /created|_at$|time/.test(ln)) {
              ms = anchor;
            } else if (/signup|opened|started|joined|birth|created/.test(ln) && !isFact) {
              ms = START - 365 * DAY + Math.floor(rnd() * 700) * DAY;
            } else {
              ms = START + Math.floor(((END - START) / DAY) * Math.pow(rnd(), 0.75)) * DAY;
            }
            if (anchor === null) anchor = ms;
            if (c.category === "timestamp") return fmtTs(ms + Math.floor(rnd() * DAY));
            return fmtDate(ms);
          }
          case "number": {
            if (/pallet/.test(ln)) return 1 + Math.floor(rnd() * 26);
            if (/weight|_kg$|lbs/.test(ln)) return Math.round((80 + Math.pow(rnd(), 1.6) * 19000) * 10) / 10;
            if (/distance|_km$|miles/.test(ln)) return Math.round((25 + Math.pow(rnd(), 1.3) * 2400) * 10) / 10;
            if (/qty|quantity|units|count/.test(ln)) return 1 + Math.floor(Math.pow(rnd(), 2) * 6);
            if (/score|rating|age|percent|pct/.test(ln)) return 1 + Math.floor(rnd() * 99);
            if (/discount/.test(ln)) return rnd() < 0.6 ? 0 : Math.round(rnd() * 5000) / 100;
            if (/unit_price|price/.test(ln)) return Math.round((5 + Math.pow(rnd(), 2) * 495) * 100) / 100;
            if (/mrr|arr/.test(ln)) return pick([0, 29, 49, 99, 199, 499, 1299]);
            if (/amount|revenue|total|balance|value|cost|spend|sales|fee|charge|linehaul|surcharge|accessorial/.test(ln)) {
              const v = Math.round(Math.exp(3 + rnd() * 5) * 100) / 100;
              return /balance/.test(ln) ? v * 4 : v;
            }
            if (ln === "year") return 2025 + Math.floor(rnd() * 2);
            if (ln === "month") return 1 + Math.floor(rnd() * 12);
            return Math.floor(rnd() * 1000);
          }
          case "json":
            return JSON.stringify({ source: pick(["organic", "ads", "referral", "email"]), version: 1 + Math.floor(rnd() * 3) });
          default: {
            if (/email/.test(ln)) return `${pick(FIRST).toLowerCase()}.${pick(LAST).toLowerCase().replace("ü", "u")}${i}@example.com`;
            if (/account_name|company|org/.test(ln)) return `${pick(COMPANIES)} ${pick(SUFFIX)}`;
            if (/product_name|item_name/.test(ln)) return `${pick(BRANDS)} ${pick(NOUNS)}`;
            if (/store_name|branch/.test(ln)) return `${pick(CITIES)} ${pick(["Central", "Mall", "Online", "Outlet"])}`;
            if (/carrier_name/.test(ln)) return CARRIERS[i % CARRIERS.length] + (i >= CARRIERS.length ? ` ${Math.floor(i / CARRIERS.length) + 1}` : "");
            if (/scac/.test(ln)) return (CARRIERS[i % CARRIERS.length].replace(/[^A-Z]/g, "") + "XXXX").slice(0, 3) + String.fromCharCode(65 + (i % 26));
            if (/facility_name|location_name|warehouse|site_name/.test(ln)) return `${pick(CITIES)} ${pick(["DC", "Plant", "Cross-dock", "Hub", "Port"])}`;
            if (/order_ref|_ref$|reference|po_number/.test(ln)) return `PO-${String(400000 + Math.floor(rnd() * 99999))}`;
            if (/name/.test(ln)) return `${pick(FIRST)} ${pick(LAST)}`;
            if (/country/.test(ln)) return skewPick(COUNTRIES);
            if (/city/.test(ln)) return skewPick(CITIES);
            if (/currency/.test(ln)) return skewPick(CURRENCIES);
            if (/category/.test(ln)) return pick(CATEGORIES);
            if (/brand/.test(ln)) return pick(BRANDS);
            if (/merchant|vendor/.test(ln)) return skewPick(MERCHANTS);
            if (/industry/.test(ln)) return pick(INDUSTRIES);
            if (/region/.test(ln)) return pick(REGIONS);
            if (/platform|device|os/.test(ln)) return skewPick(PLATFORMS);
            if (/session|uuid|token|hash/.test(ln)) return Math.floor(rnd() * 0xffffffff).toString(16).padStart(8, "0") + "-" + i.toString(16);
            if (/status/.test(ln)) return skewPick(["active", "pending", "closed"]);
            if (/day_of_week/.test(ln)) return pick(DOW);
            return `${c.name}_${1 + Math.floor(rnd() * 50)}`;
          }
        }
      }
    }
    data[t.name] = rows;
    const pkMap = new Map<string, unknown[]>();
    for (const c of t.columns) {
      if (c.pk || tables.some((o) => o.columns.some((oc) => oc.fk?.table === t.name && oc.fk.column === c.name))) {
        pkMap.set(c.name, rows.map((r) => r[c.name]).filter((v) => v !== null));
      }
    }
    pkValues[t.name] = pkMap;
  }
  return data;
}

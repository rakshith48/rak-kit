// Deploy-time configuration for rak-account. Nothing here is committed with real values: this repo
// is public, so refs, keys and app names arrive as Worker vars (wrangler.toml lists them).

export interface Env {
  /** The identity project's URL, https://<ref>.supabase.co. */
  IDENTITY_URL?: string;
  /** Its anon or publishable key (public by design, the same value every app ships). */
  IDENTITY_ANON_KEY?: string;
  /** The name people see at the top of every page. */
  BRAND?: string;
  /** [{"prefix":"grak","name":"…","home":"/grak"}, …]: the apps one consent covers. */
  APPS?: string;
  /**
   * Optional older sign-in projects that still run their own OAuth server, served at
   * /account/<key>/oauth/consent: {"<key>":{"url":"https://<ref>.supabase.co","anonKey":"…","name":"…"}}.
   */
  REALMS?: string;
}

export interface App {
  prefix: string;
  name: string;
  /** Where the app's web client lives: a path on this origin or an https URL. */
  home?: string;
}

/** A Supabase project whose Auth signs people in on one of these pages. */
export interface Realm {
  /** "identity", or the key under which an older project is served. */
  key: string;
  url: string;
  anonKey: string;
  /** The apps its consent covers. */
  apps: App[];
}

export interface Config {
  brand: string;
  identity: Realm;
  realms: Map<string, Realm>;
}

const NAME = /^[^<>"&\n]{1,60}$/;
const KEY = /^[a-z][a-z0-9]{0,15}$/;
const ORIGIN = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/;

function origin(value: unknown, label: string): string {
  const url = String(value ?? "").replace(/\/+$/, "");
  if (!ORIGIN.test(url)) throw new Error(label + " must be an https origin with no path");
  return url;
}

function anonKey(value: unknown, label: string): string {
  const key = String(value ?? "");
  if (!/^[A-Za-z0-9._-]{20,}$/.test(key)) throw new Error(label + " must be the project's anon or publishable key");
  return key;
}

export function parseApps(raw: string | undefined): App[] {
  const apps = JSON.parse(raw ?? "[]") as App[];
  if (!Array.isArray(apps) || !apps.length) throw new Error("APPS must list at least one app");
  const seen = new Set<string>();
  return apps.map((app) => {
    if (!KEY.test(app?.prefix ?? "")) throw new Error("bad app prefix: " + app?.prefix);
    if (seen.has(app.prefix)) throw new Error("duplicate app prefix: " + app.prefix);
    seen.add(app.prefix);
    if (typeof app.name !== "string" || !NAME.test(app.name)) throw new Error("bad app name: " + app.prefix);
    if (app.home !== undefined && !/^(\/(?!\/)[A-Za-z0-9/_-]*|https:\/\/[^\s"<>]+)$/.test(app.home)) {
      throw new Error("app home must be a path or an https URL: " + app.prefix);
    }
    return { prefix: app.prefix, name: app.name, ...(app.home ? { home: app.home } : {}) };
  });
}

export function parseConfig(env: Env): Config {
  const brand = String(env.BRAND ?? "").trim() || "Your apps";
  if (!NAME.test(brand)) throw new Error("BRAND must be a short plain name");
  const identity: Realm = {
    key: "identity",
    url: origin(env.IDENTITY_URL, "IDENTITY_URL"),
    anonKey: anonKey(env.IDENTITY_ANON_KEY, "IDENTITY_ANON_KEY"),
    apps: parseApps(env.APPS),
  };
  const raw = JSON.parse(env.REALMS ?? "{}") as Record<string, { url?: string; anonKey?: string; name?: string }>;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error("REALMS must be an object");
  const realms = new Map<string, Realm>();
  for (const [key, realm] of Object.entries(raw)) {
    if (!KEY.test(key) || ["assets", "oauth", "identity"].includes(key)) throw new Error("bad realm key: " + key);
    const name = String(realm?.name ?? "");
    if (!NAME.test(name)) throw new Error("bad realm name: " + key);
    realms.set(key, {
      key,
      url: origin(realm?.url, "REALMS." + key + ".url"),
      anonKey: anonKey(realm?.anonKey, "REALMS." + key + ".anonKey"),
      apps: [{ prefix: key, name }],
    });
  }
  return { brand, identity, realms };
}

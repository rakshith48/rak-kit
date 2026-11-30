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
  /** Optional: [{"prefix":"…","name":"…","url":"https://<backend origin>"}, …]: apps whose backend needs each
   *  person to link an account they hold with an outside service first (the link API in README.md). */
  LINKS?: string;
  /** Optional, comma-separated: the https hosts (each with its subdomains) an AI app's consent may return to.
   *  Exact hosts, no subdomains. Defaults to RETURN_HOSTS_DEFAULT. */
  RETURN_HOSTS?: string;
  /** Optional, comma-separated: custom app schemes (a desktop app's own, such as `cursor`) a consent may return to.
   *  None by default. http on localhost is always allowed, for desktop apps. */
  RETURN_SCHEMES?: string;
}

/** Where an AI app's consent may send the browser back to; any other app is refused before Allow is shown. */
export interface Returns {
  hosts: string[];
  schemes: string[];
}

/** An app whose backend keeps a person's credential for an outside service, linked on the home page. */
export interface Link {
  prefix: string;
  name: string;
  /** The backend's https origin; the page calls <url>/link with the person's session. */
  url: string;
  /** Optional plain words for what an AI app reaches through it, shown on the consent page
   *  ("your bank transactions, balances and holdings"). */
  data?: string;
}

export interface App {
  prefix: string;
  name: string;
  /** Where the app's web client lives: a path on this origin or an https URL. */
  home?: string;
}

/** A Supabase project whose Auth signs people in on one of these pages. */
export interface Realm {
  /** "identity": the key the page stores its session under. */
  key: string;
  url: string;
  anonKey: string;
  /** The apps its consent covers. */
  apps: App[];
}

export interface Config {
  brand: string;
  identity: Realm;
  links: Link[];
  returns: Returns;
}

const NAME = /^[^<>"&\n]{1,60}$/;
const DATA = /^[^<>"&\n]{1,120}$/;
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

export function parseLinks(raw: string | undefined): Link[] {
  const links = JSON.parse(raw || "[]") as Link[];
  if (!Array.isArray(links)) throw new Error("LINKS must be a list");
  const seen = new Set<string>();
  return links.map((link) => {
    if (!KEY.test(link?.prefix ?? "")) throw new Error("bad link prefix: " + link?.prefix);
    if (seen.has(link.prefix)) throw new Error("duplicate link prefix: " + link.prefix);
    seen.add(link.prefix);
    if (typeof link.name !== "string" || !NAME.test(link.name)) throw new Error("bad link name: " + link.prefix);
    if (link.data !== undefined && (typeof link.data !== "string" || !DATA.test(link.data))) {
      throw new Error("bad link data: " + link.prefix);
    }
    return {
      prefix: link.prefix,
      name: link.name,
      url: origin(link.url, "link url for " + link.prefix),
      ...(link.data ? { data: link.data } : {}),
    };
  });
}

/** The hosts known AI apps' OAuth callbacks return to. */
export const RETURN_HOSTS_DEFAULT: readonly string[] = [
  "claude.ai",
  "claude.com",
  "chatgpt.com",
  "capy.ai",
  "agent.meta.ai",
];

const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const SCHEME = /^[a-z][a-z0-9+.-]{1,30}$/;
const NOT_APP_SCHEMES = new Set([
  "http",
  "https",
  "javascript",
  "data",
  "vbscript",
  "file",
  "blob",
  "about",
  "filesystem",
]);

const list = (raw: string | undefined) => (raw ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

export function parseReturns(hosts: string | undefined, schemes: string | undefined): Returns {
  const h = hosts?.trim() ? list(hosts) : [...RETURN_HOSTS_DEFAULT];
  for (const host of h) if (!HOST.test(host)) throw new Error("RETURN_HOSTS must be host names: " + host);
  const s = list(schemes);
  for (const scheme of s) {
    if (!SCHEME.test(scheme) || NOT_APP_SCHEMES.has(scheme)) {
      throw new Error("RETURN_SCHEMES must be app schemes: " + scheme);
    }
  }
  return { hosts: h, schemes: s };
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
  return { brand, identity, links: parseLinks(env.LINKS), returns: parseReturns(env.RETURN_HOSTS, env.RETURN_SCHEMES) };
}

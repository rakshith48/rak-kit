// The account pages: sign-in by emailed code or link, OAuth consent for every app, and the AI apps
// a person has connected. One HTML shell, one stylesheet and one script, all served by this Worker
// under a strict CSP (no inline script or style). The script talks only to the realm's Supabase
// Auth REST API with its public anon key.

import type { App, Link, Realm } from "./config.ts";

export type Mode = "home" | "consent";

/** Schemes a browser runs or reads locally instead of handing to a site or an app. */
const BROWSER_SCHEMES = new Set(["javascript:", "data:", "vbscript:", "file:", "blob:", "about:", "filesystem:"]);

/** Where a consent decision may send the browser: the client's own callback, http(s) or a native
 *  app's scheme, never a browser-internal one. */
export function safeDecisionUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    return BROWSER_SCHEMES.has(parsed.protocol) ? null : parsed.toString();
  } catch {
    return null;
  }
}

/** The host a person judges an app by: a name is whatever the app registered itself as. */
export function redirectHost(uri: string): string {
  try {
    const url = new URL(uri);
    if (url.protocol === "http:" || url.protocol === "https:") return url.host;
    return url.host ? url.protocol + "//" + url.host : url.protocol + "//";
  } catch {
    return String(uri);
  }
}

/** A client's self-chosen name, trimmed to fit a heading. */
export function clientLabel(name: unknown): string {
  const clean = String(name ?? "").replace(/[\p{Cc}\p{Cf}]/gu, "").replace(/\s+/g, " ").trim();
  if (!clean) return "An unnamed app";
  return clean.length > 60 ? clean.slice(0, 59) + "…" : clean;
}

/** "A", "A and B", "A, B and C". */
export function joinNames(names: string[]): string {
  if (names.length < 2) return names.join("");
  return names.slice(0, -1).join(", ") + " and " + names[names.length - 1];
}

export const escapeHtml = (s: string) =>
  String(s).replace(/[&"<>']/g, (c) => ({ "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;", "'": "&#39;" })[c]!);

export const STYLE = `
:root {
  color-scheme: light dark;
  --bg: #f6f5f2; --surface: #ffffff; --fill: rgba(30,30,28,0.06); --line: rgba(30,30,28,0.14);
  --ink: #161614; --muted: rgba(22,22,20,0.62); --accent: #1f5fd6; --on-accent: #ffffff; --danger: #c42b1c;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #121211; --surface: #1c1c1a; --fill: rgba(240,240,235,0.08); --line: rgba(240,240,235,0.16);
    --ink: #f2f1ed; --muted: rgba(242,241,237,0.62); --accent: #7aa7ff; --on-accent: #0d1424; --danger: #ff6b5e;
  }
}
* { box-sizing: border-box; }
html, body { margin: 0; background: var(--bg); color: var(--ink); }
body {
  font: 16px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  -webkit-font-smoothing: antialiased; min-height: 100vh; display: flex; justify-content: center;
}
main { width: 100%; max-width: 460px; padding: 48px 20px 40px; }
.brand { font-weight: 600; font-size: 14px; letter-spacing: 0.2px; color: var(--muted); margin: 0; }
h1 { font-size: 28px; line-height: 1.15; letter-spacing: -0.4px; font-weight: 650; margin: 20px 0 10px; overflow-wrap: anywhere; }
.lede { color: var(--muted); margin: 0 0 24px; }
.lede strong { color: var(--ink); font-weight: 600; overflow-wrap: anywhere; }
.label { display: block; font-size: 13px; font-weight: 600; color: var(--muted); margin: 0 2px 6px; }
.card { background: var(--surface); border: 1px solid var(--line); border-radius: 14px; margin: 0 0 20px; padding: 0; list-style: none; }
.card > li, .card > div { padding: 12px 14px; }
.card > li + li, .card > div + div { border-top: 1px solid var(--line); }
.row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.sub { color: var(--muted); font-size: 13px; margin: 2px 0 0; }
.mono { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 14px; overflow-wrap: anywhere; }
a { color: var(--accent); }
input, textarea {
  width: 100%; font: inherit; font-size: 17px; color: var(--ink); background: var(--surface);
  border: 1px solid var(--line); border-radius: 10px; padding: 13px 14px; outline: none;
}
textarea { font-size: 15px; resize: vertical; min-height: 96px; }
input:focus-visible, textarea:focus-visible { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 25%, transparent); }
input.code { font-variant-numeric: tabular-nums; letter-spacing: 5px; font-size: 22px; text-align: center; }
.actions { display: grid; gap: 10px; margin-top: 16px; }
button {
  font: inherit; font-weight: 600; border: 0; border-radius: 10px; min-height: 48px; padding: 0 20px; cursor: pointer;
}
button:disabled { opacity: 0.5; cursor: default; }
button:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
.primary { background: var(--accent); color: var(--on-accent); }
.secondary { background: var(--fill); color: var(--ink); }
.quiet { background: none; color: var(--accent); min-height: 40px; padding: 0 4px; font-weight: 500; font-size: 15px; }
.danger { background: none; color: var(--danger); min-height: 36px; padding: 0 6px; font-weight: 500; font-size: 15px; }
.error { color: var(--danger); font-size: 15px; margin: 12px 2px 0; }
.note { color: var(--muted); font-size: 13px; margin: 18px 2px 0; }
[hidden] { display: none !important; }
`;

export const SCRIPT = String.raw`
"use strict";
const cfg = document.documentElement.dataset;
const MODE = cfg.mode;
const BASE = cfg.base;
const APPS = JSON.parse(cfg.apps || "[]");
const LINKS = JSON.parse(cfg.links || "[]");
const KEY = "account.session." + cfg.realm;
const params = new URLSearchParams(location.search);
const authorizationId = params.get("authorization_id");
const $ = (id) => document.getElementById(id);
const STEPS = ["step-email", "step-code", "step-consent", "step-home", "step-link", "step-done", "step-problem"];

function show(step) {
  for (const s of STEPS) {
    const el = $(s);
    if (el) el.hidden = s !== step;
  }
  const focus = { "step-email": "email", "step-code": "code", "step-link": "link-email" }[step];
  if (focus) $(focus).focus();
}
function failed() {
  problem("Something went wrong on this page. Reload it to try again.");
}
function problem(text) {
  $("problem-text").textContent = text;
  show("step-problem");
}
function error(where, text) {
  $(where).textContent = text || "";
  $(where).hidden = !text;
}
function busy(button, on, label) {
  button.disabled = on;
  if (label) button.textContent = label;
}
const BROWSER_SCHEMES = new Set(["javascript:", "data:", "vbscript:", "file:", "blob:", "about:", "filesystem:"]);
function safeUrl(url) {
  try { const u = new URL(url); return BROWSER_SCHEMES.has(u.protocol) ? null : u.toString(); } catch { return null; }
}
function hostOf(uri) {
  try {
    const u = new URL(uri);
    if (u.protocol === "http:" || u.protocol === "https:") return u.host;
    return u.host ? u.protocol + "//" + u.host : u.protocol + "//";
  } catch { return String(uri); }
}
function label(name) {
  const clean = String(name == null ? "" : name).replace(/[\p{Cc}\p{Cf}]/gu, "").replace(/\s+/g, " ").trim();
  if (!clean) return "An unnamed app";
  return clean.length > 60 ? clean.slice(0, 59) + "…" : clean;
}
function joinNames(names) {
  if (names.length < 2) return names.join("");
  return names.slice(0, -1).join(", ") + " and " + names[names.length - 1];
}

async function auth(path, opts) {
  const o = opts || {};
  const res = await fetch(cfg.supabaseUrl + "/auth/v1" + path, {
    method: o.method || "GET",
    headers: Object.assign(
      { apikey: cfg.anonKey, "Content-Type": "application/json", "X-Supabase-Api-Version": "2024-01-01" },
      o.token ? { Authorization: "Bearer " + o.token } : {},
    ),
    body: o.body ? JSON.stringify(o.body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) {
    const e = new Error((data && (data.msg || data.error_description || data.message)) || "HTTP " + res.status);
    e.status = res.status;
    throw e;
  }
  return data;
}

function session() {
  try {
    const s = JSON.parse(sessionStorage.getItem(KEY) || "null");
    return s && s.expires_at * 1000 > Date.now() + 30000 ? s : null;
  } catch { return null; }
}
function keep(token, expiresAt, email) {
  sessionStorage.setItem(KEY, JSON.stringify({ access_token: token, expires_at: expiresAt, user: { email: email || "" } }));
}
function forget() {
  sessionStorage.removeItem(KEY);
}
// A link signs in only the browser that asked for it: the request leaves a marker (shared across
// this origin's tabs, because the email's link opens a new one), and a session arriving in the
// fragment without one is ignored rather than adopted.
const PENDING = "account.pending." + cfg.realm;
function expectLink() {
  localStorage.setItem(PENDING, String(Date.now()));
}
function linkExpected() {
  const at = Number(localStorage.getItem(PENDING));
  localStorage.removeItem(PENDING);
  return at > 0 && Date.now() - at < 3600 * 1000;
}

async function signedIn() {
  return MODE === "consent" ? loadRequest() : loadHome();
}

async function loadRequest() {
  const s = session();
  if (!s) return show("step-email");
  let data;
  try {
    data = await auth("/oauth/authorizations/" + encodeURIComponent(authorizationId), { token: s.access_token });
  } catch (e) {
    if (e.status === 401 || e.status === 403) {
      forget();
      return show("step-email");
    }
    return problem("That request wasn't found (" + e.message + "). It may have expired. Start connecting again from the app you were using.");
  }
  if (!data || typeof data !== "object") {
    return problem("That request came back empty. Start connecting again from the app you were using.");
  }
  if (!("authorization_id" in data)) {
    const url = safeUrl(data.redirect_url);
    if (!url) return problem("That app's return address isn't one this page will open.");
    show("step-done");
    return location.assign(url);
  }
  const name = label(data.client && data.client.name);
  $("title").textContent = "Connect " + name;
  $("client-name").textContent = name;
  $("client-name-2").textContent = name;
  $("redirect-host").textContent = hostOf(data.redirect_uri);
  const scopes = String(data.scope || "").trim();
  $("scopes").textContent = scopes ? "Scopes it asked for: " + scopes : "";
  $("scopes").hidden = !scopes;
  $("signed-in-as").textContent = (s.user && s.user.email) || "you";
  document.title = "Connect " + name + " · " + cfg.brand;
  show("step-consent");
}

async function decide(approve) {
  const allow = $("allow"), deny = $("deny");
  const s = session();
  if (!s) return show("step-email");
  busy(allow, true, approve ? "Allowing…" : "Allow");
  busy(deny, true, approve ? "Deny" : "Denying…");
  error("consent-error", "");
  try {
    const data = await auth("/oauth/authorizations/" + encodeURIComponent(authorizationId) + "/consent", {
      method: "POST",
      token: s.access_token,
      body: { action: approve ? "approve" : "deny" },
    });
    const url = safeUrl(data.redirect_url);
    if (!url) throw new Error("that app's return address isn't one this page will open");
    $("done-text").textContent = approve ? "Allowed. Taking you back to the app…" : "Denied. Taking you back to the app…";
    show("step-done");
    location.assign(url);
  } catch (e) {
    error("consent-error", "That didn't go through: " + e.message + ". Try again, or start over from the app.");
    busy(allow, false, "Allow");
    busy(deny, false, "Deny");
  }
}

async function loadHome() {
  const s = session();
  if (!s) return show("step-email");
  $("home-email").textContent = (s.user && s.user.email) || "you";
  const list = $("apps");
  list.replaceChildren();
  for (const app of APPS) {
    const li = document.createElement("li");
    li.dataset.testid = "account.app." + app.prefix;
    if (app.home) {
      const a = document.createElement("a");
      a.href = app.home;
      a.textContent = app.name;
      li.append(a);
    } else {
      li.textContent = app.name;
      const sub = document.createElement("p");
      sub.className = "sub";
      sub.textContent = "On your phone";
      li.append(sub);
    }
    list.append(li);
  }
  show("step-home");
  await Promise.all([loadGrants(s), loadLinks(s)]);
}

// Accounts with an outside service that an app's backend keeps for this person (LINKS): the
// backend's link API, called with this page's session, never with an AI app's token.
async function linkApi(link, path, opts) {
  const o = opts || {};
  const s = session();
  if (!s) {
    const e = new Error("signed out");
    e.signedOut = true;
    throw e;
  }
  let res;
  try {
    res = await fetch(link.url + "/link" + path, {
      method: o.method || "GET",
      headers: { Authorization: "Bearer " + s.access_token, "Content-Type": "application/json" },
      body: o.body ? JSON.stringify(o.body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new Error(link.name + " didn't answer");
  }
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) {
    // The session itself is checked above; a 401 here is this backend refusing it, which signing
    // in again on this page wouldn't fix, so the page keeps its session and shows the reason.
    const e = new Error(res.status === 401
      ? link.name + " didn't accept your sign-in (" + ((data && data.error) || "401") + ")"
      : (data && data.error) || "HTTP " + res.status);
    e.status = res.status;
    throw e;
  }
  return data || {};
}

let linksRun = 0;
async function loadLinks(s) {
  const list = $("links");
  if (!list) return;
  const run = ++linksRun;
  error("links-error", "");
  list.replaceChildren();
  for (const link of LINKS) {
    const li = document.createElement("li");
    li.className = "row";
    li.dataset.testid = "account.link." + link.prefix;
    const text = document.createElement("div");
    const name = document.createElement("div");
    name.textContent = link.name;
    const status = document.createElement("p");
    status.className = "sub";
    status.textContent = "Checking…";
    text.append(name, status);
    const button = document.createElement("button");
    button.type = "button";
    button.hidden = true;
    li.append(text, button);
    list.append(li);
    let state;
    try {
      state = await linkApi(link, "");
    } catch (e) {
      if (run !== linksRun) return;
      if (e.signedOut) return show("step-email");
      status.textContent = "Couldn't check (" + e.message + "). Reload the page to try again.";
      continue;
    }
    if (run !== linksRun) return;
    if (state.linked) {
      status.textContent = state.account ? "Linked as " + state.account : "Linked";
      button.className = "danger";
      button.textContent = "Unlink";
      button.dataset.testid = "account.unlink." + link.prefix;
      button.onclick = async () => {
        busy(button, true, "Unlinking…");
        try {
          await linkApi(link, "", { method: "DELETE" });
          await loadLinks(s);
        } catch (e) {
          busy(button, false, "Unlink");
          error("links-error", link.name + " wasn't unlinked (" + e.message + "). Try again.");
        }
      };
    } else {
      status.textContent = "Not linked. AI apps you connect can't use " + link.name + " until you link it.";
      button.className = "quiet";
      button.textContent = "Link";
      button.dataset.testid = "account.startLink." + link.prefix;
      button.onclick = () => startLink(link);
    }
    button.hidden = false;
  }
}

let linking = null;
function startLink(link) {
  linking = link;
  const s = session();
  for (const id of ["link-name", "link-name-2", "link-name-3", "link-name-4"]) $(id).textContent = link.name;
  $("link-email").value = (s && s.user && s.user.email) || "";
  $("link-paste").value = "";
  $("link-paste-form").hidden = true;
  $("link-email-form").hidden = false;
  error("link-email-error", "");
  error("link-paste-error", "");
  show("step-link");
}

async function sendLink(where) {
  const button = where === "link-paste-error" ? $("link-resend") : $("link-send");
  const label = button.textContent;
  const email = where === "link-paste-error" ? $("link-sent-to").textContent : $("link-email").value.trim();
  error(where, "");
  if (!email) return error(where, "Enter the email you sign in to " + linking.name + " with.");
  busy(button, true, "Sending…");
  try {
    await linkApi(linking, "/send", { method: "POST", body: { email } });
    $("link-sent-to").textContent = email;
    $("link-email-form").hidden = true;
    $("link-paste-form").hidden = false;
    $("link-paste").focus();
  } catch (e) {
    if (e.signedOut) return show("step-email");
    error(where, e.message);
  } finally {
    busy(button, false, label);
  }
}

async function loadGrants(s) {
  const list = $("grants");
  error("grants-error", "");
  let grants;
  try {
    grants = await auth("/user/oauth/grants", { token: s.access_token });
  } catch (e) {
    if (e.status === 401 || e.status === 403) {
      forget();
      return show("step-email");
    }
    return error("grants-error", "Connected apps didn't load. Reload the page to try again.");
  }
  list.replaceChildren();
  if (!Array.isArray(grants) || !grants.length) {
    const li = document.createElement("li");
    li.className = "sub";
    li.textContent = "No AI apps connected.";
    list.append(li);
    return;
  }
  for (const g of grants) {
    const id = g.client && g.client.id;
    const li = document.createElement("li");
    li.className = "row";
    const text = document.createElement("div");
    const name = document.createElement("div");
    name.textContent = label(g.client && g.client.name);
    const since = document.createElement("p");
    since.className = "sub";
    since.textContent = g.granted_at ? "Since " + new Date(g.granted_at).toLocaleDateString() : "";
    text.append(name, since);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "danger";
    button.textContent = "Disconnect";
    button.dataset.testid = "account.revoke." + id;
    button.addEventListener("click", async () => {
      busy(button, true, "Disconnecting…");
      try {
        await auth("/user/oauth/grants?client_id=" + encodeURIComponent(id), { method: "DELETE", token: s.access_token });
        await loadGrants(s);
      } catch (e) {
        busy(button, false, "Disconnect");
        error("grants-error", "That app wasn't disconnected (" + e.message + "). Try again.");
      }
    });
    li.append(text, button);
    list.append(li);
  }
}

$("email-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const email = $("email").value.trim();
  const button = $("send-code");
  error("email-error", "");
  if (!email) return error("email-error", "Enter your email.");
  busy(button, true, "Sending…");
  try {
    const back = location.origin + location.pathname + location.search;
    expectLink();
    await auth("/otp?redirect_to=" + encodeURIComponent(back), { method: "POST", body: { email, create_user: false } });
    $("sent-to").textContent = email;
    show("step-code");
  } catch (e) {
    error("email-error", e.status === 429
      ? "Too many codes asked for. Wait a minute, then try again."
      : "No code could be sent to that address. Use the email you sign in to your apps with.");
  } finally {
    busy(button, false, "Email me a code");
  }
});

$("code-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("verify");
  error("code-error", "");
  busy(button, true, "Checking…");
  let data;
  try {
    data = await auth("/verify", {
      method: "POST",
      body: { type: "email", email: $("sent-to").textContent, token: $("code").value.trim() },
    });
  } catch {
    return error("code-error", "That code didn't work. Check the latest email, or send a new one.");
  } finally {
    busy(button, false, "Continue");
  }
  localStorage.removeItem(PENDING);
  keep(data.access_token, data.expires_at, data.user && data.user.email);
  await signedIn().catch(failed);
});

$("different-email").addEventListener("click", () => show("step-email"));
if ($("link-email-form")) {
  $("link-email-form").addEventListener("submit", (event) => {
    event.preventDefault();
    sendLink("link-email-error").catch(failed);
  });
  $("link-resend").addEventListener("click", () => sendLink("link-paste-error").catch(failed));
  $("link-paste-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = $("link-finish");
    error("link-paste-error", "");
    busy(button, true, "Linking…");
    try {
      await linkApi(linking, "", {
        method: "POST",
        body: { email: $("link-sent-to").textContent, link: $("link-paste").value.trim() },
      });
      $("link-paste").value = "";
      await loadHome();
    } catch (e) {
      if (e.signedOut) return show("step-email");
      error("link-paste-error", e.message);
    } finally {
      busy(button, false, "Link");
    }
  });
  for (const id of ["link-cancel", "link-cancel-2"]) {
    $(id).addEventListener("click", () => {
      $("link-paste").value = "";
      loadHome().catch(failed);
    });
  }
}
for (const id of ["switch-account", "sign-out"]) {
  const el = $(id);
  if (!el) continue;
  el.addEventListener("click", async () => {
    const s = session();
    forget();
    if (s && id === "sign-out") await auth("/logout?scope=local", { method: "POST", token: s.access_token }).catch(() => null);
    show("step-email");
  });
}
if ($("allow")) {
  $("allow").addEventListener("click", () => decide(true));
  $("deny").addEventListener("click", () => decide(false));
}

// The emailed link lands back on this page with the session in the fragment.
const STOP = {};
async function fromLink() {
  const hash = new URLSearchParams(location.hash.slice(1));
  if (!hash.has("access_token") && !hash.has("error")) return;
  history.replaceState(null, "", location.pathname + location.search);
  if (hash.has("error")) {
    localStorage.removeItem(PENDING);
    show("step-email");
    error("email-error", "That sign-in link didn't work (" + (hash.get("error_description") || hash.get("error")) + "). Send a new one.");
    return STOP;
  }
  if (!linkExpected()) {
    show("step-email");
    error("email-error", "That sign-in link was asked for somewhere else. Send a code from this page instead.");
    return STOP;
  }
  const token = hash.get("access_token");
  const expiresAt = Number(hash.get("expires_at")) || Math.floor(Date.now() / 1000) + Number(hash.get("expires_in") || 3600);
  const user = await auth("/user", { token }).catch(() => null);
  keep(token, expiresAt, user && user.email);
}

if (MODE === "consent" && !authorizationId) {
  problem("This link is missing its request. Start connecting again from the app you were using.");
} else {
  fromLink().then((stop) => (stop === STOP ? null : signedIn())).catch(failed);
}
`;

/** Changes with the script and stylesheet, so a page never loads a cached copy of an older one. */
export const ASSET_VERSION = (() => {
  let h = 0x811c9dc5;
  for (const ch of SCRIPT + STYLE) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  return h.toString(36);
})();

export interface PageOptions {
  mode: Mode;
  realm: Realm;
  brand: string;
  base: string;
  /** Accounts to link on the home page; none by default. */
  links?: Link[];
}

/** The HTML shell. Every value is attribute- or text-escaped; the script fills the rest in. */
export function renderPage({ mode, realm, brand, base, links = [] }: PageOptions): string {
  const names = joinNames(realm.apps.map((a: App) => a.name));
  const b = escapeHtml(brand);
  const attrs = [
    ["mode", mode],
    ["realm", realm.key],
    ["base", base],
    ["brand", brand],
    ["supabase-url", realm.url],
    ["anon-key", realm.anonKey],
    ["apps", JSON.stringify(realm.apps)],
    ["links", JSON.stringify(mode === "home" ? links : [])],
  ].map(([k, v]) => "data-" + k + '="' + escapeHtml(v) + '"').join(" ");
  const consent = mode === "consent";
  return `<!doctype html>
<html lang="en" ${attrs}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex">
<title>${consent ? "Connect an app" : "Your account"} · ${b}</title>
<link rel="stylesheet" href="${base}/assets/account.css?v=${ASSET_VERSION}">
<script src="${base}/assets/account.js?v=${ASSET_VERSION}" defer></script>
</head>
<body>
<main>
  <p class="brand">${b}</p>

  <section id="step-email" hidden aria-labelledby="email-title" data-testid="account.stepEmail">
    <h1 id="email-title">${consent ? "Sign in to connect" : "Sign in"}</h1>
    <p class="lede">${
    consent
      ? "An app wants to use " + escapeHtml(names) + " as you. Sign in, and you'll see who's asking."
      : "Sign in to see the AI apps connected to " + escapeHtml(names) + "."
  } Use the email you sign in to your apps with.</p>
    <form id="email-form" novalidate>
      <label class="label" for="email">Email</label>
      <input id="email" data-testid="account.email" type="email" autocomplete="email" inputmode="email" required placeholder="you@example.com">
      <div class="actions"><button id="send-code" data-testid="account.sendCode" class="primary" type="submit">Email me a code</button></div>
      <p id="email-error" class="error" role="alert" hidden data-testid="account.emailError"></p>
    </form>
  </section>

  <section id="step-code" hidden aria-labelledby="code-title" data-testid="account.stepCode">
    <h1 id="code-title">Check your email</h1>
    <p class="lede">We emailed <strong id="sent-to" data-testid="account.sentTo"></strong>. Enter the code from it, or open its link on this device.</p>
    <form id="code-form" novalidate>
      <label class="label" for="code">Code</label>
      <input id="code" data-testid="account.code" class="code" inputmode="numeric" autocomplete="one-time-code" maxlength="10" required placeholder="••••••">
      <div class="actions">
        <button id="verify" data-testid="account.verify" class="primary" type="submit">Continue</button>
        <button id="different-email" data-testid="account.differentEmail" class="quiet" type="button">Use a different email</button>
      </div>
      <p id="code-error" class="error" role="alert" hidden data-testid="account.codeError"></p>
    </form>
  </section>
${
    consent
      ? `
  <section id="step-consent" hidden aria-labelledby="title" data-testid="account.stepConsent">
    <h1 id="title">Connect an app</h1>
    <p class="lede"><strong id="client-name" data-testid="account.clientName"></strong> will act as <strong id="signed-in-as" data-testid="account.signedInAs"></strong> in ${
        escapeHtml(names)
      }. Its answers go through that app's AI provider.</p>
    <span class="label">It can</span>
    <ul class="card">
      <li>Read what you can see in ${
        escapeHtml(names)
      }<p class="sub" id="scopes" hidden data-testid="account.scopes"></p></li>
      <li>Add things as you<p class="sub">Marked as added by <span id="client-name-2"></span>. Each app keeps its own limits on what it may change and how much an hour.</p></li>
    </ul>
    <ul class="card">
      <li>After you choose, you go back to<p class="sub mono" id="redirect-host" data-testid="account.redirectHost"></p></li>
    </ul>
    <div class="actions">
      <button id="allow" data-testid="account.allow" class="primary" type="button">Allow</button>
      <button id="deny" data-testid="account.deny" class="secondary" type="button">Deny</button>
    </div>
    <p id="consent-error" class="error" role="alert" hidden data-testid="account.consentError"></p>
    <p class="note">Disconnect it any time on <a href="${base}">your account page</a>. <button id="switch-account" class="quiet" type="button" data-testid="account.switchAccount">Not you?</button></p>
  </section>

  <section id="step-done" hidden data-testid="account.stepDone">
    <h1>One moment</h1>
    <p class="lede" id="done-text" role="status">Taking you back to the app…</p>
  </section>`
      : `
  <section id="step-home" hidden aria-labelledby="home-title" data-testid="account.stepHome">
    <h1 id="home-title">Your account</h1>
    <p class="lede">Signed in as <strong id="home-email" data-testid="account.homeEmail"></strong>.</p>
    <span class="label">Apps</span>
    <ul class="card" id="apps" data-testid="account.apps"></ul>
${
        links.length
          ? `
    <span class="label">Linked accounts</span>
    <ul class="card" id="links" data-testid="account.links"></ul>
    <p id="links-error" class="error" role="alert" hidden data-testid="account.linksError"></p>`
          : ""
      }
    <span class="label">Connected AI apps</span>
    <ul class="card" id="grants" data-testid="account.grants"></ul>
    <p id="grants-error" class="error" role="alert" hidden data-testid="account.grantsError"></p>
    <p class="note">Disconnecting stops the app at once from getting new access; what it already holds lasts up to an hour.</p>
    <div class="actions"><button id="sign-out" data-testid="account.signOut" class="secondary" type="button">Sign out</button></div>
  </section>
${
        links.length
          ? `
  <section id="step-link" hidden aria-labelledby="link-title" data-testid="account.stepLink">
    <h1 id="link-title">Link <span id="link-name"></span></h1>
    <p class="lede">AI apps you connect can then use your <span id="link-name-2"></span> account as you. Sign in to it here once; this page never asks for a password.</p>
    <form id="link-email-form" novalidate>
      <label class="label" for="link-email"><span id="link-name-3"></span> email</label>
      <input id="link-email" data-testid="account.linkEmail" type="email" autocomplete="email" inputmode="email" required>
      <div class="actions">
        <button id="link-send" data-testid="account.linkSend" class="primary" type="submit">Email me a sign-in link</button>
        <button id="link-cancel" class="quiet" type="button">Cancel</button>
      </div>
      <p id="link-email-error" class="error" role="alert" hidden data-testid="account.linkEmailError"></p>
    </form>
    <form id="link-paste-form" hidden novalidate>
      <p class="lede">A sign-in link is on its way to <strong id="link-sent-to" data-testid="account.linkSentTo"></strong>. In that email, <strong>press and hold</strong> (or right-click) the link, copy it, and paste it here within 10 minutes. Don't tap it: that may open the <span id="link-name-4"></span> app instead.</p>
      <label class="label" for="link-paste">Sign-in link</label>
      <textarea id="link-paste" data-testid="account.linkPaste" rows="4" required autocomplete="off" spellcheck="false"></textarea>
      <div class="actions">
        <button id="link-finish" data-testid="account.linkFinish" class="primary" type="submit">Link</button>
        <button id="link-resend" class="quiet" type="button">Send a new link</button>
        <button id="link-cancel-2" class="quiet" type="button">Cancel</button>
      </div>
      <p id="link-paste-error" class="error" role="alert" hidden data-testid="account.linkPasteError"></p>
    </form>
  </section>`
          : ""
      }`
  }

  <section id="step-problem" hidden data-testid="account.stepProblem">
    <h1>Connecting an app</h1>
    <p class="lede" id="problem-text" role="alert" data-testid="account.problem"></p>
  </section>
</main>
</body>
</html>
`;
}

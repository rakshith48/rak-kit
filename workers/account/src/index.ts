// rak-account: the account pages every app shares, served at /account on the apps' web origin (a
// Vercel rewrite sends /account/* here) and on its own workers.dev URL.
//
//   /account                         sign in; your apps, accounts to link (LINKS) and the AI apps you've
//                                    connected, with Disconnect
//   /account/oauth/consent           the identity project's OAuth consent page (its authorization path)
//   /account/assets/account.{js,css} the one script and stylesheet
//   /account/<anything else>         redirects to /account (retired pages, such as Tempo's own
//                                    consent page until 2026-11-30, land on the account page)
//
// Configuration is deploy-time vars (config.ts): nothing private is in this repo.

import { type Config, type Env, parseConfig, type Realm } from "./config.ts";
import { type Mode, renderPage, SCRIPT, STYLE } from "./page.ts";

export const BASE = "/account";

export function securityHeaders(type: string, connect?: string): Record<string, string> {
  return {
    "Content-Type": type,
    "Content-Security-Policy": [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data:",
      "connect-src " + (connect ?? "'none'"),
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join("; "),
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "X-Robots-Tag": "noindex",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  };
}

const text = (status: number, body: string, extra: Record<string, string> = {}) =>
  new Response(body, {
    status,
    headers: { ...securityHeaders("text/plain; charset=utf-8"), "Cache-Control": "no-store", ...extra },
  });

export function createHandler() {
  let cached: { key: string; config: Config } | undefined;
  const setup = (env: Env) => {
    const key = [
      env.IDENTITY_URL,
      env.IDENTITY_ANON_KEY,
      env.BRAND,
      env.APPS,
      env.LINKS,
      env.RETURN_HOSTS,
      env.RETURN_SCHEMES,
    ]
      .join("|");
    if (cached?.key !== key) cached = { key, config: parseConfig(env) };
    return cached.config;
  };

  return function handle(req: Request, env: Env): Response {
    const { pathname } = new URL(req.url);
    if (req.method !== "GET" && req.method !== "HEAD") return text(405, "Method not allowed", { Allow: "GET, HEAD" });
    if (pathname === "/") return new Response(null, { status: 302, headers: { Location: BASE } });
    if (pathname !== BASE && !pathname.startsWith(BASE + "/")) return text(404, "Not found");
    const config = setup(env);
    const rest = pathname.slice(BASE.length).replace(/\/+$/, "");

    const page = (mode: Mode, realm: Realm) =>
      new Response(
        req.method === "HEAD"
          ? null
          : renderPage({ mode, realm, brand: config.brand, base: BASE, links: config.links, returns: config.returns }),
        {
          headers: {
            ...securityHeaders(
              "text/html; charset=utf-8",
              [new URL(realm.url).origin, ...config.links.map((l) => l.url)].join(" "),
            ),
            "Cache-Control": "no-store",
          },
        },
      );
    const asset = (type: string, body: string) =>
      new Response(req.method === "HEAD" ? null : body, {
        headers: { ...securityHeaders(type), "Cache-Control": "public, max-age=300" },
      });

    if (rest === "") return page("home", config.identity);
    if (rest === "/oauth/consent") return page("consent", config.identity);
    if (rest === "/assets/account.js") return asset("text/javascript; charset=utf-8", SCRIPT);
    if (rest === "/assets/account.css") return asset("text/css; charset=utf-8", STYLE);
    if (rest.startsWith("/assets/")) return text(404, "Not found");
    return new Response(null, { status: 302, headers: { Location: BASE, "Cache-Control": "no-store" } });
  };
}

const handle = createHandler();
export default { fetch: (req: Request, env: Env) => handle(req, env) };

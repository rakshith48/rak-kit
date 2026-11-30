// Whether a verified token's session is still alive at its issuer. A signature only says the token
// was issued; when a person disconnects an AI app (or signs out), Supabase Auth ends the session at
// once but its access tokens keep verifying until they expire, up to an hour. A backend that must
// stop serving them sooner asks the issuer: GET <issuer>/user with the token answers 200 while the
// session lives, and once it has ended Auth itself answers 401/403 with an `error_code` (such as
// `session_not_found`). A 401/403 without one comes from the gateway in front of Auth (a wrong or
// rotated apikey) and says nothing about the session, so it is a transient failure, never a refusal. The answer is cached per session for a short time
// (60 seconds by default), so a disconnected app is refused within that time.

import { type Claims, TokenError } from "./token.ts";

export interface SessionCheckOptions {
  /** The issuer's Auth URL, `https://<ref>.supabase.co/auth/v1`, as tokens carry it in `iss`. */
  issuer: string;
  /** The project's publishable (or anon) key, sent as `apikey`. */
  apiKey: string;
  /** How long an answer is trusted. Defaults to 60 seconds. */
  cacheSeconds?: number;
  /** A slower answer fails. Defaults to 5 seconds. */
  timeoutMs?: number;
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /** Seconds since the epoch. */
  now?: () => number;
}

/** Resolves while the token's session is alive; otherwise throws a TokenError, transient when the issuer couldn't be asked. */
export type CheckSession = (token: string, claims: Claims) => Promise<void>;

const MAX_ENTRIES = 1000;

export function createSessionCheck(options: SessionCheckOptions): CheckSession {
  const issuer = options.issuer.replace(/\/+$/, "");
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? (() => Date.now() / 1000);
  const ttl = options.cacheSeconds ?? 60;
  const answers = new Map<string, { alive: boolean; until: number }>();

  return async (token: string, claims: Claims): Promise<void> => {
    if (claims.iss !== issuer) throw new TokenError("the token's issuer isn't trusted");
    const key = typeof claims.session_id === "string" && claims.session_id
      ? claims.sub + "\n" + claims.session_id
      : null;
    const t = now();
    const known = key ? answers.get(key) : undefined;
    if (known && known.until > t) {
      if (known.alive) return;
      throw new TokenError("the session has ended");
    }
    let status: number;
    let ended = false;
    try {
      const response = await fetcher(issuer + "/user", {
        headers: { apikey: options.apiKey, Authorization: "Bearer " + token, Accept: "application/json" },
        redirect: "manual",
        signal: AbortSignal.timeout(options.timeoutMs ?? 5000),
      });
      status = response.status;
      if (status === 401 || status === 403) {
        const body = await response.json().catch(() => null) as { error_code?: unknown } | null;
        ended = typeof body?.error_code === "string" && body.error_code !== "";
      } else {
        await response.body?.cancel();
      }
    } catch {
      throw new TokenError("the session couldn't be checked", true);
    }
    const alive = status === 200;
    if (!alive && !ended) {
      throw new TokenError(
        status === 401 || status === 403
          ? "the session couldn't be checked (the issuer refused the API key)"
          : "the session couldn't be checked",
        true,
      );
    }
    if (key) {
      if (answers.size >= MAX_ENTRIES) {
        for (const [k, v] of answers) if (v.until <= t) answers.delete(k);
        if (answers.size >= MAX_ENTRIES) answers.clear();
      }
      answers.set(key, { alive, until: t + ttl });
    }
    if (!alive) throw new TokenError("the session has ended");
  };
}

// Verifies Supabase Auth access tokens from one or more trusted projects against each project's
// JWKS, with WebCrypto only: no dependencies, so the same file runs on Supabase Edge Functions
// (Deno), Cloudflare Workers and Node. An app's MCP function uses it to accept tokens from the
// identity project as well as its own; the MCP hub uses it to refuse a bad token before fanning out.
//
// Checks, in order: three base64url parts; alg ES256 or RS256 with a kid (legacy HS256 tokens are
// refused); iss is one of the trusted issuers (exact match); the signature verifies with that
// issuer's key for the kid (JWKS fetched on demand, cached, refetched once for an unknown kid);
// exp and nbf with a small clock skew; aud contains the audience; role; a sub; and, when asked,
// an OAuth client_id (only tokens minted through a consent screen carry one).

export interface TrustedIssuer {
  /** The Auth URL, `https://<ref>.supabase.co/auth/v1`, exactly as tokens carry it in `iss`. */
  issuer: string;
  /** Where the issuer's keys are; defaults to `<issuer>/.well-known/jwks.json`. */
  jwksUrl?: string;
}

export interface VerifierOptions {
  issuers: TrustedIssuer[];
  /** Defaults to "authenticated", the aud Supabase Auth puts on user access tokens. */
  audience?: string;
  /** Defaults to "authenticated". */
  role?: string;
  /** Refuse tokens without a client_id claim (session tokens rather than OAuth tokens). */
  requireClientId?: boolean;
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /** Seconds since the epoch. */
  now?: () => number;
  clockSkewSeconds?: number;
  /** How long fetched keys are trusted before a refetch. Defaults to 10 minutes. */
  jwksTtlSeconds?: number;
}

export interface Claims {
  iss: string;
  sub: string;
  aud: string | string[];
  exp: number;
  role: string;
  iat?: number;
  email?: string;
  client_id?: string;
  session_id?: string;
  [claim: string]: unknown;
}

/** A refused token. `reason` is safe to show the caller; it never contains the token. */
export class TokenError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "TokenError";
  }
}

export type VerifyToken = (token: string) => Promise<Claims>;

/** The bearer token from an Authorization header, or null. */
export function bearer(req: Request): string | null {
  const match = /^Bearer\s+([A-Za-z0-9._~+/=-]+)\s*$/i.exec(req.headers.get("Authorization") ?? "");
  return match ? match[1] : null;
}

const ALGORITHMS: Record<
  string,
  { import: EcKeyImportParams | RsaHashedImportParams; verify: AlgorithmIdentifier | EcdsaParams }
> = {
  ES256: { import: { name: "ECDSA", namedCurve: "P-256" }, verify: { name: "ECDSA", hash: "SHA-256" } },
  RS256: {
    import: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    verify: { name: "RSASSA-PKCS1-v1_5" },
  },
};

const REFETCH_COOLDOWN_SECONDS = 30;

interface KeySet {
  keys: Map<string, { alg: string; key: CryptoKey }>;
  fetchedAt: number;
  inflight?: Promise<void>;
}

export function createTokenVerifier(options: VerifierOptions): VerifyToken {
  if (!options.issuers.length) throw new Error("trust at least one issuer");
  const issuers = new Map(options.issuers.map((i) => {
    const issuer = i.issuer.replace(/\/+$/, "");
    if (!/^https?:\/\/[^/]+\/auth\/v1$/.test(issuer)) throw new Error(`not a Supabase Auth URL: ${i.issuer}`);
    return [issuer, i.jwksUrl ?? `${issuer}/.well-known/jwks.json`];
  }));
  const audience = options.audience ?? "authenticated";
  const role = options.role ?? "authenticated";
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? (() => Date.now() / 1000);
  const skew = options.clockSkewSeconds ?? 30;
  const ttl = options.jwksTtlSeconds ?? 600;
  const sets = new Map<string, KeySet>();

  async function load(url: string, set: KeySet): Promise<void> {
    const response = await fetcher(url, { headers: { Accept: "application/json" } });
    if (!response.ok) throw new TokenError(`the issuer's keys are unavailable (${response.status})`);
    const body = await response.json() as { keys?: (JsonWebKey & { kid?: string; alg?: string })[] };
    const keys = new Map<string, { alg: string; key: CryptoKey }>();
    for (const jwk of body.keys ?? []) {
      const alg = jwk.alg ?? (jwk.kty === "EC" ? "ES256" : jwk.kty === "RSA" ? "RS256" : "");
      const params = ALGORITHMS[alg];
      if (!jwk.kid || !params || (alg === "ES256" && jwk.crv !== "P-256")) continue;
      const { kid: _kid, alg: _alg, key_ops: _ops, use: _use, ...material } = jwk as Record<string, unknown>;
      try {
        keys.set(jwk.kid, {
          alg,
          key: await crypto.subtle.importKey("jwk", material as JsonWebKey, params.import, false, ["verify"]),
        });
      } catch {
        // a malformed key is skipped; a token that names it fails as an unknown key
      }
    }
    set.keys = keys;
    set.fetchedAt = now();
  }

  async function keyFor(iss: string, kid: string, alg: string): Promise<CryptoKey> {
    const url = issuers.get(iss)!;
    let set = sets.get(iss);
    if (!set) sets.set(iss, set = { keys: new Map(), fetchedAt: -Infinity });
    const age = now() - set.fetchedAt;
    if (age > ttl || (!set.keys.has(kid) && age > REFETCH_COOLDOWN_SECONDS)) {
      set.inflight ??= load(url, set).finally(() => set!.inflight = undefined);
      await set.inflight;
    }
    const entry = set.keys.get(kid);
    if (!entry) throw new TokenError("no key of the issuer matches the token's kid");
    if (entry.alg !== alg) throw new TokenError("the token's alg doesn't match its key");
    return entry.key;
  }

  return async (token: string): Promise<Claims> => {
    const parts = token.split(".");
    if (parts.length !== 3) throw new TokenError("not a JWT");
    const header = decodeJSON(parts[0]) as { alg?: unknown; kid?: unknown } | null;
    const claims = decodeJSON(parts[1]) as Partial<Claims> | null;
    const signature = decodeBytes(parts[2]);
    if (!header || !claims || !signature) throw new TokenError("not a JWT");
    const alg = typeof header.alg === "string" ? header.alg : "";
    if (!ALGORITHMS[alg]) throw new TokenError("the token isn't signed with ES256 or RS256");
    if (typeof header.kid !== "string" || !header.kid) throw new TokenError("the token has no kid");
    if (typeof claims.iss !== "string" || !issuers.has(claims.iss)) {
      throw new TokenError("the token's issuer isn't trusted");
    }
    const key = await keyFor(claims.iss, header.kid, alg);
    const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    if (alg === "ES256" && signature.length !== 64) throw new TokenError("the signature doesn't verify");
    if (!await crypto.subtle.verify(ALGORITHMS[alg].verify, key, signature, signed)) {
      throw new TokenError("the signature doesn't verify");
    }
    const t = now();
    if (typeof claims.exp !== "number" || claims.exp <= t - skew) throw new TokenError("the token has expired");
    if (typeof claims.nbf === "number" && claims.nbf > t + skew) throw new TokenError("the token isn't valid yet");
    const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!auds.includes(audience)) throw new TokenError("the token is for another audience");
    if (claims.role !== role) throw new TokenError("the token's role isn't allowed");
    if (typeof claims.sub !== "string" || !claims.sub) throw new TokenError("the token has no subject");
    if (options.requireClientId && (typeof claims.client_id !== "string" || !claims.client_id)) {
      throw new TokenError("the token wasn't issued to an OAuth client");
    }
    return claims as Claims;
  };
}

function decodeBytes(part: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(part)) return null;
  try {
    const binary = atob(part.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((part.length + 3) % 4));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

function decodeJSON(part: string): Record<string, unknown> | null {
  const bytes = decodeBytes(part);
  if (!bytes) return null;
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

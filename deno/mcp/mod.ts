// The MCP scaffold every app's MCP function and the hub share. Vendored into an app with
// scripts/kit-sync.sh; see deno/README.md.
export {
  bearer,
  type Claims,
  createTokenVerifier,
  TokenError,
  type TrustedIssuer,
  type VerifierOptions,
  type VerifyToken,
} from "./token.ts";
export { type CheckSession, createSessionCheck, type SessionCheckOptions } from "./session.ts";
export {
  AI_CLIENT_HOSTS,
  corsHeaders,
  metadataPreflight,
  originAllowed,
  protectedResourceMetadata,
  unauthorized,
} from "./http.ts";

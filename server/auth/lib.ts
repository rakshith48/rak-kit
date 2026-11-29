// Pure logic for configure.ts: a profile (auth settings as code) becomes the subset of Supabase's
// auth config it manages, and a diff against what a project has now. No I/O here.

export type TemplateName = "magic_link" | "confirmation" | "invite" | "recovery" | "email_change" | "reauthentication";

export interface Profile {
  /** Shown in logs only. */
  name: string;
  /** The From address is `<local>@<sender domain>`; the domain is a parameter, not part of the profile. */
  sender: { local: string; name: string };
  /** The SMTP login is `<userLocal>@<sender domain>`; its password comes from SMTP_PASS when applying. */
  smtp: { host: string; port: number; userLocal: string };
  otpLength: number;
  otpExpirySeconds: number;
  emailsPerHour: number;
  disableSignup: boolean;
  siteURL: string;
  redirectURLs: string[];
  oauthServer?: { enabled: boolean; authorizationPath: string; dynamicRegistration: boolean };
  /** Every app's bundle ID that may sign in with Apple; the first is the primary client ID. */
  apple?: { enabled: boolean; clientIds: string[] };
  /** Subject and an HTML file (relative to the templates folder) per email Supabase sends. */
  templates: Partial<Record<TemplateName, { subject: string; file: string }>>;
}

export type Config = Record<string, unknown>;

export interface Options {
  senderDomain: string;
}

export const DEFAULT_SENDER_DOMAIN = "app.rakramprakash.com";

/** Keys that hold secrets: never printed, never compared (the API returns a hash). */
export const SECRET_KEYS = new Set(["smtp_pass"]);

/** The auth config keys this profile sets, with their values. `readTemplate` loads a file. */
export function desiredConfig(profile: Profile, options: Options, readTemplate: (file: string) => string): Config {
  const domain = validDomain(options.senderDomain);
  const config: Config = {
    smtp_host: profile.smtp.host,
    smtp_port: String(profile.smtp.port),
    smtp_user: `${profile.smtp.userLocal}@${domain}`,
    smtp_admin_email: `${profile.sender.local}@${domain}`,
    smtp_sender_name: profile.sender.name,
    mailer_otp_length: profile.otpLength,
    mailer_otp_exp: profile.otpExpirySeconds,
    rate_limit_email_sent: profile.emailsPerHour,
    disable_signup: profile.disableSignup,
    external_email_enabled: true,
    site_url: profile.siteURL,
    uri_allow_list: profile.redirectURLs.join(","),
  };
  if (profile.oauthServer) {
    config.oauth_server_enabled = profile.oauthServer.enabled;
    config.oauth_server_authorization_path = profile.oauthServer.authorizationPath;
    config.oauth_server_allow_dynamic_registration = profile.oauthServer.dynamicRegistration;
  }
  if (profile.apple) {
    const [primary, ...more] = profile.apple.clientIds;
    config.external_apple_enabled = profile.apple.enabled;
    config.external_apple_client_id = primary ?? null;
    config.external_apple_additional_client_ids = more.length ? more.join(",") : null;
  }
  for (const [name, template] of Object.entries(profile.templates)) {
    if (!template) continue;
    config[`mailer_subjects_${name}`] = template.subject;
    config[`mailer_templates_${name}_content`] = readTemplate(template.file);
  }
  if (!(profile.otpLength >= 6 && profile.otpLength <= 10)) throw new Error("otpLength must be 6 to 10");
  return config;
}

export interface Change {
  key: string;
  from: unknown;
  to: unknown;
}

/** What applying `desired` would change. Missing and null are the same; so are "" and null. */
export function diff(current: Config, desired: Config): Change[] {
  const changes: Change[] = [];
  for (const key of Object.keys(desired).sort()) {
    if (SECRET_KEYS.has(key)) continue;
    const from = normalise(current[key]);
    const to = normalise(desired[key]);
    if (JSON.stringify(from) !== JSON.stringify(to)) changes.push({ key, from, to });
  }
  return changes;
}

function normalise(value: unknown): unknown {
  if (value === undefined || value === "") return null;
  if (typeof value === "string") return value.replace(/\r\n/g, "\n").replace(/\s+$/, "");
  return value;
}

/** One line per change; templates show their sizes and the first line that differs. */
export function describe(changes: Change[]): string {
  if (!changes.length) return "no changes";
  return changes.map(({ key, from, to }) => {
    if (key.endsWith("_content") && (typeof from === "string" || typeof to === "string")) {
      const a = String(from ?? "").split("\n");
      const b = String(to ?? "").split("\n");
      const line = a.findIndex((text, i) => text !== b[i]);
      const at = line === -1 ? a.length : line;
      return `${key}: ${a.join("\n").length} → ${b.join("\n").length} chars; line ${at + 1}: ${JSON.stringify(a[at] ?? "")} → ${
        JSON.stringify(b[at] ?? "")
      }`;
    }
    return `${key}: ${JSON.stringify(from)} → ${JSON.stringify(to)}`;
  }).join("\n");
}

/** The PATCH body: the desired keys, plus the SMTP password when one is given. */
export function patchBody(desired: Config, smtpPass?: string): Config {
  return smtpPass ? { ...desired, smtp_pass: smtpPass } : { ...desired };
}

export function validDomain(domain: string): string {
  if (!/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(domain)) {
    throw new Error(`not a domain: ${domain}`);
  }
  return domain.toLowerCase();
}

export function validRef(ref: string): string {
  if (!/^[a-z0-9]{20}$/.test(ref)) throw new Error("a project ref is 20 lowercase letters and digits");
  return ref;
}

/** `--name value` and `--flag` arguments, plus positionals. */
export function parseArgs(args: string[]): { flags: Record<string, string | true>; positional: string[] } {
  const flags: Record<string, string | true> = {};
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const [name, inline] = arg.slice(2).split("=", 2);
    if (inline !== undefined) flags[name] = inline;
    else if (i + 1 < args.length && !args[i + 1].startsWith("--")) flags[name] = args[++i];
    else flags[name] = true;
  }
  return { flags, positional };
}

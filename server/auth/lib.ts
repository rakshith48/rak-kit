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
  /** Code and link verifications per 5 minutes per IP address (rate_limit_verify). Unset leaves it as it is. */
  verifiesPerFiveMinutes?: number;
  /** Seconds before the same address can be sent another email (smtp_max_frequency). Unset leaves it as it is. */
  secondsBetweenEmails?: number;
  /** Setting a password from a session needs an emailed code first. Unset leaves it as it is. */
  passwordChangeNeedsCode?: boolean;
  disableSignup: boolean;
  /**
   * Whether the project signs people in by email (code or link). Default true. False leaves a data
   * project that keeps its people but signs nobody in: the identity project does that for it.
   */
  emailSignIn?: boolean;
  siteURL: string;
  redirectURLs: string[];
  oauthServer?: { enabled: boolean; authorizationPath: string; dynamicRegistration: boolean };
  /** Every app's bundle ID that may sign in with Apple; the first is the primary client ID. Off with none clears them. */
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
  if (!profile.siteURL || !profile.smtp.host || !profile.redirectURLs.length) {
    throw new Error("a profile needs a siteURL, an smtp.host and at least one redirect URL");
  }
  const config: Config = {
    smtp_host: profile.smtp.host,
    smtp_port: String(profile.smtp.port),
    smtp_user: `${profile.smtp.userLocal}@${domain}`,
    smtp_admin_email: `${profile.sender.local}@${domain}`,
    smtp_sender_name: profile.sender.name,
    mailer_otp_length: profile.otpLength,
    mailer_otp_exp: profile.otpExpirySeconds,
    rate_limit_email_sent: profile.emailsPerHour,
    rate_limit_verify: profile.verifiesPerFiveMinutes,
    smtp_max_frequency: profile.secondsBetweenEmails,
    security_update_password_require_reauthentication: profile.passwordChangeNeedsCode,
    disable_signup: profile.disableSignup,
    external_email_enabled: profile.emailSignIn ?? true,
    site_url: profile.siteURL,
    uri_allow_list: profile.redirectURLs.join(","),
  };
  if (profile.oauthServer) {
    config.oauth_server_enabled = profile.oauthServer.enabled;
    config.oauth_server_authorization_path = profile.oauthServer.authorizationPath;
    config.oauth_server_allow_dynamic_registration = profile.oauthServer.dynamicRegistration;
  }
  if (profile.apple) {
    const ids = profile.apple.clientIds;
    if (profile.apple.enabled && !ids.length) throw new Error("Apple sign-in needs at least one client ID");
    config.external_apple_enabled = profile.apple.enabled;
    // The Management API keeps the whole list in the client ID, comma-separated (an apply that
    // sent additional IDs read back that way), and the additional field empty. No IDs clears both.
    config.external_apple_client_id = ids.length ? ids.join(",") : null;
    config.external_apple_additional_client_ids = null;
  }
  for (const key of Object.keys(config)) if (config[key] === undefined) delete config[key];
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

/** What still differs after an apply. The Management API can take about half a minute to show a PATCH, so it reads
 * again every `delayMs` until the config matches or `attempts` reads are spent. */
export async function settledDiff(
  read: () => Promise<Config>,
  desired: Config,
  attempts = 7,
  delayMs = 10_000,
): Promise<Change[]> {
  for (let attempt = 1;; attempt++) {
    const left = diff(await read(), desired);
    if (!left.length || attempt >= attempts) return left;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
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
      return `${key}: ${a.join("\n").length} → ${b.join("\n").length} chars; line ${at + 1}: ${
        JSON.stringify(a[at] ?? "")
      } → ${JSON.stringify(b[at] ?? "")}`;
    }
    return `${key}: ${JSON.stringify(from)} → ${JSON.stringify(to)}`;
  }).join("\n");
}

const TEMPLATE_NAMES: TemplateName[] = [
  "magic_link",
  "confirmation",
  "invite",
  "recovery",
  "email_change",
  "reauthentication",
];

/**
 * A profile describing `current` as it is, for --capture: every setting the profile manages,
 * and the templates Supabase reports as custom (or, for magic_link and confirmation, any that
 * hold `{{ .Token }}`). Emails are split into a local part and the sender domain, which must match.
 */
export function profileFrom(
  name: string,
  current: Config,
  senderDomain: string,
): { profile: Profile; templates: Record<string, string> } {
  const domain = validDomain(senderDomain);
  const local = (key: string) => {
    const value = String(current[key] ?? "");
    const [part, host] = value.split("@");
    if (host?.toLowerCase() !== domain) throw new Error(`${key} isn't on ${domain}; pass the domain it uses`);
    return part;
  };
  const custom = (current.mailer_templates_custom_contents ?? {}) as Record<string, boolean>;
  const templates: Record<string, string> = {};
  const profileTemplates: Profile["templates"] = {};
  for (const template of TEMPLATE_NAMES) {
    const html = String(current[`mailer_templates_${template}_content`] ?? "");
    const isCustom = custom[`MAILER_TEMPLATES_${template.toUpperCase()}_CONTENT`] === true ||
      (["magic_link", "confirmation"].includes(template) && html.includes("{{ .Token }}"));
    if (!isCustom || !html) continue;
    const file = `${name}/${template}.html`;
    templates[file] = html.replace(/\s+$/, "");
    profileTemplates[template] = { subject: String(current[`mailer_subjects_${template}`] ?? ""), file };
  }
  const clientIds = [
    ...String(current.external_apple_client_id ?? "").split(","),
    ...String(current.external_apple_additional_client_ids ?? "").split(","),
  ]
    .map((id) => String(id ?? "").trim()).filter(Boolean);
  const profile: Profile = {
    name,
    sender: { local: local("smtp_admin_email"), name: String(current.smtp_sender_name ?? "") },
    smtp: { host: String(current.smtp_host ?? ""), port: Number(current.smtp_port), userLocal: local("smtp_user") },
    otpLength: Number(current.mailer_otp_length),
    otpExpirySeconds: Number(current.mailer_otp_exp),
    emailsPerHour: Number(current.rate_limit_email_sent),
    verifiesPerFiveMinutes: current.rate_limit_verify == null ? undefined : Number(current.rate_limit_verify),
    secondsBetweenEmails: current.smtp_max_frequency == null ? undefined : Number(current.smtp_max_frequency),
    passwordChangeNeedsCode: current.security_update_password_require_reauthentication == null
      ? undefined
      : current.security_update_password_require_reauthentication === true,
    disableSignup: current.disable_signup === true,
    emailSignIn: current.external_email_enabled !== false,
    siteURL: String(current.site_url ?? ""),
    redirectURLs: String(current.uri_allow_list ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    oauthServer: current.oauth_server_enabled === undefined ? undefined : {
      enabled: current.oauth_server_enabled === true,
      authorizationPath: String(current.oauth_server_authorization_path ?? ""),
      dynamicRegistration: current.oauth_server_allow_dynamic_registration === true,
    },
    apple: { enabled: current.external_apple_enabled === true, clientIds },
    templates: profileTemplates,
  };
  return { profile, templates };
}

const SMTP_KEYS = new Set(["smtp_host", "smtp_port", "smtp_user"]);

/**
 * The PATCH body: only the keys that change, plus the SMTP password when one is given. A change
 * to the SMTP server or login needs its password too, so the body never pairs a new login with
 * an old password. The Management API takes the OAuth server's switch and consent path only as a
 * pair, so a change to either sends both. It also rebuilds Apple's client ID list from what one
 * PATCH carries: sent alone, new additional IDs replace the primary one. So a change to either
 * Apple client key sends both.
 */
export function patchBody(desired: Config, changes: Change[], smtpPass?: string): Config {
  if (!smtpPass && changes.some((c) => SMTP_KEYS.has(c.key))) {
    throw new Error("the SMTP server or login changes: pass its password in SMTP_PASS");
  }
  const body: Config = Object.fromEntries(changes.map((c) => [c.key, desired[c.key]]));
  if ("oauth_server_enabled" in body || "oauth_server_authorization_path" in body) {
    body.oauth_server_enabled = desired.oauth_server_enabled;
    body.oauth_server_authorization_path = desired.oauth_server_authorization_path;
  }
  if ("external_apple_client_id" in body || "external_apple_additional_client_ids" in body) {
    body.external_apple_client_id = desired.external_apple_client_id;
    body.external_apple_additional_client_ids = desired.external_apple_additional_client_ids;
  }
  if (smtpPass) body.smtp_pass = smtpPass;
  return body;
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

/**
 * `--name value` options and `--switch` flags, plus positionals. Anything not in `spec` is an
 * error, as is an option without a value or a switch given one.
 */
export function parseArgs(
  args: string[],
  spec: { options: string[]; switches: string[] },
): { options: Record<string, string>; switches: Set<string>; positional: string[] } {
  const options: Record<string, string> = {};
  const switches = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const [name, inline] = arg.slice(2).split("=", 2);
    if (spec.switches.includes(name)) {
      if (inline !== undefined) throw new Error(`--${name} takes no value`);
      switches.add(name);
    } else if (spec.options.includes(name)) {
      const value = inline ?? (args[i + 1]?.startsWith("--") ? undefined : args[++i]);
      if (!value) throw new Error(`--${name} needs a value`);
      options[name] = value;
    } else {
      throw new Error(`unknown flag --${name}`);
    }
  }
  return { options, switches, positional };
}

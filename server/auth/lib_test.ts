import { assertEquals, assertThrows } from "jsr:@std/assert@1";
import {
  type Config,
  describe,
  desiredConfig,
  diff,
  parseArgs,
  patchBody,
  type Profile,
  profileFrom,
  settledDiff,
} from "./lib.ts";

const profile: Profile = {
  name: "demo",
  sender: { local: "demo", name: "Demo" },
  smtp: { host: "smtp.example.test", port: 587, userLocal: "demo-auth" },
  otpLength: 8,
  otpExpirySeconds: 3600,
  emailsPerHour: 30,
  disableSignup: true,
  siteURL: "https://demo.example.test",
  redirectURLs: ["demo://auth-callback", "https://demo.example.test/**"],
  oauthServer: { enabled: true, authorizationPath: "/oauth/consent", dynamicRegistration: true },
  apple: { enabled: true, clientIds: ["com.example.demo", "com.example.other"] },
  templates: { magic_link: { subject: "Your Demo sign-in code", file: "demo/magic_link.html" } },
};
const html = '<p>Your code is {{ .Token }}</p>\n<p><a href="{{ .ConfirmationURL }}">Sign in</a></p>';
const read = (file: string) => {
  assertEquals(file, "demo/magic_link.html");
  return html;
};

Deno.test("a profile becomes the auth keys it manages, with the sender domain as a parameter", () => {
  const config = desiredConfig(profile, { senderDomain: "mail.example.test" }, read);
  assertEquals(config.smtp_admin_email, "demo@mail.example.test");
  assertEquals(config.smtp_user, "demo-auth@mail.example.test");
  assertEquals(config.smtp_port, "587");
  assertEquals(config.disable_signup, true);
  assertEquals(config.uri_allow_list, "demo://auth-callback,https://demo.example.test/**");
  assertEquals(config.external_apple_client_id, "com.example.demo,com.example.other");
  assertEquals(config.external_apple_additional_client_ids, null);
  assertEquals(config.mailer_subjects_magic_link, "Your Demo sign-in code");
  assertEquals(config.mailer_templates_magic_link_content, html);
  assertEquals("smtp_pass" in config, false);
});

Deno.test("verify rate, email spacing and password-change code are set only when the profile names them", () => {
  const without = desiredConfig(profile, { senderDomain: "mail.example.test" }, read);
  assertEquals("rate_limit_verify" in without, false);
  assertEquals("smtp_max_frequency" in without, false);
  assertEquals("security_update_password_require_reauthentication" in without, false);
  const config = desiredConfig(
    { ...profile, verifiesPerFiveMinutes: 15, secondsBetweenEmails: 180, passwordChangeNeedsCode: true },
    { senderDomain: "mail.example.test" },
    read,
  );
  assertEquals(config.rate_limit_verify, 15);
  assertEquals(config.smtp_max_frequency, 180);
  assertEquals(config.security_update_password_require_reauthentication, true);
  const captured = profileFrom("demo", config, "mail.example.test").profile;
  assertEquals(
    [captured.verifiesPerFiveMinutes, captured.secondsBetweenEmails, captured.passwordChangeNeedsCode],
    [15, 180, true],
  );
});

Deno.test("a bad domain or OTP length is refused", () => {
  assertThrows(() => desiredConfig(profile, { senderDomain: "not a domain" }, read));
  assertThrows(() => desiredConfig({ ...profile, otpLength: 4 }, { senderDomain: "example.test" }, read));
});

Deno.test("the diff ignores secrets, trailing whitespace and empty-versus-missing", () => {
  const desired = desiredConfig(profile, { senderDomain: "mail.example.test" }, read);
  const current: Config = {
    ...desired,
    smtp_pass: "a hash the API returns",
    mailer_templates_magic_link_content: html + "\n\n",
    external_apple_additional_client_ids: null,
  };
  assertEquals(diff(current, { ...desired, smtp_pass: "secret" }), []);
  assertEquals(
    diff({ ...current, external_apple_additional_client_ids: "" }, {
      ...desired,
      external_apple_additional_client_ids: null,
    }),
    [],
  );
});

Deno.test("a change says what and, for a template, where", () => {
  const desired = desiredConfig(profile, { senderDomain: "mail.example.test" }, read);
  const changes = diff(
    { ...desired, mailer_otp_length: 6, mailer_templates_magic_link_content: "<p>old</p>" },
    desired,
  );
  assertEquals(changes.map((c) => c.key), ["mailer_otp_length", "mailer_templates_magic_link_content"]);
  const text = describe(changes);
  assertEquals(text.split("\n")[0], "mailer_otp_length: 6 → 8");
  assertEquals(text.includes('line 1: "<p>old</p>"'), true);
  assertEquals(describe([]), "no changes");
});

Deno.test("a patch carries only the keys that change, and the password only when given", () => {
  const desired = desiredConfig(profile, { senderDomain: "mail.example.test" }, read);
  const changes = diff({ ...desired, mailer_otp_length: 6 }, desired);
  assertEquals(patchBody(desired, changes), { mailer_otp_length: 8 });
  assertEquals(patchBody(desired, [], "pw"), { smtp_pass: "pw" });
  assertEquals(patchBody(desired, changes, "pw"), { mailer_otp_length: 8, smtp_pass: "pw" });
});

Deno.test("a new consent path is sent together with the OAuth server switch", () => {
  const desired = desiredConfig(profile, { senderDomain: "mail.example.test" }, read);
  const changes = diff({ ...desired, oauth_server_authorization_path: "/old/consent" }, desired);
  assertEquals(patchBody(desired, changes), {
    oauth_server_enabled: desired.oauth_server_enabled,
    oauth_server_authorization_path: desired.oauth_server_authorization_path,
  });
  const off = desiredConfig({ ...profile, oauthServer: { ...profile.oauthServer!, enabled: false } }, {
    senderDomain: "mail.example.test",
  }, read);
  assertEquals(patchBody(off, diff(desired, off)), {
    oauth_server_enabled: false,
    oauth_server_authorization_path: off.oauth_server_authorization_path,
  });
  const none = desiredConfig({ ...profile, oauthServer: undefined }, { senderDomain: "mail.example.test" }, read);
  assertEquals(patchBody(none, diff({ ...none, mailer_otp_length: 6 }, none)), { mailer_otp_length: 8 });
});

Deno.test("a new SMTP login needs its password in the same patch", () => {
  const desired = desiredConfig(profile, { senderDomain: "mail.example.test" }, read);
  const changes = diff({ ...desired, smtp_user: "old@mail.example.test" }, desired);
  assertThrows(() => patchBody(desired, changes), Error, "SMTP_PASS");
  assertEquals(patchBody(desired, changes, "pw"), { smtp_user: "demo-auth@mail.example.test", smtp_pass: "pw" });
});

Deno.test("a profile can't clear the site URL, the SMTP host or the redirect allowlist", () => {
  for (const broken of [{ siteURL: "" }, { redirectURLs: [] }, { smtp: { ...profile.smtp, host: "" } }]) {
    assertThrows(() => desiredConfig({ ...profile, ...broken }, { senderDomain: "mail.example.test" }, read));
  }
});

Deno.test("Apple off with no client IDs clears them; Apple on needs one", () => {
  const off = desiredConfig(
    { ...profile, apple: { enabled: false, clientIds: [] } },
    { senderDomain: "mail.example.test" },
    read,
  );
  assertEquals(off.external_apple_enabled, false);
  assertEquals([off.external_apple_client_id, off.external_apple_additional_client_ids], [null, null]);
  const live = desiredConfig(profile, { senderDomain: "mail.example.test" }, read);
  assertEquals(
    patchBody(off, diff(live, off)),
    { external_apple_enabled: false, external_apple_client_id: null, external_apple_additional_client_ids: null },
    "turning Apple off sends the switch and both cleared ID fields",
  );
  assertThrows(() =>
    desiredConfig({ ...profile, apple: { enabled: true, clientIds: [] } }, { senderDomain: "mail.example.test" }, read)
  );
  const one = desiredConfig(
    { ...profile, apple: { enabled: true, clientIds: ["com.example.demo"] } },
    { senderDomain: "mail.example.test" },
    read,
  );
  assertEquals(
    patchBody(one, diff({ ...one, external_apple_additional_client_ids: "com.example.other" }, one)),
    { external_apple_client_id: "com.example.demo", external_apple_additional_client_ids: null },
    "dropping a bundle ID clears it, with the primary ID in the same patch",
  );
});

Deno.test("a new Apple bundle ID, or the split shape 0.6.3 wrote, sends the whole list in the client ID", () => {
  const desired = desiredConfig(profile, { senderDomain: "mail.example.test" }, read);
  const added = diff({ ...desired, external_apple_client_id: "com.example.demo" }, desired);
  assertEquals(patchBody(desired, added), {
    external_apple_client_id: "com.example.demo,com.example.other",
    external_apple_additional_client_ids: null,
  });
  // the shape 0.6.3 wrote: the list split over both fields
  const split = diff({
    ...desired,
    external_apple_client_id: "com.example.demo",
    external_apple_additional_client_ids: "com.example.other",
  }, desired);
  assertEquals(patchBody(desired, split), {
    external_apple_client_id: "com.example.demo,com.example.other",
    external_apple_additional_client_ids: null,
  });
});

Deno.test("a project that keeps Apple's list in the client ID captures to an empty diff", () => {
  const desired = desiredConfig(profile, { senderDomain: "mail.example.test" }, read);
  const live: Config = { ...desired, external_apple_client_id: "com.example.demo,com.example.other" };
  assertEquals(profileFrom("demo", live, "mail.example.test").profile.apple?.clientIds, [
    "com.example.demo",
    "com.example.other",
  ]);
  assertEquals(diff(live, desired), []);
});

Deno.test("capturing two Apple client IDs keeps them in order", () => {
  const desired = desiredConfig(profile, { senderDomain: "mail.example.test" }, read);
  assertEquals(profileFrom("demo", desired, "mail.example.test").profile.apple, {
    enabled: true,
    clientIds: ["com.example.demo", "com.example.other"],
  });
});

Deno.test("capturing a project round-trips to an empty diff", () => {
  const desired = desiredConfig(profile, { senderDomain: "mail.example.test" }, read);
  const current: Config = {
    ...desired,
    mailer_templates_custom_contents: { MAILER_TEMPLATES_MAGIC_LINK_CONTENT: true },
    mailer_templates_recovery_content: "<p>default</p>",
  };
  const captured = profileFrom("demo", current, "mail.example.test");
  assertEquals(Object.keys(captured.templates), ["demo/magic_link.html"]);
  const again = desiredConfig(captured.profile, { senderDomain: "mail.example.test" }, (f) => captured.templates[f]);
  assertEquals(diff(current, again), []);
  assertThrows(() => profileFrom("demo", current, "other.example.test"));
});

Deno.test("arguments: known options and switches only", () => {
  const spec = { options: ["apps", "ref"], switches: ["dry-run"] };
  const parsed = parseArgs(["list", "--apps", "a,b", "--dry-run", "x@example.test", "--ref=x"], spec);
  assertEquals(parsed.options, { apps: "a,b", ref: "x" });
  assertEquals([...parsed.switches], ["dry-run"]);
  assertEquals(parsed.positional, ["list", "x@example.test"], "a switch never swallows the next word");
  assertThrows(() => parseArgs(["--apply"], spec), Error, "unknown flag --apply");
  assertThrows(() => parseArgs(["--ref"], spec), Error, "needs a value");
  assertThrows(() => parseArgs(["--ref", "--dry-run"], spec), Error, "needs a value");
  assertThrows(() => parseArgs(["--dry-run=yes"], spec), Error, "takes no value");
});

Deno.test("every committed profile loads, and its emails carry the code and the link", async () => {
  const here = new URL(".", import.meta.url);
  for await (const entry of Deno.readDir(new URL("profiles/", here))) {
    const committed: Profile = JSON.parse(await Deno.readTextFile(new URL(`profiles/${entry.name}`, here)));
    const config = desiredConfig(
      committed,
      { senderDomain: "app.example.test" },
      (file) => Deno.readTextFileSync(new URL(`templates/${file}`, here)),
    );
    for (const name of Object.keys(committed.templates)) {
      const html = String(config[`mailer_templates_${name}_content`]);
      assertEquals(html.includes("{{ .Token }}"), true, `${entry.name} ${name} has the code`);
      assertEquals(html.includes("{{ .ConfirmationURL }}"), true, `${entry.name} ${name} has the link`);
    }
  }
});

Deno.test("email sign-in is on unless the profile turns it off, and --capture reads it back", () => {
  assertEquals(desiredConfig(profile, { senderDomain: "mail.example.test" }, read).external_email_enabled, true);
  const dataOnly = desiredConfig({ ...profile, emailSignIn: false }, { senderDomain: "mail.example.test" }, read);
  assertEquals(dataOnly.external_email_enabled, false);
  assertEquals(profileFrom("demo", dataOnly, "mail.example.test").profile.emailSignIn, false);
});

Deno.test("the read-back waits for a slow apply to show", async () => {
  const reads = [{ site_url: "old" }, { site_url: "old" }, { site_url: "new" }];
  let calls = 0;
  const left = await settledDiff(() => Promise.resolve(reads[calls++]), { site_url: "new" }, 7, 0);
  assertEquals(left, []);
  assertEquals(calls, 3);
});

Deno.test("the read-back gives up after its attempts and says what still differs", async () => {
  let calls = 0;
  const left = await settledDiff(() => Promise.resolve((calls++, { site_url: "old" })), { site_url: "new" }, 3, 0);
  assertEquals(left, [{ key: "site_url", from: "old", to: "new" }]);
  assertEquals(calls, 3);
});

Deno.test("the read-back reads once when the apply already shows", async () => {
  let calls = 0;
  const left = await settledDiff(() => Promise.resolve((calls++, { site_url: "new" })), { site_url: "new" }, 7, 60_000);
  assertEquals(left, []);
  assertEquals(calls, 1);
});

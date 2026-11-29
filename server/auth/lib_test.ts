import { assertEquals, assertThrows } from "jsr:@std/assert@1";
import { type Config, describe, desiredConfig, diff, parseArgs, patchBody, type Profile, profileFrom } from "./lib.ts";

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
  assertEquals(config.external_apple_client_id, "com.example.demo");
  assertEquals(config.external_apple_additional_client_ids, "com.example.other");
  assertEquals(config.mailer_subjects_magic_link, "Your Demo sign-in code");
  assertEquals(config.mailer_templates_magic_link_content, html);
  assertEquals("smtp_pass" in config, false);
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
    external_apple_additional_client_ids: "com.example.other",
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

Deno.test("the password rides on the patch only when given", () => {
  assertEquals("smtp_pass" in patchBody({ a: 1 }), false);
  assertEquals(patchBody({ a: 1 }, "pw").smtp_pass, "pw");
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

Deno.test("arguments", () => {
  assertEquals(parseArgs(["list", "--apps", "a,b", "--dry-run", "--ref=x"]), {
    flags: { apps: "a,b", "dry-run": true, ref: "x" },
    positional: ["list"],
  });
});

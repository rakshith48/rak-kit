// Apply an auth profile (server/auth/profiles/<name>.json) to a Supabase project through the
// Management API, or show what applying it would change. Dry run is the default.
//
//   SUPABASE_ACCESS_TOKEN=… deno run --allow-net=api.supabase.com \
//     --allow-env=SUPABASE_ACCESS_TOKEN,SMTP_PASS --allow-read=server/auth --allow-write=server/auth \
//     server/auth/configure.ts --profile tempo --ref <project-ref> \
//     [--sender-domain app.rakramprakash.com] [--apply --confirm <project-ref>] [--capture]
//
//   (no flag)   dry run: print the diff; exit 0 when it's empty, 2 when it isn't
//   --apply     PATCH the keys that change (and SMTP_PASS from the environment, when set), then
//               read back and require an empty diff. --confirm repeats the ref, so a profile
//               can't be applied to the wrong project by a slip. A change to the SMTP server or
//               login needs SMTP_PASS.
//   --capture   write the project's current settings as the profile and its templates, to turn
//               a hand-set project into code (review the result before committing)
//
// Read-only unless --apply. Never prints secrets: smtp_pass is neither shown nor compared.

import { Management } from "./api.ts";
import {
  type Config,
  DEFAULT_SENDER_DOMAIN,
  describe,
  desiredConfig,
  diff,
  parseArgs,
  patchBody,
  type Profile,
  profileFrom,
  validDomain,
  validRef,
} from "./lib.ts";

const here = new URL(".", import.meta.url);
const profilePath = (name: string) => new URL(`profiles/${name}.json`, here);
const templatePath = (file: string) => new URL(`templates/${file}`, here);

async function main(args: string[]): Promise<number> {
  const { options, switches, positional } = parseArgs(args, {
    options: ["profile", "ref", "sender-domain", "confirm"],
    switches: ["apply", "capture"],
  });
  if (!options.profile || !options.ref || positional.length || (switches.has("apply") && switches.has("capture"))) {
    console.error(
      "usage: configure.ts --profile <name> --ref <project-ref> [--sender-domain d] " +
        "[--apply --confirm <project-ref> | --capture]",
    );
    return 64;
  }
  const name = options.profile;
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error("a profile name is lowercase letters, digits and dashes");
  const ref = validRef(options.ref);
  if (switches.has("apply") && options.confirm !== ref) throw new Error("--apply needs --confirm with the same ref");
  const senderDomain = validDomain(options["sender-domain"] ?? DEFAULT_SENDER_DOMAIN);
  const api = Management.fromEnv();
  const current = await api.authConfig(ref);

  if (switches.has("capture")) {
    const { profile, templates } = profileFrom(name, current, senderDomain);
    await Deno.mkdir(new URL(`templates/${name}/`, here), { recursive: true });
    await Deno.mkdir(new URL("profiles/", here), { recursive: true });
    for (const [file, html] of Object.entries(templates)) await Deno.writeTextFile(templatePath(file), html + "\n");
    await Deno.writeTextFile(profilePath(name), JSON.stringify(profile, null, 2) + "\n");
    console.log(`captured profile ${name} and ${Object.keys(templates).length} templates`);
    return 0;
  }

  const profile: Profile = JSON.parse(await Deno.readTextFile(profilePath(name)));
  const desired = desiredConfig(profile, { senderDomain }, (file) => Deno.readTextFileSync(templatePath(file)));
  const changes = diff(current, desired);
  console.log(`profile ${name} (sender domain ${senderDomain}): ${changes.length} change(s)`);
  console.log(describe(changes));
  if (!switches.has("apply")) return changes.length ? 2 : 0;

  const smtpPass = Deno.env.get("SMTP_PASS");
  if (!changes.length && !smtpPass) return 0;
  await api.patchAuthConfig(ref, patchBody(desired, changes, smtpPass));
  const after: Config = await api.authConfig(ref);
  const left = diff(after, desired);
  if (left.length) {
    console.error(`applied, but ${left.length} key(s) still differ:\n${describe(left)}`);
    return 1;
  }
  console.log(`applied${smtpPass ? " (with the SMTP password)" : ""}; read back matches the profile`);
  return 0;
}

if (import.meta.main) {
  try {
    Deno.exit(await main(Deno.args));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    Deno.exit(1);
  }
}

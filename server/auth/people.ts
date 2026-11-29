// The access allowlist. On a project with sign-up closed (a profile's disableSignup), a person can
// sign in only after this script adds them: to the identity project, then as a user with the same
// id in each app project (so app foreign keys and auth.uid() policies keep working when the app
// trusts the identity project's tokens). Check each profile: the identity project may still allow
// sign-up, and then anyone can create an account there.
//
//   SUPABASE_ACCESS_TOKEN=… RAK_AUTH_PROJECTS="grak=<ref>,tempo=<ref>" \
//   deno run '--allow-net=api.supabase.com,*.supabase.co' --allow-env=SUPABASE_ACCESS_TOKEN,RAK_AUTH_PROJECTS \
//     server/auth/people.ts <command> [--identity grak] [--apps tempo,…]
//
//   list                         who exists where, and whether the ids match (read-only)
//   add <email> [--dry-run]      create where missing; refuses an app user whose id differs
//   remove <email> --yes         delete from every project in RAK_AUTH_PROJECTS, apps first
//
// Project refs come from the environment, not this repo. Service-role keys are fetched per run
// and kept in memory only.

import { AuthAdmin, type AuthUser, Management } from "./api.ts";
import { parseArgs } from "./lib.ts";
import { planAdd, planRemove, projectsFrom, roster } from "./people_lib.ts";

async function main(args: string[]): Promise<number> {
  const { options, switches, positional } = parseArgs(args, {
    options: ["identity", "apps"],
    switches: ["dry-run", "yes"],
  });
  const [command, email] = positional;
  const projects = projectsFrom(Deno.env.get("RAK_AUTH_PROJECTS") ?? "");
  const identity = options.identity ?? "grak";
  const named = command === "remove" || !options.apps ? Object.keys(projects) : options.apps.split(",");
  const apps = [...new Set(named.map((app) => app.trim()))].filter((app) => app && app !== identity);
  for (const name of [identity, ...apps]) {
    if (!projects[name]) throw new Error(`no project ref for ${name} in RAK_AUTH_PROJECTS`);
  }

  const api = Management.fromEnv();
  const admins: Record<string, AuthAdmin> = {};
  const users: Record<string, AuthUser[]> = {};
  for (const name of [identity, ...apps]) {
    admins[name] = new AuthAdmin(projects[name], await api.serviceRoleKey(projects[name]));
    users[name] = await admins[name].users();
  }

  switch (command) {
    case "list": {
      for (const row of roster(identity, apps, users)) console.log(row);
      return 0;
    }
    case "add":
    case "remove": {
      if (!email) throw new Error(`usage: people.ts ${command} <email>`);
      const steps = command === "add"
        ? planAdd(email, identity, apps, users)
        : planRemove(email, identity, apps, users);
      for (const step of steps) console.log(`${switches.has("dry-run") ? "would: " : ""}${step.describe}`);
      if (switches.has("dry-run") || steps.every((s) => s.kind === "keep")) return 0;
      if (command === "remove" && !switches.has("yes")) {
        throw new Error("remove deletes accounts and their data: pass --yes");
      }
      let identityId: string | undefined;
      for (const step of steps) {
        if (step.kind === "delete") {
          await admins[step.project].delete(step.id);
        } else if (step.kind === "keep") {
          if (step.project === identity) identityId = step.id;
        } else {
          const user = await admins[step.project].create(step.email, step.id ?? identityId);
          if (step.project === identity) identityId = user.id;
        }
      }
      console.log("done");
      return 0;
    }
    default:
      console.error("usage: people.ts list | add <email> [--dry-run] | remove <email> --yes");
      return 64;
  }
}

if (import.meta.main) {
  try {
    Deno.exit(await main(Deno.args));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    Deno.exit(1);
  }
}

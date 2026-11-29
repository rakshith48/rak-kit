// Planning for people.ts: what to create, keep or delete, from each project's user list. Pure.

import type { AuthUser } from "./api.ts";
import { validRef } from "./lib.ts";

export type Step =
  | { kind: "create"; project: string; email: string; id?: string; describe: string }
  | { kind: "keep"; project: string; email: string; id: string; describe: string }
  | { kind: "delete"; project: string; email: string; id: string; describe: string };

/** `grak=<ref>,tempo=<ref>` → { grak: ref, tempo: ref }. */
export function projectsFrom(value: string): Record<string, string> {
  const projects: Record<string, string> = {};
  for (const pair of value.split(",").map((s) => s.trim()).filter(Boolean)) {
    const [name, ref] = pair.split("=");
    if (!name || !ref) throw new Error("RAK_AUTH_PROJECTS is name=ref pairs separated by commas");
    projects[name] = validRef(ref);
  }
  return projects;
}

function find(users: AuthUser[] | undefined, email: string): AuthUser | undefined {
  return users?.find((u) => u.email?.toLowerCase() === email.toLowerCase());
}

export function validEmail(email: string): string {
  const trimmed = email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(trimmed)) throw new Error("not an email address");
  return trimmed;
}

/**
 * Identity first (reusing its id when the person exists), then each app with that same id.
 * An app user with the same email and a different id is an error: re-keying needs a migration.
 * A create in the identity project comes with no id, and the id it returns is used for the apps.
 */
export function planAdd(email: string, identity: string, apps: string[], users: Record<string, AuthUser[]>): Step[] {
  const address = validEmail(email);
  const steps: Step[] = [];
  const existing = find(users[identity], address);
  steps.push(
    existing
      ? { kind: "keep", project: identity, email: address, id: existing.id, describe: `${identity}: already there` }
      : { kind: "create", project: identity, email: address, describe: `${identity}: create` },
  );
  for (const app of apps) {
    const user = find(users[app], address);
    if (!user && existing && users[app]?.some((u) => u.id === existing.id)) {
      throw new Error(`${app} already has the ${identity} id under another email; fix that account first`);
    }
    if (!user) {
      steps.push({
        kind: "create",
        project: app,
        email: address,
        id: existing?.id,
        describe: `${app}: create with the ${identity} id`,
      });
    } else if (existing && user.id !== existing.id) {
      throw new Error(`${app} already has this person with a different id than ${identity}; re-key it first`);
    } else if (!existing) {
      throw new Error(
        `${app} has this person but ${identity} doesn't; add them to ${identity} with the ${app} id by hand`,
      );
    } else {
      steps.push({
        kind: "keep",
        project: app,
        email: address,
        id: user.id,
        describe: `${app}: already there, same id`,
      });
    }
  }
  return steps;
}

/** Apps first, identity last, only where the person exists. */
export function planRemove(email: string, identity: string, apps: string[], users: Record<string, AuthUser[]>): Step[] {
  const address = validEmail(email);
  const steps: Step[] = [];
  for (const project of [...apps, identity]) {
    const user = find(users[project], address);
    if (user) steps.push({ kind: "delete", project, email: address, id: user.id, describe: `${project}: delete` });
  }
  return steps;
}

/** One line per person: where they exist and whether the app ids match the identity id. */
export function roster(identity: string, apps: string[], users: Record<string, AuthUser[]>): string[] {
  const emails = new Set<string>();
  for (const list of Object.values(users)) for (const u of list) if (u.email) emails.add(u.email.toLowerCase());
  return [...emails].sort().map((email) => {
    const root = find(users[identity], email);
    const cells = apps.map((app) => {
      const user = find(users[app], email);
      if (!user) return `${app}: -`;
      if (!root) return `${app}: yes (no ${identity} account)`;
      return `${app}: ${user.id === root.id ? "same id" : "DIFFERENT id"}`;
    });
    return [email, `${identity}: ${root ? "yes" : "-"}`, ...cells].join("  ");
  });
}

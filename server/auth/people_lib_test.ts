import { assertEquals, assertThrows } from "jsr:@std/assert@1";
import { planAdd, planRemove, projectsFrom, roster } from "./people_lib.ts";

const id = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";

Deno.test("adding a new person creates them in the identity project, then in each app with that id", () => {
  const steps = planAdd("New@Example.test", "grak", ["tempo"], { grak: [], tempo: [] });
  assertEquals(steps.map((s) => [s.kind, s.project, s.email]), [
    ["create", "grak", "new@example.test"],
    ["create", "tempo", "new@example.test"],
  ]);
  assertEquals(
    steps[1].kind === "create" && steps[1].id,
    undefined,
    "the app takes the id the identity create returns",
  );
});

Deno.test("adding someone the identity project knows reuses their id", () => {
  const steps = planAdd("a@example.test", "grak", ["tempo"], { grak: [{ id, email: "a@example.test" }], tempo: [] });
  assertEquals(steps.map((s) => [s.kind, s.project, "id" in s ? s.id : undefined]), [
    ["keep", "grak", id],
    ["create", "tempo", id],
  ]);
});

Deno.test("an app user with another id is refused, not overwritten", () => {
  assertThrows(() =>
    planAdd("a@example.test", "grak", ["tempo"], {
      grak: [{ id, email: "a@example.test" }],
      tempo: [{ id: other, email: "a@example.test" }],
    })
  );
});

Deno.test("an app user the identity project lacks is left for a person to sort out", () => {
  assertThrows(
    () => planAdd("a@example.test", "grak", ["tempo"], { grak: [], tempo: [{ id, email: "a@example.test" }] }),
    Error,
    "by hand",
  );
});

Deno.test("an identity id an app already uses under another email is refused before any write", () => {
  assertThrows(
    () =>
      planAdd("a@example.test", "grak", ["tempo"], {
        grak: [{ id, email: "a@example.test" }],
        tempo: [{ id, email: "old@example.test" }],
      }),
    Error,
    "another email",
  );
});

Deno.test("adding someone who is everywhere changes nothing", () => {
  const users = { grak: [{ id, email: "a@example.test" }], tempo: [{ id, email: "a@example.test" }] };
  assertEquals(planAdd("a@example.test", "grak", ["tempo"], users).every((s) => s.kind === "keep"), true);
});

Deno.test("removing goes apps first, identity last, only where they exist", () => {
  const users = { grak: [{ id, email: "a@example.test" }], tempo: [{ id, email: "a@example.test" }], other: [] };
  assertEquals(planRemove("a@example.test", "grak", ["tempo", "other"], users).map((s) => s.project), [
    "tempo",
    "grak",
  ]);
});

Deno.test("the roster shows where each person is and flags mismatched ids", () => {
  const rows = roster("grak", ["tempo"], {
    grak: [{ id, email: "a@example.test" }, { id: other, email: "b@example.test" }],
    tempo: [{ id, email: "a@example.test" }, { id, email: "b@example.test" }],
  });
  assertEquals(rows, [
    "a@example.test  grak: yes  tempo: same id",
    "b@example.test  grak: yes  tempo: DIFFERENT id",
  ]);
});

Deno.test("project refs come from the environment, checked", () => {
  assertEquals(projectsFrom("grak=abcdefghijklmnopqrst, tempo=tsrqponmlkjihgfedcba"), {
    grak: "abcdefghijklmnopqrst",
    tempo: "tsrqponmlkjihgfedcba",
  });
  assertThrows(() => projectsFrom("grak=short"));
  assertThrows(() => projectsFrom("grak"));
});

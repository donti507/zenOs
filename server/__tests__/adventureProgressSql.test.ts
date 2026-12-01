import { beforeAll, afterAll, it, expect } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { lostBinaryKingdom as spec } from "../../src/game/samples/lost-binary-kingdom";
import { applyRunAction, emptyAdventureRun } from "../../src/game/systems/adaptation";
const db = new PGlite(),
  a = "00000000-0000-0000-0000-000000000001",
  b = "00000000-0000-0000-0000-000000000002",
  id = "11111111-1111-4111-8111-111111111111";
beforeAll(async () => {
  await db.exec(
    `CREATE SCHEMA auth;CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role BYPASSRLS;CREATE TABLE auth.users(id uuid PRIMARY KEY);INSERT INTO auth.users VALUES('${a}'),('${b}');CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT nullif(current_setting('test.uid',true),'')::uuid$$;GRANT USAGE ON SCHEMA public,auth TO authenticated,anon,service_role;`,
  );
  await db.exec(readFileSync("supabase-schema.sql", "utf8"));
  const migration = readFileSync("supabase-schema-update.sql", "utf8");
  await db.exec(migration);
  await db.exec(migration);
  await db.exec(
    `SET ROLE service_role`,
  );
  await db.query("INSERT INTO adventures(id,user_id,title,spec,answers,source_refs) VALUES($1,$2,'Private lesson',$3,'{}','[]')", [id, a, JSON.stringify(spec)]);
}, 30000);
afterAll(() => db.close());
it("uses an owner-checked atomic revision guard and rejects stale writes", async () => {
  await db.query("SELECT save_adventure_position($1,$2,$3)", [a, id, '{"x":7,"y":8}']);
  const initial = await db.query<any>("SELECT revision,run,position,xp FROM adventure_progress");
  expect(initial.rows[0]).toEqual({ revision: 0, run: emptyAdventureRun(), position: { x: 7, y: 8 }, xp: 0 });
  const active = applyRunAction(spec, emptyAdventureRun(), { type: "accept", missionId: "power-path" }).run;
  const solved = applyRunAction(spec, active, { type: "answer", missionId: "power-path", check: { correct: true, code: "correct" } }).run;
  const receipt = { id, type: "answer", target: "power-path", result: { xpGranted: 20 } };
  const args = [a, id, 0, JSON.stringify(solved), JSON.stringify([receipt])];
  expect(
    (
      await db.query<any>(
        "SELECT commit_adventure_run($1,$2,$3,$4,$5) AS ok",
        args,
      )
    ).rows[0].ok,
  ).toBe(true);
  expect(
    (
      await db.query<any>(
        "SELECT commit_adventure_run($1,$2,$3,$4,$5) AS ok",
        args,
      )
    ).rows[0].ok,
  ).toBe(false);
  await expect(
    db.query("SELECT commit_adventure_run($1,$2,0,$3,$4)", [
      b,
      id,
      JSON.stringify(emptyAdventureRun()),
      "[]",
    ]),
  ).rejects.toThrow("Adventure not found");
  await db.query("SELECT save_adventure_position($1,$2,$3)", [a, id, '{"x":7.5,"y":8}']);
  await expect(db.query("SELECT save_adventure_position($1,$2,$3)", [b, id, '{}'])).rejects.toThrow("Adventure not found");
  const { rows } = await db.query<any>("SELECT revision,run,position,completed,xp,concept_stats FROM adventure_progress");
  expect(rows[0]).toMatchObject({
    revision: 1, run: solved, position: { x: 7.5, y: 8 }, completed: ["power-path"], xp: 20,
    concept_stats: { "place-values": { attempts: 1, firstTryCorrect: 1, hintsUsed: 0 } },
  });
  await db.query("SELECT commit_adventure_run($1,$2,1,$3,'[]')", [a, id, JSON.stringify(solved)]);
  expect((await db.query("SELECT receipt FROM adventure_answer_attempts")).rows).toEqual([{ receipt }]);

});
it("allows own safe reads only, blocks forged learning/receipts and all client RPC writes", async () => {
  await db.exec(
    `SET ROLE authenticated;SELECT set_config('test.uid','${a}',false)`,
  );
  expect(
    (await db.query("SELECT run FROM adventure_progress")).rows,
  ).toHaveLength(1);
  for (const sql of [
    "SELECT receipts FROM adventure_progress",
    "SELECT receipt FROM adventure_answer_attempts",
    "UPDATE adventure_progress SET xp=999, completed='[]', concept_stats='{}', position='{}'",
    `SELECT save_adventure_position('${a}','${id}','{}')`,
    "SELECT * FROM adventure_progress",
    "UPDATE adventure_progress SET run='{}'",
    "DELETE FROM adventure_progress",
    `SELECT commit_adventure_run('${a}','${id}',1,'{}','[]')`,
  ])
    await expect(db.exec(sql)).rejects.toThrow();
  await db.exec(`SELECT set_config('test.uid','${b}',false)`);
  expect(
    (await db.query("SELECT run FROM adventure_progress")).rows,
  ).toHaveLength(0);
  await db.exec("SET ROLE anon");
  await expect(db.exec("SELECT run FROM adventure_progress")).rejects.toThrow();
  await db.exec(`RESET ROLE;DELETE FROM auth.users WHERE id='${a}'`);
  expect((await db.query("SELECT request_id FROM adventure_answer_attempts")).rows).toHaveLength(0);
  expect(
    (await db.query("SELECT id FROM adventure_progress")).rows,
  ).toHaveLength(0);
});

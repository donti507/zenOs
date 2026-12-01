import express from "express";
import { afterEach, it, expect, vi } from "vitest";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { createAdventureRuntime } from "../adventureRuntime";
import { lostBinaryKingdom as spec } from "../../src/game/samples/lost-binary-kingdom";
import { emptyAdventureRun } from "../../src/game/systems/adaptation";
let server: Server;
afterEach(async () => {
  if (server)
    await new Promise<void>((resolve) => server.close(() => resolve()));
});
const adventureId = "11111111-1111-4111-8111-111111111111";
async function fixture() {
  let state: any = null;
  const attempts = new Map<string, any>();
  const keys = {
    "power-path": { type: "sequence", order: [1, 3, 2, 0] },
    "practice-powers": { type: "sequence", order: [1, 3, 2, 0] },
    "east-gate": { type: "gate", key: { kind: "text", value: "NEVER_PUBLIC" } },
  };
  const queries: any[] = [];
  const db = {
    from: vi.fn((table: string) => {
      const filters: Record<string, string> = {};
      let columns = "";
      const q: any = {
        select: (s: string) => {
          columns = s;
          return q;
        },
        eq: (k: string, v: string) => {
          filters[k] = v;
          return q;
        },
        maybeSingle: async () => {
          queries.push({ table, columns, filters });
          if (filters.user_id !== "owner") return { data: null };
          return {
            data:
              table === "adventure_answer_attempts" ? attempts.get(filters.request_id) :
              table === "adventures"
                ? {
                    id: adventureId,
                    spec,
                    ...(columns.includes("answers") ? { answers: keys } : {}),
                  }
                : state,
          };
        },
      };
      return q;
    }),
    rpc: vi.fn(async (name: string, args: any) => {
      if (name === "save_adventure_position") {
        state = { revision: 0, run: emptyAdventureRun(), receipts: [], ...state, position: args.p_position };
        return { data: null };
      }
      if ((state?.revision ?? 0) !== args.p_revision) return { data: false };
      state = {
        ...state,
        revision: args.p_revision + 1,
        run: args.p_run,
        receipts: args.p_receipts,
      };
      for (const receipt of args.p_receipts.filter((r: any) => r.type === "answer"))
        attempts.set(receipt.id, { receipt });
      return { data: true };
    }),
  };
  const h = createAdventureRuntime({ db }),
    app = express();

  app.use((req, _res, next) => {
    (req as any).userId = req.headers["x-user"];
    next();
  });
  app.get("/:id/progress", h.signed, h.get);
  app.post("/:id/actions", h.signed, h.body, h.act);
  app.post("/:id/answer", h.signed, h.body, h.answer);
  app.post("/:id/progress", h.signed, h.body, h.savePosition);
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const url = `http://127.0.0.1:${(server.address() as any).port}/${adventureId}`;
  const post = (path: string, body: any, user = "owner") =>
    fetch(url + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-user": user },
      body: JSON.stringify(body),
    });
  return {
    act: (body: any, user?: string) => post("/actions", { requestId: randomUUID(), ...body }, user),
    answer: (body: any, user?: string) => post("/answer", body, user),
    save: (body: any, user?: string) => post("/progress", body, user),
    attempts,
    db,
    queries,
    state: () => state,
    get: (user = "owner") =>
      fetch(url + "/progress", { headers: { "x-user": user } }),
  };
}
it("verifies identity/ownership, rejects client correctness and keeps all keys server-only", async () => {
  const f = await fixture();
  expect((await f.get("anon:ip")).status).toBe(401);
  expect((await f.get("other")).status).toBe(404);
  expect(
    (
      await f.act({
        type: "answer",
        missionId: "power-path",
        answer: { type: "sequence", order: [1, 3, 2, 0] },
        correct: true,
      })
    ).status,
  ).toBe(400);
  expect(
    (await f.act({ type: "accept", missionId: "practice-powers" })).status,
  ).toBe(409);
  expect((await f.get()).status).toBe(200);
  expect(
    f.queries
      .filter((q) => q.table === "adventures")
      .every((q) => !q.columns.includes("answers")),
  ).toBe(true);
  expect(f.db.rpc).not.toHaveBeenCalled();
});
it("idempotently records checked evidence, escalates hints and unlocks practice without LLM or extra XP", async () => {
  const f = await fixture();
  await f.act({ type: "accept", missionId: "power-path" });
  const requestId = randomUUID(),
    wrong = {
      type: "answer",
      missionId: "power-path",
      requestId,
      answer: { type: "sequence", order: [0, 1, 2, 3] },
    };
  await f.act(wrong);
  await f.act(wrong);
  expect(f.state().run.learning.missions["power-path"].attempts).toBe(1);
  await f.act({ ...wrong, requestId: randomUUID() });
  expect(f.state().run.learning.missions["power-path"].hintLevel).toBe(2);
  expect(
    (await f.act({ type: "accept", missionId: "practice-powers" })).status,
  ).toBe(200);
  const solved = await (
    await f.act({
      type: "answer",
      missionId: "practice-powers",
      answer: { type: "sequence", order: [1, 3, 2, 0] },
    })
  ).json();
  expect(solved.xpGranted).toBe(0);
  expect(solved.run.engagement.progress.completed).toContain("practice-powers");
  expect(JSON.stringify(solved)).not.toContain("NEVER_PUBLIC");
  expect(f.state().run.learning.missions["power-path"].wrongAttempts).toBe(2);
});
it("returns initial separated metrics, counts explanations as assistance and never returns a secret in errors", async () => {
  const f = await fixture();
  expect((await (await f.get()).json()).run).toEqual(emptyAdventureRun());
  await f.act({ type: "accept", missionId: "power-path" });
  const explanation = await (
    await f.act({ type: "explanation", conceptId: "place-values" })
  ).json();
  expect(explanation.run.learning.missions["power-path"].hintLevel).toBe(2);
  const failed = await f.act({
    type: "answer",
    missionId: "east-gate",
    answer: { type: "gate", value: "x" },
  });
  expect(failed.status).toBe(409);
  expect(await failed.text()).not.toContain("NEVER_PUBLIC");
});

it("merges simultaneous device attempts with revision retries instead of losing mastery evidence", async () => {
  const f = await fixture();
  await f.act({ type: "accept", missionId: "power-path" });
  const wrong = {
    type: "answer",
    missionId: "power-path",
    answer: { type: "sequence", order: [0, 1, 2, 3] },
  };
  const responses = await Promise.all([f.act(wrong), f.act(wrong)]);
  expect(responses.map((r) => r.status)).toEqual([200, 200]);
  expect(f.state().run.learning.missions["power-path"]).toMatchObject({
    attempts: 2,
    wrongAttempts: 2,
    hintLevel: 2,
  });
});

it("returns only the answer contract and awards mission XP once across concurrent requests and durable retries", async () => {
  const f = await fixture();
  const correct = { missionId: "power-path", answer: { type: "sequence", order: [1, 3, 2, 0] } };
  expect((await f.answer(correct, "other")).status).toBe(404);
  expect((await f.answer(correct, "anon:ip")).status).toBe(401);
  expect((await f.answer({ ...correct, xpGranted: 500 })).status).toBe(400);
  expect((await f.answer(correct)).status).toBe(409);
  await f.act({ type: "accept", missionId: "power-path" });
  const wrong = await (await f.answer({ ...correct, answer: { type: "sequence", order: [0, 1, 2, 3] } })).json();
  expect(wrong).toMatchObject({ correct: false, xpGranted: 0, unlocked: [] });
  expect(f.state().run.engagement.progress.completed).toEqual([]);

  const commands = [0, 1].map(() => ({ ...correct, requestId: randomUUID() }));
  const responses = await Promise.all(commands.map(command => f.answer(command)));
  expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
  const winner = responses.findIndex(r => r.ok);
  const result = await responses[winner].json();
  expect(Object.keys(result).sort()).toEqual(["correct", "feedback", "hintLevel", "unlocked", "xpGranted"]);
  expect(result).toMatchObject({ correct: true, xpGranted: 20, unlocked: ["archive-gate"] });
  expect(JSON.stringify(result)).not.toMatch(/answer|NEVER_PUBLIC|order/);
  expect(f.state().run.engagement.progress.completed).toEqual(["power-path"]);
  expect(f.attempts.size).toBe(2);

  f.state().receipts = [];
  const retry = await (await f.answer(commands[winner])).json();
  expect(retry).toMatchObject({ correct: true, xpGranted: 0, unlocked: [] });
  expect(f.attempts.size).toBe(2);
});

it("persists only enterable positions and returns them alongside the untouched run", async () => {
  const f = await fixture();
  expect((await f.save({ x: 7, y: 8 }, "other")).status).toBe(404);
  expect((await f.save({ x: 7, y: 8, xp: 999 })).status).toBe(400);
  expect((await f.save({ x: 11, y: 7 })).status).toBe(400);
  expect((await f.save({ x: 7, y: 8 })).status).toBe(204);
  await f.act({ type: "accept", missionId: "power-path" });
  const before = await (await f.get()).json();
  expect(before.position).toEqual({ x: 7, y: 8 });
  expect((await f.save({ x: 7.5, y: 8 })).status).toBe(204);
  expect(await (await f.get()).json()).toEqual({ ...before, position: { x: 7.5, y: 8 } });
});

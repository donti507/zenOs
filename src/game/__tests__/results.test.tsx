// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import AdventureResults from "../systems/AdventureResults";
import { conceptMastery, emptyAdventureRun } from "../systems/adaptation";
import { lostBinaryKingdom as spec } from "../samples/lost-binary-kingdom";

const mocks = vi.hoisted(() => ({ ctx: {} as any }));
vi.mock("../../context/ZenosContext", () => ({ useZenos: () => mocks.ctx }));

it("classifies checked evidence independently of time, preserves uncertainty and gives weak evidence precedence", () => {
  const run = emptyAdventureRun();
  run.engagement.activeSeconds = 1200;
  run.learning.missions["power-path"] = { correct: true, attempts: 1, wrongAttempts: 0, hintLevel: 1 };
  run.learning.missions["practice-powers"] = { correct: true, attempts: 3, wrongAttempts: 2, hintLevel: 2 };
  run.learning.missions["east-gate"] = { correct: true, attempts: 1, wrongAttempts: 0, hintLevel: 0 };
  expect(conceptMastery(spec, run.learning).map(c => c.status)).toEqual(["weak", "mastered", "developing"]);
  run.learning.missions["circuit-archive"] = { correct: false, attempts: 0, wrongAttempts: 0, hintLevel: 3 };
  expect(conceptMastery(spec, run.learning).map(c => c.status)).toEqual(["weak", "mastered", "weak"]);
});

it("reviews weak concepts and passes stable task IDs to context across visits without duplicate clicks", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("crypto", webcrypto);
  const added = new Map<string, any>();
  const addTask = vi.fn(async (task, id) => {
    await new Promise(resolve => setTimeout(resolve, 10));
    if (!added.has(id)) added.set(id, { ...task, id });
    return added.get(id);
  });
  mocks.ctx = { user: { id: "learner" }, isOffline: true, state: { categories: [] }, addTask };
  const run = emptyAdventureRun();
  run.learning.missions["power-path"] = { correct: true, attempts: 3, wrongAttempts: 2, hintLevel: 2 };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (key: number) => act(async () => root.render(<div key={key}><AdventureResults spec={spec} run={run} adventureId="sample" onExplore={() => {}} /></div>));
  const button = (text: string) => [...host.querySelectorAll("button")].find(b => b.textContent === text)!;
  try {
    await render(1);
    await act(async () => button("Review weak concepts").click());
    expect(host.querySelector("h4")?.textContent).toBe("Binary place values");
    const create = async () => {
      await act(async () => {
        button("Create tasks for weak concepts").click();
        button("Create tasks for weak concepts").click();
        await vi.waitFor(() => expect(added.size).toBe(1));
      });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
    };
    await create();
    expect(addTask).toHaveBeenCalledTimes(1);
    expect(button("Create tasks for weak concepts").disabled).toBe(true);
    await render(2);
    await create();
    expect(addTask).toHaveBeenCalledTimes(2);
    expect(addTask.mock.calls[0][1]).toBe(addTask.mock.calls[1][1]);
    expect([...added.values()]).toMatchObject([{ title: "Review Binary place values" }]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

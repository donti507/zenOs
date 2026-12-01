// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { it, expect, vi } from "vitest";
import { useAdventures } from "../useAdventures";
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
it("persists local evidence/practice, restores Dante weakness context without opening a world and isolates owners", async () => {
  localStorage.clear();
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  let ctx: ReturnType<typeof useAdventures>;
  function Harness({ owner = "learner" }: { owner?: string }) {
    ctx = useAdventures({ ownerId: owner, isOffline: true });
    return null;
  }
  let root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<Harness />));
    await act(async () => {
      await ctx!.loadAdventure("lost-binary-kingdom");
    });
    await act(async () => {
      ctx!.advanceAdventureQuest("lost-binary-kingdom", {
        type: "accept",
        missionId: "power-path",
      });
      for (let i = 0; i < 2; i++)
        await ctx!.submitAdventurePuzzle("lost-binary-kingdom", "power-path", {
          type: "sequence",
          order: [0, 1, 2, 3],
        });
    });
    expect(ctx!.adventureLearningContext.concepts[0]).toMatchObject({
      score: 0,
      retries: 2,
      needsPractice: true,
    });
    expect(
      ctx!.adventurePuzzleStats["lost-binary-kingdom"]["power-path"].hintLevel,
    ).toBe(2);
    await act(async () => root.unmount());
    root = createRoot(document.createElement("div"));
    await act(async () => {
      root.render(<Harness />);
      await vi.dynamicImportSettled();
    });
    expect(ctx!.adventureLearningContext.concepts[0].retries).toBe(2);
    await act(async () => {
      await ctx!.loadAdventure("lost-binary-kingdom");
    });
    await act(async () => {
      expect(
        await ctx!.startAdventurePractice(
          "lost-binary-kingdom",
          "practice-powers",
        ),
      ).toBe(true);
      const result = await ctx!.submitAdventurePuzzle(
        "lost-binary-kingdom",
        "practice-powers",
        { type: "sequence", order: [1, 3, 2, 0] },
      );
      expect(result?.xpGranted).toBe(0);
    });
    expect(ctx!.adventureLearningContext.concepts[0].score).toBe(50);
    await act(async () => root.render(<Harness owner="other" />));
    expect(ctx!.adventureLearningContext.concepts).toEqual([]);
    expect(ctx!.adventureRuns).toEqual({});
    expect(fetcher).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("submits cloud answers to the minimal endpoint and resumes a separately saved position", async () => {
  const { lostBinaryKingdom: spec } = await import("../../game/samples/lost-binary-kingdom");
  const { applyRunAction, emptyAdventureRun } = await import("../../game/systems/adaptation");
  const id = "adventure-id";
  let revision = 1, position = { x: 7, y: 8 };
  let run = applyRunAction(spec, emptyAdventureRun(), { type: "accept", missionId: "power-path" }).run;
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/answer")) {
      expect(JSON.parse(String(init.body))).toMatchObject({ missionId: "power-path", answer: { type: "sequence", order: [1, 3, 2, 0] } });
      const result = applyRunAction(spec, run, { type: "answer", missionId: "power-path", check: { correct: true, code: "correct" } });
      run = result.run;
      revision++;
      return Response.json({ correct: true, feedback: { code: "correct" }, hintLevel: 0, xpGranted: 20, unlocked: result.newlyUnlocked });
    }
    expect(url.endsWith("/progress")).toBe(true);
    if (init.method === "POST") {
      position = JSON.parse(String(init.body));
      expect(Object.keys(position)).toEqual(["x", "y"]);
      return new Response(null, { status: 204 });
    }
    return Response.json({ run, revision, position });
  });
  vi.stubGlobal("fetch", fetcher);
  let ctx: ReturnType<typeof useAdventures>;
  const options = { ownerId: "cloud-owner", loadGenerated: async () => spec, getToken: async () => "verified-token" };
  function Harness() { ctx = useAdventures(options); return null; }
  let root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<Harness />));
    await act(async () => { await ctx.loadAdventure(id); });
    expect(ctx!.getAdventurePosition(id)).toEqual({ x: 7, y: 8 });
    await act(async () => {
      expect(await ctx.submitAdventurePuzzle(id, "power-path", { type: "sequence", order: [1, 3, 2, 0] })).toMatchObject({
        check: { correct: true }, xpGranted: 20, progress: { completed: ["power-path"] },
      });
      ctx.saveAdventurePosition(id, { x: 7.5, y: 8 });
    });
    expect(fetcher.mock.calls.map(([url, init]) => [url.split("/").pop(), init.method])).toEqual([
      ["progress", "GET"], ["answer", "POST"], ["progress", "GET"], ["progress", "POST"],
    ]);
    await act(async () => root.unmount());
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(<Harness />));
    await act(async () => { await ctx.loadAdventure(id); });
    expect(ctx!.getAdventurePosition(id)).toEqual({ x: 7.5, y: 8 });
    expect(ctx!.adventureProgress[id].completed).toEqual(["power-path"]);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

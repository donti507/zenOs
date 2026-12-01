import { useEffect, useRef, useState } from "react";
import { btn, card } from "../../components/ui/kit";
import { useZenos } from "../../context/ZenosContext";
import { tr, useUiLanguage } from "../../i18n";
import type { AdventureSpec } from "../spec";
import { allMissions, alternativeExplanations, missionEvidence, type AdventureRun } from "./adaptation";

export function resultConcepts(spec: AdventureSpec, run: AdventureRun) {
  const missions = allMissions(spec);
  return spec.concepts.map(concept => {
    const objectiveIds = spec.objectives.filter(o => o.conceptIds.includes(concept.id)).map(o => o.id);
    const evidence = missions.filter(m => objectiveIds.includes(m.objectiveId))
      .flatMap(m => missionEvidence(run.learning, m.id) ?? []);
    const weak = evidence.reduce((total, e) => total + e.wrongAttempts, 0) >= 2
      || evidence.some(e => e.hintLevel >= 3);
    const mastered = evidence.some(e => e.correct && e.attempts === 1 && e.hintLevel <= 1);
    return { ...concept, status: weak ? "weak" : mastered ? "mastered" : "developing" };
  });
}

async function reviewTaskId(scope: string, adventureId: string, conceptId: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256",
    new TextEncoder().encode(JSON.stringify(["adventure-review", scope, adventureId, conceptId]))));
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes.slice(0, 16), byte => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

export default function AdventureResults({ spec, run, adventureId, onExplore }: {
  spec: AdventureSpec;
  run: AdventureRun;
  adventureId: string;
  onExplore: () => void;
}) {
  useUiLanguage();
  const { addTask, user, isOffline, state } = useZenos();
  const concepts = resultConcepts(spec, run);
  const weak = concepts.filter(c => c.status === "weak");
  const completed = allMissions(spec).filter(m => run.engagement.progress.completed.includes(m.id));
  const [review, setReview] = useState(false);
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const saving = useRef(false);
  const active = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    active.current = true;
    heading.current?.focus();
    return () => { active.current = false; };
  }, []);
  useEffect(() => { if (review) reviewHeading.current?.focus(); }, [review]);

  const createTasks = async () => {
    if (saving.current || status === "saved" || !user?.id || state.workspaceId) return;
    saving.current = true;
    setStatus("saving");
    try {
      for (const concept of weak) {
        const id = await reviewTaskId((isOffline ? "local:" : "cloud:") + user.id, adventureId, concept.id);
        if (!active.current) return;
        const task = await addTask({
          title: tr("Review {{0}}", concept.name),
          note: alternativeExplanations(spec, concept.id).join("\n\n"),
          cat: state.categories[0]?.id ?? "other",
          status: "todo",
          date: "",
          reminder: "",
          progress: 0,
        }, id);
        if (!task) throw new Error();
      }
      if (active.current) setStatus("saved");
    } catch {
      if (active.current) setStatus("error");
    } finally {
      saving.current = false;
    }
  };

  return <section className={card + " p-4 sm:p-6 space-y-5 min-w-0 [overflow-wrap:anywhere]"} aria-labelledby="adventure-results-title">
    <h2 id="adventure-results-title" tabIndex={-1} ref={heading} className="text-xl font-semibold">{tr("Adventure results")}</h2>
    <div className="grid gap-4 sm:grid-cols-2">
      <section className="space-y-2 rounded-lg bg-surface-container-low p-3">
        <h3 className="font-semibold">{tr("Completed missions: {{0}}", completed.length)}</h3>
        <ul className="list-disc ps-5">{completed.map(m => <li key={m.id}>{m.title}</li>)}</ul>
        <p className="text-sm text-on-surface-variant">{tr("Active time estimate: {{0}} min", Math.floor(run.engagement.activeSeconds / 60))}</p>
      </section>
      <section className="space-y-2 rounded-lg bg-surface-container-low p-3">
        <h3 className="font-semibold">{tr("Concept mastery")}</h3>
        <ul className="space-y-2">{concepts.map(c => <li key={c.id}>
          <div className="font-medium">{c.name}</div>
          <div className="text-sm text-on-surface-variant">{c.status === "mastered" ? tr("Mastered") : c.status === "weak" ? tr("Weak") : tr("Mastery developing")}</div>
        </li>)}</ul>
      </section>
    </div>
    <div className="flex flex-wrap gap-2">
      {weak.length > 0 && <>
        <button className={btn.primary + " min-h-11"} onClick={() => review ? reviewHeading.current?.focus() : setReview(true)}>{tr("Review weak concepts")}</button>
        {!state.workspaceId && <button className={btn.secondary + " min-h-11"} disabled={status === "saving" || status === "saved" || !user?.id} onClick={() => void createTasks()}>{tr("Create tasks for weak concepts")}</button>}
      </>}
      <button className={btn.secondary + " min-h-11"} onClick={onExplore}>{tr("Continue exploring")}</button>
    </div>
    {status === "saved" && <p role="status">{tr("Review tasks are in your task list.")}</p>}
    {status === "error" && <p role="alert" className="text-error">{tr("Could not save all review tasks. Please try again.")}</p>}
    {review && <section className="space-y-3">
      <h3 ref={reviewHeading} tabIndex={-1} className="font-semibold">{tr("Review weak concepts")}</h3>
      {weak.map(c => <article key={c.id} className="space-y-2 rounded-lg bg-surface-container-low p-3">
        <h4 className="font-medium">{c.name}</h4>
        {alternativeExplanations(spec, c.id).map(explanation => <p key={explanation}>{explanation}</p>)}
      </article>)}
    </section>}
  </section>;
}

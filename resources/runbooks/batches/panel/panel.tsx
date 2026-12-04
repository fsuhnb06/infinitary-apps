import type {
  PanelBatchRepo,
  PanelBatchTask,
  PanelMoveResult,
  PanelProps,
  PanelTaskRow,
} from "@infinitary/contracts";
import {
  Disclosure,
  focusWithRing,
  Row,
  StatusDot,
  TaskStatusMark,
  taskStatusOf,
  useMinute,
} from "@infinitary/ui";
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useRef, useState } from "react";
import * as m from "./messages.generated";
import styles from "./panel.css";
import {
  answersInSettings,
  batchTitle,
  type Control,
  controlsOf,
  clock,
  crewHolds,
  type HoldState,
  holdOf,
  holdSentence,
  leftOutWhy,
  namesRepair,
  nextLit,
  nextOf,
  nextSentence,
  nextShort,
  nextTone,
  pausedFor,
  showsAny,
  stateOf,
  stateShort,
  taskName,
  toneOf,
  took,
  waitShort,
} from "./words";

/**
 * The Batches panel (docs/forge.md, "The Batches panel"): the panel the
 * Batched pull requests runbook shows while it is on, under Tasks on the
 * right rail. It reads `batches.list` - the app's own record of each
 * batched project's line, open batch, changes left out and the batches that
 * ended in the last day - and puts itself on the rail only while one of
 * those holds anything in the project the window is focused on.
 *
 * A held batch says who has its next step (docs/forge.md, "A held batch"):
 * its repair, named by key with its latest report line, a rule, the captain,
 * or no one. Open in Settings shows only while Settings holds the captain's
 * next step: a setting, a rule or no repair.
 *
 * Each left-out row ends with its next step and who has it (`nextOf`), and
 * resting on it says that step in a sentence and why it was left out.
 *
 * A member's chip, the repair's key or a left-out row opens its task as a
 * Tasks row does, a left-out row whose task waits on a card of the captain's
 * brings that card forward instead, and resting on a chip or a left-out row
 * peeks; the open batch, the waiting row and a Last day row put up the
 * details card; Open in Settings opens the held batch in Settings → Projects.
 *
 * Its batch controls (docs/forge.md, "Batch controls") run the
 * `project-batch-control` catalog line as the captain, through the panel's
 * `actions` grant: Start now and Pause or Resume under the waiting row, Stop
 * under a checking batch after an inline confirm, and Try again on a held
 * batch, which leads while no repair works on it and otherwise folds under
 * Answer it yourself, as Settings' held-batch box does. A refusal shows
 * under the control. Without `settings`, as on a view of another computer,
 * no control shows. Nothing here merges or sends back.
 *
 * Its rows, chips and controls are one Tab stop with the arrows inside, the
 * Last day toggle a second, Enter acts, and F6 brings focus here
 * (`asks.onFocus`). Its commands Start the next batch now, Pause new batches,
 * Resume new batches and Stop the open batch ask the panel (`asks.subscribe`);
 * Stop puts up its confirm with Stop batch focused.
 */

/** A roving stop's props on a button. */
type Stop = {
  "data-batches-stop": string;
  tabIndex: number;
  onFocus: () => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
};

/** The chips an open batch shows before "+N more" puts up the card. */
const CHIPS_SHOWN = 6;

export default function BatchesPanel({
  reads,
  rail,
  asks,
  point,
  cards,
  view,
  settings,
}: PanelProps) {
  const [repos, setRepos] = useState<PanelBatchRepo[] | null>(null);
  const [stop, setStop] = useState<string | null>(null);
  // The batch whose Stop asks to be confirmed, by its project.
  const [confirming, setConfirming] = useState<string | null>(null);
  // A refusal shows under the controls that asked: the open batch's, or the waiting row's.
  const [refused, setRefused] = useState<{
    repoId: string;
    at: "open" | "line";
    text: string;
  } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [answerOpen, setAnswerOpen] = useState<string | null>(null);
  const focusStop = useRef<string | null>(null);
  // After a control worked or was refused, the stops that take the keyboard in turn, once the list
  // redraws past `before` (a refusal's is null, so its next draw) and `shows` what the control
  // asked for; `held` is where it waits meanwhile.
  const focusNext = useRef<{
    stops: string[];
    before: PanelBatchRepo[] | null;
    shows: (list: PanelBatchRepo[]) => boolean;
    held?: Element | null;
  } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const now = useMinute();

  const [rows, setRows] = useState<PanelTaskRow[] | null>(null);

  useEffect(() => reads.subscribe("batches.list", (value) => setRepos(value.repos)), [reads]);
  // The board says whether a held batch's repair waits on a card of the captain's.
  useEffect(
    () => reads.subscribe("tasks.board", { closed: false }, (value) => setRows(value.tasks)),
    [reads],
  );

  const focused = view.focusedProjectId;
  const shown = (repos ?? []).filter(
    (repo) => showsAny(repo) && (focused === null || repo.projectId === focused),
  );

  // On its rail while a batch runs, a change waits or is left out, or a batch
  // ended in the last day, in the project the window is focused on.
  useEffect(() => {
    if (!rail || repos === null) return;
    if (shown.length === 0) {
      rail.show(false, m.batchesPanelEmpty());
      rail.summarize(null);
      return;
    }
    rail.show(true);
    const open = shown.flatMap((repo) => (repo.open ? [repo.open] : []));
    const held = open.find((batch) => batch.hold);
    const lead = held ?? open[0];
    const leadHold = lead ? holdOf(lead, rows) : null;
    const waiting = shown.reduce((sum, repo) => sum + repo.line.length, 0);
    const leftOut = shown.reduce((sum, repo) => sum + repo.leftOut.length, 0);
    const leftOutLit = shown.some((repo) =>
      repo.leftOut.some((entry) => nextLit(nextOf(entry, rows))),
    );
    const paused = shown.find((repo) => repo.paused != null);
    rail.summarize([
      // A pause is the captain's own, so its words come first and bright.
      ...(paused ? [{ text: pausedFor(paused, now), strong: true }] : []),
      // Bright while the next step is not the crew's, as every panel marks what needs you.
      ...(lead
        ? [
            {
              text: stateShort(lead, now, leadHold),
              ...(leadHold && !crewHolds(leadHold) ? { strong: true } : {}),
            },
          ]
        : []),
      ...(waiting > 0 ? [{ text: m.batchesPanelWaitingCount({ count: waiting }) }] : []),
      ...(leftOut > 0
        ? [
            {
              text: m.batchesPanelLeftOutCount({ count: leftOut }),
              ...(leftOutLit ? { strong: true } : {}),
            },
          ]
        : []),
    ]);
  });

  // F6 lands on the panel's stop.
  useEffect(
    () =>
      asks.onFocus(() => {
        const row = rootRef.current?.querySelector<HTMLElement>('button[tabindex="0"]');
        if (row) focusWithRing(row);
      }),
    [asks],
  );

  const details = () =>
    void cards
      .emit({ id: "details", view: "details", title: m.batchesPanelTitle(), width: "wide" })
      .catch(() => "");
  const openTask = (taskId: string) => void point.openTask(taskId).catch(() => false);
  const showCard = (cardId: string) => void point.showCard(cardId).catch(() => false);
  const peek = (taskId: string | null, target?: HTMLElement) => {
    if (!taskId || !target) {
      point.peekTask(null);
      return;
    }
    const { top, right, bottom, left } = target.getBoundingClientRect();
    point.peekTask({ taskId, box: { top, right, bottom, left } });
  };

  // A control runs the catalog's own line as the captain; its refusal shows under it.
  const control = async (repo: PanelBatchRepo, which: Control) => {
    if (!settings || busy) return;
    // A press from inside the panel keeps the keyboard there once the control it pressed goes.
    const pressedHere = rootRef.current?.contains(document.activeElement) ?? false;
    const before = repos;
    setBusy(`${which}:${repo.repoId}`);
    setRefused(null);
    const answer: PanelMoveResult =
      which === "try-again"
        ? await settings.change("project-batch-answer", {
            repoId: repo.repoId,
            answer: { action: "try-again", head: repo.open?.head ?? "" },
          })
        : await settings.change("project-batch-control", {
            repoId: repo.repoId,
            control: which,
            ...(which === "stop" ? { head: repo.open?.head ?? "" } : {}),
          });
    setBusy(null);
    if (which === "stop") setConfirming(null);
    if (!answer.ok) setRefused({ repoId: repo.repoId, at: placeOf(which), text: answer.text });
    // The pressed button was disabled while it ran, which dropped focus, and a refused Stop's
    // confirm is gone: a refusal goes back to the control pressed (Stop, for a Stop) on the next
    // draw, or where that control's success would have gone once a pass took it away.
    if (pressedHere)
      focusNext.current = answer.ok
        ? {
            stops: focusAfter(which).map((stop) => `${stop}:${repo.repoId}`),
            before,
            shows: (list) =>
              showsResult(
                which,
                list.find((each) => each.repoId === repo.repoId),
              ),
          }
        : {
            stops: [which, ...focusAfter(which)].map((stop) => `${stop}:${repo.repoId}`),
            before: null,
            shows: () => true,
          };
  };
  const askStop = (repo: PanelBatchRepo) => {
    setRefused(null);
    setConfirming(repo.repoId);
    focusStop.current = `confirm:${repo.repoId}`;
  };

  // The panel's commands: each acts on the project the keyboard is in, else the first it applies to.
  useEffect(
    () =>
      asks.subscribe((button) => {
        if (!settings) return;
        const which = button as Control;
        if (!["start-now", "pause", "resume", "stop"].includes(which)) return;
        const here = shown.find((repo) => (stop ?? "").split(":")[1] === repo.repoId);
        const target = [...(here ? [here] : []), ...shown].find((repo) =>
          controlsOf(repo).includes(which),
        );
        if (!target) {
          const first = shown[0];
          setRefused(
            first
              ? {
                  repoId: first.repoId,
                  at: first.open ? "open" : "line",
                  text: m.batchesPanelNothingToControl(),
                }
              : null,
          );
          return;
        }
        if (which === "stop") askStop(target);
        else void control(target, which);
      }),
  );

  // Focus follows a confirm as it opens, and comes back to Stop as it closes.
  useEffect(() => {
    const id = focusStop.current;
    if (!id) return;
    const target = rootRef.current?.querySelector<HTMLElement>(
      `[data-batches-stop="${CSS.escape(id)}"]`,
    );
    if (!target) return;
    focusStop.current = null;
    setStop(id);
    focusWithRing(buttonOf(target));
  });

  // A control hands the keyboard to what replaces it once the list redraws (a refusal, on the
  // next draw), so a swapped or vanished button never drops focus out of the panel.
  useEffect(() => {
    const next = focusNext.current;
    if (!next || repos === next.before) return;
    // Once the keyboard waited, it stays where a person moved it, even when the result then draws.
    const here = document.activeElement;
    const waiting = here === next.held || (here === document.body && document.hasFocus());
    if (next.held !== undefined && !waiting) {
      focusNext.current = null;
      return;
    }
    if (next.shows(repos ?? []))
      for (const id of next.stops) {
        const target = rootRef.current?.querySelector<HTMLElement>(
          `[data-batches-stop="${CSS.escape(id)}"]`,
        );
        if (!target) continue;
        focusNext.current = null;
        setStop(id);
        focusWithRing(buttonOf(target));
        return;
      }
    // A result can draw late or in steps: a list read before the control took can still arrive
    // after its answer, since any event pushes one with a new checks reading, and Start now's line
    // leaves before its batch's row arrives. Until the result and a named stop are drawn the
    // keyboard waits on the roving stop, or on the frame's body when the stop it waited on went.
    const roving = rootRef.current?.querySelector<HTMLElement>('[data-batches-stop][tabindex="0"]');
    if (roving) focusWithRing(buttonOf(roving));
    focusNext.current = { ...next, before: repos, held: document.activeElement };
  });

  // One roving stop over every row, chip and control, in the order they are drawn.
  const [lastDayOpen, setLastDayOpen] = useState(false);
  const stops: string[] = [];
  for (const repo of shown) {
    const id = repo.repoId;
    const can = settings ? controlsOf(repo) : [];
    if (repo.open) {
      stops.push(`open:${id}`);
      const hold = holdOf(repo.open, rows);
      if (hold && repo.open.repair && namesRepair(hold)) stops.push(`repair:${id}`);
      if (can.includes("try-again")) {
        if (answerLeads(hold)) stops.push(`try-again:${id}`);
        else {
          stops.push(`answer-fold:${id}`);
          if (answerOpen === id) stops.push(`try-again:${id}`);
        }
      }
      if (answersInSettings(hold)) stops.push(`answer:${id}`);
      if (can.includes("stop")) {
        if (confirming === id) stops.push(`confirm:${id}`, `keep:${id}`);
        else stops.push(`stop:${id}`);
      }
      for (const member of repo.open.members.slice(0, CHIPS_SHOWN))
        stops.push(`chip:${id}:${member.taskId}`);
      if (repo.open.members.length > CHIPS_SHOWN) stops.push(`more:${id}`);
    }
    if (repo.line.length > 0 || repo.paused != null) stops.push(`line:${id}`);
    for (const which of can)
      if (which === "start-now" || which === "pause" || which === "resume")
        stops.push(`${which}:${id}`);
    for (const entry of repo.leftOut) stops.push(`left:${id}:${entry.taskId}`);
    if (lastDayOpen) for (const batch of repo.finished) stops.push(`done:${id}:${batch.number}`);
  }
  const current = stops.includes(stop ?? "") ? stop : (stops[0] ?? null);
  const stopProps = (id: string) => ({
    "data-batches-stop": id,
    tabIndex: id === current ? 0 : -1,
    onFocus: () => setStop(id),
    onKeyDown: onKey,
  });
  function onKey(event: ReactKeyboardEvent<HTMLElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const at = stops.indexOf(current ?? "");
    const next =
      event.key === "ArrowDown" || event.key === "ArrowRight"
        ? Math.min(stops.length - 1, at + 1)
        : event.key === "ArrowUp" || event.key === "ArrowLeft"
          ? Math.max(0, at - 1)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? stops.length - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    const id = stops[next];
    if (!id) return;
    setStop(id);
    const target = rootRef.current?.querySelector<HTMLElement>(
      `[data-batches-stop="${CSS.escape(id)}"]`,
    );
    if (target) focusWithRing(buttonOf(target));
  }
  // A Row draws its own button: its stop rides the list item around it.
  const rowStop = (id: string) => {
    const { onKeyDown, onFocus, tabIndex } = stopProps(id);
    return { tabIndex, onKeyDown, onFocus };
  };

  const several = shown.length > 1;
  const finished = shown.reduce((sum, repo) => sum + repo.finished.length, 0);

  return (
    <div ref={rootRef} className="fm-batches-panel" data-batches-panel="">
      <style>{styles}</style>
      {shown.map((repo) => {
        const can = settings ? controlsOf(repo) : [];
        return (
        <section
          key={repo.repoId}
          className="fm-batches-panel-repo"
          data-batches-repo={repo.repoId}
          aria-label={repo.name}
        >
          {several && <h3 className="fm-batches-panel-heading">{repo.name}</h3>}
          {repo.open && (() => {
            const open = repo.open;
            const hold = holdOf(open, rows);
            const short = stateShort(open, now, hold);
            const title = batchTitle(open.number, open.members.length);
            return (
            <div className="fm-batches-panel-open" data-batches-open={open.number ?? ""}>
              <div data-batches-stop={`open:${repo.repoId}`}>
                <Row
                  title={title}
                  tone={toneOf(open, hold)}
                  toneLabel={short}
                  // A held row's line below says who has it, so the row keeps only how long, and its title room.
                  trailing={hold ? took(now - (open.hold?.at ?? now)) : short}
                  ariaLabel={`${title} · ${short}`}
                  onClick={details}
                  {...rowStop(`open:${repo.repoId}`)}
                />
              </div>
              {hold && (
                <HoldLine
                  open={open}
                  hold={hold}
                  report={rows?.find((task) => task.id === open.repair?.taskId)?.outcomeSummary ?? null}
                  stop={stops.includes(`repair:${repo.repoId}`) ? stopProps(`repair:${repo.repoId}`) : null}
                  onOpen={openTask}
                />
              )}
              <OpenDetail open={open} hold={hold} />
              {(can.includes("try-again") || answersInSettings(hold)) && (
                <div className="fm-batches-panel-controls" data-batches-hold-controls="">
                  {can.includes("try-again") && !answerLeads(hold) && (
                    <button
                      type="button"
                      className="fm-batches-panel-fold"
                      aria-expanded={answerOpen === repo.repoId}
                      data-batches-answer-fold=""
                      {...stopProps(`answer-fold:${repo.repoId}`)}
                      onClick={() =>
                        setAnswerOpen(answerOpen === repo.repoId ? null : repo.repoId)
                      }
                    >
                      {m.batchesPanelAnswerYourself()}
                    </button>
                  )}
                  {can.includes("try-again") &&
                    (answerLeads(hold) || answerOpen === repo.repoId) && (
                      <ControlButton
                        control="try-again"
                        label={m.batchesPanelTryAgain()}
                        lead={answerLeads(hold)}
                        busy={busy === `try-again:${repo.repoId}`}
                        stop={stopProps(`try-again:${repo.repoId}`)}
                        onPress={() => void control(repo, "try-again")}
                      />
                    )}
                  {answersInSettings(hold) && (
                    <button
                      type="button"
                      className="fm-batches-panel-answer"
                      {...stopProps(`answer:${repo.repoId}`)}
                      onClick={() =>
                        void point
                          .openSettings("projects", `batch:${repo.repoId}`)
                          .catch(() => false)
                      }
                    >
                      {m.batchesPanelOpenSettings()}
                    </button>
                  )}
                </div>
              )}
              {can.includes("stop") &&
                (confirming === repo.repoId ? (
                  <div
                    className="fm-batches-panel-confirm"
                    role="group"
                    aria-label={m.batchesPanelStopAsk({ number: String(open.number ?? "") })}
                    data-batches-confirm=""
                  >
                    <p className="fm-batches-panel-confirm-ask">
                      {m.batchesPanelStopAsk({ number: String(open.number ?? "") })}
                    </p>
                    <p className="fm-batches-panel-confirm-says">
                      {m.batchesPanelStopSays({ count: open.members.length })}
                    </p>
                    <div className="fm-batches-panel-controls">
                      <ControlButton
                        control="stop"
                        label={m.batchesPanelStopConfirm()}
                        lead
                        danger
                        busy={busy === `stop:${repo.repoId}`}
                        stop={stopProps(`confirm:${repo.repoId}`)}
                        onPress={() => void control(repo, "stop")}
                      />
                      <ControlButton
                        control="keep"
                        label={m.batchesPanelStopKeep()}
                        busy={false}
                        stop={stopProps(`keep:${repo.repoId}`)}
                        onPress={() => {
                          setConfirming(null);
                          focusStop.current = `stop:${repo.repoId}`;
                        }}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="fm-batches-panel-controls">
                    <ControlButton
                      control="stop"
                      label={m.batchesPanelStop()}
                      busy={false}
                      stop={stopProps(`stop:${repo.repoId}`)}
                      onPress={() => askStop(repo)}
                    />
                  </div>
                ))}
              {refused?.repoId === repo.repoId && refused.at === "open" && (
                <p className="fm-batches-panel-refused" role="status" data-batches-refused="">
                  {refused.text}
                </p>
              )}
              <ul className="fm-batches-panel-chips" aria-label={m.batchesPanelMembersLabel()}>
                {open.members.slice(0, CHIPS_SHOWN).map((member) => (
                  <li key={member.taskId}>
                    <Chip
                      task={member}
                      {...stopProps(`chip:${repo.repoId}:${member.taskId}`)}
                      onOpen={openTask}
                      onPeek={peek}
                    />
                  </li>
                ))}
                {open.members.length > CHIPS_SHOWN && (
                  <li>
                    <button
                      type="button"
                      className="fm-batches-panel-chip"
                      {...stopProps(`more:${repo.repoId}`)}
                      onClick={details}
                    >
                      {m.batchesPanelMore({ count: open.members.length - CHIPS_SHOWN })}
                    </button>
                  </li>
                )}
              </ul>
            </div>
            );
          })()}
          <ul className="fm-batches-panel-list" aria-label={m.batchesPanelListLabel()}>
            {(repo.line.length > 0 || repo.paused != null) && (
              <li data-batches-line="" data-batches-stop={`line:${repo.repoId}`}>
                <Row
                  title={
                    repo.line.length > 0
                      ? m.batchesPanelWaiting({ count: repo.line.length })
                      : m.batchesPanelNoneWaiting()
                  }
                  // A pause is the captain's own, in their tone.
                  tone={repo.paused != null ? "captain" : "ring"}
                  toneLabel={
                    repo.paused != null
                      ? m.batchesPanelPausedHeading()
                      : m.batchesPanelWaitingHeading()
                  }
                  trailing={repo.paused != null ? pausedFor(repo, now) : waitShort(repo)}
                  onClick={details}
                  {...rowStop(`line:${repo.repoId}`)}
                />
                {repo.paused != null && (
                  <p className="fm-batches-panel-who fm-batches-panel-who-lit" data-batches-paused="">
                    {m.batchesPanelPausedLine({ time: clock(repo.paused) })}
                  </p>
                )}
                {can.some((which) => which === "start-now" || which === "pause" || which === "resume") && (
                  <div className="fm-batches-panel-controls" data-batches-line-controls="">
                    {can.includes("start-now") && (
                      <ControlButton
                        control="start-now"
                        label={m.batchesPanelStartNow()}
                        lead={repo.paused != null}
                        busy={busy === `start-now:${repo.repoId}`}
                        stop={stopProps(`start-now:${repo.repoId}`)}
                        onPress={() => void control(repo, "start-now")}
                      />
                    )}
                    {can.includes("pause") && (
                      <ControlButton
                        control="pause"
                        label={m.batchesPanelPause()}
                        busy={busy === `pause:${repo.repoId}`}
                        stop={stopProps(`pause:${repo.repoId}`)}
                        onPress={() => void control(repo, "pause")}
                      />
                    )}
                    {can.includes("resume") && (
                      <ControlButton
                        control="resume"
                        label={m.batchesPanelResume()}
                        busy={busy === `resume:${repo.repoId}`}
                        stop={stopProps(`resume:${repo.repoId}`)}
                        onPress={() => void control(repo, "resume")}
                      />
                    )}
                  </div>
                )}
                {refused?.repoId === repo.repoId && refused.at === "line" && (
                  <p className="fm-batches-panel-refused" role="status" data-batches-refused="">
                    {refused.text}
                  </p>
                )}
              </li>
            )}
            {repo.leftOut.map((entry) => {
              const next = nextOf(entry, rows);
              const short = nextShort(entry, next);
              const said = `${nextSentence(entry, next)} ${leftOutWhy(entry)}`;
              const task = rows?.find((row) => row.id === entry.taskId);
              const card = next === "merge" || next === "answer" ? task?.waitingCardId : null;
              return (
                <li
                  key={entry.taskId}
                  data-batches-left-out={entry.taskId}
                  data-batches-stop={`left:${repo.repoId}:${entry.taskId}`}
                  onPointerEnter={(event) => peek(entry.taskId, event.currentTarget)}
                  onPointerLeave={() => peek(null)}
                >
                  <Row
                    title={taskName(entry)}
                    tone={nextTone(next)}
                    toneLabel={short}
                    // Its task's mark as the Tasks panel draws it; the dot stays only
                    // for a task the board does not list.
                    mark={
                      task ? (
                        <TaskStatusMark reading={taskStatusOf(task)} nativeTitle={false} />
                      ) : undefined
                    }
                    word={m.batchesPanelLeftOut()}
                    trailing={
                      <span
                        className={`fm-batches-panel-next${nextLit(next) ? " fm-batches-panel-next-lit" : ""}`}
                        data-batches-next={next}
                        data-batches-next-attention={nextLit(next) ? "true" : "false"}
                      >
                        {short}
                      </span>
                    }
                    ariaLabel={`${taskName(entry)} · ${m.batchesPanelLeftOut()} · ${short} · ${said}`}
                    rest={said}
                    onClick={() => (card ? showCard(card) : openTask(entry.taskId))}
                    {...rowStop(`left:${repo.repoId}:${entry.taskId}`)}
                  />
                </li>
              );
            })}
          </ul>
        </section>
        );
      })}
      {finished > 0 && (
        <Disclosure
          label={m.batchesPanelLastDay()}
          count={finished}
          open={lastDayOpen}
          onToggle={setLastDayOpen}
        >
          <ul className="fm-batches-panel-list" data-batches-last-day="">
            {shown.flatMap((repo) =>
              repo.finished.map((batch) => (
                <li
                  key={`${repo.repoId}:${batch.number}`}
                  data-batches-finished={batch.number}
                  data-batches-stop={`done:${repo.repoId}:${batch.number}`}
                >
                  <Row
                    title={batchTitle(batch.number, batch.members.length)}
                    tone={batch.outcome === "merged" ? "ok" : batch.stopped ? "captain" : "idle"}
                    toneLabel={
                      batch.outcome === "merged"
                        ? m.batchesPanelMerged()
                        : batch.stopped
                          ? m.batchesPanelStopped()
                          : m.batchesPanelClosed()
                    }
                    trailing={
                      batch.outcome === "merged"
                        ? m.batchesPanelEndedTook({
                            time: clock(batch.ended),
                            took: took(batch.ended - batch.formed),
                          })
                        : batch.stopped
                          ? m.batchesPanelStopped()
                          : m.batchesPanelClosed()
                    }
                    onClick={details}
                    {...rowStop(`done:${repo.repoId}:${batch.number}`)}
                  />
                </li>
              )),
            )}
          </ul>
        </Disclosure>
      )}
    </div>
  );
}

/**
 * Under a held batch's row: who has the hold, its repair's key a button that
 * opens its task, and the repair's latest report line beneath. The key's
 * button is a stop of the panel's roving set while the sentence names it.
 */
function HoldLine({
  open,
  hold,
  report,
  stop,
  onOpen,
}: {
  open: NonNullable<PanelBatchRepo["open"]>;
  hold: HoldState;
  report: string | null;
  stop: Stop | null;
  onOpen: (taskId: string) => void;
}) {
  const sentence = holdSentence(open, hold);
  const repair = open.repair;
  const key = repair ? taskName(repair) : "";
  const at = stop && namesRepair(hold) ? sentence.indexOf(key) : -1;
  const shows = report && crewHolds(hold) && hold !== "passed";
  return (
    <>
      <p
        className={`fm-batches-panel-who${crewHolds(hold) ? "" : " fm-batches-panel-who-lit"}`}
        data-batches-who={hold}
      >
        {at >= 0 && repair && stop ? (
          <>
            {sentence.slice(0, at)}
            <button
              type="button"
              className="fm-batches-panel-chip"
              data-batches-repair={repair.taskId}
              title={repair.title}
              aria-label={m.batchesPanelOpenTask({ key })}
              {...stop}
              onClick={() => onOpen(repair.taskId)}
            >
              {key}
            </button>
            {sentence.slice(at + key.length)}
          </>
        ) : (
          sentence
        )}
      </p>
      {shows && (
        <p className="fm-batches-panel-report" data-batches-report="">
          {report}
        </p>
      )}
    </>
  );
}

/** A failed check's sentence around its name, which `{first}` puts anywhere in a language. */
const NAME = "\u0000";

/**
 * Under the open batch's row: its checks as last read, a hold's failed checks,
 * and a declared fix. A failed check's name takes one line and shows its end,
 * which names the job; resting on it shows the whole name. A fix the repair
 * declared is said by the hold's sentence, so its line is left out.
 */
function OpenDetail({ open, hold }: { open: NonNullable<PanelBatchRepo["open"]>; hold: HoldState | null }) {
  const checks = open.checks;
  const total = checks ? checks.passed + checks.failed + checks.running : 0;
  const state = stateOf(open);
  const count = open.hold?.checks.length ?? 0;
  const first = open.hold?.checks[0] ?? "";
  const failed = m.batchesPanelFailed({ count, first });
  const [before = "", after = ""] = m.batchesPanelFailed({ count, first: NAME }).split(NAME);
  const fixKeys = hold ? open.fixKeys.filter((key) => key !== open.repair?.key) : open.fixKeys;
  return (
    <div className="fm-batches-panel-detail" data-batches-checks="">
      {checks && total > 0 ? (
        <>
          <span
            className="fm-batches-panel-bar"
            role="img"
            aria-label={m.batchesPanelChecksPassed({ passed: String(checks.passed), total: String(total) })}
          >
            <span style={{ inlineSize: `${(checks.passed / total) * 100}%` }} />
            {checks.failed > 0 && (
              <span
                className="fm-batches-panel-bar-failed"
                style={{ inlineSize: `${(checks.failed / total) * 100}%` }}
              />
            )}
          </span>
          <span>{m.batchesPanelChecksPassed({ passed: String(checks.passed), total: String(total) })}</span>
        </>
      ) : (
        state === "checking" && <span>{m.batchesPanelChecksUnread()}</span>
      )}
      {open.hold?.reason === "checks" && open.hold.checks.length > 0 && (
        <span className="fm-batches-panel-failed" data-batches-failed="" title={failed}>
          <StatusDot tone="danger" label={failed} />
          {before && <span className="fm-batches-panel-nowrap">{before.trimEnd()}</span>}
          <span className="fm-batches-panel-cut">
            <bdi dir="ltr">{first}</bdi>
          </span>
          {after && <span className="fm-batches-panel-nowrap">{after.trimStart()}</span>}
        </span>
      )}
      {open.checkingFix && (
        <span data-batches-trial="">{m.batchesPanelCheckingFix({ key: taskName(open.checkingFix) })}</span>
      )}
      {fixKeys.length > 0 && (
        <span data-batches-fix="">{m.batchesPanelFix({ keys: fixKeys.join(", ") })}</span>
      )}
    </div>
  );
}

/** A member's chip: its key, which opens its task, and peeks while the pointer rests on it. */
function Chip({
  task,
  onOpen,
  onPeek,
  ...stop
}: {
  task: PanelBatchTask;
  onOpen: (taskId: string) => void;
  onPeek: (taskId: string | null, target?: HTMLElement) => void;
} & Stop) {
  return (
    <button
      type="button"
      className="fm-batches-panel-chip"
      data-batches-member={task.taskId}
      title={task.title}
      aria-label={`${taskName(task)} · ${task.title}`}
      {...stop}
      onClick={() => onOpen(task.taskId)}
      onPointerEnter={(event) => onPeek(task.taskId, event.currentTarget)}
      onPointerLeave={() => onPeek(null)}
    >
      {taskName(task)}
    </button>
  );
}

/** What takes focus for a stop: a Row's stop rides the list item around its own button. */
function buttonOf(stop: HTMLElement): HTMLElement {
  return stop.matches("button") ? stop : (stop.querySelector<HTMLElement>("button") ?? stop);
}

/** Where a control's refusal shows: under the open batch for its own controls, else the waiting row. */
function placeOf(which: Control): "open" | "line" {
  return which === "stop" || which === "try-again" ? "open" : "line";
}

/**
 * The stop that takes the keyboard after a control that worked: the control that replaces it
 * (Pause and Resume swap), the batch Start now formed or Try again combined, and the line a
 * stopped batch's changes went back to.
 */
function focusAfter(which: Control): string[] {
  return which === "pause"
    ? ["resume", "line", "open"]
    : which === "resume"
      ? ["pause", "open", "line"]
      : which === "stop"
        ? ["line", "start-now"]
        : which === "start-now"
          ? ["open"]
          : ["open", "line"];
}

/**
 * Whether a project as drawn now shows what Pause or Resume asked for, so the keyboard skips a list
 * read before it took: their stops swap, and such a list draws neither. The other controls need no
 * wait: such a list draws Stop's waiting row and Try again's open batch, if at all, where they end,
 * and Start now's batch not at all. A project no longer drawn has nothing left to wait for.
 */
function showsResult(which: Control, now: PanelBatchRepo | undefined): boolean {
  if (!now) return true;
  if (which === "pause") return now.paused != null;
  if (which === "resume") return now.paused == null;
  return true;
}

/**
 * Whether a held batch's Try again leads, as Settings' held-batch box has it: while no repair
 * works on it or a setting refuses the merge. Otherwise it folds under Answer it yourself.
 */
function answerLeads(hold: HoldState | null): boolean {
  return hold === "setting" || hold === "none";
}

/** One batch control: a stop of the panel's roving set, quiet unless it leads. */
function ControlButton({
  control,
  label,
  lead = false,
  danger = false,
  busy,
  stop,
  onPress,
}: {
  control: Control | "keep";
  label: string;
  lead?: boolean;
  danger?: boolean;
  busy: boolean;
  stop: Stop;
  onPress: () => void;
}) {
  return (
    <button
      type="button"
      className={`fm-batches-panel-control${lead ? " fm-batches-panel-control-lead" : ""}${danger ? " fm-batches-panel-control-danger" : ""}`}
      data-batches-control={control}
      aria-busy={busy || undefined}
      disabled={busy}
      {...stop}
      onClick={onPress}
    >
      {label}
    </button>
  );
}

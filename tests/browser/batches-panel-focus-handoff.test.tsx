import type { PanelBatchRepo, PanelMoveResult, PanelProps } from "@infinitary/contracts";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import BatchesPanel from "../../resources/runbooks/batches/panel/panel";
import panelCss from "../../resources/runbooks/batches/panel/panel.css?raw";
import { panelStylesheet } from "../../src/renderer/src/plugins/frames/frameStylesheet";

// The panel's build reads its stylesheet as text (src/panels/stylesheet.d.ts);
// this page lays it out from the same file, read as text below.
vi.mock("../../resources/runbooks/batches/panel/panel.css", () => ({ default: "" }));

/**
 * The Batches panel hands the keyboard to the control that replaces the one
 * pressed (docs/keyboard.md: every feature works from the keyboard; the
 * approved plan for batch controls: Pause and Resume swap, Stop lands on the
 * line its changes went back to, Start now on the batch it formed).
 *
 * Bug being fixed: a batch's Linux journey run saw Resume's focus land on the
 * open batch's row. `batches.list` carries its checks' read time, so any
 * event pushes a fresh value, and one read before the control took can draw
 * between the press and the control's own value, before or after its answer.
 * Each case here draws such a stale value in a fixed order, which the app's
 * timing only sometimes produces.
 *
 * Layer: the panel component itself in a page, with the app's reads and the
 * control's answer as stand-ins the test orders; the journey
 * `tests/e2e/batch-panel.spec.ts` drives the same keys through the real app.
 */

const REPO = "repo-1";
const HEAD = "b".repeat(40);
// Drawn times read as minutes ago, as the app's own would.
const NOW = Date.now();
const ago = (minutes: number) => NOW - minutes * 60_000;

type Change = PanelBatchRepo["line"][number];

const change = (name: string, at: number): Change => ({
  taskId: `task-${name}`,
  key: `MTR-${name}`,
  title: `Change ${name}`,
  at,
  afterKey: null,
  fix: false,
});

/**
 * A project with batch #31 checking at `HEAD` and one change waiting; `read` is its checks' read
 * time, the one thing a stale value changes from the value drawn at the press.
 */
function checking(read: number, paused: number | null): PanelBatchRepo {
  return {
    repoId: REPO,
    name: "meterlab",
    projectId: null,
    place: "GitHub",
    gap: 180,
    nextBatchAt: null,
    paused,
    line: [change("legend", ago(12))],
    open: {
      number: 31,
      url: "https://github.com/o/meterlab/pull/31",
      head: HEAD,
      since: ago(41),
      members: [
        { taskId: "task-parser", key: "MTR-parser", title: "Change parser" },
        { taskId: "task-export", key: "MTR-export", title: "Change export" },
      ],
      hold: null,
      queued: false,
      stale: false,
      fixKeys: [],
      checks: { head: HEAD, at: read, passed: 1, failed: 0, running: 2, failedNames: [] },
      repair: null,
      awaitsFix: false,
      passed: false,
      checkingFix: null,
    },
    leftOut: [],
    finished: [],
  };
}

/** The project after Stop: no batch open, its changes back in line, paused. */
function stopped(paused: number): PanelBatchRepo {
  return {
    ...checking(NOW, paused),
    open: null,
    line: [change("parser", ago(50)), change("export", ago(45)), change("legend", ago(12))],
  };
}

/** The project after Start now: batch #32 formed from the line. */
function formed(read: number): PanelBatchRepo {
  const open = checking(read, null).open;
  if (!open) throw new Error("a checking project has an open batch");
  return { ...checking(read, null), line: [], open: { ...open, number: 32 } };
}

type Asked = {
  action: string;
  value: Record<string, unknown>;
  answer: (result: PanelMoveResult) => void;
};

let mounted: { host: HTMLElement; style: HTMLStyleElement; root: Root } | null = null;

afterEach(() => {
  mounted?.root.unmount();
  mounted?.host.remove();
  mounted?.style.remove();
  mounted = null;
});

/** Mounts the panel and returns how the test draws each `batches.list` value and answers each control. */
function mount() {
  const style = document.createElement("style");
  style.textContent = `${panelStylesheet()}\n${panelCss}`;
  document.head.append(style);
  const host = document.createElement("div");
  host.style.width = "404px";
  document.body.append(host);
  const root = createRoot(host);
  mounted = { host, style, root };

  let send: ((value: { repos: PanelBatchRepo[] }) => void) | null = null;
  const asked: Asked[] = [];
  const props = {
    id: "batches",
    reads: {
      // `subscribe(name, listener)` or `subscribe(name, args, listener)`.
      subscribe: (name: string, ...rest: unknown[]) => {
        const listener = rest.find((each) => typeof each === "function");
        if (name === "batches.list") send = listener as typeof send;
        return () => {};
      },
    },
    rail: { collapsed: false, show: () => {}, summarize: () => {} },
    asks: { subscribe: () => () => {}, onFocus: () => () => {} },
    point: {
      openTask: async () => true,
      showCard: async () => true,
      peekTask: () => {},
    },
    cards: { emit: async () => "" },
    view: { focusedProjectId: null, openTaskIds: [], shownTaskId: null },
    settings: {
      change: (action: string, value: Record<string, unknown>) =>
        new Promise<PanelMoveResult>((answer) => asked.push({ action, value, answer })),
    },
  } as unknown as PanelProps;
  flushSync(() => root.render(<BatchesPanel {...props} />));

  const draw = async (repo: PanelBatchRepo) => {
    if (!send) throw new Error("the panel did not subscribe to batches.list");
    const deliver = send;
    flushSync(() => deliver({ repos: [repo] }));
    await nextFrames();
  };
  /** Waits for the panel to ask for `control`, then gives its answer. */
  const answer = async (control: string, result: PanelMoveResult) => {
    await expect.poll(() => asked.length).toBe(1);
    const [ask] = asked.splice(0);
    expect(ask?.value).toMatchObject({ repoId: REPO, control });
    ask?.answer(result);
    await nextFrames();
  };
  return { host, draw, answer };
}

const nextFrames = () =>
  new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

const stopOf = (id: string) =>
  mounted?.host.querySelector<HTMLElement>(`[data-batches-stop="${id}:${REPO}"]`) ?? null;

/** The roving stop the keyboard is on, such as `pause`, or null outside the panel. */
const focused = () =>
  document.activeElement
    ?.closest("[data-batches-stop]")
    ?.getAttribute("data-batches-stop")
    ?.replace(`:${REPO}`, "") ?? null;

async function press(id: string) {
  const target = stopOf(id);
  if (!target) throw new Error(`the panel draws no ${id}`);
  target.focus();
  expect(focused()).toBe(id);
  await userEvent.keyboard("{Enter}");
}

test("Resume hands the keyboard to Pause when a value still paused draws after its answer", async () => {
  const { draw, answer } = mount();
  await draw(checking(ago(2), ago(5)));
  await press("resume");
  await answer("resume", { ok: true });
  await draw(checking(ago(1), ago(5)));
  await draw(checking(NOW, null));
  await expect.poll(focused).toBe("pause");
});

test("Resume hands the keyboard to Pause when a value still paused draws before its answer", async () => {
  const { draw, answer } = mount();
  await draw(checking(ago(2), ago(5)));
  await press("resume");
  await draw(checking(ago(1), ago(5)));
  await answer("resume", { ok: true });
  await draw(checking(NOW, null));
  await expect.poll(focused).toBe("pause");
});

test("Pause hands the keyboard to Resume when a value not yet paused draws first", async () => {
  const { draw, answer } = mount();
  await draw(checking(ago(2), null));
  await press("pause");
  await answer("pause", { ok: true });
  await draw(checking(ago(1), null));
  await draw(checking(NOW, NOW));
  await expect.poll(focused).toBe("resume");
});

test("Stop hands the keyboard to the line its changes went back to when the batch still draws first", async () => {
  const { draw, answer } = mount();
  await draw(checking(ago(2), null));
  await press("stop");
  await expect.poll(focused).toBe("confirm");
  await userEvent.keyboard("{Enter}");
  await answer("stop", { ok: true });
  await draw(checking(ago(1), null));
  await draw(stopped(NOW));
  await expect.poll(focused).toBe("line");
});

test("Start now hands the keyboard to the batch it formed when the line still draws first", async () => {
  const { draw, answer } = mount();
  await draw(stopped(NOW));
  await press("start-now");
  await answer("start-now", { ok: true });
  await draw({ ...stopped(NOW), nextBatchAt: ago(-60) });
  await draw(formed(NOW));
  await expect.poll(focused).toBe("open");
});

test("a refused Resume keeps the keyboard on Resume and says why", async () => {
  const { host, draw, answer } = mount();
  await draw(checking(ago(2), ago(5)));
  await press("resume");
  await answer("resume", { ok: false, text: "Only your own click or key press changes this." });
  await expect.poll(focused).toBe("resume");
  expect(host.querySelector("[data-batches-refused]")?.textContent).toBe(
    "Only your own click or key press changes this.",
  );
});

test("a person who moves the keyboard while Resume's result is on its way keeps it there", async () => {
  const { draw, answer } = mount();
  await draw(checking(ago(2), ago(5)));
  await press("resume");
  await answer("resume", { ok: true });
  await draw(checking(ago(1), ago(5)));
  // The keyboard waits on Resume until its result draws; the person moves it to the first row.
  await expect.poll(focused).toBe("resume");
  await userEvent.keyboard("{Home}");
  await expect.poll(focused).toBe("open");
  await draw(checking(NOW, null));
  await nextFrames();
  expect(focused()).toBe("open");
});

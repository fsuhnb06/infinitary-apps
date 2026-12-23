import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, realpathSync } from "node:fs";
import { request } from "node:https";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { captainTurn, renderWake } from "../../src/core/orchestrator/wakes";
import { parsePairingLink } from "../../src/shared/devices";
import { scratchDir } from "../helpers/scratchDirs";
import { waitForFirstmateIdle } from "./crew";
import { launchApp } from "./launch";
import { measured, PERF_TAG } from "./perf";
import { promptInput } from "./prompt";
import { served } from "./providerRequest";

// docs/outside-reads.md, "The proof": with every read outside the app's own
// folders held forever, the engine keeps answering. The hold is a named pipe
// with no writer that each helper opens before it reads, so a helper stays in
// the kernel exactly where macOS leaves a read it has asked the person about.
// Each order is killed 3 seconds in and answers; none may stall the engine.
// It drives project search (a scripted first mate turn), project setup and
// the projects folder through the window, asserts each answer says the folder
// did not answer, and holds every answer of the engine's own to ANSWER_LIMIT_MS.
// The files command is reached only by a crewmate's shell or a computer that
// runs work, so its held read is shown in
// src/core/outsideReads/outsideReadProcess.integration.test.ts.
const RUN_MS = Number(process.env.INFINITARY_FREEZE_PROOF_MS ?? 20_000);
const PROBE_EVERY_MS = 200;
const ANSWER_LIMIT_MS = 1_000;
// Two reads of 3 seconds each, plus the engine's own work.
const ORDER_LIMIT_MS = 15_000;
const evidence = process.env.INFINITARY_TASK_EVIDENCE;

test.setTimeout(RUN_MS + 120_000);

/**
 * How long the device port takes to answer an HTTPS request, or undefined when
 * it does not: a TLS handshake and a status come from the engine's own code, so
 * a frozen engine does not give one, which a bare accepted connection would.
 */
function answerFrom(port: number): Promise<number | undefined> {
  return new Promise((resolve) => {
    const started = Date.now();
    const asked = request(
      { host: "127.0.0.1", port, path: "/", rejectUnauthorized: false, timeout: 10_000 },
      (response) => {
        response.resume();
        resolve(Date.now() - started);
      },
    );
    asked.once("timeout", () => asked.destroy());
    asked.once("error", () => resolve(undefined));
    asked.end();
  });
}

/**
 * The pids of this app's node utility processes (the folder-read helpers and
 * any other the app keeps), found by the throwaway data folder only it was
 * given.
 */
function utilityPids(userDataDir: string): number[] {
  const rows = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" }).split("\n");
  return rows
    .filter((row) => row.includes("NodeService") && row.includes(userDataDir))
    .map((row) => Number.parseInt(row.trim(), 10));
}

test("the engine keeps answering while every outside read is held", { tag: PERF_TAG }, async () => {
  const dir = scratchDir("infinitary-freeze-");
  const pipe = join(dir, "hold");
  execFileSync("mkfifo", [pipe]);
  const launched = await launchApp({
    withMockProvider: true,
    env: { INFINITARY_OUTSIDE_READ_HOLD: pipe },
  });
  try {
    const { page, connectionPort, homeDir, userDataDir } = launched;
    const home = realpathSync(homeDir);
    mkdirSync(join(home, "projects", "alpha"), { recursive: true });
    mkdirSync(join(home, "shelf", "beta"), { recursive: true });
    // The device port listens only while a link to pair is open (docs/devices.md).
    const invite = await page.evaluate(() => window.infinitary.devices.invite({ kind: "mac" }));
    expect(parsePairingLink(invite.link).at).toBe(`127.0.0.1:${connectionPort}`);

    // What the app keeps running with nothing read; a helper is any other.
    const baseline = new Set(utilityPids(userDataDir));
    const helperPids = () => utilityPids(userDataDir).filter((pid) => !baseline.has(pid));
    const answers: { at: number; ms: number }[] = [];
    const seen = new Set<number>();
    let peak = 0;
    let stop = false;
    const started = Date.now();
    const probing = (async () => {
      while (!stop) {
        const [port, ipc] = await Promise.all([
          answerFrom(connectionPort),
          (async () => {
            const at = Date.now();
            await page.evaluate(() => window.infinitary.app.healthcheck());
            return Date.now() - at;
          })(),
        ]);
        answers.push({
          at: Date.now() - started,
          ms: Math.max(port ?? Number.POSITIVE_INFINITY, ipc),
        });
        const pids = helperPids();
        for (const pid of pids) seen.add(pid);
        peak = Math.max(peak, pids.length);
        await new Promise((resolve) => setTimeout(resolve, PROBE_EVERY_MS));
      }
    })();

    const refusals: string[] = [];
    const silent = async (call: Promise<unknown>): Promise<void> => {
      const said = await call.then(
        () => "answered",
        (error: Error) => error.message,
      );
      refusals.push(said);
    };
    const searches: string[] = [];
    const orders = [
      () =>
        silent(
          page.evaluate(
            (p) => window.infinitary.repos.setup({ kind: "adopt", path: p }),
            join(home, "shelf", "beta"),
          ),
        ),
      () =>
        silent(
          page.evaluate(
            (p) => window.infinitary.repos.setup({ kind: "adopt", path: p }),
            join(home, "shelf", "missing"),
          ),
        ),
      () =>
        silent(
          page.evaluate(
            (p) => window.infinitary.repos.offerFolder(p),
            join(home, "projects", "alpha"),
          ),
        ),
      () => silent(page.evaluate((p) => window.infinitary.repos.setFolder(p), join(home, "shelf"))),
      async () => {
        searches.push(await locateByFirstmate(launched, `find alpha ${searches.length}`));
      },
    ];
    let driven = 0;
    let slowestOrder = 0;
    while (Date.now() - started < RUN_MS) {
      const at = Date.now();
      // A helper nothing kills leaves its order waiting for good.
      await Promise.race([
        Promise.all(orders.map((order) => order())),
        new Promise((_, reject) =>
          setTimeout(
            () => reject(new Error("an order outlived its helper's 3 second life")),
            ORDER_LIMIT_MS,
          ),
        ),
      ]);
      slowestOrder = Math.max(slowestOrder, Date.now() - at);
      driven += orders.length;
    }
    stop = true;
    await probing;
    // Nothing is left once the last order's helper has been killed.
    await expect.poll(() => helperPids().length, { timeout: 10_000 }).toBe(0);

    const slowest = Math.max(...answers.map((row) => row.ms));
    const report = {
      runMs: RUN_MS,
      probes: answers.length,
      slowestAnswerMs: slowest,
      ordersDriven: driven,
      searchesAnswered: searches.length,
      setupAnswersChecked: refusals.length,
      slowestOrderMs: slowestOrder,
      helpersSeen: seen.size,
      peakHelpersAtOnce: peak,
      helpersLeft: helperPids().length,
    };
    if (evidence) mkdirSync(evidence, { recursive: true });
    if (evidence)
      appendFileSync(join(evidence, "freeze-proof.json"), `${JSON.stringify(report)}\n`);
    console.log(`freeze proof ${JSON.stringify(report)}`);
    expect(answers.length).toBeGreaterThan(RUN_MS / (PROBE_EVERY_MS * 4));
    // Every order was answered in words that say the folder did not answer, not by a crash or silence.
    expect(refusals.filter((said) => !said.includes("did not answer in time"))).toEqual([]);
    expect(refusals.length).toBeGreaterThan(0);
    expect(searches.filter((found) => !found.includes("No answer from"))).toEqual([]);
    expect(searches.length).toBeGreaterThan(0);
    // The limit itself: no probe waited as long as the answer limit.
    expect(answers.filter((row) => row.ms >= ANSWER_LIMIT_MS)).toEqual([]);
    measured(
      "the engine's answer while outside reads are held",
      answers.map((row) => row.ms),
      ANSWER_LIMIT_MS,
    );
    expect(seen.size).toBeGreaterThan(0);
  } finally {
    await launched.close();
  }
});

/** The captain asks the first mate to find a project; it answers with a locate_project call, whose result comes back. */
async function locateByFirstmate(
  launched: Awaited<ReturnType<typeof launchApp>>,
  words: string,
): Promise<string> {
  if (!launched.mockProvider) throw new Error("Asking the first mate needs the mock provider");
  const { page } = launched;
  await waitForFirstmateIdle(page);
  const answer = launched.mockProvider.scriptFirstmateTurn(
    served({ kind: "user", origin: "captain", body: renderWake(captainTurn(words, false)) }),
    [{ name: "locate_project", args: { name: "alpha" } }],
  );
  await send(page, words);
  await expect.poll(answer.outcome, { timeout: 30_000 }).toMatchObject({ state: "closed" });
  const outcome = answer.outcome();
  return "results" in outcome ? outcome.results.join("\n") : "";
}

async function send(page: Page, text: string): Promise<void> {
  const input = promptInput(page);
  await input.click();
  await input.fill(text);
  await input.press("Enter");
}

import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";

// docs/outside-reads.md, "The helper": the app's folder-read helper is a
// utility process, and only the engine's 3 second kill ends a held one, so a
// force quit or crash with a read held must not leave a helper behind. The hold
// is a named pipe with no writer. The app's main process is ended by its own pid,
// never by name, so an installed app of the same name is untouched.

/** The pids of this app's node utility processes, found by the throwaway data folder only it was given. */
function utilityPids(userDataDir: string): number[] {
  const rows = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" }).split("\n");
  return rows
    .filter((row) => row.includes("NodeService") && row.includes(userDataDir))
    .map((row) => Number.parseInt(row.trim(), 10));
}

test("a held folder-read helper ends when the app's main process is killed", async () => {
  const dir = scratchDir("infinitary-helper-orphan-");
  const pipe = join(dir, "hold");
  execFileSync("mkfifo", [pipe]);
  const launched = await launchApp({ env: { INFINITARY_OUTSIDE_READ_HOLD: pipe } });
  let helpers: number[] = [];
  try {
    const { app, page, homeDir, userDataDir } = launched;
    const mainPid = app.process().pid;
    if (!mainPid) throw new Error("The launched app has no process id");
    const home = realpathSync(homeDir);
    mkdirSync(join(home, "shelf", "beta"), { recursive: true });
    const baseline = new Set(utilityPids(userDataDir));
    const found = () => utilityPids(userDataDir).filter((pid) => !baseline.has(pid));

    // The order waits on the pipe; it is never awaited, as the app is about to die.
    void page
      .evaluate(
        (p) => window.infinitary.repos.setup({ kind: "adopt", path: p }),
        join(home, "shelf", "beta"),
      )
      .catch(() => undefined);
    await expect.poll(() => found().length, { timeout: 2_500, intervals: [50] }).toBeGreaterThan(0);
    helpers = found();

    process.kill(mainPid, "SIGKILL");
    // The engine that kills a helper at 3 seconds is gone, so only the helper's own ending can clear it.
    await expect
      .poll(() => helpers.filter((pid) => utilityPids(userDataDir).includes(pid)), {
        timeout: 8_000,
      })
      .toEqual([]);
  } finally {
    for (const pid of helpers) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
    await launched.close();
  }
});

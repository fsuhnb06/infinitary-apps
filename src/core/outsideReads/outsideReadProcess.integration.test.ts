import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { bundleOutsideRead } from "../../../tests/helpers/outsideReadBundle";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { FileReach } from "../files/fileReach";
import type { HostChildSpawner } from "../host";
import {
  configureSettingsPath,
  hostEnv,
  lookAtSettingsPath,
  resetLoginPathForTests,
} from "../hostEnv";
import { mcpIntegration } from "../integrations/providers/mcp/mcpIntegration";
import { crewPiFileTools } from "../pi/crewFileTools";
import { prepareRecipient } from "../secrets/recipient";
import { forkChildProcess } from "../sql/forkChildProcess";
import { findOnPathLater } from "../userBin";
import { locateProject } from "../workspace/projectLocator";
import { guardFor } from "./droppedPlaces";
import { directoryAt } from "./folderCheck";
import { settingsLooks } from "./namedPath";
import { OutsideReader, setOutsideReader } from "./outsideReader";

// The never-read places are a Mac's (docs/outside-reads.md); these tests run on any system.
vi.mock("../platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform")>()),
  hostPlatform: () => "darwin",
}));

/**
 * The real helper process (docs/outside-reads.md): bundled as the app bundles
 * it and forked with plain Node. A named pipe with no writer stands in for
 * the wait macOS puts a read in behind a privacy question - the same kind of
 * wait in the kernel - and only a kill ends it.
 */

vi.setConfig({ testTimeout: 30_000 });

let entry: string;

beforeAll(async () => {
  entry = await bundleOutsideRead();
}, 60_000);

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// A failing test can leave a helper held on a pipe. End it here: left alone it lasts until this
// process goes away, or for good when the self-end is what broke.
const started: number[] = [];
afterEach(() => {
  setOutsideReader(new OutsideReader());
  for (const pid of started.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
});

function tracked(real: HostChildSpawner): HostChildSpawner {
  return {
    spawn: () => {
      const child = real.spawn();
      if (child.pid) started.push(child.pid);
      return child;
    },
  };
}

describe("the helper process an outside read runs in", () => {
  it("finds a project through a real helper, which has exited when it answers", async () => {
    const home = scratchDir("infinitary-outside-real-");
    mkdirSync(join(home, "projects", "meter-scan", ".git"), { recursive: true });
    writeFileSync(
      join(home, "projects", "meter-scan", ".git", "config"),
      '[remote "origin"]\n\turl = git@github.com:octo/meter-scan.git\n',
    );
    mkdirSync(join(home, "Documents", "meter-scan"), { recursive: true });
    symlinkSync(join(home, "Documents"), join(home, "work"));
    const reader = new OutsideReader({ spawner: tracked(forkChildProcess(entry)) });
    const found = await locateProject("meter-scan", { home, managed: [], outside: reader });
    expect([...found]).toEqual([
      {
        path: join(home, "projects", "meter-scan"),
        isGitRepo: true,
        origin: "git@github.com:octo/meter-scan.git",
      },
    ]);
    expect(reader.stats()).toMatchObject({ started: 1, killed: 0, lingering: 0 });
  });

  it("kills a helper held on a named pipe at 3 seconds and finds it gone", async () => {
    const dir = scratchDir("infinitary-outside-hold-");
    const pipe = join(dir, "hold");
    execFileSync("mkfifo", [pipe]);
    expect(existsSync(pipe)).toBe(true);
    const home = join(dir, "home");
    mkdirSync(join(home, "projects"), { recursive: true });
    let pid: number | undefined;
    const spawner = tracked(forkChildProcess(entry));
    const reader = new OutsideReader({
      spawner: {
        spawn: () => {
          // The switch reaches the helper through its environment, as the app's does.
          process.env.INFINITARY_OUTSIDE_READ_HOLD = pipe;
          const child = spawner.spawn();
          delete process.env.INFINITARY_OUTSIDE_READ_HOLD;
          pid = child.pid;
          return child;
        },
      },
    });
    const started = Date.now();
    const run = await reader.read({
      op: "folder",
      path: join(home, "projects"),
      ...guardFor(home),
    });
    const took = Date.now() - started;
    expect(run.outcome).toBe("killed");
    expect(took).toBeGreaterThanOrEqual(2900);
    expect(took).toBeLessThan(5000);
    expect(pid).toBeDefined();
    await vi.waitFor(() => expect(alive(pid as number)).toBe(false), { timeout: 5000 });
    expect(reader.stats()).toMatchObject({ started: 1, killed: 1, lingering: 0 });
  });

  it("keeps the engine's loop turning while project search, a folder check and the files command are all held", async () => {
    const dir = scratchDir("infinitary-outside-held-doors-");
    const pipe = join(dir, "hold");
    execFileSync("mkfifo", [pipe]);
    const home = join(dir, "home");
    mkdirSync(join(home, "projects", "meter-scan"), { recursive: true });
    const real = tracked(forkChildProcess(entry));
    const reader = new OutsideReader({
      spawner: {
        spawn: () => {
          process.env.INFINITARY_OUTSIDE_READ_HOLD = pipe;
          const child = real.spawn();
          delete process.env.INFINITARY_OUTSIDE_READ_HOLD;
          return child;
        },
      },
    });
    const reach = new FileReach({
      home,
      protectedPlaces: [],
      stagingDir: join(dir, "set-aside"),
      outside: reader,
    });
    // The loop's own clock: a main thread held by a read would stop it for as long as the read waits.
    let last = Date.now();
    let slowestGap = 0;
    const ticker = setInterval(() => {
      slowestGap = Math.max(slowestGap, Date.now() - last);
      last = Date.now();
    }, 50);
    try {
      const [found, folder, listing] = await Promise.all([
        locateProject("meter-scan", { home, managed: [], outside: reader }),
        directoryAt(reader, home, join(home, "projects"), "person").catch((error) => error),
        reach.list(join(home, "projects")).catch((error) => error),
      ]);
      expect(found.notes.join("\n")).toContain("No answer from");
      expect(folder).toBeInstanceOf(Error);
      expect((folder as Error).message).toContain("did not answer in time");
      expect((listing as Error).message).toContain("did not answer within 3 seconds");
    } finally {
      clearInterval(ticker);
    }
    expect(slowestGap).toBeLessThan(1000);
    expect(reader.stats().killed).toBe(3);
  });

  // The task's goal: a path a crewmate or a person names outside the app's own
  // folders - to a Pi file tool, on an MCP server's line, or in a Secrets run -
  // is looked at in a helper before the engine's own process looks at it.
  it("keeps the engine's loop turning while a crewmate's Pi file tools, an MCP server's line and a Secrets run are all held", async () => {
    const dir = realpathSync(scratchDir("infinitary-outside-held-named-"));
    const pipe = join(dir, "hold");
    execFileSync("mkfifo", [pipe]);
    const work = join(dir, "work");
    const beside = join(dir, "beside");
    mkdirSync(work, { recursive: true });
    mkdirSync(beside, { recursive: true });
    const program = (path: string, text: string) => writeFileSync(path, text, { mode: 0o755 });
    program(join(work, "tool"), "echo from work\n");
    program(join(work, "runs-beside"), `#!${join(beside, "interpreter")}\n`);
    program(join(beside, "tool"), "echo from beside\n");
    program(join(beside, "interpreter"), "echo interpreting\n");
    program(join(beside, "notes-server"), "#!/bin/sh\nexit 0\n");
    writeFileSync(join(beside, "note.txt"), "from beside\n");
    const real = tracked(forkChildProcess(entry));
    const reader = new OutsideReader({
      spawner: {
        spawn: () => {
          process.env.INFINITARY_OUTSIDE_READ_HOLD = pipe;
          const child = real.spawn();
          delete process.env.INFINITARY_OUTSIDE_READ_HOLD;
          return child;
        },
      },
    });
    // Secrets and the MCP binding reach the reader the engine names, as the app's do.
    setOutsideReader(reader);
    const tools = new Map(crewPiFileTools(work, reader).map((tool) => [tool.name, tool]));
    const tool = (name: string, params: Record<string, unknown>) => {
      const found = tools.get(name);
      if (!found) throw new Error(`no ${name} tool`);
      return found
        .execute("call-1", params, undefined, undefined, undefined as never)
        .catch((error: Error) => error);
    };
    const servers = mcpIntegration({
      root: join(dir, "mcp"),
      env: () => hostEnv(),
      belowUi: (file, args) => ({ file, args: [...args] }),
      cwd: () => work,
      version: "0.0.0-test",
      changed: () => {},
    });
    const { add } = servers;
    if (!add) throw new Error("the MCP binding adds no server");
    const server = (name: string, runs: string) =>
      add({ name, runs }).catch((error: Error) => error);
    const place = { root: work, project: "demo" };
    const run = (argv: string[], cwd = work) =>
      prepareRecipient({ argv, cwd, env: {}, place }, join(dir, "runs", argv.join("-")), "").catch(
        (error: Error) => error,
      );
    // The loop's own clock: a main thread held by a read would stop it for as long as the read waits.
    let last = Date.now();
    let slowestGap = 0;
    const ticker = setInterval(() => {
      slowestGap = Math.max(slowestGap, Date.now() - last);
      last = Date.now();
    }, 50);
    let answers: unknown[];
    try {
      answers = await Promise.all([
        tool("read", { path: join(beside, "note.txt") }),
        tool("edit", { path: join(beside, "note.txt"), edits: [{ oldText: "a", newText: "b" }] }),
        tool("write", { path: join(beside, "new.txt"), content: "written\n" }),
        tool("grep", { pattern: "beside", path: beside }),
        tool("find", { pattern: "*.txt", path: beside }),
        tool("ls", { path: beside }),
        server("Named", `${join(beside, "notes-server")} --stdio`),
        server("Searched", `PATH=${beside} notes-server --stdio`),
        run(["./tool"], beside),
        run([join(beside, "tool")]),
        run(["./tool", join(beside, "note.txt")]),
        run(["./runs-beside"]),
      ]);
    } finally {
      clearInterval(ticker);
    }
    const [read, edit, write, grep, find, ls, named, searched, ...secrets] = answers;
    const words = (answer: unknown) =>
      answer instanceof Error ? answer.message : JSON.stringify(answer);
    for (const answer of [read, edit, write, grep, find, ls, secrets[2]])
      expect(words(answer)).toContain("did not answer within 3 seconds");
    // A server's line is the person's, so its refusal is worded for them.
    const silent = m.integrationsMcpProgramNoAnswer({ path: join(beside, "notes-server") });
    expect([words(named), words(searched)]).toEqual([silent, silent]);
    expect([secrets[0], secrets[1], secrets[3]]).toEqual([
      { refused: "folder", unread: "silent" },
      { refused: "program", unread: "silent" },
      { refused: "interpreter" },
    ]);
    expect(existsSync(join(beside, "new.txt"))).toBe(false);
    expect(slowestGap).toBeLessThan(1000);
    expect(reader.stats()).toMatchObject({ started: 12, killed: 12 });
    await vi.waitFor(() => expect(reader.stats().lingering).toBe(0), { timeout: 5000 });
  });

  // A run's settings file names the folders (docs/run.md): a start that can wait
  // finds a program in a later one though the helper looking at an earlier one is held.
  it("finds a program in a later settings folder after the helper held on the earlier one is killed", async () => {
    const dir = realpathSync(scratchDir("infinitary-outside-held-program-"));
    const pipe = join(dir, "hold");
    execFileSync("mkfifo", [pipe]);
    const [first, second] = [join(dir, "first"), join(dir, "second")];
    for (const folder of [first, second]) mkdirSync(folder);
    writeFileSync(join(first, "infinitary-held-tool"), "#!/bin/sh\n", { mode: 0o755 });
    let holdNext = false;
    const real = tracked(forkChildProcess(entry));
    const reader = new OutsideReader({
      spawner: {
        spawn: () => {
          if (holdNext) process.env.INFINITARY_OUTSIDE_READ_HOLD = pipe;
          holdNext = false;
          const child = real.spawn();
          delete process.env.INFINITARY_OUTSIDE_READ_HOLD;
          return child;
        },
      },
    });
    vi.stubEnv("PATH", "/usr/bin");
    try {
      configureSettingsPath([first, second]);
      await lookAtSettingsPath(settingsLooks(reader));
      // Installed after the folders' looks, so only a look after the held one can find it.
      writeFileSync(join(second, "infinitary-held-tool"), "#!/bin/sh\n", { mode: 0o755 });
      holdNext = true;
      expect(await findOnPathLater("infinitary-held-tool", hostEnv())).toBe(
        join(second, "infinitary-held-tool"),
      );
      expect(reader.stats().killed).toBe(1);
    } finally {
      vi.unstubAllEnvs();
      resetLoginPathForTests();
    }
  });

  it("exits when the process that started it is gone, though its read is still held", async () => {
    const dir = scratchDir("infinitary-outside-orphan-");
    const pipe = join(dir, "hold");
    execFileSync("mkfifo", [pipe]);
    const home = join(dir, "home");
    mkdirSync(join(home, "projects"), { recursive: true });
    const parentScript = join(dir, "parent.mjs");
    writeFileSync(
      parentScript,
      [
        'import { fork } from "node:child_process";',
        "const [entryPath, hold, order] = process.argv.slice(2);",
        'const child = fork(entryPath, [], { execArgv: [], env: { ...process.env, INFINITARY_OUTSIDE_READ_HOLD: hold }, stdio: ["ignore", "inherit", "inherit", "ipc"] });',
        'child.send({ type: "read", order: JSON.parse(order) });',
        'console.log("helper " + child.pid);',
        "setInterval(() => {}, 1000);",
      ].join("\n"),
    );
    const order = { op: "folder", path: join(home, "projects"), ...guardFor(home) };
    const parent = spawn(process.execPath, [parentScript, entry, pipe, JSON.stringify(order)], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    let helper: number | undefined;
    try {
      helper = await new Promise<number>((resolve, reject) => {
        parent.once("error", reject);
        parent.stdout.on("data", (chunk) => {
          const found = /helper (\d+)/.exec(String(chunk));
          if (found) resolve(Number(found[1]));
        });
      });
      started.push(helper);
      // Long enough for the helper to be waiting on the pipe, not before its read.
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(alive(helper)).toBe(true);
      parent.kill("SIGKILL");
      await vi.waitFor(() => expect(alive(helper as number)).toBe(false), { timeout: 5000 });
    } finally {
      parent.kill("SIGKILL");
    }
  });
});

import {
  chmodSync,
  copyFileSync,
  existsSync,
  promises as fsPromises,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, delimiter, dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { antigravityAppFound, resolveAgyExecutable } from "../antigravity/agyExecutable";
import { readUsageReport } from "../antigravity/antigravityUsage";
import {
  checkClaudeClient,
  knownClaudeHomes,
  primeClaudeExecutable,
  resetClaudeClientCache,
  resolveClaudeExecutable,
} from "../claude/claudeCli";
import { claudeFenceRefusal } from "../claude/claudeFence";
import { folderToRestore } from "../claude/claudeShellFolder";
import { startHomeFiles } from "../files/homeFiles";
import type { HostChildSpawner } from "../host";
import {
  configureSettingsPath,
  hostEnv,
  lookAtSettingsPath,
  resetLoginPathForTests,
} from "../hostEnv";
import { lineProgram } from "../integrations/providers/mcp/mcpNamedProgram";
import { captureFile, checkFile } from "../knowledge/sources";
import { appPathsFor } from "../paths";
import { PanelKeptFiles } from "../personal/panelKeptFiles";
import { readCardBodyFile } from "../pi/cardBodyFile";
import { containedFile } from "../pi/cardImages";
import { CustomApiFileSource } from "../pi/customApiFileSource";
import { fetchPluginSource } from "../plugins/pluginSource";
import { bindSource } from "../secrets/bringSource";
import { outsideWorkingCopy } from "../session/fencedReads";
import { openInMemoryDatabase } from "../storage/db";
import { keepHandoverFiles } from "../tasks/handoverFiles";
import { runStop } from "../tasks/leftoverPrograms";
import {
  findOnPath,
  findOnPathLater,
  foldersListed,
  onSearchPath,
  settingsFolderNames,
} from "../userBin";
import { projectPageFile } from "../workspace/projectPage";
import { ProjectSetups } from "../workspace/projectSetups";
import { RepoRegistry } from "../workspace/repoRegistry";
import {
  NamedPathRefusal,
  namedPath,
  namedPathWithin,
  plainWithin,
  settingsLooks,
} from "./namedPath";
import { type OutsideIo, realIo } from "./outsideOps";
import { OutsideReader, setOutsideReader } from "./outsideReader";

// The never-read places are a Mac's (docs/outside-reads.md); these tests run on any system.
vi.mock("../platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform")>()),
  hostPlatform: () => "darwin",
}));
// The engine's own looks are counted, so a test can say the engine never looked at a path.
// Only these two are wrapped: spying on the whole module leaves its file streams never opening.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const counted = {
    statSync: vi.fn(actual.statSync),
    readdirSync: vi.fn(actual.readdirSync),
  };
  return { ...actual, ...counted, default: { ...actual, ...counted } };
});

/** The paths under `folder` the engine itself handed `read`. */
function engineLooksUnder(read: typeof statSync | typeof readdirSync, folder: string): string[] {
  return vi
    .mocked(read)
    .mock.calls.map(([path]) => String(path))
    .filter((path) => path === folder || path.startsWith(`${folder}/`));
}

/** Whether this computer's scratch disk compares names without case, as a Mac's usually does. */
function scratchDiskFoldsCase(): boolean {
  const probe = scratchDir("infinitary-named-case-");
  writeFileSync(join(probe, "a"), "");
  return existsSync(join(probe, "A"));
}

/**
 * Every place the engine reads a path a crewmate, the first mate or a person
 * named looks at it in a helper first, or without following a link when it is
 * under a folder of the app's own (docs/outside-reads.md, "The doors"). Each
 * test names a path through a link into the person's Downloads folder, which
 * holds a readable file: a site that read it would answer with that file, so
 * a refusal is the guard. The same site on a plain path is its control.
 */

function world() {
  const home = realpathSync(scratchDir("infinitary-named-home-"));
  vi.stubEnv("HOME", home);
  mkdirSync(join(home, "Downloads"), { recursive: true });
  writeFileSync(join(home, "Downloads", "note.txt"), "from Downloads\n");
  const work = join(home, "work");
  mkdirSync(join(work, "plain"), { recursive: true });
  writeFileSync(join(work, "plain", "note.txt"), "from work\n");
  symlinkSync(join(home, "Downloads"), join(work, "inbox"));
  return { home, work, inbox: join(work, "inbox"), downloads: join(home, "Downloads") };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("namedPath", () => {
  it("never asks the file system about a dropped place, nor about a link into one", async () => {
    const { home, work } = world();
    const paths: string[] = [];
    const real = realIo;
    const io: OutsideIo = {
      ...real,
      lstat: ((path: never, ...rest: never[]) => {
        paths.push(String(path));
        return (real.lstat as (...all: unknown[]) => unknown)(path, ...rest);
      }) as OutsideIo["lstat"],
    };
    const reader = new OutsideReader({ io });
    await expect(namedPath(join(work, "inbox", "note.txt"), reader)).rejects.toThrow(
      NamedPathRefusal,
    );
    expect(paths.filter((path) => path.startsWith(join(home, "Downloads")))).toEqual([]);
    expect(await namedPath(join(work, "plain", "note.txt"), reader)).toEqual({
      real: join(work, "plain", "note.txt"),
      type: "file",
      linked: false,
    });
    expect(await namedPath(join(work, "plain", "gone.txt"), reader)).toBeUndefined();
  });
});

const cannotStart: HostChildSpawner = {
  spawn: () => {
    throw new Error("no helper process here");
  },
};

describe("the home's files command", () => {
  afterEach(() => setOutsideReader(new OutsideReader()));

  /** The home's files command as the engine builds it, listing the home's own folder for a task that runs elsewhere. */
  function filesCommand(home: string, outside?: OutsideReader) {
    return startHomeFiles({
      paths: appPathsFor(join(home, "userdata")),
      home,
      homeName: () => "Test Mac",
      machines: {
        computers: () => ["mini"],
        nameOf: () => "Mini",
        placeOf: () => ({ label: "Mini", where: "on Mini", who: "Mini" }) as never,
        answersFiles: () => true,
      },
      onThisMac: () => false,
      work: { inReach: () => true, ask: async () => ({}) },
      tasks: { get: () => ({ deviceId: "mini" }), note: () => {} },
      ...(outside ? { outside } : {}),
      crew: () => ({
        sessions: {
          deliverHandover: async () => ({ file: "", path: "" }),
          outsideFileRefusal: () => undefined,
        },
      }),
    });
  }

  function countingSpawner() {
    const spawner: HostChildSpawner = {
      spawn: () => {
        count.started += 1;
        throw new Error("no helper process here");
      },
    };
    const count = { started: 0 };
    return { spawner, count };
  }

  it("looks at a path in the reader it is handed", async () => {
    const { home, work } = world();
    const { spawner, count } = countingSpawner();
    await filesCommand(home, new OutsideReader({ spawner }))
      .forTask("task")
      .list(`Test Mac:${join(work, "plain")}`);
    expect(count.started).toBe(1);
  });

  it("looks at a path in the reader the registry was given the helper's process for, when handed none", async () => {
    const { home, work } = world();
    const { spawner, count } = countingSpawner();
    new RepoRegistry(openInMemoryDatabase(), scratchDir("infinitary-fleet-"), {
      outsideReadProcess: spawner,
    });
    await filesCommand(home)
      .forTask("task")
      .list(`Test Mac:${join(work, "plain")}`);
    expect(count.started).toBe(1);
  });
});

describe("the app's reader for a named path", () => {
  afterEach(() => setOutsideReader(new OutsideReader()));

  it("is the registry's reader when it is given the helper's process", async () => {
    const { work } = world();
    new RepoRegistry(openInMemoryDatabase(), scratchDir("infinitary-fleet-"), {
      outsideReadProcess: cannotStart,
    });
    await expect(namedPath(join(work, "plain"))).rejects.toThrow(NamedPathRefusal);
  });
});

describe("a path named to a crewmate's fenced read", () => {
  it("is outside the working copy when a link leaves it for Downloads, and inside on a plain path", async () => {
    const { work } = world();
    expect(await outsideWorkingCopy(work, "inbox/note.txt")).toContain("never reads");
    const beside = realpathSync(scratchDir("infinitary-named-beside-"));
    symlinkSync(beside, join(work, "beside"));
    expect(await outsideWorkingCopy(work, "beside/x.txt")).toContain("outside this task");
    expect(await outsideWorkingCopy(work, "plain/note.txt")).toBeUndefined();
    expect(await outsideWorkingCopy(work, "plain/not-yet.txt")).toBeUndefined();
    expect(
      await claudeFenceRefusal(work, "Read", { file_path: join(work, "inbox", "note.txt") }),
    ).toContain("never reads");
  });

  it("starts no helper for a path inside the working copy, and refuses a link when none can start", async () => {
    const { work } = world();
    const reader = new OutsideReader({ spawner: cannotStart });
    expect(await outsideWorkingCopy(work, "plain/note.txt", reader)).toBeUndefined();
    expect(await outsideWorkingCopy(work, "plain/deeper/not-yet.txt", reader)).toBeUndefined();
    expect(reader.stats().started).toBe(0);
    const beside = realpathSync(scratchDir("infinitary-named-beside-"));
    symlinkSync(beside, join(work, "beside"));
    // A link a failed helper cannot judge is refused, never passed by its text.
    expect(await outsideWorkingCopy(work, "beside/x.txt", reader)).toContain(
      "could not be looked at",
    );
  });
});

// A task that works in place in the home folder starts there, so the folder of
// the app's own a walk judges can sit above Downloads.
describe("a path under a folder of the app's own that holds a never-read place", () => {
  it("is refused by its text, never walked in the engine", async () => {
    const { home } = world();
    const reader = new OutsideReader({ spawner: cannotStart });
    const note = join(home, "Downloads", "note.txt");
    expect(await plainWithin(home, note)).toBe(false);
    await expect(namedPathWithin(home, note, reader)).rejects.toThrow("never reads");
    expect(await outsideWorkingCopy(home, "Downloads/note.txt", reader)).toContain("never reads");
    expect(reader.stats().started).toBe(0);
    expect(await plainWithin(home, join(home, "work", "plain", "note.txt"))).toBe(true);
  });
});

describe("a page a card names for a task with no working copy", () => {
  it("is not looked for in the engine's own folder", () => {
    const { work } = world();
    writeFileSync(join(work, "plain", "index.html"), "<p>from the engine's folder</p>\n");
    vi.spyOn(process, "cwd").mockReturnValue(join(work, "plain"));
    expect(projectPageFile("", "index.html", "your working copy")).toEqual({
      refusal: "Your working copy is not on this computer.",
    });
  });
});

describe("a recorded shell folder", () => {
  it("is not restored through a link into Downloads, which is never looked at, and is through a plain folder", async () => {
    const { home, work } = world();
    const paths: string[] = [];
    const real = realIo;
    const reader = new OutsideReader({
      io: {
        ...real,
        lstat: ((path: never, ...rest: never[]) => {
          paths.push(String(path));
          return (real.lstat as (...all: unknown[]) => unknown)(path, ...rest);
        }) as OutsideIo["lstat"],
      },
    });
    expect(await folderToRestore(join(work, "inbox"), work, reader)).toBeUndefined();
    expect(paths.filter((path) => path.startsWith(join(home, "Downloads")))).toEqual([]);
    expect(await folderToRestore(join(work, "plain"), work, reader)).toBe(join(work, "plain"));
  });
});

describe("a file a crewmate hands on", () => {
  it("is refused in Downloads and kept from a plain folder", async () => {
    const { work, downloads } = world();
    const keep = scratchDir("infinitary-named-kept-");
    await expect(keepHandoverFiles([join(downloads, "note.txt")], keep)).rejects.toThrow(
      "never reads",
    );
    await expect(keepHandoverFiles([join(work, "inbox", "note.txt")], keep)).rejects.toThrow(
      "never reads",
    );
    expect(await keepHandoverFiles([join(work, "plain", "note.txt")], keep)).toHaveLength(1);
  });
});

describe("a stop's registered folder", () => {
  it("runs the stop where the task keeps its own folder, not in Downloads", async () => {
    const { work, downloads } = world();
    const own = realpathSync(scratchDir("infinitary-named-own-"));
    const stop = (cwd: string) => ({
      id: "s1",
      label: "where",
      command: `test "$(pwd -P)" = "${own}"`,
      cwd,
      at: 0,
    });
    expect((await runStop(stop(downloads), own, 5000)).outcome).toBe("ran");
    expect((await runStop(stop(join(work, "inbox")), own, 5000)).outcome).toBe("ran");
    expect((await runStop(stop(join(work, "plain")), own, 5000)).outcome).toBe("failed");
  });
});

describe("a cited working copy path", () => {
  it("is refused when the working copy is in Downloads or the path goes through a link", () => {
    const { work, downloads } = world();
    const origin = {
      kind: "file" as const,
      project: "p",
      path: "inbox/note.txt",
      startLine: 1,
      endLine: 1,
      commit: null,
      dirty: false,
      fileDigest: "x",
    };
    expect(checkFile(origin, work).detail).toContain("is gone");
    // A working copy in a never-read place is not looked at, and is not called gone.
    expect(checkFile({ ...origin, path: "note.txt" }, downloads)).toMatchObject({
      state: "unknown",
      detail: expect.stringContaining("never reads"),
    });
    expect(checkFile({ ...origin, path: "plain/note.txt" }, work).state).toBe("changed");
  });

  it("is not kept from a link, and is kept from a plain path", async () => {
    const { work } = world();
    const gitFacts = async () => ({ commit: null, dirty: false });
    const input = { root: work, project: "p", gitFacts };
    expect(await captureFile({ ...input, path: "inbox/note.txt" })).toEqual({
      refused: "inbox/note.txt goes through a link; cite the file at its own path.",
    });
    expect(await captureFile({ ...input, path: "plain/note.txt" })).toHaveProperty("text");
  });
});

describe("a plugin folder, a card body file and a card picture a person or model names", () => {
  it("are refused through Downloads and read from a plain place", async () => {
    const { work, downloads } = world();
    await expect(
      fetchPluginSource({
        source: "path",
        spec: downloads,
        workDir: scratchDir("infinitary-plug-"),
      }),
    ).rejects.toThrow("never reads");
    // The home folder is no place never read, but Downloads below it is: the copy stops there.
    await expect(
      fetchPluginSource({
        source: "path",
        spec: join(downloads, ".."),
        workDir: scratchDir("infinitary-plug-"),
      }),
    ).rejects.toThrow(`${downloads} is in`);
    // A folder that is itself a link is refused even when it points at a plain folder.
    symlinkSync(join(work, "plain"), join(work, "alias"));
    await expect(
      fetchPluginSource({
        source: "path",
        spec: join(work, "alias"),
        workDir: scratchDir("infinitary-plug-"),
      }),
    ).rejects.toThrow("There is no folder at");
    const copied = await fetchPluginSource({
      source: "path",
      spec: join(work, "plain"),
      workDir: scratchDir("infinitary-plug-"),
    });
    expect(copied.identity).toBe(join(work, "plain"));
    await expect(readCardBodyFile("inbox/note.txt", work)).rejects.toThrow("never reads");
    expect(await readCardBodyFile("plain/note.txt", work)).toBe("from work\n");
    await expect(
      containedFile("inbox/note.txt", { worktree: work }, "Card picture refused"),
    ).rejects.toThrow("never reads");
    expect(await containedFile("plain/note.txt", { worktree: work }, "Card picture refused")).toBe(
      join(work, "plain", "note.txt"),
    );
  });
});

describe("a file a bring names", () => {
  it("is not bound from Downloads, and is from a plain folder", async () => {
    const { work, downloads } = world();
    expect(await bindSource({ file: join(downloads, "note.txt") }, {})).toBe("file");
    expect(await bindSource({ file: join(work, "inbox", "note.txt") }, {})).toBe("file");
    expect(await bindSource({ file: join(work, "plain", "note.txt") }, {})).toMatchObject({
      kind: "file",
    });
  });
});

describe("the chosen connection file", () => {
  const chosen = (path: string) =>
    new CustomApiFileSource({ path: () => path, save: () => {}, apply: () => {} });

  it("is unreadable and not watched in Downloads", async () => {
    const { downloads } = world();
    const refused = chosen(join(downloads, "note.txt"));
    refused.start();
    await vi.waitFor(() => expect(refused.view().failure).toBe("unreadable"));
    refused.close();
  });

  it("is read from a plain folder, where a file that is not a connection list reads as invalid", async () => {
    const { work } = world();
    writeFileSync(join(work, "plain", "models.json"), "{}");
    const plain = chosen(join(work, "plain", "models.json"));
    plain.start();
    await vi.waitFor(() => expect(plain.view().failure).toBe("invalid"));
    plain.close();
  });
});

describe("a panel's kept file and a batch project's folder", () => {
  it("refuses a panel's file reached through a link into Downloads, and keeps the same file on a plain path", async () => {
    const { home, work, downloads } = world();
    copyFileSync("tests/fixtures/pdf/boiler-service-report.pdf", join(downloads, "report.pdf"));
    copyFileSync("tests/fixtures/pdf/boiler-service-report.pdf", join(work, "plain", "report.pdf"));
    const store = new PanelKeptFiles({
      root: join(home, "userdata", "panel-files"),
      protectedPlaces: [join(home, "userdata", "auth")],
    });
    await expect(store.keep("reports", join(work, "inbox", "report.pdf"))).rejects.toThrow(
      /could not be read/,
    );
    expect((await store.keep("reports", join(work, "plain", "report.pdf"))).kind).toBe("pdf");
  });

  it("refuses a batch row whose folder is a link into Downloads, names its row, and still refuses and checks the other rows", async () => {
    const { home, work } = world();
    const checked: string[] = [];
    const setups = new ProjectSetups({
      repos: {
        check: async (spec) => {
          if (spec.kind === "adopt") checked.push(spec.path);
          return { name: "plain", origin: null, host: null, startsGit: true };
        },
        batchesOffered: () => false,
        list: () => [],
      },
      devices: () => [],
      raiseCard: () => {},
      tell: () => {},
      broadcast: () => {},
      home,
    });
    const refused = await setups
      .propose({
        kind: "batch",
        projects: [
          { kind: "adopt", path: join(work, "inbox") },
          { kind: "adopt", path: join(work, "plain") },
          { kind: "adopt", path: join(work, "gone") },
        ],
      })
      .catch((error: Error) => error.message);
    expect(refused).toMatch(/inbox[\s\S]*never reads[\s\S]*gone/);
    expect(checked).toEqual([join(work, "plain")]);
  });
});

describe("a program folder a run's settings file names", () => {
  afterEach(() => {
    vi.useRealTimers();
    resetLoginPathForTests();
    resetClaudeClientCache();
  });

  it("is searched only once a helper looked at it, and never through a link into Downloads", async () => {
    const { work, downloads } = world();
    const program = "infinitary-settings-tool";
    writeFileSync(join(downloads, program), "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(join(work, "plain", program), "#!/bin/sh\n", { mode: 0o755 });
    configureSettingsPath([join(work, "inbox"), join(work, "plain")]);
    expect(findOnPath(program, hostEnv())).toBeUndefined();
    await lookAtSettingsPath(settingsLooks(new OutsideReader()));
    expect(findOnPath(program, hostEnv())).toBe(join(work, "plain", program));
  });

  it.each([
    ["in the same spelling", (folder: string) => folder],
    ["with a trailing separator", (folder: string) => `${folder}/`],
  ])(
    "is not searched through the starter's path %s while it waits for its look, nor once refused",
    async (_, spelled) => {
      const { work, downloads, inbox } = world();
      const program = "infinitary-settings-tool";
      writeFileSync(join(downloads, program), "#!/bin/sh\n", { mode: 0o755 });
      vi.stubEnv("PATH", [spelled(inbox), "/usr/bin"].join(":"));
      configureSettingsPath([inbox, join(work, "plain")]);
      expect(findOnPath(program, hostEnv())).toBeUndefined();
      await lookAtSettingsPath(settingsLooks(new OutsideReader()));
      expect(findOnPath(program, hostEnv())).toBeUndefined();
      expect(hostEnv().PATH?.split(":")).toEqual([join(work, "plain"), "/usr/bin"]);
    },
  );

  // A folder's look judges the folder alone: a program file in it may still be a link into Downloads.
  it("has each program file in a kept folder looked at in a helper, so a link in it into Downloads is found by no search", async () => {
    const { work, downloads } = world();
    const tools = join(work, "tools");
    mkdirSync(tools);
    for (const name of ["infinitary-settings-tool", "claude"]) {
      writeFileSync(join(downloads, name), "#!/bin/sh\n", { mode: 0o755 });
      symlinkSync(join(downloads, name), join(tools, name));
    }
    const plainTool = join(work, "plain", "infinitary-plain-tool");
    writeFileSync(plainTool, "#!/bin/sh\n", { mode: 0o755 });
    vi.stubEnv("PATH", "/usr/bin");
    configureSettingsPath([tools, join(work, "plain")]);
    await lookAtSettingsPath(settingsLooks(new OutsideReader()));
    const env = hostEnv();

    expect(findOnPath("infinitary-settings-tool", env)).toBeUndefined();
    expect(onSearchPath("infinitary-settings-tool", env, "darwin")).toBe(false);
    expect(resolveClaudeExecutable(env, { homes: [] })).toBeUndefined();
    expect(await findOnPathLater("infinitary-settings-tool", env)).toBeUndefined();
    expect(await bindSource({ run: ["infinitary-settings-tool"] }, env)).toBe("program");

    expect(findOnPath("infinitary-plain-tool", env)).toBe(plainTool);
    expect(onSearchPath("infinitary-plain-tool", env, "darwin")).toBe(true);
    expect(await bindSource({ run: ["infinitary-plain-tool"] }, env)).toMatchObject({
      kind: "run",
      program: { path: plainTool },
    });
    // A file put in a kept folder after its look is looked at in a helper too, then found at once.
    const lateTool = join(work, "plain", "infinitary-late-tool");
    writeFileSync(lateTool, "#!/bin/sh\n", { mode: 0o755 });
    expect(await findOnPathLater("infinitary-late-tool", env)).toBe(lateTool);
    expect(findOnPath("infinitary-late-tool", env)).toBe(lateTool);
  });

  it("has a start that can wait find Claude's npm client in its turn on the first search, ahead of a later folder's", async () => {
    const { work } = world();
    const npm = join(work, "npm");
    const npmClient = join(
      npm,
      "node_modules",
      "@anthropic-ai",
      "claude-code",
      "bin",
      "claude.exe",
    );
    mkdirSync(dirname(npmClient), { recursive: true });
    writeFileSync(npmClient, "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(join(work, "plain", "claude"), "#!/bin/sh\n", { mode: 0o755 });
    vi.stubEnv("PATH", "/usr/bin");
    configureSettingsPath([npm, join(work, "plain")]);
    await lookAtSettingsPath(settingsLooks(new OutsideReader()));

    expect(await primeClaudeExecutable(hostEnv(), { homes: [] })).toBe(npmClient);
  });

  it("has a program put in a kept folder after its look found by an Antigravity or MCP start, which waits for a helper", async () => {
    // The clock stands still, so the look and the start share a millisecond, as they can on a fast disk.
    vi.useFakeTimers({ toFake: ["Date"] });
    const { home } = world();
    // Where Antigravity's installer puts agy on a Mac: its first home, ahead of any this computer has.
    const localBin = join(home, ".local", "bin");
    mkdirSync(localBin, { recursive: true });
    vi.stubEnv("PATH", "/usr/bin");
    configureSettingsPath([localBin]);
    await lookAtSettingsPath(settingsLooks(new OutsideReader()));
    const env = hostEnv();
    writeFileSync(join(localBin, "agy"), "#!/bin/sh\n", { mode: 0o755 });
    const server = join(localBin, "infinitary-late-server");
    writeFileSync(server, "#!/bin/sh\n", { mode: 0o755 });

    let found: string | undefined;
    const usage = await readUsageReport({
      env,
      launch: (launchEnv) => {
        found = resolveAgyExecutable(launchEnv);
        return undefined;
      },
    });
    expect(usage).toEqual({ status: "missing" });
    expect(found).toBe(join(localBin, "agy"));
    const line = {
      kind: "program" as const,
      command: "infinitary-late-server",
      args: [],
      env: {},
      keys: {},
      assignmentsEnd: 0,
    };
    expect(await lineProgram(line, env, home)).toBe(server);
  });

  it("has a start take no answer from a look begun before it, while that look is still held on another file", async () => {
    const { work, downloads } = world();
    const tools = join(work, "tools");
    mkdirSync(tools);
    const shared = join(tools, "infinitary-shared-tool");
    const slow = join(tools, "infinitary-slow-tool");
    for (const tool of [shared, slow]) writeFileSync(tool, "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(join(downloads, "infinitary-shared-tool"), "#!/bin/sh\n", { mode: 0o755 });
    vi.stubEnv("PATH", "/usr/bin");
    // Once holding, a read of the slow tool waits, as one behind a macOS question does, until it is let go.
    let holding = false;
    const held: Array<() => void> = [];
    const io: OutsideIo = {
      ...realIo,
      lstat: (async (path: string) => {
        if (holding && path === slow) await new Promise<void>((resolve) => held.push(resolve));
        return realIo.lstat(path);
      }) as OutsideIo["lstat"],
    };
    configureSettingsPath([tools]);
    await lookAtSettingsPath(settingsLooks(new OutsideReader({ io })));
    const env = hostEnv();
    holding = true;
    // Both starts join one look, which answers for the shared tool and then waits on the slow one.
    const earlier = [
      findOnPathLater("infinitary-shared-tool", env),
      findOnPathLater("infinitary-slow-tool", env),
    ];
    let earlierEnded = false;
    void Promise.all(earlier).then(() => {
      earlierEnded = true;
    });
    await vi.waitFor(() => expect(held).toHaveLength(1));
    unlinkSync(shared);
    symlinkSync(join(downloads, "infinitary-shared-tool"), shared);

    expect(await findOnPathLater("infinitary-shared-tool", env)).toBeUndefined();
    expect(earlierEnded).toBe(false);
    for (const release of held.splice(0)) release();
    expect(await Promise.all(earlier)).toEqual([undefined, slow]);
    expect(findOnPath("infinitary-shared-tool", env)).toBeUndefined();
  });

  it("keeps a folder's newer listing when a look begun before it ends after it, so a program taken away meanwhile stays gone", async () => {
    const { work } = world();
    const tools = join(work, "tools");
    mkdirSync(tools);
    const gone = join(tools, "infinitary-gone-tool");
    const slow = join(tools, "infinitary-slow-tool");
    for (const tool of [gone, slow]) writeFileSync(tool, "#!/bin/sh\n", { mode: 0o755 });
    vi.stubEnv("PATH", "/usr/bin");
    // Once holding, the first read of the slow tool waits until it is let go; later reads answer at once.
    let holding = false;
    let heldOnce = false;
    const held: Array<() => void> = [];
    const io: OutsideIo = {
      ...realIo,
      lstat: (async (path: string) => {
        if (holding && path === slow && !heldOnce) {
          heldOnce = true;
          await new Promise<void>((resolve) => held.push(resolve));
        }
        return realIo.lstat(path);
      }) as OutsideIo["lstat"],
    };
    configureSettingsPath([tools]);
    await lookAtSettingsPath(settingsLooks(new OutsideReader({ io })));
    const env = hostEnv();
    holding = true;
    // One look answers that the gone tool runs, lists the folder and then waits on the slow tool.
    const earlier = Promise.all([
      findOnPathLater("infinitary-gone-tool", env),
      foldersListed([tools]),
    ]);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    unlinkSync(gone);
    await foldersListed([tools]);
    for (const release of held.splice(0)) release();
    await earlier;

    expect(findOnPath("infinitary-gone-tool", env)).toBeUndefined();
    expect(settingsFolderNames(tools)).toEqual(["infinitary-slow-tool"]);
  });

  it("has a start that can wait take the first program a look begun for it found, asking about no later folder's file again once that look ends", async () => {
    const { work } = world();
    const program = "infinitary-first-tool";
    const first = join(work, "first");
    const later = [join(work, "second"), join(work, "third")];
    const folders = [first, ...later];
    for (const folder of folders) {
      mkdirSync(folder);
      writeFileSync(join(folder, program), "#!/bin/sh\n", { mode: 0o755 });
    }
    vi.stubEnv("PATH", "/usr/bin");
    // Once holding, a read of the tool in a later folder waits, as one behind a macOS question does, until it is let go.
    let holding = false;
    const held: string[] = [];
    const releases: Array<() => void> = [];
    const io: OutsideIo = {
      ...realIo,
      lstat: (async (path: string) => {
        if (holding && later.some((folder) => path === join(folder, program))) {
          held.push(path);
          await new Promise<void>((resolve) => releases.push(resolve));
        }
        return realIo.lstat(path);
      }) as OutsideIo["lstat"],
    };
    configureSettingsPath(folders);
    await lookAtSettingsPath(settingsLooks(new OutsideReader({ io, killAfterMs: 1_000 })));
    holding = true;

    expect(await findOnPathLater(program, hostEnv())).toBe(join(first, program));
    expect(held).toEqual([join(work, "second", program)]);
    for (const release of releases.splice(0)) release();
  });

  it("has a start that can wait stop at a program in a folder the settings file does not name, checking no folder after it and never waiting on a later named folder's file a look is held on", async () => {
    const { work } = world();
    const program = "infinitary-home-tool";
    const home = join(work, "home-bin");
    const after = join(work, "after-bin");
    const kept = join(work, "kept");
    for (const folder of [home, after, kept]) {
      mkdirSync(folder);
      writeFileSync(join(folder, program), "#!/bin/sh\n", { mode: 0o755 });
    }
    vi.stubEnv("PATH", "/usr/bin");
    // Once holding, a read of the tool in the named folder waits, as one behind a macOS question does, until it is let go.
    let holding = false;
    const held: string[] = [];
    const releases: Array<() => void> = [];
    const io: OutsideIo = {
      ...realIo,
      lstat: (async (path: string) => {
        if (holding && path === join(kept, program)) {
          held.push(path);
          await new Promise<void>((resolve) => releases.push(resolve));
        }
        return realIo.lstat(path);
      }) as OutsideIo["lstat"],
    };
    configureSettingsPath([kept]);
    await lookAtSettingsPath(settingsLooks(new OutsideReader({ io, killAfterMs: 1_000 })));
    holding = true;

    // An install home searched before the search path, as Claude's and Antigravity's locators do.
    const env = { PATH: [home, after, kept].join(delimiter) };
    // A setup file loads userBin.ts before this file's mocks, so its checks off the engine's thread (`isExecutableLater`, which starts with Node's own `access`) are counted by swapping that function for this search alone.
    const checked: string[] = [];
    const realAccess = fsPromises.access;
    fsPromises.access = (async (path, mode) => {
      checked.push(String(path));
      return realAccess(path, mode);
    }) as typeof realAccess;
    syncBuiltinESMExports();
    try {
      expect(await findOnPathLater(program, env)).toBe(join(home, program));
    } finally {
      fsPromises.access = realAccess;
      syncBuiltinESMExports();
    }
    expect(checked).toContain(join(home, program));
    expect(checked.filter((path) => path.startsWith(after))).toEqual([]);
    expect(held).toEqual([]);
    for (const release of releases.splice(0)) release();
  });

  it("has Claude's client looked at again in a helper before its version is read, so one now leading into Downloads is missing, never looked at by the engine", async () => {
    const { work, downloads } = world();
    const tools = join(work, "tools");
    mkdirSync(tools);
    const installed = join(work, "plain", "claude-2.1.300");
    writeFileSync(installed, "#!/bin/sh\n", { mode: 0o755 });
    symlinkSync(installed, join(tools, "claude"));
    writeFileSync(join(downloads, "claude"), "#!/bin/sh\n", { mode: 0o755 });
    vi.stubEnv("PATH", "/usr/bin");
    configureSettingsPath([tools]);
    await lookAtSettingsPath(settingsLooks(new OutsideReader()));
    const read = vi.fn(async () => "2.1.300");
    const options = { homes: [], read, floor: "2.1.0" };
    expect(await checkClaudeClient(hostEnv(), options)).toEqual({
      state: "ready",
      executable: join(tools, "claude"),
      version: "2.1.300",
    });

    // The link now leads somewhere else, as an updater's or a person's move leaves it.
    unlinkSync(join(tools, "claude"));
    symlinkSync(join(downloads, "claude"), join(tools, "claude"));
    expect(await checkClaudeClient(hostEnv(), options)).toEqual({ state: "missing" });
    expect(read).toHaveBeenCalledTimes(1);
    expect(engineLooksUnder(statSync, tools)).toEqual([]);
  });

  it("has an explicit Claude client below a folder it names, or its unpacked copy, found on the first call", async () => {
    const { work } = world();
    const tools = join(work, "tools");
    const nested = join(tools, "claude-code", "bin", "claude");
    const unpacked = join(tools, "app.asar.unpacked", "claude");
    for (const client of [nested, unpacked]) {
      mkdirSync(dirname(client), { recursive: true });
      writeFileSync(client, "#!/bin/sh\n", { mode: 0o755 });
    }
    vi.stubEnv("PATH", "/usr/bin");
    configureSettingsPath([tools]);
    await lookAtSettingsPath(settingsLooks(new OutsideReader()));
    const options = { homes: [], read: async () => "2.1.300", floor: "2.1.0" };

    expect(
      await checkClaudeClient({ ...hostEnv(), INFINITARY_CLAUDE_CLI: nested }, options),
    ).toEqual({ state: "ready", executable: nested, version: "2.1.300" });
    expect(
      await primeClaudeExecutable({
        ...hostEnv(),
        INFINITARY_CLAUDE_CLI: join(tools, "app.asar", "claude"),
      }),
    ).toBe(unpacked);
  });

  it("has a start that can wait find Claude's client in a Node version folder below a folder it names, newest first, listed by a helper alone", async () => {
    const { home } = world();
    const node = join(home, ".nvm", "versions", "node");
    for (const version of ["v18.0.0", "v20.0.0"]) {
      mkdirSync(join(node, version, "bin"), { recursive: true });
      writeFileSync(join(node, version, "bin", "claude"), "#!/bin/sh\n", { mode: 0o755 });
    }
    vi.stubEnv("PATH", "/usr/bin");
    configureSettingsPath([join(home, ".nvm")]);
    await lookAtSettingsPath(settingsLooks(new OutsideReader()));
    const env = hostEnv();
    // This computer's own install may come first in the whole search, which then waits on no later file, so the client is found below in the version folders alone.
    await primeClaudeExecutable(env);
    const versions = [join(node, "v20.0.0", "bin"), join(node, "v18.0.0", "bin")];

    expect(knownClaudeHomes(env).filter((folder) => folder.startsWith(node))).toEqual(versions);
    expect(await primeClaudeExecutable(env, { homes: versions })).toBe(
      join(node, "v20.0.0", "bin", "claude"),
    );
    expect(engineLooksUnder(readdirSync, join(home, ".nvm"))).toEqual([]);
  });

  it("has no Node version folder listed by the engine under a folder it names whose look failed, and lists them elsewhere newest first", async () => {
    const { home, work, downloads } = world();
    const plainHome = join(work, "plain-home");
    const plainNode = join(plainHome, ".nvm", "versions", "node");
    for (const version of ["v18.0.0", "v20.0.0"])
      mkdirSync(join(plainNode, version, "bin"), { recursive: true });
    mkdirSync(join(downloads, "nvm", "versions", "node", "v22.0.0", "bin"), { recursive: true });
    symlinkSync(join(downloads, "nvm"), join(home, ".nvm"));
    configureSettingsPath([join(home, ".nvm")]);
    await lookAtSettingsPath(settingsLooks(new OutsideReader()));

    expect(knownClaudeHomes({ HOME: plainHome }).slice(-2)).toEqual([
      join(plainNode, "v20.0.0", "bin"),
      join(plainNode, "v18.0.0", "bin"),
    ]);
    expect(knownClaudeHomes({ HOME: home }).filter((folder) => folder.includes(".nvm"))).toEqual(
      [],
    );
    expect(engineLooksUnder(readdirSync, join(home, ".nvm"))).toEqual([]);
  });

  it("has no Applications folder listed by the engine for Antigravity under a folder it names, finds the app in one a helper listed, and lists one elsewhere", async () => {
    const { home, work, downloads } = world();
    const plainHome = join(work, "plain-home");
    const keptHome = join(work, "kept-home");
    for (const folder of [plainHome, keptHome, downloads])
      mkdirSync(join(folder, "Applications", "Antigravity.app"), { recursive: true });
    symlinkSync(join(downloads, "Applications"), join(home, "Applications"));
    configureSettingsPath([join(home, "Applications"), join(keptHome, "Applications")]);
    await lookAtSettingsPath(settingsLooks(new OutsideReader()));
    // The search reads the computer's own Applications folder first, which may hold the app.
    const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
    vi.mocked(readdirSync).mockImplementation(((path: string, ...rest: never[]) =>
      path === "/Applications"
        ? []
        : (actual.readdirSync as (...all: unknown[]) => unknown)(
            path,
            ...rest,
          )) as typeof readdirSync);
    try {
      expect(antigravityAppFound({ HOME: plainHome }, { platform: "darwin" })).toBe(true);
      expect(engineLooksUnder(readdirSync, join(plainHome, "Applications"))).toEqual([
        join(plainHome, "Applications"),
      ]);
      expect(antigravityAppFound({ HOME: keptHome }, { platform: "darwin" })).toBe(true);
      expect(engineLooksUnder(readdirSync, join(keptHome, "Applications"))).toEqual([]);
      expect(antigravityAppFound({ HOME: home }, { platform: "darwin" })).toBe(false);
      expect(engineLooksUnder(readdirSync, join(home, "Applications"))).toEqual([]);
    } finally {
      vi.mocked(readdirSync).mockImplementation(actual.readdirSync);
    }
  });

  it("answers for a file by the name a helper walked, never for another file a link and `..` lead to", async () => {
    const { work, downloads } = world();
    const program = "infinitary-dotted-tool";
    const named = join(work, "named");
    mkdirSync(join(work, "beside", "inner"), { recursive: true });
    writeFileSync(join(work, "beside", program), "#!/bin/sh\n", { mode: 0o755 });
    mkdirSync(named);
    symlinkSync(join(work, "beside", "inner"), join(named, "up"));
    writeFileSync(join(downloads, program), "#!/bin/sh\n", { mode: 0o755 });
    symlinkSync(join(downloads, program), join(named, program));
    vi.stubEnv("PATH", "/usr/bin");
    // Through the link this folder is `beside`; its text, which a search joins a name to, is `named`.
    configureSettingsPath([`${named}/up/..`]);
    await lookAtSettingsPath(settingsLooks(new OutsideReader()));
    const env = hostEnv();

    expect(findOnPath(program, env)).toBeUndefined();
    expect(await findOnPathLater(program, env)).toBeUndefined();
  });

  it.skipIf(scratchDiskFoldsCase())(
    "answers for a file by the case a helper walked, on a disk that tells case apart",
    async () => {
      const { work, downloads } = world();
      const tools = join(work, "cased");
      mkdirSync(tools);
      const runs = join(tools, "infinitary-cased-tool");
      writeFileSync(runs, "#!/bin/sh\n", { mode: 0o755 });
      writeFileSync(join(downloads, "Infinitary-Cased-Tool"), "#!/bin/sh\n", { mode: 0o755 });
      symlinkSync(join(downloads, "Infinitary-Cased-Tool"), join(tools, "Infinitary-Cased-Tool"));
      vi.stubEnv("PATH", "/usr/bin");
      configureSettingsPath([tools]);
      await lookAtSettingsPath(settingsLooks(new OutsideReader()));
      const env = hostEnv();

      expect(findOnPath("infinitary-cased-tool", env)).toBe(runs);
      expect(findOnPath("Infinitary-Cased-Tool", env)).toBeUndefined();
    },
  );

  it.skipIf(scratchDiskFoldsCase())(
    "keeps folders whose names differ only in case apart on a disk that tells case apart, the starter's folder too",
    async () => {
      const { work, downloads } = world();
      const upper = join(work, "Tools");
      const lower = join(work, "tools");
      const starter = join(work, "kit");
      const tools = [
        join(upper, "infinitary-upper-tool"),
        join(lower, "infinitary-lower-tool"),
        join(starter, "infinitary-kit-tool"),
      ];
      for (const tool of tools) {
        mkdirSync(dirname(tool));
        writeFileSync(tool, "#!/bin/sh\n", { mode: 0o755 });
      }
      // The file names the starter's folder only in another case, which here is a link into Downloads.
      symlinkSync(downloads, join(work, "Kit"));
      vi.stubEnv("PATH", [starter, "/usr/bin"].join(":"));
      configureSettingsPath([upper, lower, join(work, "Kit")]);
      await lookAtSettingsPath(settingsLooks(new OutsideReader()));
      const env = hostEnv();

      expect(env.PATH?.split(":")).toEqual([upper, lower, starter, "/usr/bin"]);
      for (const tool of tools) expect(findOnPath(basename(tool), env)).toBe(tool);
    },
  );

  it.skipIf(!scratchDiskFoldsCase())(
    "is not searched through the starter's path in another case once refused, on a disk that folds case",
    async () => {
      const { work, downloads, inbox } = world();
      const program = "infinitary-settings-tool";
      writeFileSync(join(downloads, program), "#!/bin/sh\n", { mode: 0o755 });
      vi.stubEnv("PATH", [join(work, "INBOX"), "/usr/bin"].join(":"));
      configureSettingsPath([inbox, join(work, "plain")]);
      expect(findOnPath(program, hostEnv())).toBeUndefined();
      await lookAtSettingsPath(settingsLooks(new OutsideReader()));
      expect(findOnPath(program, hostEnv())).toBeUndefined();
      expect(hostEnv().PATH?.split(":")).toEqual([join(work, "plain"), "/usr/bin"]);
    },
  );

  it.skipIf(!scratchDiskFoldsCase())(
    "keeps a program a helper found by its name after a later listing holds it in another case, on a disk that folds case",
    async () => {
      const { work } = world();
      const tools = join(work, "tools");
      mkdirSync(tools);
      writeFileSync(join(tools, "Infinitary-Fold-Tool"), "#!/bin/sh\n", { mode: 0o755 });
      vi.stubEnv("PATH", "/usr/bin");
      configureSettingsPath([tools]);
      await lookAtSettingsPath(settingsLooks(new OutsideReader()));
      const env = hostEnv();
      const named = join(tools, "infinitary-fold-tool");
      expect(await findOnPathLater("infinitary-fold-tool", env)).toBe(named);

      await foldersListed([tools]);
      expect(settingsFolderNames(tools)).toEqual(["Infinitary-Fold-Tool"]);
      expect(findOnPath("infinitary-fold-tool", env)).toBe(named);
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    "keeps a folder whose listing finds it now leads into Downloads off the path, takes no absence from a listing that failed, and takes it from a folder with nothing there",
    async () => {
      const { work, downloads } = world();
      const moved = join(work, "moved");
      mkdirSync(moved);
      writeFileSync(join(downloads, "infinitary-moved-tool"), "#!/bin/sh\n", { mode: 0o755 });
      const locked = join(work, "locked");
      mkdirSync(locked);
      const lockedTool = join(locked, "infinitary-locked-tool");
      writeFileSync(lockedTool, "#!/bin/sh\n", { mode: 0o755 });
      const missing = join(work, "missing");
      vi.stubEnv("PATH", "/usr/bin");
      const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
      configureSettingsPath([moved, locked, missing]);
      const looks = settingsLooks(new OutsideReader());
      chmodSync(locked, 0o000);
      try {
        await lookAtSettingsPath({
          folder: async (folder) => {
            const found = await looks.folder(folder);
            // Between its look and its listing, the folder becomes a link into Downloads.
            if (folder === moved) {
              renameSync(moved, join(work, "moved-away"));
              symlinkSync(downloads, moved);
            }
            return found;
          },
          programs: looks.programs,
        });
      } finally {
        chmodSync(locked, 0o755);
      }
      const env = hostEnv();
      const said = warned.mock.calls.map(([line]) => String(line));

      expect(env.PATH?.split(":")).toEqual([locked, missing, "/usr/bin"]);
      expect(said.filter((line) => line.startsWith(`[host-env] ${moved} stays off`))).toHaveLength(
        1,
      );
      expect(
        said.filter((line) => line.includes(`programs in ${locked} were not all`)),
      ).toHaveLength(1);
      expect(said.filter((line) => line.includes(missing))).toEqual([]);
      expect(findOnPath("infinitary-locked-tool", env)).toBeUndefined();
      await expect.poll(() => findOnPath("infinitary-locked-tool", env)).toBe(lockedTool);
    },
  );
});

import { chmodSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { access, lstat, readdir, readFile, readlink, stat } from "node:fs/promises";
import { join, win32 } from "node:path";
import { afterEach, describe, expect, it, type Mock, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { FileReach, inspectCardFile } from "../files/fileReach";
import type { HostChildProcess, HostChildSpawner } from "../host";
import { openInMemoryDatabase } from "../storage/db";
import { locateProject, renderLocated } from "../workspace/projectLocator";
import { RepoRegistry } from "../workspace/repoRegistry";
import { guardFor } from "./droppedPlaces";
import { directoryAt } from "./folderCheck";
import { NamedPathRefusal, namedPath } from "./namedPath";
import { type OutsideIo, resolveGuarded } from "./outsideOps";
import type { OutsideChildMessage } from "./outsideProtocol";
import { KILL_AFTER_MS, MAX_LINGERING, OutsideReader } from "./outsideReader";

// The never-read places are a Mac's (docs/outside-reads.md); a test sets the system it runs as.
const system = vi.hoisted(() => ({ platform: "darwin" as NodeJS.Platform }));
vi.mock("../platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform")>()),
  hostPlatform: () => system.platform,
}));

/**
 * Project search, setup and the files command: no dropped place, and no link into one, is ever asked of
 * the file system; a helper that never answers is killed at 3 seconds with
 * what streamed before kept; at most four killed helpers wait to exit.
 */

/** The real file system calls, each path recorded. */
function recordingIo(): { io: OutsideIo; paths: string[]; accessed: string[] } {
  const paths: string[] = [];
  const accessed: string[] = [];
  const record = <T extends (path: never, ...rest: never[]) => unknown>(
    call: T,
    also?: string[],
  ): T =>
    ((...args: unknown[]) => {
      paths.push(String(args[0]));
      also?.push(String(args[0]));
      return (call as unknown as (...all: unknown[]) => unknown)(...args);
    }) as unknown as T;
  return {
    paths,
    accessed,
    io: {
      access: record(access, accessed),
      lstat: record(lstat),
      stat: record(stat),
      readdir: record(readdir),
      readFile: record(readFile),
      readlink: record(readlink),
    },
  };
}

function homeWithDroppedPlaces(): string {
  const home = scratchDir("infinitary-outside-home-");
  for (const parts of [
    ["projects", "meter-scan"],
    ["code", "meter-scan-tools"],
    ["Documents", "meter-scan"],
    ["Desktop", "meter-scan"],
    ["Downloads", "meter-scan"],
    ["Library", "Mobile Documents", "meter-scan"],
    ["Library", "CloudStorage", "meter-scan"],
  ])
    mkdirSync(join(home, ...parts), { recursive: true });
  writeFileSync(join(home, "Documents", "meter-scan", "notes.txt"), "private");
  mkdirSync(join(home, "projects", "meter-scan", ".git"));
  // A project parent that is a link into a dropped place, and one that is not.
  symlinkSync(join(home, "Documents"), join(home, "work"));
  symlinkSync(join(home, "Library", "CloudStorage"), join(home, "dev"));
  symlinkSync(join(home, "projects"), join(home, "src"));
  return home;
}

/** The five places the app never reads, typed out here and not taken from the code that guards them. */
const NEVER_READ = [
  ["Documents"],
  ["Desktop"],
  ["Downloads"],
  ["Library", "Mobile Documents"],
  ["Library", "CloudStorage"],
];

/** The recorded paths that are, or lie inside, a never-read place (or /Volumes, which search drops too). */
function readsOfNeverRead(home: string, paths: readonly string[], volumes = false): string[] {
  const roots = [home, realpathSync(home)].flatMap((at) =>
    NEVER_READ.map((parts) => join(at, ...parts).toLowerCase()),
  );
  if (volumes) roots.push("/volumes");
  return paths.filter((path) =>
    roots.some((root) => path.toLowerCase() === root || path.toLowerCase().startsWith(`${root}/`)),
  );
}

describe("a search that never reads a dropped place", () => {
  it("asks the file system for no dropped place, and none through a link, and still finds the rest", async () => {
    const home = homeWithDroppedPlaces();
    const { io, paths } = recordingIo();
    const found = await locateProject("meter-scan", {
      home,
      managed: [],
      outside: new OutsideReader({ io }),
    });
    expect(readsOfNeverRead(home, paths, true)).toEqual([]);
    // Reads of what is allowed did happen, so the empty list above is not a search that read nothing.
    expect(paths).toContain(join(realpathSync(home), "projects"));
    expect(found.map((result) => result.path)).toEqual([
      join(home, "projects", "meter-scan"),
      join(home, "src", "meter-scan"),
      join(home, "code", "meter-scan-tools"),
    ]);
    // The two roots that led into a never-read place and the home's own never-read folders are named, with the way on: move the project.
    const notes = found.notes.join("\n");
    for (const never of [
      join(home, "work"),
      join(home, "dev"),
      join(home, "Documents"),
      join(home, "Desktop"),
      join(home, "Downloads"),
    ])
      expect(notes).toContain(never);
    expect(notes).toContain("ask the captain to move it to another folder");
    expect(notes).not.toContain("Choose folder");
  });

  it("refuses a proposed folder in a dropped place without starting a helper or reading", async () => {
    const home = homeWithDroppedPlaces();
    const { io, paths } = recordingIo();
    const spawned = vi.fn();
    const reader = new OutsideReader({ io, spawner: { spawn: spawned } });
    for (const where of [
      join(home, "Documents", "meter-scan"),
      join(home, "Desktop"),
      join(home, "Library", "Mobile Documents"),
    ])
      await expect(directoryAt(reader, home, where, "firstmate")).rejects.toThrow(
        "Ask the captain to move the project to another folder",
      );
    expect(spawned).not.toHaveBeenCalled();
    expect(paths).toEqual([]);
  });

  it("refuses a listing in Downloads and a link into it, with no read of it", async () => {
    const home = homeWithDroppedPlaces();
    mkdirSync(join(home, "shelf"));
    symlinkSync(join(home, "Downloads"), join(home, "shelf", "inbox"));
    const { io, paths } = recordingIo();
    const reach = new FileReach({
      home,
      protectedPlaces: [],
      stagingDir: join(scratchDir("infinitary-outside-staging-"), "set-aside"),
      outside: new OutsideReader({ io }),
    });
    await expect(reach.list(join(home, "Downloads"))).rejects.toThrow(
      "which Infinitary never reads",
    );
    await expect(reach.list(join(home, "shelf", "inbox"))).rejects.toThrow(
      "which Infinitary never reads",
    );
    expect(readsOfNeverRead(home, paths)).toEqual([]);
    // A folder that holds dropped places lists them as protected, never looked at.
    const listing = await reach.list(home);
    expect(listing.entries.find((entry) => entry.name === "Documents")).toEqual({
      name: "Documents",
      kind: "protected",
    });
    expect(readsOfNeverRead(home, paths)).toEqual([]);
  });
});

describe("a project's folder move and a managed project in a never-read place", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("reads the chosen folder only through the reader, never a link into Downloads, and refuses an unread one", async () => {
    vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
    vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
    const home = homeWithDroppedPlaces();
    mkdirSync(join(home, "shelf", "next"), { recursive: true });
    symlinkSync(join(home, "Downloads"), join(home, "shelf", "inbox"));
    const { io, paths } = recordingIo();
    const registry = new RepoRegistry(openInMemoryDatabase(), scratchDir("infinitary-fleet-"), {
      home,
      outside: new OutsideReader({ io }),
    });
    const { repo } = await registry.setup({ kind: "init", name: "observatory" });
    await expect(
      registry.checkDetails(repo.id, { path: join(home, "shelf", "inbox") }),
    ).rejects.toThrow("Infinitary never reads");
    expect(readsOfNeverRead(home, paths)).toEqual([]);
    // A move starts from a folder already gone, as the registry requires.
    rmSync(repo.path, { recursive: true, force: true });
    // Nothing the reader has not answered for is read by the move itself.
    expect(() => registry.configure(repo.id, { path: join(home, "shelf", "next") })).toThrow(
      "Choose an existing project folder",
    );
    await registry.vetFolder(join(home, "shelf", "next"));
    expect(registry.configure(repo.id, { path: join(home, "shelf", "next") }).path).toBe(
      realpathSync(join(home, "shelf", "next")),
    );
  });

  it("says a managed project in a never-read place was never read, not that it is no git repo", async () => {
    const home = homeWithDroppedPlaces();
    const tool = join(home, "Documents", "meter-scan");
    const { io, paths } = recordingIo();
    const found = await locateProject("meter-scan", {
      home,
      managed: [{ id: "repo-1", name: "meter-scan", path: tool }],
      outside: new OutsideReader({ io }),
    });
    const kept = found.find((result) => result.path === tool);
    expect(kept).toMatchObject({ repoId: "repo-1", neverRead: true, isGitRepo: false });
    expect(renderLocated("meter-scan", found)).toContain(`${tool} | never read`);
    expect(renderLocated("meter-scan", found)).not.toContain(`${tool} | not a git repo`);
    expect(readsOfNeverRead(home, paths, true)).toEqual([]);
  });
});

describe("the chosen projects folder and a folder inside a project's checkout", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("asks the reader whether the projects folder can be written, and refuses a read-only one", async () => {
    const home = homeWithDroppedPlaces();
    mkdirSync(join(home, "shelf", "open"), { recursive: true });
    mkdirSync(join(home, "shelf", "sealed"), { recursive: true });
    chmodSync(join(home, "shelf", "sealed"), 0o555);
    const { io, accessed } = recordingIo();
    let saved: string | null = null;
    const registry = new RepoRegistry(openInMemoryDatabase(), scratchDir("infinitary-fleet-"), {
      home,
      outside: new OutsideReader({ io }),
      settings: { getProjectsFolder: () => saved, setProjectsFolder: (path) => (saved = path) },
    });
    await registry.setProjectsFolder(join(home, "shelf", "open"));
    expect(saved).toBe(join(home, "shelf", "open"));
    if (process.getuid?.() !== 0) {
      await expect(registry.setProjectsFolder(join(home, "shelf", "sealed"))).rejects.toThrow(
        "cannot add anything",
      );
      expect(saved).toBe(join(home, "shelf", "open"));
    }
    // The write check is the helper's `access`, not the engine's own: a folder the engine could write
    // to is refused when the helper's answer says it cannot be.
    expect(accessed).toContain(join(realpathSync(home), "shelf", "sealed"));
    const denying = new RepoRegistry(openInMemoryDatabase(), scratchDir("infinitary-fleet-"), {
      home,
      outside: new OutsideReader({
        io: {
          ...io,
          access: (async () => {
            throw Object.assign(new Error("denied"), { code: "EACCES" });
          }) as OutsideIo["access"],
        },
      }),
      settings: { getProjectsFolder: () => null, setProjectsFolder: () => {} },
    });
    await expect(denying.setProjectsFolder(join(home, "shelf", "open"))).rejects.toThrow(
      "cannot add anything",
    );
    chmodSync(join(home, "shelf", "sealed"), 0o755);
  });

  it("looks at the checkout's top and the folder named through the reader before answering the project there", async () => {
    vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
    vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
    const home = homeWithDroppedPlaces();
    const { io, paths } = recordingIo();
    const registry = new RepoRegistry(openInMemoryDatabase(), scratchDir("infinitary-fleet-"), {
      home,
      outside: new OutsideReader({ io }),
    });
    const checkout = join(home, "shelf", "observatory");
    mkdirSync(checkout, { recursive: true });
    mkdirSync(join(checkout, ".git"));
    const { repo } = await registry.setup({ kind: "adopt", path: checkout });
    const inner = join(checkout, "docs");
    mkdirSync(inner);
    const top = realpathSync(checkout);
    const askedFor = () => paths.filter((path) => path === top).length;
    paths.length = 0;
    await registry.directoryAt(inner);
    const once = askedFor();
    paths.length = 0;
    const answered = await registry.setup({ kind: "adopt", path: inner });
    expect(answered.repo.id).toBe(repo.id);
    // The folder check of the named folder, plus one of the top and one of the folder again.
    expect(askedFor()).toBeGreaterThanOrEqual(once + 2);
  });
});

describe("a card's named file", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("is looked at through the reader: a file in Downloads is refused unread, a file in the app's own places is flagged protected", async () => {
    const home = homeWithDroppedPlaces();
    vi.stubEnv("HOME", home);
    mkdirSync(join(home, "shelf", "keys"), { recursive: true });
    writeFileSync(join(home, "shelf", "keys", "token.txt"), "secret");
    writeFileSync(join(home, "Downloads", "meter-scan", "report.csv"), "a,b");
    symlinkSync(join(home, "Downloads"), join(home, "shelf", "inbox"));
    const { io, paths } = recordingIo();
    const outside = new OutsideReader({ io });
    await expect(
      inspectCardFile(join(home, "shelf", "inbox", "meter-scan", "report.csv"), [], outside),
    ).rejects.toThrow("which Infinitary never reads");
    expect(readsOfNeverRead(home, paths)).toEqual([]);
    const own = join(home, "shelf", "keys");
    expect(await inspectCardFile(join(own, "token.txt"), [own], outside)).toMatchObject({
      protected: true,
    });
    expect(await inspectCardFile(join(own, "token.txt"), [], outside)).toMatchObject({
      protected: false,
    });
    expect(await inspectCardFile(join(own, "gone.txt"), [own], outside)).toBeUndefined();
  });
});

/** A helper that says nothing until the test speaks for it, and exits only when the test says. */
function holdingSpawner() {
  const children: {
    send: (message: OutsideChildMessage) => void;
    exit: () => void;
    kill: Mock<() => void>;
  }[] = [];
  const spawner: HostChildSpawner = {
    spawn: (): HostChildProcess => {
      const messages: ((message: unknown) => void)[] = [];
      const exits: ((code: number | null) => void)[] = [];
      children.push({
        send: (message) => {
          for (const listener of messages) listener(message);
        },
        exit: () => {
          for (const listener of exits) listener(null);
        },
        kill: vi.fn<() => void>(),
      });
      const child = children.at(-1);
      return {
        pid: 1000 + children.length,
        postMessage: () => undefined,
        onMessage: (listener) => messages.push(listener),
        onExit: (listener) => exits.push(listener),
        kill: () => child?.kill(),
      };
    },
  };
  return { spawner, children };
}

describe("a helper that never answers", () => {
  afterEach(() => vi.useRealTimers());

  it("is killed 3 seconds after it starts, and the search returns what streamed before", async () => {
    vi.useFakeTimers();
    const { spawner, children } = holdingSpawner();
    const reader = new OutsideReader({ spawner });
    const home = "/home/test-user";
    const searching = locateProject("meter-scan", { home, managed: [], outside: reader });
    expect(KILL_AFTER_MS).toBe(3000);
    expect(children).toHaveLength(1);
    children[0]?.send({
      type: "item",
      item: { kind: "listing", dir: home, names: ["meter-scan", "other"] },
    });
    await vi.advanceTimersByTimeAsync(2999);
    expect(children[0]?.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(children[0]?.kill).toHaveBeenCalledTimes(1);
    const found = await searching;
    // What streamed counts; the folder that never answered is not claimed to be a git repo.
    expect([...found]).toEqual([
      { path: join(home, "meter-scan"), isGitRepo: false, unchecked: true },
    ]);
    expect(found.notes.join("\n")).toContain(`${join(home, "github")} (no answer)`);
    expect(reader.stats()).toMatchObject({ started: 1, killed: 1, lingering: 1 });
  });

  it(`answers held at once, with no new helper, once ${MAX_LINGERING} killed ones have not exited`, async () => {
    vi.useFakeTimers();
    const { spawner, children } = holdingSpawner();
    const reader = new OutsideReader({ spawner });
    const home = "/home/test-user";
    const ask = () =>
      reader.read({ op: "folder", path: join(home, "projects"), ...guardFor(home) });
    const first = Array.from({ length: MAX_LINGERING }, ask);
    await vi.advanceTimersByTimeAsync(KILL_AFTER_MS);
    expect((await Promise.all(first)).map((run) => run.outcome)).toEqual(
      Array(MAX_LINGERING).fill("killed"),
    );
    expect(children).toHaveLength(MAX_LINGERING);
    expect((await ask()).outcome).toBe("held");
    expect(children).toHaveLength(MAX_LINGERING);
    expect(reader.stats().held).toBe(1);
    // One exits at last, and the next read starts a helper again.
    children[0]?.exit();
    const next = ask();
    expect(children).toHaveLength(MAX_LINGERING + 1);
    await vi.advanceTimersByTimeAsync(KILL_AFTER_MS);
    expect((await next).outcome).toBe("killed");
  });
});

describe("walking a Windows path", () => {
  // The walk starts at the path's own root, so a drive path is looked at as itself (a walk from the separator would look at `\\C:`).
  const files = new Map<string, { link?: string }>([
    ["C:\\", {}],
    ["C:\\Users", {}],
    ["C:\\Users\\me", {}],
    ["C:\\Users\\me\\proj", {}],
    ["C:\\Users\\me\\shortcut", { link: "D:\\work\\real" }],
    ["D:\\", {}],
    ["D:\\work", {}],
    ["D:\\work\\real", {}],
  ]);
  const seen: string[] = [];
  const io = {
    lstat: async (path: string) => {
      seen.push(path);
      const found = files.get(path);
      if (!found) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return { isSymbolicLink: () => found.link !== undefined };
    },
    readlink: async (path: string) => files.get(path)?.link ?? "",
  } as unknown as OutsideIo;
  const guard = { dropped: [], caseInsensitive: true };

  it("reads a drive path and follows a link to another drive", async () => {
    expect(await resolveGuarded("C:\\Users\\me\\proj", guard, io, win32)).toBe(
      "C:\\Users\\me\\proj",
    );
    expect(await resolveGuarded("C:\\Users\\me\\shortcut", guard, io, win32)).toBe(
      "D:\\work\\real",
    );
    expect(seen.every((path) => /^[CD]:\\/.test(path))).toBe(true);
  });

  it("answers a missing folder with the error the file system gave", async () => {
    await expect(resolveGuarded("C:\\Users\\nobody", guard, io, win32)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});

describe("a helper that cannot start", () => {
  afterEach(() => vi.unstubAllEnvs());
  const cannotStart: HostChildSpawner = {
    spawn: () => {
      throw new Error("no helper process here");
    },
  };

  it("refuses another user's private folder reached by a link, never reads the link as nothing there", async () => {
    const home = homeWithDroppedPlaces();
    mkdirSync(join(home, "private"));
    mkdirSync(join(home, "shelf"));
    symlinkSync(join(home, "private"), join(home, "shelf", "lnk"));
    const reach = (outside: OutsideReader) =>
      new FileReach({
        home,
        protectedPlaces: [],
        privatePlaces: [join(home, "private")],
        stagingDir: join(scratchDir("infinitary-outside-staging-"), "set-aside"),
        outside,
      });
    const link = join(home, "shelf", "lnk");
    const refused = await reach(new OutsideReader({ spawner: cannotStart })).closedToAnotherUser(
      link,
    );
    expect(refused?.message).toContain("could not be read: no helper process here");
    // With a helper that answers, the same link is the private folder, and a missing path is nothing there.
    expect(await reach(new OutsideReader()).closedToAnotherUser(link)).toBeDefined();
    expect(
      await reach(new OutsideReader()).closedToAnotherUser(join(home, "shelf", "gone")),
    ).toBeUndefined();
  });

  it("refuses a named path rather than answering that nothing is there", async () => {
    const home = homeWithDroppedPlaces();
    vi.stubEnv("HOME", home);
    await expect(
      namedPath(join(home, "shelf"), new OutsideReader({ spawner: cannotStart })),
    ).rejects.toThrow(NamedPathRefusal);
    expect(await namedPath(join(home, "shelf", "gone"), new OutsideReader())).toBeUndefined();
  });
});

describe("the never-read places", () => {
  afterEach(() => {
    system.platform = "darwin";
  });

  it("are a Mac's: Windows and Linux reach Documents, Desktop and Downloads through the helper", () => {
    const home = homeWithDroppedPlaces();
    expect(guardFor(home).dropped.length).toBeGreaterThan(0);
    for (const platform of ["linux", "win32"] as const) {
      system.platform = platform;
      expect(guardFor(home).dropped).toEqual([]);
    }
  });
});

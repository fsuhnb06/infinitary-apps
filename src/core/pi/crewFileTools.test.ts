import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { HostChildSpawner } from "../host";
import { OutsideReader } from "../outsideReads/outsideReader";
import { crewPiFileTools, piToolPath } from "./crewFileTools";
import { fencedPiReadTools } from "./fencedTools";

// The never-read places are a Mac's (docs/outside-reads.md); these tests run on any system.
vi.mock("../platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform")>()),
  hostPlatform: () => "darwin",
}));

/**
 * The task's goal: a path a crewmate names outside the app's own folders is
 * looked at in the outside-read helper before the engine's own process looks
 * at it. Pi's file tools run in the engine, so each look the engine takes is
 * recorded on node:fs/promises itself, synced into every module's import of
 * it (Pi's own tools included), and a helper that cannot start shows the
 * order: the tool is refused before any look at the path.
 */

const promises = createRequire(import.meta.url)("node:fs").promises as Record<
  string,
  (...args: unknown[]) => unknown
>;
const LOOKS = [
  "access",
  "stat",
  "lstat",
  "readlink",
  "realpath",
  "readFile",
  "readdir",
  "open",
  "mkdir",
];
const kept = Object.fromEntries(LOOKS.map((name) => [name, promises[name]]));

type Look = { call: string; path: string };

/** Each file-system call the engine's own process makes, from now until the test ends. */
function engineLooks(): Look[] {
  const looks: Look[] = [];
  for (const name of LOOKS)
    promises[name] = (path: unknown, ...rest: unknown[]) => {
      looks.push({ call: name, path: String(path) });
      return kept[name]?.(path, ...rest);
    };
  syncBuiltinESMExports();
  return looks;
}

/** The looks that reach `place`, or pass through it when it is a link: an lstat or readlink of the link itself stops at it. */
function into(looks: readonly Look[], place: string): Look[] {
  return looks.filter(
    ({ call, path }) =>
      path.startsWith(`${place}${sep}`) ||
      (path === place && call !== "lstat" && call !== "readlink"),
  );
}

afterEach(() => {
  Object.assign(promises, kept);
  syncBuiltinESMExports();
  vi.unstubAllEnvs();
});

function world() {
  const home = realpathSync(scratchDir("infinitary-crew-tools-"));
  vi.stubEnv("HOME", home);
  mkdirSync(join(home, "Downloads"), { recursive: true });
  writeFileSync(join(home, "Downloads", "note.txt"), "from Downloads\n");
  const work = join(home, "work");
  mkdirSync(join(work, "plain"), { recursive: true });
  writeFileSync(join(work, "plain", "note.txt"), "from work\n");
  symlinkSync(join(home, "Downloads"), join(work, "inbox"));
  const beside = join(home, "beside");
  mkdirSync(beside, { recursive: true });
  writeFileSync(join(beside, "note.txt"), "from beside\n");
  return { home, work, beside };
}

/** A reader whose helper never starts, counting each try. */
function noHelper() {
  const count = { started: 0 };
  const spawner: HostChildSpawner = {
    spawn: () => {
      count.started += 1;
      throw new Error("no helper process here");
    },
  };
  return { reader: new OutsideReader({ spawner }), count };
}

function toolsAt(work: string, reader: OutsideReader) {
  const tools = new Map(crewPiFileTools(work, reader).map((tool) => [tool.name, tool]));
  return (name: string, params: Record<string, unknown>) => {
    const tool = tools.get(name) as ToolDefinition;
    return tool.execute("call-1", params, undefined, undefined, undefined as never);
  };
}

const text = (result: { content: unknown }) => JSON.stringify(result.content);

describe("a crewmate's Pi file tools", () => {
  it("are Pi's own file tools, in Pi's order", () => {
    const { work } = world();
    expect(crewPiFileTools(work).map((tool) => tool.name)).toEqual([
      "read",
      "edit",
      "write",
      "grep",
      "find",
      "ls",
    ]);
  });

  it("read, edit, write, list, grep and find inside the working copy as Pi does, starting no helper", async () => {
    const { work } = world();
    const { reader, count } = noHelper();
    const run = toolsAt(work, reader);
    expect(text(await run("read", { path: "plain/note.txt" }))).toContain("from work");
    await run("write", { path: "plain/new.txt", content: "written\n" });
    expect(readFileSync(join(work, "plain", "new.txt"), "utf8")).toBe("written\n");
    await run("edit", { path: "plain/note.txt", edits: [{ oldText: "work", newText: "edit" }] });
    expect(readFileSync(join(work, "plain", "note.txt"), "utf8")).toBe("from edit\n");
    expect(text(await run("ls", { path: "plain" }))).toContain("new.txt");
    expect(text(await run("grep", { pattern: "from edit", path: "plain" }))).toContain("note.txt");
    expect(text(await run("find", { pattern: "*.txt", path: "plain" }))).toContain("new.txt");
    expect(count.started).toBe(0);
  });

  it("look at a path outside the working copy in a helper before the engine touches it", async () => {
    const { work, beside } = world();
    const { reader, count } = noHelper();
    const run = toolsAt(work, reader);
    const looks = engineLooks();
    const calls: [string, Record<string, unknown>][] = [
      ["read", { path: join(beside, "note.txt") }],
      ["edit", { path: join(beside, "note.txt"), edits: [{ oldText: "beside", newText: "x" }] }],
      ["write", { path: join(beside, "new.txt"), content: "written\n" }],
      ["grep", { pattern: "beside", path: beside }],
      ["find", { pattern: "*.txt", path: beside }],
      ["ls", { path: beside }],
    ];
    for (const [name, params] of calls)
      await expect(run(name, params), name).rejects.toThrow("could not be looked at");
    expect(count.started).toBe(calls.length);
    expect(into(looks, beside)).toEqual([]);
    expect(readFileSync(join(beside, "note.txt"), "utf8")).toBe("from beside\n");
    expect(existsSync(join(beside, "new.txt"))).toBe(false);
  });

  it("look at a link out of the working copy in a helper, which refuses one into Downloads", async () => {
    const { home, work } = world();
    const { reader, count } = noHelper();
    const looks = engineLooks();
    await expect(toolsAt(work, reader)("read", { path: "inbox/note.txt" })).rejects.toThrow(
      "could not be looked at",
    );
    expect(count.started).toBe(1);
    expect(into(looks, join(work, "inbox"))).toEqual([]);
    expect(into(looks, join(home, "Downloads"))).toEqual([]);
    await expect(
      toolsAt(work, new OutsideReader())("read", { path: "inbox/note.txt" }),
    ).rejects.toThrow("never reads");
  });

  it("list the working copy without following an entry's link out of it in the engine", async () => {
    const { home, work } = world();
    symlinkSync(join(work, "plain"), join(work, "again"));
    const { reader, count } = noHelper();
    const looks = engineLooks();
    const listed = text(await toolsAt(work, reader)("ls", { path: "." }));
    expect(listed).toContain("again/");
    expect(listed).toContain("plain/");
    expect(listed).toContain("inbox (could not be looked at)");
    expect(count.started).toBe(1);
    expect(into(looks, join(work, "inbox"))).toEqual([]);
    expect(into(looks, join(home, "Downloads"))).toEqual([]);
  });

  it("still read through a link and write outside the working copy where the helper answers", async () => {
    const { work, beside } = world();
    symlinkSync(beside, join(work, "shelf"));
    const run = toolsAt(work, new OutsideReader());
    expect(text(await run("read", { path: "shelf/note.txt" }))).toContain("from beside");
    await run("write", { path: join(beside, "new.txt"), content: "written\n" });
    expect(readFileSync(join(beside, "new.txt"), "utf8")).toBe("written\n");
  });

  it("list a folder outside the working copy in the helper, naming an entry it never reads", async () => {
    const { home, work, beside } = world();
    symlinkSync(join(home, "Downloads"), join(beside, "inbox"));
    symlinkSync(join(work, "plain"), join(beside, "again"));
    const looks = engineLooks();
    const { content } = await toolsAt(work, new OutsideReader())("ls", { path: beside });
    expect(content).toEqual([
      {
        type: "text",
        text: [
          "again/",
          "inbox (never read: it is in Documents, Desktop, Downloads or iCloud Drive, or leads there)",
          "note.txt",
        ].join("\n"),
      },
    ]);
    expect(looks.filter(({ call, path }) => call === "readdir" && path === beside)).toEqual([]);
    expect(into(looks, join(home, "Downloads"))).toEqual([]);
  });
});

describe("the path a Pi file tool opens", () => {
  it("is the one Pi's own tools resolve: odd spaces plain, @ dropped, ~ the home folder", () => {
    expect(piToolPath("@src/a b.ts", "/w")).toBe("/w/src/a b.ts");
    expect(piToolPath("Shot 9.05 AM.png", "/w")).toBe("/w/Shot 9.05 AM.png");
    expect(piToolPath("~/notes.md", "/w")).toBe(join(homedir(), "notes.md"));
    expect(piToolPath("file:///tmp/x.md", "/w")).toBe("/tmp/x.md");
    expect(piToolPath("/abs/../abs/y.md", "/w")).toBe("/abs/y.md");
  });
});

describe("a fenced session's read", () => {
  it("checks the path a call names before Pi's own look at it", async () => {
    const { home, work } = world();
    const looks = engineLooks();
    const read = fencedPiReadTools(work).find((tool) => tool.name === "read") as ToolDefinition;
    await expect(
      read.execute("call-1", { path: "inbox/note.txt" }, undefined, undefined, undefined as never),
    ).rejects.toThrow("never reads");
    expect(into(looks, join(work, "inbox"))).toEqual([]);
    expect(into(looks, join(home, "Downloads"))).toEqual([]);
  });
});

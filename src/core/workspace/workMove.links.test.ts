/**
 * INA-12, re-landed so a working-copy link cannot hold the app: a link where
 * a moved file lands in the new working copy, or one a move names to keep,
 * can name a folder outside the working copy. A scratch folder stands in for
 * a protected folder. A lookup through the link would wait on the person's
 * answer. Each is looked at as a link first: the move carries or replaces
 * the link itself and never looks up what it names. The calls are read
 * through spies on node:fs that pass each one to the real file system.
 */
import * as fs from "node:fs";
import { mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { git } from "./git";
import { packWork, unpackWork } from "./workMove";

// Only the calls that follow a link are spied: with a spy on every export of
// node:fs, the git helper never finished here.
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  return {
    ...real,
    existsSync: vi.fn(real.existsSync),
    statSync: vi.fn(real.statSync),
    readFileSync: vi.fn(real.readFileSync),
    readdirSync: vi.fn(real.readdirSync),
  };
});

// Integration budget (docs/test-cohorts.md): real git, as in workMove.test.ts.
vi.setConfig({ testTimeout: 10_000 });

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const author = ["-c", "user.name=T", "-c", "user.email=t@l"];
const BRANCH = "fm/task-meter";

/** Each call, of those that follow a link, that named `path` itself. */
function followedCalls(path: string): string[] {
  const calls = {
    existsSync: vi.mocked(fs.existsSync).mock.calls,
    statSync: vi.mocked(fs.statSync).mock.calls,
    readFileSync: vi.mocked(fs.readFileSync).mock.calls,
    readdirSync: vi.mocked(fs.readdirSync).mock.calls,
  };
  return Object.entries(calls).flatMap(([name, made]) =>
    made.filter(([at]) => String(at) === path).map(() => name),
  );
}

it("looks at a link named to keep, or where a moved file lands, without following it", async () => {
  const root = scratchDir("infinitary-work-move-links-");
  const project = join(root, "project");
  mkdirSync(project);
  await git(project, ["init", "--quiet", "--initial-branch=main"]);
  writeFileSync(join(project, "meter.ts"), "export const unit = 'kWh';\n");
  writeFileSync(join(project, ".gitignore"), ".env.local\n");
  await git(project, ["add", "."]);
  await git(project, [...author, "commit", "--quiet", "-m", "chore: start"]);
  const cwd = join(root, "here");
  await git(project, ["worktree", "add", "--quiet", "-b", BRANCH, cwd]);
  const outside = join(root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "notes.md"), "Private notes.\n");
  writeFileSync(join(outside, "other.md"), "Other notes.\n");
  const kept = join(cwd, ".env.local");
  symlinkSync(join(outside, "notes.md"), kept);

  const pack = join(root, "move.pack");
  vi.clearAllMocks();
  const { manifest } = await packWork(cwd, BRANCH, {}, pack, [".env.local"]);
  expect(manifest.entries.find((entry) => entry.path === ".env.local")?.link).toBe(
    join(outside, "notes.md"),
  );
  expect(followedCalls(kept)).toEqual([]);

  const there = join(root, "there");
  await git(root, ["clone", "--quiet", project, there]);
  await git(there, ["checkout", "--quiet", "-B", BRANCH, manifest.head]);
  const landing = join(there, ".env.local");
  symlinkSync(join(outside, "other.md"), landing);
  vi.clearAllMocks();
  await unpackWork(there, pack, {});
  expect(readlinkSync(landing)).toBe(join(outside, "notes.md"));
  expect(followedCalls(landing)).toEqual([]);
  expect(readFileSync(join(outside, "other.md"), "utf8")).toBe("Other notes.\n");
});

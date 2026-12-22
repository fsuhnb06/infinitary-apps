/**
 * INA-12, re-landed so a personal-workspace link cannot hold the app: a
 * database sidecar that is a link can name a folder outside the record. A
 * scratch folder stands in for a protected folder. SQLite would open that
 * sidecar by name, so the database is never opened. The stand-in database
 * records each path it is asked to open.
 */
import * as fs from "node:fs";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { StandbyStream, type StandbyStreamHost } from "./stream";

vi.mock("node:fs", { spy: true });

const opened = vi.hoisted(() => ({ paths: [] as string[] }));

vi.mock("better-sqlite3", () => ({
  default: class {
    constructor(path: string) {
      opened.paths.push(path);
    }
    backup(): Promise<void> {
      return Promise.resolve();
    }
    close(): void {}
  },
}));

function host(userData: string): StandbyStreamHost {
  return {
    userData,
    claudeDir: null,
    stagingDir: join(userData, "staging"),
    pagesDatabases: () => [],
    ask: () => Promise.resolve({}),
    inReach: () => false,
    speaksCopy: () => false,
    onReach: () => () => {},
    emit: () => {},
    log: () => {},
  };
}

async function contentOf(userData: string, path: string): Promise<unknown> {
  const stream = new StandbyStream(host(userData));
  return (stream as unknown as { contentOf(path: string): Promise<unknown> }).contentOf(path);
}

it("opens a plain database file, and not one whose sidecar is a link out of the record", async () => {
  const plain = scratchDir("infinitary-standby-plain-");
  mkdirSync(join(plain, "staging"), { recursive: true });
  writeFileSync(join(plain, "notes.db"), "");
  opened.paths = [];
  await contentOf(plain, "notes.db");
  expect(opened.paths).toEqual([join(plain, "notes.db")]);

  const userData = scratchDir("infinitary-standby-link-");
  const outside = scratchDir("infinitary-standby-link-outside-");
  mkdirSync(join(userData, "staging"), { recursive: true });
  writeFileSync(join(userData, "notes.db"), "");
  writeFileSync(join(outside, "notes.db-wal"), "not a log\n");
  symlinkSync(join(outside, "notes.db-wal"), join(userData, "notes.db-wal"));
  opened.paths = [];
  expect(await contentOf(userData, "notes.db")).toBeNull();
  expect(opened.paths).toEqual([]);
});

it("does not follow a database log that is a link out of the record", () => {
  const userData = scratchDir("infinitary-standby-wal-");
  const outside = scratchDir("infinitary-standby-wal-outside-");
  mkdirSync(join(userData, "staging"), { recursive: true });
  writeFileSync(join(userData, "notes.db"), "");
  writeFileSync(join(outside, "log"), "not a log\n");
  const wal = join(userData, "notes.db-wal");
  symlinkSync(join(outside, "log"), wal);
  const stream = new StandbyStream({
    ...host(userData),
    pagesDatabases: () => [{ path: "notes.db", connection: () => null }],
  });
  vi.clearAllMocks();
  (stream as unknown as { watchLogs(): void }).watchLogs();
  const onWal = (calls: readonly (readonly unknown[])[]) =>
    calls.filter(([at]) => String(at) === wal);
  expect([
    ...onWal(vi.mocked(fs.existsSync).mock.calls),
    ...onWal(vi.mocked(fs.statSync).mock.calls),
    ...onWal(vi.mocked(fs.watch).mock.calls),
  ]).toEqual([]);
  expect(fs.readFileSync(join(outside, "log"), "utf8")).toBe("not a log\n");
});

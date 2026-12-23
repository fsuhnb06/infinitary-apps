import {
  existsSync,
  mkdirSync,
  type PathLike,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  STANDBY_APPLY_ORDER,
  type StandbyChange,
  type StandbyOrderChannel,
  type StandbyView,
} from "@shared/standby";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { DeviceOutOfReachError } from "../connection/connection";
import { openDatabase } from "../storage/db";
import { STANDBY_COPY, STANDBY_DIR, StandbyKeeper } from "./keeper";
import { StandbyStream } from "./stream";

/**
 * A link in the kept record is left out, so a home never follows it into a
 * folder the operating system holds.
 */

const watching = vi.hoisted(() => ({ silent: null as string | null }));

vi.mock("node:fs", async (load) => {
  const actual = await load<typeof import("node:fs")>();
  const watch = ((path: PathLike, ...rest: unknown[]) =>
    Reflect.apply(actual.watch, actual, [watching.silent ?? path, ...rest])) as typeof actual.watch;
  return { ...actual, watch };
});

function unwatched(): void {
  watching.silent = scratchDir("infinitary-standby-unwatched-");
}

type Home = {
  userData: string;
  db: ReturnType<typeof openDatabase>;
  knowledge: Database.Database;
};

const opened: { close: () => void }[] = [];
afterEach(() => {
  for (const each of opened.splice(0).reverse()) each.close();
  watching.silent = null;
});

function home(): Home {
  const userData = scratchDir("infinitary-standby-home-");
  const db = openDatabase(userData);
  mkdirSync(join(userData, "knowledge"), { recursive: true });
  const knowledge = new Database(join(userData, "knowledge", "knowledge.db"));
  knowledge.pragma("journal_mode = WAL");
  knowledge.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT)");
  mkdirSync(join(userData, "crewmates", "t1"), { recursive: true });
  writeFileSync(join(userData, "crewmates", "t1", "transcript.jsonl"), '{"line":1}\n');
  mkdirSync(join(userData, "devices"), { recursive: true });
  writeFileSync(join(userData, "devices", "devices.json"), "[]\n");
  return { userData, db, knowledge };
}

type Computer = {
  id: string;
  workDir: string;
  keeper: StandbyKeeper;
  reach: boolean;
  orders: { channel: string; args: unknown }[];
};

function computer(id: string): Computer {
  const workDir = scratchDir(`infinitary-standby-${id}-`);
  return {
    id,
    workDir,
    reach: true,
    orders: [],
    keeper: new StandbyKeeper({ workDir, log: () => {} }),
  };
}

function stream(at: Home, computers: Computer[]) {
  let views: StandbyView[] = [];
  const s = new StandbyStream({
    userData: at.userData,
    claudeDir: null,
    stagingDir: join(scratchDir("infinitary-standby-staging-"), "standby-stream"),
    pagesDatabases: () => [
      { path: "firstmate.db", connection: () => at.db },
      { path: "knowledge/knowledge.db", connection: () => at.knowledge },
    ],
    ask: (deviceId, channel, args) => {
      const there = computers.find((each) => each.id === deviceId);
      if (!there?.reach) throw new DeviceOutOfReachError();
      const order = JSON.parse(JSON.stringify(args));
      there.orders.push({ channel, args: order });
      return there.keeper
        .answer(channel as StandbyOrderChannel, order)
        .then((answer) => JSON.parse(JSON.stringify(answer)));
    },
    inReach: (deviceId) => computers.find((each) => each.id === deviceId)?.reach ?? false,
    speaksCopy: (deviceId) => computers.find((each) => each.id === deviceId)?.reach ?? false,
    speaksPacks: () => true,
    onReach: () => () => {},
    emit: (next) => {
      views = next;
    },
    log: () => {},
  });
  opened.push({ close: () => s.dispose() });
  return {
    s,
    state: (deviceId: string) => views.find((view) => view.deviceId === deviceId),
  };
}

async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const copyOf = (there: Computer) => join(there.workDir, STANDBY_DIR, STANDBY_COPY);

function ordersOf(there: Computer, channel: string): Record<string, unknown>[] {
  return there.orders
    .filter((order) => order.channel === channel)
    .map((order) => (order.args as Record<string, unknown>[])[0] as Record<string, unknown>);
}

describe("a link in the record", () => {
  // A file in the personal workspace can be replaced with a link to one
  // outside the record, which could sit in a folder the operating system
  // holds. The record leaves links out, so the home looks at it without
  // following it: each copy hears once that the file is gone.
  it("tells each copy once that a file a link replaced is gone", async () => {
    const at = home();
    const notes = join(at.userData, "fleet", "personal", "notes.md");
    mkdirSync(dirname(notes), { recursive: true });
    writeFileSync(notes, "Mine.\n");
    const outside = scratchDir("infinitary-standby-outside-");
    writeFileSync(join(outside, "notes.md"), "Private household notes.\n");
    const one = computer("one");
    unwatched();
    const { s, state } = stream(at, [one]);
    s.start();
    s.name("one", true);
    const looked = async () => {
      await s.rescan();
      s.flush();
      await until(() => state("one")?.state === "in-sync", "in sync");
    };
    await looked();
    rmSync(notes);
    symlinkSync(join(outside, "notes.md"), notes);
    await looked();
    await looked();
    const changes = ordersOf(one, STANDBY_APPLY_ORDER)
      .flatMap((order) => order.changes as StandbyChange[])
      .filter((change) => change.path === "fleet/personal/notes.md");
    expect(changes.map((change) => change.kind)).toEqual(["gone"]);
  });

  // A link at a name SQLite keeps beside a file, such as `-journal`, must
  // not make a plain file count as a database, whose open would follow it.
  it("copies a file beside a linked journal name as the plain file it is", async () => {
    const at = home();
    const notes = join(at.userData, "fleet", "personal", "notes.txt");
    mkdirSync(dirname(notes), { recursive: true });
    writeFileSync(notes, "Mine.\n");
    const outside = scratchDir("infinitary-standby-outside-");
    writeFileSync(join(outside, "journal"), "Private household notes.\n");
    symlinkSync(join(outside, "journal"), `${notes}-journal`);
    const one = computer("one");
    unwatched();
    const { s, state } = stream(at, [one]);
    s.start();
    s.name("one", true);
    await until(() => state("one")?.state === "in-sync", "in sync");
    expect(readFileSync(join(copyOf(one), "fleet", "personal", "notes.txt"), "utf8")).toBe(
      "Mine.\n",
    );
  });

  // SQLite opens a database's sidecars by name and follows a link there.
  // A database whose journal name is a link out of the record is never
  // opened, so no copy takes it. An empty journal would let SQLite read
  // the database, so a copy taking it would show the open happened.
  it("never opens a database whose journal name is a link", async () => {
    const at = home();
    const tally = join(at.userData, "fleet", "personal", "tally.db");
    mkdirSync(dirname(tally), { recursive: true });
    const db = new Database(tally);
    db.exec("CREATE TABLE counts (n INTEGER); INSERT INTO counts VALUES (3);");
    db.close();
    const outside = scratchDir("infinitary-standby-outside-");
    writeFileSync(join(outside, "journal"), "");
    symlinkSync(join(outside, "journal"), `${tally}-journal`);
    const one = computer("one");
    unwatched();
    const { s, state } = stream(at, [one]);
    s.start();
    s.name("one", true);
    await until(() => state("one")?.state === "in-sync", "in sync");
    expect(existsSync(join(copyOf(one), "fleet", "personal", "tally.db"))).toBe(false);
  });
});

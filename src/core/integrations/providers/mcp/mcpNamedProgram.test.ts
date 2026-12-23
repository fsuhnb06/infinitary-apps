import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve, win32 } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { afterEach, describe, expect, it, vi } from "vitest";
import { integrationKeys } from "../../../../../tests/helpers/integrationKeys";
import {
  NOTES_KEY_VARIABLE,
  publishNotes,
  SAMPLE_NOTES,
} from "../../../../../tests/helpers/mcpStandIn";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import type { HostChildSpawner } from "../../../host";
import { hostEnv } from "../../../hostEnv";
import type { OutsideOrder } from "../../../outsideReads/outsideOps";
import { OutsideReader, setOutsideReader } from "../../../outsideReads/outsideReader";
import { mcpIntegration } from "./mcpIntegration";
import { lookBeforeWindowsFind } from "./mcpNamedProgram";

// The never-read places are a Mac's (docs/outside-reads.md); these tests run on any system.
vi.mock("../../../platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform")>()),
  hostPlatform: () => "darwin",
}));

/**
 * The task's goal: a program an MCP server's line names by its path, or finds
 * on the search path the line sets, is the person's word, looked at in the
 * outside-read helper before the engine checks it (docs/outside-reads.md). A
 * helper that cannot start shows the order: the line is refused before the
 * engine looks. The person reads the refusal in Settings, in their words.
 */

const closing: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closing.splice(0)) await close();
  setOutsideReader(new OutsideReader());
  vi.unstubAllEnvs();
});

/** A reader whose helper never starts, counting each try. */
function noHelper() {
  const count = { started: 0 };
  const spawner: HostChildSpawner = {
    spawn: () => {
      count.started += 1;
      throw new Error("no helper process here");
    },
  };
  setOutsideReader(new OutsideReader({ spawner }));
  return count;
}

/** A home with a notes server's program in `folder`, and the MCP binding as Settings reaches it. */
function world(folder: string) {
  const home = realpathSync(scratchDir("mcp-named-"));
  vi.stubEnv("HOME", home);
  const tools = join(home, folder);
  mkdirSync(tools);
  const program = join(tools, "notes-server");
  writeFileSync(program, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const { add } = mcpIntegration({
    root: join(home, "mcp"),
    env: () => hostEnv(),
    belowUi: (file, args) => ({ file, args: [...args] }),
    cwd: () => home,
    version: "0.0.0-test",
    changed: () => {},
  });
  if (!add) throw new Error("the MCP binding adds no server");
  return { tools, program, add };
}

describe("an MCP server's program", () => {
  it("is looked at in a helper first when the line names it by path or on the PATH it sets", async () => {
    const { tools, program, add } = world("tools");
    const count = noHelper();
    const words = m.integrationsMcpProgramNotLooked({ path: program });
    await expect(add({ name: "Named", runs: `${program} --stdio` })).rejects.toThrow(words);
    await expect(
      add({ name: "Searched", runs: `PATH=${tools} notes-server --stdio` }),
    ).rejects.toThrow(words);
    expect(count.started).toBe(2);
  });

  it("is refused by its path in Downloads, with no helper started", async () => {
    const { tools, program, add } = world("Downloads");
    const count = noHelper();
    const words = m.integrationsMcpProgramNeverRead({ path: program });
    await expect(add({ name: "Named", runs: `${program} --stdio` })).rejects.toThrow(words);
    await expect(
      add({ name: "Searched", runs: `PATH=${tools} notes-server --stdio` }),
    ).rejects.toThrow(words);
    expect(count.started).toBe(0);
  });

  it("looks at a Windows path in the helper before the engine reads that file", async () => {
    const { program } = world("tools");
    const count = noHelper();
    const looked = win32.resolve(program, program);
    await expect(lookBeforeWindowsFind(program, {}, program)).rejects.toThrow(
      m.integrationsMcpProgramNotLooked({ path: looked }),
    );
    expect(count.started).toBe(1);
  });
});

const STAND_IN = resolve(__dirname, "../../../../../tests/helpers/mcpStandIn.ts");
const KEY = "nk_live_4Fq9sT2vXw8LmC3pRb7Y";

/** A reader that answers in this process, except for `silent`, which never answers. */
class SilentAt extends OutsideReader {
  constructor(private readonly silent: string) {
    super();
  }
  override read(order: OutsideOrder) {
    if (order.op === "inspect" && order.path === this.silent)
      return Promise.resolve({ items: [], outcome: "killed" as const });
    return super.read(order);
  }
}

/**
 * A notes server that keeps its key in Secrets, whose line names its notes in
 * Downloads, as a person adds it in Settings (the choice on this change's
 * review: such a server starts as it did, that argument left unbound).
 */
function keptNotes() {
  const home = realpathSync(scratchDir("mcp-kept-"));
  vi.stubEnv("HOME", home);
  mkdirSync(join(home, "Downloads"));
  const notes = join(home, "Downloads", "notes.json");
  publishNotes(notes, { notes: [...SAMPLE_NOTES], key: KEY });
  const binding = mcpIntegration({
    root: join(home, "mcp"),
    env: () => hostEnv(),
    belowUi: (file, args) => ({ file, args: [...args] }),
    cwd: () => home,
    version: "0.0.0-test",
    changed: () => {},
    keys: integrationKeys().keys,
  });
  closing.push(async () => binding.close?.());
  const { add } = binding;
  if (!add) throw new Error("the MCP binding adds no server");
  const runs = `${NOTES_KEY_VARIABLE}=${KEY} '${process.execPath}' '${STAND_IN}' stdio modern '${notes}'`;
  return { notes, add: () => add({ name: "Notes", runs }) };
}

describe("an MCP server that keeps its key in Secrets", () => {
  it("starts with an argument in Downloads, which is left unbound", async () => {
    const { add } = keptNotes();
    await expect(add()).resolves.toBeDefined();
  });

  it("is refused in the person's words when the helper gives no answer for an argument", async () => {
    const { notes, add } = keptNotes();
    setOutsideReader(new SilentAt(notes));
    await expect(add()).rejects.toThrow(m.integrationsMcpProgramNoAnswer({ path: notes }));
  });
});

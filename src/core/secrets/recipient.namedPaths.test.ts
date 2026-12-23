import { chmodSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { SecretUsesThere } from "../helper/secretUses";
import type { HostChildSpawner } from "../host";
import type { OutsideOrder } from "../outsideReads/outsideOps";
import { OutsideReader, setOutsideReader } from "../outsideReads/outsideReader";
import { checkWords } from "./commandWords";
import { ProtectedSecrets } from "./protected";
import { prepareRecipient } from "./recipient";
import { SecretRequests } from "./requests";

/**
 * The task's goal: a folder, program, file argument or interpreter a
 * crewmate names to Secrets outside its working copy is looked at in the
 * outside-read helper before the engine's own process looks at it
 * (docs/outside-reads.md). A helper that cannot start shows the order: the
 * run is refused before the engine binds anything.
 */

// The never-read places are a Mac's (docs/outside-reads.md); these tests run on any system.
vi.mock("../platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform")>()),
  hostPlatform: () => "darwin",
}));

afterEach(() => {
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

/** A reader that answers in this process and keeps the path of each order. */
class Recording extends OutsideReader {
  readonly looked: string[] = [];
  override read(order: OutsideOrder) {
    if ("path" in order) this.looked.push(order.path);
    return super.read(order);
  }
}

function world() {
  const root = realpathSync(scratchDir("infinitary-recipient-named-"));
  const work = join(root, "work");
  const beside = join(root, "beside");
  mkdirSync(work, { recursive: true });
  mkdirSync(beside, { recursive: true });
  const script = (path: string, text: string) => {
    writeFileSync(path, text);
    chmodSync(path, 0o755);
    return path;
  };
  script(join(work, "tool"), "echo from work\n");
  script(join(beside, "tool"), "echo from beside\n");
  script(join(work, "runs-beside"), `#!${join(beside, "interpreter")}\n`);
  script(join(beside, "interpreter"), "echo interpreting\n");
  writeFileSync(join(work, "data.txt"), "inside\n");
  writeFileSync(join(beside, "data.txt"), "beside\n");
  return { work, beside, runs: join(root, "runs"), place: { root: work, project: "demo" } };
}

describe("a run Secrets binds", () => {
  it("looks at a folder, program, file argument and interpreter outside the working copy in a helper first", async () => {
    const { work, beside, runs, place } = world();
    const count = noHelper();
    const bind = (argv: string[], cwd = work) =>
      prepareRecipient({ argv, cwd, env: {}, place }, join(runs, String(count.started)), "");
    expect(await bind(["./tool"], beside)).toEqual({ refused: "folder", unread: "failed" });
    expect(await bind([join(beside, "tool")])).toEqual({ refused: "program", unread: "failed" });
    await expect(bind(["./tool", join(beside, "data.txt")])).rejects.toThrow(
      "could not be looked at",
    );
    expect(await bind(["./runs-beside"])).toEqual({ refused: "interpreter" });
    expect(count.started).toBe(4);
  });

  it("says why a helper did not read the folder, program or file argument a run names", async () => {
    const { work, beside, place } = world();
    noHelper();
    const backend = await ProtectedSecrets.open({
      workingCopy: () => place,
      dir: scratchDir("secret-owner-"),
      custody: disposableCustody(),
      initialize: true,
      environment: () => ({ PATH: "" }),
      authentication: { available: async () => true, confirm: async () => false },
    });
    await backend.putSecret("example", "Example", Buffer.from("invented"), { discoverable: true });
    const requests = new SecretRequests(backend);
    const check = async (argv: string[], cwd = work) =>
      checkWords(await requests.check({ argv, cwd, env: { EXAMPLE: "example" } }, { task: "t" }));
    expect(await check(["./tool"], beside)).toBe(
      "The working folder could not be looked at. Try again in a minute.",
    );
    expect(await check([join(beside, "tool")])).toBe(
      "The program could not be looked at. Try again in a minute.",
    );
    expect(await check([join(work, "tool"), join(beside, "data.txt")])).toBe(
      "A file this run names could not be looked at. Try again in a minute.",
    );
    expect(checkWords({ problem: "program", unread: "never" })).toBe(
      "The program is in Documents, Desktop, Downloads or iCloud Drive, or leads there, which Infinitary never reads. Move it to another folder, or name one there.",
    );
    expect(checkWords({ problem: "folder" })).toBe(
      "The working folder could not be checked. Run the command from a folder that exists.",
    );
  });

  it("says on a computer that runs work why a folder or file argument was never read", async () => {
    const { work } = world();
    const home = dirname(work);
    vi.stubEnv("HOME", home);
    const downloads = join(home, "Downloads");
    mkdirSync(downloads);
    writeFileSync(join(downloads, "data.txt"), "in Downloads\n");
    const there = new SecretUsesThere({
      home: {
        list: async () => [],
        use: async () => ({ check: { decision: "ask" } }),
        take: async () => ({ state: "taken" }),
      },
      runsDir: scratchDir("secrets-there-runs-"),
      environment: () => ({ PATH: "" }),
    });
    const check = async (argv: string[], cwd: string) =>
      checkWords(await there.check({ argv, cwd, env: { EXAMPLE: "example" } }));
    const never =
      "is in Documents, Desktop, Downloads or iCloud Drive, or leads there, which Infinitary never reads. Move it to another folder, or name one there.";
    expect(await check(["./tool"], downloads)).toBe(`The working folder ${never}`);
    expect(await check(["./tool", join(downloads, "data.txt")], work)).toBe(
      `A file this run names ${never}`,
    );
  });

  it("looks at an interpreter a script's env line names on its search path in a helper first", async () => {
    const { work, beside, runs, place } = world();
    const count = noHelper();
    for (const [name, line] of [
      ["by-env", "#!/usr/bin/env tool\n"],
      ["by-env-path", "#!/usr/bin/env ../beside/tool\n"],
    ] as const) {
      writeFileSync(join(work, name), line);
      chmodSync(join(work, name), 0o755);
    }
    const bind = (program: string, searchPath: string) =>
      prepareRecipient(
        { argv: [program], cwd: work, env: {}, place },
        join(runs, program),
        searchPath,
      );
    expect(await bind("./by-env", beside)).toEqual({ refused: "interpreter" });
    expect(count.started).toBe(1);
    expect(await bind("./by-env-path", work)).toEqual({ refused: "interpreter" });
    expect(count.started).toBe(1);
  });

  it("binds a run inside the working copy with no helper look", async () => {
    const { work, runs, place } = world();
    const reader = new Recording();
    setOutsideReader(reader);
    const bound = await prepareRecipient(
      { argv: ["./tool", "data.txt", "--quiet"], cwd: work, env: {}, place },
      runs,
      "",
    );
    if ("refused" in bound) throw new Error(`refused: ${bound.refused}`);
    expect(bound.facts.executable.path).toBe(join(work, "tool"));
    expect(bound.facts.inputs.map((input) => input.path)).toEqual([join(work, "data.txt")]);
    expect(reader.looked).toEqual([]);
    await bound.dispose();
  });

  it("binds a program and file argument outside the working copy at the real path the helper answered", async () => {
    const { work, beside, runs, place } = world();
    // Each is named through a link, so the path the helper answered is not the one named.
    symlinkSync(join(beside, "tool"), join(beside, "tool-link"));
    symlinkSync(join(beside, "data.txt"), join(beside, "data-link.txt"));
    const reader = new Recording();
    setOutsideReader(reader);
    const bound = await prepareRecipient(
      {
        argv: [join(beside, "tool-link"), join(beside, "data-link.txt")],
        cwd: work,
        env: {},
        place,
      },
      runs,
      "",
    );
    if ("refused" in bound) throw new Error(`refused: ${bound.refused}`);
    expect(bound.facts.executable.path).toBe(join(beside, "tool"));
    expect(bound.facts.inputs.map((input) => input.path)).toEqual([join(beside, "data.txt")]);
    expect(reader.looked).toEqual([join(beside, "tool-link"), join(beside, "data-link.txt")]);
    await bound.dispose();
  });
});

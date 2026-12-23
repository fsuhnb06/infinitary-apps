import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  fileProblems,
  JUDGED_READS,
  LISTED_WAITS,
  readProblems,
  readsFile,
  readsIn,
  scan,
  type Wait,
  UNJUDGED_READS,
  waitProblems,
  waitsIn,
} from "../scripts/main-thread-waits";

/**
 * The wait check (INF-2061's approved plan: "It refuses execSync,
 * execFileSync and spawnSync in the app's main process, except listed
 * ones"). `pnpm check` runs it over the tree; here, what it refuses. The
 * listed case is the code's own file; the refused ones are the shapes a
 * change would add.
 */
describe("the wait check", () => {
  const INSTALLATION = "src/main/host/macInstallation.ts";
  const installation = readFileSync(INSTALLATION, "utf8");
  // Every listed file's own waits, so a later listing keeps the code's own list passing.
  const listedWaits = () =>
    Object.keys(LISTED_WAITS).flatMap((path) => waitsIn(path, readFileSync(path, "utf8")));

  it("finds the listed calls in their files, and passes them", () => {
    const waits = waitsIn(INSTALLATION, installation);
    expect(waits.map((wait) => wait.call)).toEqual(["execFileSync"]);
    expect(installation.split("\n")[(waits[0]?.line ?? 0) - 1]).toContain("execFileSync(");
    expect(waitProblems(listedWaits(), LISTED_WAITS)).toEqual([]);
  });

  it("refuses an unlisted wait in the core, called by name or through the module", () => {
    const BRANCHES = "src/core/workspace/branches.ts";
    const text = [
      'import { execFileSync, spawn } from "node:child_process";',
      'import * as child from "node:child_process";',
      "export function currentBranch(dir: string): string {",
      '  return execFileSync("git", ["-C", dir, "branch", "--show-current"], { encoding: "utf8" });',
      "}",
      "export function status(dir: string): string {",
      '  return child.spawnSync("git", ["-C", dir, "status"]).stdout.toString();',
      "}",
    ].join("\n");
    const waits = waitsIn(BRANCHES, text);
    expect(waits).toEqual([
      { path: BRANCHES, line: 4, call: "execFileSync" },
      { path: BRANCHES, line: 7, call: "spawnSync" },
    ]);
    const problems = waitProblems([...waits, ...listedWaits()], LISTED_WAITS);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/^src\/core\/workspace\/branches\.ts:4: execFileSync /);
  });

  it("reads only code: a call a comment, a string or a template's words name is no call", () => {
    const text = [
      "// execSync would hold the main thread here.",
      "/** Never spawnSync: the window freezes. */",
      'const advice = "use execFile, not execFileSync";',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the source text of a template
      "const line = `execSync is refused ${advice.length} times`;",
      "const worker = String.raw`require('node:child_process').execSync('true')`;",
    ].join("\n");
    expect(waitsIn("src/core/advice.ts", text)).toEqual([]);
    // Code inside a template's ${...} is code.
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the source text of a template
    expect(waitsIn("src/core/advice.ts", "const out = `${execSync('true')}`;")).toEqual([
      { path: "src/core/advice.ts", line: 1, call: "execSync" },
    ]);
  });

  it("drops a listed file that no longer waits, and a listing with no reason", () => {
    expect(waitProblems([], { [INSTALLATION]: "a reason" })).toEqual([
      `scripts/main-thread-waits.ts: LISTED_WAITS holds ${INSTALLATION}, which no longer waits on another program; remove the entry`,
    ]);
    const waits = waitsIn(INSTALLATION, installation);
    expect(waitProblems(waits, { [INSTALLATION]: " " })).toEqual([
      `scripts/main-thread-waits.ts: ${INSTALLATION} is listed with no reason`,
    ]);
  });

  /**
   * The captain's zero-tolerance spec (section 6): a synchronous read of the
   * file system in a file that names the home folder holds the main thread
   * when macOS holds the folder it reads, so it is refused unless recorded.
   */
  it("refuses a synchronous read in an unrecorded file that names the home folder", () => {
    const SCAN = "src/core/workspace/scan.ts";
    const text = [
      'import { readdirSync, statSync } from "node:fs";',
      'import { homedir } from "node:os";',
      "export const children = () => readdirSync(homedir());",
      "export const isFolder = (path: string) => statSync(path).isDirectory();",
    ].join("\n");
    const reads = readsIn(SCAN, text);
    expect(reads).toEqual([
      { path: SCAN, line: 3, call: "readdirSync" },
      { path: SCAN, line: 4, call: "statSync" },
    ]);
    const problems = readProblems(reads, {}, {});
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(
      /^src\/core\/workspace\/scan\.ts: 2 file-system reads \(lines 3, 4\) that scripts\/main-thread-waits\.ts does not record\. .*namedPath/,
    );
    // Judged with what it reads, the same file passes.
    expect(
      readProblems(reads, { [SCAN]: { calls: 2, why: "reads only the app's own folders" } }, {}),
    ).toEqual([]);
  });

  /**
   * The engine looks at a path a crewmate, the first mate or a person names
   * through namedPath before it reads it, and the wait check refuses a new
   * read anywhere in the engine, since a file need not name the home folder
   * to be handed a path in Documents. Both shapes are the engine's before the
   * outside reader: the feedback body file read on the main thread, and a
   * handed-on file read on the threads every file read shares.
   */
  it("refuses a read in a file that never names the home folder, waiting or not", () => {
    const FEEDBACK = "src/core/axi/feedbackBody.ts";
    const feedback = [
      'import { readFileSync, statSync } from "node:fs";',
      'import { isAbsolute, resolve } from "node:path";',
      "export function bodyOf(named: string, cwd: string, most: number): string | undefined {",
      '  const path = isAbsolute(named) ? named : resolve(cwd || ".", named);',
      "  if (statSync(path).size > most) return undefined;",
      '  return readFileSync(path, "utf8");',
      "}",
    ].join("\n");
    expect(readsIn(FEEDBACK, feedback)).toEqual([
      { path: FEEDBACK, line: 5, call: "statSync" },
      { path: FEEDBACK, line: 6, call: "readFileSync" },
    ]);
    const HANDOVER = "src/core/tasks/handedOn.ts";
    const handover = [
      'import { copyFile, mkdir, realpath, stat } from "node:fs/promises";',
      'import { join } from "node:path";',
      "export async function handOn(path: string, to: string): Promise<number> {",
      "  await mkdir(to, { recursive: true });",
      "  const real = await realpath(path);",
      "  const info = await stat(real);",
      '  await copyFile(real, join(to, "kept"));',
      "  return info.size;",
      "}",
    ].join("\n");
    const reads = readsIn(HANDOVER, handover);
    expect(reads).toEqual([
      { path: HANDOVER, line: 5, call: "realpath" },
      { path: HANDOVER, line: 6, call: "stat" },
      { path: HANDOVER, line: 7, call: "copyFile" },
    ]);
    expect(readProblems(reads, {}, {})[0]).toMatch(
      /^src\/core\/tasks\/handedOn\.ts: 3 file-system reads \(lines 5, 6, 7\) that/,
    );
    // A comment naming a read is not one.
    const advice = [
      'import { existsSync } from "node:fs";',
      "// existsSync(named) would hold the main thread on a folder macOS holds.",
    ].join("\n");
    expect(readsIn("src/core/storage/seed.ts", advice)).toEqual([]);
  });

  it("finds a read under another name, through the whole module or promises, and never a write or a type", () => {
    const LOOK = "src/core/look.ts";
    const text = [
      'import fs, { readFile as load, writeFile, type Stats } from "node:fs/promises";',
      'import * as nodeFs from "node:fs";',
      'import { promises as files } from "node:fs";',
      'import type { Dirent } from "node:fs";',
      "export const a = (path: string) => load(path);",
      "export const b = (path: string) => fs.lstat(path);",
      "export const c = (path: string) => nodeFs.promises.readdir(path);",
      "export const d = (path: string) => files.realpath(path);",
      "export const e = (paths: string[]) => paths.filter(nodeFs.existsSync);",
      'export const f = (path: string) => writeFile(path, "");',
      'export const g = (path: string) => nodeFs.writeFileSync(path, "");',
      "export const h = (entry: { stat(): Stats; dirent?: Dirent }) => entry.stat();",
    ].join("\n");
    expect(readsIn(LOOK, text)).toEqual([
      { path: LOOK, line: 5, call: "readFile" },
      { path: LOOK, line: 6, call: "lstat" },
      { path: LOOK, line: 7, call: "readdir" },
      { path: LOOK, line: 8, call: "realpath" },
      { path: LOOK, line: 9, call: "existsSync" },
    ]);
  });

  it("counts a read handed over by reference, never a key or a type query of the same name", () => {
    // The shape of the file operations the app hands Pi's ls (src/core/pi/crewFileTools.ts).
    const OPS = "src/core/pi/ops.ts";
    const text = [
      'import { lstat, readdir, stat } from "node:fs/promises";',
      "type Ops = { stat: typeof stat; readdir: typeof readdir };",
      "export const ops: Ops = {",
      "  readdir,",
      "  stat: async (path: string) => ((await lstat(path)).isSymbolicLink() ? stat(path) : lstat(path)),",
      "};",
      "export const pick = (link: boolean) => (link ? lstat : stat);",
    ].join("\n");
    expect(readsIn(OPS, text).map(({ line, call }) => [line, call])).toEqual([
      [4, "readdir"],
      [5, "lstat"],
      [5, "lstat"],
      [5, "stat"],
      [7, "lstat"],
      [7, "stat"],
    ]);
  });

  it("finds a read through plainFs, original-fs or a module loaded at run time, never a type import", () => {
    // The shapes the folder move and a closed task's cleanup read through (src/core/plainFs.ts).
    const MOVE = "src/core/folderMove/walk.ts";
    const text = [
      'import { lstat as look, mkdir } from "../plainFs";',
      'import { readdir } from "original-fs";',
      'import { createRequire } from "node:module";',
      'const plain = createRequire(import.meta.url)("node:fs");',
      'const again = require("fs");',
      "export const a = (path: string) => look(path);",
      "export const b = (path: string) => readdir(path);",
      'export const c = async (path: string) => (await import("node:fs/promises")).readFile(path);',
      "export const d = (path: string) => mkdir(path);",
      'export const e = (entries: import("node:fs").Dirent[]) => entries.length;',
      'export const f = (path: string) => require("node:fs").readFileSync(path);',
      'export const g = (path: string) => require("node:fs").promises.readFile(path);',
      'export const h = (path: string) => createRequire(import.meta.url)("node:fs").statSync(path);',
    ].join("\n");
    expect(readsIn(MOVE, text).map(({ line, call }) => [line, call])).toEqual([
      [4, "a loaded fs module"],
      [5, "a loaded fs module"],
      [6, "lstat"],
      [7, "readdir"],
      [8, "a loaded fs module"],
      [11, "a loaded fs module"],
      [12, "a loaded fs module"],
      [13, "a loaded fs module"],
    ]);
  });

  it("reads a regular expression as one, so a quote, a backtick or a slash in it hides no later read", () => {
    // A shell word's quoting as src/main/startAtBoot.ts writes it, which once hid every read below it.
    const WORDS = "src/core/workspace/shellWords.ts";
    const text = [
      'import { readdirSync, statSync } from "node:fs";',
      "/** One word as a shell reads it: quoted where it has a character the shell reads. */",
      "function shellWord(word: string): string {",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the source text of a template
      "  return /^[\\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, \"'\\\\''\")}'`;",
      "}",
      "export function share(size: number, path: string): number {",
      "  return size / statSync(path).size;",
      "}",
      "const FENCE = /^`{3}/;",
      "const host = (url: string) => /^https?:\\/\\/([^/]+)/.exec(url)?.[1];",
      "export const kept = (path: string) => (FENCE.test(path) ? [] : readdirSync(path));",
    ].join("\n");
    expect(readsIn(WORDS, text).map(({ line, call }) => [line, call])).toEqual([
      [7, "statSync"],
      [11, "readdirSync"],
    ]);
  });

  it("refuses a read past a file's recorded count, judged or not, and asks a count that fell to be lowered", () => {
    // Each file's own code, with one read more.
    const plus = (path: string) =>
      readsIn(
        path,
        [
          'import { statSync as peek } from "node:fs";',
          readFileSync(path, "utf8"),
          "export const sizeOf = (named: string) => peek(named).size;",
        ].join("\n"),
      );
    const JUDGED = "src/core/helper/run.ts";
    const judged = JUDGED_READS[JUDGED]?.calls ?? 0;
    const judgedReads = plus(JUDGED);
    expect(judgedReads).toHaveLength(judged + 1);
    expect(readProblems(judgedReads, { [JUDGED]: { calls: judged, why: "its own" } }, {})).toEqual([
      expect.stringMatching(
        new RegExp(
          `^src/core/helper/run\\.ts: ${judged + 1} file-system reads \\(lines .*\\), ${judged} judged\\. .*namedPath`,
        ),
      ),
    ]);
    const UNJUDGED = "src/core/axi/channel.ts";
    const before = UNJUDGED_READS[UNJUDGED] ?? 0;
    const unjudgedReads = plus(UNJUDGED);
    expect(readProblems(unjudgedReads, {}, { [UNJUDGED]: before })).toEqual([
      expect.stringMatching(
        new RegExp(
          `^src/core/axi/channel\\.ts: ${before + 1} file-system reads \\(lines .*\\), ${before} when the check began, and nobody has judged them\\.`,
        ),
      ),
    ]);
    const own = readsIn(UNJUDGED, readFileSync(UNJUDGED, "utf8"));
    expect(readProblems(own, {}, { [UNJUDGED]: before + 1 })).toEqual([
      `scripts/main-thread-waits.ts: UNJUDGED_READS records ${before + 1} reads for ${UNJUDGED}, which makes ${before}; lower it to ${before}`,
    ]);
  });

  it("drops an entry whose file no longer reads, a judged file with no reason, and a file in both lists", () => {
    const GONE = "src/core/storage/gone.ts";
    expect(readProblems([], {}, { [GONE]: 2 })).toEqual([
      `scripts/main-thread-waits.ts: UNJUDGED_READS holds ${GONE}, which no longer reads the file system; remove the entry`,
    ]);
    const reads = [{ path: GONE, line: 1, call: "existsSync" }];
    expect(readProblems(reads, { [GONE]: { calls: 1, why: " " } }, { [GONE]: 1 })).toEqual([
      `scripts/main-thread-waits.ts: ${GONE} is judged with no reason`,
      `scripts/main-thread-waits.ts: ${GONE} is in both JUDGED_READS and UNJUDGED_READS; remove it from UNJUDGED_READS`,
    ]);
  });

  /**
   * The captain's zero-tolerance spec: every folder read outside the app's
   * own folders, project search and setup among them, runs in a helper killed
   * after 3 seconds.
   */
  it("keeps project search and setup free of reads in the engine, so neither list holds them", () => {
    for (const path of [
      "src/core/workspace/projectLocator.ts",
      "src/core/workspace/projectSetups.ts",
    ]) {
      expect(readsIn(path, readFileSync(path, "utf8"))).toEqual([]);
      expect(Object.keys(JUDGED_READS)).not.toContain(path);
      expect(Object.keys(UNJUDGED_READS)).not.toContain(path);
    }
  });

  it("reads the code the main process runs, never the window's, a preload's or a test", () => {
    expect(readsFile("src/core/services.ts")).toBe(true);
    expect(readsFile("src/main/host/macInstallation.ts")).toBe(true);
    expect(readsFile("src/shared/forge.ts")).toBe(true);
    expect(readsFile("src/renderer/src/app/HomeScreen.tsx")).toBe(false);
    expect(readsFile("src/preload/index.ts")).toBe(false);
    expect(readsFile("src/core/freeze/freezeRecorder.test.ts")).toBe(false);
  });
});

// docs/freeze-recorder.md: the wait rule also covers disk waits and blocking utility stops.
describe("main-thread file and utility waits", () => {
  const path = "src/core/helper/serviceLifecycle.ts";

  it("reads callback values and template expressions after a quote in a regex, not worker text or types", () => {
    const source = [
      'import { existsSync as exists, statSync } from "node:fs";',
      'import * as fs from "node:fs";',
      'const quoted = /["`]/;',
      "type Facts = ReturnType<typeof statSync>;",
      "const worker = String.raw`fs.statSync(path)`;",
      "const found = paths.filter(exists);",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the fixture is TypeScript source
      "const label = `size ${fs.statSync(path).size}`;",
      "const access = vault.accessSync(account.id);",
      'const { readFileSync: read } = require("node:fs");',
      "const body = read(file);",
    ].join("\n");
    expect(scan(path, source).files).toEqual([
      { path, line: 6, call: "existsSync" },
      { path, line: 7, call: "statSync" },
      { path, line: 10, call: "readFileSync" },
    ]);
  });

  // INF-16581: a split that moves references into another file adds none, so
  // the rise is the change's total, counted in its base's code.
  it("accepts only exact file counts whose total does not grow against the base's code", () => {
    const moves = "src/core/helper/serviceMoves.ts";
    const references = new Map<string, Wait[]>();
    const refs = (file: string, count: number) => {
      const key = `${file}:${count}`;
      if (!references.has(key))
        references.set(
          key,
          scan(
            file,
            'import { rmSync } from "node:fs";\n' +
              "rmSync(file, { force: true });\n".repeat(count),
          ).files,
        );
      return references.get(key) ?? [];
    };
    const counts = [0, 1, 2];
    for (const before of counts)
      for (const movesBefore of counts)
        for (const listed of counts)
          for (const movesListed of counts)
            for (const actual of counts)
              for (const movesActual of counts) {
                const ledger = {
                  ...(listed ? { [path]: listed } : {}),
                  ...(movesListed ? { [moves]: movesListed } : {}),
                };
                const problems = fileProblems(
                  [...refs(path, actual), ...refs(moves, movesActual)],
                  ledger,
                  [...refs(path, before), ...refs(moves, movesBefore)],
                );
                const counted = { before, movesBefore, listed, movesListed, actual, movesActual };
                expect(problems.length === 0, JSON.stringify(counted)).toBe(
                  actual === listed &&
                    movesActual === movesListed &&
                    actual + movesActual <= before + movesBefore,
                );
              }
  });

  it("leaves the link judgment off the ledger, and refuses a read there that follows a link", () => {
    // The re-landed freeze fix: a caller that already reads on this thread judges a link with lstat and readlink, which do not follow it.
    const judgment = "src/core/insideFolder.ts";
    const allowed = scan(
      judgment,
      'import { lstatSync, readlinkSync } from "node:fs";\n' +
        "lstatSync(path);\nreadlinkSync(path);\n",
    ).files;
    expect(fileProblems(allowed, {}, allowed)).toEqual([]);
    const following = scan(
      judgment,
      'import { lstatSync, readlinkSync, statSync } from "node:fs";\n' +
        "lstatSync(path);\nreadlinkSync(path);\nstatSync(path);\n",
    ).files;
    expect(fileProblems(following, {}, following).join("\n")).toContain("statSync");
    expect(fileProblems(allowed, { [judgment]: 2 }, allowed).join("\n")).toContain("stays off");
  });

  it("requires each utility process to be the child whose stop is wrapped", () => {
    for (const receiver of ["utilityProcess", "electron.utilityProcess", "helper"]) {
      for (const access of [".fork", '["fork"]']) {
        const call = `${receiver}${access}(entryPath, [])`;
        for (const [expression, refused] of [
          [call, true],
          [`stopsWithoutWaiting(${call})`, false],
          [`stopsWithoutWaiting(other, ${call})`, true],
          [`stopsWithoutWaiting(start(${call}))`, true],
        ] as const) {
          const source = `import { utilityProcess as helper } from "electron"; const child = ${expression};`;
          expect(scan("src/main/host/sqlProcess.ts", source).forks.length, expression).toBe(
            refused ? 1 : 0,
          );
        }
      }
    }
  });
});

/** Waits spend little CPU, so the freeze journey alone cannot refuse them (docs/freeze-recorder.md). */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { baseRef } from "./check-changed.ts";

/** The code the main process runs; the window's own code and tests are not it. */
export const MAIN_PROCESS_ROOTS = ["src/main", "src/core", "src/shared"] as const;

/** Node's calls that wait on another program on the calling thread. */
export const WAIT_CALLS = ["execSync", "execFileSync", "spawnSync"] as const;

/**
 * Node's file-system calls that look at a path to read it, waiting or not
 * (`node:fs`, `node:fs/promises`). Writes and calls on an open file are not
 * counted (docs/outside-reads.md, "Not covered").
 */
export const READ_CALLS = [
  "access",
  "accessSync",
  "copyFile",
  "copyFileSync",
  "cp",
  "cpSync",
  "createReadStream",
  "exists",
  "existsSync",
  "glob",
  "globSync",
  "lstat",
  "lstatSync",
  "open",
  "openAsBlob",
  "openSync",
  "opendir",
  "opendirSync",
  "readFile",
  "readFileSync",
  "readdir",
  "readdirSync",
  "readlink",
  "readlinkSync",
  "realpath",
  "realpathSync",
  "stat",
  "statSync",
  "statfs",
  "statfsSync",
  "watch",
  "watchFile",
] as const;

export const LISTED_WAITS: Record<string, string> = {
  "src/core/storage/privateCopy.ts":
    "clones the database with /bin/cp -c, a local call that answers in a few milliseconds; the saved-data check is synchronous by design (it refuses before any writer opens the record) and copied the whole file on this thread before",
  "src/main/host/macInstallation.ts":
    "reads one extended attribute of the app's own bundle with /usr/bin/xattr, a local read that answers at once; the Mac update controller needs it before its first check",
};

/** A file whose reads someone judged: how many it makes, and what they look at. */
export type JudgedReads = { calls: number; why: string };

/**
 * Each file whose every read looks only at the app's own folders, a fixed
 * place of the system or a program, or a path `namedPath` or a text refusal
 * dealt with first, with why.
 */
export const JUDGED_READS: Record<string, JudgedReads> = {
  "src/core/claude/claudeCli.ts": {
    calls: 3,
    why: "lists nvm's version folders in the home folder, reads the SDK's own manifest and checks the found program's file for its version cache; it looks for the program through userBin's isExecutable, which answers for a file in a folder a run's settings file names from a helper's look (lookAtSettingsPath)",
  },
  "src/main/app.ts": {
    calls: 2,
    why: "polls the file a development run's hold setting names (RUN_NOTE_HOLD and the windowless holds), which the app's own journeys set; a packaged app never reads it",
  },
  "src/core/axi/captainCommands.ts": {
    calls: 3,
    why: "reads the --file or --input a crew command names, in that command's own process, never the engine's",
  },
  "src/core/session/personalResources.ts": {
    calls: 2,
    why: "reads the person's instruction file at its fixed names in the home folder (AGENTS.md, .claude/CLAUDE.md, .codex/AGENTS.md) and the SKILL.md of each skill in .agents/skills, .claude/skills or a turned-on Claude Code plugin; no path a person or model names",
  },
  "src/core/homeMove/wiring.ts": {
    calls: 3,
    why: "reads the app's own data folders and the working copies a project's move already holds",
  },
  "src/core/workspace/repoRegistry.ts": {
    calls: 10,
    why: "reads the fleet root's own index links, a project's own folder once added, and the saved projects folder's names right after a helper found it answering; every folder a person or model names, and the saved projects folder itself, is read in a helper first (docs/outside-reads.md)",
  },
  "src/core/knowledge/sources.ts": {
    calls: 3,
    why: "looks at a cited path inside a working copy one component at a time, never following a link, after judging the working copy's own place by its text, so no read leaves the working copy or enters a place never read",
  },
  "src/core/helper/run.ts": { calls: 1, why: "checks the helper's own data folder for a saved sign-in" },
  "src/main/startAtBootContext.ts": { calls: 1, why: "checks the app's own start-at-boot stand-in" },
  "src/core/plainFs.ts": {
    calls: 2,
    why: "loads the file system without Electron's asar reading; each read through it is counted where its callers use it",
  },
  "src/main/runSettings.ts": {
    calls: 1,
    why: "reads the settings file run or start-at-boot --settings names before the app is ready, when no helper can start yet; a path in a place never read, the file's or a folder its path names, is refused by its text first",
  },
  "src/main/reset/atStart.ts": { calls: 1, why: "lists the app's own data folders beside this one at start" },
  "src/core/antigravity/agyExecutable.ts": {
    calls: 1,
    why: "lists /Applications and ~/Applications for the Antigravity app; it looks for the program through userBin's isExecutable, which answers for a file in a folder a run's settings file names from a helper's look (lookAtSettingsPath)",
  },
  "src/core/outsideReads/outsideOps.ts": {
    calls: 7,
    why: "the outside-read helper's own reads, run in the helper process the engine kills 3 seconds after it starts (outsideReadProcess.ts); the engine runs them itself only through a reader built with no spawner, and the home engine and a computer that runs work each name one that starts helpers (setOutsideReader)",
  },
  "src/core/outsideReads/namedPath.ts": {
    calls: 3,
    why: "looks at a path inside one of the app's own folders (a working copy or card folder) one part at a time without following a link, after judging by its text that it stays inside; a link, or a path that leaves the folder, goes to the helper",
  },
  "src/core/outsideReads/droppedPlaces.ts": {
    calls: 1,
    why: "resolves the home folder itself, which macOS never holds behind a privacy question, and nothing inside it",
  },
  "src/core/files/fileReach.ts": {
    calls: 5,
    why: "stats and opens its own set-aside copies in the app's staging folder, and stats and resolves the places it guards (the app's sign-in and key folders, ~/.pi, the keychain folders and the person's private folders), fixed places the engine names, leaving out each place never read; a path a crewmate names is looked at only in the outside reader",
  },
  "src/core/pi/crewFileTools.ts": {
    calls: 5,
    why: "for a crewmate's ls of a folder inside the working copy with no link on the way, or one the outside reader looked at, stats and lists that folder and looks at each entry and a link's own text without following them, following a link only to a target inside the working copy with no link on the way and handing any other to the helper",
  },
  "src/core/pi/fencedTools.ts": {
    calls: 7,
    why: "reads, stats and lists only a path the working-copy fence (outsideWorkingCopy) let through first: inside the working copy with no link on the way, or resolved inside it by the helper",
  },
  "src/core/pi/cardFiles.ts": {
    calls: 5,
    why: "stats and copies a card's file only after the outside reader's inspect answered for its real path (inspectCardFile), and stats the kept copy in the app's own card-file folder and opens it to read its kind",
  },
  "src/core/personal/panelKeptFiles.ts": {
    calls: 5,
    why: "lists, opens and reads the kept copies and their index in the app's own panel-files folder; a file a panel keeps is looked at only by the outside reader's inspect (inspectCardFile) and opened only in the set-aside step",
  },
  "src/core/integrations/providers/mcp/mcpNamedProgram.ts": {
    calls: 1,
    why: "checks that a program an MCP server's line names is executable, at the real path the outside reader's inspect answered for (lookedProgram)",
  },
};

export type Wait = { path: string; line: number; call: string };

export function readsFile(path: string): boolean {
  return (
    MAIN_PROCESS_ROOTS.some((root) => path.startsWith(`${root}/`)) &&
    /\.tsx?$/.test(path) &&
    !/\.test\.tsx?$/.test(path)
  );
}

const syncFiles = new Set(Object.keys(fs).filter((name) => name.endsWith("Sync")));
const ledgerPath = "scripts/main-thread-files.json";
type Counts = Record<string, number>;

export function scan(path: string, text: string) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const waits: Wait[] = [];
  const files: Wait[] = [];
  const forks: Wait[] = [];
  // AccountVault.accessSync has the same name as a file call but reads cached account data.
  const fileModules = new Set<string>();
  const fileImports = new Set<string>();
  const isFs = (name: string) => name === "node:fs" || name === "fs";
  const aliases = new Map<string, string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const fromFs =
      ts.isStringLiteral(statement.moduleSpecifier) && isFs(statement.moduleSpecifier.text);
    const clause = statement.importClause;
    if (clause?.isTypeOnly) continue;
    if (fromFs && clause?.name) fileModules.add(clause.name.text);
    const bindings = clause?.namedBindings;
    if (fromFs && bindings && ts.isNamespaceImport(bindings)) fileModules.add(bindings.name.text);
    if (bindings && ts.isNamedImports(bindings))
      for (const item of bindings.elements) {
        if (item.isTypeOnly) continue;
        if (fromFs) fileImports.add(item.name.text);
        if (item.propertyName) aliases.set(item.name.text, item.propertyName.text);
      }
  }
  function nameOf(node: ts.Node): string | undefined {
    if (ts.isIdentifier(node)) return aliases.get(node.text) ?? node.text;
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
    if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression))
      return node.argumentExpression.text;
    return undefined;
  }
  function fileModule(node: ts.Node): boolean {
    if (ts.isIdentifier(node)) return fileModules.has(node.text);
    if (!ts.isCallExpression(node) || nameOf(node.expression) !== "require") return false;
    const arg = node.arguments[0];
    return !!arg && ts.isStringLiteral(arg) && isFs(arg.text);
  }
  function fileReference(node: ts.Node): boolean {
    if (ts.isIdentifier(node)) return fileImports.has(node.text);
    return (
      (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
      fileModule(node.expression)
    );
  }
  function wrapped(node: ts.Node): boolean {
    const fork = node.parent;
    const wrapper = fork.parent;
    return (
      ts.isCallExpression(fork) &&
      fork.expression === node &&
      ts.isCallExpression(wrapper) &&
      wrapper.arguments[0] === fork &&
      nameOf(wrapper.expression) === "stopsWithoutWaiting"
    );
  }
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return;
    if (ts.isVariableDeclaration(node) && node.initializer && fileModule(node.initializer)) {
      if (ts.isIdentifier(node.name)) fileModules.add(node.name.text);
      if (ts.isObjectBindingPattern(node.name)) {
        for (const binding of node.name.elements) {
          if (!ts.isIdentifier(binding.name)) continue;
          fileImports.add(binding.name.text);
          if (binding.propertyName && ts.isIdentifier(binding.propertyName))
            aliases.set(binding.name.text, binding.propertyName.text);
        }
        return;
      }
    }
    const parent = node.parent;
    if (parent && ts.isPropertyAccessExpression(parent) && parent.name === node) return;
    const call = nameOf(node);
    if (call) {
      const record = () => ({
        path,
        line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        call,
      });
      if (WAIT_CALLS.some((name) => name === call)) waits.push(record());
      // A callback like paths.filter(existsSync) blocks just like a direct call.
      if (!path.startsWith("src/shared/") && syncFiles.has(call) && fileReference(node))
        files.push(record());
      if (
        call === "fork" &&
        (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
        nameOf(node.expression) === "utilityProcess" &&
        !wrapped(node)
      )
        forks.push(record());
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return { waits, files, forks };
}

export function waitsIn(path: string, text: string): Wait[] {
  return scan(path, text).waits;
}

function fileCounts(files: Wait[]): Counts {
  const counts: Counts = {};
  for (const { path } of files) counts[path] = (counts[path] ?? 0) + 1;
  return counts;
}

/**
 * The link judgment for a caller that already reads on this thread and cannot
 * wait. `lstatSync` and `readlinkSync` do not follow a link, so a folder macOS
 * holds cannot hold them. They stay off the shrink ledger and out of the
 * total: recording them would be a new synchronous read, and removing them
 * would put the judgment back on a call that follows the link.
 */
const LINK_JUDGMENT = "src/core/insideFolder.ts";

/**
 * `base` is the references the change's base holds in its code, not in its
 * list: a held batch's version lists counts its combined code does not hold.
 * The rise is a total, so a split that moves references between files passes.
 */
export function fileProblems(files: Wait[], ledger: Counts, base: readonly Wait[]): string[] {
  const problems: string[] = [];
  const counted = (list: readonly Wait[]) => list.filter((file) => file.path !== LINK_JUDGMENT);
  const now = counted(files);
  const then = counted(base);
  const byPath = fileCounts(now);
  const lines = (path: string) =>
    now
      .filter((file) => file.path === path)
      .map(({ line, call }) => line + ":" + call)
      .join(", ");
  if (now.length > then.length) {
    const before = fileCounts(then);
    const rose = Object.entries(byPath)
      .filter(([path, count]) => count > (before[path] ?? 0))
      .map(([path, count]) => `${path} from ${before[path] ?? 0} to ${count} (${lines(path)})`);
    problems.push(
      `the change adds synchronous file references, ${then.length} at its base and ${now.length} now; moving references between files, as a split does, adds none, so use asynchronous I/O or a worker for the new ones. Check ${rose.join("; ")}`,
    );
  }
  const seen = new Set([...Object.keys(ledger), ...Object.keys(byPath)]);
  if (files.some((file) => file.path === LINK_JUDGMENT)) seen.add(LINK_JUDGMENT);
  for (const path of seen) {
    if (path === LINK_JUDGMENT) {
      const listed = ledger[path] ?? 0;
      if (listed !== 0)
        problems.push(
          `${path}: stays off ${ledgerPath}; its lstatSync and readlinkSync do not follow a link and are not a counted read`,
        );
      const calls = files.filter((file) => file.path === path);
      const names = calls.map((file) => file.call).sort();
      if (names.join(",") !== "lstatSync,readlinkSync")
        problems.push(
          `${path}: only one lstatSync and one readlinkSync, which do not follow a link, stay off the ledger; found ${
            calls.map(({ line, call }) => `${line}:${call}`).join(", ") || "none"
          }`,
        );
      continue;
    }
    const count = byPath[path] ?? 0;
    const listed = ledger[path] ?? 0;
    if (count > listed)
      problems.push(
        `${path}: ${count} synchronous file references, ${listed} listed; list ${count} in ${ledgerPath} when the change moved them from another file or its base already held them, otherwise use asynchronous I/O or a worker. Check ${lines(path)}`,
      );
    else if (count !== listed || count === 0)
      problems.push(
        `${path}: ${count ? `lower the count to ${count}` : "remove the entry"} in ${ledgerPath}`,
      );
  }
  return problems;
}

/**
 * The file references `commit`'s code holds: each main-process file the
 * working tree changes against it, read at `commit`, and the rest as `files`
 * found them now.
 */
export function baseReferences(root: string, commit: string, files: readonly Wait[]): Wait[] {
  const git = (args: string[], input?: string) =>
    execFileSync("git", args, { cwd: root, input, maxBuffer: 256 * 1024 * 1024 });
  const named = (args: string[]) => git(args).toString("utf8").split("\0").filter(readsFile);
  // `git diff <commit>` compares the working tree, so uncommitted edits count
  // as `pnpm check:changed` measures them; a new file git does not track yet
  // only `ls-files --others` names.
  const touched = new Set([
    ...named(["diff", "--name-only", "-z", "--no-renames", commit, "--", ...MAIN_PROCESS_ROOTS]),
    ...named(["ls-files", "-z", "--others", "--exclude-standard", "--", ...MAIN_PROCESS_ROOTS]),
  ]);
  const references = files.filter((file) => !touched.has(file.path));
  if (!touched.size) return references;
  const out = git(["cat-file", "--batch"], [...touched].map((path) => `${commit}:${path}\n`).join(""));
  let at = 0;
  for (const path of touched) {
    const end = out.indexOf(10, at);
    // `<name> missing` for a file the base did not have, else `<id> blob <bytes>`.
    const header = out.toString("utf8", at, end).split(" ");
    at = end + 1;
    if (header[1] !== "blob") continue;
    const bytes = Number(header[2]);
    references.push(...scan(path, out.toString("utf8", at, at + bytes)).files);
    at += bytes + 1;
  }
  return references;
}

export function waitProblems(waits: readonly Wait[], listed: Record<string, string>): string[] {
  const problems: string[] = [];
  for (const wait of waits)
    if (listed[wait.path] === undefined)
      problems.push(
        `${wait.path}:${wait.line}: ${wait.call} holds the app's main thread until the other program ends; use the asynchronous call, or, if the main thread truly cannot go on without the answer, list the file in LISTED_WAITS in scripts/main-thread-waits.ts with why`,
      );
  const waiting = new Set(waits.map((wait) => wait.path));
  for (const [path, why] of Object.entries(listed)) {
    if (!why.trim())
      problems.push(`scripts/main-thread-waits.ts: ${path} is listed with no reason`);
    if (!waiting.has(path))
      problems.push(
        `scripts/main-thread-waits.ts: LISTED_WAITS holds ${path}, which no longer waits on another program; remove the entry`,
      );
  }
  return problems;
}

/**
 * The text with every comment and the words of every string and regular
 * expression blanked to spaces, newlines kept, so a call is found only where
 * code makes it. A template's `${...}` stays code.
 */
export function codeOnly(text: string): string {
  const out = text.split("");
  const blank = (from: number, to: number) => {
    for (let at = from; at < to; at += 1) if (out[at] !== "\n") out[at] = " ";
  };
  // Each open template whose `${` is being read, by the brace depth it opened at.
  const templates: number[] = [];
  let depth = 0;
  let at = 0;
  const readTemplate = (start: number): number => {
    let cursor = start;
    while (cursor < text.length) {
      const char = text[cursor];
      if (char === "\\") cursor += 2;
      else if (char === "`") {
        blank(start, cursor);
        return cursor + 1;
      } else if (char === "$" && text[cursor + 1] === "{") {
        blank(start, cursor);
        templates.push(depth);
        depth += 1;
        return cursor + 2;
      } else cursor += 1;
    }
    blank(start, cursor);
    return cursor;
  };
  // A `/` opens a regular expression where a value is due: after an operator,
  // an opening bracket, a comma or a keyword. After a name, a number or a
  // closing bracket it divides.
  const regexMayStart = (slash: number): boolean => {
    let back = slash - 1;
    while (back >= 0 && /\s/.test(out[back] ?? "")) back -= 1;
    if (back < 0) return true;
    if (/[(,=:[!&|?{};+\-*%<>~^]/.test(out[back] ?? "")) return true;
    const word = /(?:^|[^\w$])([a-z]+)$/.exec(out.slice(Math.max(0, back - 11), back + 1).join(""));
    return /^(?:return|typeof|case|in|of|void|delete|throw|new|yield|await|else|do)$/.test(
      word?.[1] ?? "",
    );
  };
  while (at < text.length) {
    const char = text[at];
    const next = text[at + 1];
    if (char === "/" && next === "/") {
      const end = text.indexOf("\n", at);
      const stop = end < 0 ? text.length : end;
      blank(at, stop);
      at = stop;
    } else if (char === "/" && next === "*") {
      const end = text.indexOf("*/", at + 2);
      const stop = end < 0 ? text.length : end + 2;
      blank(at, stop);
      at = stop;
    } else if (char === "/" && regexMayStart(at)) {
      // Read to the closing `/`, which a character class does not close, so a
      // quote or a backtick inside opens no string.
      let cursor = at + 1;
      let inClass = false;
      while (cursor < text.length && text[cursor] !== "\n" && (inClass || text[cursor] !== "/")) {
        if (text[cursor] === "\\") cursor += 1;
        else if (text[cursor] === "[") inClass = true;
        else if (text[cursor] === "]") inClass = false;
        cursor += 1;
      }
      blank(at + 1, cursor);
      at = cursor + 1;
    } else if (char === '"' || char === "'") {
      let cursor = at + 1;
      while (cursor < text.length && text[cursor] !== char && text[cursor] !== "\n")
        cursor += text[cursor] === "\\" ? 2 : 1;
      blank(at + 1, cursor);
      at = cursor + 1;
    } else if (char === "`") {
      at = readTemplate(at + 1);
    } else if (char === "{") {
      depth += 1;
      at += 1;
    } else if (char === "}") {
      depth -= 1;
      at += 1;
      if (templates.length > 0 && templates.at(-1) === depth) {
        templates.pop();
        at = readTemplate(at);
      }
    } else at += 1;
  }
  return out.join("");
}

/** A static import, with the module it names read from the original text, since `codeOnly` blanks it. */
const IMPORT = /\bimport\s+(type\s+)?(?:([\w$]+)\s*,\s*)?(\{[^}]*\}|\*\s*as\s+[\w$]+|[\w$]+)\s*from\s*(["'])/g;
/** `fs` itself, Electron's `original-fs`, and the app's own `plainFs`, which hands either on. */
const FS_MODULE =
  /^(?:(?:node:)?fs(?:\/promises)?|original-fs|(?:\.{1,2}\/|@core\/)(?:[\w.-]+\/)*plainFs(?:\.ts)?)$/;
/** A module loaded at run time: `require(`, `import(`, or a `createRequire(...)(` call. */
const LOADED = /(?:(?<![\w$.])require|(?<![\w$.])import|\))\s*\(\s*(["'])/g;
const READ_NAMES: ReadonlySet<string> = new Set(READ_CALLS);

/**
 * The file-system reads a file's code makes: each use of a `READ_CALLS` name
 * imported from `node:fs`, `node:fs/promises`, `original-fs` or the app's
 * `plainFs`, under its own name or another, and each `READ_CALLS` member read
 * through a whole-module import or `promises`. A use need not be a call: a
 * read handed to other code by reference reads all the same. A module loaded
 * at run time (`require`, `createRequire`, `import()`) counts as one read
 * where it is loaded, since what the code then reads through it is not
 * followed.
 */
export function readsIn(path: string, text: string): Wait[] {
  const code = codeOnly(text);
  const names = new Map<string, string>();
  const modules = new Set<string>();
  const imports: [number, number][] = [];
  for (const match of code.matchAll(IMPORT)) {
    const from = match.index + match[0].length;
    const to = text.indexOf(match[4] ?? '"', from);
    if (!FS_MODULE.test(text.slice(from, to))) continue;
    imports.push([match.index, to]);
    if (match[1]) continue;
    if (match[2]) modules.add(match[2]);
    const clause = match[3] ?? "";
    if (clause.startsWith("*")) modules.add(clause.replace(/^\*\s*as\s+/, ""));
    else if (!clause.startsWith("{")) modules.add(clause);
    else
      for (const part of clause.slice(1, -1).split(",")) {
        const one = part.trim();
        if (!one || /^type\s/.test(one)) continue;
        const [name = "", local = name] = one.split(/\s+as\s+/).map((word) => word.trim());
        if (name === "promises") modules.add(local);
        else if (READ_NAMES.has(name)) names.set(local, name);
      }
  }
  const reads: Wait[] = [];
  const add = (at: number, call: string) => {
    if (!imports.some(([from, to]) => at >= from && at < to))
      reads.push({ path, line: code.slice(0, at).split("\n").length, call });
  };
  const word = (name: string) => name.replace(/\$/g, "\\$");
  // A key of an object or a type that shares a read's name names a slot, and
  // `typeof` asks the read's type; neither is the read.
  const notRead = (at: number, length: number) =>
    /typeof\s+$/.test(code.slice(Math.max(0, at - 12), at)) ||
    (/^\s*:(?!:)/.test(code.slice(at + length)) && /[{,;]\s*$/.test(code.slice(0, at)));
  for (const match of code.matchAll(LOADED)) {
    const from = match.index + match[0].length;
    const to = text.indexOf(match[1] ?? '"', from);
    // `import("node:fs").Dirent` names a type, since an imported module is awaited or
    // `.then`ed first; `require("node:fs").statSync` is a read.
    const typeOnly =
      match[0].startsWith("import") && /^\s*\)\s*\.\s*(?!then\b)[\w$]/.test(code.slice(to + 1));
    if (FS_MODULE.test(text.slice(from, to)) && !typeOnly) add(match.index, "a loaded fs module");
  }
  for (const [local, name] of names)
    for (const match of code.matchAll(new RegExp(`(?<![\\w$.])${word(local)}(?![\\w$])`, "g")))
      if (!notRead(match.index, local.length)) add(match.index, name);
  for (const module of modules)
    for (const match of code.matchAll(
      new RegExp(`(?<![\\w$.])${word(module)}\\s*\\.\\s*(?:promises\\s*\\.\\s*)?([\\w$]+)`, "g"),
    ))
      if (READ_NAMES.has(match[1] ?? "")) add(match.index, match[1] ?? "");
  return reads.sort((a, b) => a.line - b.line);
}

const lines = (reads: readonly Wait[]) =>
  `line${reads.length === 1 ? "" : "s"} ${reads.map((read) => read.line).join(", ")}`;

const NAMED_FIRST =
  "A path a crewmate, the first mate or a person names is looked at through namedPath (src/core/outsideReads/namedPath.ts) before the engine reads it, so a folder macOS holds behind a privacy question cannot hold the engine (docs/outside-reads.md)";

export function readProblems(
  reads: readonly Wait[],
  judged: Record<string, JudgedReads>,
  unjudged: Record<string, number>,
): string[] {
  const problems: string[] = [];
  const byFile = new Map<string, Wait[]>();
  for (const read of reads) byFile.set(read.path, [...(byFile.get(read.path) ?? []), read]);
  for (const [path, found] of byFile) {
    const count = found.length;
    const known = judged[path];
    const before = unjudged[path];
    if (known === undefined && before === undefined)
      problems.push(
        `${path}: ${count} file-system read${count === 1 ? "" : "s"} (${lines(found)}) that scripts/main-thread-waits.ts does not record. ${NAMED_FIRST}. If each read looks only at the app's own folders or at a path namedPath answered for, record the file in JUDGED_READS as { calls: ${count}, why } saying what it reads`,
      );
    else if (known !== undefined && count > known.calls)
      problems.push(
        `${path}: ${count} file-system reads (${lines(found)}), ${known.calls} judged. ${NAMED_FIRST}. If the new read looks only at the app's own folders, raise its calls in JUDGED_READS to ${count} and say in its why what it reads`,
      );
    else if (known === undefined && before !== undefined && count > before)
      problems.push(
        `${path}: ${count} file-system reads (${lines(found)}), ${before} when the check began, and nobody has judged them. ${NAMED_FIRST}. Once every read in the file looks only at the app's own folders or at a path namedPath answered for, move the file from UNJUDGED_READS to JUDGED_READS as { calls: ${count}, why } saying what they read`,
      );
  }
  const recorded = (list: string, path: string, calls: number) => {
    const count = byFile.get(path)?.length ?? 0;
    if (count === 0)
      problems.push(
        `scripts/main-thread-waits.ts: ${list} holds ${path}, which no longer reads the file system; remove the entry`,
      );
    else if (count < calls)
      problems.push(
        `scripts/main-thread-waits.ts: ${list} records ${calls} reads for ${path}, which makes ${count}; lower it to ${count}`,
      );
  };
  for (const [path, { calls, why }] of Object.entries(judged)) {
    if (!why.trim()) problems.push(`scripts/main-thread-waits.ts: ${path} is judged with no reason`);
    if (unjudged[path] !== undefined)
      problems.push(
        `scripts/main-thread-waits.ts: ${path} is in both JUDGED_READS and UNJUDGED_READS; remove it from UNJUDGED_READS`,
      );
    recorded("JUDGED_READS", path, calls);
  }
  for (const [path, calls] of Object.entries(unjudged))
    if (judged[path] === undefined) recorded("UNJUDGED_READS", path, calls);
  return problems;
}

/**
 * Each other file's count of reads, nobody having judged them. A file leaves
 * it for `JUDGED_READS` once someone judges its reads, its count drops as
 * reads go, and a read past its count is refused; a count rises only when
 * this check learns to see a read that was already there.
 */
export const UNJUDGED_READS: Record<string, number> = {
  "src/core/antigravity/antigravityAuth.ts": 1,
  "src/core/antigravity/antigravityFolder.ts": 9,
  "src/core/antigravity/antigravityRecord.ts": 3,
  "src/core/antigravity/antigravitySession.ts": 1,
  "src/core/attachments.ts": 4,
  "src/core/axi/appToolCommands.ts": 1,
  "src/core/axi/channel.ts": 2,
  "src/core/browser/evidenceFiles.ts": 1,
  "src/core/browser/keptPages.ts": 1,
  "src/core/browser/pageActions.ts": 2,
  "src/core/browser/pageStarts.ts": 2,
  "src/core/browser/privateSites.ts": 1,
  "src/core/browser/projectServer.ts": 1,
  "src/core/browser/webSignIns.ts": 4,
  "src/core/claude/claudeAccess.ts": 1,
  "src/core/claude/claudeAuth.ts": 2,
  "src/core/claude/claudeClientTools.ts": 4,
  "src/core/claude/claudePlugins.ts": 7,
  "src/core/claude/claudeProjectResources.ts": 2,
  "src/core/claude/claudeQuota.ts": 5,
  "src/core/claude/claudeRenewalRecord.ts": 1,
  "src/core/claude/claudeReporting.ts": 1,
  "src/core/claude/claudeShellFolder.ts": 1,
  "src/core/claude/claudeTranscript.ts": 14,
  "src/core/codex/savedReset.ts": 1,
  "src/core/computers/homeCopies.ts": 2,
  "src/core/connection/contractChanges.ts": 1,
  "src/core/connection/localDoor.ts": 2,
  "src/core/decisions/jev/jevKeyStore.ts": 2,
  "src/core/devices/farBuilds.ts": 1,
  "src/core/devices/firewall.ts": 2,
  "src/core/devices/firstMates.ts": 5,
  "src/core/devices/homeDevices.ts": 1,
  "src/core/devices/homeNumber.ts": 3,
  "src/core/devices/hostKey.ts": 2,
  "src/core/devices/identity.ts": 4,
  "src/core/devices/joinedHome.ts": 26,
  "src/core/devices/ownKey.ts": 4,
  "src/core/devices/pairing.ts": 2,
  "src/core/devices/pairingAbilities.ts": 2,
  "src/core/devices/pairingAdded.ts": 2,
  "src/core/devices/pairingFarewells.ts": 2,
  "src/core/devices/pairingHostTrust.ts": 2,
  "src/core/devices/pairingNames.ts": 2,
  "src/core/devices/pairingPackageUpdate.ts": 2,
  "src/core/devices/pairingPushRecords.ts": 10,
  "src/core/devices/pairingRecords.ts": 3,
  "src/core/devices/pairingSshRecords.ts": 2,
  "src/core/devices/pairingSystems.ts": 5,
  "src/core/devices/pairingWayBack.ts": 4,
  "src/core/devices/publishedBuilds.ts": 6,
  "src/core/devices/remoteLoginUbuntu.ts": 1,
  "src/core/dispatcher/cardMedia.ts": 5,
  "src/core/files/cardFileReads.ts": 1,
  "src/core/files/downloadsSave.ts": 6,
  "src/core/files/fileRouter.ts": 1,
  "src/core/files/pieces.ts": 1,
  "src/core/files/setAside.ts": 4,
  "src/core/folderMove/claudeSessions.ts": 4,
  "src/core/folderMove/copy.ts": 11,
  "src/core/folderMove/due.ts": 3,
  "src/core/folderMove/move.ts": 9,
  "src/core/folderMove/record.ts": 1,
  "src/core/folderMove/rewrite.ts": 8,
  "src/core/folderMove/takeOver.ts": 6,
  "src/core/folderMove/tree.ts": 8,
  "src/core/forge/releaseFile.ts": 2,
  "src/core/forge/signIns.ts": 11,
  "src/core/freeze/memoryRecorder.ts": 2,
  "src/core/helper/background.ts": 5,
  "src/core/helper/claudeFolders.ts": 1,
  "src/core/helper/cleanUp.ts": 6,
  "src/core/helper/connect.ts": 1,
  "src/core/helper/fromWindow.ts": 1,
  "src/core/helper/join.ts": 2,
  "src/core/helper/launcher.ts": 2,
  "src/core/helper/linuxStartup.ts": 1,
  "src/core/helper/lock.ts": 3,
  "src/core/helper/migrateConversations.ts": 11,
  "src/core/helper/outboxWriter.ts": 1,
  "src/core/helper/personalCopy.ts": 3,
  "src/core/helper/place.ts": 2,
  "src/core/helper/placedTasks.ts": 18,
  "src/core/helper/route.ts": 6,
  "src/core/helper/runAgent.ts": 13,
  "src/core/helper/runForce.ts": 13,
  "src/core/helper/serviceLifecycle.ts": 1,
  "src/core/helper/sourceBuild.ts": 7,
  "src/core/helper/toolCallbacks.ts": 2,
  "src/core/helper/update.ts": 2,
  "src/core/helper/updateTrial.ts": 17,
  "src/core/helper/windowsTask.ts": 5,
  "src/core/helper/workSetup.ts": 2,
  "src/core/helper/workingCopies.ts": 8,
  "src/core/homeMove/arriving.ts": 35,
  "src/core/homeMove/outgoing.ts": 9,
  "src/core/homeMove/packs.ts": 5,
  "src/core/homeMove/record.ts": 10,
  "src/core/homeMove/signInAgain.ts": 2,
  "src/core/homeMove/space.ts": 4,
  "src/core/insideFolder.ts": 4,
  "src/core/integrations/outsideDataFiles.ts": 9,
  "src/core/integrations/outsideReads.ts": 1,
  "src/core/integrations/panelAsks.ts": 1,
  "src/core/integrations/providers/google/movedKeys.ts": 2,
  "src/core/integrations/providers/google/store.ts": 3,
  "src/core/integrations/providers/inbox.ts": 9,
  "src/core/integrations/providers/mcp/store.ts": 4,
  "src/core/integrations/providers/standIn.ts": 1,
  "src/core/integrations/store.ts": 10,
  "src/core/knowledge/knowledgeService.ts": 1,
  "src/core/observe/observeService.ts": 3,
  "src/core/observe/transcriptSource.ts": 3,
  "src/core/orchestrator/changeContext.ts": 2,
  "src/core/orchestrator/changePresentations.ts": 4,
  "src/core/orchestrator/changePublication.ts": 1,
  "src/core/orchestrator/checkedOutHead.ts": 2,
  "src/core/orchestrator/crewBrief.ts": 1,
  "src/core/orchestrator/crewSessions.ts": 1,
  "src/core/orchestrator/firstmateEffort.ts": 1,
  "src/core/orchestrator/firstmateSeat.ts": 1,
  "src/core/orchestrator/githubGateway.ts": 2,
  "src/core/orchestrator/inPlaceWork.ts": 2,
  "src/core/orchestrator/leftoverBranches.ts": 1,
  "src/core/orchestrator/repositoryMoves.ts": 1,
  "src/core/orchestrator/ruleNotes.ts": 2,
  "src/core/orchestrator/settleService.ts": 1,
  "src/core/orchestrator/starts.ts": 2,
  "src/core/orchestrator/tagWaits.ts": 1,
  "src/core/orchestrator/taskMoves.ts": 2,
  "src/core/panels/panelLog.ts": 1,
  "src/core/personal/compiler.ts": 6,
  "src/core/personal/liveWorkspace.ts": 7,
  "src/core/personal/offPanelInventory.ts": 4,
  "src/core/personal/panelGraph.ts": 2,
  "src/core/personal/panelInstructions.ts": 1,
  "src/core/personal/panelLibrary.ts": 1,
  "src/core/personal/panelOutsideData.ts": 1,
  "src/core/personal/personalExtensions.ts": 9,
  "src/core/personal/sequencesSkill.ts": 3,
  "src/core/personal/skillText.ts": 2,
  "src/core/personal/workspace.ts": 5,
  "src/core/personal/workspaceSkills.ts": 9,
  "src/core/pi/accountVault.ts": 3,
  "src/core/pi/cardBodyFile.ts": 3,
  "src/core/pi/cardImages.ts": 20,
  "src/core/pi/changePresentation.ts": 6,
  "src/core/pi/customApiAccounts.ts": 1,
  "src/core/pi/customApiFileSource.ts": 4,
  "src/core/pi/piAccountBackend.ts": 2,
  "src/core/pi/piAuth.ts": 3,
  "src/core/pi/recordJoin.ts": 4,
  "src/core/pi/validationEvidence.ts": 18,
  "src/core/placed/diskBrake.ts": 2,
  "src/core/placed/diskFolders.ts": 4,
  "src/core/placed/diskOpenFiles.ts": 6,
  "src/core/placed/diskPauses.ts": 1,
  "src/core/placed/folderHolders.ts": 2,
  "src/core/placed/fseventsdAutoRestart.ts": 6,
  "src/core/placed/fseventsdReading.ts": 1,
  "src/core/placed/fseventsdRestart.ts": 1,
  "src/core/placed/loadLine.ts": 3,
  "src/core/placed/loopbackCaller.ts": 1,
  "src/core/placed/openFiles.ts": 3,
  "src/core/placed/placedCallbacks.ts": 1,
  "src/core/placed/placedCopies.ts": 5,
  "src/core/placed/placedLedger.ts": 6,
  "src/core/placed/placedSessions.ts": 2,
  "src/core/placed/placementFacts.ts": 2,
  "src/core/placed/recordCopy.ts": 7,
  "src/core/placed/sourceFiles.ts": 2,
  "src/core/placed/workingFolders.ts": 1,
  "src/core/plugins/homePlugins.ts": 1,
  "src/core/plugins/pluginInstaller.ts": 5,
  "src/core/plugins/pluginSource.ts": 2,
  "src/core/policy/managedPolicy.ts": 1,
  "src/core/policy/readPolicy.ts": 4,
  "src/core/privacy/appDataWatch.ts": 1,
  "src/core/prompts/contractVersion.ts": 1,
  "src/core/quota/fixture.ts": 2,
  "src/core/releaseNotes/startup.ts": 2,
  "src/core/releaseTracking.ts": 1,
  "src/core/removeWhole.ts": 2,
  "src/core/reset/finish.ts": 1,
  "src/core/reset/mark.ts": 1,
  "src/core/reset/projectGit.ts": 3,
  "src/core/reset/removals.ts": 1,
  "src/core/runNote.ts": 1,
  "src/core/runbooks/cardSections.ts": 7,
  "src/core/runbooks/runbookFiles.ts": 14,
  "src/core/runbooks/runbooks.ts": 20,
  "src/core/secrets/asks.ts": 1,
  "src/core/secrets/authority.ts": 6,
  "src/core/secrets/bring.ts": 1,
  "src/core/secrets/bringSource.ts": 4,
  "src/core/secrets/custody.ts": 4,
  "src/core/secrets/journal.ts": 7,
  "src/core/secrets/programBroker.ts": 3,
  "src/core/secrets/protected.ts": 1,
  "src/core/secrets/recipient.ts": 16,
  "src/core/secrets/recoveryHome.ts": 4,
  "src/core/secrets/recoveryStage.ts": 1,
  "src/core/secrets/vault.ts": 4,
  "src/core/selfSource/resolve.ts": 14,
  "src/core/session/followCompletions.ts": 2,
  "src/core/session/personalSet.ts": 10,
  "src/core/session/projectResources.ts": 4,
  "src/core/session/stagedPlugins.ts": 2,
  "src/core/session/stagingFolders.ts": 1,
  "src/core/standby/copyPacks.ts": 4,
  "src/core/standby/keeper.ts": 27,
  "src/core/standby/known.ts": 3,
  "src/core/standby/named.ts": 1,
  "src/core/standby/peers.ts": 11,
  "src/core/standby/sealedSecrets.ts": 3,
  "src/core/standby/stream.ts": 25,
  "src/core/standby/takeOver.ts": 18,
  "src/core/standby/wal.ts": 1,
  "src/core/storage/appendLog.ts": 2,
  "src/core/storage/db.ts": 2,
  "src/core/storage/knowledgeStore.ts": 1,
  "src/core/storage/moveLock.ts": 5,
  "src/core/storage/ownerOnly.ts": 2,
  "src/core/storage/privateCopy.ts": 1,
  "src/core/storage/retiredProfile.ts": 1,
  "src/core/storage/savedDataCompatibility.ts": 3,
  "src/core/storage/sessionCompletionStore.ts": 4,
  "src/core/storage/sessionReader.ts": 17,
  "src/core/storage/sessionRecordStore.ts": 14,
  "src/core/storage/sourceRunCopy.ts": 6,
  "src/core/storage/startAtLoginRecord.ts": 1,
  "src/core/storage/taskRecordMigrations.ts": 1,
  "src/core/tailscale/binary.ts": 2,
  "src/core/tailscale/clientDialer.ts": 2,
  "src/core/tailscale/tailscaleService.ts": 9,
  "src/core/tasks/crewActions.ts": 2,
  "src/core/tasks/evidenceFile.ts": 4,
  "src/core/tasks/handoverFiles.ts": 8,
  "src/core/tasks/keptFilesFolder.ts": 6,
  "src/core/tasks/keptFilesStore.ts": 1,
  "src/core/tasks/keptJobs.ts": 1,
  "src/core/tasks/leftBehind.ts": 3,
  "src/core/tasks/leftoverPrograms.ts": 2,
  "src/core/tasks/taskLeftovers.ts": 4,
  "src/core/tasks/taskStops.ts": 1,
  "src/core/tasks/taskTemp.ts": 16,
  "src/core/update/activeMark.ts": 1,
  "src/core/update/devStarter.ts": 2,
  "src/core/update/linuxInstall.ts": 3,
  "src/core/update/updateChannels.ts": 1,
  "src/core/update/updateDownload.ts": 1,
  "src/core/update/windowsInstall.ts": 1,
  "src/core/usageReport/sessionWords.ts": 1,
  "src/core/usageReport/usageConnection.ts": 1,
  "src/core/usageReport/usageReporter.ts": 1,
  "src/core/userBin.ts": 4,
  "src/core/utilityQos.ts": 1,
  "src/core/windowsGit.ts": 1,
  "src/core/workspace/artifacts.ts": 3,
  "src/core/workspace/bundles.ts": 3,
  "src/core/workspace/git.ts": 6,
  "src/core/workspace/projectChanges.ts": 1,
  "src/core/workspace/projectPage.ts": 2,
  "src/core/workspace/projectTags.ts": 2,
  "src/core/workspace/unmergedWork.ts": 3,
  "src/core/workspace/workMove.ts": 17,
  "src/core/workspace/workspaceService.ts": 16,
  "src/core/workspace/worktreePool.ts": 9,
  "src/main/besideRun.ts": 1,
  "src/main/cardOverlay.ts": 1,
  "src/main/compileCache.ts": 2,
  "src/main/frames/frameProtocol.ts": 3,
  "src/main/host/autostartEntry.ts": 1,
  "src/main/host/chrome/chromeEngine.ts": 2,
  "src/main/host/chrome/findChrome.ts": 1,
  "src/main/host/linuxFreshAuthentication.ts": 6,
  "src/main/host/macUpdates.ts": 2,
  "src/main/host/resourceMemory.ts": 1,
  "src/main/host/secretRecoveryFiles.ts": 4,
  "src/main/index.ts": 1,
  "src/main/ipc/savedCardFiles.ts": 3,
  "src/main/keyReminders.ts": 1,
  "src/main/linkCommand.ts": 3,
  "src/main/ownDisplay.ts": 4,
  "src/main/personWord.ts": 3,
  "src/main/refusedLaunch.ts": 4,
  "src/main/reset/outside.ts": 8,
  "src/main/reset/startAttempts.ts": 1,
  "src/main/runCommand.ts": 6,
  "src/main/runLife.ts": 1,
  "src/main/runStatus.ts": 1,
  "src/main/savedDataRefusal.ts": 1,
  "src/main/startAtBoot.ts": 12,
  "src/main/userDataDir.ts": 1,
  "src/main/voice/graphicsCard.ts": 2,
  "src/main/voice/voiceHelperEntry.ts": 1,
  "src/main/voice/voiceModelService.ts": 3,
  "src/main/voice/voiceProtocol.ts": 1,
};

function main(argv: readonly string[]): number {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  // Tracked files and new ones git does not ignore, as CI will read them.
  const paths = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...MAIN_PROCESS_ROOTS],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter(readsFile);
  const waits: Wait[] = [];
  const files: Wait[] = [];
  const problems: string[] = [];
  for (const path of paths) {
    const absolute = resolve(root, path);
    if (!fs.existsSync(absolute)) continue;
    const result = scan(path, fs.readFileSync(absolute, "utf8"));
    waits.push(...result.waits);
    files.push(...result.files);
    for (const fork of result.forks)
      problems.push(
        `${path}:${fork.line}: wrap utilityProcess.fork directly in stopsWithoutWaiting`,
      );
  }
  if (process.argv.includes("--list")) {
    console.log(JSON.stringify(fileCounts(files), null, 2));
    return 0;
  }
  const base = baseReferences(root, process.env.CHANGE_BASE || baseRef(root), files);
  const ledger = JSON.parse(fs.readFileSync(resolve(root, ledgerPath), "utf8"));
  problems.push(...waitProblems(waits, LISTED_WAITS), ...fileProblems(files, ledger, base));
  for (const problem of problems) console.error(problem);
  if (problems.length) {
    console.error(`main-thread waits: ${problems.length} out of step with the lists`);
    return 1;
  }
  console.log(
    `main-thread waits: ${waits.length} call(s) wait on another program, ${files.length} synchronous file references in ${Object.keys(ledger).length} files; all utility forks wrapped`,
  );
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv.slice(2));

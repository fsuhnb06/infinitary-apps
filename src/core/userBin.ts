import { execFile, spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, normalize, posix, sep, win32 } from "node:path";
import { foldsCase, placeKey } from "./outsideReads/placeKey";
import { hostPlatform, hostPlatformProfile } from "./platform";

/**
 * Finding a tool the person installed, from an app macOS opened from the
 * Dock or Finder. That launch inherits the login search path, which on a
 * stock Mac is only /usr/bin:/bin:/usr/sbin:/sbin, so Homebrew and the
 * other installers are invisible to a bare `execFile` of a program name.
 *
 * Claude's locator (`claudeCli.ts`) is the same rule for one client, with
 * its own homes and a version floor. This is the generic rung, so a later
 * tool can use it without knowing that client's name.
 */

/** A login shell can stall on a prompt; a lookup gets this and no more. */
export const SHELL_LOOKUP_TIMEOUT_MS = 3_000;

/**
 * Whether `path` is a file that may be run. One in a folder a run's settings
 * file names is answered from a helper's look instead (`settingsProgram`).
 */
export function isExecutable(path: string): boolean {
  const named = settingsProgram(path);
  if (named !== undefined) return named;
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * What a helper said of a file: a program the engine may start, and which
 * file it reaches (inode, size and change time); or none, `never` when it is
 * in or leads into a place never read.
 */
export type ProgramAnswer = { runs: true; identity: string } | { runs: false; never?: true };

/**
 * A helper's look at files, and at every entry of folders (`namedPrograms`,
 * outsideReads/namedPath.ts): its answers by the path as named, the names in
 * each folder it listed by the folder as ordered (none where nothing is
 * there), why it ended before answering for them all, when it did, and
 * `refused`, those words, when a folder is, or now leads into, a place never
 * read. It looks at the files in order, then lists each folder and looks at
 * its entries in order.
 */
export type ProgramLook = (order: {
  paths: readonly string[];
  folders: readonly string[];
}) => Promise<{
  answers: ReadonlyMap<string, ProgramAnswer>;
  listed?: ReadonlyMap<string, readonly string[]>;
  stopped?: string;
  refused?: string;
}>;

/**
 * How many helpers look at program files at once after the start, as many as
 * a settings file's folders are looked at with (`SETTINGS_LOOKS_AT_ONCE`,
 * hostEnv.ts) and for its reason: no more than the killed helpers that may
 * linger. Files asked about meanwhile wait together for the next.
 */
export const PROGRAM_LOOKS_AT_ONCE = 4;

/**
 * The program files in the folders a run's settings file names (docs/run.md,
 * "A settings file"), each looked at in a helper, never by the engine: a file
 * there may be a link into a place never read, where a look waits until the
 * person answers macOS (docs/outside-reads.md).
 */
type SettingsPrograms = {
  /** Every folder the file names, by its `placeOf`, and whether its look kept it. */
  folders: Map<string, boolean>;
  look?: ProgramLook;
  /**
   * What a helper last said of each file, by the very name it looked at: on a
   * disk that tells case apart, or through a link and `..`, another spelling
   * may be another file, so it is answered by a look of its own.
   */
  answers: Map<string, Said>;
  /** What a helper's last listing of each folder found, by its `placeOf`: a name it lacked was not there then. */
  listed: Map<string, Listing>;
  /** Files and folders waiting for the next helper, which starts once fewer than `PROGRAM_LOOKS_AT_ONCE` look. */
  next?: Batch;
  /** The helper each file waiting or being looked at will be answered by. */
  pending: Map<string, Batch>;
  /** The helper each folder waiting or being listed will be listed by, by its `placeOf`. */
  pendingFolders: Map<string, Batch>;
  looking: number;
  /**
   * How many looks have begun. Each is numbered in turn, so an answer from one
   * begun after a caller's moment is told from an older one without a clock,
   * whose milliseconds a look and the moment can share.
   */
  begun: number;
  /** The files and folders a log line already named. */
  said: Set<string>;
};

/** When a look began, and which look it was. */
type Begun = { at: number; nth: number };

/** What a helper said of a file. */
type Said = Begun & { answer: ProgramAnswer };

/** The names a helper found in a folder, and the same names by `foldName`. */
type Listing = Begun & { names: ReadonlySet<string>; folded: ReadonlySet<string> };

/** Files and folders one helper is asked about together, and which look it is once it began. */
type Batch = {
  paths: Set<string>;
  folders: Set<string>;
  nth?: number;
  done: Promise<void>;
  finish: () => void;
};

let settingsPrograms: SettingsPrograms | undefined;

/**
 * A path's text as it was named, normalized and with no trailing separator,
 * as `dirname` gives a folder a name was joined to. Case stays: on a disk
 * that tells case apart, another case is another folder.
 */
function placeOf(path: string): string {
  return placeKey(path, false);
}

/**
 * The folders a run's settings file names (`configureSettingsPath`), and
 * each of the starter's path's folders the file names only in another case:
 * from now on a file in one is no program until a helper says it is, and
 * none is asked about until its folder's look kept it (`programsKeptIn`).
 */
export function programsNamedIn(folders: readonly string[]): void {
  settingsPrograms = {
    folders: new Map(folders.map((folder) => [placeOf(folder), false])),
    answers: new Map(),
    listed: new Map(),
    pending: new Map(),
    pendingFolders: new Map(),
    looking: 0,
    begun: 0,
    said: new Set(),
  };
}

/**
 * A folder of the settings file's that its look kept (`lookAtSettingsPath`):
 * its entries are looked at through `look` before this ends, so a search
 * after it answers for them at once, and a file a search names in it later
 * is looked at through `look` too. A folder the listing finds is now, or
 * leads into, a place never read is no longer kept, and this throws its words.
 */
export async function programsKeptIn(folder: string, look: ProgramLook): Promise<void> {
  const state = settingsPrograms;
  if (!state) return;
  const key = placeOf(folder);
  state.folders.set(key, true);
  state.look = look;
  const order = { paths: [], folders: [folder] };
  const began = begin(state);
  const looked = await askLook(look, order);
  const unlisted = keepLook(state, order, looked, began);
  if (looked.refused !== undefined) {
    state.folders.set(key, false);
    throw new Error(looked.refused);
  }
  if (unlisted !== undefined) notAllLookedAt(state, unlisted, looked.stopped);
}

export function resetSettingsProgramsForTests(): void {
  settingsPrograms = undefined;
}

/** Whether `path` lies in a folder a run's settings file names, so only a helper may look at it. */
export function inSettingsFolder(path: string): boolean {
  return settingsPrograms !== undefined && foldersHolding(settingsPrograms, path).length > 0;
}

/**
 * The folders the settings file names that hold `path`. Those in its own
 * spelling decide; with none, those in another case do where this system's
 * disks usually fold case, so a path in another spelling of a folder is still
 * only a helper's to look at. A folder in its own spelling holds it whatever
 * the disk: where case is told apart another case is another folder, and
 * where it is not, a helper answers for each file by the name it was given.
 */
function foldersHolding(state: SettingsPrograms, path: string): string[] {
  const folders = [...state.folders.keys()];
  const exact = folders.filter((folder) => within(placeOf(path), folder));
  if (exact.length > 0 || !foldsCase(hostPlatform())) return exact;
  const folded = placeKey(path, true);
  return folders.filter((folder) => within(folded, placeKey(folder, true)));
}

function within(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);
}

/** Whether the settings file's folders that hold `path` were all kept by their looks; undefined when none holds it. */
function keptHolding(state: SettingsPrograms, path: string): boolean | undefined {
  const holding = foldersHolding(state, path);
  if (holding.length === 0) return undefined;
  return holding.every((folder) => state.folders.get(folder) === true);
}

/**
 * What a helper last said of `path`, or what a later listing of its folder
 * did by lacking it. A listing that holds the name only in another spelling
 * proves nothing of it: on a disk that folds case or Unicode form it is the
 * same file, so only a helper's look at the name itself answers.
 */
function answerFor(state: SettingsPrograms, path: string): Said | undefined {
  const said = state.answers.get(path);
  const listing = state.listed.get(placeOf(dirname(path)));
  if (listing === undefined || listing.folded.has(foldName(basename(path)))) return said;
  if (said !== undefined && said.nth >= listing.nth) return said;
  return { answer: { runs: false }, at: listing.at, nth: listing.nth };
}

/**
 * `isExecutable` for a file in a folder a settings file names, undefined for
 * any other. A search on the engine's thread cannot wait for a helper, so it
 * answers from what one last said, and asks again off the thread for a file
 * no helper has answered for, or once its answer is `PROGRAM_LOOKUP_KEPT_MS`
 * old; until then such a file is no program. A caller that can wait asks
 * first (`programsAnswered`).
 */
function settingsProgram(path: string): boolean | undefined {
  const state = settingsPrograms;
  if (!state) return undefined;
  const kept = keptHolding(state, path);
  if (kept === undefined) return undefined;
  if (!kept) return false;
  const known = answerFor(state, path);
  if (known === undefined || Date.now() - known.at >= PROGRAM_LOOKUP_KEPT_MS) void ask(state, path);
  return known?.answer.runs ?? false;
}

/** The looks at program files in a settings file's folders begun so far, a moment `programsAnswered` waits past. */
export function programLooksBegun(): number {
  return settingsPrograms?.begun ?? 0;
}

/**
 * Waits for an answer from a helper begun after the `after`th look (by
 * default, after this call) for each of `paths` in a kept folder a run's
 * settings file names, until the first program in `paths` is known, by such
 * an answer or, in a folder the file does not name, by the engine's own
 * check: a caller about to start a program searches the same paths in order
 * and starts the first, so a file put there before it is found, never passed
 * over. The files still without such an answer ahead of the first program
 * known so far are asked about together, so a later one that look is held on
 * keeps the wait until the look ends, at most the helper's time limit. A file
 * a helper begun after that moment is already asked about is answered by it;
 * one begun before it is not waited for. A helper stopped by a file that did
 * not answer leaves the files after it unanswered, so they are asked about
 * again, unless a program ahead of them is known by then: every look answers
 * at least the file it stopped at. Any other path is not waited for.
 */
export async function programsAnswered(
  paths: readonly string[],
  after: number = programLooksBegun(),
): Promise<void> {
  const state = settingsPrograms;
  if (!state) return;
  for (;;) {
    let unanswered: string[] = [];
    const unnamed: Array<{ path: string; before: number }> = [];
    for (const path of paths) {
      const kept = keptHolding(state, path);
      if (kept === undefined) unnamed.push({ path, before: unanswered.length });
      if (kept !== true) continue;
      const said = answerFor(state, path);
      if (said === undefined || said.nth <= after) unanswered.push(path);
      else if (said.answer.runs) break;
    }
    // These lie in folders the settings file does not name, which the caller's search checks in the engine in this order, stopping at the first that runs, as this loop does.
    for (const { path, before } of unnamed) {
      // Only a file ahead of one still to ask about can end the wait; with none, the asking stays in this turn, so starts made together share one look.
      if (before >= unanswered.length) break;
      if (!(await isExecutableLater(path))) continue;
      unanswered = unanswered.slice(0, before);
      break;
    }
    if (unanswered.length === 0 || !state.look) return;
    await Promise.all(unanswered.map((path) => ask(state, path, after)));
  }
}

/**
 * For a file in a folder a run's settings file names, what a helper begun
 * after the `after`th look said of it, asking one when none did, for a caller
 * that reads the file's identity before it starts it; undefined for any other
 * file, which the caller looks at itself.
 */
export async function settingsProgramLook(
  path: string,
  after: number = programLooksBegun(),
): Promise<ProgramAnswer | undefined> {
  const state = settingsPrograms;
  if (!state) return undefined;
  const kept = keptHolding(state, path);
  if (kept === undefined) return undefined;
  if (!kept) return { runs: false };
  await programsAnswered([path], after);
  return answerFor(state, path)?.answer ?? { runs: false };
}

/**
 * The names in `folder` as a helper last listed them, for a folder in one a
 * run's settings file names, where only a helper may look; undefined for any
 * other folder, which the caller lists itself, and none in a folder whose
 * look did not keep it. Like `settingsProgram` it answers at once, and asks
 * again off the thread when no helper has listed it or the listing is
 * `PROGRAM_LOOKUP_KEPT_MS` old; a caller that can wait asks first
 * (`foldersListed`).
 */
export function settingsFolderNames(folder: string): readonly string[] | undefined {
  const state = settingsPrograms;
  if (!state) return undefined;
  const kept = keptHolding(state, folder);
  if (kept === undefined) return undefined;
  if (!kept) return [];
  const listing = state.listed.get(placeOf(folder));
  if (listing === undefined || Date.now() - listing.at >= PROGRAM_LOOKUP_KEPT_MS)
    void askFolder(state, folder);
  return listing === undefined ? [] : [...listing.names];
}

/**
 * Waits for a helper begun after the `after`th look to list each of
 * `folders` in a kept folder a run's settings file names, for a caller whose
 * search goes on below them (`settingsFolderNames`). Each is listed once: one
 * whose listing stopped keeps what an earlier listing found.
 */
export async function foldersListed(
  folders: readonly string[],
  after: number = programLooksBegun(),
): Promise<void> {
  const state = settingsPrograms;
  if (!state) return;
  await Promise.all(
    folders
      .filter(
        (folder) =>
          keptHolding(state, folder) === true &&
          (state.listed.get(placeOf(folder))?.nth ?? 0) <= after,
      )
      .map((folder) => askFolder(state, folder, after)),
  );
}

/** The helper that will answer for `path` (`joinLook`). */
function ask(state: SettingsPrograms, path: string, after?: number): Promise<void> {
  return joinLook(state, state.pending, path, after, (batch) => batch.paths.add(path));
}

/** The helper that will list `folder` (`joinLook`). */
function askFolder(state: SettingsPrograms, folder: string, after?: number): Promise<void> {
  return joinLook(state, state.pendingFolders, placeOf(folder), after, (batch) =>
    batch.folders.add(folder),
  );
}

/**
 * The helper that will answer: the one already asked, unless it is the
 * `after`th look or an earlier one, which may have looked before the caller's
 * moment; otherwise the next, which everything asked before it starts joins.
 */
function joinLook(
  state: SettingsPrograms,
  waiting: Map<string, Batch>,
  key: string,
  after: number | undefined,
  add: (batch: Batch) => void,
): Promise<void> {
  const asked = waiting.get(key);
  if (asked && (after === undefined || asked.nth === undefined || asked.nth > after))
    return asked.done;
  if (!state.look) return Promise.resolve();
  let next = state.next;
  if (!next) {
    let finish = () => {};
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    next = { paths: new Set(), folders: new Set(), done, finish };
    state.next = next;
    queueMicrotask(() => startNext(state));
  }
  add(next);
  waiting.set(key, next);
  return next.done;
}

function startNext(state: SettingsPrograms): void {
  const batch = state.next;
  const look = state.look;
  if (!batch || !look || state.looking >= PROGRAM_LOOKS_AT_ONCE) return;
  state.next = undefined;
  state.looking += 1;
  const began = begin(state);
  batch.nth = began.nth;
  void lookAt(state, look, batch, began).finally(() => {
    // A later helper may have been asked about the same file meanwhile; it answers for it now.
    for (const path of batch.paths)
      if (state.pending.get(path) === batch) state.pending.delete(path);
    for (const folder of batch.folders)
      if (state.pendingFolders.get(placeOf(folder)) === batch)
        state.pendingFolders.delete(placeOf(folder));
    state.looking -= 1;
    batch.finish();
    startNext(state);
  });
}

function begin(state: SettingsPrograms): Begun {
  return { at: Date.now(), nth: ++state.begun };
}

async function lookAt(
  state: SettingsPrograms,
  look: ProgramLook,
  batch: Batch,
  began: Begun,
): Promise<void> {
  const order = { paths: [...batch.paths], folders: [...batch.folders] };
  const looked = await askLook(look, order);
  const unlisted = keepLook(state, order, looked, began);
  if (unlisted !== undefined) notAllLookedAt(state, unlisted, looked.stopped);
}

async function askLook(
  look: ProgramLook,
  order: Parameters<ProgramLook>[0],
): Promise<Awaited<ReturnType<ProgramLook>>> {
  try {
    return await look(order);
  } catch (error) {
    return { answers: new Map(), stopped: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Keeps what a look said and the names it listed. When it stopped, the first
 * file in its turn that it has no answer for is the one it stopped at: that
 * counts as no program until it is asked again, so a silent file starts no
 * helper per search, while the files after it were never looked at and keep
 * no answer. When it stopped before it listed a folder, that folder is
 * returned.
 */
function keepLook(
  state: SettingsPrograms,
  order: Parameters<ProgramLook>[0],
  looked: Awaited<ReturnType<ProgramLook>>,
  began: Begun,
): string | undefined {
  const { answers, listed, stopped } = looked;
  keepAnswers(state, answers, began);
  for (const [folder, names] of listed ?? []) keepListing(state, folder, names, began);
  if (stopped === undefined) {
    for (const path of order.paths)
      if (!answers.has(path)) notLookedAt(state, path, undefined, began);
    return undefined;
  }
  const turn = [
    ...order.paths,
    ...order.folders.flatMap((folder) =>
      (listed?.get(folder) ?? []).map((name) => join(normalize(folder), name)),
    ),
  ];
  const at = turn.find((path) => !answers.has(path));
  if (at === undefined) return order.folders.find((folder) => !listed?.has(folder));
  notLookedAt(state, at, stopped, began);
  return undefined;
}

function notLookedAt(
  state: SettingsPrograms,
  path: string,
  why: string | undefined,
  began: Begun,
): void {
  keep(state, path, { answer: { runs: false }, ...began });
  if (firstMention(state, path))
    console.warn(`[host-env] ${path} was not looked at: ${why ?? "no answer came"}`);
}

function notAllLookedAt(state: SettingsPrograms, folder: string, why: string | undefined): void {
  if (firstMention(state, folder))
    console.warn(`[host-env] the programs in ${folder} were not all looked at: ${why}`);
}

function keepAnswers(
  state: SettingsPrograms,
  answers: ReadonlyMap<string, ProgramAnswer>,
  began: Begun,
): void {
  for (const [path, answer] of answers) {
    keep(state, path, { answer, ...began });
    if (!answer.runs && answer.never && firstMention(state, path))
      console.warn(`[host-env] ${path} is not run: it leads into a place Infinitary never reads`);
  }
}

/** Keeps what a look said of `path`, unless a look begun later already answered: helpers may end out of turn. */
function keep(state: SettingsPrograms, path: string, said: Said): void {
  if ((state.answers.get(path)?.nth ?? 0) > said.nth) return;
  state.answers.set(path, said);
}

/** Keeps the names a look found in `folder`, unless a look begun later already listed it, as `keep` does. */
function keepListing(
  state: SettingsPrograms,
  folder: string,
  names: readonly string[],
  began: Begun,
): void {
  const key = placeOf(folder);
  if ((state.listed.get(key)?.nth ?? 0) > began.nth) return;
  state.listed.set(key, { names: new Set(names), folded: new Set(names.map(foldName)), ...began });
}

/** A file name as a disk that folds case and Unicode form compares it, as a Mac's usually does. */
function foldName(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

/** Whether no log line has named `path` yet; the line the caller writes now does. */
function firstMention(state: SettingsPrograms, path: string): boolean {
  if (state.said.has(path)) return false;
  state.said.add(path);
  return true;
}

/** The endings Windows runs a program by when its PATHEXT is unset. */
const WINDOWS_PROGRAM_ENDINGS = ".COM;.EXE;.BAT;.CMD";

/**
 * The files a search-path folder may hold program `name` as. Elsewhere it
 * is the name itself; on Windows also the name with each ending Windows
 * runs a program by (PATHEXT), so `git` is `git.exe` there. A crewmate's
 * Git Bash runs the bare name too, as an npm shim without an ending.
 */
export function programFiles(
  dir: string,
  name: string,
  env: NodeJS.ProcessEnv,
  platform: string,
): string[] {
  const bare = join(dir, name);
  if (platform !== "win32") return [bare];
  const endings = (env.PATHEXT || WINDOWS_PROGRAM_ENDINGS)
    .split(";")
    .filter((ending) => ending.startsWith("."));
  return [bare, ...endings.map((ending) => `${bare}${ending.toLowerCase()}`)];
}

/** Every file program `name` may be on the search path, in the order a lookup tries them. */
function searchPathFiles(name: string, env: NodeJS.ProcessEnv, platform: string): string[] {
  return (env.PATH ?? "")
    .split(platform === "win32" ? win32.delimiter : posix.delimiter)
    .filter(Boolean)
    .flatMap((dir) => programFiles(dir, name, env, platform));
}

/** Whether program `name` is on the search path, as `programFiles` names its files. */
export function onSearchPath(name: string, env: NodeJS.ProcessEnv, platform: string): boolean {
  return searchPathFiles(name, env, platform).some(isExecutable);
}

/** `onSearchPath` without holding the thread while each file is checked. */
export async function onSearchPathLater(
  name: string,
  env: NodeJS.ProcessEnv,
  platform: string,
): Promise<boolean> {
  for (const file of searchPathFiles(name, env, platform)) {
    if (await isExecutableLater(file)) return true;
  }
  return false;
}

export function findOnPath(name: string, env: NodeJS.ProcessEnv): string | undefined {
  for (const entry of (env.PATH ?? "").split(delimiter)) {
    if (!entry) continue;
    const candidate = join(entry, name);
    if (isExecutable(candidate)) return candidate;
  }
  return undefined;
}

/**
 * `findOnPath` without holding the thread while each folder is checked: a
 * helper's look started now answers for every candidate in a folder a run's
 * settings file names, all asked about together, before the search.
 */
export async function findOnPathLater(
  name: string,
  env: NodeJS.ProcessEnv,
): Promise<string | undefined> {
  const candidates = (env.PATH ?? "")
    .split(delimiter)
    .filter(Boolean)
    .map((entry) => join(entry, name));
  await programsAnswered(candidates);
  for (const candidate of candidates) if (await isExecutableLater(candidate)) return candidate;
  return undefined;
}

/** `isExecutable` off the thread, once `programsAnswered` has a helper's answer for a file in a settings file's folder. */
async function isExecutableLater(path: string): Promise<boolean> {
  const named = settingsProgram(path);
  if (named !== undefined) return named;
  try {
    await access(path, constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** How long a kept lookup's answer stands before a read checks it again in the background. */
export const PROGRAM_LOOKUP_KEPT_MS = 60_000;

/**
 * `findOnPath` for a program a view asks about on every build, such as the
 * sign-in list asking for GitHub CLI. Its synchronous checks of each search
 * path folder run on the core's main thread, where a busy disk once held
 * them for seconds, so the answer is kept: looked up again at once only
 * when PATH changes, and otherwise checked again off the thread once it is
 * `PROGRAM_LOOKUP_KEPT_MS` old, so a program installed or removed later is
 * seen by a read after that check ends; `changed` hears when that check
 * answers differently, so a view that asked can be drawn again.
 */
export function keptProgramLookup(
  name: string,
  options: { now?: () => number; changed?: () => void } = {},
): (env: NodeJS.ProcessEnv) => string | undefined {
  const now = options.now ?? Date.now;
  let kept: { path: string; found: string | undefined; at: number } | undefined;
  let checking = false;
  return (env) => {
    const path = env.PATH ?? "";
    if (kept?.path !== path) {
      kept = { path, found: findOnPath(name, env), at: now() };
      return kept.found;
    }
    if (!checking && now() - kept.at >= PROGRAM_LOOKUP_KEPT_MS) {
      checking = true;
      const asked = now();
      void findOnPathLater(name, env)
        .then((found) => {
          if (kept?.path !== path) return;
          const before = kept.found;
          kept = { path, found, at: asked };
          if (found !== before) options.changed?.();
        })
        .finally(() => {
          checking = false;
        });
    }
    return kept.found;
  };
}

/**
 * `command -v name` through the login shell, which is where a Dock-launched
 * app can still see a path the person's shell profile added. The last line
 * is the answer: a profile that prints a greeting must not win. A relative
 * name, an alias, or a path that is not executable is a miss.
 */
export function lookupThroughLoginShell(
  name: string,
  env: NodeJS.ProcessEnv,
): Promise<string | undefined> {
  const shell = env.SHELL?.trim() || hostPlatformProfile().loginShell;
  return new Promise((resolve) => {
    execFile(
      shell,
      ["-lc", 'command -v "$1"', "infinitary-lookup", name],
      { timeout: SHELL_LOOKUP_TIMEOUT_MS, env: { ...env }, windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolve(undefined);
          return;
        }
        const line = String(stdout).trim().split("\n").pop()?.trim();
        resolve(line?.startsWith("/") && isExecutable(line) ? line : undefined);
      },
    );
  });
}

/** `dir` first on PATH when it is not already there, so a tool can see its siblings. */
export function pathWithDir(dir: string, env: NodeJS.ProcessEnv): string {
  const current = env.PATH ?? "";
  const entries = current.split(delimiter).filter((entry) => entry.length > 0);
  if (entries.includes(dir)) return current;
  return current ? `${dir}${delimiter}${current}` : dir;
}

/**
 * The person's home folders, in the order worth looking in. On Windows the
 * profile (`%USERPROFILE%`) comes first, since Windows' installers, Anthropic's
 * for Claude Code among them, and Node's `homedir()` use it whatever HOME
 * says; HOME follows when it names another folder, as Git for Windows, MSYS2
 * and Cygwin users often set it. Elsewhere HOME is the home.
 */
export function homeFolders(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = env.HOME?.trim();
  if (hostPlatform() !== "win32") return [home || homedir()];
  const profile = env.USERPROFILE?.trim() || homedir();
  return home && home.toLowerCase() !== profile.toLowerCase() ? [profile, home] : [profile];
}

/**
 * Where the installers put command-line programs on a Mac, worth a look
 * after PATH misses: Homebrew on Apple silicon, Homebrew and the official
 * installers on Intel, a hand install under each home folder
 * (`homeFolders`), then MacPorts. Generic on purpose - any locator and the
 * host environment (`hostEnv.ts`) read the same list.
 */
export function installerDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  return [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    ...homeFolders(env).map((home) => join(home, ".local", "bin")),
    "/opt/local/bin",
  ];
}

/** How a login shell is asked: `-ilc` also reads the interactive startup files. */
export type LoginShellMode = "interactive" | "login";

export type LoginShellMiss = "timeout" | "exit" | "unparsable";

/** The shell's search path, and its Claude Code keys (`parseClaudeShellKeys`). */
export type LoginShellAnswer =
  | { entries: string[]; claudeKeys: Record<string, string> }
  | { miss: LoginShellMiss };

const PATH_MARK = "__INFINITARY_LOGIN_PATH__";
const KEY_MARK = "__INFINITARY_CLAUDE_KEY__";

/**
 * The shell's Claude Code keys the app carries - its reporting keys
 * (`docs/usage.md`, "A company's Claude Code setup") and a gateway's custom
 * headers (`docs/claude-client.md`) - and nothing else of its
 * environment: awk filters them inside the shell, so no other variable is
 * ever printed to the app.
 * It runs before the search path's printf, so the ask's exit status stays
 * the printf's and a missing awk costs only these keys.
 */
const CLAUDE_KEYS_COMMAND = `awk -v m='${KEY_MARK}' 'BEGIN{for(k in ENVIRON)if(k~/^OTEL_/||k=="CLAUDE_CODE_ENABLE_TELEMETRY"||k=="ANTHROPIC_CUSTOM_HEADERS")printf "%s%s=%s",m,k,ENVIRON[k]}' 2>/dev/null; `;

/** A key the shell ask may carry (`CLAUDE_KEYS_COMMAND`). */
export function isClaudeShellKey(key: string): boolean {
  return (
    key.startsWith("OTEL_") ||
    key === "CLAUDE_CODE_ENABLE_TELEMETRY" ||
    key === "ANTHROPIC_CUSTOM_HEADERS"
  );
}

/**
 * Variables that quiet the usual interactive startup chatter - an update
 * check that asks a question, a terminal multiplexer that takes over, an
 * instant prompt - and touch nothing else. Never PATH.
 */
const QUIET_STARTUP_ENV = {
  DISABLE_AUTO_UPDATE: "true",
  DISABLE_UPDATE_PROMPT: "true",
  ZSH_TMUX_AUTOSTART: "false",
  POWERLEVEL9K_INSTANT_PROMPT: "off",
};

/**
 * The search path between the last pair of marks in a login shell's
 * output, or nothing. The marks are what make it safe to run the startup
 * files: a greeting, a banner or a terminal title sequence lands outside
 * them.
 */
export function parseMarkedPath(output: string): string[] | undefined {
  const parts = output.split(PATH_MARK);
  if (parts.length < 3) return undefined;
  const entries = (parts[parts.length - 2] ?? "")
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.startsWith("/"));
  return entries.length > 0 ? entries : undefined;
}

/**
 * The Claude Code keys printed ahead of the search path's marks: each one
 * follows a key mark, and the text before the first mark is startup chatter.
 */
export function parseClaudeShellKeys(output: string): Record<string, string> {
  const parts = output.split(PATH_MARK);
  if (parts.length < 3) return {};
  const keys: Record<string, string> = {};
  for (const pair of (parts[parts.length - 3] ?? "").split(KEY_MARK).slice(1)) {
    const at = pair.indexOf("=");
    const key = pair.slice(0, at);
    if (at > 0 && isClaudeShellKey(key)) keys[key] = pair.slice(at + 1);
  }
  return keys;
}

/**
 * The search path the person's own shell builds, asked once of `$SHELL`
 * with `-ilc` (interactive: where nvm and most version managers live) or
 * `-lc` (login only). Bounded like `lookupThroughLoginShell`, with stdin
 * closed so a startup file that asks a question reads end-of-file, and run
 * in its own process group so a timeout kills whatever the startup files
 * started too. Never throws.
 */
export function readLoginShellPath(
  env: NodeJS.ProcessEnv,
  mode: LoginShellMode,
  timeoutMs: number = SHELL_LOOKUP_TIMEOUT_MS,
): Promise<LoginShellAnswer> {
  const shell = env.SHELL?.trim() || hostPlatformProfile().loginShell;
  const flags = mode === "interactive" ? "-ilc" : "-lc";
  const command = `${CLAUDE_KEYS_COMMAND}printf '%s%s%s' '${PATH_MARK}' "$PATH" '${PATH_MARK}'`;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: LoginShellAnswer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(outcome);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(shell, [flags, command], {
        env: { ...env, ...QUIET_STARTUP_ENV },
        stdio: ["ignore", "pipe", "ignore"],
        detached: true,
        windowsHide: true,
      });
    } catch {
      resolve({ miss: "exit" });
      return;
    }
    const timer = setTimeout(() => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
      finish({ miss: "timeout" });
    }, timeoutMs);
    let output = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      output += chunk;
    });
    child.on("error", () => finish({ miss: "exit" }));
    child.on("close", (code) => {
      if (code !== 0) {
        finish({ miss: "exit" });
        return;
      }
      const entries = parseMarkedPath(output);
      finish(
        entries ? { entries, claudeKeys: parseClaudeShellKeys(output) } : { miss: "unparsable" },
      );
    });
  });
}

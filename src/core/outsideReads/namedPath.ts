import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { SettingsLooks } from "../hostEnv";
import type { ProgramAnswer, ProgramLook } from "../userBin";
import {
  droppedPathWords,
  droppedPlaceOf,
  droppedPlaces,
  guardReady,
} from "./droppedPlaces";
import { homeFolder } from "./homeFolder";
import type { OutsideEntry } from "./outsideOps";
import { type OutsideReader, type OutsideRun, outsideReaderInUse } from "./outsideReader";

/** A path a person, a crewmate or the first mate named, looked at in a helper (docs/outside-reads.md). */
export type NamedPath = {
  real: string;
  type: "folder" | "file" | "other";
  /** The path as named is itself a link (its last part), not only on the way. */
  linked: boolean;
};

/**
 * Why a named path was not read, for a caller that words it for a person:
 * `never`, a place never read; `silent`, it did not answer in time;
 * `waiting`, earlier helpers are still stuck, so none was tried; `failed`,
 * the helper failed or could not start.
 */
export type NamedPathRefusalReason = "never" | "silent" | "waiting" | "failed";

/** A named path that was not read: in a place never read, silent, or the helpers are still stuck. */
export class NamedPathRefusal extends Error {
  override name = "NamedPathRefusal";
  constructor(
    message: string,
    readonly reason: NamedPathRefusalReason,
  ) {
    super(message);
  }
}

/**
 * The real path of a path the engine was handed and the kind of thing it
 * names, found in a helper process killed after 3 seconds, so a folder macOS
 * holds behind a privacy question cannot hold the engine. Links are followed
 * one at a time in the helper and each judged by its text first, so a link
 * into Documents, Desktop, Downloads or iCloud Drive stops at the link.
 *
 * `undefined` when nothing is there; a refusal, or a helper that failed with
 * no file-system answer, throws in words that say what happened. Every read of a named path in the
 * engine's own process comes after this, never instead of it.
 */
export async function namedPath(
  path: string,
  outside: OutsideReader = outsideReaderInUse(),
): Promise<NamedPath | undefined> {
  const run = await outside.read({
    op: "inspect",
    path,
    ...(await guardReady(homeFolder())),
    idSets: {},
  });
  // A failure with no file-system code (a helper that could not start) says nothing about the path.
  if (run.outcome === "failed" && isNotThere(run.code)) return undefined;
  const item = run.outcome === "done" ? run.items.find((one) => one.kind === "inspect") : undefined;
  if (item?.kind !== "inspect")
    throw new NamedPathRefusal(refusalWords(path, run), refusalReason(run));
  return { real: item.real, type: item.type, linked: item.linked === true };
}

/**
 * The entries of a folder a path names, listed in a helper after a look that
 * finds the folder, each judged by its text there: an entry in a place never
 * read, or a link into one, comes back `protected` and is never entered. A
 * refusal of either throws as `namedPath`'s does.
 */
export async function namedFolderEntries(
  path: string,
  outside: OutsideReader = outsideReaderInUse(),
): Promise<OutsideEntry[]> {
  const guard = await guardReady(homeFolder());
  const looked = await outside.read({ op: "inspect", path, ...guard, idSets: {} });
  const folder =
    looked.outcome === "done" ? looked.items.find((one) => one.kind === "inspect") : undefined;
  if (folder?.kind !== "inspect")
    throw new NamedPathRefusal(refusalWords(path, looked), refusalReason(looked));
  const run = await outside.read({
    op: "list",
    path,
    real: folder.real,
    checked: { dev: folder.dev, ino: folder.ino },
    ...guard,
    protectedIds: [],
  });
  const found =
    run.outcome === "done" ? run.items.find((one) => one.kind === "entries") : undefined;
  if (found?.kind !== "entries")
    throw new NamedPathRefusal(refusalWords(path, run), refusalReason(run));
  return found.entries;
}

/**
 * Whether each of `paths`, and each entry of `folders`, is a program the
 * engine may start, looked at in one helper (`programs`, outsideOps.ts): what
 * it answered, by the path as named, and the names in each folder it listed,
 * before it finished or was killed. A path it did not reach has no answer,
 * and `stopped` says why; `refused` when a folder is, or now leads into, a
 * place never read.
 */
export async function namedPrograms(
  order: { paths: readonly string[]; folders: readonly string[] },
  outside: OutsideReader = outsideReaderInUse(),
): ReturnType<ProgramLook> {
  const run = await outside.read({
    op: "programs",
    paths: [...order.paths],
    folders: [...order.folders],
    ...(await guardReady(homeFolder())),
  });
  const answers = new Map<string, ProgramAnswer>();
  const listed = new Map<string, readonly string[]>();
  for (const item of run.items) {
    if (item.kind === "listing") listed.set(item.dir, item.names);
    if (item.kind === "program")
      answers.set(
        item.path,
        item.runs && item.identity !== undefined
          ? { runs: true, identity: item.identity }
          : { runs: false, ...(item.neverRead ? { never: true as const } : {}) },
      );
  }
  if (run.outcome === "done") return { answers, listed };
  const first =
    order.paths.find((path) => !answers.has(path)) ??
    order.folders.find((folder) => !listed.has(folder)) ??
    order.folders[0] ??
    "";
  const stopped = refusalWords(first, run);
  return { answers, listed, stopped, ...(run.outcome === "refused" ? { refused: stopped } : {}) };
}

/** How a run's settings file's folders are looked at (`lookAtSettingsPath`, hostEnv.ts), each in a helper of `outside`. */
export function settingsLooks(outside: OutsideReader): SettingsLooks {
  return {
    folder: (folder) => namedPath(folder, outside),
    programs: (order) => namedPrograms(order, outside),
  };
}

/** The codes the file system gives for a path with nothing at it. */
export function isNotThere(code: string | undefined): boolean {
  return code === "ENOENT" || code === "ENOTDIR";
}

function refusalReason(run: OutsideRun): NamedPathRefusalReason {
  if (run.outcome === "refused") return "never";
  if (run.outcome === "held") return "waiting";
  if (run.outcome === "killed") return "silent";
  return "failed";
}

function refusalWords(path: string, run: OutsideRun): string {
  if (run.outcome === "refused") return run.words ?? droppedPathWords(path);
  // i18n-exempt: served to a crewmate or the first mate, which stay English
  if (run.outcome === "held")
    return `${path} was not tried: reads of folders that did not answer are still waiting to end. Try again in a minute.`;
  // i18n-exempt: served to a crewmate or the first mate, which stay English
  if (run.outcome === "failed")
    return `${path} could not be looked at: ${run.words ?? "the process reading it stopped"}.`;
  // i18n-exempt: served to a crewmate or the first mate, which stay English
  return `${path} did not answer within 3 seconds, so it was not read. A folder macOS holds behind a question does this; try again later.`;
}

/**
 * Whether a path's text is a place never read, or inside one. A folder of the
 * app's own can sit above one - a task that works in place in the home folder
 * starts there - so a walk inside such a folder judges the text first.
 */
function neverReadText(path: string): boolean {
  return droppedPlaceOf(path, droppedPlaces(homeFolder())) !== undefined;
}

/**
 * Whether `path` lies inside `base` with no link on the way, each part looked
 * at without following it, so nothing outside `base` is entered and no helper
 * starts. A path whose text is a place never read is not plain. A part that
 * is not there ends the walk: nothing further exists to be a link.
 */
export async function plainWithin(base: string, path: string): Promise<boolean> {
  const root = resolve(base);
  const target = resolve(root, path);
  const rel = relative(root, target);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false;
  if (neverReadText(target)) return false;
  let at = root;
  for (const part of rel.split(sep).filter(Boolean)) {
    at = join(at, part);
    try {
      if ((await lstat(at)).isSymbolicLink()) return false;
    } catch {
      return true;
    }
  }
  return true;
}

/**
 * `namedPath` for a path a crewmate names under a folder of the app's own (its
 * working copy or card body folder). Inside the folder with no link on the
 * way, each part is looked at without following it and no helper starts, so
 * the app's own folders stay readable while helpers wait on a silent folder
 * elsewhere. A link on the way, a path that leaves the folder, or one whose
 * text is a place never read goes to `namedPath`.
 */
export async function namedPathWithin(
  base: string,
  path: string,
  outside?: OutsideReader,
): Promise<NamedPath | undefined> {
  const root = resolve(base);
  const target = resolve(root, path);
  const rel = relative(root, target);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) || neverReadText(target))
    return namedPath(target, outside);
  let at = root;
  let type: NamedPath["type"] = "folder";
  for (const part of rel.split(sep).filter(Boolean)) {
    at = join(at, part);
    let facts: Awaited<ReturnType<typeof lstat>>;
    try {
      facts = await lstat(at);
    } catch {
      return undefined;
    }
    if (facts.isSymbolicLink()) return namedPath(target, outside);
    type = facts.isDirectory() ? "folder" : facts.isFile() ? "file" : "other";
  }
  return { real: join(await realpath(root), rel), type, linked: false };
}

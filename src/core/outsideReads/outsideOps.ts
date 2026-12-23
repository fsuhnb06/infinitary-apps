import { constants, type Dirent } from "node:fs";
import { access, lstat, open, readdir, readFile, readlink, stat } from "node:fs/promises";
import nodePath, { dirname, join } from "node:path";
import { droppedPathWords, droppedPlaceOf, droppedPlaces } from "./droppedPlaces";
import {
  candidatesFrom,
  type Listings,
  type Managed,
  PROJECT_PARENTS,
  pick,
  SYSTEM_DIRS,
} from "./projectCandidates";

/**
 * The file system calls an order makes, so a test can record every path an
 * order asks for. The helper process uses the real ones.
 */
export type OutsideIo = {
  access: typeof access;
  lstat: typeof lstat;
  stat: typeof stat;
  readdir: typeof readdir;
  readFile: typeof readFile;
  readlink: typeof readlink;
};

export const realIo: OutsideIo = { access, lstat, stat, readdir, readFile, readlink };

/**
 * What the helper process reads outside the app's own folders
 * (src/core/outsideReads/outsideReadProcess.ts, docs/outside-reads.md), one
 * operation per helper: a project search, a folder check, a file check, a
 * listing or a program check. Each answers by streaming items as it goes, so what arrived
 * before the engine killed the helper still counts.
 *
 * Every path is looked at one component at a time (`resolveGuarded`) and
 * judged by its text against the dropped places first, so a link into one is
 * refused from what the link says, never by reading what it leads to.
 */

export type OutsideOrder =
  | {
      op: "search";
      home: string;
      needle: string;
      managed: Managed[];
      dropped: string[];
      caseInsensitive: boolean;
    }
  | { op: "folder"; path: string; dropped: string[]; caseInsensitive: boolean }
  | {
      op: "inspect";
      path: string;
      dropped: string[];
      caseInsensitive: boolean;
      /** Each named set of device:inode ids a path, or a folder above it, may be one of. */
      idSets: Record<string, string[]>;
    }
  | {
      op: "list";
      /** The folder as the crewmate named it, which a refusal's words name. */
      path: string;
      real: string;
      checked: { dev: number; ino: number };
      dropped: string[];
      caseInsensitive: boolean;
      protectedIds: string[];
    }
  | {
      op: "programs";
      /** Files that may each be a program, by the path a search would start. */
      paths: string[];
      /** Folders each of whose entries is looked at as `paths` are. */
      folders: string[];
      dropped: string[];
      caseInsensitive: boolean;
    };

export type OutsideEntry = {
  name: string;
  type: "file" | "folder" | "link" | "other" | "protected";
  size?: number;
  modified?: number;
  /** One of the app's own sign-ins or keys by device and inode, through a link or another name. */
  protectedById: boolean;
  /** What a link leads to, when it leads somewhere outside a place never read. */
  target?: "file" | "folder" | "other";
};

export type OutsideItem =
  | { kind: "listing"; dir: string; names: string[] }
  | { kind: "skipped"; path: string }
  | { kind: "inspected"; path: string; isGitRepo: boolean; origin?: string; neverRead?: true }
  | { kind: "folder"; isDirectory: boolean; real?: string; writable?: boolean }
  | {
      kind: "inspect";
      real: string;
      dev: number;
      ino: number;
      type: "folder" | "file" | "other";
      /** Bytes, as the real path's own lstat answered. */
      size: number;
      hits: string[];
      /** The path as named is itself a link. */
      linked?: boolean;
    }
  | { kind: "entries"; entries: OutsideEntry[] }
  /**
   * `path` as the order named it; `neverRead` when it is, or leads into, a
   * place never read; `identity`, the inode, size and change time of the file
   * a program reaches.
   */
  | { kind: "program"; path: string; runs: boolean; neverRead?: true; identity?: string };

/** A refusal in words that say what to do; the helper's `refused` message. */
export class OutsideRefusal extends Error {
  override name = "OutsideRefusal";
}

/** A path judged to lie in a dropped place; never read. */
export class DroppedPlace extends OutsideRefusal {
  constructor(readonly place: string) {
    super(droppedPathWords(place));
  }
}

export type Emit = (item: OutsideItem) => void;

/**
 * A test-only switch (`INFINITARY_OUTSIDE_READ_HOLD`, a named pipe with no
 * writer): while it is set, every read waits on the pipe forever, the same
 * kind of kernel wait macOS puts a read in until a privacy question is
 * answered. Only the helper process sets it (`holdEveryRead`); the engine's
 * own process never does.
 */
let holdAt: string | undefined;

export function holdEveryRead(pipe: string | undefined): void {
  holdAt = pipe;
}

async function gate(): Promise<void> {
  if (!holdAt) return;
  await (await open(holdAt, "r")).close();
}

export async function runOutside(
  order: OutsideOrder,
  emit: Emit,
  io: OutsideIo = realIo,
): Promise<void> {
  switch (order.op) {
    case "search":
      return search(order, emit, io);
    case "folder":
      return folder(order, emit, io);
    case "inspect":
      return inspect(order, emit, io);
    case "list":
      return list(order, emit, io);
    case "programs":
      return programs(order, emit, io);
  }
}

/** The path functions a walk uses; a test passes `path.win32` to walk a Windows path on any system. */
export type PathApi = typeof nodePath;

type Guard = { dropped: readonly string[]; caseInsensitive: boolean };

function refuseIfDropped(path: string, guard: Guard): void {
  const place = droppedPlaceOf(path, guard.dropped, guard.caseInsensitive);
  if (place) throw new DroppedPlace(path);
}

/**
 * The real path of `path`, links followed one at a time. Each path reached
 * on the way - the first and every one a link leads to - is judged by its
 * text before it is looked at, so a link into a dropped place stops at the
 * link. A missing component throws the error the file system gave.
 */
export async function resolveGuarded(
  path: string,
  guard: Guard,
  io: OutsideIo,
  paths: PathApi = nodePath,
): Promise<string> {
  // A path starts at its own root ("/" or a drive such as C:\), and so does a link's target.
  const parts = (text: string): string[] =>
    text.split(paths.sep === "\\" ? /[\\/]/ : paths.sep).filter(Boolean);
  const rootOf = (text: string): string => paths.parse(text).root || paths.sep;
  const root = rootOf(path);
  let pending = parts(path.slice(root.length));
  let current: string = root;
  let links = 0;
  while (pending.length > 0) {
    const next = pending.shift() as string;
    if (next === ".") continue;
    if (next === "..") {
      current = paths.dirname(current);
      continue;
    }
    const candidate = paths.join(current, next);
    refuseIfDropped(candidate, guard);
    await gate();
    const facts = await io.lstat(candidate);
    if (!facts.isSymbolicLink()) {
      current = candidate;
      continue;
    }
    links += 1;
    if (links > 40) throw Object.assign(new Error("too many links"), { code: "ELOOP" });
    await gate();
    const target = await io.readlink(candidate);
    const targetRoot = paths.isAbsolute(target) ? rootOf(target) : undefined;
    pending = [...parts(targetRoot ? target.slice(targetRoot.length) : target), ...pending];
    current = targetRoot ?? current;
  }
  refuseIfDropped(current, guard);
  return current;
}

const identityOf = (facts: { dev: number; ino: number }): string => `${facts.dev}:${facts.ino}`;

async function folder(
  order: Extract<OutsideOrder, { op: "folder" }>,
  emit: Emit,
  io: OutsideIo,
): Promise<void> {
  try {
    const real = await resolveGuarded(order.path, order, io);
    await gate();
    const isDirectory = (await io.lstat(real)).isDirectory();
    await gate();
    const writable = await io.access(real, constants.W_OK).then(
      () => true,
      () => false,
    );
    emit({ kind: "folder", isDirectory, real, writable });
  } catch (error) {
    if (error instanceof DroppedPlace) throw error;
    emit({ kind: "folder", isDirectory: false });
  }
}

async function inspect(
  order: Extract<OutsideOrder, { op: "inspect" }>,
  emit: Emit,
  io: OutsideIo,
): Promise<void> {
  const real = await resolveGuarded(order.path, order, io);
  await gate();
  const facts = await io.lstat(real);
  const sets = Object.entries(order.idSets).map(([name, ids]) => [name, new Set(ids)] as const);
  const hits = new Set<string>();
  for (let at = real; ; at = dirname(at)) {
    await gate();
    const here = await io.stat(at).catch(() => undefined);
    if (here) for (const [name, ids] of sets) if (ids.has(identityOf(here))) hits.add(name);
    if (dirname(at) === at) break;
  }
  emit({
    kind: "inspect",
    real,
    dev: facts.dev,
    ino: facts.ino,
    type: facts.isDirectory() ? "folder" : facts.isFile() ? "file" : "other",
    size: facts.size,
    hits: [...hits],
    // The walk above judged every link on the way, so looking at the named path itself enters nothing new.
    linked: await io.lstat(order.path).then(
      (named) => named.isSymbolicLink(),
      () => false,
    ),
  });
}

async function list(
  order: Extract<OutsideOrder, { op: "list" }>,
  emit: Emit,
  io: OutsideIo,
): Promise<void> {
  // i18n-exempt: served to a crewmate or the first mate, which stay English
  const changed = new OutsideRefusal(
    `${order.path} changed while it was being read; ask for it again.`,
  );
  const now = await resolveGuarded(order.real, order, io).catch((error) => {
    if (error instanceof DroppedPlace) throw error;
    throw changed;
  });
  await gate();
  const before = await io.lstat(order.real).catch(() => undefined);
  if (now !== order.real || !before || identityOf(before) !== identityOf(order.checked))
    throw changed;
  await gate();
  const names: Dirent[] = await io.readdir(order.real, { withFileTypes: true });
  await gate();
  const after = await io.lstat(order.real).catch(() => undefined);
  if (!after || identityOf(after) !== identityOf(order.checked)) throw changed;
  const protectedIds = new Set(order.protectedIds);
  const entries: OutsideEntry[] = [];
  for (const entry of names.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(order.real, entry.name);
    if (droppedPlaceOf(full, order.dropped, order.caseInsensitive)) {
      entries.push({ name: entry.name, type: "protected", protectedById: false });
      continue;
    }
    let ids: string | undefined;
    let target: OutsideEntry["target"];
    if (entry.isSymbolicLink()) {
      try {
        const led = await resolveGuarded(full, order, io);
        await gate();
        const reached = await io.lstat(led);
        ids = identityOf(reached);
        target = reached.isDirectory() ? "folder" : reached.isFile() ? "file" : "other";
      } catch (error) {
        if (error instanceof DroppedPlace) {
          entries.push({ name: entry.name, type: "protected", protectedById: false });
          continue;
        }
      }
    }
    await gate();
    const facts = await io.lstat(full).catch(() => undefined);
    ids ??= facts ? identityOf(facts) : undefined;
    const type = entry.isSymbolicLink()
      ? "link"
      : entry.isDirectory()
        ? "folder"
        : entry.isFile()
          ? "file"
          : "other";
    entries.push({
      name: entry.name,
      type,
      ...(type === "file" && facts ? { size: facts.size } : {}),
      ...(facts ? { modified: Math.round(facts.mtimeMs) } : {}),
      protectedById: ids !== undefined && protectedIds.has(ids),
      ...(target ? { target } : {}),
    });
  }
  emit({ kind: "entries", entries });
}

/**
 * Whether each file is a program the engine may start, as `isExecutable`
 * (userBin.ts) would answer had it looked: a file that may be run, reached
 * with every link on the way judged first, and which file it reaches. One
 * answer streams per file, so the files answered before a kill still count.
 * Each file is walked by the very name it is answered for, so an answer never
 * stands for another file a link and `..` would lead to. Each folder's names
 * stream before its entries are looked at, so a name a kill left unanswered is
 * told from one that is not there. A folder with nothing there holds no
 * program; one that cannot be listed, or leads into a place never read, ends
 * the order, so no file is taken as absent from a list never made.
 */
async function programs(
  order: Extract<OutsideOrder, { op: "programs" }>,
  emit: Emit,
  io: OutsideIo,
): Promise<void> {
  const check = async (path: string): Promise<void> => {
    try {
      const real = await resolveGuarded(path, order, io);
      await gate();
      const facts = await io.stat(real);
      const runs =
        facts.isFile() &&
        (await io.access(real, constants.X_OK).then(
          () => true,
          () => false,
        ));
      emit({
        kind: "program",
        path,
        runs,
        ...(runs ? { identity: `${facts.ino}:${facts.size}:${facts.mtimeMs}` } : {}),
      });
    } catch (error) {
      emit({
        kind: "program",
        path,
        runs: false,
        ...(error instanceof DroppedPlace ? { neverRead: true as const } : {}),
      });
    }
  };
  for (const path of order.paths) await check(path);
  for (const folder of order.folders) {
    // The spelling each entry's name is joined to, so the names listed are that folder's.
    const at = nodePath.normalize(folder);
    let names: string[];
    try {
      const real = await resolveGuarded(at, order, io);
      await gate();
      names = await io.readdir(real);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      names = [];
    }
    emit({ kind: "listing", dir: folder, names });
    for (const name of names) await check(join(at, name));
  }
}

/**
 * Child folders of `dir`, never a link or hidden one; none when it cannot be
 * listed (an answer, so the engine knows it was not silent), and undefined
 * when `dir` is a dropped place, which is reported as skipped.
 */
async function childFolders(
  dir: string,
  guard: Guard,
  emit: Emit,
  io: OutsideIo,
): Promise<string[] | undefined> {
  let real: string;
  try {
    real = await resolveGuarded(dir, guard, io);
  } catch (error) {
    if (error instanceof DroppedPlace) {
      emit({ kind: "skipped", path: dir });
      return undefined;
    }
    return [];
  }
  let entries: string[];
  try {
    await gate();
    entries = await io.readdir(real);
  } catch {
    return [];
  }
  const folders: string[] = [];
  for (const entry of entries) {
    if (entry.startsWith(".") || SYSTEM_DIRS.has(entry)) continue;
    if (droppedPlaceOf(join(dir, entry), guard.dropped, guard.caseInsensitive)) {
      emit({ kind: "skipped", path: join(dir, entry) });
      continue;
    }
    try {
      await gate();
      // A linked child is skipped entirely: following one could leave the roots.
      if (!(await io.lstat(join(real, entry))).isDirectory()) continue;
    } catch {
      continue;
    }
    folders.push(entry);
  }
  return folders;
}

async function search(
  order: Extract<OutsideOrder, { op: "search" }>,
  emit: Emit,
  io: OutsideIo,
): Promise<void> {
  const { home } = order;
  // Once the home's links are followed, refuse the never-read places under that spelling too.
  let guard: Guard = order;
  try {
    const realHome = await resolveGuarded(home, order, io);
    if (realHome !== home) {
      guard = {
        dropped: [...new Set([...order.dropped, ...droppedPlaces(realHome, { volumes: true })])],
        caseInsensitive: order.caseInsensitive,
      };
    }
  } catch (error) {
    if (error instanceof DroppedPlace) {
      emit({ kind: "skipped", path: home });
      return;
    }
  }
  const listings = new Map<string, readonly string[]>();
  const listed = async (dir: string): Promise<readonly string[]> => {
    const names = await childFolders(dir, guard, emit, io);
    if (!names) return [];
    listings.set(dir, names);
    emit({ kind: "listing", dir, names });
    return names;
  };
  await listed(home);
  const github = join(home, "github");
  for (const org of await listed(github)) await listed(join(github, org));
  for (const parent of PROJECT_PARENTS) await listed(join(home, parent));
  const picked = pick(candidatesFrom(home, order.managed, listings as Listings), order.needle);
  for (const candidate of picked) {
    const found = await gitOf(candidate.path, guard, io);
    emit({ kind: "inspected", path: candidate.path, ...found });
  }
}

/** Whether a folder holds `.git`, and its origin remote read from `.git/config` without running git. */
async function gitOf(
  path: string,
  guard: Guard,
  io: OutsideIo,
): Promise<{ isGitRepo: boolean; origin?: string; neverRead?: true }> {
  let real: string;
  try {
    real = await resolveGuarded(join(path, ".git"), guard, io);
  } catch (error) {
    return error instanceof DroppedPlace
      ? { isGitRepo: false, neverRead: true }
      : { isGitRepo: false };
  }
  try {
    await gate();
    if (!(await io.stat(real)).isDirectory()) return { isGitRepo: true };
    await gate();
    const config = await io.readFile(join(real, "config"), "utf8");
    const section = config.split(/\[remote "origin"\]/)[1];
    const beforeNext = section?.split(/\n\[/)[0] ?? section;
    const origin = beforeNext?.match(/\burl\s*=\s*(.+)/)?.[1]?.trim();
    return { isGitRepo: true, ...(origin ? { origin } : {}) };
  } catch {
    return { isGitRepo: true };
  }
}

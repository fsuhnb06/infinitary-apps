import { lstatSync, readlinkSync } from "node:fs";
import { lstat, readlink } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * A path in one of the app's own folders - a working copy, the personal
 * workspace - with every link on the way judged before it is followed
 * (docs/macos-privacy.md, "Links in the app's own folders"). A crewmate or a
 * repository can put a link there to a folder macOS protects, and a read
 * through it waits in the kernel on the person's answer, holding the thread
 * that made it. So each part is looked at without following it, and a link
 * is followed only when its target stays inside the folder; one that leaves
 * it answers undefined, and nothing beyond the link is touched.
 *
 * The answer names the same file with no link left on the way, so the
 * caller reads it there and never through the link again. A part that is not
 * there ends the walk with the rest joined on: nothing further exists to be a
 * link, and the caller's own read finds it missing.
 */
export function insideFolderSync(folder: string, path: string): string | undefined {
  const walk = steps(folder, path);
  let step = walk.next();
  while (!step.done) step = walk.next(lookSync(step.value));
  return step.value;
}

/**
 * `rest` under the target of `link`, when that target stays inside `folder`.
 * The link is read without following it, so a folder macOS holds cannot hold
 * the read. Undefined when `link` is not a link, or its target leaves `folder`.
 */
export function linkedPathInside(
  folder: string,
  link: string,
  rest: string,
): string | undefined {
  const found = lookSync(link);
  if (found.absent || found.target === undefined) return undefined;
  return insideFolderSync(folder, join(found.target, rest));
}

/** `insideFolderSync` for a caller that can wait. */
export async function insideFolder(folder: string, path: string): Promise<string | undefined> {
  const walk = steps(folder, path);
  let step = walk.next();
  while (!step.done) step = walk.next(await look(step.value));
  return step.value;
}

/**
 * The links one walk follows at most, as the system's own resolver bounds a
 * chain (SYMLOOP_MAX is 32 on macOS, 40 on Linux), so a loop of links ends.
 */
const MOST_LINKS = 32;

/** What looking at one part found: not there, a plain entry, or a link's own target text. */
type Look = { absent: true } | { absent: false; target?: string };

function lookSync(path: string): Look {
  try {
    if (!lstatSync(path).isSymbolicLink()) return { absent: false };
    return { absent: false, target: readlinkSync(path) };
  } catch {
    return { absent: true };
  }
}

async function look(path: string): Promise<Look> {
  try {
    if (!(await lstat(path)).isSymbolicLink()) return { absent: false };
    return { absent: false, target: await readlink(path) };
  } catch {
    return { absent: true };
  }
}

/** The parts of `target` below `root`, or undefined when its text leaves `root`. */
function partsBelow(root: string, target: string): string[] | undefined {
  const rel = relative(root, target);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined;
  return rel.split(sep).filter(Boolean);
}

/**
 * The walk yields each path to look at and is answered with what the look
 * found. A link's target is resolved against
 * the folder holding the link, which the walk has already found free of
 * links, so its `..` steps are the file system's own.
 */
function* steps(folder: string, path: string): Generator<string, string | undefined, Look> {
  const root = resolve(folder);
  let rest = partsBelow(root, resolve(root, path));
  if (!rest) return undefined;
  let at = root;
  let links = 0;
  while (rest.length > 0) {
    const [part = "", ...after] = rest;
    const next = join(at, part);
    const found: Look = yield next;
    if (found.absent) return join(next, ...after);
    if (found.target === undefined) {
      at = next;
      rest = after;
      continue;
    }
    links += 1;
    if (links > MOST_LINKS) return undefined;
    const target = partsBelow(root, resolve(at, found.target));
    if (!target) return undefined;
    at = root;
    rest = [...target, ...after];
  }
  return at;
}

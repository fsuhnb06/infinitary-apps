import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { NamedPathRefusal, namedPath, plainWithin } from "../outsideReads/namedPath";
import type { OutsideReader } from "../outsideReads/outsideReader";

/** The words a fenced session's read hears when its path leaves the working copy. */
export function outsideWorkingCopyText(path: string): string {
  // i18n-exempt: a refusal served to the crewmate's read tool
  return `Refused: ${path} is outside this task's working copy. An unsafe data reader reads only its own project's files.`;
}

/**
 * The real path of `path`, or of its nearest existing ancestor joined with
 * the rest: a path that does not exist yet still resolves through the links
 * above it, so a missing file under a link out of the working copy is still
 * outside. Each look is in a helper (`namedPath`), so a link into a folder
 * macOS holds cannot hold the engine; one never read or silent throws.
 */
async function realOf(path: string, outside?: OutsideReader): Promise<string> {
  const found = await namedPath(path, outside);
  if (found) return found.real;
  const parent = dirname(path);
  if (parent === path) return path;
  return resolve(await realOf(parent, outside), relative(parent, path));
}

const isInside = (base: string, target: string): boolean => {
  const rel = relative(base, target);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

/**
 * The refusal for a read of `path` (absolute, or relative to `cwd`) in a
 * fenced session (`SessionSpec.fenced`), or undefined when it stays inside
 * the working copy. Links are followed before the check, so a link inside
 * the working copy that points out of it is outside. A `~` path is refused
 * whole: each backend expands it its own way.
 */
export async function outsideWorkingCopy(
  cwd: string,
  path: string,
  outside?: OutsideReader,
): Promise<string | undefined> {
  if (path === "~" || path.startsWith("~/") || path.startsWith(`~${sep}`))
    return outsideWorkingCopyText(path);
  const named = isAbsolute(path) ? resolve(path) : resolve(cwd, path);
  // The common read: inside the working copy with no link on the way, which starts no helper.
  if (await plainWithin(cwd, named)) return undefined;
  let root: string;
  let target: string;
  try {
    [root, target] = await Promise.all([realOf(resolve(cwd), outside), realOf(named, outside)]);
  } catch (error) {
    // A place never read or one that did not answer is not the working copy.
    if (error instanceof NamedPathRefusal) return error.message;
    throw error;
  }
  return isInside(root, target) ? undefined : outsideWorkingCopyText(path);
}

/**
 * `path` (absolute, or relative to `cwd`) relative to the working copy by its
 * text, or undefined when that text leaves it; the working copy itself is `""`.
 * Nothing is read and no link is followed: a held folder must not freeze the
 * gate. The file tools follow links in the helper (`outsideWorkingCopy`).
 */
export function workingCopyPath(cwd: string, path: string): string | undefined {
  if (path === "~" || path.startsWith("~/") || path.startsWith(`~${sep}`)) return undefined;
  const named = isAbsolute(path) ? resolve(path) : resolve(cwd, path);
  const rel = relative(resolve(cwd), named);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined;
  return rel;
}

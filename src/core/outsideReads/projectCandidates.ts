import { join } from "node:path";

/**
 * The pure half of project search (src/core/workspace/projectLocator.ts): the
 * folders it lists, how their names become candidates and which are picked.
 * It reads nothing, so the helper process that lists the folders and the
 * engine that assembles the answer from what streamed share it.
 */

export type Managed = { id: string; name: string; path: string };

export type Candidate = { path: string; base: string; repoId?: string };

export const MAX_RESULTS = 8;

/** Home children never entered: system directories, per the spec. */
// i18n-exempt: folder names on disk
export const SYSTEM_DIRS = new Set(["Library", "Applications"]);

/** Project parents under home. Documents is gone: it sits in iCloud Drive on a Mac. */
export const PROJECT_PARENTS = ["projects", "code", "src", "work", "dev"];

/** Each listed folder's child folder names, keyed by the folder as named. */
export type Listings = ReadonlyMap<string, readonly string[]>;

export function candidatesFrom(
  home: string,
  managed: readonly Managed[],
  listings: Listings,
): Candidate[] {
  const candidates = new Map<string, Candidate>();
  const add = (path: string, base: string, repoId?: string) => {
    if (!candidates.has(path)) candidates.set(path, { path, base, ...(repoId ? { repoId } : {}) });
  };
  // Managed repos first: adopted data never moves, so the registry's real
  // paths stand in for the fleet root's symlinks.
  for (const repo of managed) add(repo.path, repo.name, repo.id);
  for (const child of listings.get(home) ?? []) add(join(home, child), child);
  const github = join(home, "github");
  for (const org of listings.get(github) ?? []) {
    add(join(github, org), org);
    for (const repo of listings.get(join(github, org)) ?? []) add(join(github, org, repo), repo);
  }
  for (const parent of PROJECT_PARENTS) {
    const dir = join(home, parent);
    for (const child of listings.get(dir) ?? []) add(join(dir, child), child);
  }
  return [...candidates.values()];
}

/** Case-insensitive basename match: exact first, then substring, at most `MAX_RESULTS`. */
export function pick(candidates: readonly Candidate[], needle: string): Candidate[] {
  const exact: Candidate[] = [];
  const partial: Candidate[] = [];
  for (const candidate of candidates) {
    const base = candidate.base.toLowerCase();
    if (base === needle) exact.push(candidate);
    else if (base.includes(needle)) partial.push(candidate);
  }
  return [...exact, ...partial].slice(0, MAX_RESULTS);
}

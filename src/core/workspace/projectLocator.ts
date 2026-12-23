import { join } from "node:path";
import { guardFor } from "../outsideReads/droppedPlaces";
import { homeFolder } from "../outsideReads/homeFolder";
import type { OutsideItem } from "../outsideReads/outsideOps";
import { OutsideReader } from "../outsideReads/outsideReader";
import {
  candidatesFrom,
  type Listings,
  type Managed,
  PROJECT_PARENTS,
  pick,
} from "../outsideReads/projectCandidates";

/**
 * locate_project's host side (contract v1, spec section 1.4 + G-2): typed
 * project lookup on disk, replacing prompt-steered bash exploration.
 * Case-insensitive basename match - exact first, then substring - over a
 * fixed root list: the fleet root's managed repos (via the registry, so
 * adopted symlinks resolve to their real paths), ~/github at org and repo
 * level, the common project parents, and ~ one level deep. Never follows
 * symlinks out, never enters hidden or system directories. Read-only.
 *
 * Every read runs in a helper process the engine kills after 3 seconds
 * (src/core/outsideReads/, docs/outside-reads.md), so a folder macOS holds
 * behind a privacy question never holds the engine: Documents, Desktop,
 * Downloads, iCloud Drive's folders and /Volumes are never read, and a
 * folder that does not answer is named in the answer, not waited for.
 */

export type LocatedProject = {
  path: string;
  isGitRepo: boolean;
  origin?: string;
  repoId?: string;
  /** Its `.git` was not read in time, so `isGitRepo` says nothing. */
  unchecked?: true;
  /** It lies in a place Infinitary never reads, so its `.git` was not looked at. */
  neverRead?: true;
};

/** The results, in order, and what the search left unread: one note per kind. */
export type LocatedProjects = LocatedProject[] & { readonly notes: readonly string[] };

export type LocateOptions = {
  /** Managed repos (the fleet root's contents, by their real paths). */
  managed: Managed[];
  home?: string;
  /** Shared with every other outside read; absent, a reader that runs in this process. */
  outside?: OutsideReader;
};

export async function locateProject(
  name: string,
  options: LocateOptions,
): Promise<LocatedProjects> {
  const needle = name.trim().toLowerCase();
  const results: LocatedProject[] = [];
  const notes: string[] = [];
  const done = () => Object.assign(results, { notes }) as LocatedProjects;
  if (!needle) return done();
  const home = options.home ?? homeFolder();
  const reader = options.outside ?? new OutsideReader();
  const guard = guardFor(home, { volumes: true });

  const run = await reader.read({
    op: "search",
    home,
    needle,
    managed: options.managed,
    ...guard,
  });
  // What streamed before the end or the kill counts.
  const listings = new Map<string, readonly string[]>();
  const inspected = new Map<string, Extract<OutsideItem, { kind: "inspected" }>>();
  const skipped: string[] = [];
  for (const item of run.items) {
    if (item.kind === "listing") listings.set(item.dir, item.names);
    else if (item.kind === "inspected") inspected.set(item.path, item);
    else if (item.kind === "skipped") skipped.push(item.path);
  }
  const picked = pick(candidatesFrom(home, options.managed, listings as Listings), needle);
  for (const candidate of picked) {
    const found = inspected.get(candidate.path);
    results.push({
      path: candidate.path,
      isGitRepo: found?.isGitRepo ?? false,
      ...(found?.origin ? { origin: found.origin } : {}),
      ...(candidate.repoId ? { repoId: candidate.repoId } : {}),
      ...(found?.neverRead ? { neverRead: true as const } : {}),
      ...(found ? {} : { unchecked: true as const }),
    });
  }
  const never = [...new Set(skipped)];
  const silent =
    run.outcome === "held" ? [] : silentRoots(home, listings, never, run.outcome === "done");
  // i18n-exempt: served to the first mate, which stays English
  if (run.outcome === "held")
    notes.push(
      "Folder reads are paused because earlier ones did not answer, so none was searched.",
    );
  if (never.length > 0)
    notes.push(
      // i18n-exempt: served to the first mate, which stays English
      `Never read: ${never.join(", ")}. Infinitary never reads Documents, Desktop, Downloads or iCloud Drive. If the project is in one, ask the captain to move it to another folder, then propose the new path.`,
    );
  if (silent.length > 0 || (run.outcome === "killed" && never.length === 0)) {
    notes.push(
      // i18n-exempt: served to the first mate, which stays English
      `No answer from: ${silent.join(", ") || "folders that did not answer in time"}. Infinitary does not wait on a folder that is silent. If the project is in one, ask the captain on one decision card with a Choose folder action (effect kind open, target projects, folder true), which opens the system's folder picker on the captain's computer.`,
    );
  }
  return done();
}

/** The roots search looked at that never answered: a finished search has none left out but the missing. */
function silentRoots(
  home: string,
  listings: Listings,
  skipped: readonly string[],
  finished: boolean,
): string[] {
  if (finished) return [];
  return (
    [home, join(home, "github"), ...PROJECT_PARENTS.map((parent) => join(home, parent))]
      .filter((dir) => !listings.has(dir) && !skipped.includes(dir))
      // i18n-exempt: served to the first mate, which stays English
      .map((dir) => `${dir} (no answer)`)
  );
}

export function renderLocated(name: string, results: LocatedProjects): string {
  const left = results.notes.length > 0 ? `\n${results.notes.join("\n")}` : "";
  if (results.length === 0) {
    return `No project matching "${name}" found on disk. Ask the user with one decision card if the work needs it.${left}`;
  }
  const lines = results.map((result) => {
    const parts = [
      result.path,
      // i18n-exempt: served to the first mate, which stays English
      result.neverRead
        ? "never read (Infinitary does not read that place)"
        : result.unchecked
          ? "git status unknown (its folder did not answer)"
          : result.isGitRepo
            ? "git repo"
            : "not a git repo",
      ...(result.origin ? [`origin ${result.origin}`] : []),
      ...(result.repoId ? [`already managed (repo_id: ${result.repoId})`] : []),
    ];
    return `- ${parts.join(" | ")}`;
  });
  return (
    [`Found ${results.length} candidate${results.length > 1 ? "s" : ""}:`, ...lines].join("\n") +
    left
  );
}

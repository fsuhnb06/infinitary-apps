import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * What `pnpm check:changed` keeps of its last pass, and how it tells that a
 * rebase brought in only others' changes since (INF-8949 fix 1;
 * docs/testing.md, "After a rebase").
 *
 * A pass is kept as a commit whose tree is the working copy it checked,
 * uncommitted and untracked files included, and whose parent is the base it
 * checked against. The ref lives under `refs/worktree/`, so each working copy
 * of one repository keeps its own, and it keeps both commits from git's
 * garbage collection.
 */
export const PROOF_REF = "refs/worktree/check-changed-proof";

const git = (args: string[], cwd?: string, env?: NodeJS.ProcessEnv) =>
  execFileSync("git", args, {
    cwd,
    env: env ? { ...process.env, ...env } : undefined,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

const lines = (text: string) => text.split("\n").filter(Boolean);

/**
 * The tree of the working copy as it stands, built in a copy of the index so
 * the person's staging is left alone. The copy keeps the index's file stamps,
 * so git hashes only the files that changed since.
 */
export function workingTree(cwd?: string): string {
  const scratch = mkdtempSync(join(tmpdir(), "check-changed-index-"));
  try {
    const index = join(scratch, "index");
    const own = resolve(cwd ?? ".", git(["rev-parse", "--git-path", "index"], cwd));
    if (existsSync(own)) copyFileSync(own, index);
    const env = { GIT_INDEX_FILE: index };
    if (!existsSync(own)) git(["read-tree", "HEAD"], cwd, env);
    git(["add", "--all"], cwd, env);
    return git(["write-tree"], cwd, env);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Keep a pass: the working copy's tree, on top of the base it was checked against. */
export function recordProof(base: string, tree = workingTree(), cwd?: string): string {
  const proof = git(["commit-tree", tree, "-p", base, "-m", "check:changed passed"], cwd);
  git(["update-ref", PROOF_REF, proof], cwd);
  return proof;
}

export type Recheck =
  | { kind: "full"; reason: string }
  | {
      kind: "rebase";
      /** The pass this re-check stands on. */
      proof: string;
      /** False when the base did not move since the pass, so neither did the working copy. */
      moved: boolean;
      /** The branch's own changed files whose content the rebase changed. */
      changed: string[];
    };

/**
 * Whether the pass kept in `PROOF_REF` still proves the working copy, apart
 * from what a rebase onto `base` brought in.
 *
 * The rebase brought in only others' changes when the working copy is exactly
 * what git's own merge makes of the pass's changes on top of the new base: no
 * conflict, no resolution of one's own, no edit since. Then only the branch's
 * own files whose content that merge changed need their checks again, with
 * the typecheck for the files that import what the rebase changed.
 */
export function rebaseRecheck(base: string, tree = workingTree(), cwd?: string): Recheck {
  let proof: string;
  try {
    proof = git(["rev-parse", "--verify", "--quiet", `${PROOF_REF}^{commit}`], cwd);
  } catch {
    return { kind: "full", reason: "this working copy has no earlier pass" };
  }
  const provenBase = git(["rev-parse", `${proof}^1`], cwd);
  const provenTree = git(["rev-parse", `${proof}^{tree}`], cwd);
  let merged: string;
  try {
    // Exit status 1 is a conflict; it throws, as any other failure does.
    merged = lines(
      git(["merge-tree", "--write-tree", "--no-messages", `--merge-base=${provenBase}`, base, proof], cwd),
    )[0] ?? "";
  } catch {
    return { kind: "full", reason: "the earlier pass's changes do not merge cleanly onto this base" };
  }
  if (merged !== tree)
    return { kind: "full", reason: "the working copy differs from the earlier pass's changes on this base" };
  const own = new Set(lines(git(["diff", "--name-only", "--no-renames", "--diff-filter=ACMR", base, tree], cwd)));
  const changed = lines(git(["diff", "--name-only", "--no-renames", provenTree, tree], cwd)).filter((file) =>
    own.has(file),
  );
  return { kind: "rebase", proof, moved: base !== provenBase, changed };
}

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { insideFolderSync } from "../insideFolder";

/**
 * A working copy's own instructions and skills, which every crewmate's
 * coding session loads at its start (FI3-789): the project's AGENTS.md, or
 * its CLAUDE.md where it has none, and the skill folders under
 * `.claude/skills` and `.agents/skills`. Each backend serves them its own
 * way - Pi through the crewmate's resource loader, Claude through the
 * prompt it appends and a local plugin, Antigravity in the instructions at
 * the head of its conversation (docs/architecture.md section 5,
 * docs/claude-client.md, docs/antigravity-client.md) - but each reads them
 * here, from the working copy's root alone. An administrator's
 * `disableRepositorySkills` leaves the skills out and the instruction file
 * in. Opted-in personal resources are read separately by
 * `personalResources.ts`; configuration and the app's agentDir stay out.
 *
 * A link the working copy holds - committed by its repository or made by a
 * crewmate - is followed only to a target inside the working copy
 * (`insideFolderSync`): these reads run on the main thread, and one through a
 * link to a folder macOS protects would wait there on the person's answer.
 */

/** The instruction files a working copy may have, the first one present winning. */
export const PROJECT_INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md"] as const;

/** The folders a working copy keeps its skills in, the first one holding a name winning. */
export const PROJECT_SKILL_DIRS = [join(".claude", "skills"), join(".agents", "skills")] as const;

export type ProjectInstructions = { path: string; content: string };

export function projectInstructions(cwd: string): ProjectInstructions | undefined {
  for (const name of PROJECT_INSTRUCTION_FILES) {
    const plain = insideFolderSync(cwd, name);
    if (!plain) continue;
    try {
      if (!statSync(plain).isFile()) continue;
      return {
        path: join(cwd, name),
        content: readFileSync(plain, "utf8").replace(/^\uFEFF/, ""),
      };
    } catch {
      // Absent or unreadable: the next name, or none.
    }
  }
  return undefined;
}

/**
 * Where a session finds the working copy's skills: its folder, and whether
 * an administrator's policy turned them off (`disableRepositorySkills`,
 * docs/managed-policy.md). Every reader asks through this shape, so none
 * can list a working copy's skills without being told of the policy.
 */
export type SkillPlace = { cwd: string; noRepositorySkills?: true };

/** The working copy's skill folders, in the order a name is decided; none under the policy. */
export function projectSkillRoots(place: SkillPlace): string[] {
  if (place.noRepositorySkills) return [];
  return PROJECT_SKILL_DIRS.map((dir) => join(place.cwd, dir));
}

/**
 * Every skill folder of the working copy - a folder directly under one of
 * its skill folders that holds a SKILL.md - by its folder name, the first
 * skill folder holding a name winning.
 */
export function projectSkillFolders(place: SkillPlace): { name: string; dir: string }[] {
  if (place.noRepositorySkills) return [];
  return skillFolders(projectSkillRoots(place), place.cwd);
}

/**
 * Skills directly beneath explicit roots, the first folder holding a name
 * winning. Given `within`, a skill counts only when its folder and its
 * SKILL.md both lead nowhere out of it, and each `dir` is the skill's folder
 * by its own name under a root with no link on the way, as the skill is
 * named and found without `within`.
 */
export function skillFolders(roots: string[], within?: string): { name: string; dir: string }[] {
  const plain = (path: string) => (within === undefined ? path : insideFolderSync(within, path));
  const found = new Map<string, string>();
  for (const root of roots) {
    const plainRoot = plain(root);
    if (!plainRoot) continue;
    let entries: string[];
    try {
      entries = readdirSync(plainRoot);
    } catch {
      continue;
    }
    for (const name of entries.sort()) {
      if (name.startsWith(".") || found.has(name)) continue;
      const dir = join(plainRoot, name);
      const skill = plain(join(dir, "SKILL.md"));
      try {
        if (skill && statSync(skill).isFile()) found.set(name, dir);
      } catch {
        // Not a skill folder.
      }
    }
  }
  return [...found].map(([name, dir]) => ({ name, dir }));
}

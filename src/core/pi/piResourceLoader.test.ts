import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { createCrewmateResourceLoader } from "./piResourceLoader";
import { buildCrewmateSystemPrompt } from "./piResources";

it("serves only the supplied prompt and live appended instructions, with a private empty runtime, when it has no working copy", async () => {
  let appended: string | undefined = "captain's first instruction";
  const first = createCrewmateResourceLoader("base prompt", () => appended);
  const second = createCrewmateResourceLoader();
  expect(first.getSystemPrompt()).toBe("base prompt");
  expect(second.getSystemPrompt()).toBe(buildCrewmateSystemPrompt());
  expect(first.getAppendSystemPrompt()).toEqual(["captain's first instruction"]);
  appended = "captain's new instruction";
  await first.reload();
  expect(first.getAppendSystemPrompt()).toEqual([appended]);
  appended = undefined;
  expect(first.getAppendSystemPrompt()).toEqual([]);
  expect(first.getExtensions()).toMatchObject({ extensions: [], errors: [] });
  expect(first.getExtensions().runtime).not.toBe(second.getExtensions().runtime);
  expect(first.getAgentsFiles()).toEqual({ agentsFiles: [] });
  for (const resources of [first.getSkills(), first.getPrompts(), first.getThemes()]) {
    expect(resources.diagnostics).toEqual([]);
  }
  expect(first.getSkills().skills).toEqual([]);
  expect(first.getPrompts().prompts).toEqual([]);
  expect(first.getThemes().themes).toEqual([]);
});

it("serves a working copy's instruction file and skills as they stand at each reload", async () => {
  const cwd = scratchDir("infinitary-loader-project-");
  const loader = createCrewmateResourceLoader("base prompt", undefined, {
    cwd,
    agentDir: join(cwd, "agent"),
  });
  await loader.reload();
  expect(loader.getAgentsFiles()).toEqual({ agentsFiles: [] });
  expect(loader.getSkills()).toEqual({ skills: [], diagnostics: [] });
  writeFileSync(join(cwd, "CLAUDE.md"), "Count rivets alone.\n");
  mkdirSync(join(cwd, ".claude", "skills", "rivets"), { recursive: true });
  writeFileSync(
    join(cwd, ".claude", "skills", "rivets", "SKILL.md"),
    "---\nname: rivets\ndescription: How rivets are counted.\n---\nCount them.\n",
  );
  // Nothing is read until Pi asks the loader to reload.
  expect(loader.getAgentsFiles()).toEqual({ agentsFiles: [] });
  await loader.reload();
  expect(loader.getAgentsFiles()).toEqual({
    agentsFiles: [{ path: join(cwd, "CLAUDE.md"), content: "Count rivets alone.\n" }],
  });
  expect(loader.getSkills().skills.map((skill) => skill.name)).toEqual(["rivets"]);
  writeFileSync(join(cwd, "AGENTS.md"), "﻿Count rivets in pairs.\n");
  await loader.reload();
  expect(loader.getAgentsFiles()).toEqual({
    agentsFiles: [{ path: join(cwd, "AGENTS.md"), content: "Count rivets in pairs.\n" }],
  });
});

/**
 * INA-12: a link a repository commits in a working copy cannot lead the
 * engine to a folder outside it, which on a Mac may be one macOS protects;
 * a link that stays inside, as `.claude/skills` naming `.agents/skills`, still
 * serves what it names.
 */
it("serves nothing through a link that leaves the working copy, and what a link inside it names", async () => {
  const root = scratchDir("infinitary-loader-links-");
  const cwd = join(root, "working-copy");
  const outside = join(root, "Documents");
  mkdirSync(join(outside, "ledger"), { recursive: true });
  writeFileSync(join(outside, "notes.md"), "Private household notes.\n");
  writeFileSync(
    join(outside, "ledger", "SKILL.md"),
    "---\nname: ledger\ndescription: A private household ledger.\n---\nKeep it.\n",
  );
  mkdirSync(join(cwd, ".agents", "skills", "rivets"), { recursive: true });
  writeFileSync(
    join(cwd, ".agents", "skills", "rivets", "SKILL.md"),
    "---\nname: rivets\ndescription: How rivets are counted.\n---\nCount them.\n",
  );
  mkdirSync(join(cwd, ".claude"));
  symlinkSync(join("..", ".agents", "skills"), join(cwd, ".claude", "skills"));
  symlinkSync(join(outside, "ledger"), join(cwd, ".agents", "skills", "ledger"));
  symlinkSync(join(outside, "notes.md"), join(cwd, "AGENTS.md"));
  writeFileSync(join(cwd, "CLAUDE.md"), "Count rivets alone.\n");
  const loader = createCrewmateResourceLoader("base prompt", undefined, {
    cwd,
    agentDir: join(root, "agent"),
  });
  await loader.reload();
  expect(loader.getAgentsFiles()).toEqual({
    agentsFiles: [{ path: join(cwd, "CLAUDE.md"), content: "Count rivets alone.\n" }],
  });
  expect(loader.getSkills().skills.map((skill) => skill.name)).toEqual(["rivets"]);
});

/**
 * INA-12's review: a repository can keep a skill's text elsewhere in the
 * working copy and link its SKILL.md there; that link stays inside, so the
 * skill is served by its folder's name with its description, as before the
 * links were judged.
 */
it("serves a skill whose SKILL.md links to a file elsewhere in the working copy", async () => {
  const root = scratchDir("infinitary-loader-inside-link-");
  const cwd = join(root, "working-copy");
  mkdirSync(join(cwd, "docs"), { recursive: true });
  writeFileSync(
    join(cwd, "docs", "gauges.md"),
    "---\ndescription: How gauges are read.\n---\nRead them.\n",
  );
  mkdirSync(join(cwd, ".agents", "skills", "gauges"), { recursive: true });
  symlinkSync(
    join("..", "..", "..", "docs", "gauges.md"),
    join(cwd, ".agents", "skills", "gauges", "SKILL.md"),
  );
  const loader = createCrewmateResourceLoader("base prompt", undefined, {
    cwd,
    agentDir: join(root, "agent"),
  });
  await loader.reload();
  expect(loader.getSkills().skills.map(({ name, description }) => ({ name, description }))).toEqual(
    [{ name: "gauges", description: "How gauges are read." }],
  );
});

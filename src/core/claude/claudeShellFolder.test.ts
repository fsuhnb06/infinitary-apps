/**
 * Which recorded shell folder a reattached crewmate's shell goes back to
 * (docs/claude-client.md, "A waiting client lets go"): only one inside its
 * working copy, a folder whose name starts with two dots included.
 */
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { folderToRestore } from "./claudeShellFolder";

it("goes back to a folder inside the working copy, never to one beside it", async () => {
  const root = realpathSync(scratchDir("infinitary-shell-folder-"));
  const cwd = join(root, "worktree");
  for (const folder of [join(cwd, "..build"), join(root, "beside")])
    mkdirSync(folder, { recursive: true });

  expect(await folderToRestore(join(cwd, "..build"), cwd)).toBe(join(cwd, "..build"));
  expect(await folderToRestore(join(root, "beside"), cwd)).toBeUndefined();
  expect(await folderToRestore(cwd, cwd)).toBeUndefined();
});

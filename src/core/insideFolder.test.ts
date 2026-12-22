import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { insideFolder, insideFolderSync } from "./insideFolder";

/**
 * INA-12's goal: a link a crewmate or a repository puts in a working copy or
 * the personal workspace cannot lead the engine to a folder outside it. A
 * scratch tree stands in for the working copy, with a sibling folder for the
 * place outside it, as macOS's protected folders are.
 */
function tree(): { folder: string; outside: string } {
  const root = scratchDir("infinitary-inside-folder-");
  const folder = join(root, "working-copy");
  const outside = join(root, "Downloads");
  mkdirSync(join(folder, ".agents", "skills", "release"), { recursive: true });
  mkdirSync(join(folder, ".claude"), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(folder, "AGENTS.md"), "# Project\n");
  writeFileSync(join(folder, ".agents", "skills", "release", "SKILL.md"), "---\n---\n");
  writeFileSync(join(outside, "panel.tsx"), "export default 1;\n");
  return { folder, outside };
}

const walks = [
  ["synchronously", async (folder: string, path: string) => insideFolderSync(folder, path)],
  ["asynchronously", insideFolder],
] as const;

describe.each(walks)("insideFolder, walked %s", (_, walk) => {
  it("answers a path with no link on the way as it is", async () => {
    const { folder } = tree();
    expect(await walk(folder, "AGENTS.md")).toBe(join(folder, "AGENTS.md"));
    expect(await walk(folder, join(folder, ".agents", "skills"))).toBe(
      join(folder, ".agents", "skills"),
    );
  });

  it("follows a link whose target stays inside, to the file it names", async () => {
    const { folder } = tree();
    symlinkSync("AGENTS.md", join(folder, "CLAUDE.md"));
    symlinkSync(join("..", ".agents", "skills"), join(folder, ".claude", "skills"));
    expect(await walk(folder, "CLAUDE.md")).toBe(join(folder, "AGENTS.md"));
    expect(await walk(folder, join(".claude", "skills", "release", "SKILL.md"))).toBe(
      join(folder, ".agents", "skills", "release", "SKILL.md"),
    );
  });

  it("answers nothing for a link that leaves the folder, and for every path below it", async () => {
    const { folder, outside } = tree();
    symlinkSync(outside, join(folder, "clock"));
    symlinkSync(join("..", "Downloads"), join(folder, "notes"));
    symlinkSync(join(outside, "panel.tsx"), join(folder, "CLAUDE.md"));
    expect(await walk(folder, "clock")).toBeUndefined();
    expect(await walk(folder, join("clock", "panel.tsx"))).toBeUndefined();
    expect(await walk(folder, join("notes", "panel.tsx"))).toBeUndefined();
    expect(await walk(folder, "CLAUDE.md")).toBeUndefined();
  });

  it("answers nothing for a link inside that leads to one out", async () => {
    const { folder, outside } = tree();
    symlinkSync(outside, join(folder, "away"));
    symlinkSync("away", join(folder, "clock"));
    expect(await walk(folder, join("clock", "panel.tsx"))).toBeUndefined();
  });

  it("answers nothing for a path whose own text leaves the folder", async () => {
    const { folder } = tree();
    expect(await walk(folder, join("..", "Downloads", "panel.tsx"))).toBeUndefined();
  });

  it("ends a loop of links with nothing", async () => {
    const { folder } = tree();
    symlinkSync("loop-b", join(folder, "loop-a"));
    symlinkSync("loop-a", join(folder, "loop-b"));
    expect(await walk(folder, join("loop-a", "AGENTS.md"))).toBeUndefined();
  });

  it("answers a path whose part is not there as written, for the caller's read to find missing", async () => {
    const { folder } = tree();
    expect(await walk(folder, join("absent", "panel.tsx"))).toBe(
      join(folder, "absent", "panel.tsx"),
    );
  });
});

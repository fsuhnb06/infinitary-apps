import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { listOffPanels } from "./offPanelInventory";

// INA-12: a crewmate can link a panel's manifest to a file outside the
// personal workspace, which could sit in a folder macOS protects (a scratch
// folder stands in for it); the list of panels to take off never reads it.
it("names a panel whose manifest is a link out of the workspace by its folder, reading nothing through it", async () => {
  const workspace = scratchDir("infinitary-off-panels-");
  const outside = scratchDir("infinitary-off-panels-documents-");
  writeFileSync(join(outside, "manifest.json"), JSON.stringify({ title: "Household ledger" }));
  mkdirSync(join(workspace, "clock"));
  writeFileSync(join(workspace, "clock", "panel.tsx"), "export default () => null;");
  symlinkSync(join(outside, "manifest.json"), join(workspace, "clock", "manifest.json"));
  const panels = await listOffPanels(workspace);
  expect(panels.map(({ id, source, title }) => ({ id, source, title }))).toEqual([
    { id: "clock", source: "yours", title: "clock" },
  ]);
});

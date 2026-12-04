import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { fileSizeWords } from "../../src/shared/attachments";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { seedKeptFiles } from "./keptFilesFixtures";
import { launchApp } from "./launch";
import { settingRow } from "./settings";
import { focusOn, pressKey, pressWindowKey } from "./windowKeys";

/**
 * Keep a closed task's working files (INF-8658's approved plan, part 1;
 * docs/task-retention.md, "Keeping working files longer"), driven by keys
 * as docs/keyboard.md's "A new feature" asks: a longer time chosen in
 * Settings → General is saved; a shorter time that ends kept files says how
 * many tasks' files go and asks once, with Keep focused so Enter keeps them;
 * confirming deletes only those; Open folder asks the system to open the
 * folder (recorded here instead of opening Finder); Remove asks once and
 * deletes everything kept, and focus comes back to the row; Purge task data
 * deletes kept files too, and the row stops counting them.
 */

const DAY = 24 * 60 * 60 * 1000;
const EVIDENCE_BYTES = 6000;

async function openGeneral(app: Parameters<typeof pressWindowKey>[0], page: Page) {
  // Settings by its key; General is its first tab.
  await pressWindowKey(app, ",", ["meta"]);
  await expect(
    page.getByRole("tab", { name: m.settingsGeneralHeading(), exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(settingRow(page, "kept-working-files")).toBeVisible();
}

/**
 * The length the keyboard picks: a closed select's step keys change it only
 * on Linux (and Windows); on the Mac they open the system menu, which the
 * page cannot drive, so there the focused select takes the option directly.
 * Each key there saves the length it lands on, and a shorter one that ends
 * kept files asks and holds the select, so a shorter pick takes one key.
 */
async function pickLength(select: Locator, steps: string[], value: string) {
  if (process.platform === "linux") {
    for (const key of steps) await pressKey(select, key);
  } else {
    await focusOn(select);
    await select.selectOption(value);
  }
}

test("choose, keep, shorten and remove kept working files from the keyboard", async () => {
  const userDataDir = scratchDir("infinitary-kept-files-");
  const keptDir = join(userDataDir, "kept-files");

  // First start: 90 days, chosen from a week by keys, is saved with no question.
  const first = await launchApp({ userDataDir });
  try {
    await openGeneral(first.app, first.page);
    const select = settingRow(first.page, "kept-working-files").getByRole("combobox", {
      name: m.settingsGeneralKeptFilesLength(),
    });
    await expect(select).toHaveValue("week");
    await pickLength(select, ["ArrowDown", "ArrowDown"], "90-days");
    await expect
      .poll(() => first.page.evaluate(() => window.infinitary.retention.keptFiles()))
      .toMatchObject({ length: "90-days", tasks: 0 });
    await expect(
      settingRow(first.page, "kept-working-files").locator("[data-kept-files-question]"),
    ).toHaveCount(0);
  } finally {
    await first.close();
  }

  // Two tasks' files kept apart: one closed 40 days ago, which a week or 30
  // days would end, and one closed 2 days ago, which every length keeps.
  const now = Date.now();
  seedKeptFiles(userDataDir, [
    { key: "OLD-1", closedAt: now - 40 * DAY, evidenceBytes: EVIDENCE_BYTES },
    { key: "NEW-2", closedAt: now - 2 * DAY, evidenceBytes: EVIDENCE_BYTES },
  ]);

  const second = await launchApp({ userDataDir });
  try {
    const { app, page } = second;
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as { __keptOpened?: string[] }).__keptOpened = opened;
      shell.openPath = async (path: string) => {
        opened.push(path);
        return "";
      };
    });
    await openGeneral(app, page);
    const row = settingRow(page, "kept-working-files");
    const select = row.getByRole("combobox", { name: m.settingsGeneralKeptFilesLength() });
    const question = row.locator("[data-kept-files-question]");
    await expect(select).toHaveValue("90-days");
    await expect(row.locator("[data-kept-files-held]")).toHaveText(
      m.settingsGeneralKeptFilesHeld({ count: 2, size: fileSizeWords(2 * EVIDENCE_BYTES) }),
    );

    // A week would end OLD-1's time: the row asks once, naming one task, with Keep focused.
    await pickLength(select, ["Home"], "week");
    await expect(question).toContainText(
      m.settingsGeneralKeptFilesShorterQuestion({
        count: 1,
        length: m.settingsGeneralKeptFilesWeek(),
      }),
    );
    const keep = question.getByRole("button", { name: m.settingsGeneralKeptFilesKeep() });
    await expect(keep).toBeFocused();
    await pressKey(keep, "Enter");
    await expect(question).toHaveCount(0);
    await expect(select).toBeFocused();
    await expect(select).toHaveValue("90-days");
    expect(readdirSync(keptDir).sort()).toEqual(["NEW-2", "OLD-1", "index.json"]);

    // Asked again and confirmed: OLD-1's files go, NEW-2's stay, a week is saved.
    await pickLength(select, ["Home"], "week");
    await expect(keep).toBeFocused();
    await pressKey(keep, "Tab");
    const shorten = question.getByRole("button", {
      name: m.settingsGeneralKeptFilesShorterConfirm(),
    });
    // Tab from Keep reaches the confirming button, the one key between keeping and deleting.
    await expect(shorten).toBeFocused();
    await pressKey(shorten, "Enter");
    await expect(question).toHaveCount(0);
    await expect(select).toHaveValue("week");
    await expect.poll(() => existsSync(join(keptDir, "OLD-1"))).toBe(false);
    expect(existsSync(join(keptDir, "NEW-2", "evidence", "after.png"))).toBe(true);
    await expect(row.locator("[data-kept-files-held]")).toHaveText(
      m.settingsGeneralKeptFilesHeld({ count: 1, size: fileSizeWords(EVIDENCE_BYTES) }),
    );

    // Open folder asks the system to open the Kept working files folder.
    await pressKey(row.getByRole("button", { name: m.settingsGeneralKeptFilesOpen() }), "Enter");
    await expect
      .poll(() =>
        app.evaluate(() => (globalThis as { __keptOpened?: string[] }).__keptOpened ?? []),
      )
      .toEqual([keptDir]);

    // Remove asks once; Keep is focused, so the confirming button is a Tab away.
    const remove = row.getByRole("button", { name: m.settingsGeneralKeptFilesRemove() });
    await pressKey(remove, "Enter");
    await expect(question).toContainText(m.settingsGeneralKeptFilesRemoveQuestion());
    await expect(keep).toBeFocused();
    await pressKey(keep, "Tab");
    const removeAll = question.getByRole("button", {
      name: m.settingsGeneralKeptFilesRemoveConfirm(),
    });
    // Tab from Keep reaches the confirming button, the one key between keeping and deleting.
    await expect(removeAll).toBeFocused();
    await pressKey(removeAll, "Enter");
    await expect(question).toHaveCount(0);
    await expect(remove).toHaveCount(0);
    await expect(row.locator("[data-kept-files-held]")).toHaveCount(0);
    // Remove's button is gone with what it removed, so focus comes back to the length.
    await expect(select).toBeFocused();
    await expect.poll(() => existsSync(join(keptDir, "NEW-2"))).toBe(false);
  } finally {
    await second.close();
  }

  // Purge task data deletes kept files with the tasks (the captain's purge
  // answer on INF-8658), and the row above it stops counting them.
  // LATE-3's files were kept after the Remove above, so they carry that
  // moment: files kept before a recorded Remove go at the next start's pass.
  seedKeptFiles(userDataDir, [
    {
      key: "LATE-3",
      closedAt: Date.now() - 2 * DAY,
      evidenceBytes: EVIDENCE_BYTES,
      keptAt: Date.now(),
    },
  ]);
  const third = await launchApp({ userDataDir });
  try {
    const { app, page } = third;
    await openGeneral(app, page);
    const row = settingRow(page, "kept-working-files");
    await expect(row.locator("[data-kept-files-held]")).toHaveText(
      m.settingsGeneralKeptFilesHeld({ count: 1, size: fileSizeWords(EVIDENCE_BYTES) }),
    );
    const purge = settingRow(page, "purge-task-data");
    await pressKey(purge.getByRole("button", { name: m.settingsGeneralPurgeButton() }), "Enter");
    await pressKey(purge.getByRole("button", { name: m.settingsGeneralPurgeConfirm() }), "Enter");
    await expect.poll(() => existsSync(join(keptDir, "LATE-3"))).toBe(false);
    await expect(row.locator("[data-kept-files-held]")).toHaveCount(0);
    await expect(row.getByRole("button", { name: m.settingsGeneralKeptFilesRemove() })).toHaveCount(
      0,
    );
  } finally {
    await third.close();
  }
});

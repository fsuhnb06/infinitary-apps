import * as m from "@shared/i18n/messages.generated";
import { SMALLEST_WINDOW } from "@shared/smallestWindow";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { afterNextFrame, shown } from "./devicesTab";
import { freshHome, subscribed } from "./freshHome";
import { speak } from "./languageSweep";
import { openWindow } from "./window";

/**
 * The defect: Settings, Projects' task key field was as wide as thirteen
 * characters, so it drew its Polish placeholder "Z nazwy projektu" cut to
 * "Z nazwy projel", and its German, Spanish, French, Portuguese and
 * Vietnamese ones cut the same way. The language sweep cannot see the cut: Chromium leaves a
 * placeholder out of a field's scroll width on Linux and on some Macs.
 */

/** How wide `words` draw in `field`'s own type, in px. */
function drawnWidth(field: HTMLInputElement, words: string): number {
  const style = getComputedStyle(field);
  const probe = document.createElement("span");
  probe.style.font = style.font;
  probe.style.letterSpacing = style.letterSpacing;
  probe.style.fontFeatureSettings = style.fontFeatureSettings;
  probe.style.whiteSpace = "pre";
  probe.style.position = "absolute";
  probe.textContent = words;
  document.body.append(probe);
  const width = probe.getBoundingClientRect().width;
  probe.remove();
  return width;
}

test("the task key field shows its whole placeholder in every language", {
  timeout: 60000,
}, async () => {
  await page.viewport(SMALLEST_WINDOW.width, SMALLEST_WINDOW.height);
  await openWindow(fakeBridge(subscribed(freshHome())));
  await userEvent.click(page.getByRole("button", { name: m.shellTopBarSettings(), exact: true }));
  const cut: string[] = [];
  for (const tag of m.CATALOG_LANGUAGES) {
    speak(tag);
    await afterNextFrame();
    (await shown('[data-settings-tab="projects"]')).click();
    await shown('[data-settings-section="projects"]');
    const placeholder = m.settingsAddProjectTaskKeyPlaceholder();
    const field = () =>
      page
        .getByLabelText(m.settingsAddProjectTaskKey(), { exact: true })
        .query() as HTMLInputElement | null;
    await expect.poll(() => field()?.placeholder).toBe(placeholder);
    await document.fonts.ready;
    const shownField = field() as HTMLInputElement;
    const style = getComputedStyle(shownField);
    const room =
      shownField.clientWidth -
      Number.parseFloat(style.paddingInlineStart) -
      Number.parseFloat(style.paddingInlineEnd);
    const needs = drawnWidth(shownField, placeholder);
    if (needs > room) cut.push(`${tag}: "${placeholder}" needs ${needs}px, has ${room}px`);
  }
  expect(cut).toEqual([]);
});

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readerFormatPage } from "./AllowanceReaderSheet";

/**
 * The allowance reader sheet links the docs site's section on the JSON a
 * reader prints, which the captain asked for, in the person's language.
 * Each language's page must keep the section, or the link lands at the top
 * of the page: a translated heading names its id as `{#id}`, and an English
 * heading's id is its words in lowercase joined by hyphens.
 */

const LANGUAGES = ["en", "ar", "de", "es", "fr", "ja", "ko", "pt-BR", "zh-Hans", "zh-Hant"];

describe("the reader sheet's docs link", () => {
  it("names the page in the person's language", () => {
    expect(readerFormatPage("en")).toBe(
      "https://docs.getinfinitary.com/subscriptions-and-quota/#claude-code-access-through-a-hub",
    );
    expect(readerFormatPage("zh-Hans")).toBe(
      "https://docs.getinfinitary.com/zh-hans/subscriptions-and-quota/#claude-code-access-through-a-hub",
    );
  });

  it.each(LANGUAGES)("lands on a section the %s page has, which shows the JSON", (language) => {
    const address = new URL(readerFormatPage(language));
    const file = new URL(
      `../../../../docs-site/src/content/docs${address.pathname.replace(/\/$/, "")}.md`,
      import.meta.url,
    );
    const page = readFileSync(file, "utf8");
    const id = address.hash.slice(1);
    const headings = page.split("\n").filter((line) => line.startsWith("#"));
    const heading = headings.find(
      (line) =>
        line.endsWith(`{#${id}}`) ||
        line
          .replace(/^#+\s*/, "")
          .toLowerCase()
          .replace(/\s+/g, "-") === id,
    );
    expect(heading).toBeDefined();
    const section = page.slice(page.indexOf(heading as string));
    const next = section.slice(1).search(/\n#{1,3} /);
    expect(section.slice(0, next).includes('"left_percent"')).toBe(true);
  });
});

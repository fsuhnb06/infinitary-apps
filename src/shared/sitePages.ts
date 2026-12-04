import { SOURCE_LANGUAGE } from "./i18n/languages.ts";

/**
 * Pages of the project's website that the desktop app and the phone both open. The privacy policy is English only:
 * the site serves no translated copy, so a language's own address would not answer.
 */
export const PRIVACY_POLICY_PAGE = "https://getinfinitary.com/privacy/";
/** Where a person gets Infinitary for their computer, which the phone's first screen names. */
export const DOWNLOADS_PAGE = "https://getinfinitary.com/downloads/";
/**
 * Infinitary for iPhone and iPad on the App Store: the phone's General settings open it, the desktop's phone panel
 * draws it as a code for the phone's camera, and `infinitary link --phone` prints it. The address names no country, so
 * Apple sends each visitor to their own country's store.
 */
/** Where the docs site is published; its own pages and the app's links to them name it. */
export const DOCS_SITE = "https://docs.getinfinitary.com";
/**
 * A docs site page and one of its sections in the person's language. English keeps the bare address and every other
 * language lives under its tag in lowercase; a language the site has not shipped yet redirects to the English page.
 * The section is the heading's `{#id}`, which every language's page keeps in English.
 */
export function docsPage(page: string, section: string, language: string): string {
  const segment = language === SOURCE_LANGUAGE ? "" : `${language.toLowerCase()}/`;
  return `${DOCS_SITE}/${segment}${page}/#${section}`;
}
export const APP_STORE_PAGE = "https://apps.apple.com/app/infinitary/id6838484382";

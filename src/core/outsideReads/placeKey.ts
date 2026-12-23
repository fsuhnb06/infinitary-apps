import { normalize, sep } from "node:path";

/**
 * Comparing paths by their text alone. This module asks nothing of the
 * system it runs on: a caller passes how names compare there, so a module
 * the test setup loads early (`hostEnv.ts`) can use it without fixing which
 * system a later test's stand-in says it runs on.
 */

/** Whether a system's own disk compares names without case, as a Mac's and Windows' do. */
export function foldsCase(platform: string): boolean {
  return platform === "darwin" || platform === "win32";
}

/**
 * A path's text as a disk compares names, so two spellings of one place
 * meet: normalized, with no trailing separator, and in one case where names
 * fold. Nothing is read, so a link is not seen through.
 */
export function placeKey(path: string, caseInsensitive: boolean): string {
  const normalized = normalize(path);
  const trimmed =
    normalized.length > 1 && normalized.endsWith(sep) ? normalized.slice(0, -1) : normalized;
  return caseInsensitive ? trimmed.toLowerCase() : trimmed;
}

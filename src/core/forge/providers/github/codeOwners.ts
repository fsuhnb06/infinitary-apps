import type { PullReviewer } from "@shared/pullReview";

/**
 * Where GitHub looks for a repository's code owners on the branch a pull
 * request merges into, in its own order: the first file found is the one it
 * uses (GitHub's "About code owners", "CODEOWNERS file location").
 */
export const CODEOWNERS_PATHS = [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"] as const;

/** One line of a CODEOWNERS file: a path pattern and the owners it names, none for a line that clears them. */
export type CodeOwnersRule = { pattern: RegExp; owners: PullReviewer[] };

/**
 * A CODEOWNERS file's rules in file order. A pattern follows GitHub's
 * gitignore-like rules: one with no slash but at its end matches at any
 * depth, a leading slash or one in the middle anchors it to the top, a
 * trailing slash matches only a folder's contents, `*` stays within one
 * folder, `**` crosses folders, and a pattern ending in a lone `*` matches
 * only that folder's own files. Owners are `@user` and `@org/team` handles;
 * an email owner names no handle the host would show, so it is left out.
 */
export function parseCodeOwners(text: string): CodeOwnersRule[] {
  const rules: CodeOwnersRule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, "").trim();
    if (!line) continue;
    const [pattern, ...owners] = line.split(/\s+/);
    if (!pattern) continue;
    const regex = patternRegex(pattern);
    if (!regex) continue;
    rules.push({
      pattern: regex,
      owners: owners.flatMap((owner): PullReviewer[] => {
        if (!owner.startsWith("@") || owner.length < 2) return [];
        const name = owner.slice(1);
        return [{ name, ...(name.includes("/") ? { team: true as const } : {}), codeOwner: true }];
      }),
    });
  }
  return rules;
}

function patternRegex(pattern: string): RegExp | undefined {
  // GitHub ignores a line using gitignore syntax it does not support.
  if (pattern.startsWith("!") || pattern.includes("[")) return undefined;
  const folder = pattern.endsWith("/");
  const trimmed = pattern.replace(/^\/+/, "").replace(/\/+$/, "");
  if (!trimmed) return pattern.startsWith("/") ? /^.*$/ : undefined;
  const anchored = pattern.startsWith("/") || trimmed.includes("/");
  let body = "";
  for (let i = 0; i < trimmed.length; i++) {
    const char = trimmed[i] as string;
    if (char === "*" && trimmed[i + 1] === "*") {
      const slash = trimmed[i + 2] === "/";
      body += slash ? "(?:.*/)?" : ".*";
      i += slash ? 2 : 1;
    } else if (char === "*") body += "[^/]*";
    else if (char === "?") body += "[^/]";
    else body += char.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  const lone = /(^|[^*])\*$/.test(trimmed);
  const rest = folder ? "/.*" : lone ? "" : "(?:/.*)?";
  return new RegExp(`^${anchored ? "" : "(?:.*/)?"}${body}${rest}$`);
}

/**
 * Who GitHub asks as code owners when a pull request changing `files` is
 * ready for review: for each file, the owners of the last rule that matches
 * it, each once in the order first met, leaving out the pull request's own
 * author, whom GitHub never asks.
 */
export function codeOwnersFor(
  rules: readonly CodeOwnersRule[],
  files: readonly string[],
  author?: string,
): PullReviewer[] {
  const asked = new Map<string, PullReviewer>();
  for (const file of files) {
    let owners: PullReviewer[] | undefined;
    for (const rule of rules) if (rule.pattern.test(file)) owners = rule.owners;
    for (const owner of owners ?? []) {
      const key = owner.name.toLowerCase();
      if (author && key === author.toLowerCase()) continue;
      if (!asked.has(key)) asked.set(key, owner);
    }
  }
  return [...asked.values()];
}

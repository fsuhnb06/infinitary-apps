import type { Stats } from "node:fs";
import { readdir, readlink, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import {
  NamedPathRefusal,
  type NamedPathRefusalReason,
  namedFolderEntries,
  namedPath,
  plainWithin,
} from "../outsideReads/namedPath";
import type { OutsideReader } from "../outsideReads/outsideReader";
import { hostPlatform } from "../platform";

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

/** A Git Bash, MSYS, Cygwin or WSL drive path as Windows names it: `/c/x` is `C:\x`. */
function windowsShellPath(path: string): string {
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) return path;
  const match = path.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i);
  if (!match) return path;
  return `${(match[1] ?? "").toUpperCase()}:\\${match[2]?.replaceAll("/", "\\") ?? ""}`;
}

/**
 * The absolute path a Pi file tool opens for the path a call names, resolved
 * as Pi's own tools resolve it (`resolveToCwd`, which the package does not
 * export): odd spaces made plain, a leading `@` dropped, a Windows shell
 * drive path made native, `~` the home folder and a `file://` address a
 * path. The look and the tool must agree on the path, or the look answers
 * for one path and the tool opens another.
 */
export function piToolPath(named: string, cwd: string): string {
  const windows = hostPlatform() === "win32";
  const own = (path: string) => {
    const native = windows ? windowsShellPath(path) : path;
    if (native === "~") return homedir();
    if (native.startsWith("~/") || (windows && native.startsWith("~\\")))
      return join(homedir(), native.slice(2));
    return /^file:\/\//.test(native) ? fileURLToPath(native) : native;
  };
  const stripped = named.replace(UNICODE_SPACES, " ");
  const path = own(stripped.startsWith("@") ? stripped.slice(1) : stripped);
  return isAbsolute(path) ? resolve(path) : resolve(own(cwd), path);
}

/**
 * The path to hand a Pi file tool for the one a call names (`named`, under
 * the session's `cwd`): `undefined` to run the call as named, inside the
 * working copy with no link on the way, where no helper starts; otherwise the
 * real path the outside-read helper found, or the resolved path when nothing
 * is there. A place never read, or one that did not answer within 3 seconds,
 * throws the helper's words.
 */
async function lookedPath(
  named: string,
  cwd: string,
  outside: OutsideReader | undefined,
): Promise<string | undefined> {
  const path = piToolPath(named, cwd);
  if (await plainWithin(cwd, path)) return undefined;
  return (await namedPath(path, outside))?.real ?? path;
}

type PathParams = { path?: string };

/**
 * `tool` with the path its call names looked at before Pi's own code runs:
 * Pi's tools touch the path they are handed before any operation the app can
 * give them (read's existence check and its other spellings, find's search
 * for a repository above it, and the real path edit and write queue on).
 */
function lookedFirst(
  tool: ToolDefinition,
  cwd: string,
  outside: OutsideReader | undefined,
): ToolDefinition {
  return {
    ...tool,
    execute: async (id, params, signal, onUpdate, ctx) => {
      const base = ctx?.cwd || cwd;
      const named = (params as PathParams).path || ".";
      const looked = await lookedPath(named, base, outside);
      if (looked === undefined) return tool.execute(id, params, signal, onUpdate, ctx);
      return tool.execute(id, { ...(params as PathParams), path: looked }, signal, onUpdate, ctx);
    },
  };
}

// i18n-exempt: served to a crewmate, which stays English
const NOT_READ: Record<NamedPathRefusalReason, string> = {
  never: "never read: it is in Documents, Desktop, Downloads or iCloud Drive, or leads there",
  silent: "not read: it did not answer within 3 seconds",
  waiting: "not looked at: reads that did not answer are still waiting to end",
  failed: "could not be looked at",
};

/**
 * ls's file-system calls for one listing. A folder outside the working copy,
 * or one with a link on the way, is listed in a helper, never in the engine;
 * in the working copy a link whose target leaves it is looked at in a helper.
 * Each entry's kind is found while listing, so the stat Pi takes of each entry
 * answers from it, and an entry that was not read stays in the listing with
 * why, where Pi's own ls would leave out an entry it cannot stat.
 */
function lsOperations(cwd: string, outside: OutsideReader | undefined) {
  const listed = new Map<string, Map<string, boolean>>();
  const entriesOf = async (folder: string): Promise<Map<string, boolean>> => {
    const kinds = new Map<string, boolean>();
    const notRead = (name: string, reason: NamedPathRefusalReason) =>
      kinds.set(`${name} (${NOT_READ[reason]})`, false);
    if (!(await plainWithin(cwd, folder))) {
      for (const entry of await namedFolderEntries(folder, outside))
        if (entry.type === "protected") notRead(entry.name, "never");
        else kinds.set(entry.name, entry.type === "folder" || entry.target === "folder");
      return kinds;
    }
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (!entry.isSymbolicLink()) {
        kinds.set(entry.name, entry.isDirectory());
        continue;
      }
      const link = join(folder, entry.name);
      if (await plainWithin(cwd, resolve(folder, await readlink(link)))) {
        const facts = await stat(link).catch(() => undefined);
        if (facts) kinds.set(entry.name, facts.isDirectory());
        continue;
      }
      try {
        const found = await namedPath(link, outside);
        if (found) kinds.set(entry.name, found.type === "folder");
      } catch (error) {
        if (!(error instanceof NamedPathRefusal)) throw error;
        notRead(entry.name, error.reason);
      }
    }
    return kinds;
  };
  return {
    exists: (path: string) =>
      stat(path).then(
        () => true,
        () => false,
      ),
    readdir: async (path: string) => {
      const kinds = await entriesOf(path);
      listed.set(path, kinds);
      return [...kinds.keys()];
    },
    stat: async (path: string) => {
      const isDirectory = listed.get(dirname(path))?.get(basename(path));
      if (isDirectory !== undefined) return { isDirectory: () => isDirectory } as Stats;
      return stat(path);
    },
  };
}

/** ls with the calls of `lsOperations`, fresh for each listing. */
function lookedLs(cwd: string, outside: OutsideReader | undefined): ToolDefinition {
  const tool = createLsToolDefinition(cwd) as ToolDefinition;
  return {
    ...tool,
    execute: (...call) =>
      (
        createLsToolDefinition(cwd, {
          operations: lsOperations(cwd, outside),
        }) as ToolDefinition
      ).execute(...call),
  };
}

/**
 * A crewmate's Pi file tools - read, edit, write, grep, find and ls - each
 * looking at the path a call names before Pi touches it. Inside the working
 * copy with no link on the way a call runs exactly as Pi's own does; any
 * other path is looked at in the outside-read helper (`namedPath`), which the
 * engine kills after 3 seconds, and the call is handed the real path it
 * found, so a folder macOS holds behind a privacy question holds the helper,
 * never the engine (docs/outside-reads.md).
 */
export function crewPiFileTools(cwd: string, outside?: OutsideReader): ToolDefinition[] {
  const tools = [
    createReadToolDefinition(cwd),
    createEditToolDefinition(cwd),
    createWriteToolDefinition(cwd),
    createGrepToolDefinition(cwd),
    createFindToolDefinition(cwd),
    lookedLs(cwd, outside),
  ] as ToolDefinition[];
  return tools.map((tool) => lookedFirst(tool, cwd, outside));
}

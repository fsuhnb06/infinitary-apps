import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { posix, win32 } from "node:path";
import { hostPlatform } from "../platform";
import { isExecutable, programsAnswered, settingsFolderNames } from "../userBin";

/**
 * The Antigravity program the person installed (`agy`), found the way the
 * Claude client is found (`claudeCli.ts`): the folders its installers use,
 * then the search path the host's environment carries. The app ships and
 * downloads none, and never runs a path inside its own archive.
 */

export type AgyExecutableOptions = {
  readonly platform?: NodeJS.Platform;
  readonly isExecutable?: (path: string) => boolean;
};

/**
 * The folders an install puts `agy` in, before the search path is read:
 * on Windows, `install.ps1` puts `agy.exe` in `%LOCALAPPDATA%\agy\bin`;
 * on macOS and Linux, `install.sh` puts `agy` in `~/.local/bin`, beside
 * Homebrew and `/usr/local/bin`.
 */
function knownHomes(env: NodeJS.ProcessEnv, isWindows: boolean): string[] {
  if (isWindows) {
    const localAppData = env.LOCALAPPDATA?.trim();
    return localAppData ? [win32.join(localAppData, "agy", "bin")] : [];
  }
  const home = env.HOME;
  return [
    ...(home ? [posix.join(home, ".local", "bin")] : []),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
}

/**
 * Each file `resolveAgyExecutable` tries, in its order: the known homes',
 * then each search path folder's, none inside an app archive.
 */
function agyCandidates(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const isWindows = platform === "win32";
  const pathMod = isWindows ? win32 : posix;
  const program = isWindows ? "agy.exe" : "agy";
  const onPath = (env.PATH ?? "").split(pathMod.delimiter).filter(Boolean);
  return [...knownHomes(env, isWindows), ...onPath]
    .map((dir) => pathMod.join(dir, program))
    .filter((candidate) => !candidate.includes(".asar"));
}

export function resolveAgyExecutable(
  env: NodeJS.ProcessEnv,
  options: AgyExecutableOptions = {},
): string | undefined {
  const check = options.isExecutable ?? isExecutable;
  return agyCandidates(env, options.platform ?? hostPlatform()).find((candidate) =>
    check(candidate),
  );
}

/**
 * Waits, for a caller about to start the program, until a helper has
 * answered for each place `resolveAgyExecutable` tries in a folder a run's
 * settings file names (`programsAnswered`), so the search after it finds a
 * program put there since the last look in its own turn.
 */
export function agyAnswered(env: NodeJS.ProcessEnv): Promise<void> {
  return programsAnswered(agyCandidates(env, hostPlatform()));
}

export type AntigravityAppOptions = {
  readonly platform?: NodeJS.Platform;
  /** The names in a folder; none for a folder that cannot be read. */
  readonly listFolder?: (folder: string) => readonly string[];
};

/**
 * Whether Google's Antigravity desktop app or Antigravity IDE is on this
 * computer, which runs no `agy` by itself: Google's pages list the app, the
 * IDE and the command-line program as separate installs, and only the last
 * is what Infinitary runs. Read on macOS alone, where Google's install page
 * says to drag the app into Applications, and both bundles' names start with
 * Antigravity (`Antigravity.app`, the IDE's disk image `Antigravity IDE.dmg`).
 * Windows and Linux are never read: Google's pages name no install folder
 * there (the Windows installer picks its own, the Linux archive unpacks
 * wherever the person puts it), so a guess there could say the wrong thing.
 */
export function antigravityAppFound(
  env: NodeJS.ProcessEnv,
  options: AntigravityAppOptions = {},
): boolean {
  if ((options.platform ?? hostPlatform()) !== "darwin") return false;
  const list = options.listFolder ?? listFolder;
  // i18n-exempt: folder names on disk, never shown
  const folders = ["/Applications", ...(env.HOME ? [posix.join(env.HOME, "Applications")] : [])];
  // i18n-exempt: bundle names on disk, never shown
  return folders.some((folder) =>
    list(folder).some((name) => name.startsWith("Antigravity") && name.endsWith(".app")),
  );
}

/** The names in a folder; in a folder a run's settings file names, those a helper's last listing found (`settingsFolderNames`, userBin.ts). */
function listFolder(folder: string): readonly string[] {
  const listed = settingsFolderNames(folder);
  if (listed !== undefined) return listed;
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}

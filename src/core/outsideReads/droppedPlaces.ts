import { realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import { hostPlatform } from "../platform";
import { foldsCase, placeKey } from "./placeKey";

/**
 * The folders the engine never reads or looks at, by their path text alone
 * (docs/outside-reads.md): on a Mac they sit in iCloud Drive or behind a
 * privacy question, and a read of one waits in the kernel until the person
 * answers it. `/Volumes` is dropped by project search only, which has no
 * business on a disk the person plugged in; project setup and the files
 * command still reach it, through a helper process.
 */
// i18n-exempt: folder names on disk
const HOME_PLACES = [
  ["Documents"],
  ["Desktop"],
  ["Downloads"],
  ["Library", "Mobile Documents"],
  ["Library", "CloudStorage"],
] as const;

/** The data volume's own spelling of every absolute path on a Mac. */
// i18n-exempt: a folder name on disk
const DATA_VOLUME = join(sep, "System", "Volumes", "Data");

export type DroppedOptions = {
  /** Project search also drops `/Volumes` and what it holds. */
  volumes?: boolean;
  /** Whether names compare without case, as a Mac's own disk does. */
  caseInsensitive?: boolean;
};

/**
 * A home already resolved without blocking, so a later text check matches both
 * spellings. A synchronous realpath would be a new main-thread file read, which
 * the wait check refuses; the data-volume spelling below covers the home macOS
 * stores, and `ensureRealHome` fills this for any other link.
 */
const realHomes = new Map<string, string>();

export function rememberRealHome(home: string, real: string): void {
  realHomes.set(home, real);
}

/** Resolves `home` once, without blocking the caller, and remembers both spellings. */
export async function ensureRealHome(home: string): Promise<string> {
  const known = realHomes.get(home);
  if (known) return known;
  let real = home;
  try {
    real = await realpath(home);
  } catch {
    // A home that is not there has nothing inside it to drop.
  }
  realHomes.set(home, real);
  return real;
}

export function droppedPlaces(home: string, options: DroppedOptions = {}): string[] {
  // The reason is a macOS privacy question; other systems keep reaching these folders (through a helper).
  if (hostPlatform() !== "darwin") return [];
  // The home as links resolve it too, once `ensureRealHome` has remembered it.
  const realHome = realHomes.get(home) ?? home;
  const places = [...new Set([home, realHome])].flatMap((at) =>
    HOME_PLACES.map((parts) => join(at, ...parts)),
  );
  // i18n-exempt: a folder name on disk
  if (options.volumes) places.push(join(sep, "Volumes"));
  const onData = places.map((place) => join(DATA_VOLUME, place));
  const caseInsensitive = options.caseInsensitive ?? foldsCase(hostPlatform());
  return [...places, ...onData].map((place) => placeKey(place, caseInsensitive));
}

/** The dropped place a path is, or lies inside, judged by its text alone; nothing is read. */
export function droppedPlaceOf(
  path: string,
  places: readonly string[],
  caseInsensitive = foldsCase(hostPlatform()),
): string | undefined {
  const at = placeKey(path, caseInsensitive);
  return places.find((place) => at === place || at.startsWith(`${place}${sep}`));
}

/** What project search and setup guard with: the dropped places, and how this computer's disk compares names. */
export function guardFor(
  home: string,
  options: { volumes?: boolean } = {},
): { dropped: string[]; caseInsensitive: boolean } {
  const caseInsensitive = foldsCase(hostPlatform());
  return { dropped: droppedPlaces(home, { ...options, caseInsensitive }), caseInsensitive };
}

/** `guardFor` after the home's other spelling is known, so a link into it matches too. */
export async function guardReady(
  home: string,
  options: { volumes?: boolean } = {},
): Promise<{ dropped: string[]; caseInsensitive: boolean }> {
  await ensureRealHome(home);
  return guardFor(home, options);
}

// i18n-exempt: served to the first mate and a crewmate, or put in an error, never drawn
const WHERE = "Documents, Desktop, Downloads, iCloud Drive's Mobile Documents or CloudStorage";

/** Why a path was refused before it was read, for a crewmate's files command and the helper's own refusal. */
export function droppedPathWords(path: string): string {
  // i18n-exempt: served to a crewmate, which stays English
  return `${path} is in ${WHERE}, which Infinitary never reads.`;
}

/** Served to the first mate: a project folder in a dropped place is never read. */
export function droppedFolderWords(path: string): string {
  // i18n-exempt: served to the first mate, which stays English
  return `Infinitary never reads ${path}, because it is in ${WHERE}, which macOS can hold behind a privacy question. Ask the captain to move the project to another folder, then propose the new path.`;
}

/** Shown to the person choosing a folder: the same refusal, in words for them. */
export function droppedChoiceError(path: string): Error {
  return new Error(
    `Infinitary never reads ${path}, because it is in ${WHERE}. Choose a folder outside them.`,
  );
}

/** A folder that did not answer a helper in time, so it was neither read nor changed. */
export function silentFolderError(path: string): Error {
  return new Error(`The folder ${path} did not answer in time, so Infinitary did not read it.`);
}

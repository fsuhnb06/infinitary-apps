import { resolve } from "node:path";
import {
  droppedChoiceError,
  droppedFolderWords,
  droppedPlaceOf,
  guardReady,
  silentFolderError,
} from "./droppedPlaces";
import type { OutsideReader } from "./outsideReader";

/**
 * Whether a chosen or proposed folder is a folder, read by a helper process
 * (docs/outside-reads.md, "Project setup"). A folder in a dropped place is
 * refused from its path text before any helper starts, and one that does not
 * answer in time is refused too, so no folder a person or the first mate
 * names can hold the engine.
 */
export async function directoryAt(
  reader: OutsideReader,
  home: string,
  path: string,
  words: "person" | "firstmate",
): Promise<string | undefined> {
  return (await folderAt(reader, home, path, words))?.real;
}

/** `directoryAt` with whether the person's account can write there, answered by the same helper. */
export async function folderAt(
  reader: OutsideReader,
  home: string,
  path: string,
  words: "person" | "firstmate",
): Promise<{ real: string; writable: boolean } | undefined> {
  const guard = await guardReady(home);
  const refusal = (at: string) =>
    words === "person" ? droppedChoiceError(at) : new Error(droppedFolderWords(at));
  const named = resolve(path);
  if (droppedPlaceOf(named, guard.dropped, guard.caseInsensitive)) throw refusal(path);
  const run = await reader.read({ op: "folder", path: named, ...guard });
  if (run.outcome === "refused") throw refusal(path);
  if (run.outcome !== "done") throw silentFolderError(path);
  const found = run.items.find((item) => item.kind === "folder");
  return found?.kind === "folder" && found.isDirectory && found.real
    ? { real: found.real, writable: found.writable === true }
    : undefined;
}

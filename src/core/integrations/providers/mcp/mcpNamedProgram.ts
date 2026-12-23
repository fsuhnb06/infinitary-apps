import { constants } from "node:fs";
import { access as accessFile } from "node:fs/promises";
import { delimiter, resolve as resolvePath, win32 } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { NamedPathRefusal, namedPath, namedPrograms } from "../../../outsideReads/namedPath";
import { findOnPathLater } from "../../../userBin";
import { McpConnectError } from "./mcpConnectError";
import type { McpRuns } from "./runs";

/**
 * The places a Windows line would have the engine read, looked at in one
 * helper first. Windows then still refuses a file the shell would open in
 * an app (`findProgram`); that check reads the file, so it runs only after
 * the helper has answered, so a folder the operating system holds is never
 * read on the engine's thread (docs/outside-reads.md).
 */
export async function lookBeforeWindowsFind(
  command: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
): Promise<void> {
  const pathLike = /[\\/]/.test(command) || /^[A-Za-z]:/.test(command);
  const places = pathLike ? [win32.resolve(cwd, command)] : windowsPathFolders(env, cwd);
  const named = places[0];
  if (named === undefined) return;
  if (pathLike) {
    await requireLooked(named);
    return;
  }
  const looked = await namedPrograms({ paths: places, folders: [] });
  const unread = places.find((place) => {
    const answer = looked.answers.get(place);
    return answer !== undefined && answer.runs === false && answer.never === true;
  });
  if (looked.refused || unread !== undefined) {
    throw new McpConnectError(
      m.integrationsMcpProgramNeverRead({ path: unread ?? places[0] ?? command }),
    );
  }
  if (looked.stopped) {
    // A kill is no answer in time; any other stop is a look that did not start.
    // i18n-exempt: matches the helper's English refusal, not words shown
    const words = looked.stopped.includes("did not answer")
      ? m.integrationsMcpProgramNoAnswer({ path: named })
      : m.integrationsMcpProgramNotLooked({ path: named });
    throw new McpConnectError(words);
  }
}

/** A path the person named, refused in their words when the helper gives no answer. A missing file is left for the caller. */
async function requireLooked(path: string): Promise<void> {
  try {
    await namedPath(path);
  } catch (error) {
    if (error instanceof NamedPathRefusal) throw new McpConnectError(programRefusal(path, error));
    throw error;
  }
}

/** Absolute folders of PATH, as Windows finds them, so a held folder is looked at before a synchronous search. */
function windowsPathFolders(env: NodeJS.ProcessEnv, cwd: string): string[] {
  const key = Object.keys(env).find((candidate) => candidate.toUpperCase() === "PATH");
  const raw = (key === undefined ? undefined : env[key]) ?? "";
  return raw
    .split(";")
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter((entry) => win32.isAbsolute(entry))
    .map((entry) => win32.resolve(cwd, entry));
}

/**
 * The program a line names, found before it starts below the window: a
 * program that is not there would otherwise fail inside the wrapper that
 * lowers its priority, and the words would name the wrapper. A path the line
 * names, and each folder of a search path the line sets, is the person's
 * word, so it is looked at in the outside-read helper before the engine
 * checks it (docs/outside-reads.md); the app's own search path is looked at
 * here.
 */
export async function lineProgram(
  runs: Extract<McpRuns, { kind: "program" }>,
  env: NodeJS.ProcessEnv,
  cwd: string,
): Promise<string> {
  let program: string | undefined;
  if (runs.command.includes("/")) program = await lookedProgram(resolvePath(cwd, runs.command));
  else if (runs.env.PATH !== undefined) {
    for (const folder of runs.env.PATH.split(delimiter).filter(Boolean)) {
      program = await lookedProgram(resolvePath(cwd, folder, runs.command));
      if (program) break;
    }
  } else program = await findOnPathLater(runs.command, env);
  if (!program) throw new McpConnectError(`${runs.command} could not be found on this computer.`);
  return program;
}

/**
 * A program file at a path the person named, looked at in a helper first.
 * A refusal is shown in Settings, so it is worded for the person.
 */
async function lookedProgram(path: string): Promise<string | undefined> {
  let found: Awaited<ReturnType<typeof namedPath>>;
  try {
    found = await namedPath(path);
  } catch (error) {
    if (error instanceof NamedPathRefusal) throw new McpConnectError(programRefusal(path, error));
    throw error;
  }
  if (found?.type !== "file") return undefined;
  return (await accessFile(found.real, constants.X_OK).then(
    () => true,
    () => false,
  ))
    ? found.real
    : undefined;
}

/**
 * Each argument of a kept-key line looked at in a helper as Secrets binds it
 * (`programSecretBroker`), throwing the words for the first one the helper
 * gave no answer for. One in a place never read starts as written.
 */
export async function argumentsAnswer(args: readonly string[], cwd: string): Promise<void> {
  for (const arg of args) {
    const path = resolvePath(cwd, arg);
    await namedPath(path).catch((error: unknown) => {
      if (!(error instanceof NamedPathRefusal) || error.reason === "never") return;
      throw new McpConnectError(programRefusal(path, error));
    });
  }
}

/** The person's words for a path the outside-read helper did not look at (`lookedProgram`, `argumentsAnswer`). */
function programRefusal(path: string, refusal: NamedPathRefusal): string {
  if (refusal.reason === "never") return m.integrationsMcpProgramNeverRead({ path });
  if (refusal.reason === "silent") return m.integrationsMcpProgramNoAnswer({ path });
  return m.integrationsMcpProgramNotLooked({ path });
}

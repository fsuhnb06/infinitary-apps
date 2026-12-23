import { homedir } from "node:os";
import { hostEnv } from "../hostEnv";

/**
 * The user's home folder as this process's child programs see it. Kept apart
 * so a file that only needs the path never names the home folder beside its
 * own file reads (scripts/main-thread-waits.ts): every read of a folder in it
 * goes through the outside reader.
 */
export function homeFolder(): string {
  return hostEnv().HOME ?? homedir();
}

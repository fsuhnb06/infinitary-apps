import type { HostChildProcess, HostChildSpawner } from "../host";
import { droppedPathWords, droppedPlaceOf, droppedPlaces } from "./droppedPlaces";
import { homeFolder } from "./homeFolder";
import {
  type OutsideIo,
  type OutsideItem,
  type OutsideOrder,
  realIo,
  runOutside,
} from "./outsideOps";
import type { OutsideChildMessage, OutsideParentMessage } from "./outsideProtocol";

/**
 * The engine's side of every read outside the app's own folders
 * (docs/outside-reads.md). Each read is one short-lived helper process,
 * started without waiting and killed with SIGKILL once `KILL_AFTER_MS` have
 * passed, so the engine's main thread never waits on a folder: a read
 * macOS holds behind a privacy question ends with its process, and what the
 * helper streamed before then still counts.
 */

/** How long a helper may run before it is killed. */
export const KILL_AFTER_MS = 3000;

/**
 * How many killed helpers may still be waiting to exit. A process stuck in
 * the kernel can outlast its kill; past this many, a read answers "held" at
 * once instead of piling more processes on a folder that is not answering.
 */
export const MAX_LINGERING = 4;

export type OutsideRun = {
  /** What streamed in, in order, up to the end or the kill. */
  items: OutsideItem[];
  /**
   * `done`: it finished. `killed`: it did not answer in time. `held`: too
   * many killed helpers still linger, so none was started. `refused`: the
   * path text is in a dropped place, or the helper refused with `words`.
   * `failed`: the helper stopped or hit an error (`words`, `code`).
   */
  outcome: "done" | "killed" | "held" | "refused" | "failed";
  words?: string;
  code?: string;
};

export type OutsideReaderStats = {
  started: number;
  killed: number;
  lingering: number;
  held: number;
};

export type OutsideReaderOptions = {
  /**
   * Starts the helper (`HostCapabilities.outsideReadProcess`). Absent, an
   * order runs in this process under the same time limit and cannot be
   * killed - only a test leaves it out.
   */
  spawner?: HostChildSpawner | undefined;
  killAfterMs?: number;
  maxLingering?: number;
  /** The file system calls an in-process order makes; a test records them. */
  io?: OutsideIo;
};

let inUse: OutsideReader | undefined;

/** Names the reader that starts helpers, for the callers no option reaches (`outsideReaderInUse`). */
export function setOutsideReader(reader: OutsideReader): void {
  inUse = reader;
}

/**
 * The reader of the process that started helpers, for a caller no option
 * reaches (a card's file check, a named path). Without one, a reader that
 * reads in this process, as a test's does.
 */
export function outsideReaderInUse(): OutsideReader {
  return inUse ?? new OutsideReader();
}

export class OutsideReader {
  private readonly counts: OutsideReaderStats = { started: 0, killed: 0, lingering: 0, held: 0 };
  private readonly killAfterMs: number;
  private readonly maxLingering: number;

  constructor(private readonly options: OutsideReaderOptions = {}) {
    this.killAfterMs = options.killAfterMs ?? KILL_AFTER_MS;
    this.maxLingering = options.maxLingering ?? MAX_LINGERING;
  }

  stats(): OutsideReaderStats {
    return { ...this.counts };
  }

  async read(order: OutsideOrder): Promise<OutsideRun> {
    // Before any helper starts, and in this same turn: a wait here would
    // start the 3-second kill late, and a caller that checks the child
    // before it awaits would see none. The other spelling is included only
    // once a caller has already remembered it (`ensureRealHome`).
    const expanded = withRememberedSpellings(order);
    if (
      "path" in expanded &&
      droppedPlaceOf(expanded.path, expanded.dropped, expanded.caseInsensitive)
    ) {
      return { items: [], outcome: "refused", words: droppedPathWords(expanded.path) };
    }
    if (this.counts.lingering >= this.maxLingering) {
      this.counts.held += 1;
      return { items: [], outcome: "held" };
    }
    const { spawner } = this.options;
    return spawner ? this.inHelper(spawner, expanded) : this.inProcess(expanded);
  }

  private inHelper(spawner: HostChildSpawner, order: OutsideOrder): Promise<OutsideRun> {
    return new Promise((resolve) => {
      const items: OutsideItem[] = [];
      let child: HostChildProcess;
      try {
        child = spawner.spawn();
      } catch (error) {
        resolve({
          items,
          outcome: "failed",
          words: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      this.counts.started += 1;
      let over = false;
      let timedOut = false;
      const finish = (run: OutsideRun) => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        child.kill();
        resolve(run);
      };
      const timer = setTimeout(() => {
        timedOut = true;
        this.counts.killed += 1;
        // Counted until the process has really exited: a held read may outlast its kill.
        this.counts.lingering += 1;
        finish({ items, outcome: "killed" });
      }, this.killAfterMs);
      child.onMessage((raw) => {
        if (over) return;
        const message = raw as OutsideChildMessage;
        if (message.type === "item") items.push(message.item);
        else if (message.type === "done") finish({ items, outcome: "done" });
        else if (message.type === "refused")
          finish({ items, outcome: "refused", words: message.words });
        else
          finish({
            items,
            outcome: "failed",
            words: message.message,
            ...(message.code ? { code: message.code } : {}),
          });
      });
      child.onExit(() => {
        if (timedOut) this.counts.lingering -= 1;
        finish({
          items,
          outcome: "failed",
          // i18n-exempt: served to the first mate, which stays English
          words: "the process reading it stopped before it finished",
        });
      });
      const message: OutsideParentMessage = { type: "read", order };
      child.postMessage(message);
    });
  }

  private inProcess(order: OutsideOrder): Promise<OutsideRun> {
    return new Promise((resolve) => {
      const items: OutsideItem[] = [];
      let over = false;
      const finish = (run: OutsideRun) => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        resolve(run);
      };
      const timer = setTimeout(() => finish({ items, outcome: "killed" }), this.killAfterMs);
      runOutside(
        order,
        (item) => {
          if (!over) items.push(item);
        },
        this.options.io ?? realIo,
      ).then(
        () => finish({ items, outcome: "done" }),
        (error: unknown) => {
          const code = (error as NodeJS.ErrnoException)?.code;
          const refused = error instanceof Error && error.name === "OutsideRefusal";
          finish({
            items,
            outcome: refused ? "refused" : "failed",
            words: error instanceof Error ? error.message : String(error),
            ...(code ? { code } : {}),
          });
        },
      );
    });
  }
}

/**
 * Adds the never-read places under each home's remembered spelling. Nothing
 * is read here: a caller that follows links awaits `ensureRealHome` first, so
 * both spellings are already remembered, and this stays in the same turn as
 * the helper's start.
 */
function withRememberedSpellings(order: OutsideOrder): OutsideOrder {
  const homes = [...new Set([homeFolder(), ...("home" in order ? [order.home] : [])])];
  const extra = homes.flatMap((home) => droppedPlaces(home));
  if (extra.length === 0) return order;
  return { ...order, dropped: [...new Set([...order.dropped, ...extra])] };
}

import { holdEveryRead, type OutsideOrder, runOutside } from "./outsideOps";
import type { OutsideChildMessage, OutsideParentMessage } from "./outsideProtocol";

/**
 * The process one outside read runs in (docs/outside-reads.md). Its own
 * process, never a thread of the engine: a read of a folder macOS holds
 * behind a privacy question waits in the kernel until it is answered, and
 * only a process can be killed out of that wait. The engine starts one per
 * operation without waiting and kills it 3 seconds later.
 *
 * The same file runs under Electron's `utilityProcess` in the app (reached
 * through `HostCapabilities.outsideReadProcess`) and under a plain `fork` in
 * tests, so it speaks to whichever parent port it was given.
 */

type Port = {
  send: (message: OutsideChildMessage) => void;
  listen: (listener: (message: OutsideParentMessage) => void) => void;
};

function parentPort(): Port {
  const electronPort = (
    process as unknown as {
      parentPort?: {
        postMessage: (message: unknown) => void;
        on: (event: "message", listener: (event: { data: unknown }) => void) => void;
      };
    }
  ).parentPort;
  if (electronPort) {
    return {
      send: (message) => electronPort.postMessage(message),
      listen: (listener) =>
        electronPort.on("message", (event) => listener(event.data as OutsideParentMessage)),
    };
  }
  if (process.send) {
    const send = process.send.bind(process);
    // A forked helper is not tied to its parent's life as a utility process is: a read
    // held in the kernel would keep it alive once the parent is gone. process.exit would
    // wait for the thread blocked in that read, so the process ends itself outright.
    process.once("disconnect", () => process.kill(process.pid, "SIGKILL"));
    return {
      send: (message) => {
        send(message);
      },
      listen: (listener) =>
        process.on("message", (message) => listener(message as OutsideParentMessage)),
    };
  }
  throw new Error("the process an outside read runs in has no parent to answer");
}

const port = parentPort();
holdEveryRead(process.env.INFINITARY_OUTSIDE_READ_HOLD);

let started = false;
port.listen((message) => {
  if (message.type !== "read" || started) return;
  started = true;
  runOutside(message.order as OutsideOrder, (item) => port.send({ type: "item", item })).then(
    () => port.send({ type: "done" }),
    (error: unknown) => {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (error instanceof Error && error.name === "OutsideRefusal")
        port.send({ type: "refused", words: error.message });
      else
        port.send({
          type: "failed",
          message: error instanceof Error ? error.message : String(error),
          ...(code ? { code } : {}),
        });
    },
  );
});

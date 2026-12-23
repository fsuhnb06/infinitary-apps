import type { HostChildProcess, HostChildSpawner } from "@core/host";
import { app, utilityProcess } from "electron";
import { stopsWithoutWaiting } from "./stopWithoutWaiting";

/**
 * The process one outside read runs in, as a utility process
 * (src/core/outsideReads/outsideReadProcess.ts). The packaged app's
 * run-as-node fuse is off, so Node's own `fork` would start the whole app.
 * `kill` sends SIGKILL to the pid: `UtilityProcess.kill` asks politely with
 * SIGTERM, which a process waiting in the kernel on a folder never reads.
 * Its output goes nowhere. The hold switch a test names
 * (`INFINITARY_OUTSIDE_READ_HOLD`) never reaches a packaged app's helper,
 * the same rule src/core/standIns.ts keeps for the other test switches.
 */
export function createOutsideReadProcessSpawner(entryPath: string): HostChildSpawner {
  return {
    spawn: (): HostChildProcess => {
      // Wrapped so Electron's own kill() is never the one that runs: that kill waits on the
      // main thread. The reader's kill below replaces the wrap's, because a kernel-held read
      // never sees SIGTERM and the wrap's grace would leave the helper past the 3-second bound.
      const child = stopsWithoutWaiting(
        utilityProcess.fork(entryPath, [], {
          // i18n-exempt: the process's name in the system's process list
          serviceName: "Infinitary Folder Read",
          stdio: "ignore",
          env: app.isPackaged ? withoutHold(process.env) : process.env,
        }),
      );
      const wrappedKill = child.kill.bind(child);
      let exited = false;
      const exitListeners: ((code: number | null) => void)[] = [];
      child.once("exit", (code) => {
        exited = true;
        for (const listener of exitListeners) listener(code);
      });
      return {
        get pid() {
          return child.pid;
        },
        postMessage: (message) => {
          if (!exited) child.postMessage(message);
        },
        onMessage: (listener) => child.on("message", listener),
        onExit: (listener) => {
          exitListeners.push(listener);
        },
        kill: () => {
          if (exited) return;
          const { pid } = child;
          if (pid === undefined) {
            wrappedKill();
            return;
          }
          try {
            process.kill(pid, "SIGKILL");
          } catch {
            // Already gone: its exit event follows.
          }
        },
      };
    },
  };
}

function withoutHold(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { INFINITARY_OUTSIDE_READ_HOLD: _held, ...rest } = env;
  return rest;
}

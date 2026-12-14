import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { markUiStateChanged } from "./uiHierarchyCaptureCoordinator";

type InputAction = Record<string, unknown> & { action: string };
type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  serial: string;
  changesUi: boolean;
};

type Worker = {
  child: ChildProcessWithoutNullStreams;
  pending: Map<string, PendingRequest>;
  ready: Promise<void>;
  resolveReady: () => void;
  rejectReady: (error: Error) => void;
  readySettled: boolean;
  nextId: number;
  stderr: string;
  closed: boolean;
  retire: (error: Error) => void;
};

let worker: Worker | null = null;
let workerStarting: Promise<Worker> | null = null;
const REQUEST_TIMEOUT_MS = 90_000;

function getRunner(): { command: string; args: string[] } {
  const packaged = process.env.AURA_UIAUTOMATOR2_EXECUTABLE?.trim();
  if (packaged) {
    if (!existsSync(packaged)) {
      throw new Error("The bundled UiAutomator2 driver is missing. Reinstall the latest Aura Farming build.");
    }
    return { command: packaged, args: ["--daemon"] };
  }

  const script = path.join(__dirname, "mobile", "uiautomator2SnapchatContinue.py");
  if (!existsSync(script)) {
    throw new Error("The UiAutomator2 bridge script is missing from this build.");
  }
  const configuredPython = process.env.AURA_UIAUTOMATOR2_PYTHON?.trim();
  if (configuredPython) return { command: configuredPython, args: [script, "--daemon"] };
  if (process.platform === "win32") {
    return { command: "py", args: ["-3", script, "--daemon"] };
  }
  return { command: "python3", args: [script, "--daemon"] };
}
function startWorker(): Promise<Worker> {
  let runner: { command: string; args: string[] };
  try {
    runner = getRunner();
  } catch (error) {
    return Promise.reject(error);
  }

  return new Promise((resolve, reject) => {
    const child = spawn(runner.command, runner.args, {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    }) as ChildProcessWithoutNullStreams;
    let resolveReady!: () => void;
    let rejectReady!: (error: Error) => void;
    const ready = new Promise<void>((readyResolve, readyReject) => {
      resolveReady = readyResolve;
      rejectReady = readyReject;
    });
    const current: Worker = {
      child,
      pending: new Map(),
      ready,
      resolveReady,
      rejectReady,
      readySettled: false,
      nextId: 0,
      stderr: "",
      closed: false,
      retire: () => {},
    };
    worker = current;

    const settleReady = (error?: Error) => {
      if (current.readySettled) return;
      current.readySettled = true;
      clearTimeout(readyTimer);
      if (error) {
        rejectReady(error);
        reject(error);
      } else {
        resolveReady();
        resolve(current);
      }
    };
    const readyTimer = setTimeout(() => {
      const error = new Error("UiAutomator2 driver did not become ready within 30 seconds.");
      current.retire(error);
    }, 30_000);

    const lines = createInterface({ input: child.stdout });
    lines.on("line", line => {
      let message: any;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (message?.ready === true) {
        settleReady();
        return;
      }
      if (message?.ready === false) {
        current.retire(new Error(String(message.error || "UiAutomator2 could not start.")));
        return;
      }
      const pending = current.pending.get(String(message?.id ?? ""));
      if (!pending) return;
      current.pending.delete(String(message.id));
      clearTimeout(pending.timer);
      if (pending.changesUi) markUiStateChanged(pending.serial);
      if (message.ok === true) pending.resolve(message.result);
      else pending.reject(new Error(String(message.error || "UiAutomator2 input failed.")));
    });

    child.stderr.on("data", chunk => {
      current.stderr = (current.stderr + chunk.toString("utf8")).slice(-8_000);
    });

    const closeWithError = (error: Error) => {
      if (current.closed) return;
      current.closed = true;
      if (!current.readySettled) settleReady(error);
      if (worker === current) worker = null;
      for (const pending of current.pending.values()) {
        clearTimeout(pending.timer);
        if (pending.changesUi) markUiStateChanged(pending.serial);
        pending.reject(error);
      }
      current.pending.clear();
    };
    current.retire = (error: Error) => {
      if (current.closed) return;
      closeWithError(error);
      if (child.exitCode === null && !child.killed) child.kill();
    };

    child.once("error", error => closeWithError(error));
    child.once("close", code => {
      const detail = current.stderr.trim();
      closeWithError(new Error(
        detail
          ? `UiAutomator2 driver stopped: ${detail.slice(-1_000)}`
          : `UiAutomator2 driver stopped${code === null ? "" : ` (exit ${code})`}.`,
      ));
    });

    void ready.catch(() => {});
  });
}

async function getWorker(): Promise<Worker> {
  if (workerStarting) return workerStarting;
  if (worker && !worker.closed && worker.readySettled) {
    if (!worker.child.stdin.destroyed && worker.child.exitCode === null) return worker;
    worker.retire(new Error("UiAutomator2 worker input stream was already closed; starting a fresh worker."));
  }
  if (!workerStarting) {
    workerStarting = startWorker().finally(() => {
      workerStarting = null;
    });
  }
  return workerStarting;
}

export async function runUiautomator2Input(
  serial: string,
  action: InputAction,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<any> {
  const worker = await getWorker();
  await worker.ready;
  if (worker.closed || worker.child.stdin.destroyed || worker.child.exitCode !== null) {
    const error = new Error("UiAutomator2 driver input stream is closed.");
    worker.retire(error);
    throw error;
  }

  const id = String(++worker.nextId);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const error = new Error(
        `UiAutomator2 ${action.action} timed out after ${timeoutMs}ms (serial=${serial}).`,
      );
      const pending = worker.pending.get(id);
      if (pending) {
        worker.pending.delete(id);
        clearTimeout(pending.timer);
        if (pending.changesUi) markUiStateChanged(pending.serial);
        pending.reject(error);
      }
      worker.retire(
        new Error(
          `UiAutomator2 worker retired after ${action.action} timed out on serial=${serial}; ` +
          `other in-flight input may also have been interrupted.`,
        ),
      );
    }, timeoutMs);
    worker.pending.set(id, {
      resolve,
      reject,
      timer,
      serial,
      changesUi: !["dump_hierarchy", "app_current"].includes(action.action),
    });
    const payload = JSON.stringify({ ...action, id, serial });
    try {
      if (worker.child.stdin.destroyed || !worker.child.stdin.writable) {
        worker.retire(new Error("UiAutomator2 worker input stream is not writable."));
        return;
      }
      worker.child.stdin.write(payload + "\n", error => {
        if (error) worker.retire(error);
      });
    } catch (error) {
      worker.retire(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

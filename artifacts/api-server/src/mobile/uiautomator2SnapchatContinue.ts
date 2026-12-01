import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

export type Uiautomator2SnapchatContinueResult = {
  ok: true;
  method: "uiautomator2";
  tapped: "Continue";
  bounds: string;
  screenChanged: boolean;
};

type PythonResult =
  | Uiautomator2SnapchatContinueResult
  | { ok: false; error: string };

const REQUEST_TIMEOUT_MS = 65_000;
const MAX_OUTPUT_BYTES = 128 * 1024;

function getPythonCandidates(): Array<{ command: string; prefixArgs: string[] }> {
  const configured = process.env.AURA_UIAUTOMATOR2_PYTHON?.trim();
  if (configured) return [{ command: configured, prefixArgs: [] }];
  if (process.platform === "win32") {
    // Do not invoke Windows' Microsoft Store python.exe app-execution alias.
    // Packaged builds use the bundled PyInstaller executable instead.
    return [{ command: "py", prefixArgs: ["-3"] }];
  }
  return [
    { command: "python3", prefixArgs: [] },
    { command: "python", prefixArgs: [] },
  ];
}

function runPython(
  command: string,
  args: string[],
): Promise<{ code: number | null; stdout: string; stderr: string; spawnError?: Error }> {
  return new Promise(resolve => {
    const child = spawn(command, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let totalBytes = 0;
    let settled = false;
    let timer: NodeJS.Timeout;
    const finish = (result: { code: number | null; stdout: string; stderr: string; spawnError?: Error }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const append = (current: string, chunk: Buffer) => {
      totalBytes += chunk.length;
      return totalBytes <= MAX_OUTPUT_BYTES ? current + chunk.toString("utf8") : current;
    };
    child.stdout.on("data", chunk => { stdout = append(stdout, chunk); });
    child.stderr.on("data", chunk => { stderr = append(stderr, chunk); });
    child.once("error", error => finish({ code: null, stdout, stderr, spawnError: error }));
    child.once("close", code => finish({ code, stdout, stderr }));
    timer = setTimeout(() => {
      child.kill();
      finish({
        code: null,
        stdout,
        stderr,
        spawnError: new Error("UiAutomator2 timed out while connecting to the phone."),
      });
    }, REQUEST_TIMEOUT_MS);
  });
}

function parsePythonResult(stdout: string): PythonResult | null {
  const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index--) {
    try {
      const parsed = JSON.parse(lines[index]) as PythonResult;
      if (typeof parsed.ok === "boolean") return parsed;
    } catch {
      // Python startup messages can precede the structured result.
    }
  }
  return null;
}

export async function tapSnapchatContinueWithUiautomator2(
  serial: string,
): Promise<Uiautomator2SnapchatContinueResult> {
  const bundledExecutable = process.env.AURA_UIAUTOMATOR2_EXECUTABLE?.trim();
  if (bundledExecutable) {
    if (!existsSync(bundledExecutable)) {
      throw new Error("The bundled UiAutomator2 test driver is missing. Reinstall the latest Aura Farming build.");
    }
    const result = await runPython(bundledExecutable, [serial]);
    const parsed = parsePythonResult(result.stdout);
    if (parsed?.ok) return parsed;
    if (parsed && !parsed.ok) throw new Error(parsed.error);
    throw new Error(result.spawnError?.message || result.stderr.trim() || "The bundled UiAutomator2 driver returned no result.");
  }

  const scriptPath = path.join(__dirname, "mobile", "uiautomator2SnapchatContinue.py");
  let lastError = "";

  for (const candidate of getPythonCandidates()) {
    const result = await runPython(candidate.command, [
      ...candidate.prefixArgs,
      scriptPath,
      serial,
    ]);
    const parsed = parsePythonResult(result.stdout);
    if (parsed?.ok) return parsed;
    if (parsed && !parsed.ok) {
      throw new Error(parsed.error);
    }
    if (result.spawnError?.message === "spawn " + candidate.command + " ENOENT") {
      lastError = result.spawnError.message;
      continue;
    }
    lastError = result.spawnError?.message || result.stderr.trim() || "UiAutomator2 returned no result.";
    break;
  }

  if (/uiautomator2.*not installed/i.test(lastError)) {
    throw new Error(lastError);
  }
  if (!lastError || /spawn .* ENOENT/i.test(lastError)) {
    throw new Error(
      "Python 3.8+ was not found. Build or install the Aura Farming package with the bundled UiAutomator2 test driver.",
    );
  }
  throw new Error(lastError.slice(0, 500));
}

import { randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import express from "express";
import type { Express, Request, Response } from "express";
import { WebSocket, WebSocketServer } from "ws";
import * as android from "./androidManager";

const ACCESSIBILITY_HELPER_PATH = "/api/mobile/accessibility-helper";
const PAIRING_TTL_MS = 3 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15_000;

type HelperResponse = {
  type: "inspectionResult" | "activationResult";
  requestId: string;
  ok: boolean;
  error?: string;
  result?: Record<string, unknown>;
};

type PendingRequest = {
  resolve: (response: HelperResponse) => void;
  timer: NodeJS.Timeout;
};

let pairingCode: string | null = null;
let pairingExpiresAt = 0;
let pairingAttempts = 0;
let pairingSerial: string | null = null;
let helperSocket: WebSocket | null = null;
let helperConnectedAt: string | null = null;
let helperSerial: string | null = null;
const pendingRequests = new Map<string, PendingRequest>();

function getListeningPort(): number {
  const parsed = Number(process.env.PORT ?? process.env.API_PORT ?? 3000);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 65535 ? parsed : 3000;
}

function safeCodeMatch(candidate: string): boolean {
  if (!pairingCode || candidate.length !== pairingCode.length) return false;
  try {
    return timingSafeEqual(Buffer.from(pairingCode), Buffer.from(candidate));
  } catch {
    return false;
  }
}

function sendRequest(type: "inspectSnapchatSignup" | "activateSnapchatContinue"): Promise<HelperResponse> {
  const ws = helperSocket;
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    return Promise.reject(new Error("The Android accessibility helper is not connected."));
  }
  const requestId = randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRequests.delete(requestId);
      reject(new Error("The phone did not respond in time. Keep Snapchat in the foreground and retry."));
    }, REQUEST_TIMEOUT_MS);
    pendingRequests.set(requestId, {
      resolve: response => {
        clearTimeout(timer);
        resolve(response);
      },
      timer,
    });
    try {
      ws.send(JSON.stringify({ type, requestId }));
    } catch (error) {
      clearTimeout(timer);
      pendingRequests.delete(requestId);
      reject(error);
    }
  });
}

function clearPairing(): void {
  pairingCode = null;
  pairingExpiresAt = 0;
  pairingAttempts = 0;
  pairingSerial = null;
}

export function registerAccessibilityHelper(server: Server, app: Express): void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });

  app.get("/api/mobile/accessibility-helper/status", (_req: Request, res: Response) => {
    if (pairingCode && Date.now() >= pairingExpiresAt) clearPairing();
    res.json({
      ok: true,
      connected: !!helperSocket && helperSocket.readyState === WebSocket.OPEN,
      connectedAt: helperConnectedAt,
      serial: helperSerial,
      pairingActive: !!pairingCode,
      port: getListeningPort(),
    });
  });

  app.post("/api/mobile/devices/:serial/accessibility-helper/install",
    express.raw({ type: ["application/vnd.android.package-archive", "application/octet-stream"], limit: "20mb" }),
    async (req: Request, res: Response) => {
      const apk = req.body;
      if (!Buffer.isBuffer(apk) || apk.length < 4 || apk.readUInt32LE(0) !== 0x04034b50) {
        res.status(400).json({ ok: false, error: "Choose a valid Android APK file." });
        return;
      }

      let tempDir: string | null = null;
      try {
        tempDir = await mkdtemp(join(tmpdir(), "aura-accessibility-helper-"));
        const apkPath = join(tempDir, "aura-accessibility-helper.apk");
        await writeFile(apkPath, apk);
        await android.installApk(String(req.params.serial ?? ""), apkPath);
        res.json({ ok: true });
      } catch (error) {
        res.status(400).json({
          ok: false,
          error: error instanceof Error ? error.message : "Could not install the helper over USB debugging.",
        });
      } finally {
        if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
    },
  );

  app.post("/api/mobile/accessibility-helper/pairing", async (req: Request, res: Response) => {
    if (helperSocket?.readyState === WebSocket.OPEN) {
      res.status(409).json({ ok: false, error: "The Android helper is already connected." });
      return;
    }
    const serial = String((req.body as { serial?: unknown } | undefined)?.serial ?? "").trim();
    if (!serial) {
      res.status(400).json({ ok: false, error: "Select the USB-connected phone first." });
      return;
    }
    try {
      await android.adbReverse(serial, getListeningPort());
    } catch (error) {
      res.status(503).json({
        ok: false,
        error: error instanceof Error
          ? `Could not create the USB debugging tunnel: ${error.message}`
          : "Could not create the USB debugging tunnel.",
      });
      return;
    }
    pairingCode = String(randomInt(1_000_000, 10_000_000));
    pairingExpiresAt = Date.now() + PAIRING_TTL_MS;
    pairingAttempts = 0;
    pairingSerial = serial;
    res.json({
      ok: true,
      code: pairingCode,
      expiresAt: new Date(pairingExpiresAt).toISOString(),
      port: getListeningPort(),
      serial,
    });
  });

  app.post("/api/mobile/accessibility-helper/inspect-snapchat-signup", async (_req: Request, res: Response) => {
    try {
      const response = await sendRequest("inspectSnapchatSignup");
      if (!response.ok) {
        res.status(409).json({ ok: false, error: response.error ?? "The phone could not inspect the signup page." });
        return;
      }
      res.json({ ok: true, ...(response.result ?? {}) });
    } catch (error) {
      res.status(503).json({ ok: false, error: error instanceof Error ? error.message : "The helper request failed." });
    }
  });

  app.post("/api/mobile/accessibility-helper/activate-snapchat-continue", async (_req: Request, res: Response) => {
    try {
      const response = await sendRequest("activateSnapchatContinue");
      if (!response.ok) {
        res.status(409).json({ ok: false, error: response.error ?? "Continue was not activated." });
        return;
      }
      res.json({ ok: true, ...(response.result ?? {}) });
    } catch (error) {
      res.status(503).json({ ok: false, error: error instanceof Error ? error.message : "The helper request failed." });
    }
  });

  server.on("upgrade", (request, socket, head) => {
    let url: URL;
    try {
      url = new URL(request.url ?? "", "http://localhost");
    } catch {
      return;
    }
    if (url.pathname !== ACCESSIBILITY_HELPER_PATH) return;
    (socket as any).__wsHandled = true;

    const candidate = url.searchParams.get("code") ?? "";
    if (!pairingCode || Date.now() >= pairingExpiresAt || pairingAttempts >= 5 || !safeCodeMatch(candidate)) {
      pairingAttempts += 1;
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      if (pairingAttempts >= 5) clearPairing();
      return;
    }
    if (helperSocket?.readyState === WebSocket.OPEN) {
      socket.write("HTTP/1.1 409 Conflict\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, ws => {
      helperSerial = pairingSerial;
      helperSocket = ws;
      helperConnectedAt = new Date().toISOString();
      clearPairing();
      ws.send(JSON.stringify({ type: "paired" }));
      ws.on("message", raw => {
        const payload = raw.toString();
        if (Buffer.byteLength(payload) > 16 * 1024) {
          ws.close(1009, "Message too large");
          return;
        }
        let message: HelperResponse | { type: "connected" };
        try {
          message = JSON.parse(payload) as HelperResponse | { type: "connected" };
        } catch {
          return;
        }
        if (message.type === "connected") return;
        if (message.type !== "inspectionResult" && message.type !== "activationResult") return;
        const pending = pendingRequests.get(message.requestId);
        if (!pending) return;
        pendingRequests.delete(message.requestId);
        pending.resolve(message);
      });
      const close = () => {
        if (helperSocket !== ws) return;
        helperSocket = null;
        helperConnectedAt = null;
        helperSerial = null;
        for (const [requestId, pending] of pendingRequests) {
          clearTimeout(pending.timer);
          pending.resolve({
            type: "inspectionResult",
            requestId,
            ok: false,
            error: "The Android helper disconnected before replying.",
          });
        }
        pendingRequests.clear();
      };
      ws.on("close", close);
      ws.on("error", close);
    });
  });
}

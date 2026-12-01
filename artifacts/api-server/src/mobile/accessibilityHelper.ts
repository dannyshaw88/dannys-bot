import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import express from "express";
import type { Express, Request, Response } from "express";
import { WebSocket, WebSocketServer } from "ws";
import * as android from "./androidManager";

const ACCESSIBILITY_HELPER_PATH = "/api/mobile/accessibility-helper";
const ACCESSIBILITY_HELPER_DEVICE_PORT = 32988;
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

let helperSocket: WebSocket | null = null;
let helperConnectedAt: string | null = null;
let helperSerial: string | null = null;
const pendingRequests = new Map<string, PendingRequest>();

function getListeningPort(): number {
  const parsed = Number(process.env.PORT ?? process.env.API_PORT ?? 3000);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 65535 ? parsed : 3000;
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

export function registerAccessibilityHelper(server: Server, app: Express): void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });

  app.get("/api/mobile/accessibility-helper/status", (_req: Request, res: Response) => {
    res.json({
      ok: true,
      connected: !!helperSocket && helperSocket.readyState === WebSocket.OPEN,
      connectedAt: helperConnectedAt,
      serial: helperSerial,
      usbTunnelReady: !!helperSerial,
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

  app.post("/api/mobile/accessibility-helper/connect", async (req: Request, res: Response) => {
    const serial = String((req.body as { serial?: unknown } | undefined)?.serial ?? "").trim();
    if (!serial) {
      res.status(400).json({ ok: false, error: "Select the USB-connected phone first." });
      return;
    }
    if (helperSocket?.readyState === WebSocket.OPEN && helperSerial !== serial) {
      res.status(409).json({ ok: false, error: "The Android helper is already connected." });
      return;
    }
    if (helperSocket?.readyState === WebSocket.OPEN && helperSerial === serial) {
      res.json({ ok: true, serial, connected: true });
      return;
    }
    const previousSerial = helperSerial;
    helperSerial = serial;
    try {
      await android.adbReverse(serial, ACCESSIBILITY_HELPER_DEVICE_PORT, getListeningPort());
      if (previousSerial && previousSerial !== serial) {
        await android.adbReverseRemove(previousSerial, ACCESSIBILITY_HELPER_DEVICE_PORT);
      }
    } catch (error) {
      helperSerial = previousSerial;
      res.status(503).json({
        ok: false,
        error: error instanceof Error
          ? `Could not create the USB debugging tunnel: ${error.message}`
          : "Could not create the USB debugging tunnel.",
      });
      return;
    }
    res.json({ ok: true, serial, connected: false });
  });

  app.post("/api/mobile/accessibility-helper/disconnect", async (req: Request, res: Response) => {
    const serial = String((req.body as { serial?: unknown } | undefined)?.serial ?? "").trim();
    if (!serial) {
      res.status(400).json({ ok: false, error: "Select the USB-connected phone first." });
      return;
    }
    if (helperSerial && helperSerial !== serial) {
      res.status(409).json({ ok: false, error: "The selected phone does not own the active helper connection." });
      return;
    }

    const socket = helperSocket;
    helperSocket = null;
    helperConnectedAt = null;
    helperSerial = null;
    for (const [requestId, pending] of pendingRequests) {
      clearTimeout(pending.timer);
      pending.resolve({
        type: "inspectionResult",
        requestId,
        ok: false,
        error: "The USB helper connection was disconnected.",
      });
    }
    pendingRequests.clear();

    try {
      await android.adbReverseRemove(serial, ACCESSIBILITY_HELPER_DEVICE_PORT);
      socket?.close(1000, "USB helper disconnected");
      res.json({ ok: true });
    } catch (error) {
      res.status(500).json({
        ok: false,
        error: error instanceof Error ? error.message : "Could not remove the USB tunnel.",
      });
    }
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

    const remoteAddress = request.socket.remoteAddress ?? "";
    const isLoopback = remoteAddress === "127.0.0.1"
      || remoteAddress === "::1"
      || remoteAddress === "::ffff:127.0.0.1";
    if (!helperSerial || !isLoopback) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    if (helperSocket?.readyState === WebSocket.OPEN) {
      socket.write("HTTP/1.1 409 Conflict\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, ws => {
      helperSocket = ws;
      helperConnectedAt = new Date().toISOString();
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

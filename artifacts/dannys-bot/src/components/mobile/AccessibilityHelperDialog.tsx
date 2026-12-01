import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, Loader2, Radio, RefreshCw, Usb } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

interface HelperStatus {
  connected: boolean;
  connectedAt: string | null;
  serial: string | null;
  usbTunnelReady: boolean;
}

interface InspectionResult {
  continueFound: boolean;
  pageTitle: string;
  step: string;
  targetClass: string;
  targetBounds: string;
}

async function readResponse<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.ok) {
    throw new Error(body?.error ?? "The accessibility helper request failed.");
  }
  return body as T;
}

export function AccessibilityHelperDialog({ serial }: { serial: string | null }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<HelperStatus | null>(null);
  const [inspection, setInspection] = useState<InspectionResult | null>(null);
  const [busy, setBusy] = useState<"install" | "connect" | "disconnect" | "inspect" | "activate" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const apkInput = useRef<HTMLInputElement>(null);

  const refreshStatus = useCallback(async () => {
    try {
      const response = await fetch("/api/mobile/accessibility-helper/status");
      const next = await readResponse<HelperStatus>(response);
      setStatus(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not read helper status.");
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void refreshStatus();
    const interval = window.setInterval(() => void refreshStatus(), 2_000);
    return () => window.clearInterval(interval);
  }, [open, refreshStatus]);

  useEffect(() => {
    setInspection(null);
    setError(null);
  }, [serial]);

  const installHelper = async (file: File) => {
    if (!serial) return;
    setBusy("install");
    setError(null);
    setNotice(null);
    setInspection(null);
    try {
      const response = await fetch(
        `/api/mobile/devices/${encodeURIComponent(serial)}/accessibility-helper/install`,
        {
          method: "POST",
          headers: { "Content-Type": "application/vnd.android.package-archive" },
          body: file,
        },
      );
      await readResponse<{ ok: true }>(response);
      setNotice("Helper APK installed on this phone over USB debugging.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not install the helper APK.");
    } finally {
      setBusy(null);
      if (apkInput.current) apkInput.current.value = "";
    }
  };

  const connectHelper = async () => {
    if (!serial) return;
    setBusy("connect");
    setError(null);
    setNotice(null);
    setInspection(null);
    try {
      const response = await fetch("/api/mobile/accessibility-helper/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serial }),
      });
      const next = await readResponse<{ connected: boolean }>(response);
      setNotice(next.connected
        ? "The helper is already connected over USB."
        : "USB tunnel is ready. The helper connects automatically when its Accessibility service is enabled.");
      await refreshStatus();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not connect the helper over USB.");
    } finally {
      setBusy(null);
    }
  };

  const disconnectHelper = async () => {
    const connectedSerial = status?.serial;
    if (!connectedSerial) return;
    setBusy("disconnect");
    setError(null);
    setNotice(null);
    setInspection(null);
    try {
      const response = await fetch("/api/mobile/accessibility-helper/disconnect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serial: connectedSerial }),
      });
      await readResponse<{ ok: true }>(response);
      setNotice("USB helper connection closed.");
      await refreshStatus();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not disconnect the helper.");
    } finally {
      setBusy(null);
    }
  };

  const inspectSignup = async () => {
    setBusy("inspect");
    setError(null);
    setNotice(null);
    setInspection(null);
    try {
      const response = await fetch("/api/mobile/accessibility-helper/inspect-snapchat-signup", { method: "POST" });
      const result = await readResponse<InspectionResult>(response);
      setInspection(result);
      setNotice("Continue was found from the live accessibility tree. Nothing has been activated yet.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not inspect the signup screen.");
    } finally {
      setBusy(null);
    }
  };

  const activateContinue = async () => {
    setBusy("activate");
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/mobile/accessibility-helper/activate-snapchat-continue", { method: "POST" });
      const result = await readResponse<InspectionResult>(response);
      setNotice(`Android accepted the accessibility action for Continue${result.step ? ` (${result.step})` : ""}.`);
      setInspection(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not activate Continue.");
    } finally {
      setBusy(null);
    }
  };

  const copyText = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setNotice("Copied.");
    } catch {
      setError("Clipboard access is unavailable.");
    }
  };

  const connectedToThisPhone = Boolean(status?.connected && status.serial === serial);
  const connectedToAnotherPhone = Boolean(status?.connected && status.serial !== serial);
  const tunnelReadyForThisPhone = Boolean(status?.usbTunnelReady && status.serial === serial);
  const showActivation = Boolean(inspection?.continueFound && connectedToThisPhone);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="gap-2">
          <Radio className="h-4 w-4" />
          Accessibility helper
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Android accessibility helper</DialogTitle>
          <DialogDescription>
            USB debugging installs the helper and carries its connection. The Continue action itself uses Android Accessibility—not ADB taps.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 p-3 text-sm">
            <Usb className={`h-4 w-4 ${connectedToThisPhone ? "text-emerald-500" : "text-muted-foreground"}`} />
            <span>
              {connectedToThisPhone
                ? "Helper connected over USB"
                : connectedToAnotherPhone
                  ? `Helper is connected to ${status?.serial}`
                  : tunnelReadyForThisPhone
                    ? "USB tunnel ready; waiting for the helper"
                  : serial
                    ? "Helper not connected"
                    : "Open a specific Phone Farm device first"}
            </span>
            <Button variant="ghost" size="icon" className="ml-auto h-8 w-8" onClick={() => void refreshStatus()} aria-label="Refresh helper status">
              <RefreshCw className="h-4 w-4" />
            </Button>
          </div>

          <div className="rounded-lg border border-border p-3">
            <h3 className="text-sm font-semibold">1. Install and connect the helper</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              Install the APK from your PC over USB. Enable Aura Accessibility Helper in Android Accessibility settings, then click Connect over USB. The helper connects automatically—no IP address or pairing code.
            </p>
            <input
              ref={apkInput}
              type="file"
              accept=".apk,application/vnd.android.package-archive"
              className="hidden"
              onChange={event => {
                const file = event.currentTarget.files?.[0];
                if (file) void installHelper(file);
              }}
            />
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={() => apkInput.current?.click()} disabled={!serial || busy !== null}>
                {busy === "install" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                Install helper APK over USB
              </Button>
              <Button variant="outline" size="sm" onClick={() => void connectHelper()} disabled={!serial || busy !== null || connectedToAnotherPhone || connectedToThisPhone}>
                {busy === "connect" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                {tunnelReadyForThisPhone ? "Reconnect over USB" : "Connect over USB"}
              </Button>
              {connectedToAnotherPhone && (
                <Button variant="outline" size="sm" onClick={() => void disconnectHelper()} disabled={busy !== null}>
                  {busy === "disconnect" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                  Disconnect {status?.serial}
                </Button>
              )}
            </div>
          </div>

          <div className="rounded-lg border border-border p-3">
            <h3 className="text-sm font-semibold">2. Find the signup control</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              Put Snapchat on its Create account page, then ask the helper to find the unique clickable Continue control. It checks the current screen again before any action.
            </p>
            <Button className="mt-3" variant="outline" size="sm" onClick={() => void inspectSignup()} disabled={!connectedToThisPhone || busy !== null}>
              {busy === "inspect" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Find Continue
            </Button>

            {inspection && (
              <div className="mt-3 flex items-start gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/5 p-3 text-sm">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                <div className="min-w-0">
                  <div className="font-medium">Continue found on {inspection.pageTitle}{inspection.step ? ` · ${inspection.step}` : ""}</div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    Clickable accessibility node: {inspection.targetClass} · {inspection.targetBounds}
                  </div>
                </div>
              </div>
            )}

            {showActivation && (
              <div className="mt-3 rounded-md border border-amber-500/30 bg-amber-500/5 p-3">
                <p className="text-xs text-amber-800 dark:text-amber-300">
                  The next button asks Android to activate the live Continue node. It does not use ADB, coordinates, or keyboard input.
                </p>
                <Button className="mt-2" size="sm" onClick={() => void activateContinue()} disabled={busy !== null}>
                  {busy === "activate" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                  Activate Continue
                </Button>
              </div>
            )}
          </div>

          {notice && <p role="status" className="text-xs text-emerald-700 dark:text-emerald-400">{notice}</p>}
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            The authorized USB debugging tunnel connects directly; no IP or code is needed. Editable-field contents, including passwords, are not sent to the PC. The helper only activates Continue on Snapchat’s Create account page.
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}

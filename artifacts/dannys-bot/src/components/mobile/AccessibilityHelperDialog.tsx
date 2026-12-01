import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Copy, Loader2, Radio, RefreshCw, Wifi, WifiOff } from "lucide-react";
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
  pairingActive: boolean;
  addresses: string[];
  port: number;
}

interface PairingDetails {
  code: string;
  expiresAt: string;
  addresses: string[];
  port: number;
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

export function AccessibilityHelperDialog() {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<HelperStatus | null>(null);
  const [pairing, setPairing] = useState<PairingDetails | null>(null);
  const [inspection, setInspection] = useState<InspectionResult | null>(null);
  const [busy, setBusy] = useState<"pair" | "inspect" | "activate" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refreshStatus = useCallback(async () => {
    try {
      const response = await fetch("/api/mobile/accessibility-helper/status");
      const next = await readResponse<HelperStatus>(response);
      setStatus(next);
      if (next.connected) setPairing(null);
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

  const createPairing = async () => {
    setBusy("pair");
    setError(null);
    setNotice(null);
    setInspection(null);
    try {
      const response = await fetch("/api/mobile/accessibility-helper/pairing", { method: "POST" });
      const next = await readResponse<PairingDetails>(response);
      setPairing(next);
      setNotice("Enter one of these PC addresses and the code in Aura Accessibility Helper on the phone.");
      await refreshStatus();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create a pairing code.");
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

  const addresses = pairing?.addresses ?? status?.addresses ?? [];
  const port = pairing?.port ?? status?.port ?? 3000;
  const pairingExpired = pairing ? Date.parse(pairing.expiresAt) <= Date.now() : false;
  const showActivation = Boolean(inspection?.continueFound && status?.connected);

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
            Connect a phone over Wi-Fi, without USB debugging or ADB. The helper reads accessible control labels only when you request a check.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 p-3 text-sm">
            {status?.connected
              ? <Wifi className="h-4 w-4 text-emerald-500" />
              : <WifiOff className="h-4 w-4 text-muted-foreground" />}
            <span>{status?.connected ? "Phone helper connected" : "Phone helper not connected"}</span>
            <Button variant="ghost" size="icon" className="ml-auto h-8 w-8" onClick={() => void refreshStatus()} aria-label="Refresh helper status">
              <RefreshCw className="h-4 w-4" />
            </Button>
          </div>

          <div className="rounded-lg border border-border p-3">
            <h3 className="text-sm font-semibold">1. Pair the phone</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              Install Aura Accessibility Helper, enter a PC address and the temporary code, then enable its Accessibility service in Android settings. Both devices must be on the same Wi-Fi network.
            </p>
            <Button className="mt-3" variant="outline" size="sm" onClick={() => void createPairing()} disabled={busy !== null || status?.connected}>
              {busy === "pair" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              {pairing && !pairingExpired ? "Generate a new code" : "Generate pairing code"}
            </Button>

            {pairing && !pairingExpired && (
              <div className="mt-3 space-y-2 rounded-md bg-muted/40 p-3">
                <div className="text-xs font-medium text-muted-foreground">PC addresses (choose one reachable from the phone)</div>
                {addresses.length ? addresses.map(address => {
                  const value = `${address}:${port}`;
                  return (
                    <div key={address} className="flex items-center gap-2">
                      <code className="min-w-0 flex-1 break-all text-sm">{value}</code>
                      <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={() => void copyText(value)} aria-label={`Copy ${value}`}>
                        <Copy className="h-4 w-4" />
                      </Button>
                    </div>
                  );
                }) : (
                  <p className="text-xs text-amber-600">No local IPv4 address was detected. Connect the PC and phone to the same Wi-Fi and try again.</p>
                )}
                <div className="flex items-center gap-2 pt-1">
                  <span className="text-xs text-muted-foreground">Temporary pairing code</span>
                  <code className="rounded bg-background px-2 py-1 text-base font-semibold tracking-[0.22em]">{pairing.code}</code>
                  <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => void copyText(pairing.code)} aria-label="Copy pairing code">
                    <Copy className="h-4 w-4" />
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Expires {new Date(pairing.expiresAt).toLocaleTimeString()}.
                </p>
              </div>
            )}
            {pairingExpired && <p className="mt-2 text-xs text-amber-600">That code expired. Generate a new one.</p>}
          </div>

          <div className="rounded-lg border border-border p-3">
            <h3 className="text-sm font-semibold">2. Find the signup control</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              Put Snapchat on its Create account page, then ask the helper to find the unique clickable Continue control. It checks the current screen again before any action.
            </p>
            <Button className="mt-3" variant="outline" size="sm" onClick={() => void inspectSignup()} disabled={!status?.connected || busy !== null}>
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
            The pairing code is temporary. Editable-field contents, including passwords, are not sent to the PC. The first version only activates Continue on Snapchat’s Create account page.
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}

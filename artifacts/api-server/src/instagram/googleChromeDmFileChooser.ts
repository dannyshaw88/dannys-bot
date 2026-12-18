type FileChooserSession = {
  on(event: string, listener: (payload: any) => void): unknown;
  off(event: string, listener: (payload: any) => void): unknown;
  send(method: string, params?: Record<string, unknown>): Promise<any>;
  detach(): Promise<void>;
};

type FileChooserPage = {
  createCDPSession(): Promise<FileChooserSession>;
};

/**
 * Click Messenger's live Attach Media control, intercept its native chooser,
 * and set the saved PC file directly through Chrome DevTools Protocol.
 * This selects the same file the user chose in Settings without opening a
 * second Windows dialog or depending on the browser's remembered directory.
 */
export async function attachGoogleChromeDmVideo(
  page: FileChooserPage,
  attachButton: { click(): Promise<void> },
  filePath: string,
  onStage: (stage: string, details?: Record<string, unknown>) => void,
  timeoutMs = 12_000,
): Promise<void> {
  if (!filePath.trim()) throw new Error("The saved video path is empty.");

  const session = await page.createCDPSession();
  let chooserTimer: ReturnType<typeof setTimeout> | undefined;
  let resolveChooser: (() => void) | undefined;
  let rejectChooser: ((error: Error) => void) | undefined;
  let chooserPromise: Promise<void> | undefined;

  const onChooserOpened = (event: any) => {
    void (async () => {
      try {
        if (!Number.isInteger(event?.backendNodeId)) {
          throw new Error("Chrome opened the attachment chooser without a file input node.");
        }
        onStage("chooser-opened", { mode: event.mode ?? "unknown" });
        await session.send("DOM.setFileInputFiles", {
          backendNodeId: event.backendNodeId,
          files: [filePath],
        });
        onStage("saved-file-selected");
        resolveChooser?.();
      } catch (error: any) {
        rejectChooser?.(error instanceof Error ? error : new Error(String(error)));
      }
    })();
  };

  session.on("Page.fileChooserOpened", onChooserOpened);
  try {
    await session.send("Page.enable");
    await session.send("DOM.enable");
    await session.send("Page.setInterceptFileChooserDialog", { enabled: true });
    onStage("chooser-interception-enabled");

    chooserPromise = new Promise<void>((resolve, reject) => {
      resolveChooser = resolve;
      rejectChooser = reject;
    });
    chooserTimer = setTimeout(
      () => rejectChooser?.(new Error("Messenger did not expose its attachment chooser after Attach Media was clicked.")),
      timeoutMs,
    );

    await attachButton.click();
    onStage("attach-media-clicked");
    await chooserPromise;
  } catch (error) {
    rejectChooser?.(error instanceof Error ? error : new Error(String(error)));
    await chooserPromise?.catch(() => {});
    throw error;
  } finally {
    if (chooserTimer) clearTimeout(chooserTimer);
    session.off("Page.fileChooserOpened", onChooserOpened);
    try {
      await session.send("Page.setInterceptFileChooserDialog", { enabled: false });
    } catch {}
    try {
      await session.detach();
    } catch {}
  }
}

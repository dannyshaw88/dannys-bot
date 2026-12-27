import * as android from "../../../androidManager";
import type { SnapchatContext, UiState } from "../context";
import {
  dump,
  shortResourceId,
  tapNode,
  waitForSnapchatPageSettle,
} from "../runtime";
import { tapSnapchatStartupPopupIfPresent } from "./dismissNotificationPermission";
import { logoutSnapchatAccount } from "./logoutSnapchatAccount";
import {
  isSnapchatCameraSurface,
  isSnapchatProfileSurface,
  openSnapchatProfile,
} from "./openSnapchatProfile";
import {
  profileSurfaceSignature,
  profileUsernameReading,
} from "./accountTreeReading";
import { redmi4ProfileUsernameReading } from "./redmi4ProfileUsername";
import {
  isSavedSnapchatAccountPicker,
  selectSnapchatAccountFromCarousel,
} from "./selectSnapchatAccount";

function normalizeUsername(value: string): string {
  return value.trim().replace(/^@/, "").toLowerCase();
}

async function resetNetworkAfterConfirmedLogout(context: SnapchatContext): Promise<void> {
  if (context.isAborted()) throw new Error("cycle-aborted");

  context.onLog(
    "Snapchat account switch: logout was confirmed; enabling Airplane mode for 15 seconds before selecting the saved account.",
  );

  let cycleError: unknown;
  try {
    await android.setAirplaneMode(context.serial, true);
    context.onLog("Snapchat account switch: Airplane mode is on; waiting exactly 15 seconds.");
    await context.sleep(15_000, "exact");
  } catch (error) {
    cycleError = error;
  }

  try {
    await android.setAirplaneMode(context.serial, false);
    context.onLog("Snapchat account switch: Airplane mode is off; continuing to the saved-account carousel.");
  } catch (error) {
    context.onLog(
      `Snapchat account switch: failed to confirm Airplane mode is off (${error instanceof Error ? error.message : String(error)}).`,
    );
    throw error;
  }

  if (cycleError) throw cycleError;
}

async function waitForKnownSurface(
  context: SnapchatContext,
  timeoutMs: number,
  timeoutLabel?: string,
  recoverToCameraFromOtherTab = false,
  startupPopupTapSentBeforeWait = false,
): Promise<UiState | null> {
  const deadline = Date.now() + timeoutMs;
  let lastState: UiState | null = null;
  let cameraTabRecoveryAttempted = false;
  let startupPopupButtonMissingLogged = false;
  let startupPopupTapSent = startupPopupTapSentBeforeWait;
  let emptyDumps = 0;
  while (!context.isAborted() && Date.now() < deadline) {
    const state = await dump(context.serial);
    lastState = state;
    if (!state.xml) emptyDumps++;
    const popupResult = startupPopupTapSent
      ? "not-present"
      : await tapSnapchatStartupPopupIfPresent(context, state);
    if (popupResult === "tapped") {
      startupPopupTapSent = true;
      await context.sleep(300, "exact");
      continue;
    }
    if (popupResult === "aborted") return null;
    if (popupResult === "button-missing") {
      if (!startupPopupButtonMissingLogged) {
        context.onLog(
          "Snapchat account check: notification permission dialog is present; waiting for its Deny/Dismiss/Don't allow button before account and banner checks.",
        );
        startupPopupButtonMissingLogged = true;
      }
      await context.sleep(300, "exact");
      continue;
    }
    if (
      isSnapchatCameraSurface(state) ||
      isSnapchatProfileSurface(state) ||
      isSavedSnapchatAccountPicker(state)
    ) return state;
    if (recoverToCameraFromOtherTab && !cameraTabRecoveryAttempted) {
      const cameraTab = state.nodes.find(node =>
        node.clickable && shortResourceId(node) === "ngs_camera_icon_container",
      );
      if (cameraTab) {
        cameraTabRecoveryAttempted = true;
        context.onLog("Snapchat account check: another Snapchat tab is open; tapping its live Camera tab before verifying this slot.");
        if (!await tapNode(context, cameraTab, "return to Camera before Snapchat account verification", 500, true)) {
          context.onLog("Snapchat account check: the Camera tab tap did not complete.");
        }
      }
    }
    await context.sleep(500, "exact");
  }
  if (timeoutLabel && !context.isAborted()) {
    const packages = [...new Set(
      (lastState?.nodes ?? []).map(node => node.packageName.trim()).filter(Boolean),
    )].slice(0, 3);
    const resourceIds = [...new Set(
      (lastState?.nodes ?? []).map(shortResourceId).filter(Boolean),
    )].slice(0, 8);
    // Distinguish the two causes of this timeout: the launched app never owned
    // the screen, or the accessibility tree could not be read at all. MIUI no
    // longer answers the ADB foreground read, so ask the UiAutomator2 driver.
    const foreground = await android.getForegroundPackageU2(context.serial).catch(() => null);
    context.onLog(
      `Snapchat account check: timed out after ${Math.round(timeoutMs / 1000)}s waiting for ${timeoutLabel}; ` +
      `UiAutomator2 foreground=${foreground ?? "unknown"}, ` +
      `unreadable trees=${emptyDumps}, ` +
      `last package(s)=${packages.join(", ") || "none"}, ` +
      `resource IDs=${resourceIds.join(", ") || "none"}, nodes=${lastState?.nodes.length ?? 0}.`,
    );
  }
  return null;
}

export async function ensureSnapchatAccount(
  context: SnapchatContext,
  startupPopupTapSent = false,
): Promise<boolean> {
  const expectedUsername = context.targetUsername?.trim() ?? "";
  if (!expectedUsername) {
    context.onLog("Snapchat account check failed: this slot has no configured Snapchat username to verify.");
    return false;
  }

  try {
    let state = await waitForKnownSurface(
      context,
      20_000,
      "the launched app's account screen",
      true,
      startupPopupTapSent,
    );
    if (!state) {
      context.onLog("Snapchat account check failed: the launched app did not reach a known Snapchat Camera, profile, or saved-account screen.");
      return false;
    }

    if (isSavedSnapchatAccountPicker(state)) {
      context.onLog(`Snapchat account check: signed-out account screen found; looking for @${expectedUsername}.`);
      if (!await selectSnapchatAccountFromCarousel(context, expectedUsername)) return false;
      context.onLog(`Snapchat account check: @${expectedUsername} was selected and Camera is ready; starting this slot's tools without reopening the profile.`);
      return true;
    }

    const profile = isSnapchatProfileSurface(state)
      ? state
      : await openSnapchatProfile(context, state, expectedUsername);
    if (!profile) {
      context.onLog("Snapchat account check failed: could not confirm the active Snapchat profile.");
      return false;
    }
    const reading = profileUsernameReading(profile, expectedUsername)
      ?? await redmi4ProfileUsernameReading(context, profile, expectedUsername);
    if (!reading) {
      context.onLog(`Snapchat account check failed: Snapchat's profile Username field was not exposed; profile surface=${profileSurfaceSignature(profile)}.`);
      return false;
    }
    context.onLog(`Snapchat account check: profile handle read from ${reading.source}: @${reading.value}.`);

    if (normalizeUsername(reading.value) === normalizeUsername(expectedUsername)) {
      context.onLog(`Snapchat account check: @${reading.value} already matches this slot; no logout needed.`);
      await android.pressBack(context.serial);
      await waitForSnapchatPageSettle(context, "Snapchat Camera after account verification");
      const camera = await waitForKnownSurface(context, 10_000, undefined, false, true);
      if (camera && isSnapchatCameraSurface(camera)) {
        context.onLog("Snapchat account check: Camera is ready for this slot's tools.");
        return true;
      }
      context.onLog("Snapchat account check failed: Android Back did not return to Camera.");
      return false;
    }

    context.onLog(`Snapchat account check: slot expects @${expectedUsername}; current profile is @${reading.value}.`);
    if (!reading.authoritative) {
      context.onLog(
        `Snapchat account check failed: @${reading.value} does not match @${expectedUsername}, but that handle came from ${reading.source} rather than Snapchat's Username row; refusing to log the account out. Check this slot's saved username and this device's Snapchat build.`,
      );
      return false;
    }
    if (!await logoutSnapchatAccount(context, profile)) return false;
    await resetNetworkAfterConfirmedLogout(context);
    if (context.isAborted()) return false;
    if (!await selectSnapchatAccountFromCarousel(context, expectedUsername)) return false;
    context.onLog(`Snapchat account check: @${expectedUsername} was selected and Camera is ready; starting this slot's tools without reopening the profile.`);
    return true;
  } catch (error) {
    context.onLog(`Snapchat account check failed: verification/switch failed (${error instanceof Error ? error.message : String(error)}).`);
    return false;
  }
}

---
name: Google Chrome DM navigation and control selection
description: Durable rules for the Send DMs tool in standalone Google Chrome — blue-control gating (Message vs Sign up vs WhatsApp), per-user profile tabs, Followers-list return, occluded-window behaviour, and its fixture harness.
---

- Each selected profile must be worked in its own tab (`session.browser.newPage()`), with the Followers tab left untouched and made active again between users. Navigating the single Followers tab to a profile and coming back re-renders the list from the top, so every user cost a full re-scroll from row 1.
- **Why:** the user reported the run returning to the configured Followers URL after every user and restarting from the first row instead of resuming where it was working.
- **How to apply:** open the profile tab before `goto`, switch the session page/screencast with it, and return by closing that tab; keep the old `goBack`/`goto` path only as a fallback when no tab can be created. Close the profile tab on every loop exit (including each early `continue`) and in the run's `finally`.

- The same label-gate rule covers WhatsApp: when the resolved blue control reads as WhatsApp, skip that user exactly like Sign up (do not click it — it opens a WhatsApp surface, not a Messenger composer). Detect it both on the resolved handle and from the live-page diagnostics (`whatsappControlVisible`).
- **Why:** the user screenshotted a profile whose filled blue button was WhatsApp and asked for that user to be skipped.

- The Send-DMs fixture harness (`scripts/testGoogleChromeDmControls.mjs`) dispatches `page.evaluate` calls by substring of the evaluated function's source (`fn.toString()`), not by identity. Changing a prelude stub's text — even just adding an argument — silently reroutes that call to another branch (a scroll stub matched `"__chromeDmFixture.scroll()"` and fell through to the recipient collector).
- **Why:** a real behaviour change silently produced a bogus "no readable user rows" failure in the harness.
- **How to apply:** when editing a stub, grep the dispatcher for its literal match string in the same change, and keep the fixture's per-tab URLs separate (each tab object needs its own `url()`).

- The blue primary control is selected by colour alone (deliberate, user-mandated). Colour alone cannot tell Message from Sign up, so a separate label check (aria-label/title/innerText/textContent) must run on the selected element; when it reads as Sign up / Log in / Register / Join / Create account, the run must skip only that user, not terminate. Facebook shows that control instead of Message for users the account cannot message.
- **Why:** a blue Sign up button clicked as if it were Message opened a registration dialog and killed the whole execution; other users still had to be processed.
- **How to apply:** keep the colour-only lookup untouched (adding extra gates to it caused a previous blow-up), add the label gate downstream, and make the skip path `markProcessed` + `skipped++` + return to the Followers list + `continue` — never `break`.

- History for a processed user is Followers list → profile → chat. A single `goBack` lands on the profile, so a return helper that checks `isFollowersPage()` once will fall through to a full `goto(targetUrl)` reload and lose the scroll position. Step back in a bounded loop (about 3 attempts) and only reload as a last resort.
- **Why:** user saw the tool "go back and then still visit the URL".

- Closing must never depend on an element handle. `composer.evaluateHandle(findGoogleChromeDmControl, "close")` can time out on Facebook's renderer; that left the first chat open and aborted the whole run after the first successful message. Close from a full-page scan that clicks every open chat panel's own close control (never Minimize), and never let an unconfirmed close fail the run or stop the scan — the return to the Followers list discards the panel anyway.
- **Why:** the user saw the tool stop after the very first message with 0 sent / 1 failed, while every later chat closed normally.
- **How to apply:** keep chat closing on `page.evaluate` with a browser-side helper, loop over all rendered composers, and treat `remaining > 0` as a logged warning, not an error.
- Chrome throttles timers, requestAnimationFrame and the compositor when its window is minimised or fully occluded. Send DMs must not require compositor screenshots: pause the standalone browser's screencast during the run, use live DOM state, and skip an unclassifiable chat while continuing safely.
- **Why:** the user expects the automation to keep running when standalone Chrome is minimized; a screenshot or OCR fallback can block the same Chrome control connection and end the run.
- **How to apply:** keep the standalone-only background-throttling and native-occlusion launch flags; restore screencast after the run, and never send when the live chat history cannot confirm an empty conversation.
- The standalone Send DMs source and profile pages must keep reporting `document.visibilityState === "visible"`, `document.hidden === false`, and focused state while Chrome is minimized; also force Chromium's page lifecycle to `active` on its persistent CDP session.
- **Why:** the user reported that the whole tool stopped when its Chrome window was minimized, even though the run and timer remained active.
- **How to apply:** install the visibility override and active lifecycle state on every standalone Send-DMs page, including new profile tabs; keep the fix limited to this session.
- Saved continuation progress intentionally suppresses previously processed recipients. Always report that count and reason when it leaves a run with no attempts; do not silently clear progress because that can revisit prior recipients.
- **Why:** a resumed run reached its end with zero eligible profiles, while its summary omitted that every discovered profile was already in saved progress.
- **How to apply:** distinguish continuation skips from Girls Only/name/history filters in the log and target warning; preserve the saved processed set unless the user explicitly starts a fresh scan.

- When the Followers list must be reloaded after exhaustion, capture and restore its visible anchor/scroll offset, and keep the saved scroll-pass count. Do not make a refresh silently restart the scan at the first row.
- **Why:** the user reported the run returning to the configured starting URL and beginning the list again.
- **How to apply:** restore the captured position after the refreshed rows render; persist the same progress for Continue where I left off.

- A scheduled repeat remains active between batches: show its next-run time, keep Play disabled, and leave Stop available to cancel it. The debug log must be manually scrollable and downloadable without jumping back to its end on every poll.
- **Why:** the user interpreted an enabled Play button and a moving log as the run stopping unexpectedly.
- **How to apply:** represent the pending schedule in the Google Chrome controls and only follow the log tail when the user chooses to scroll there.
- The standalone Google Chrome controls must recover actual run activity from the API on mount and while open. Disable Play during a live run; disable Stop only when no run or scheduled repeat can be stopped.
- **Why:** component-local React state resets on remount even when the backend automation continues, making the buttons disagree with the live Chrome run.
- **How to apply:** combine server-reported activity with local optimistic state and pending schedule state; refresh the server state periodically and when the window regains focus.

- A Send-DMs run is complete only after its configured number of outgoing messages is visibly confirmed in the matching chats. Exhausted lists must be refreshed and searched again; a failed recipient is marked handled for this run and skipped, not retried in a loop. Only the user's Stop or a safety-critical session failure may end the run below target.
- **Why:** the user found a run finish after zero sends despite a three-user minimum target; the 45–70% chance is per cycle, not a substitute for a confirmed-send count.
- **How to apply:** validate and require a positive target, count only exact outgoing-message confirmations, ignore time/user caps as early exits, and test refresh plus failures at every point before sending.
- Red in the Google Chrome log means a real failure: a network trace with zero failed requests is neutral, even if its text says “0 failed” or includes an empty “errors” field.
- **Why:** the user reads red as a failure and was misled by clean network traces colored red.
- **How to apply:** infer network-trace severity from nonzero failed-request counts or actual HTTP error statuses, not from words appearing in the diagnostic summary.
- Log an individual scan decision for every unique Facebook profile, with the specific filter, saved-progress, existing-conversation, safety-check, send, or failure reason.
- **Why:** aggregate skipped counts do not tell the user why each follower was not visited or messaged.
- **How to apply:** include the profile name and stable identity in each decision, keep expected skips neutral, and log a final outcome after profile checks.
- Do not discard readable follower names because an avatar is still loading; wait a bounded time for the photo, then preserve the names and report the per-user photo-check result.
- **Why:** one incomplete Facebook avatar could make the entire list appear empty and abort before any users were logged.
- **How to apply:** keep pending-photo state separate from profile identity, and include visible-link/name diagnostics when the collector still finds no users.
- A single no-scroll result is not proof that Facebook finished lazy-loading the Followers list; wait through repeated unchanged bottom checks before refreshing.
- **Why:** the list can pause at the rendered bottom while Facebook is still taking longer to append more rows, and refreshing resets the visible list position.
- **How to apply:** compare scroll extents and visible profile identities across spaced checks; resume scrolling if new rows become available, and only refresh after a stable no-growth window.
- Delayed Chrome cleanup must verify it still owns the current session before closing or deleting it.
- **Why:** a scheduled run can replace an already-closed Chrome session while an older WebSocket-detach timer is pending; the stale timer must not close the replacement during startup.
- **How to apply:** capture the session identity in cleanup timers and condition map deletion on the same identity after awaited shutdown work.

- Preserve Facebook's native `/groups/<groupId>/user/<memberId>/` URL when opening a member found in a group. Do not replace it with `profile.php?id=...`.
- **Why:** a Windows run navigated rapidly through several group members and the identity gate reported that Facebook opened a different profile; synthesizing the generic profile URL can redirect away from the selected group-member route.
- **How to apply:** retain the verified group and member IDs from the live link, operate on the dedicated recipient `Page` object rather than a mutable session-page pointer, and stop the run if the opened recipient identity still differs.

- The standalone Google Chrome repeat timer belongs to the API process, not the React renderer; scheduled runs must not restore minimized windows, and the API status endpoint must expose the due time and saved progress.
- **Why:** moving the timer outside the settings component still failed when Chrome was minimized; renderer timers remained an unnecessary dependency, and foregrounding Chrome is not required for DOM-driven automation.
- **How to apply:** configure repeat settings through the API, let the API invoke each next run after completion or failure, invalidate the schedule on Stop/disable, and keep saved progress in the server response for UI hydration.
- Keep standalone Chrome minimized throughout recipient-tab automation. If its native state is minimized or unavailable, leave the recipient tab in the background and rely on the persistent per-page focus-emulation session; create/select a foreground recipient tab when the window is known visible.
- **Why:** activating a recipient target on Windows briefly restores a minimized Chrome window, flashing its tabs; the user requires minimized Chrome to stay minimized.
- **How to apply:** query `Browser.getWindowForTarget` through a browser-level CDP session before creating the work tab. Create it in the foreground only when the source window is known visible; create it in the background when minimized or unreadable. After navigation, reselect the recipient only for known-visible windows. Keep the page focus-emulation session attached for its lifetime. Verify page-target input independently; Windows-specific behavior still requires packaged-app confirmation.
- Keep the downloadable Google Chrome debug log diagnostic throughout each API process: process start, schedule armed/cancelled/fired, run ID, browser readiness/authentication, page/frame errors, source refresh, result, and cleanup. Clear this tool's log at every API restart so exports show only the current process; include timer drift and runtime state, but never message bodies, cookie values, account IDs, or raw URL query values.
- **Why:** the user explicitly asked that each restart start a clean log because stale entries from earlier sessions obscure the current failure.
- **How to apply:** clear the dedicated Google Chrome debug file and in-memory cache once at API startup, then write correlated structured events, sanitize URL paths and errors, and cap noisy page/frame event detail.
- When a Facebook list refresh reports a detached frame or destroyed execution context, reload the configured list and restore its saved position before continuing; do not let the subsequent scroll call abort the entire batch.
- **Why:** a long minimized run reached 2/3 messages, then a frame detach during refresh escaped the refresh handler and aborted the full run.
- **How to apply:** limit recovery to source-page reads/navigation and never repeat the prior message action.

- Facebook can open a recipient chat that explicitly says the person cannot access the chat until their next Messenger login, without rendering any composer. Detect the exact notice on the visible recipient chat panel before waiting for a composer, then close the panel/tab, mark only that user handled, and continue to the next user.
- **Why:** the normal composer wait timed out on this Facebook notice and stopped the Google Chrome DM run.
- **How to apply:** require both the unavailable-chat text and the recipient identity within a visible panel with its own close control; never send, and do not mistake it for an empty conversation.

- In Google Chrome Send DMs, wait exactly 10 seconds after clicking the selected user's Message control before checking the composer. The separate 30-second upload wait starts only after the video is confirmed attached.
- **Why:** the user explicitly requires this order and does not want lookup timeouts mistaken for media-upload delays.
- **How to apply:** keep the 10-second settle and the 30-second post-attachment wait as separate, single waits; log selector timeouts as limits, not sleeps.

- Facebook group-member profile pages may omit `<main>` and expose the exact Message action as a link; resolve one visible exact-label action across buttons, role-buttons, and links, and never infer it from the blue Add Friend control.
- **Why:** the latest Windows log showed `hasMain=false`, the blue Add Friend action, and a visible Message control, while the button-only lookup exhausted all attempts without clicking it.
- **How to apply:** allow a unique exact Message link outside `<main>`; reject ambiguous candidates and log their tag/count for diagnosis.

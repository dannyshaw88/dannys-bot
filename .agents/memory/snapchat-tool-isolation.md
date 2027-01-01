---
name: Snapchat module isolation
description: Keep each Snapchat tool, its settings, and its navigation flow isolated from other tools.
---

Each Snapchat tool, its settings, and each navigation flow belongs in its own dedicated module. Keep shared code limited to low-level utilities and explicit dispatch. For Upload a Snap, tap Memories directly when already on Camera; from another screen, tap the live `ngs_camera_icon_container` first, wait for Camera, then tap Memories.

Never share tool-specific logic, navigation, or prompt handlers between any Snapchat tools, even when steps are identical; duplicate that behavior into each owning tool's files. Generic Android input, UI parsing, context types, and dispatcher lifecycle remain platform infrastructure.

**Why:** The user explicitly requested that each tool's behavior remain independent even when two tools currently perform similar steps, to prevent an edit to one tool from affecting another.

**How to apply:** Before changing a Snapchat tool, inspect its import graph for helpers also used by sibling tools. Duplicate sibling-specific behavior into the owning tool rather than editing a shared feature helper; retain only generic device and dispatch services as shared dependencies.

When the Unread filter is absent, Snapchat's chat list defaults to All. If Message New Friends is enabled, use the current verified chat list directly; do not tap All as a recovery step.

**Why:** The user clarified on 2026-12-11 that a missing Unread tab means the default All chats list is already active.

**How to apply:** After confirming the current surface is the chat list and no conversation composer is open, scan it for new-friend rows without changing filters.

For Upload a Snap, do not abort solely because a resource-ID check fails when the user reports a control is visibly present. On Send To, the “Share to Public Story?” dialog’s live Share button completes a Public Story upload; do not tap the underlying Send chevron afterward. The “Introducing Your Public Story” notice can appear after the Public audience row is selected, so poll the live hierarchy at that boundary, tap its live OK control once, and verify it clears before continuing; stop rather than tapping again or sending behind a persistent notice. Press Android Back three times only after the actual share/send action.

After selecting a Camera Roll image, expand the editor's More tools, identify the Crop control by its crop-corners shape when it has no useful label, tap Zoom to fill, and confirm with Finish before opening Send To. Prefer My Story - Public; if it is unavailable, select My Story - Friends Only.

For both Upload a Snap and Upload a Video, prefer the live `select_recipients_stories_1` row for Public, then `select_recipients_stories_0` for Friends Only. The rows can have no text or description, so use their current bounds. If these IDs are unavailable, combine live text and description: match My Story with the whole word Public first, then My Story with Friends Only. Do not match bare Friends, because Public's description says “Friends, followers and everyone.” Keep each upload tool's matcher in its own module.

**Why:** An Inspect dump showed Snapchat exposes both visible audience rows only as textless `select_recipients_stories_0/1` nodes; the only My Story text belonged to an unrelated section description. The user confirmed that selecting row 1 for Public fixed Upload a Snap, and requested the same behavior in Upload a Video. Exact label matching or text-only substring matching cannot find the actual rows.

**How to apply:** Keep matching scoped to each tool's Send To page and duplicate the small matcher inside each owning tool module. Prefer visible row resource IDs and tap their live bounds, choosing `_1` before `_0`. Use text fallback only when the IDs are absent, filter hidden nodes, and never let the Public row's Friends subcopy satisfy the Friends Only match.

**Why:** The user reported that Snapchat sometimes displays its Public Story introduction only after the Public audience has been selected; a one-time immediate read can miss that transition.

**How to apply:** After Upload a Snap selects Public, briefly poll fresh accessibility trees for the introduction and its live OK control. Tap once, verify dismissal, and fail closed if the notice remains.

Upload a Snap and Upload a Video use separate per-device Paperclip calibrations: `snapchatUploadSnapClickPaperclip` for the image Snap flow and `snapchatClickPaperclip` for the video flow. Keep the existing direct-after-Crop behavior in Upload a Snap and More-chevron-before-Paperclip behavior in Upload a Video. Do not add separate Attach Link or Send To calibrations; keep the built-in Public Story first, Friends Only fallback audience selection.

**Why:** The user clarified that the Paperclip coordinates differ between the two editors and asked for a separate Upload a Snap Mirror Controls tap calibration; the tools already had independent editor sequences.

**How to apply:** Keep both Paperclip points as independent navigation-control IDs and Mirror Controls entries. Crop already expands the More toolbar for Upload a Snap, so after confirming Crop tap its own Paperclip calibration without checking or tapping More again. Upload a Video continues to tap More before its own Paperclip point.

**Why:** The user confirmed on 2026-12-16 that the logged More-chevron tap occurs before Crop; a second More check after the crop confirmation was redundant and stopped the link flow.

For Add Friends and Accept Friends, do not gate the operation on exact Add Friends page/resource markers. Use live friend-row action controls directly; preserve row-to-button targeting so unrelated controls are never tapped.

Farm-wide Skip Added uses a two-day window and keeps only the recent two days of valid Add Friends and Accept Friends rows in its shared file; this is not a permanent audit log.

**Why:** The user confirmed the two-day rule and said there is no reason to keep older entries in the farm-wide list.

**How to apply:** Prune dated rows older than two days whenever either Snapchat friend tool reads or writes the shared file; preserve the header and unrecognized rows.

On the Add Friends page, dismiss the optional “Enable Friend Suggestions” prompt before either Add Friends or Accept Friends proceeds. Tap its live clickable parent, then tap Okay on the “Think Carefully Before Adding and Accepting Friends” confirmation when it appears; stop the friend tool safely if that confirmation cannot be cleared.

**Why:** Snapchat can place the suggestions upsell over the friend list, and accepting it opens a separate warning dialog that blocks both tools.

**How to apply:** Run this check after reaching the Add Friends surface and before selecting any friend-row action. Match the exact prompt and confirmation labels and tap the smallest live clickable parent containing each label.

Successful Upload a Snap is normal tool completion, not a request to leave Snapchat open or stop the dispatcher. Continue remaining enabled tools and run normal app-close cleanup at cycle end.

Per-tool enable checks at dispatcher entry are not enough for tools that remain active in a loop. A live per-slot setting must also be checked before the next action and during long waits so switching a tool off stops its current run.

**Why:** The user expects a Snapchat tool toggle to stop that tool even when it is already viewing or waiting; otherwise a disabled View Spotlights tool can continue swiping after dispatch.

**How to apply:** In looping tools, read the current saved tool setting before each consequential action and poll it at a low rate during long waits. Stop that tool without another gesture when disabled, and log whether it was disabled at cycle start or during execution.

Run Snapchat account reconciliation exactly once per cycle as a scheduled pseudo-tool. When Shuffle is off, schedule it after activated tools; when Shuffle is on, include it in the same Fisher-Yates order as activated tools. If the current account matches or switching to the configured slot account succeeds, continue the remaining scheduled tools on that account. If identity cannot be confirmed or switching fails, stop the remaining dispatch. Preserve the existing verification, logout, saved-account selection, and login wait safety: never log out a matching account, never log out from a non-authoritative mismatch, and never select an unverified carousel row.

For Snapchat switching, always refresh the Camera UI immediately before tapping the avatar; a cached Camera tree can miss a newly arrived chat banner. Block the tap for labeled overlays and banner-shaped clickable nodes, but exclude unlabeled full-screen root surfaces because device/display coordinate spaces can differ. Scroll Settings with four fast upward swipes per check. In the logout modal, prefer the explicit `logout_button` inside `dialog_content`; never select the background Settings "Log out" row by text alone.

Android notification-prompt detection must use visible prompt evidence. Accept the exact title from a system permission package, or a Snapchat request / Allow all notifications variant only when both visible Allow and Don't allow controls are present. Ignore hidden nodes and generic Camera notification copy.

**Why:** The user has observed Snapchat login taking longer than 30 seconds after selecting a saved account, a roughly seven-second delay from avatar tap to the Settings gear, and logout taking longer than the prior 20-second timeout. Real-device switches also showed one short Settings swipe per expensive read, the modal's text-only fallback matching the background Settings logout row, carousel search aborting on a repeated account after its first swipe, and banner checks both missing a newly arrived banner and misclassifying an unlabeled full-screen root as a persistent banner.

**Why:** The saved-account inspect dump exposed the target username as a non-clickable TextView between the account placeholder and “Remove account”; the centered-row heuristic missed a visible target and continued swiping. Exact target text should take priority over geometry.

**How to apply:** Keep each of these optimizations inside Snapchat navigation. Do not add shared Android gesture changes; preserve the explicit account identity check and live popup text targeting.

**Why:** The user explicitly required isolation after edits to shared Snapchat logic caused unrelated tool behavior to change. False-negative resource-ID checks have stopped Upload a Snap even when the requested control was visible. A Stories-screen inspect dump confirmed the Camera tab is a clickable `ngs_camera_icon_container`; Upload a Snap can run after tools that leave Snapchat on Chat, Stories, Spotlight, or another non-Camera screen. The Camera page marker may be absent even when the live shutter and Memories controls are visible, so use those controls as the surface evidence.

**Why:** A stale test-only success flag previously stopped later tools and skipped configured app-close cleanup even though the image had been sent and the two Back presses completed.

**How to apply:** Put action behavior only in that tool's module, settings schema and UI in that setting's own modules, and each navigation flow in its own module. Do not route an edit for one tool through another tool's flow. Schedule Snapchat account reconciliation exactly once after activated tools when Shuffle is off, and in the shuffled tool list when Shuffle is on. Continue later tools only after a matching account is confirmed or the slot account switch succeeds. Never log out a matching account or use credentials or an unverified carousel row. Treat Upload a Snap success as normal tool completion; reserve early exits for failure or abort, and always run cycle cleanup when not aborted. For Upload a Snap, if the live Camera shutter and Memories icon are both present, tap Memories directly without touching the bottom Camera tab. Otherwise tap the clickable `ngs_camera_icon_container`, wait for both controls, then tap the live `ngs_memories_icon`/“Memories” node left of and vertically aligned with the shutter. Do not search for a generic “Camera” label. On Send To, use the live Okay button for “Introducing Your Public Story,” the live Share button for “Share to Public Story?”, and Send only when neither confirmation is active. Never press Back before a final submission action. The user's Tab exploration was only for the Camera Add Friends icon; friend-list Add actions remain direct live-button taps.
**Why:** A tool's local failure should not suppress unrelated enabled tools; an Upload a Snap failure previously returned from the entire dispatcher.

**How to apply:** For an individual Snapchat tool failure, including media transfer or gallery-indexing failure, log that tool's failure, attempt to restore Camera, and dispatch later scheduled tools unless the user aborted or a blocking safety dialog is unresolved. An unconfirmed account check remains a separate safety stop. If Memories or Camera Roll hides the Camera tab, tap only the live `subscreen_top_left` control labeled “Back arrow,” then verify Camera. When restoration fails, each next tool must validate its own live controls and stop safely without guessed input if its starting surface is unavailable.

**Why:** The app can launch directly into Memories, which is a valid Snapchat screen but was not one of the account gate's recognized surfaces; this prevented Upload a Snap from staging media before opening Camera Roll.

**How to apply:** During initial account verification, if another Snapchat screen exposes the live Camera tab, return to Camera first and then verify the slot username. Do not mistake an unrecognized Snapchat tab for proof that the app failed to load.

For an older Snapchat profile tree that omits profile markers, an exact configured handle exposed as live text may confirm a matching account only after the automation taps the live avatar from a confirmed Camera screen and the Camera surface disappears. Treat that reading as non-authoritative: a mismatch must never trigger logout. If no handle is exposed, keep failing closed and include a compact visible-text signature in the log.

**Why:** On an older Redmi, the avatar tap opened the profile visually, but the accessibility tree returned only generic roots and status-bar nodes, so the account gate rejected a matching session before comparing its visible handle.

**How to apply:** Keep the fallback inside the post-avatar profile check. Require exact handle equality to confirm a match; preserve the authoritative Username-row requirement before any account logout.

**Why:** A device log showed that two post-send Android Back presses still left Snapchat on a surface where the next tool could not find Chat or restore Camera.

**How to apply:** After Send, allow the transition to settle, pause between all three Back presses, and allow the final navigation to settle before cleaning up the staged phone image or dispatching the next tool.

**Why:** The user specified a required crop-to-fill sequence after gallery selection and a Friends Only fallback when Public is not offered.

**How to apply:** Keep this behavior inside Upload a Snap. Resolve the crop action semantically when possible, otherwise match the live crop-corners icon rather than its toolbar order or a fixed screen coordinate.

**Why:** A device log showed Snapchat visibly on its Add Friends screen while the exact XML page check failed, preventing the tool from examining visible friend rows; the same brittle page gate existed in Accept Friends.

**How to apply:** Keep page-marker confirmation out of both friend-list flows. Use each live Add or Accept action and its enclosing friend row as the actionable evidence.

## Upload a Video link toolbar

For View Snaps, the purple Story ring alone does not prove a Story is viewable. Snapchat may show a purple add-person badge with a plus and person glyph on suggested friend cards; the badge sits across the lower edge of the story thumbnail, below the accessibility card's midpoint. Check that lower-center screenshot area for both glyphs, exclude those cards, and skip View Snaps normally if no viewable friend Story remains so the dispatcher can continue.

**Why:** The user identified the add-person badge on the Stories tab as a profile/Add action rather than a Story. Tapping it can derail the Snapchat tool sequence.

**How to apply:** Use current Friends-row accessibility bounds with screenshot pixels to detect the filled purple pill and its separate white plus/person glyphs. Do not classify by the common purple ring. If all cards are add-person suggestions or no story circle remains, return normally without tapping; the dispatcher restores Camera and continues the next enabled tool.

After selecting a Snapchat Story audience in either Upload a Snap or Upload a Video, an “Add To Your Story?” confirmation can appear. Dismiss it using the live `add_to_story_dialog_confirm_view` Okay control, not Cancel; stop that upload if the confirmation cannot be cleared. Keep a separate handler in each upload tool.

**Why:** A real-device UI dump showed the confirmation overlay blocking the Send To flow, with Okay exposed by a resource ID but no accessible text.

**How to apply:** Check for this dialog immediately after audience selection in both upload tools. Tap its clickable confirmation control, confirm the dialog has cleared, then continue with the existing story notice and Send flow. Copy the handler into each upload tool rather than importing one tool's logic into the other.

After selecting My Story - Public in Upload a Snap or Upload a Video, Snapchat may open a separate “Share to Public Story?” confirmation with Share and Cancel. Tap the live Share button once; that is the final submission action and must not be followed by the underlying Send chevron. Keep separate handlers in each tool.

**Why:** The user’s 2026-12-16 and 2026-12-17 screenshots showed both a Public Story Share modal left open after a covered Send tap and an “Introducing Your Public Story” dialog misclassified as Share. Hidden accessibility nodes from an underlying dialog can outlive the visible popup.

**How to apply:** Filter popup candidates to nodes not marked `visibleToUser=false`. Match the exact dialog title and its visible Share/Cancel controls. Tap Share using its current accessibility bounds, count the upload only after that tap, and skip the Send chevron for that submission. For “Introducing Your Public Story,” tap its visible live OK control; if it is absent, do not use a guessed coordinate.

Upload a Snap and Upload a Video keep separate per-account, PC-local daily cap ledgers. If the saved Min/Max range changes during the same day, redraw the cap from the new range without resetting uploads already counted that day.

**Why:** The user reported that changing a completed 1/1 cap to 10/10 still blocked further uploads because the original sampled limit was persisted without its source range.

**How to apply:** Persist the range used for each sampled daily cap. On each enabled cap check, compare current normalized bounds with the saved range; redraw only when the bounds changed or the prior ledger predates range tracking. Preserve the existing day count.

Mass Snap dispatches one tap per live recipient row; a missing accessibility selected marker is diagnostic only and must not abort or trigger a repeat tap. It sends at most 200 recipients per batch, then uses one Android Back and calibrated Send to reopen the list and skip names already handled. Continue until live `(Me)` or `My AI`; cap at 6,000 and never select invite-only contacts.

**Why:** The user specified Snapchat's 200-recipient send limit, the self/My AI end marker, and the 6,000-friend maximum for this tool.

**How to apply:** Treat a successfully dispatched recipient tap as processed even when the fresh hierarchy omits a selected flag. Never tap that recipient again to “verify.” Keep the batch counter and processed-recipient set inside Mass Snap. Verify the reopened Send To list before continuing, and only use the three-Back exit after the live self/My AI marker is confirmed.

Mass Snap takes one photo with Snapchat's live Camera shutter, waits exactly five seconds, then uses only the enabled editor action(s): the calibrated Paperclip for a link and the calibrated Text control for a caption. Do not import gallery media or add another randomized settle delay after the shutter.

**Why:** The user specified a direct camera capture, a five-second pause, and then the configured caption/link control.

**How to apply:** Keep the one shutter tap and fixed wait in Mass Snap. Preserve its existing per-setting Paperclip/Text order and abort safely if the run is cancelled during the wait.

Mass Snap is camera-captured and must never be filtered out by the dispatcher for a missing `directoryPath`. Its first phone action is to confirm the live Camera shutter; tap the shutter node's live center once.

**Why:** Its UI and implementation no longer import media, so the old shared upload-directory gate silently skipped the activated tool before it could run.

**How to apply:** Apply the directory requirement only to Upload a Snap and Upload a Video. Confirm Camera using the live `camera_capture_button` node; do not require Memories to be exposed before tapping the shutter.

On the video Snap editor, Snapchat initially hides the paperclip under the right-side downward chevron. Upload a Video must find and tap that live More node, wait 2.5 seconds for the toolbar transition, and only then use the saved Paperclip point.

**Why:** The link tap missed because it targeted the paperclip position while the toolbar was still collapsed.

**How to apply:** In Upload a Video only, tap the More/down-chevron control first, wait for the toolbar to expand, then tap the paperclip and continue with URL entry.

Do not use screenshot matching or an inferred toolbar position for the Paperclip. The saved per-device calibration is its only tap target, and it is valid only after the More chevron has expanded the toolbar.

**Why:** The user's run log showed the calibrated point was sent without any preceding More-chevron action. The paperclip is hidden until that action, so the saved tap cannot be used first.

**How to apply:** Keep the order explicit in `attachSnapLink`: verify the video editor, tap the live downward More node, wait for that tap to settle, then tap `snapchatClickPaperclip`. Never reorder or skip the chevron step.

The Snapchat URL editor may show a “Show links I’ve recently copied?” clipboard-access dialog. When that exact prompt is present, tap **Not now**, verify it is gone, and only then type the configured URL.

**Why:** The dialog overlays the URL editor and must be cleared before calibrated typing can safely proceed.

**How to apply:** Check the settled URL-editor screen for both the prompt title and its clipboard-access explanation; dismiss only that dialog and fail closed if it remains.

The Snapchat video attachment URL field is blank for this flow. Do not inspect, clear, or verify its contents; focus it and type the configured URL directly. The clipboard-access prompt is separate: if its live “Not now” control appears, tap that control and continue.

**Why:** The user confirmed that no URL is prewritten in this field, and the prior content-clearing check stopped a valid upload.

**How to apply:** Keep URL entry direct. Handle only the actual Snapchat clipboard prompt when it appears; never run existing-text cleanup or readback checks.

Upload a Snap and Upload a Video each stage their own media and proceed after the canonical-path scan and existing short settle. Keep their tool flows separate; the shared Android utility only normalizes the scan path from `/sdcard` to `/storage/emulated/0`.

**Why:** On Moto E30, the Gallery showed the copied image while `content query` failed and added roughly ten times the normal delay, creating a false indexing error.

**How to apply:** Keep the existing post-copy settle and canonical media scan; never make a MediaStore lookup a pass/fail gate. Upload a Snap and Upload a Video may pass `pushFileToDevice`'s diagnostic callback to enable best-effort row verification/repair when scanning misses the media, then let Snapchat's live Camera Roll decide whether to proceed. Keep Snapchat navigation/upload logic isolated between tools.

After typing an Upload a Video or Upload a Snap URL, activate the keyboard’s Search action rather than the generic Enter calibration. Snapchat’s web-preview `Attach to Snap` button may not be exposed in UIAutomator; for Upload a Snap, inspect a fresh screenshot after the page-settle wait, detect the visible blue button, and tap its detected center. Do not tap a fixed screen percentage when the button is absent or ambiguous. After typing a caption, press the saved Enter/tick key and proceed to Send To after a brief settle; do not run repeated UI-tree dumps for a known editor button. For link/caption flows, tap Send To at its known bottom-right position directly, then follow Upload a Snap’s audience selection and send flow.

**Why:** The user confirmed on 2026-12-16 that the saved Enter calibration was wrong for Snapchat’s bottom-right Search action. Typing alone leaves the editor on the URL-entry screen; the Search action loads the link preview. The user's inspect export showed the web-preview content under `opera_viewer` without an accessible Attach button, so repeated node scans cannot find it. A fixed bottom-center tap was missing the visible button on some runs; inspect the live screenshot instead. On Redmi, UI-root bounds began 227 pixels below the screenshot origin, so adding that UI offset to screenshot coordinates sent the tap into Android navigation and returned to Home. Caption text also remains in edit mode until the keyboard’s tick/Enter action is pressed.

**How to apply:** Use the keyboard’s Search action for URL submission and keep Enter for caption commit only. After the page-settle wait, locate Attach to Snap in the screenshot and tap its screenshot pixel center directly; do not add the UI-root left/top offset. After caption Enter, allow the existing brief settle, then tap Send To directly at the confirmed bottom-right position for link/caption flows. Retain accessibility discovery for flows without a link or caption, and keep audience selection identical to Upload a Snap.

For Mass Snap, the live Attach to Snap button can be yellow and can appear above the open keyboard, around the middle of the device screenshot. Detect both blue and yellow button variants in that centered lower-half region; keep the button-shape and unique-candidate checks so ambiguous screens still receive no tap. Do not change Upload a Snap's separate matcher.

**Why:** On January 1, 2027, the user supplied a Mass Snap failure screenshot showing a yellow Attach to Snap button; the existing blue-only scan searched only the screen's bottom quarter and would miss it.

**How to apply:** Keep color and position handling in Mass Snap's own screenshot matcher. Test yellow at the mid-screen position, preserve blue detection, and verify ambiguous candidates remain fail-closed.

Mass Snap supports both URL-keyboard behaviors: use Search/magnifier when available and then Attach to Snap, or fall back to that device's saved Enter point and skip the Attach tap. If Search directly attaches the URL, also skip a duplicate Attach tap.

**Why:** The user reported that one device attaches the URL through its Enter action, while another uses a magnifier/Search action that requires a separate Attach-to-Snap tap.

**How to apply:** Try the live or saved Search action first; only if no Search target is available, use the saved Enter calibration directly and skip Attach. Keep this branching inside Mass Snap and leave sibling Snapchat tools unchanged.

For Mass Snap link-card dragging, keep the existing LinearLayout/image-plus-content matcher as the primary path. Only when it finds no candidate, allow Snapchat's `sticker-component` View under `preview_frame` when it contains exactly two bounded, non-empty text nodes. Collapse nested copies only when they share the same live center; stop if separate candidates remain.

**Why:** The Redmi Inspect dump exposed the attached link card as nested `sticker-component` Views with two TextViews and no ImageView, while other devices may still expose the existing image-plus-content structure.

**How to apply:** Preserve the primary matcher and its ambiguity rejection unchanged. Keep this exact-ID fallback scoped to Mass Snap, use the unique live bounds center, and fail closed on missing text, out-of-preview bounds, or multiple centers.

For Add Friends in All Contacts, identify contact rows beneath “Already on Snapchat” and stop before “Invite to Snapchat.” Learn the horizontal Add center from a live Find Friends Add control; pair it with the current row’s `add_button` placeholder vertical center, and refuse taps unless X is in the row’s right half. Run Skip Added against both visible display name and username, and run Avoid Users Containing against visible row identity text. If a filtered contact is encountered, scroll past without tapping Hide/X. Verify a single Add tap; if it leaves Add visible or opens a profile sheet, do not count or retry, close a profile sheet only through its exact live Done control, then stop.

**Why:** The user confirmed Add taps work but reported row-center Y could open a contact profile, and the first run bypassed filters because All Contacts uses a different row hierarchy and exposes username text outside the normal resource IDs.

**How to apply:** Keep all changes scoped to the All Contacts branch. Use fresh row and placeholder bounds plus the same-session learned Add X; apply every existing skip filter to live display-name and username text. Never use screenshot detection, guessed coordinates, Hide/X, or changes to normal Find Friends actions. Require a verified blank swipe lane when skipping and stop on an unexpected surface.

After a confirmed Attach to Snap tap, do not require the accessibility tree to expose “Send To” before starting caption entry. Snapchat can omit that label while the Snap editor is visibly available. Start caption entry by pressing Snapchat’s top-right T icon, detected from the live UI tree when possible or tapped at its known top-right position when unlabeled. Never use a general canvas tap for this step.

**Why:** Real-device logs showed the URL attached successfully, but the caption routine first stopped at its Send To accessibility check. The user clarified that the caption prompt should open from the top-right T icon, not a general canvas tap.

**How to apply:** For the immediate link-to-caption handoff only, trust the confirmed Attach to Snap transition, skip the pre-tap keyboard check and press the top-right T icon directly, then require the caption keyboard before typing. Do not send Android Back after attaching the link.

After Upload a Snap or Upload a Video attaches a URL, drag the link-card container by that tool's per-slot `linkCardDragPixels` setting. Blank means 500 pixels; accepted values are 1–9999. Use its live Snapchat hierarchy, not title or URL text. Never use fixed device coordinates or Replit mirror coordinates; verify the same container moved before continuing, and do not retry a failed drag.

**Why:** The user runs Snapchat on different devices and wants to tune the drag per account slot; some UI trees also omit the card's title and URL text even while the card remains visible.

**How to apply:** Read the post-attachment UIAutomator hierarchy, identify the card container by its image-plus-content child structure, derive the drag start from that live container, apply the owning tool's configured distance (or 500 when unset), then compare its position after the settle delay. Keep the control scoped to the two URL-attachment settings.

## Snapchat page settling

After each Snapchat tool navigation that opens a different page or viewer, wait a fresh random whole-number delay from 5,000 through 7,500 milliseconds before reading or acting on that page. Log the page name and selected delay.

**Why:** The user said connected phones vary in speed and requested a 5–7.5-second random settle delay for each page transition so slower devices can finish loading.

**How to apply:** Use the shared Snapchat page-settle helper at tool-page transitions such as Add Friends, Chat/Unread, Stories, Discover, Spotlight, Memories/Camera Roll, story viewers, account verification, and Camera restoration between tools. Do not add the delay before every action on a page; it belongs after navigation, not after each friend or swipe gesture unless that gesture opens a new viewer.

When the user explicitly requests a mobile/HST tool change, implement it in the owning tool and settings modules without asking for extra approval merely because those files are outside the usual entry-point files. Keep unrelated browser work out of scope unless the user names it.

**Why:** The user clarified that an explicit tool-change request is authorization to implement it and is separate from an unrelated Google Chrome fix.

**How to apply:** Trace the requested tool through its mobile settings and dispatcher path, change only the needed owning modules, and leave the frozen profile/browser implementation untouched.

---
name: Snapchat Add Friends contact positioning
description: Keep Add Friends on the correct live row structure and safely position its contacts.
---

## Add Friends screen test

Replay examples imported into the frontend are required source assets, not disposable uploads. Keep explicit tracking exceptions when repository-wide upload ignore rules would exclude them.

**Why:** Replit built successfully with local examples while the Windows checkout failed because those imported text files were ignored.

**How to apply:** Check that every build-time example dependency is included in a clean checkout; a successful build with ignored local files does not prove portability.

### Daily Max Follows

Max Follows is an optional Min/Max daily cap per account slot. Draw once for the PC-local date, persist the draw across cycles/restarts, count Add Friends actions, and skip the tool before navigation once reached until the next date. If the saved draw falls outside newly configured bounds, draw again within the new range without resetting that day's count. Include the checkbox and both bounds in Copy Settings. Keep replacement account usernames isolated when a slot is reused.

**Why:** The user requested a daily randomized maximum that stops every later Add Friends run for that account slot until the following day, and later clarified that changing the range to exclude today's draw must override that draw without erasing actions already counted.

**How to apply:** Use persisted action counts, including actions before metrics flush, and seed available same-day statistics. Never redraw per cycle or copy a slot's consumed count/random draw through Copy Settings.

The Settings replay must execute the actual current Add Friends tool, not a separate simulation of its decisions or a helper-only preview. Load or paste an Inspect dump, render a basic Snapchat screen, and run one real tool action plus its post-action handling. Recompile the current source on each run so code changes can be tested immediately.

**Why:** The user wants to test code changes inside Replit against imported device examples instead of waiting for repeated Windows Electron builds.

**How to apply:** Replace only device input/output and storage boundaries; keep the tool entrypoint, filters, taps, reads, measurement, and scrolling code real. Stream the resulting device inputs and screen states automatically. Do not precompute a successful result, force the next contact's position, or require a second preview-only button to apply a completed scroll. Keep replay history isolated from the farm-wide list. Preserve contact names and each row's reported height, and allow another real step or reset.

The replay UI must not expose a user-selected scroll amount or movement scale. Production gestures are calculated from the imported device's live screen dimensions and row positions, then adjusted from observed movement; replay scaling belongs only in regression tests.

**Why:** The user requires per-device, on-the-fly positioning and rejected a replay control that implied scroll travel was a configurable setting.

**How to apply:** Keep the Settings replay focused on importing an Inspect dump and running the current tool. Do not infer real touch response from a static dump; only a live device swipe and fresh UI read can measure that device's movement.

### Preserve real card states in replay

The configured Min/Max delay in seconds applies only between Add attempts, not Skip or Dismiss actions. Keep it distinct from the fixed post-action settle before measuring and scrolling.

**Why:** The user explicitly clarified that the allocated wait time is for Adds only, never skips or dismissals.

**How to apply:** Consume the configured delay inside the completed Add sequence, after its scroll and before considering another contact (unless the requested Add count is complete). Never defer an Add's pending delay until the next eligible Add: intervening dismissals would then appear to trigger that wait. Skip and Dismiss retain only their fixed pre-scroll settle.

After an Add or Skip, keep the existing three-second settle before reading the resulting card and scrolling. After every successful Dismiss, wait at least five seconds before reading the changed row and deciding whether a pixel scroll is needed. Preserve both waits in the visible replay too.

**Why:** The user observed Snapchat sometimes removes a dismissed row and sometimes leaves a feedback row; they require a minimum five-second wait so the tool can inspect the actual result before deciding whether to scroll.

**How to apply:** Put the five-second Dismiss wait between the successful Hide tap and the first fresh post-Dismiss dump or scroll decision. Do not apply it to Skip or Add, and do not replace the configured Add-to-Add delay.

Do not invent a subtitle for a missing `result-reason`. Blank, mutual-friends, recently-joined, contact-book, and wrapped-name cards must retain their own imported heights. Keep the imported visible position; RecyclerView's cached y=0 cards belong off-screen, not ahead of the visible cards. Every recommendation in the test screen needs a Dismiss control.

Dismiss must replace the recommendation with Snapchat's feedback card (including its changed height, feedback choices, and Undo), reflow subsequent cards, and expose that intermediate state before scrolling. Do not model dismissal as deleting the row or merely changing the Add label.

**Why:** The user supplied paired before/after Inspect examples and wants a faithful screen test, not a simplified success animation. Snapchat reuses the same row-container identifier for contacts and dismissal feedback; assuming every row is a named contact falsely reports that scrolling is already complete.

**How to apply:** Distinguish named contacts from feedback when choosing the next target. Test the real Dismiss alignment helper against the feedback state, not the normal Add/Skip helper against a relabeled row. Preserve the feedback row in the scrollable content until it moves above the viewport.

## Position the selected contact before acting

Incoming “Added Me” requests must never be processed by Add Friends. Restrict recommendation candidates to the Find friends section. If Added Me appears above Find friends, reveal the first actual recommendation and move it to the starting position before its first action. If there is no Added Me section above it, act on the first visible recommendation in place. After an action, use the exact next recommendation and measured row movement.

**Why:** The user observed a run Add the first Find friends contact before revealing that section, then fail while positioning the next contact. Snapchat's content travel also changes with swipe speed, so one exact predicted correction can overshoot. The earlier no-startup-swipe rule does not apply when Snapchat shows Added Me above the recommendation list.

**How to apply:** Match Added Me and Find friends headings from live labels, tolerating the adjacent New-count badge and heading resource-ID changes. When both headings are present in that order, move only the first named Find friends row to the starting position with verified safe swipes. Use measured, cautious corrections, confirm the final position, then refresh and confirm the same row and Add control before acting. Reveal once on entry or after reopening from recovery; never repeat section-level reveal between contacts. Keep Accept Friends separate.

For every Add, Skip, or Dismiss decision, first move that exact contact to the first visible contact position. Re-dump the UI and reselect the same contact and its live action control before tapping. After the action, measure that contact's live card and move the next contact to the same first position.

**Why:** A run acted on a card at y=1340 while the first contact started at y=588. The post-action logic then tried to correct a 752px gap, overshot, and reversed direction. Per-card scroll measurement does not fix acting on a lower row.

**How to apply:** Decide the action first; align the matched named row to the first visible row before tapping; refresh and verify the same row/action; then take the post-action measurement and advance one card. If the selected row or its live action cannot be re-identified after positioning, do not tap a different row.

## Avoid Users Containing dismissals

Do not add a recovery/retry tap for a failed Dismiss. Investigate why the first tap failed.

**Why:** The user explicitly rejected retrying as a substitute for finding the original failure.

**How to apply:** Inspect the first dispatched tap and its target; do not add another attempt.

Snapchat suggestion Dismiss must ignore saved calibration even when present; tap the exact matched live Hide control centre for both axes. Do not expose its retired mirror calibration option.

**Why:** The user explicitly requested disconnecting the calibrated tap after a Dismiss failure.

**How to apply:** Keep legacy stored points inert for compatibility; preserve unrelated navigation calibration. Regression replay rejects calibration reads by Add Friends.

Never long-press a suggestion. Tiny vertical swipes can be interpreted as contact holds; treat near-aligned rows as aligned, require meaningful travel and a sufficiently wide verified blank lane for scrolling, and log the dispatched coordinates.

On the normal Find Friends suggestions route, a farm-wide Skip Added match uses its live Hide/X control. All Contacts is different: never Hide or dismiss a contact there; mark it skipped and advance past it with a verified forward swipe. After Add/Skip/Dismiss, prefer a measured swipe corridor above the exact next contact row when the side gutters are absent. Derive the start from that row's live top and require a clear accessibility-tree lane for the full gesture; never center the swipe over a contact card or fall back to a zero-width edge.

When Add Friends' “Avoid Users Containing” filter matches a normal Find Friends suggestion, tap the `friend-cell-dismiss` Hide control inside that exact friend row. In All Contacts, the same filter is a Skip: never tap Hide or dismiss; after processing the row, advance past it with a verified forward swipe. Before any Add, Skip, or Dismiss, align that exact contact to the first visible row, then refresh and reselect it. After Add or Skip, use a fresh UI dump to measure live row positions, swipe forward to advance, and verify the next contact. Dismiss remains specific to the normal suggestion route: Snapchat can replace that row with a feedback notice, so save its top before tapping Hide and align the first remaining contact to that position.

**Why:** The user clarified the supplied UI trees are structural examples, not evidence from a run. The real failure is insufficient content travel: Android can move the list fewer pixels than the finger swipe. Per-contact measurement must be followed by checking actual row movement and scaling any correction to that movement, not treating extra wait time as the fix.

**How to apply:** Decide Add, Skip, or Dismiss before scrolling. Position the selected contact at the first visible row, refresh, and verify its live action control before tapping. Find Hide by `friend-cell-dismiss` only on the normal Find Friends route. Before Add or Skip, save the exact next contact's name and target top. On Find Friends, if Snapchat already reflows the next contact to that target, no extra swipe is needed. On All Contacts, advance past each processed/skipped contact with a forward swipe even if the next contact is already visible; keep the next row below the live pinned heading and verify that exact name after movement. Do not use the action-row container height as the distance to the next contact. After normal-route Dismiss, save the dismissed row's top and align the first remaining named contact to it. Prefer a measured, unobstructed corridor immediately above the exact next row; use a live side gutter only as a fallback, and never swipe through a card or use a zero-width edge fallback. Before-action alignment must also try a verified live header corridor when the target row has no safe side gutter. If no safe lane can position the exact next contact, keep that contact as pending progress and stop the current split session without marking or selecting another row.

### Friends On Snapchat is a normal Add Friends section

The Add Friends screen may show a `Friends On Snapchat` section whose live rows use `scu-friend-cell`; each row can contain a `result-title` and a `scu_search_action_button` labelled `Add`. The adjacent `All contacts` button is a route control, not evidence that the All Contacts list is open.

**Why:** A 2026-12-11 run opened this screen and saw five live Add labels but matched zero rows because the parser expected a different row resource ID.

**How to apply:** Prefer actual `Find friends` recommendation rows when that section contains them. Otherwise, read `scu-friend-cell` rows only between the live `Friends On Snapchat` heading and the next section heading; map each Add control to the row by its live bounds. Do not treat this section as the retired All Contacts route.

### Forward-only contact settling

When scrolling All Contacts, use the live `scrollable=true` RecyclerView and a verified blank header strip above the first contact row. Do not start or end a scroll gesture over any contact row. Derive the horizontal strip from live clickable/content bounds and keep it clear of Search and section text.

**Why:** A real run still opened Michael's profile after a logged swipe that began inside his row. A dispatched swipe is not proof the list moved; a gesture over a contact can become a profile tap.

**How to apply:** Read the scrollable list bounds from the fresh UI tree. Start just above the first contact row, choose a clear horizontal corridor across the entire gesture path, and ensure the end remains inside the list and outside system-safe areas. If no clear corridor or sufficient vertical travel exists, stop without a row-level fallback. After one swipe, re-dump and verify the exact next contact at its saved target before continuing. Keep the normal Find Friends route unchanged.

For normal Find Friends header swipes, leave a meaningful gap above the contact row; a 4px gap can still register as a row touch and open that contact's options sheet. Keep swipe durations bounded and do not learn pace from a previous requested duration, since that can reinforce a slow drag until Android treats it like a row hold. If the exact sheet appears after a swipe, press Android Back once, verify the sheet closed, and continue only when the expected next contact is still present in the live list. Never continue scrolling against the overlay or repeat the failed swipe.

**Why:** A real Add Friends run showed 188px/868ms and 585px/2700ms gestures; the 4px header swipe opened a contact options sheet, and the fallback kept positioning rows behind that overlay.

**How to apply:** Use a fresh hierarchy after Back and require both the Find Friends heading and exact expected contact before returning control to row selection.

The saved previous contact top is relative to the visible Find Friends header, not an immutable screen coordinate. Track the live heading's movement across post-action reads and correction swipes; shift the next-contact target by the same amount. Ignore off-screen cached section headings.

**Why:** A live run reported Jake aligned at Daniel's former top while the header had moved up and Daniel remained partly visible. Matching a stale target was not proof of correct placement.

**How to apply:** Capture the heading alongside the pre-action target, refresh both after each gesture, and test header movement independently from contact movement. Replay headings should pin once their simulated entry transition finishes, not scroll indefinitely with the cards.

Dismiss must use the exact next contact captured before the tap, with the same header-aware positioning as Add/Skip, never a generic first-named-row lookup.

**Why:** A second-device run accepted the dismissed contact itself as already aligned while its feedback card remained visible. Display names in a post-Dismiss snapshot cannot alone establish that a row is an unprocessed contact.

**How to apply:** Preserve the next identity before Hide, resolve only that identity afterward, and stop if unavailable. Cover retained titles on feedback cards and moving headers in regression tests. The user confirmed the preceding implementation worked on the first test device; preserve that behavior while covering the second-device state.

After moving past incoming “Added Me” requests, the first Find friends contact belongs at the top contact position. After each Add or Skip, the exact next contact must move to that same position; after Dismiss, align the first remaining contact to the dismissed row's saved top. All list movement must advance forward; never swipe backward to correct an overshoot. Calibrate finger travel from observed row movement and preserve its duration-per-pixel when applying the ratio to another distance. If the expected contact is missing, above target, or overshoots, do not select a later visible row or continue the tool on an unverified contact.

**Why:** A real v1.2.684 run sent a 184px/300ms post-Add swipe after calibrating at about 2.8ms per pixel; it moved past Stitch. A v1.2.685 run then repeated section-level positioning after an Add, using the already-processed first row and a moved heading as its anchor; the second scroll passed the actual next contacts. Snapchat can reflow the list after Add, and row-container height is not necessarily the pitch to the next contact.

**How to apply:** Reveal the Find friends section once on entry (and only again after reopening it from a recovery path). After Add/Skip, capture the next contact's name and selected row's top before action. On normal Find Friends, skip scrolling if Snapchat reflows that contact to the saved top. In All Contacts, swipe forward past the processed/skipped row and verify the exact next contact, even if visible; keep it below the live heading. Do not rerun section-level reveal between contacts: the prior processed row may remain visible in a pending state and the incoming-section heading may have moved. Once the requested Add count is reached, finish the settle and stop without reading, scrolling, or positioning another contact. If the expected name is absent or movement cannot be verified, stop before another contact action. Add Friends uses direct ADB `input swipe` with legacy coordinate jitter disabled; it does not apply Snapchat's Swipe Personality, though native Android/Snapchat scroll physics still depend on gesture timing.

Open Add Friends from Camera by locating the live `neon_add_friend_button_container` or the accessible “Add friends” label and its clickable parent. A banner obstruction must be a top overlay identified by Snapchat's incoming-event copy (such as “is typing” or “sent you a Snap”), a banner/toast/notification resource or class, or Android System UI. Its bounds must cover the icon's tap point. Never infer a banner from generic clickability, text, or overlap geometry alone: a normal “Flip Camera” accessibility group can span across the Add icon. If a real banner overlaps the icon's tap point, wait five seconds and recheck up to ten times. Tap immediately after a clear check; if still covered at check ten, skip only Add Friends rather than aborting the cycle. Do not use deep links, internal activity launches, fixed coordinates, or a fixed device serial. On the Find Friends list, use the current UI dump's matched row and tap its live Add button directly; do not traverse keyboard Tab focus between friends. The user's Tab exploration applied only to the Camera-screen icon. For each Add Friends target, decide Add, Skip, or Dismiss first; after Add/Skip, carry forward the exact next row's name and target top captured before the action, then use live row-top delta and calibrated swipe duration. Never substitute the `scu_search_friend_cell` container height for the gap to the next contact. If Snapchat already reflows the next contact into the target, do not swipe on normal Find Friends only; All Contacts must still swipe past a processed/skipped row and verify the next name. Keep the All Contacts target below its pinned “Already on Snapchat” heading and never Hide/dismiss there. After Dismiss on the normal route, save the dismissed row's top before tapping Hide and align the first remaining named contact to that saved position. Exclude Add buttons below 85% of screen height, and keep scroll endpoints above 82%, so the next tap stays clear of Android's bottom navigation. Count a matched Find Friends row's Add action without requiring Snapchat to replace the label or show a confirmation. Accept Friends independently measures Added Me row movement in its own helper; when Snapchat still shows Accept, skip that row and continue with other requests. If an incoming banner redirects the flow to a chat/composer, back out without typing, restore Add Friends, and retry that same row; after repeated interruptions, skip only that row and continue the cycle.

**Why:** The Inspect dump showed that All Contacts is a scrollable RecyclerView, while the latest real screenshot showed a contact profile sheet after a swipe sent from inside that contact's row. A successful input dispatch does not prove a successful scroll. Separately, incoming-Snap banners are identified by Snapchat notification content or a live banner element—not by generic clickability or overlap geometry.

**How to apply:** Resolve the live icon from its resource ID or “Add friends” accessibility label, including its clickable parent. For banners, require incoming-event text or a banner/notification identifier on a top overlay covering the tap point; generic camera groups never qualify. Do not add another device query between a clear result and the tap. For every friend row, identify the name, live bounds, and Add button from one fresh dump; decide the action, align that contact, then refresh and re-identify the same contact before tapping. Before Add/Skip, save the immediate next contact's name and the selected row's top. On normal Find Friends, skip scrolling if Snapchat already moved that contact to target. On All Contacts, never Hide/Dismiss; use the live scrollable RecyclerView's clear header strip above the first row, never a contact row, and verify the exact next name at its target after one swipe. If no safe strip or enough vertical travel exists, stop without a fallback gesture. After normal-route Dismiss, align the first remaining named contact to the dismissed row's saved top. Keep Add Friends and Accept Friends separate, preserve attempted-row history, and stop if a profile sheet appears after a swipe. Never treat a dispatched gesture as proof that scrolling succeeded.

### All Contacts advances without Hide

In the From All Contacts route, Skip Added and Avoid Users Containing are skip decisions, never Hide or Dismiss actions. Calculate the swipe from the live next-row top to the previous contact's saved top, then measure actual row movement and apply the same bounded corrections used by Find Friends. Do not guess, bypass movement just because the next row is visible, or treat a positioning mismatch as proof that the contact was removed. A skipped/added contact may remain visible. Count one dispatched Add even if the row still shows Add, with no repeat tap. Keep contact taps tied to fresh live rows. This is specific to All Contacts; the unchecked Find Friends route keeps its own existing Hide and positioning behavior.

**Why:** The user explicitly clarified on 2026-12-06 that All Contacts must move down by swiping past each processed/skipped user, with no dismissal action.

**How to apply:** Detect the live All Contacts page and its `scrollable=true` RecyclerView. Place the upward gesture in a live, unobstructed horizontal strip above all contact rows, using fresh bounds and the measured next-row delta; never swipe down a contact row or fall back to a row-side gutter. Re-read the exact next row after the swipe and stop if the target cannot be verified. All Contacts may expose an `add_button` node whose bounds are on the avatar/name side; never use that node's X or Y as the tap point. Measure the Add button width and right inset inside a live Find Friends row, apply those measurements to the current All Contacts row's right edge and vertical center, then scale that point from the live UI-tree root bounds into the device's reported screen dimensions before dispatching input. If the coordinate spaces cannot be matched, refuse the tap. If a row is not identified in one snapshot, do not label it removed. Count a single dispatched Add even when its row remains unchanged. Preserve the normal Find Friends route when All Contacts is not selected.

### All Contacts route retired

Add Friends now uses only the normal Find Friends suggestions route. Do not restore a From All Contacts toggle, navigation branch, row parser, tap fallback, or Copy Settings option.

**Why:** The user explicitly retired this option after repeated unsuccessful attempts and judged it unusable.

**How to apply:** Keep the All Contacts-specific guidance above as historical context only; it no longer authorizes behavior. Preserve the normal Find Friends Add, Skip, Dismiss, and scroll handling.

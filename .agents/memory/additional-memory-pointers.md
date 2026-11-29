---
name: Additional focused project pointers
description: Index for less frequently used mobile, UI, and tooling notes.
---

Less frequently used project notes:

- [Edit tool regex safety](edit-tool-regex-corruption.md) — avoid regex backslash corruption in templates; use xml.includes() instead of new RegExp()
- [Floating-windows recents close gesture](floating-windows-recents-close.md) — left-drag from thumbnail center; repeat on the leftmost card and verify live card count
- [GitHub PAT push fallback](github-pat-push-fallback.md) — project GITHUB_TOKEN secrets work with GIT_ASKPASS HTTPS pushes, but not the gitPush source-control helper
- [Chrome manual search sequencing](chrome-manual-search-sequencing.md) — run optional Google history searches after normal Chrome feed work and target live EditText nodes, not toolbar coordinates
- [Phone filter camera runtime](phone-filter-camera-chrome-launch.md) — use the native CameraX APK; browser camera pages are not an acceptable phone-filter runtime
- [Native filter camera build environment](native-filter-camera-build.md) — Gradle APK validation needs an Android SDK; API/web builds remain independently verifiable
- [Google manual search variety](google-manual-search-variety.md) — manual Chrome searches should be mostly natural multi-word queries, with isolated one-word terms limited to an occasional 5% path
- [Images workspace local processing](images-workspace-local-processing.md) — reuse Make a Post processing and export copies; Electron should process native-selected paths locally
- [Dashboard cycle summary icons](dashboard-cycle-summary-icons.md) — use Statistics action icons in cycle activity details, but keep eye-based metrics text-only
- [DM share sheet blind-tap risk](dm-share-sheet-blind-tap.md) — confirm a modal sheet before coordinate-tapping; absence of a side effect does not prove it opened
- [Share-sheet label-scan exclusions](share-sheet-label-scan-exclusions.md) — exclude feed hashtags and counts so underlying nodes cannot pass as recipients
- [Reel share-sheet resource-id alias](share-sheet-resource-id-alias.md) — require ancestor Chat evidence; the avatar ID is reused by WhatsApp/Share shortcuts
- [Share-sheet confirm and scan timing](share-sheet-dump-timing.md) — combine confirmation and recipient scan so the sheet stays open
- [Your Story vs DM contact resource ID](share-sheet-your-story-rid.md) — filter the parent description because story and DM avatars share an ID
- [Windows installer CI assertions](windows-installer-ci-assertions.md) — keep text-based workflow checks aligned with the current UI, especially after copy changes
- [Uploaded attachment auto-commit](uploaded-attachment-auto-commit.md) — an uploaded asset may be committed automatically during a later push even when it was not manually staged
- [GitHub API commits and LFS objects](github-api-lfs-pointers.md) — Git-data API pointer blobs do not upload LFS payloads; Windows smudge then fails with a 404
- [Windows LFS pointer line endings](windows-lfs-pointer-line-endings.md) — GitHub-written CRLF LFS pointers make Windows checkouts appear dirty; normalize pointers to LF before installer builds
- [Phone Farm local wallpapers](phone-farm-local-wallpapers.md) — native Electron/browser picker stores a resized image data URL in shared slot customizations

Grouped note sets (moved out of the main memory index):

Mobile mirror:

- [Mobile mirror video stream](mobile-mirror-video-stream.md) — phone mirror uses WebCodecs H.264 decode (client side); PNG polling is fallback-only; AU cuts need first_mb_in_slice==0
- [Mirror wake and stale status](mirror-wake-and-stale-status.md) — keep the 10-second Farm-page wake as one initial retry; never periodically wake during automation, and tolerate longer decoder gaps
- [Farm mirror-live cleanup](farm-mirror-live-cleanup.md) — clear the server thumbnail flag when the detail mirror unmounts, or Farm SVG stays black polling stale screencaps
- [Mirror video letterbox tap scaling](mobile-mirror-video-letterbox-tap-scale.md) — map taps through the actual content rectangle to avoid edge drift

Keyboard calibration:

- [Keyboard calibration layer navigation](keyboard-calibration-layer-navigation.md) — calibrated typing must switch through ABC, ?123, and extended symbols in order; emoji opener is terminal
- [Keyboard named-key bind execution](keyboard-named-key-bind-execution.md) — named controls need an explicit per-device calibration lookup; character typing alone does not press Emoji/Emoticon binds
- [Keyboard calibration UX](keyboard-calibration-ux.md) — warm caches on open, save edits per key, and merge wizard results into the existing map
- [Fixed navigation calibration](mobile-navigation-calibration.md) — fixed Instagram controls use a serial+screen-size map separate from keyboard calibration; missing/stale points fail closed

Follow flow:

- [Follow search field lookup](follow-search-field-lookup.md) — live top search resource nodes first with retries; visual matching is fallback only
- [Follow search readiness handoff](follow-search-readiness-handoff.md) — stop Spread backups and later tool taps when Search focus/clear is unconfirmed
- [Follow search miss execution gate](follow-search-miss-execution-gate.md) — after five exact result misses, disable Follow for the current slot execution; filter rejections do not count
- [Follow exact-target gate](follow-exact-target-gate.md) — match exact username labels even if their text node is disabled; verify profile navigation before follow
- [Follow one-back navigation](follow-one-back-navigation.md) — after profile follow, one Back returns to search results; a second Back exits Explore to Home
- [Follow Back surface validation](follow-back-surface-validation.md) — a visible search field can remain over a profile; validate the profile surface before sending search key events

TrustScore extras:

- [TrustScore persistence and loading](trustscore-persistence-and-loading.md) — migrate legacy numeric timer keys and never block account-slot rendering on profile hydration
- [TrustScore navigation save](trustscore-duration-navigation-save.md) — debounced TrustScore settings must flush pending writes when the editor unmounts
- [Trust Score render cache](trust-score-render-cache.md) — deduplicate slot assignment loads and cache trust-level definitions across badge instances
- [TrustScore expiry promotion](trustscore-expiry-promotion.md) — publish the committed next score directly; never double-write the assignment at timer expiry
- [TrustScore assignment autosave isolation](trustscore-assignment-autosave.md) — assigned TrustScore templates alone control tool switches; ignore legacy slot overrides and stale autosaves

Debug screenshot evidence:

- [Debug screenshot throttle](debug-screenshot-timestamp-dedupe.md) — cap screenshots at one per 2 seconds per device, never queue a backlog, and retain cycle-boundary frames
- [Debug screenshot text](debug-screenshot-text.md) — wrap complete buffered log lines in server composites instead of clipping them to one row
- [Debug screenshot slot folders](debug-screenshot-slot-folders.md) — name evidence folders by persisted Phone Farm slot plus model, never USB serial order
- [Debug screenshot capture timing](debug-screenshot-capture-timing.md) — filename time orders the phone frame; embedded log labels can be stale behind the per-device capture queue

Snapchat tools:

- [Snapchat reply history identity](snapchat-reply-history-identity.md) — keep one timestamped conversation per contact/device/slot; exclude scan noise and preserve slot-scoped clearing
- [Snapchat Luna reply typing](snapchat-luna-reply-typing.md) — decode emoji entities and strip an exact contact-name prefix before sending live chat text to Luna
- [Snapchat Upload Video tap calibration](snapchat-video-link-accessibility.md) — expand More before the calibrated Paperclip, then use a separate per-device calibrated Text tap
- [Snapchat View Snaps navigation](snapchat-view-snaps-exit.md) — exact right-edge midpoint tap advances; send one Android Back at completion
- [Snapchat idle recovery ordering](snapchat-idle-recovery-ordering.md) — reopen Snapchat from cycle finalization after the stalled tool unwinds, before releasing the device lease
- [Snapchat notification permission prompt](snapchat-notification-permission.md) — tap the visible Don't allow before account/banner navigation; do not add a dedicated post-tap dismissal check
- [Snapchat Add Friends screen test](snapchat-add-friends-confirmation.md) — import Inspect dumps into a phone preview that runs the real row-positioning and scroll helpers
- [Snapchat incoming-call dismissal](snapchat-incoming-call-dismissal.md) — piggyback detection on existing UI reads; tap only the live Not Now control
- [Snapchat module isolation](snapchat-tool-isolation.md) — keep tools isolated and recheck their live toggle during loops; Upload a Snap crops before Send To
- [Snapchat unread label precedence](snapchat-my-ai-exclusion.md) — a recognized unread-chat label takes precedence over the former My AI name-based exclusion
- [Snapchat tools from an open chat](snapchat-tools-open-chat.md) — dismiss the keyboard, exit the verified chat, then confirm Camera before Add/Accept Friends
- [Snapchat ad-experience popup](snapchat-ad-experience-popup.md) — check only when Reply to Unread Chats cannot find/open chats, then choose Smaller In-Feed Ads and retry once

Google Chrome tooling:

- [Google Chrome browser click parity](google-chrome-single-click.md) — find Message by blue color only, then use one native click
- [Google Chrome Send DMs status display](google-chrome-send-dms-status.md) — keep completion summaries and progress narration out of the toolbar and activity log
- [Standalone Chrome resource profile](google-chrome-resource-profile.md) — keep mass-account renderer, heap, and cache limits off the single-user Google Chrome browser
- [Google Chrome DM list continuation](google-chrome-dm-resume.md) — persist processed profiles and scroll passes; existing chats skip directly back to the list without a Close evaluation
- [Facebook chat-history detection](google-chrome-new-thread-ocr.md) — use chat DOM first; packaged Windows Electron may lack Tesseract, so OCR must never block normal typing or send confirmation

# Aura Farming

This is an Instagram automation tool using real mobile phone devices connected via USB on Windows Electron — **not Replit's Linux environment**. Replit is used for code changes only. The built app runs entirely on the user's Windows PC, using UiAutomator2 for phone input and ADB for device transport and management.

**Agent communication preference:** Reply in simple, concise sentences by default. Do not overwhelm the user with advanced explanations or long technical detail. The user will ask when they want a deeper explanation.

**This tool cannot rely on coordinate pin-pointing for clicking and tapping anywhere. Instagram's UI constantly changes — layout shifts based on post type, account settings, and app version. All detection must rely on visual/accessibility elements (accessibility tree labels, `content-desc`, `resource-id`, `text` attributes) read live from the device at the time of action. Hardcoded pixel percentages or fixed coordinates are forbidden.**

---

## Run & Operate (Replit only — for code editing)

```
pnpm --filter @workspace/api-server run dev     # API server (port 8082)
pnpm --filter @workspace/dannys-bot run dev     # Frontend (Vite dev server)
pnpm run typecheck                               # Full typecheck across all packages
pnpm run build                                  # Server + client build
```

Workflows are managed as Replit artifacts (`artifacts/api-server: API Server`, `artifacts/dannys-bot: web`). Restart those exact workflows — do not create duplicate hand-configured ones.

---

## Stack

- pnpm workspaces, Node.js 20, TypeScript 5.9
- API: Express 5
- DB: SQLite + better-sqlite3 + Drizzle ORM (`database.db` at workspace root)
- Frontend: React + Vite + Tailwind CSS + shadcn/ui + Wouter
- Validation: Zod (`zod/v4`)
- Build: esbuild (ESM `.mjs` bundle)
- Electron: desktop app wrapper in `artifacts/electron/`
- Android automation: UiAutomator2 for normal taps, swipes, key events, and text; a confirmed-off manual mirror tap may use one direct ADB power wake; ADB otherwise handles transport, setup, discovery, and device management

---

## Where things live

- `artifacts/dannys-bot/` — React frontend (Vite, Wouter, shadcn/ui)
- `artifacts/api-server/src/` — Express API server
- `artifacts/api-server/src/mobile/androidManager.ts` — Android automation logic (UiAutomator2 input, ADB transport, UI detection, scrolling, action-bar scanning)
- `artifacts/api-server/src/routes/mobile.ts` — Mobile API routes + automation cycle/feed loop
- `artifacts/api-server/src/storage.ts` — DB access layer
- `artifacts/electron/` — Electron desktop app wrapper
- `lib/db/src/` — Drizzle schema + SQLite DB client
- `database.db` — SQLite database (workspace root)

## Editing boundary — Mobile Human Session Tool only

**The default target for Human Session Tool changes is the mobile/Android
implementation.** Unless the user explicitly names the profile/browser version,
edit only this live path:

```text
artifacts/dannys-bot/src/pages/MobilePage.tsx
artifacts/api-server/src/routes/mobile.ts
artifacts/api-server/src/mobile/androidManager.ts
```

The profile/browser Human Session Tool is a **frozen legacy implementation**.
Do not edit, refactor, rename, migrate, or sync these files during mobile work:

```text
artifacts/dannys-bot/src/components/tools/HumanSessionPanel.tsx
artifacts/dannys-bot/src/pages/ProfileDetailsPage.tsx
artifacts/api-server/src/instagram/automationEngine.ts
```

The duplicate tree below is also legacy and is not the live API-server build
entrypoint:

```text
artifacts/api-server/src/src/instagram/automationEngine.ts
artifacts/api-server/src/src/routes/instagram.ts
```

Before editing, trace the request from `MobilePage.tsx` through
`POST /api/mobile/devices/:serial/automation-cycle`. If the proposed change
instead leads to `HumanSessionPanel.tsx`, `/api/profiles/:id/tools`, or
`instagram/automationEngine.ts`, stop: that is the frozen profile/browser
implementation. Edit that path only when the user explicitly names it.

---

## Phone display settings — PERMANENTLY BANNED

**Never call `adb shell wm size reset`, `adb shell wm size WxH`, `adb shell wm density reset`, or any other command that changes the phone's display settings.**

The code handles all coordinate differences in software — `rescaleForDevice()` reads `wm size` (preferring Override size when present) and maps capture-frame coordinates to device coordinates. No display-setting change is ever needed. This ban is non-negotiable and must never be reversed.

---

## Snapchat tool isolation

- Keep Snapchat notification-permission detection and dismissal in
  `artifacts/api-server/src/mobile/hst/snapchat/navigation/dismissSnapchatNotificationPermission.ts`.
  Do not change it as collateral while editing another Snapchat tool. Change
  this behavior only for a direct notification-permission request or a verified
  regression, and run `test:snapchat-startup-popup`.
- Keep View Discover's behavior in
  `artifacts/api-server/src/mobile/hst/snapchat/tools/viewDiscover.ts`.
  Do not change it as collateral while editing another tool. Changes to shared
  helpers that Discover uses must preserve and run `test:snapchat-view-discover`.
- Keep exactly one Snapchat slot-account verification in the runner's scheduled
  cycle: append it after activated tools when Shuffle is off, and include it in
  the shuffled entries when Shuffle is on. On a non-aborted cycle, ordinary tool
  failures or a tool-level stop must not skip that scheduled check. After a
  matching account or successful switch, continue remaining tools. Do not
  restore it as a pre-dispatch gate.

---

## Mobile automation rules (non-negotiable)

### Manual mirror wake exception

When an operator taps the mirror and a fresh `isScreenOn` read confirms the
phone is off, send one direct USB power key and consume that tap without
forwarding its coordinates. All normal taps, double-taps, swipes, long-presses,
and text still go through UiAutomator2; never use ADB for coordinate-based input.

### Retries are forbidden

**Never add a retry loop or a second-attempt tap to any automation action.** If something fails — a sheet doesn't open, a button isn't found, a tap doesn't register — the action is skipped and the cycle moves on. A retry masks the real failure, burns time in the middle of a timed sequence (story slides, share-sheet auto-dismiss), and has caused multiple bugs. If a detection function returns null or an action produces no result: log it, move on, do not tap again.

This applies everywhere: share-to-DM, recipient selection, Send button, icon taps, sheet confirmation, follow taps — all of it. No exceptions.

### Use the UIAutomator dump to find and fix any element or coordinate

When automation clicks the wrong thing, misses a button, or picks the wrong element, the UIAutomator dump is the single source of truth for fixing it. Every real fix has come from reading the dump — never from guessing.

**What the dump gives you:**
- The exact `resource-id` of every element on screen (e.g. `direct_send_button_multi_select`) — use this for the most reliable lookup; it never changes between IG versions the way labels do.
- The `content-desc` on the element or its parent ViewGroup — this is how selection state is broadcast (e.g. `"sabrinacarpenter Verified Chat selected"` vs `"not selected"`), and how buttons label themselves (e.g. `content-desc="Send"`).
- The `text` attribute — what the element visibly shows.
- The exact `bounds="[x1,y1][x2,y2]"` — the pixel-precise bounding box. Centre = `((x1+x2)/2, (y1+y2)/2)`. Use these real numbers for any coordinate fallback, never a percentage guessed from memory. Example: `direct_send_button_multi_select` at `[44,2147][1036,2226]` gives centre=(540,2187) = 98.2% of a 2226px screen — the old 94% guess landed in the text box above it and never pressed Send.
- Parent–child relationships — a clickable Button child may carry no label itself; look back up the XML to the parent ViewGroup for its `content-desc` (e.g. recipient selection state lives on the `direct_share_sheet_grid_view_pog` parent, not on the `grid_view_pog_avatar_view` Button child).

**How to use it when something breaks:**
1. Get a dump from the device at the exact moment of failure (the user can run the Inspect tool or the bot can log its own `_uiDump` output). A screenshot at the same moment helps cross-reference which node is which visually.
2. Find the element you care about in the dump by searching for a keyword from its visible label, its known resource-id fragment, or its rough screen position.
3. Read its `bounds` for the real centre coordinates; read its `content-desc`/`text`/`resource-id` for the correct lookup key.
4. Update the code to match what the dump shows — correct the resource-id, the attribute being read, or the fallback coordinate. Do not guess; the dump tells you exactly.

### Mirror tap rescaling — pinpoint-clicking fix

Android's screen-capture buffer (e.g. 720×1280) often has a different aspect ratio than the real display (e.g. 1080×2460) and pads the real content with black bars inside the buffer. Taps from the mirror panel were previously scaled against the full buffer including the black padding, which caused accurate centre taps but drifted noticeably toward edges. The fix scales through the actual content sub-rect inside the buffer so every tap lands correctly regardless of where on screen it is. This is implemented in `rescaleForDevice()` in `artifacts/api-server/src/routes/mobile.ts`. **Do not alter this logic.**

### Feed action-bar icons with no content-desc/resource-id — structural fallback

Some device/IG builds strip both `content-desc` and `resource-id` from every action-bar node, so label matching (the rule above) has nothing to match against and Comment/Repost/Send would stay unfound. The fix, confirmed working live: identify each icon by its structural signature instead of a label — a content-desc-less, text-less `ViewGroup` — and only trust the match when exactly 3 such candidates are found in the row (same elimination-based safety as label matching; anything else is left `null`, never guessed). Implemented in `findFeedActionIcons()` in `artifacts/api-server/src/mobile/androidManager.ts`. This only activates when label matching finds nothing — it never overrides a real content-desc match.

---

## CI / GitHub Actions

### GitHub Actions workflow policy

**Do not create, add, regenerate, or modify GitHub Actions workflow files as part of a GitHub push.** GitHub pushes must contain application and documentation changes only unless the user explicitly requests a workflow change. Never add a new workflow to make a push trigger a build, release, installer, or other automation.

### How the build pipeline works

The repository's existing `.github/workflows/build-windows-installer.yml` is the only canonical workflow. Do not create replacement workflows or edit the workflow configuration merely because a push needs to trigger a build. The other workflow files (`build.yml`, `build-windows.yml`, `windows-installer.yml`, and `release.yml`) are deprecated inert stubs. When the existing canonical workflow runs on `main`, it runs two jobs:

1. **`build-web`** (ubuntu-latest) — installs workspace deps with `pnpm install --no-frozen-lockfile --ignore-scripts`, builds the API server and React frontend, uploads them as intermediate Actions artifacts called `api-server-dist` and `dannys-bot-dist`. These are NOT the installer.
2. **`build-installer`** (windows-latest) — downloads the dist artifacts, installs Electron deps with `npm install --ignore-scripts`, runs `build.mjs` to bundle the app, then runs `electron-builder --win --publish never` to produce the Windows installer. Uploads the installer as an Actions artifact called `Aura-Farming-Windows-Installer`. On tagged releases (`v*`) also publishes to GitHub Releases.

### How the user gets the installer

1. Go to `github.com/dannyshaw88/dannys-bot/actions`
2. Click the latest successful run
3. Scroll to the Artifacts section at the bottom
4. Download **`Aura-Farming-Windows-Installer`** (88MB) — this is the real installer

**Do NOT tell the user to go to the Releases tab.** They always use the Actions tab. The `web-builds` artifact (4MB) in the same run is just an intermediate build output — not the installer.

### Small Windows hot patches

For changes confined to the API server that add no dependencies, native binaries, schema changes, or installer behavior, do not require a Windows installer or Git push just to test the change. Build the API bundle and provide a hot-patch archive containing only the replacement `index.mjs` for `<Aura Farming install folder>\resources\app\dist\server\index.mjs`; give any backup/replace/restart steps in chat, not as a README inside the archive. The packaged app uses `asar:false`, and its `start.mjs` imports this API bundle. The user must fully exit Aura Farming before replacing it. Use the full installer when a change needs Electron main/preload code, frontend assets, dependencies/native binaries, database migration, or installer configuration. For other small changes, first check whether their generated output can be safely replaced as a self-contained file or folder; do not assume source files can be copied directly into the installed app.

### If the user says "the download is only 4MB"

They are downloading `web-builds` instead of `Aura-Farming-Windows-Installer`. Both appear in the Actions artifacts list. Point them to the correct one.

### If the Aura-Farming-Windows-Installer artifact is missing from the Actions tab

The upload step at the end of `package-windows` in `build.yml` is missing or broken. It should look like:

```yaml
- name: Upload installer to Actions artifacts
  uses: actions/upload-artifact@v4
  with:
    name: Aura-Farming-Windows-Installer
    path: artifacts/electron/release/*.exe
    if-no-files-found: error
```

### Auto-updater

The installed app uses `electron-updater` with `setFeedURL` pointing to the private GitHub repo. Requires a GitHub token (`UPDATER_TOKEN` secret) baked in at build time via `DANNY_BOT_UPDATER_TOKEN` env var → `build.mjs` esbuild define → `__UPDATER_TOKEN__` in `main.ts`. Without this token the updater gets 404 on private repo release assets. The `package-windows` job also sets `GH_TOKEN: ${{ secrets.UPDATER_TOKEN }}` so `electron-builder --publish always` can create/update GitHub Releases.

### Key secrets required

- `UPDATER_TOKEN` — GitHub personal access token with `repo` scope. Used for publishing releases and auto-update auth.

### pnpm install quirks in CI

- Ubuntu CI: `pnpm install --no-frozen-lockfile --ignore-scripts`
- Windows CI: plain `npm install` inside `artifacts/electron/`
- Vite frontend build requires `REPL_ID: ci` env var to output to `artifacts/dannys-bot/dist/public`

### Never push without being told to

**NEVER push to GitHub unless the user explicitly instructs it.** Make all code changes locally first. Only push when the user says to push / ship / release.

### Version bumping — required on every push

Every push to GitHub must include a version bump in both `package.json` (root) and `artifacts/electron/package.json`. Increment the patch number (third digit) by 1. The version string is what `electron-builder` bakes into the installer and what the auto-updater compares against.

### CHANGELOG — required on every push

Every push must include a new entry at the top of `CHANGELOG.md` describing what changed in plain English from the user's perspective.

### Make a Post log interpretation

The server debug export records UiAutomator2 input and execution timing, but not the cycle notebook's `tLog` payload. When investigating a suspected failed post, distinguish:

- Two complete Share sequences in one cycle may simply be the configured `postCount` loop, not a retry.
- The dispatcher’s 5-second `upload confirmed` dwell runs only after `runMakePostStep()` returns `{ posted: true }`; a final Share followed by that dwell is API-level submission evidence.
- This does not prove the post is visible on the Instagram profile. Use the per-slot cycle notebook for the operation’s success/failure lines and profile verification for publication visibility.
- Normal feed Make a Post currently uses its 1.2-second scanner settle; the shared MediaStore audit is used by the Story/Profile Picture paths, not the regular feed-post path.
- A real-device capture showed the first calibrated Next dispatch completing while Instagram was still on a blank transition screen; the calibrated Filters tap followed only 350 ms later, while the editor's Filter row was not visibly present until roughly 16 seconds after that transition began. Make a Post must wait for a live `Filter` control near the saved Filters calibration point after the first Next, then tap the exact calibrated point; if that control never appears, save evidence and abort rather than blind-tapping.
- Make a Post's Filters sequence is independently chance-gated with `makePostFilterChanceMin`/`makePostFilterChanceMax`, defaulting to 0/100 so Filters is not run on every post. A 0/0 range must skip Filters, Most-Right Filter, and Finish Filter Selection while continuing to the editor's second Next; 100/100 always runs it.

---

## User preferences

- Do not skip any file during imports — every file matters for git
- Never push to GitHub unless the user explicitly says to
- Keep progress updates minimal; do the work first and provide a concise overview at the end

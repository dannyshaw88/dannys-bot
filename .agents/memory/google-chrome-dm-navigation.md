---
name: Google Chrome DM navigation and control selection
description: Durable rules for the Send DMs tool in standalone Google Chrome — blue-control gating, Followers-list return, and occluded-window behaviour.
---

- The blue primary control is selected by colour alone (deliberate, user-mandated). Colour alone cannot tell Message from Sign up, so a separate label check (aria-label/title/innerText/textContent) must run on the selected element; when it reads as Sign up / Log in / Register / Join / Create account, the run must skip only that user, not terminate. Facebook shows that control instead of Message for users the account cannot message.
- **Why:** a blue Sign up button clicked as if it were Message opened a registration dialog and killed the whole execution; other users still had to be processed.
- **How to apply:** keep the colour-only lookup untouched (adding extra gates to it caused a previous blow-up), add the label gate downstream, and make the skip path `markProcessed` + `skipped++` + return to the Followers list + `continue` — never `break`.

- History for a processed user is Followers list → profile → chat. A single `goBack` lands on the profile, so a return helper that checks `isFollowersPage()` once will fall through to a full `goto(targetUrl)` reload and lose the scroll position. Step back in a bounded loop (about 3 attempts) and only reload as a last resort.
- **Why:** user saw the tool "go back and then still visit the URL".

- Closing must never depend on an element handle. `composer.evaluateHandle(findGoogleChromeDmControl, "close")` can time out on Facebook's renderer; that left the first chat open and aborted the whole run after the first successful message. Close from a full-page scan that clicks every open chat panel's own close control (never Minimize), and never let an unconfirmed close fail the run or stop the scan — the return to the Followers list discards the panel anyway.
- **Why:** the user saw the tool stop after the very first message with 0 sent / 1 failed, while every later chat closed normally.
- **How to apply:** keep chat closing on `page.evaluate` with a browser-side helper, loop over all rendered composers, and treat `remaining > 0` as a logged warning, not an error.
- Chrome throttles timers, requestAnimationFrame and the compositor when its window is minimised or fully occluded, so the cycle must not depend on an unbounded rAF wait. Bound every paint wait (`Promise.race` with a timeout) and launch standalone Google Chrome with `--disable-backgrounding-occluded-windows`, `--disable-renderer-backgrounding`, `--disable-background-timer-throttling`.
- **Why:** the tool only worked while the Aura Farming window was in the foreground of all windows; the user needs it to run minimised.
- **How to apply:** standalone Google Chrome args only — do not add these to the mass-account Chromium launch profile.

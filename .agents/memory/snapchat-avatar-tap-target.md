---
name: Snapchat avatar tap target
  description: How the Snapchat Camera top-left avatar is located and tapped, and how the profile handle is read, without guessed coordinates
---

The Snapchat Camera top-left avatar is resolved from live accessibility nodes only, in this order: a resource id containing "avatar" (rank 0), a clickable control whose id or label mentions avatar/profile/story (rank 1), an unlabelled clickable icon inside the top-left header zone (rank 2). A labelled control that mentions neither profile nor avatar is never selected - the action skips instead of mis-tapping a named header button.

The tap point is the avatar element's own centre. An enclosing clickable wrapper's centre can sit off the avatar, which presents to the user as "the tap did not register".

Profile handle reading has authority levels: `profile-username`, then any username-named row carrying a handle-shaped value (authoritative), then a visible @handle (not authoritative). A non-authoritative reading that does not match the slot's expected username must NOT trigger a logout - it aborts and logs instead.

When the profile does not appear after the tap, the log must distinguish "Snapchat stayed on Camera" (tap never landed) from "left Camera but no profile surface recognised" (detection mismatch), and print the top-left nodes the device reported.

All of this lives in a pure, androidManager-free module so it can be tested against synthetic trees without a device: `artifacts/api-server/src/mobile/hst/snapchat/navigation/accountTreeReading.ts`, checked by `scripts/testSnapchatAvatarTarget.mjs`.

**Why:** Snapchat names the avatar and username rows differently between builds; the previous code accepted one exact id and otherwise guessed a screen percentage, which both violates the no-guessed-coordinates rule and left the control untappable on devices whose tree did not expose that id.

**How to apply:** when touching Snapchat account verification or any header-icon tap, add the selection reason to the run log and extend the candidate ranking rather than reintroducing a fixed id or percentage position.

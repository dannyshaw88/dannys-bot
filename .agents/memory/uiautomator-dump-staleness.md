---
name: Stale UIAutomator dumps
description: A failed `uiautomator dump` silently returns the previous screen's tree unless the device and host copies are deleted first; the UiAutomator2 driver is the fallback for animating screens.
---

Never read a UIAutomator dump without first proving the document is fresh.

**Why:** `uiautomator dump <path>` leaves the previous file on the device untouched when it cannot settle the screen (it prints `ERROR: could not get idle state.` and still exits 0 on a continuously animating surface such as Snapchat's camera preview), and `adb pull` leaves the previous host copy untouched when the device file is missing. Reading either copy hands the caller an older screen's tree. Seen live: a Snapchat account check waited 20s for the Camera surface while every dump returned the MIUI launcher tree captured moments earlier during unlock, so the log looked like "the app never opened" even though the mirror showed Snapchat.

**How to apply:** every dump route, including Inspect's `--include-ime` path, must `rm -f` the device file as part of the dump command, unlink the host temp file before pulling, treat exit!=0 OR output matching an error pattern as failure, and only then accept XML containing `</hierarchy>`. Never gate those checks on an optional diagnostic callback being present. When the shell dump yields nothing at all, read the hierarchy through the UiAutomator2 driver (`dump_hierarchy`), which does not wait for an idle window and still works on a busy camera/video surface. Report dump failures through the server log as well, because most callers pass no diagnostic sink and a silent dump failure is indistinguishable from an app that is not on screen.

Snapchat consumers must also parse the driver's returned XML dialect, not only shell `<node>` elements: accept class-named elements such as `<android.widget.ImageView>` and flexible numeric bounds. A complete 67 KB driver hierarchy was once accepted by the dump layer but parsed as zero Snapchat nodes, causing account verification to reject the unchanged Camera screen and close the app.

**Why:** a successful raw hierarchy read is not useful if the consumer parser silently discards every element.

**How to apply:** test parsers against both shell and UiAutomator2 driver element forms before treating a complete hierarchy as an empty screen.

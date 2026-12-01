import json
import sys
import time


def respond(ok, **values):
    print(json.dumps({"ok": ok, **values}, separators=(",", ":")))


def fail(message):
    respond(False, error=message)
    raise SystemExit(2)


if len(sys.argv) < 2 or not sys.argv[1].strip():
    fail("No Android device serial was provided.")

try:
    import uiautomator2 as u2
except ImportError:
    fail(
        "openatx uiautomator2 is not installed for the Python used by Aura Farming. "
        "Install the dependency listed in requirements-uiautomator2.txt."
    )

serial = sys.argv[1]

try:
    device = u2.connect(serial)
    foreground = device.app_current() or {}
    package_name = foreground.get("package") or foreground.get("currentPackageName") or ""
    if package_name != "com.snapchat.android":
        fail("Snapchat must be in the foreground. Nothing was tapped.")

    nodes = device.xpath("//*").all()
    labels = [
        str(node.attrib.get("text", "")).strip()
        for node in nodes
        if str(node.attrib.get("text", "")).strip()
    ]
    if not any(label.casefold() == "create account" for label in labels):
        fail("The active Snapchat page is not the Create account screen. Nothing was tapped.")

    targets = {}
    for node in nodes:
        if str(node.attrib.get("text", "")).strip().casefold() != "continue":
            continue

        current = node.elem
        for _ in range(8):
            attributes = current.attrib
            if (
                attributes.get("clickable", "").casefold() == "true"
                and attributes.get("enabled", "").casefold() == "true"
            ):
                xpath = current.getroottree().getpath(current)
                targets[xpath] = (current.attrib.get("bounds", ""), xpath)
                break
            current = current.getparent()
            if current is None:
                break

    if len(targets) != 1:
        fail(
            "A unique enabled Continue control was not confirmed on the Create account screen. "
            "Nothing was tapped."
        )

    target_bounds, target_xpath = next(iter(targets.values()))
    before_labels = set(labels)

    # One explicit device-side tap through openatx. There is no ADB-tap fallback
    # and no retry if the screen does not move.
    device.xpath(target_xpath).click(timeout=0)
    time.sleep(1.0)

    after_labels = {
        str(node.attrib.get("text", "")).strip()
        for node in device.xpath("//*").all()
        if str(node.attrib.get("text", "")).strip()
    }
    respond(
        True,
        method="uiautomator2",
        tapped="Continue",
        bounds=target_bounds,
        screenChanged=before_labels != after_labels,
    )
except SystemExit:
    raise
except Exception as error:
    fail(f"UiAutomator2 could not tap Continue: {str(error)[:400]}")

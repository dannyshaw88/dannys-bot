import json
import os
import sys
import time


def respond(ok, **values):
    print(json.dumps({"ok": ok, **values}, separators=(",", ":")))


def fail(message):
    respond(False, error=message)
    raise SystemExit(2)


def run_daemon():
    import queue
    import threading

    try:
        import uiautomator2 as u2
    except ImportError:
        print(json.dumps({
            "ready": False,
            "error": "openatx uiautomator2 is not installed for the Python used by Aura Farming.",
        }), flush=True)
        raise SystemExit(2)

    devices = {}
    queues = {}
    threads = {}
    queues_guard = threading.Lock()
    output_guard = threading.Lock()

    def emit(payload):
        with output_guard:
            sys.stdout.write(json.dumps(payload, separators=(",", ":")) + "\n")
            sys.stdout.flush()

    def get_device(serial):
        device = devices.get(serial)
        if device is None:
            device = u2.connect(serial)
            devices[serial] = device
        return device

    def dispatch(device, request):
        action = request.get("action")

        if action == "tap":
            device.click(int(request["x"]), int(request["y"]))
            return {}
        if action == "double_tap":
            device.click(int(request["x"]), int(request["y"]))
            time.sleep(max(0, int(request.get("interTapDelayMs", 80))) / 1000)
            device.click(int(request["x"]), int(request["y"]))
            return {}
        if action == "long_press":
            device.long_click(
                int(request["x"]),
                int(request["y"]),
                max(0.001, int(request.get("durationMs", 500)) / 1000),
            )
            return {}
        if action == "swipe":
            device.swipe(
                int(request["x1"]),
                int(request["y1"]),
                int(request["x2"]),
                int(request["y2"]),
                duration=max(0.001, int(request.get("durationMs", 300)) / 1000),
            )
            return {}
        if action == "tap_batch":
            timings = []
            started = time.perf_counter()
            for index, tap in enumerate(request.get("taps", [])):
                tap_started = time.perf_counter()
                device.click(int(tap["x"]), int(tap["y"]))
                elapsed_ms = round((time.perf_counter() - tap_started) * 1000)
                timings.append({"key": str(tap.get("key", index)), "elapsedMs": elapsed_ms})
                pause_ms = max(0, int(tap.get("pauseMs", 0)))
                if pause_ms:
                    time.sleep(pause_ms / 1000)
            return {
                "totalMs": round((time.perf_counter() - started) * 1000),
                "tapTimings": timings,
            }
        if action == "press":
            key = request["key"]
            if isinstance(key, str) and key.isdigit():
                key = int(key)
            device.press(key)
            return {}
        if action == "press_sequence":
            for key in request.get("keys", []):
                if isinstance(key, str) and key.isdigit():
                    key = int(key)
                device.press(key)
            return {}
        if action == "press_combination":
            device.press(int(request["keyCode"]), int(request.get("meta", 0)))
            return {}
        if action == "send_keys":
            device.send_keys(str(request.get("text", "")), clear=bool(request.get("clear", False)))
            return {}
        if action == "send_keys_humanized":
            text = str(request.get("text", ""))
            minimum = max(0, int(request.get("delayMinMs", 0)))
            maximum = max(minimum, int(request.get("delayMaxMs", minimum)))
            for index, character in enumerate(text):
                device.send_keys(character)
                if index < len(text) - 1 and maximum:
                    import random
                    time.sleep(random.randint(minimum, maximum) / 1000)
            return {}
        if action == "clear_text":
            device.clear_text()
            return {}
        if action == "set_clipboard":
            device.set_clipboard(str(request.get("text", "")))
            return {}
        if action == "paste_clipboard":
            if request.get("method") == "paste-key":
                device.press(279)  # Android KEYCODE_PASTE
            else:
                device.press(50, 4096)  # KEYCODE_V with META_CTRL_ON
            return {}
        if action == "screen_on":
            device.screen_on()
            return {}
        if action == "screen_off":
            device.screen_off()
            return {}
        if action == "app_current":
            return device.app_current() or {}
        if action == "dump_hierarchy":
            return {"xml": device.dump_hierarchy()}
        if action == "xpath_click":
            device.xpath(str(request["xpath"])).click(timeout=0)
            return {}

        raise ValueError("Unsupported UiAutomator2 input action.")

    def handle_serial(serial, request_queue):
        while True:
            request = request_queue.get()
            if request is None:
                return
            request_id = request.get("id")
            try:
                device = get_device(serial)
                result = dispatch(device, request)
                emit({"id": request_id, "ok": True, "result": result})
            except Exception as error:
                emit({"id": request_id, "ok": False, "error": str(error)[:500]})

    emit({"ready": True})
    for line in sys.stdin:
        try:
            request = json.loads(line)
        except Exception as error:
            emit({"id": None, "ok": False, "error": "Invalid UiAutomator2 request: " + str(error)[:200]})
            continue
        serial = str(request.get("serial", "")).strip()
        if not serial:
            emit({"id": request.get("id"), "ok": False, "error": "No Android device serial was provided."})
            continue
        with queues_guard:
            request_queue = queues.get(serial)
            if request_queue is None:
                request_queue = queue.Queue()
                queues[serial] = request_queue
                thread = threading.Thread(
                    target=handle_serial,
                    args=(serial, request_queue),
                    name="uiautomator2-" + serial,
                )
                threads[serial] = thread
                thread.start()
        request_queue.put(request)

    for request_queue in queues.values():
        request_queue.put(None)
    for thread in threads.values():
        thread.join()


if len(sys.argv) > 1 and sys.argv[1] == "--daemon":
    run_daemon()
    raise SystemExit(0)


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

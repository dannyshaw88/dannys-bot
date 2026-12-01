package com.aura.farm.accessibility;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.graphics.Rect;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityEvent;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

public final class HelperAccessibilityService extends AccessibilityService {
    private static final String PREFS = "aura_accessibility_helper";
    private static final String SNAPCHAT_PACKAGE = "com.snapchat.android";
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static HelperAccessibilityService activeInstance;

    private final OkHttpClient client = new OkHttpClient.Builder()
            .pingInterval(20, TimeUnit.SECONDS)
            .connectTimeout(8, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .build();
    private WebSocket socket;
    private int reconnectCount = 0;
    private final Runnable reconnectTask = this::connectSavedPairing;

    public static void reconnectFromActivity() {
        HelperAccessibilityService current = activeInstance;
        if (current != null) current.connectSavedPairing();
    }

    @Override public void onServiceConnected() {
        super.onServiceConnected();
        activeInstance = this;
        AccessibilityServiceInfo info = getServiceInfo();
        if (info != null) {
            info.flags |= AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS
                    | AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS;
            setServiceInfo(info);
        }
        connectSavedPairing();
    }

    @Override public void onAccessibilityEvent(AccessibilityEvent event) {
        // The helper only inspects the active window in response to a desktop
        // request; it does not stream or store accessibility events.
    }

    @Override public void onInterrupt() {
        setConnected(false);
    }

    @Override public void onDestroy() {
        activeInstance = null;
        MAIN.removeCallbacks(reconnectTask);
        if (socket != null) socket.close(1000, "Accessibility service stopped");
        socket = null;
        setConnected(false);
        client.dispatcher().executorService().shutdown();
        super.onDestroy();
    }

    private void connectSavedPairing() {
        if (socket != null) {
            socket.cancel();
            socket = null;
        }
        var prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        String address = prefs.getString("address", "").trim();
        String code = prefs.getString("code", "").trim();
        if (address.isEmpty() || !code.matches("\\d{7}")) {
            setConnected(false);
            return;
        }

        try {
            Uri base = Uri.parse(address.contains("://") ? address : "ws://" + address);
            String host = base.getHost();
            int port = base.getPort() > 0 ? base.getPort() : 3000;
            if (host == null || host.isEmpty() || port < 1 || port > 65535) {
                setConnected(false);
                return;
            }
            String path = "/api/mobile/accessibility-helper";
            String url = new Uri.Builder()
                    .scheme("ws")
                    .encodedAuthority(host + ":" + port)
                    .encodedPath(path)
                    .appendQueryParameter("code", code)
                    .build()
                    .toString();
            Request request = new Request.Builder().url(url).build();
            setConnected(false);
            socket = client.newWebSocket(request, new WebSocketListener() {
                @Override public void onOpen(WebSocket webSocket, Response response) {
                    reconnectCount = 0;
                    setConnected(true);
                    webSocket.send("{\"type\":\"connected\"}");
                }

                @Override public void onMessage(WebSocket webSocket, String text) {
                    handleCommand(webSocket, text);
                }

                @Override public void onClosed(WebSocket webSocket, int code, String reason) {
                    scheduleReconnect();
                }

                @Override public void onFailure(WebSocket webSocket, Throwable error, Response response) {
                    setConnected(false);
                    scheduleReconnect();
                }
            });
        } catch (Exception error) {
            setConnected(false);
            scheduleReconnect();
        }
    }

    private void scheduleReconnect() {
        setConnected(false);
        if (reconnectCount++ >= 12) return;
        MAIN.removeCallbacks(reconnectTask);
        MAIN.postDelayed(reconnectTask, Math.min(10_000, 1_000L + reconnectCount * 500L));
    }

    private void handleCommand(WebSocket webSocket, String raw) {
        try {
            JSONObject command = new JSONObject(raw);
            String type = command.optString("type");
            String requestId = command.optString("requestId");
            if (requestId.isEmpty()) return;
            if ("inspectSnapchatSignup".equals(type)) {
                webSocket.send(buildResponse("inspectionResult", requestId, inspectSnapchatSignup()));
            } else if ("activateSnapchatContinue".equals(type)) {
                webSocket.send(buildResponse("activationResult", requestId, activateSnapchatContinue()));
            }
        } catch (Exception error) {
            // Invalid or unsupported commands are ignored; the PC request times out.
        }
    }

    private JSONObject inspectSnapchatSignup() {
        JSONObject result = new JSONObject();
        try {
            AccessibilityNodeInfo root = getRootInActiveWindow();
            if (root == null) return result.put("ok", false).put("error", "No active accessible window was available.");
            String packageName = stringOf(root.getPackageName());
            if (!SNAPCHAT_PACKAGE.equals(packageName)) {
                return result.put("ok", false).put("error", "Bring Snapchat to the foreground, then inspect again.");
            }
            SignupSurface surface = readSignupSurface(root);
            if (!surface.createAccountPage) {
                return result.put("ok", false).put("error", "The active Snapchat page is not the Create account signup screen.");
            }
            List<ClickableTarget> targets = findContinueTargets(root);
            if (targets.size() != 1) {
                return result.put("ok", false).put("error",
                        targets.isEmpty()
                                ? "No unique clickable Continue control was found on the signup screen."
                                : "More than one clickable Continue control was found; nothing was selected.");
            }
            ClickableTarget target = targets.get(0);
            return result.put("ok", true)
                    .put("packageName", packageName)
                    .put("pageTitle", "Create account")
                    .put("step", surface.step)
                    .put("continueFound", true)
                    .put("targetClass", target.node.getClassName())
                    .put("targetBounds", boundsString(target.node));
        } catch (Exception error) {
            return errorResult("The signup controls could not be inspected.");
        }
    }

    private JSONObject activateSnapchatContinue() {
        JSONObject result = new JSONObject();
        AccessibilityNodeInfo root = null;
        try {
            root = getRootInActiveWindow();
            if (root == null) return result.put("ok", false).put("error", "No active accessible window was available.");
            if (!SNAPCHAT_PACKAGE.equals(stringOf(root.getPackageName()))) {
                return result.put("ok", false).put("error", "Snapchat is not in the foreground; nothing was activated.");
            }
            SignupSurface surface = readSignupSurface(root);
            if (!surface.createAccountPage) {
                return result.put("ok", false).put("error", "The active page is not Snapchat's Create account screen.");
            }
            List<ClickableTarget> targets = findContinueTargets(root);
            if (targets.size() != 1) {
                return result.put("ok", false).put("error", "A unique clickable Continue control was not confirmed; nothing was activated.");
            }
            ClickableTarget target = targets.get(0);
            if (!target.node.isEnabled() || !target.node.isClickable()) {
                return result.put("ok", false).put("error", "The Continue control is no longer enabled and clickable.");
            }
            boolean activated = target.node.performAction(AccessibilityNodeInfo.ACTION_CLICK);
            if (!activated) {
                return result.put("ok", false).put("error", "Android did not accept the accessibility click.");
            }
            return result.put("ok", true)
                    .put("pageTitle", "Create account")
                    .put("step", surface.step)
                    .put("targetClass", target.node.getClassName())
                    .put("targetBounds", boundsString(target.node));
        } catch (Exception error) {
            return errorResult("Continue could not be activated from the live accessibility node.");
        } finally {
            if (root != null) root.recycle();
        }
    }

    private JSONObject errorResult(String message) {
        HashMap<String, Object> values = new HashMap<>();
        values.put("ok", false);
        values.put("error", message);
        return new JSONObject(values);
    }

    private SignupSurface readSignupSurface(AccessibilityNodeInfo root) {
        ArrayList<String> labels = new ArrayList<>();
        collectSafeLabels(root, labels, 0);
        boolean createAccount = false;
        String step = "";
        for (String label : labels) {
            if ("create account".equalsIgnoreCase(label.trim())) createAccount = true;
            if (label.matches("(?i)step\\s+\\d+\\s+of\\s+\\d+")) step = label;
        }
        return new SignupSurface(createAccount, step);
    }

    private List<ClickableTarget> findContinueTargets(AccessibilityNodeInfo root) {
        ArrayList<AccessibilityNodeInfo> labels = new ArrayList<>();
        findTextMatches(root, labels, 0);
        ArrayList<ClickableTarget> targets = new ArrayList<>();
        for (AccessibilityNodeInfo label : labels) {
            AccessibilityNodeInfo current = label;
            for (int depth = 0; current != null && depth < 8; depth++) {
                if (current.isClickable() && current.isEnabled()) {
                    boolean alreadyAdded = false;
                    for (ClickableTarget item : targets) {
                        if (item.node.equals(current)) alreadyAdded = true;
                    }
                    if (!alreadyAdded) targets.add(new ClickableTarget(current));
                    break;
                }
                current = current.getParent();
            }
        }
        return targets;
    }

    private void findTextMatches(AccessibilityNodeInfo node, List<AccessibilityNodeInfo> matches, int depth) {
        if (node == null || depth > 40) return;
        if (!isSensitiveNode(node) && "Continue".equalsIgnoreCase(stringOf(node.getText()).trim())) {
            matches.add(node);
        }
        for (int i = 0; i < node.getChildCount(); i++) findTextMatches(node.getChild(i), matches, depth + 1);
    }

    private void collectSafeLabels(AccessibilityNodeInfo node, List<String> labels, int depth) {
        if (node == null || depth > 40) return;
        if (!isSensitiveNode(node)) {
            String text = stringOf(node.getText()).trim();
            if (!text.isEmpty() && text.length() <= 100) labels.add(text);
            String description = stringOf(node.getContentDescription()).trim();
            if (!description.isEmpty() && description.length() <= 100) labels.add(description);
        }
        for (int i = 0; i < node.getChildCount(); i++) collectSafeLabels(node.getChild(i), labels, depth + 1);
    }

    private boolean isSensitiveNode(AccessibilityNodeInfo node) {
        CharSequence className = node.getClassName();
        String classValue = className == null ? "" : className.toString();
        return node.isPassword() || classValue.endsWith("EditText") || classValue.endsWith("AutoCompleteTextView");
    }

    private String buildResponse(String type, String requestId, JSONObject body) {
        try {
            boolean ok = body.optBoolean("ok", false);
            return new JSONObject()
                    .put("type", type)
                    .put("requestId", requestId)
                    .put("ok", ok)
                    .put("error", body.optString("error", ""))
                    .put("result", body)
                    .toString();
        } catch (Exception error) {
            return "{\"type\":\"" + type + "\",\"requestId\":\"" + requestId + "\",\"ok\":false,\"error\":\"Invalid accessibility response\"}";
        }
    }

    private void setConnected(boolean connected) {
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean("connected", connected).apply();
    }

    private static String stringOf(CharSequence value) {
        return value == null ? "" : value.toString();
    }

    private static String boundsString(AccessibilityNodeInfo node) {
        Rect bounds = new Rect();
        node.getBoundsInScreen(bounds);
        return "[" + bounds.left + "," + bounds.top + "][" + bounds.right + "," + bounds.bottom + "]";
    }

    private static final class SignupSurface {
        final boolean createAccountPage;
        final String step;
        SignupSurface(boolean createAccountPage, String step) {
            this.createAccountPage = createAccountPage;
            this.step = step;
        }
    }

    private static final class ClickableTarget {
        final AccessibilityNodeInfo node;
        ClickableTarget(AccessibilityNodeInfo node) {
            this.node = node;
        }
    }
}

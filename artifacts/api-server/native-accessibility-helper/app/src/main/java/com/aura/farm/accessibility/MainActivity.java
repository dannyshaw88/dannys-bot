package com.aura.farm.accessibility;

import android.app.Activity;
import android.content.ComponentName;
import android.content.Intent;
import android.os.Bundle;
import android.provider.Settings;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

public final class MainActivity extends Activity {
    private static final String PREFS = "aura_accessibility_helper";
    private TextView statusView;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        buildUi();
    }

    @Override protected void onResume() {
        super.onResume();
        updateStatus();
    }

    private void buildUi() {
        int padding = dp(20);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setPadding(padding, padding, padding, padding);
        layout.setBackgroundColor(0xFFF8FAFC);

        TextView title = new TextView(this);
        title.setText("Aura Accessibility Helper");
        title.setTextSize(22);
        title.setTextColor(0xFF0F172A);
        title.setTypeface(null, android.graphics.Typeface.BOLD);
        layout.addView(title);

        TextView intro = new TextView(this);
        intro.setText("Connect this phone to the PC with its already-authorized USB debugging cable. In Aura Farming, choose Connect over USB. No IP address or pairing code is needed. Continue is activated with Android Accessibility, not an ADB tap.");
        intro.setTextSize(14);
        intro.setTextColor(0xFF475569);
        intro.setPadding(0, dp(10), 0, dp(18));
        layout.addView(intro);

        Button permission = new Button(this);
        permission.setText("Open Accessibility settings");
        permission.setOnClickListener(v ->
                startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)));
        layout.addView(permission, buttonParams());

        statusView = new TextView(this);
        statusView.setTextSize(14);
        statusView.setTextColor(0xFF334155);
        statusView.setPadding(0, dp(14), 0, 0);
        layout.addView(statusView);

        setContentView(layout);
    }

    private LinearLayout.LayoutParams buttonParams() {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.topMargin = dp(6);
        return params;
    }

    private boolean isAccessibilityEnabled() {
        String enabled = Settings.Secure.getString(
                getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
        if (enabled == null) return false;
        ComponentName component = new ComponentName(this, HelperAccessibilityService.class);
        return enabled.contains(component.flattenToString());
    }

    private void updateStatus() {
        if (statusView == null) return;
        boolean enabled = isAccessibilityEnabled();
        boolean connected = getSharedPreferences(PREFS, MODE_PRIVATE)
                .getBoolean("connected", false);
        statusView.setText(connected
                ? "Connected to Aura Farming over USB."
                : enabled
                    ? "Accessibility is enabled. In Aura Farming, press Connect over USB for this phone."
                    : "Accessibility permission is not enabled.");
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}

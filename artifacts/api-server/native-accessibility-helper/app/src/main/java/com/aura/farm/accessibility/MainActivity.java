package com.aura.farm.accessibility;

import android.app.Activity;
import android.content.ComponentName;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.provider.Settings;
import android.text.InputType;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

public final class MainActivity extends Activity {
    private static final String PREFS = "aura_accessibility_helper";
    private EditText addressInput;
    private EditText codeInput;
    private TextView statusView;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        buildUi();
        loadSavedValues();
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
        intro.setText("Connect through the USB debugging cable. ADB only installs the helper and carries the connection; button activation uses Android Accessibility.");
        intro.setTextSize(14);
        intro.setTextColor(0xFF475569);
        intro.setPadding(0, dp(10), 0, dp(18));
        layout.addView(intro);

        addressInput = new EditText(this);
        addressInput.setSingleLine(true);
        addressInput.setHint("USB tunnel address, for example 127.0.0.1:32987");
        addressInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        layout.addView(addressInput, fieldParams());

        codeInput = new EditText(this);
        codeInput.setSingleLine(true);
        codeInput.setHint("7-digit pairing code");
        codeInput.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_VARIATION_PASSWORD);
        layout.addView(codeInput, fieldParams());

        Button connect = new Button(this);
        connect.setText("Save and connect");
        connect.setOnClickListener(v -> saveAndConnect());
        layout.addView(connect, buttonParams());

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

    private LinearLayout.LayoutParams fieldParams() {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.bottomMargin = dp(10);
        return params;
    }

    private LinearLayout.LayoutParams buttonParams() {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.topMargin = dp(6);
        return params;
    }

    private void loadSavedValues() {
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        addressInput.setText(prefs.getString("address", ""));
        codeInput.setText(prefs.getString("code", ""));
    }

    private void saveAndConnect() {
        String address = addressInput.getText().toString().trim();
        String code = codeInput.getText().toString().trim();
        if (address.isEmpty() || !code.matches("\\d{7}")) {
            statusView.setText("Enter the 127.0.0.1 USB tunnel address and the 7-digit code shown in Aura Farming.");
            return;
        }

        getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                .putString("address", address)
                .putString("code", code)
                .apply();

        if (isAccessibilityEnabled()) {
            HelperAccessibilityService.reconnectFromActivity();
            statusView.setText("Connection requested. Return to Aura Farming to check status.");
        } else {
            statusView.setText("Enable Aura Accessibility Helper in the next screen, then return here.");
            startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS));
        }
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
                ? "Connected to Aura Farming."
                : enabled
                    ? "Accessibility is enabled. Save and connect when the PC pairing code is ready."
                    : "Accessibility permission is not enabled.");
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}

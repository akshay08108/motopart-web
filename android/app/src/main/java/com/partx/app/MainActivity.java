package com.partx.app;

import android.Manifest;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.PluginHandle;
import com.razorpay.PaymentData;
import com.razorpay.PaymentResultWithDataListener;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends BridgeActivity implements PaymentResultWithDataListener {
    private static final String STARTUP_PERMISSIONS_REQUESTED = "startupPermissionsRequested";
    private final ActivityResultLauncher<String[]> startupPermissions = registerForActivityResult(
        new ActivityResultContracts.RequestMultiplePermissions(), result -> {}
    );

    @Override
    public void onCreate(Bundle state) {
        registerPlugin(PartXRazorpayPlugin.class);
        registerPlugin(PartXPushPlugin.class);
        super.onCreate(state);
    }

    @Override
    protected void onPostResume() {
        super.onPostResume();
        boolean customer = "com.partx.app".equals(getPackageName());
        if ((!customer && !"com.partx.rider".equals(getPackageName())) || getBridge() == null) return;

        SharedPreferences preferences = getPreferences(MODE_PRIVATE);
        if (preferences.getBoolean(STARTUP_PERMISSIONS_REQUESTED, false)) return;

        List<String> permissions = new ArrayList<>();
        if (customer && !isGranted(Manifest.permission.ACCESS_COARSE_LOCATION) && !isGranted(Manifest.permission.ACCESS_FINE_LOCATION)) {
            permissions.add(Manifest.permission.ACCESS_COARSE_LOCATION);
            permissions.add(Manifest.permission.ACCESS_FINE_LOCATION);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !isGranted(Manifest.permission.POST_NOTIFICATIONS)) {
            permissions.add(Manifest.permission.POST_NOTIFICATIONS);
        }

        preferences.edit().putBoolean(STARTUP_PERMISSIONS_REQUESTED, true).apply();
        if (!permissions.isEmpty()) startupPermissions.launch(permissions.toArray(new String[0]));
    }

    private boolean isGranted(String permission) {
        return ContextCompat.checkSelfPermission(this, permission) == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    public void onPaymentSuccess(String paymentId, PaymentData data) {
        completeCheckout(paymentId, data);
    }

    @Override
    public void onPaymentError(int code, String description, PaymentData data) {
        completeCheckout(null, null);
    }

    private void completeCheckout(String paymentId, PaymentData data) {
        if (getBridge() == null) return;
        PluginHandle plugin = getBridge().getPlugin("PartXRazorpay");
        if (plugin != null && plugin.getInstance() instanceof PartXRazorpayPlugin checkout) {
            checkout.complete(paymentId, data);
        }
    }
}

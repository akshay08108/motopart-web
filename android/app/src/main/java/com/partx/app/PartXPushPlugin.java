package com.partx.app;

import android.Manifest;
import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessaging;

@CapacitorPlugin(name = "PartXPush", permissions = {
    @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
})
public class PartXPushPlugin extends Plugin {
    private final BroadcastReceiver tokenReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            notifyListeners("tokenChanged", new JSObject());
        }
    };

    @PluginMethod
    public void notificationPermission(PluginCall call) {
        if (FirebaseApp.getApps(getContext()).isEmpty()) {
            call.resolve(new JSObject().put("permission", "unsupported"));
            return;
        }
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            if (Boolean.TRUE.equals(call.getBoolean("request"))) {
                requestPermissionForAlias("notifications", call, "notificationPermissionResult");
            } else {
                String state = getPermissionState("notifications") == PermissionState.DENIED ? "denied" : "default";
                call.resolve(new JSObject().put("permission", state));
            }
            return;
        }
        notificationPermissionResult(call);
    }

    @PermissionCallback
    private void notificationPermissionResult(PluginCall call) {
        boolean enabled = getContext().getSystemService(NotificationManager.class).areNotificationsEnabled();
        call.resolve(new JSObject().put("permission", enabled ? "granted" : "denied"));
    }

    @PluginMethod
    public void getToken(PluginCall call) {
        FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
            if (task.isSuccessful()) call.resolve(new JSObject().put("token", task.getResult()));
            else call.reject("Android notification registration failed", task.getException());
        });
    }

    @PluginMethod
    public void setRecipient(PluginCall call) {
        PartXMessagingService.setRecipient(getContext(), call.getString("userId"));
        call.resolve();
    }

    @PluginMethod
    public void clearRecipientUnless(PluginCall call) {
        PartXMessagingService.clearRecipientUnless(getContext(), call.getString("userId"));
        call.resolve();
    }

    @PluginMethod
    public void deleteToken(PluginCall call) {
        PartXMessagingService.setRecipient(getContext(), null);
        FirebaseMessaging.getInstance().deleteToken().addOnCompleteListener(task -> {
            if (task.isSuccessful()) call.resolve();
            else call.reject("Android notification registration could not be removed", task.getException());
        });
    }

    @Override
    public void load() {
        ContextCompat.registerReceiver(getContext(), tokenReceiver,
            new IntentFilter(PartXMessagingService.TOKEN_CHANGED), ContextCompat.RECEIVER_NOT_EXPORTED);
        publishOrder(getActivity().getIntent());
    }

    @Override
    protected void handleOnDestroy() {
        getContext().unregisterReceiver(tokenReceiver);
        super.handleOnDestroy();
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        publishOrder(intent);
    }

    private void publishOrder(Intent intent) {
        if (intent == null || !PartXMessagingService.OPEN_ORDER.equals(intent.getAction())) return;
        String orderId = intent.getStringExtra("orderId");
        String userId = intent.getStringExtra("userId");
        if (orderId == null || userId == null) return;
        intent.removeExtra("orderId");
        intent.removeExtra("userId");
        notifyListeners("orderOpened", new JSObject().put("orderId", orderId).put("userId", userId), true);
    }
}

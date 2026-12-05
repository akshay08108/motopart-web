import { deleteDoc, doc, serverTimestamp, setDoc } from "firebase/firestore";
import type { CustomerUser } from "@/lib/types";
import { firebaseApp, firebaseAuth, firestore } from "@/lib/firebase";
import { readBrowserStorage, removeBrowserStorage, writeBrowserStorage } from "./browser-storage";
import { appRole } from "./app-role";
import { createPushRegistration, pushRegistrationError } from "./push-registration";
import { androidPush, usesAndroidPush, type PushPermission } from "./android-push";

const fallbackVapidKey = "BJupIemRl8Ymm4eWH0g13mjVgdaWfxz3avzehnW7T0XyVBmzP8sG-SuLxxXKv8N8SVDB68xQ743Ck8JsPaoDC5E";
const vapidKey = process.env.NEXT_PUBLIC_FIREBASE_VAPID_KEY || fallbackVapidKey;

export type PushRegistrationResult =
  | { enabled: true }
  | { enabled: false; reason: string };

function supportedByBrowser() {
  return typeof window !== "undefined"
    && "Notification" in window
    && "serviceWorker" in navigator
    && "PushManager" in window;
}

async function tokenDocumentId(token: string, userId: string) {
  const bytes = new TextEncoder().encode(`${userId}:${token}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
}

const ownerKey = "partx-push-owner-v2";
function saveDevice(id: string, user: CustomerUser, token: string, platform: "web" | "android") {
  return setDoc(doc(firestore, "notificationDevices", id), { userId: user.id, token, platform, roles: user.roles, activeRole: user.activeRole, storeIds: user.storeIds ?? [], updatedAt: serverTimestamp() }, { merge: true });
}
const deleteDevice = (id: string) => deleteDoc(doc(firestore, "notificationDevices", id));
const registrationManager = createPushRegistration({
  currentUserId: () => firebaseAuth.currentUser?.uid,
  readOwner: () => {
    try { const value = JSON.parse(readBrowserStorage("local", ownerKey) ?? "null"); return typeof value?.userId === "string" && typeof value?.deviceId === "string" ? value : null; } catch { return null; }
  },
  writeOwner: (owner) => { if (owner) writeBrowserStorage("local", ownerKey, JSON.stringify(owner)); else removeBrowserStorage("local", ownerKey); },
  loadTransport: async () => {
    if (usesAndroidPush()) return {
      getToken: async () => (await androidPush.getToken()).token,
      revokeToken: () => androidPush.deleteToken(),
      deviceId: tokenDocumentId,
      saveDevice: async (id, user, token) => {
        await saveDevice(id, user, token, "android");
        if (firebaseAuth.currentUser?.uid === user.id) await androidPush.setRecipient({ userId: user.id });
      },
      deleteDevice,
    };
    const { getMessaging, getToken, deleteToken, isSupported } = await import("firebase/messaging");
    if (!await isSupported()) throw new Error("Firebase notifications are not supported on this device.");
    const registration = await navigator.serviceWorker.register("/firebase-messaging-sw.js");
    const messaging = getMessaging(firebaseApp);
    return {
      getToken: () => getToken(messaging, { vapidKey, serviceWorkerRegistration: registration }),
      revokeToken: async () => { await deleteToken(messaging); },
      deviceId: tokenDocumentId,
      saveDevice: (id, user, token) => saveDevice(id, user, token, "web"),
      deleteDevice,
    };
  },
});

export async function registerPushNotifications(user: CustomerUser, request = true): Promise<PushRegistrationResult> {
  try {
    const native = usesAndroidPush();
    if (native && user.activeRole !== appRole) return { enabled: false, reason: "Sign in with the account for this PartX app to enable notifications." };
    const permission = await pushNotificationPermission(request);
    if (permission !== "granted") return { enabled: false, reason: permission === "unsupported"
      ? "Push notifications are unavailable on this device."
      : permission === "denied" && native ? "Allow PartX notifications in Android Settings to receive order alerts."
        : "Notification permission was not granted." };
    await registrationManager.register(user);
    return { enabled: true };
  } catch (reason) {
    return { enabled: false, reason: pushRegistrationError(reason) };
  }
}

export async function unregisterPushNotifications(userId: string) {
  try {
    if (usesAndroidPush()) await androidPush.setRecipient({});
    else if (!supportedByBrowser() || Notification.permission !== "granted") return;
    await registrationManager.unregister(userId);
  } catch {
    // Signing out must still succeed if the browser has already revoked push access.
  }
}

export async function pushNotificationPermission(request = false): Promise<PushPermission> {
  if (usesAndroidPush()) return (await androidPush.notificationPermission({ request })).permission;
  if (!supportedByBrowser()) return "unsupported";
  return request && Notification.permission === "default" ? Notification.requestPermission() : Notification.permission;
}

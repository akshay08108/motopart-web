import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { appRole } from "./app-role";

export type PushPermission = NotificationPermission | "unsupported";
export type PushOrder = { orderId: string; userId: string };

export const androidPush = registerPlugin<{
  notificationPermission(options: { request: boolean }): Promise<{ permission: PushPermission }>;
  getToken(): Promise<{ token: string }>;
  deleteToken(): Promise<void>;
  setRecipient(options: { userId?: string }): Promise<void>;
  clearRecipientUnless(options: { userId?: string }): Promise<void>;
  addListener(event: "tokenChanged", callback: () => void): Promise<PluginListenerHandle>;
  addListener(event: "orderOpened", callback: (order: PushOrder) => void): Promise<PluginListenerHandle>;
}>("PartXPush");

export function usesAndroidPush() {
  return (appRole === "customer" || appRole === "rider") && Capacitor.getPlatform() === "android" && Capacitor.isPluginAvailable("PartXPush");
}

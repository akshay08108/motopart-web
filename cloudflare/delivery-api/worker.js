import { createRiderCore, DeliveryError } from "../../functions/rider-core.js";
import { createFirestoreRest, RestTimestamp, SERVER_TIMESTAMP } from "./firestore-rest.js";
import { createGoogleAuth, readServiceAccount } from "./google-auth.js";
import { createRazorpay, paymentEndpoints } from "./razorpay.js";
import { createRoadRouter, RoutingError } from "../../lib/road-routing.ts";
import { createRouteQuote } from "./route-quote.js";
import { updateSellerOrder, customerOrderAlert } from "./seller-orders.js";
import { createTracking, trackingEndpoints } from "./tracking.js";
import { adminEndpoints, createAdminProfileCache, handleAdminEndpoint, recordGuestActivity } from "./admin.js";
export { PartXAdminActivity } from "./admin-activity.js";

const operations = { dispatchPartXDelivery: "dispatch", updatePartXDelivery: "riderAction", getPartXDeliveryCode: "customerCode", requestPartXAfterSale: "requestAfterSale" };
const statuses = { "invalid-argument": 400, unauthenticated: 401, "permission-denied": 403, "admin-unverified-email": 403, "not-found": 404, "failed-precondition": 409, "already-exists": 409, "resource-exhausted": 429, unavailable: 503 };
const json = (value, status, cors = {}) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...cors } });
const runtime = {
  randomUUID: () => crypto.randomUUID(), serverTimestamp: () => SERVER_TIMESTAMP,
  timestampNow: () => new RestTimestamp(Date.now()), timestampFromMillis: (value) => new RestTimestamp(value),
  generateCode: () => {
    const bytes = new Uint32Array(1); const limit = Math.floor(4294967296 / 900000) * 900000;
    do { crypto.getRandomValues(bytes); } while (bytes[0] >= limit);
    return String(100000 + bytes[0] % 900000);
  },
  equalCodes: (a, b) => { if (a.length !== b.length) return false; let difference = 0; for (let index = 0; index < a.length; index++) difference |= a.charCodeAt(index) ^ b.charCodeAt(index); return difference === 0; },
};
async function readBody(request, limit) {
  const reader = request.body?.getReader();
  if (!reader) throw new DeliveryError("invalid-argument", "Delivery details are required.");
  const chunks = []; let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.length;
      if (size > limit) { await reader.cancel(); throw new DeliveryError("invalid-argument", "The request is too large."); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return bytes;
  } finally { reader.releaseLock(); }
}
async function readInput(request, limit = 8192) {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw new DeliveryError("invalid-argument", "Use a JSON request.");
  try {
    const parsed = JSON.parse(new TextDecoder().decode(await readBody(request, limit)));
    if (!parsed || typeof parsed.data !== "object" || !parsed.data || Array.isArray(parsed.data)) throw new Error();
    return parsed.data;
  } catch (error) {
    if (error instanceof DeliveryError) throw error;
    throw new DeliveryError("invalid-argument", "Valid delivery details are required.");
  }
}

function notificationFor(name, input, delivery) {
  if (name === "dispatchPartXDelivery" && input.action === "assign") return { userId: delivery.riderId, role: "rider", title: "New PartX delivery assignment", body: `Pickup from ${delivery.storeName}. Open PartX Rider to accept.`, link: "/rider" };
  if (name === "dispatchPartXDelivery") return { userId: delivery.riderId, role: "rider", title: "PartX assignment updated", body: `Delivery for ${delivery.orderId}: ${delivery.state.toLowerCase()}.`, link: "/rider" };
  if (name === "updatePartXDelivery" && ["decline", "issue"].includes(input.action)) return { userId: delivery.sellerId, title: "PartX delivery needs attention", body: `Order ${delivery.orderId}: ${input.action === "decline" ? "Rider declined the assignment" : "Rider reported a delivery issue"}.`, link: `/seller/orders/${delivery.orderId}` };
  if (name === "updatePartXDelivery" && delivery.kind && delivery.kind !== "delivery") return null;
  if (name === "updatePartXDelivery" && ["pickup", "complete"].includes(input.action)) return customerOrderAlert(delivery, delivery.orderId, input.action === "pickup" ? "Dispatched" : "Delivered");
  return null;
}

export function createWorker({ fetcher = fetch } = {}) {
  const auth = createGoogleAuth(fetcher);
  const loadProfile = createAdminProfileCache();
  const routeLimits = new Map();
  let routingKey, router;
  const getRouter = (env) => {
    if (!router || routingKey !== env.OPENROUTESERVICE_API_KEY) {
      routingKey = env.OPENROUTESERVICE_API_KEY;
      router = createRoadRouter(routingKey, fetcher);
    }
    return router;
  };
  async function notify(database, env, name, input, result) {
    if (name === "updatePartXSellerOrder") {
      if (result.alert) await sendNotification(database, env, result.orderId, result.alert);
      return;
    }
    if (name === "getPartXDeliveryCode" || name === "requestPartXAfterSale" || name === "quotePartXRoute" || trackingEndpoints.has(name)) return;
    if (paymentEndpoints.has(name)) {
      if (!result.newlyPaid) return;
      const customer = customerOrderAlert(result, result.orderId, "payment");
      await Promise.all([
        ...(customer ? [sendNotification(database, env, result.orderId, customer)] : []),
        sendNotification(database, env, result.orderId, {
          userId: result.sellerId, title: "Razorpay test order ready to pack",
          body: `Test payment confirmed for order ${result.orderId}.`, link: `/seller/orders/${result.orderId}`,
        }),
      ]);
      return;
    }
    const id = result.deliveryId || input.deliveryId;
    if (!id) return;
    const delivery = (await database.doc(`deliveries/${id}`).get()).data();
    if (!delivery || result.unchanged) return;
    const message = notificationFor(name, input, delivery);
    const alerts = message ? [message] : [];
    if (!delivery.kind || delivery.kind === "delivery") {
      if (name === "dispatchPartXDelivery" && input.action === "assign") {
        const alert = customerOrderAlert(delivery, delivery.orderId, "assigned");
        if (alert) alerts.push({ ...alert, tag: `delivery-${id}-assigned` });
      } else if (name === "updatePartXDelivery" && input.action === "complete" && delivery.codCollected) {
        const alert = customerOrderAlert(delivery, delivery.orderId, "codCollected");
        if (alert) alerts.push(alert);
      }
    }
    await Promise.all(alerts.map((alert) => sendNotification(database, env, id, alert)));
  }
  async function sendNotification(database, env, id, message) {
    if (!message.userId) return;
    const devices = await database.notificationDevices(message.userId);
    for (let index = 0; index < devices.length; index += 5) {
      await Promise.allSettled(devices.slice(index, index + 5).map(async (device) => {
        if (typeof device.token !== "string" || (device.activeRole && message.role && device.activeRole !== message.role)) return;
        const data = { title: message.title, body: message.body, link: message.link, tag: message.tag ?? `delivery-${id}` };
        const transport = device.platform === "android"
          ? { data: { ...data, userId: message.userId }, android: { priority: "high", ttl: "3600s", restricted_package_name: message.role === "rider" ? "com.partx.rider" : "com.partx.app" } }
          : { data, webpush: { fcm_options: { link: message.link } } };
        const response = await fetcher(`https://fcm.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/messages:send`, {
          method: "POST", headers: { Authorization: `Bearer ${await auth.accessToken(env)}`, "Content-Type": "application/json" },
          body: JSON.stringify({ message: { token: device.token, ...transport } }), signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) {
          const failure = await response.json().catch(() => ({}));
          if (failure.error?.details?.some((detail) => detail.errorCode === "UNREGISTERED")) await database.removeDevice(device.name);
          else console.warn("PartX notification provider rejected a message", response.status);
        }
      }));
    }
  }
  return {
    async fetch(request, env, context = { waitUntil: () => {} }) {
      const origin = request.headers.get("Origin");
      const allowed = (env.ALLOWED_ORIGINS ?? "https://partx.autos,https://motopart-web.vercel.app").split(",").map((item) => item.trim());
      if (origin && !allowed.includes(origin)) return json({ error: { code: "permission-denied", message: "This origin is not allowed." } }, 403);
      const cors = origin ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {};
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...cors, "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Max-Age": "600" } });
      const name = new URL(request.url).pathname.replace(/^\/+|\/+$/g, "");
      if (request.method === "GET" && ["", "health"].includes(name)) {
        try { readServiceAccount(env); return json({ service: "PartX delivery API", version: "cloudflare-v1", configuration: "present" }, 200, cors); }
        catch { return json({ service: "PartX delivery API", version: "cloudflare-v1", configuration: "required" }, 503, cors); }
      }
      if (name === "recordPartXGuestSession") {
        if (request.method !== "POST") return json({ error: { code: "invalid-argument", message: "Use POST for guest activity." } }, 405, { ...cors, Allow: "POST, OPTIONS" });
        if (!origin) return json({ error: { code: "permission-denied", message: "This origin is not allowed." } }, 403);
        try {
          if (!env.PARTX_GUEST_RATE_LIMIT) throw new DeliveryError("unavailable", "Guest activity is temporarily unavailable.");
          const key = request.headers.get("CF-Connecting-IP") || origin;
          if (!(await env.PARTX_GUEST_RATE_LIMIT.limit({ key })).success) {
            throw new DeliveryError("resource-exhausted", "Too many guest requests.");
          }
          const { sessionId } = await readInput(request, 256);
          return json({ data: await recordGuestActivity(env, sessionId) }, 200, cors);
        } catch (error) {
          if (error instanceof DeliveryError) return json({ error: { code: error.code, message: error.message } }, statuses[error.code] ?? 500, cors);
          return json({ error: { code: "unavailable", message: "Guest activity is temporarily unavailable." } }, 503, cors);
        }
      }
      if (adminEndpoints.has(name)) {
        if (request.method !== "POST") return json({ error: { code: "invalid-argument", message: "Use POST for admin and activity requests." } }, 405, { ...cors, Allow: "POST, OPTIONS" });
        try {
          const authorization = request.headers.get("Authorization");
          if (!authorization?.startsWith("Bearer ")) throw new DeliveryError("unauthenticated", "Sign in to continue.");
          const database = () => createFirestoreRest({ projectId: env.FIREBASE_PROJECT_ID, accessToken: () => auth.accessToken(env), fetcher });
          const data = await handleAdminEndpoint({ name, authorization, auth, env, database, loadProfile, readInput: () => readInput(request) });
          return json({ data }, 200, cors);
        } catch (error) {
          if (error instanceof DeliveryError) return json({ error: { code: error.code, message: error.message } }, statuses[error.code] ?? 500, cors);
          console.error("PartX admin or activity request failed", typeof error.code === "string" ? error.code : "INTERNAL");
          return json({ error: { code: "unavailable", message: "This PartX admin service is temporarily unavailable." } }, 503, cors);
        }
      }
      const payment = paymentEndpoints.has(name);
      if (!Object.hasOwn(operations, name) && name !== "updatePartXSellerOrder" && !payment && name !== "quotePartXRoute" && !trackingEndpoints.has(name)) return json({ error: { code: "not-found", message: "Delivery endpoint not found." } }, 404, cors);
      if (request.method !== "POST") return json({ error: { code: "invalid-argument", message: "Use POST for delivery actions." } }, 405, { ...cors, Allow: "POST, OPTIONS" });
      try {
        const isWebhook = name === "razorpayWebhook";
        const authorization = request.headers.get("Authorization");
        if (!isWebhook && !authorization?.startsWith("Bearer ")) throw new DeliveryError("unauthenticated", "Sign in to continue.");
        const uid = isWebhook ? null : await auth.verifyFirebaseToken(authorization.slice(7), env.FIREBASE_PROJECT_ID, name === "requestPartXAfterSale" || name === "razorpayCreateOrder");
        const input = isWebhook ? {} : await readInput(request);
        if (name === "quotePartXRoute" || trackingEndpoints.has(name)) {
          const now = Date.now();
          const limitKey = `${uid}:${name}`;
          const count = routeLimits.get(limitKey);
          if (count && count.until > now && count.used >= 30) throw new DeliveryError("resource-exhausted", "Too many tracking or route requests. Please wait a minute before retrying.");
          if (routeLimits.size > 2000) for (const [id, entry] of routeLimits) if (entry.until <= now) routeLimits.delete(id);
          routeLimits.set(limitKey, count && count.until > now ? { ...count, used: count.used + 1 } : { until: now + 60000, used: 1 });
        }
        readServiceAccount(env);
        const database = createFirestoreRest({ projectId: env.FIREBASE_PROJECT_ID, accessToken: () => auth.accessToken(env), fetcher });
        if (trackingEndpoints.has(name) && (await database.doc(`users/${uid}`).get()).data()?.riderSelfRegistered === true) {
          await auth.verifyFirebaseToken(authorization.slice(7), env.FIREBASE_PROJECT_ID, true);
        }
        const route = getRouter(env);
        const razorpay = payment ? createRazorpay(database, env, fetcher, route) : null;
        let result;
        switch (name) {
          case "updatePartXSellerOrder": result = await updateSellerOrder(database, uid, input); break;
          case "getPartXTracking": result = await createTracking(database, route, runtime).read(uid, input); break;
          case "publishPartXRiderLocation": result = await createTracking(database, route, runtime).publish(uid, input); break;
          case "quotePartXRoute": result = await createRouteQuote(database, route)(uid, input); break;
          case "razorpayAvailability": result = await razorpay.availability(uid, input); break;
          case "razorpayCreateOrder": result = await razorpay.start(uid, input); break;
          case "razorpayVerify": result = await razorpay.verify(uid, input); break;
          case "razorpayStatus": result = await razorpay.status(uid, input); break;
          case "razorpayTransferStatus": result = await razorpay.transferStatus(uid, input); break;
          case "razorpayWebhook": result = await razorpay.webhook(await readBody(request, 65536), request.headers.get("X-Razorpay-Signature")); break;
          default: result = await createRiderCore(database, { ...runtime, roadRoute: route, markUnchanged: true })[operations[name]](uid, input);
        }
        context.waitUntil(notify(database, env, name, input, result).catch(() => console.warn("PartX delivery notification could not be sent")));
        if (name === "updatePartXSellerOrder" || result.unchanged) return json({ data: { ok: true } }, 200, cors);
        return json({ data: result.newlyPaid ? { paid: true, ...(isWebhook ? { received: true } : {}) } : result }, 200, cors);
      } catch (error) {
        if (error instanceof RoutingError) return json({ error: { code: "unavailable", message: error.message } }, 503, cors);
        if (error instanceof DeliveryError) return json({ error: { code: error.code, message: error.message } }, statuses[error.code] ?? 500, cors);
        console.error("PartX delivery request failed", typeof error.code === "string" ? error.code : "INTERNAL");
        return json({ error: { code: "unavailable", message: payment ? "The payment service is temporarily unavailable. Please try again." : "The delivery service is temporarily unavailable. Please try again." } }, 503, cors);
      }
    },
  };
}

export default createWorker();

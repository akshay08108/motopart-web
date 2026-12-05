import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { before, beforeEach, after, test } from "node:test";
import { createRequire } from "node:module";
import { createWorker, PartXAdminActivity } from "./worker.js";
import { createFirestoreRest } from "./firestore-rest.js";

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error("Worker tests require the local Firestore emulator.");
const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const { initializeApp, deleteApp } = require("firebase-admin/app");
const { getFirestore, Timestamp } = require("firebase-admin/firestore");
const projectId = "demo-partx-worker-rest";
const app = initializeApp({ projectId }, "worker-tests"); const db = getFirestore(app);
const point = { address: "Hill Road, Bandra West, Mumbai 400050", latitude: 19.06, longitude: 72.83 };
const origin = "https://motopart-web.vercel.app";
let privateKey, publicJwk, env, worker;
let gatewayOrder, gatewayPayment, gatewayTransfer, gatewayCreates;
let routeBroken = false;
let databaseRequests = 0; let notifications = []; let abortNextCommit = false;
const pending = [];

function b64(bytes) { return Buffer.from(bytes).toString("base64url"); }
async function token(uid, extra = {}, headerExtra = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64(JSON.stringify({ alg: "RS256", kid: "local-test", typ: "JWT", ...headerExtra }));
  const payload = b64(JSON.stringify({ aud: projectId, iss: `https://securetoken.google.com/${projectId}`, sub: uid, exp: now + 3600, iat: now, auth_time: now, ...extra }));
  const input = `${header}.${payload}`;
  return `${input}.${b64(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(input)))}`;
}
async function testFetch(url, options = {}) {
  if (url === "https://api.heigit.org/openrouteservice/v2/directions/driving-car/geojson") {
    if (routeBroken) return new Response("", { status: 503 });
    const coordinates = JSON.parse(options.body).coordinates;
    return Response.json({features:[{properties:{summary:{distance:5000,duration:600}},geometry:{type:"LineString",coordinates}}]});
  }
  if (url === "https://api.heigit.org/openrouteservice/v2/directions/driving-car/json") return Response.json({ routes: [{ summary: { distance: 5000, duration: 600 } }] });
  if (url === "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com") return Response.json({ keys: [publicJwk] }, { headers: { "cache-control": "max-age=3600" } });
  if (url === "https://oauth2.googleapis.com/token") {
    const claims = JSON.parse(Buffer.from(new URLSearchParams(options.body).get("assertion").split(".")[1], "base64url"));
    assert.equal(claims.aud, "https://oauth2.googleapis.com/token");
    assert.ok(claims.scope.includes("auth/datastore"));
    return Response.json({ access_token: "owner", expires_in: 3600 });
  }
  if (url.startsWith("https://firestore.googleapis.com/v1/")) {
    databaseRequests++;
    if (abortNextCommit && url.endsWith(":commit")) { abortNextCommit = false; return Response.json({ error: { status: "ABORTED" } }, { status: 409 }); }
    return fetch(url.replace("https://firestore.googleapis.com", `http://${process.env.FIRESTORE_EMULATOR_HOST}`), options);
  }
  if (url.startsWith("https://fcm.googleapis.com/")) { notifications.push(JSON.parse(options.body)); return Response.json({ name: "test-message" }); }
  if (url.startsWith("https://api.razorpay.com/v1/")) {
    const path = new URL(url).pathname;
    assert.equal(options.headers.Authorization, "Basic " + Buffer.from("rzp_test_fixture:checkout-secret").toString("base64"));
    if (path === "/v1/orders" && options.method === "POST") {
      gatewayCreates++;
      if (gatewayOrder) return Response.json({ error: { description: "Duplicate request" } }, { status: 400 });
      const input = JSON.parse(options.body);
      gatewayOrder = { ...input, id: "order_fixture" };
      return Response.json(gatewayOrder);
    }
    if (path === "/v1/orders") return Response.json({ items: gatewayOrder ? [{ ...gatewayOrder, transfers: { items: gatewayTransfer ? [gatewayTransfer] : [] } }] : [] });
    if (path === "/v1/payments/pay_fixture") return Response.json(gatewayPayment);
    if (path === "/v1/orders/order_fixture/payments") return Response.json({ items: gatewayPayment ? [gatewayPayment] : [] });
  }
  throw new Error("Unexpected external request in Worker test");
}
before(async () => {
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  privateKey = pair.privateKey;
  publicJwk = { ...await crypto.subtle.exportKey("jwk", pair.publicKey), kid: "local-test" };
  const pem = `-----BEGIN PRIVATE KEY-----\n${Buffer.from(await crypto.subtle.exportKey("pkcs8", privateKey)).toString("base64")}\n-----END PRIVATE KEY-----\n`;
  env = { OPENROUTESERVICE_API_KEY: "routing-fixture", FIREBASE_PROJECT_ID: projectId, ALLOWED_ORIGINS: origin, FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ project_id: projectId, client_email: `partx-delivery@${projectId}.iam.gserviceaccount.com`, private_key: pem }) };
});
beforeEach(async () => {
  await Promise.all(pending.splice(0));
  for (const name of ["users", "riders", "stores", "orders", "products", "paymentReferences", "razorpayOrders", "deliveries", "deliverySecrets", "notificationDevices", "tickets", "adminPaymentReviews", "riderPayouts"]) await db.recursiveDelete(db.collection(name));
  gatewayOrder = gatewayPayment = gatewayTransfer = null; gatewayCreates = 0;
  databaseRequests = 0; notifications = []; abortNextCommit = false; routeBroken = false; worker = createWorker({ fetcher: testFetch });
  const order = { customerId: "customer", sellerId: "seller", storeId: "store", customer: { name: "Customer", phone: "+919999999999" }, status: "Packed", stage: "Preparing", orderStatus: "PLACED", paymentStatus: "PAYMENT_DUE", paymentMethod: "cod", fulfilment: "delivery", totalAmount: 199, total: 199, deliveryLocation: point, items: [{ productName: "Filter", partNumber: "F1", quantity: 2 }, { productName: "Oil", partNumber: "O1", quantity: 1 }] };
  await Promise.all([
    ...[["seller", "seller"], ["rider", "rider"], ["other-rider", "rider"], ["customer", "customer"], ["other-customer", "customer"]].map(([id, role]) => db.doc(`users/${id}`).set({ roles: [role] })),
    db.doc("riders/rider").set({ active: true, online: true, name: "Rider", phone: "+918888888888", lastSeenAt: Timestamp.now(), activeDeliveryId: null, earningsPolicy: { amountPaise: 5000, payer: "store" } }),
    db.doc("stores/store").set({ ownerId: "seller", name: "Test store", location: point }),
    db.doc("orders/order").set(order), db.doc("orders/other-order").set(order),
    ...["customer", "seller", "rider"].map((id) => db.doc(`notificationDevices/${id}`).set({ userId: id, token: `${id}-local-test-notification-token` })),
  ]);
});
after(async () => { await Promise.all(pending); await db.terminate(); await deleteApp(app); });
async function call(name, uid, data, extra = {}, config = env) {
  const response = await worker.fetch(new Request(`https://delivery.test/${name}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin, ...(uid ? { Authorization: `Bearer ${await token(uid, extra)}` } : {}) }, body: JSON.stringify({ data }) }), config, { waitUntil: (promise) => pending.push(promise) });
  return { status: response.status, body: await response.json() };
}
async function assigned() {
  const response = await call("dispatchPartXDelivery", "seller", { action: "assign", orderId: "order", riderId: "rider" });
  assert.equal(response.status, 200, JSON.stringify(response.body)); return response.body.data.deliveryId;
}
async function pickedUp() {
  const deliveryId = await assigned();
  assert.equal((await call("updatePartXDelivery", "rider", { action: "accept", deliveryId })).status, 200);
  assert.equal((await call("updatePartXDelivery", "rider", { action: "pickup", deliveryId })).status, 200);
  return deliveryId;
}

test("HTTP boundary rejects missing, expired, forged and wrong-project tokens before database access", async () => {
  assert.equal((await call("dispatchPartXDelivery", null, {})).status, 401);
  for (const claims of [{ exp: 1 }, { aud: "other-project" }, { iss: "https://attacker.test" }, { auth_time: Math.floor(Date.now() / 1000) + 1000 }]) assert.equal((await call("dispatchPartXDelivery", "seller", {}, claims)).status, 401);
  const valid = await token("seller");
  const forged = `${valid.slice(0, valid.lastIndexOf(".") + 1)}${"A".repeat(342)}`;
  const response = await worker.fetch(new Request("https://delivery.test/dispatchPartXDelivery", { method: "POST", headers: { Authorization: `Bearer ${forged}`, "Content-Type": "application/json" }, body: "{}" }), env);
  assert.equal(response.status, 401); assert.equal(databaseRequests, 0);
});

test("health, CORS, methods and input limits fail safely without exposing credentials", async () => {
  const missing = await worker.fetch(new Request("https://delivery.test/health"), { ...env, FIREBASE_SERVICE_ACCOUNT: "" });
  assert.equal(missing.status, 503); assert.equal((await missing.json()).configuration, "required");
  const healthy = await worker.fetch(new Request("https://delivery.test/health", { headers: { Origin: origin } }), env);
  assert.equal(healthy.status, 200); assert.equal(healthy.headers.get("Access-Control-Allow-Origin"), origin);
  const preflight = await worker.fetch(new Request("https://delivery.test/updatePartXDelivery", { method: "OPTIONS", headers: { Origin: origin } }), env); assert.equal(preflight.status, 204);
  const blocked = await worker.fetch(new Request("https://delivery.test/health", { headers: { Origin: "https://attacker.test" } }), env); assert.equal(blocked.status, 403);
  assert.equal((await worker.fetch(new Request("https://delivery.test/dispatchPartXDelivery"), env)).status, 405);
  const huge = await call("dispatchPartXDelivery", "seller", { reason: "a".repeat(9000) }); assert.equal(huge.status, 400);
  assert.equal(databaseRequests, 0);
});

test("REST transactions deliver an order with OTP, exact server time, COD collection and notifications", async () => {
  await db.doc("notificationDevices/customer-android").set({ userId: "customer", token: "customer-android-notification-token", platform: "android" });
  const deliveryId = await pickedUp();
  const customerCode = await call("getPartXDeliveryCode", "customer", { deliveryId }); assert.equal(customerCode.status, 200);
  const { code } = customerCode.body.data;
  assert.equal((await call("getPartXDeliveryCode", "other-customer", { deliveryId })).status, 403);
  assert.equal((await call("updatePartXDelivery", "other-rider", { action: "complete", deliveryId, code, codCollected: true })).status, 403);
  assert.equal((await call("updatePartXDelivery", "rider", { action: "complete", deliveryId, code })).status, 409);
  assert.equal((await call("updatePartXDelivery", "rider", { action: "complete", deliveryId, code, codCollected: true })).status, 200);
  const order = (await db.doc("orders/order").get()).data(); const delivery = (await db.doc(`deliveries/${deliveryId}`).get()).data();
  assert.equal(order.stage, "Delivered"); assert.equal(order.codCollected, true);
  assert.ok(order.deliveredAt.toMillis() > Date.now() - 10000); assert.equal(order.deliveredAt.toMillis(), delivery.deliveredAt.toMillis());
  assert.equal((await db.doc("riders/rider").get()).data().activeDeliveryId, null);
  const earnings = (await db.doc(`deliveries/${deliveryId}`).get()).data().earnings;
  assert.equal(earnings.amountPaise, 5000); assert.equal(earnings.status, "EARNED"); assert.ok(earnings.earnedAt.toMillis());
  assert.equal((await db.doc(`deliverySecrets/${deliveryId}`).get()).exists, false);
  await Promise.all(pending.splice(0)); assert.ok(notifications.some((message) => message.message.token.startsWith("rider-")));
  assert.ok(notifications.some((message) => message.message.data.title.includes("delivered")));
  const delivered = notifications.map(({ message }) => message).filter(({ data }) => data.title.includes("delivered"));
  const android = delivered.find(({ token }) => token === "customer-android-notification-token");
  const web = delivered.find(({ token }) => token === "customer-local-test-notification-token");
  assert.equal(android?.data.userId, "customer");
  assert.equal(android?.data.link, "/orders/order");
  assert.equal(android?.android.priority, "high");
  assert.equal(web?.data.userId, undefined);
  assert.equal(web?.webpush.fcm_options.link, "/orders/order");
  assert.ok(notifications.every((message) => !JSON.stringify(message).includes(code)));
});

test("seller order milestones send one push per actual transition only to the customer", async () => {
  await db.doc("orders/order").update({ status: "New", stage: "Confirmed", fulfilment: "delivery" });
  await db.doc("notificationDevices/customer").update({ platform: "android", activeRole: "customer" });
  const update = (actor, status) => call("updatePartXSellerOrder", actor, { action: "updateStatus", orderId: "order", status });
  assert.equal((await update("other-customer", "Accepted")).status, 403);
  assert.equal((await update("seller", "Delivered")).status, 409);
  for (const stage of ["Accepted", "Packing", "Packed", "Dispatched", "Delivered"]) {
    assert.equal((await update("seller", stage)).status, 200);
    assert.equal((await update("seller", stage)).status, 200);
  }
  await Promise.all(pending.splice(0));
  assert.equal((await db.doc("orders/order").get()).data().stage, "Delivered");
  assert.deepEqual(notifications.map(({ message }) => message.data.title).sort(), [
    "Seller accepted your order", "Your order is being prepared", "Your order is packed",
    "Your order was handed to the courier", "Your PartX order was delivered",
  ].sort());
  assert.ok(notifications.every(({ message }) => message.token === "customer-local-test-notification-token"
    && message.data.userId === "customer" && message.data.link === "/orders/order"
    && message.android.restricted_package_name === "com.partx.app"));
  assert.equal(new Set(notifications.map(({ message }) => message.data.tag)).size, 5);
});

test("seller payment confirmation is atomic and sends one push after stock is committed", async () => {
  await Promise.all([
    db.doc("orders/order").update({
      paymentMethod: "upi", paymentStatus: "PAYMENT_SUBMITTED", orderStatus: "PAYMENT_VERIFICATION_PENDING",
      upiTransactionReference: "123456789012", items: [{ productId: "filter", quantity: 1 }, { productId: "filter", quantity: 2 }],
    }),
    db.doc("paymentReferences/123456789012").set({ storeId: "store", orderId: "order", status: "PAYMENT_SUBMITTED" }),
    db.doc("products/filter").set({ stock: 2, storeId: "store" }),
  ]);
  const confirm = (actor) => call("updatePartXSellerOrder", actor, { action: "confirmPayment", orderId: "order" });
  assert.equal((await confirm("customer")).status, 403);
  assert.equal((await confirm("seller")).status, 409);
  assert.equal((await db.doc("orders/order").get()).data().paymentStatus, "PAYMENT_SUBMITTED");
  assert.equal((await db.doc("products/filter").get()).data().stock, 2);
  assert.equal(notifications.length, 0);
  await db.doc("products/filter").update({ stock: 3 });
  assert.equal((await confirm("seller")).status, 200);
  assert.equal((await confirm("seller")).status, 200);
  await Promise.all(pending.splice(0));
  assert.equal((await db.doc("products/filter").get()).data().stock, 0);
  assert.equal((await db.doc("paymentReferences/123456789012").get()).data().status, "PAID");
  assert.equal((await db.doc("orders/order").get()).data().paymentStatus, "PAID");
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].message.data.title, "Payment confirmed");
  assert.doesNotMatch(JSON.stringify(notifications[0]), /123456789012/);
});

test("a new assignment notifies the assigned native rider and the customer", async () => {
  await db.doc("notificationDevices/rider").update({ platform: "android", activeRole: "rider" });
  await assigned();
  await Promise.all(pending.splice(0));
  const riderAlert = notifications.find(({ message }) => message.data.title === "New PartX delivery assignment")?.message;
  assert.equal(riderAlert?.token, "rider-local-test-notification-token");
  assert.equal(riderAlert?.data.userId, "rider");
  assert.equal(riderAlert?.data.link, "/rider");
  assert.equal(riderAlert?.android.restricted_package_name, "com.partx.rider");
  assert.ok(notifications.some(({ message }) => message.data.title === "PartX rider assigned" && message.token.startsWith("customer-")));
});

test("REST retry handles aborted commits without partial or duplicate assignments", async () => {
  abortNextCommit = true; const deliveryId = await assigned();
  assert.equal((await db.collection("deliveries").get()).size, 1);
  assert.equal((await db.doc("riders/rider").get()).data().activeDeliveryId, deliveryId);
  assert.equal((await call("dispatchPartXDelivery", "seller", { action: "assign", orderId: "other-order", riderId: "rider" })).status, 409);
  assert.equal((await call("dispatchPartXDelivery", "customer", { action: "assign", orderId: "other-order", riderId: "rider" })).status, 403);
});

test("REST OTP failures persist the lockout; cancel and return delete private delivery state", async () => {
  const deliveryId = await pickedUp(); const response = await call("getPartXDeliveryCode", "customer", { deliveryId });
  const wrong = response.body.data.code === "111111" ? "222222" : "111111";
  for (let index = 0; index < 5; index++) assert.equal((await call("updatePartXDelivery", "rider", { action: "complete", deliveryId, code: wrong, codCollected: true })).status, 400);
  assert.equal((await db.doc(`deliverySecrets/${deliveryId}`).get()).data().attempts, 5);
  assert.equal((await call("updatePartXDelivery", "rider", { action: "complete", deliveryId, code: response.body.data.code, codCollected: true })).status, 429);
  await call("updatePartXDelivery", "rider", { action: "issue", deliveryId, reason: "Customer unavailable at this address" });
  assert.equal((await call("dispatchPartXDelivery", "seller", { action: "returned", deliveryId, reason: "All parts received back" })).status, 200);
  assert.equal((await db.doc("orders/order").get()).data().status, "Packed");
  assert.equal((await db.doc(`deliverySecrets/${deliveryId}`).get()).exists, false);
  const next = await assigned();
  assert.equal((await call("dispatchPartXDelivery", "seller", { action: "cancel", deliveryId: next, reason: "Rider unavailable now" })).status, 200);
});

test("concurrent REST assignment transactions reserve each rider once", async () => {
  const results = await Promise.all([call("dispatchPartXDelivery", "seller", { action: "assign", orderId: "order", riderId: "rider" }), call("dispatchPartXDelivery", "seller", { action: "assign", orderId: "other-order", riderId: "rider" })]);
  assert.equal(results.filter((response) => response.status === 200).length, 1);
  assert.equal((await db.collection("deliveries").get()).size, 1);
});

test("REST adapter preserves scalar, nested, array and timestamp fields", async () => {
  const adapter = createFirestoreRest({ projectId, accessToken: async () => "owner", fetcher: testFetch });
  const stored = (await adapter.doc("orders/order").get()).data();
  assert.equal(stored.items[0].quantity, 2); assert.equal(stored.deliveryLocation.latitude, 19.06);
  assert.equal((await adapter.doc("orders/missing").get()).exists, false);
});


test("a verified customer can request a return and an exchange, each with its own ride and matching earnings", async () => {
  const originalDelivery = await pickedUp();
  const originalCode = (await call("getPartXDeliveryCode", "customer", { deliveryId: originalDelivery })).body.data.code;
  assert.equal((await call("updatePartXDelivery", "rider", { action: "complete", deliveryId: originalDelivery, code: originalCode, codCollected: true })).status, 200);
  const orderRef = db.doc("orders/order");
  const originalOrder = (await orderRef.get()).data();
  await orderRef.update({ items: [{ ...originalOrder.items[0], returnable: true }, { ...originalOrder.items[1], replaceable: true }] });
  const tracking = new Set([(await db.doc(`deliveries/${originalDelivery}`).get()).data().trackingId]);
  const create = (kind, itemIndex, verified = true, user = "customer") =>
    call("requestPartXAfterSale", user, { orderId: "order", itemIndex, kind, reason: "Wrong fitment" }, { email_verified: verified });
  assert.equal((await create("return", 0, false)).status, 403);
  assert.equal((await create("return", 0, true, "other-customer")).status, 403);
  assert.equal((await create("replacement", 0)).status, 409);
  await orderRef.update({ deliveredAt: Timestamp.fromMillis(Date.now() - 49 * 3600000) });
  assert.equal((await create("return", 0)).status, 409);
  await orderRef.update({ deliveredAt: originalOrder.deliveredAt });

  for (const [index, kind] of ["return", "replacement"].entries()) {
    const requested = await create(kind, index);
    assert.equal(requested.status, 200, JSON.stringify(requested.body));
    const requestId = requested.body.data.requestId;
    assert.equal((await create(kind, index)).body.data.requestId, requestId);
    const assignment = await call("dispatchPartXDelivery", "seller", { action: "assign", orderId: "order", riderId: "rider", requestId });
    assert.equal(assignment.status, 200, JSON.stringify(assignment.body));
    const deliveryId = assignment.body.data.deliveryId;
    const rideRef = db.doc(`deliveries/${deliveryId}`);
    const ride = (await rideRef.get()).data();
    assert.equal(ride.kind, kind);
    assert.equal(ride.codAmount, 0);
    assert.equal(ride.earnings.amountPaise, 5000);
    assert.ok(!tracking.has(ride.trackingId));
    tracking.add(ride.trackingId);
    const act = (action, more = {}) => call("updatePartXDelivery", "rider", { deliveryId, action, ...more });
    const getCode = (user, storeReceipt = false) => call("getPartXDeliveryCode", user, { deliveryId, storeReceipt });
    assert.equal((await act("accept")).status, 200);
    if (kind === "return") {
      const code = (await getCode("customer")).body.data.code;
      assert.equal((await act("pickup", { code })).status, 200);
    } else {
      assert.notEqual(ride.pickupId, ride.trackingId);
      assert.ok(ride.pickupId.startsWith("PX-PICKUP-"));
      assert.equal((await act("pickup")).status, 200);
      const code = (await getCode("customer")).body.data.code;
      assert.equal((await act("complete", { code })).status, 409);
      assert.equal((await act("exchange", { code, handoverConfirmed: true })).status, 200);
    }
    assert.equal((await getCode("customer")).status, 409);
    const receipt = await getCode("seller", true);
    assert.equal(receipt.status, 200, JSON.stringify(receipt.body));
    assert.equal((await act("complete", { code: receipt.body.data.code })).status, 200);
    assert.equal((await rideRef.get()).data().earnings.status, "EARNED");
    assert.equal((await orderRef.collection("afterSales").doc(requestId).get()).data().state, "COMPLETED");
    assert.equal((await orderRef.get()).data().riderDeliveryId, originalDelivery);
    assert.equal((await orderRef.get()).data().deliveredAt.toMillis(), originalOrder.deliveredAt.toMillis());
  }
  assert.equal(tracking.size, 3);
});

const checkoutId = "PX-TEST-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const signed = (secret, value) => createHmac("sha256", secret).update(value).digest("hex");

test("Razorpay Test Mode prices from Firestore, verifies capture once, alerts the seller and dispatches without COD or earnings", async () => {
  const config = { ...env, RAZORPAY_TEST_KEY_ID: "rzp_test_fixture", RAZORPAY_TEST_KEY_SECRET: "checkout-secret",
    RAZORPAY_TEST_WEBHOOK_SECRET: "webhook-secret", RAZORPAY_TEST_CUSTOMERS: "customer", RAZORPAY_TEST_STORES: "store",
    RAZORPAY_TEST_LINKED_ACCOUNTS: '{"store":"acc_fixture"}' };
  await Promise.all([
    db.doc("users/customer").update({ activeRole: "customer" }),
    db.doc("orders/order").update({ deliveryPricingV1: true }),
    db.doc("orders/other-order").update({ deliveryPricingV1: true }),
    db.doc("users/customer/deliveryLocations/default").set(point),
    db.doc("stores/store").update({ status: "approved" }),
    db.doc("products/filter").set({ name: "Filter", partNumber: "F1", storeId: "store", sellerId: "seller", status: "published", stock: 5, sellingPrice: 249.95 }),
  ]);
  const invoke = (name, uid, data, verified = true) => call(name, uid, data, { email_verified: verified }, config);
  const begin = { orderId: checkoutId, storeId: "store", fulfilment: "delivery", items: [{ productId: "filter", quantity: 2 }], expectedAmount: 49990 };
  assert.deepEqual((await invoke("razorpayAvailability", "seller", { storeId: "store" })).body.data, { enabled: true, route: true });
  assert.equal((await invoke("razorpayAvailability", "other-customer", { storeId: "store" })).body.data.enabled, false);
  assert.equal((await invoke("razorpayCreateOrder", "customer", begin, false)).status, 403);
  assert.equal((await invoke("razorpayCreateOrder", "other-customer", begin)).status, 403);
  assert.equal((await invoke("razorpayCreateOrder", "customer", { ...begin, expectedAmount: 100 })).status, 409);
  assert.equal((await invoke("razorpayCreateOrder", "customer", { ...begin, items: [{ productId: "filter", quantity: 6 }] })).status, 409);
  const start = await invoke("razorpayCreateOrder", "customer", begin);
  assert.equal(start.status, 200, JSON.stringify(start.body));
  assert.equal(start.body.data.amount, 49990);
  assert.deepEqual(gatewayOrder.transfers, [{ account: "acc_fixture", amount: 49990, currency: "INR" }]);
  assert.equal((await invoke("razorpayCreateOrder", "customer", begin)).body.data.razorpayOrderId, "order_fixture");
  assert.equal(gatewayCreates, 1);
  assert.equal((await invoke("razorpayCreateOrder", "customer", { ...begin, expectedAmount: 50000 })).status, 409);
  await db.doc("users/customer/deliveryLocations/default").update({ address: "A different saved street address" });
  assert.equal((await invoke("razorpayCreateOrder", "customer", begin)).status, 409);
  const ref = db.doc(`orders/${checkoutId}`);
  assert.equal((await ref.get()).data().orderStatus, "PAYMENT_PENDING");
  assert.equal((await db.doc("users/customer/deliveryOffer/first").get()).exists, false);
  const verify = { orderId: checkoutId, paymentId: "pay_fixture", signature: signed("checkout-secret", "order_fixture|pay_fixture") };
  assert.equal((await invoke("razorpayVerify", "customer", { ...verify, signature: "0".repeat(64) })).status, 403);
  assert.equal((await invoke("razorpayVerify", "other-customer", verify)).status, 404);
  gatewayPayment = { id: "pay_fixture", order_id: "order_fixture", currency: "INR", amount: 49990, amount_refunded: 0, captured: false, status: "authorized" };
  assert.deepEqual((await invoke("razorpayVerify", "customer", verify)).body.data, { paid: false });
  gatewayPayment = { ...gatewayPayment, captured: true, status: "captured", amount: 100 };
  assert.equal((await invoke("razorpayVerify", "customer", verify)).status, 409);
  gatewayPayment.amount = 49990;
  const event = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: gatewayPayment } } });
  const webhook = (signature) => worker.fetch(new Request("https://delivery.test/razorpayWebhook", {
    method: "POST", headers: { "X-Razorpay-Signature": signature }, body: event,
  }), config, { waitUntil: (promise) => pending.push(promise) });
  assert.equal((await webhook("0".repeat(64))).status, 403);
  const signature = signed("webhook-secret", event);
  assert.equal((await webhook(signature)).status, 200);
  assert.equal((await webhook(signature)).status, 200);
  assert.deepEqual((await invoke("razorpayVerify", "customer", verify)).body.data, { paid: true });
  assert.equal((await ref.get()).data().orderStatus, "PLACED");
  assert.equal((await db.doc("products/filter").get()).data().stock, 5);
  await Promise.all(pending.splice(0));
  assert.equal(notifications.filter((item) => item.message.data.title === "Razorpay test order ready to pack").length, 1);

  gatewayTransfer = { id: "trf_fixture", recipient: "acc_fixture", amount: 49990, currency: "INR", status: "processed" };
  assert.deepEqual((await invoke("razorpayTransferStatus", "seller", { orderId: checkoutId })).body.data, { status: "processed" });
  assert.equal((await invoke("razorpayTransferStatus", "other-customer", { orderId: checkoutId })).status, 404);
  await ref.update({ status: "Packed", stage: "Preparing" });
  const assignment = await call("dispatchPartXDelivery", "seller", { action: "assign", orderId: checkoutId, riderId: "rider" });
  assert.equal(assignment.status, 200, JSON.stringify(assignment.body));
  const deliveryId = assignment.body.data.deliveryId;
  const deliveryRef = db.doc(`deliveries/${deliveryId}`);
  const job = (await deliveryRef.get()).data();
  assert.equal(job.razorpayTest, true);
  assert.equal(job.codAmount, 0);
  assert.equal(job.earnings, null);
  assert.equal((await call("updatePartXDelivery", "rider", { action: "accept", deliveryId })).status, 200);
  assert.equal((await call("updatePartXDelivery", "rider", { action: "pickup", deliveryId })).status, 200);
  const { code } = (await call("getPartXDeliveryCode", "customer", { deliveryId })).body.data;
  assert.equal((await call("updatePartXDelivery", "rider", { action: "complete", deliveryId, code })).status, 200);
  assert.equal((await deliveryRef.get()).data().earnings, null);
  assert.equal((await ref.get()).data().stage, "Delivered");
});

 test("road quote HTTP endpoint verifies roles, owner and coordinates and never exposes the key", async () => {
  await db.doc("stores/store").update({status:"approved"});
  const quote = await call("quotePartXRoute", "customer", {storeId:"store", fulfilment:"delivery", destination:point});
  assert.equal(quote.status,200,JSON.stringify(quote.body));
  assert.equal(quote.body.data.distanceMeters,5000);
  assert.equal(JSON.stringify(quote.body).includes("routing-fixture"),false);
  assert.equal((await call("quotePartXRoute", null, {})).status,401);
  assert.equal((await call("quotePartXRoute", "other-customer", {orderId:"order"})).status,403);
  const invalid = await call("quotePartXRoute", "customer", {storeId:"store", fulfilment:"delivery", destination:{latitude:999,longitude:0}});
  assert.equal(invalid.status,503);
  const owned = await call("quotePartXRoute", "seller", {orderId:"order"});
  assert.equal(owned.status,200);assert.equal(owned.body.data.returnDistanceMeters,5000);
 });


test("tracking receives confirmed GPS, serves only participants, keeps road geometry independent from earnings and sends no alerts", async () => {
  const deliveryId = await pickedUp();
  await Promise.all(pending.splice(0)); notifications = [];
  const fix = { deliveryId, latitude:19.061, longitude:72.835, accuracy:20, capturedAt:Date.now() };
  assert.equal((await call("publishPartXRiderLocation", null, fix)).status,401);
  assert.equal((await call("publishPartXRiderLocation", "other-rider", fix)).status,403);
  assert.equal((await call("publishPartXRiderLocation", "customer", fix)).status,403);
  const shared = await call("publishPartXRiderLocation", "rider", fix);
  assert.equal(shared.status,200,JSON.stringify(shared.body)); assert.ok(shared.body.data.sharedAt > Date.now()-10000);
  const stored = (await db.doc(`deliveries/${deliveryId}/location/current`).get()).data();
  assert.equal(stored.latitude,fix.latitude);assert.equal(stored.riderId,"rider");assert.ok(stored.updatedAt.toMillis());
  const before = (await db.doc(`deliveries/${deliveryId}`).get()).data().earnings;
  for (const uid of ["customer","seller","rider"]) {
    const read = await call("getPartXTracking",uid,{deliveryId,includeRoute:true});
    assert.equal(read.status,200,JSON.stringify(read.body));assert.equal(read.body.data.position.latitude,fix.latitude);
    assert.equal(read.body.data.routeFromRider,true);assert.deepEqual(read.body.data.route.geometry[0],[fix.longitude,fix.latitude]);
    assert.equal(read.body.data.code,undefined);assert.equal(read.body.data.customer,undefined);
  }
  assert.equal((await call("getPartXTracking","other-customer",{deliveryId})).status,403);
  assert.equal((await call("getPartXTracking","other-rider",{deliveryId})).status,403);
  assert.equal((await call("getPartXTracking",null,{deliveryId})).status,401);
  assert.deepEqual((await db.doc(`deliveries/${deliveryId}`).get()).data().earnings,before);
  const throttled=await call("publishPartXRiderLocation","rider",{...fix,latitude:19.062,capturedAt:Date.now()});
  assert.equal(throttled.status,200);assert.equal(throttled.body.data.sharedAt,stored.updatedAt.toMillis());
  assert.equal((await db.doc(`deliveries/${deliveryId}/location/current`).get()).data().latitude,fix.latitude);
  await Promise.all(pending.splice(0));assert.equal(notifications.length,0);
});
test("tracking handles route failure, coarse/stale fixes and closed rides without inventing live GPS", async () => {
  const deliveryId=await pickedUp();
  const first=await call("getPartXTracking","customer",{deliveryId,includeRoute:true});
  assert.equal(first.status,200);assert.equal(first.body.data.position,null);assert.equal(first.body.data.routeFromRider,false);
  await db.doc(`deliveries/${deliveryId}/location/current`).set({riderId:"rider",latitude:19.062,longitude:72.836,accuracy:700,updatedAt:Timestamp.now()});
  const coarse=await call("getPartXTracking","customer",{deliveryId,includeRoute:true});
  assert.equal(coarse.body.data.position.accuracy,700);assert.equal(coarse.body.data.routeFromRider,false);
  await db.doc(`deliveries/${deliveryId}/location/current`).update({accuracy:20,updatedAt:Timestamp.fromMillis(Date.now()-60000)});
  const stale=await call("getPartXTracking","customer",{deliveryId,includeRoute:true});assert.equal(stale.body.data.routeFromRider,false);
  await db.doc(`deliveries/${deliveryId}/location/current`).update({latitude:19.063,updatedAt:Timestamp.now()});
  routeBroken=true;
  const failed=await call("getPartXTracking","customer",{deliveryId,includeRoute:true});
  assert.equal(failed.status,200);assert.equal(failed.body.data.position.latitude,19.063);assert.match(failed.body.data.routeError,/unavailable/);
  await db.doc(`deliveries/${deliveryId}`).update({state:"DELIVERED"});
  const ended=await call("getPartXTracking","customer",{deliveryId,includeRoute:true});assert.equal(ended.body.data.position,null);assert.equal(ended.body.data.route,undefined);
  assert.equal((await call("publishPartXRiderLocation","rider",{deliveryId,latitude:19,longitude:72,accuracy:20,capturedAt:Date.now()})).status,409);
});
test("customers see recorded distance during the ride and only the total after delivery", async () => {
  const deliveryId = await pickedUp();
  const current = db.doc(`deliveries/${deliveryId}/location/current`);
  const progress = db.doc(`deliveries/${deliveryId}/location/progress`);
  const fix = { deliveryId, latitude: 19.06, longitude: 72.83, accuracy: 12, capturedAt: Date.now() - 12000 };
  assert.equal((await call("publishPartXRiderLocation", "rider", fix)).status, 200);
  await current.update({ updatedAt: Timestamp.fromMillis(Date.now() - 10000) });
  const second = { ...fix, latitude: 19.061, capturedAt: Date.now() };
  assert.equal((await call("publishPartXRiderLocation", "rider", second)).status, 200);
  const live = await call("getPartXTracking", "customer", { deliveryId });
  assert.equal(live.status, 200);
  assert.equal(live.body.data.progress.coveredMeters, 111);
  assert.equal(live.body.data.progress.trail.length, 2);
  const code = (await call("getPartXDeliveryCode", "customer", { deliveryId })).body.data.code;
  const completed = await call("updatePartXDelivery", "rider", { action: "complete", deliveryId, code, codCollected: true });
  assert.equal(completed.status, 200, JSON.stringify(completed.body));
  const delivered = (await db.doc(`deliveries/${deliveryId}`).get()).data();
  assert.equal(delivered.gpsDistanceMeters, 111);
  assert.equal((await progress.get()).exists, false);
  assert.equal((await current.get()).exists, false);
  const closed = await call("getPartXTracking", "customer", { deliveryId });
  assert.deepEqual(closed.body.data, { state: "DELIVERED", position: null });
});
test("location publishing validates GPS, pickup, rider status and self-registration email verification", async () => {
  const deliveryId=await assigned();const fix={deliveryId,latitude:19,longitude:72,accuracy:25,capturedAt:Date.now()};
  assert.equal((await call("publishPartXRiderLocation","rider",fix)).status,409);
  await call("updatePartXDelivery","rider",{action:"accept",deliveryId});await call("updatePartXDelivery","rider",{action:"pickup",deliveryId});
  for(const change of [{latitude:91},{longitude:-181},{accuracy:1001},{accuracy:-1},{capturedAt:Date.now()-60000},{capturedAt:Date.now()+60000},{deliveryId:"../users/customer"}]) assert.equal((await call("publishPartXRiderLocation","rider",{...fix,...change})).status,400);
  await db.doc("riders/rider").update({active:false});
  assert.equal((await call("publishPartXRiderLocation","rider",fix)).status,403);
  assert.equal((await call("getPartXTracking","rider",{deliveryId})).status,403);
  await db.doc("riders/rider").update({active:true});await db.doc("users/rider").update({riderSelfRegistered:true});
  assert.equal((await call("publishPartXRiderLocation","rider",fix)).status,403);
  assert.equal((await call("getPartXTracking","rider",{deliveryId})).status,403);
  assert.equal((await call("publishPartXRiderLocation","rider",fix,{email_verified:true})).status,200);
  await db.doc("riders/rider").update({activeDeliveryId:"different-ride"});
  assert.equal((await call("publishPartXRiderLocation","rider",fix,{email_verified:true})).status,403);
});

const owner = "partx-owner";
const verified = { email_verified: true };

test("only the configured and verified Firebase identity can read admin data", async () => {
  const config = { ...env, PARTX_ADMIN_UID: owner };
  const read = (uid, claims, settings = config) => call("partxAdmin", uid, { view: "session" }, claims, settings);
  assert.equal((await read(null, {})).status, 401);
  for (const uid of ["customer", "seller", "rider"]) assert.equal((await read(uid, { ...verified, admin: true })).status, 403);
  assert.equal((await read(owner, {})).body.error.code, "admin-unverified-email");
  assert.equal((await read(owner, verified, env)).status, 403);
  assert.equal((await read(owner, { ...verified, aud: "another-project" })).status, 401);
  assert.deepEqual(await read(owner, verified), { status: 200, body: { data: { owner: true } } });
  assert.equal(databaseRequests, 0);
});

test("overview, cursor pages, IDs, related records and payment status use projected Firestore data", async () => {
  const config = { ...env, PARTX_ADMIN_UID: owner };
  const read = async (data) => {
    const result = await call("partxAdmin", owner, data, verified, config);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body.data;
  };
  const now = Timestamp.now();
  await Promise.all([
    db.doc("users/customer").update({ name: "Akshay Sample", email: "sample@example.com", createdAt: now, internalSecret: "DO-NOT-SHOW" }),
    db.doc("tickets/ticket").set({ status: "Open", orderId: "order" }),
    db.doc("orders/order").update({ createdAt: now, trackingId: "PX-TEST-TRACKING", sellerUpiIdSnapshot: "DO-NOT-SHOW", paymentReference: "DO-NOT-SHOW", riderDeliveryId: "finished", codCollectedAt: now }),
    db.doc("orders/order/afterSales/replacement").set({ kind: "replacement", state: "REQUESTED", item: { productName: "Sample part", partNumber: "P123", quantity: 1 } }),
    db.doc("orders/other-order").update({ createdAt: now, paymentMethod: "razorpay", paymentStatus: "PAID", paymentMode: "test" }),
    db.doc("orders/waiting").set({ paymentMethod: "upi", paymentStatus: "PAYMENT_SUBMITTED" }),
    db.doc("orders/seller-verified").set({ paymentMethod: "upi", paymentStatus: "PAID", paymentVerifiedAt: now }),
    db.doc("deliveries/finished").set({ state: "DELIVERED", orderId: "order", riderId: "rider", codCollected: true, encryptedProof: "DO-NOT-SHOW" }),
    db.doc("deliveries/stalled").set({ state: "ACCEPTED", orderId: "waiting", updatedAt: Timestamp.fromMillis(Date.now() - 60 * 60_000) }),
    db.doc("riders/pending").set({ activationPending: true, name: "Test Rider Pending" }),
    db.doc("riders/stale").set({ active: true, online: true, lastSeenAt: Timestamp.fromMillis(Date.now() - 125_000) }),
    db.doc("riders/busy").set({ active: true, online: true, activeDeliveryId: "current", lastSeenAt: now }),
  ]);
  const overview = await read({ view: "overview" });
  assert.equal(overview.customers, 2);
  assert.equal(overview.sellers, 1);
  assert.equal(overview.riders, 2);
  assert.equal(overview.todayOrders, 2);
  assert.equal(overview.activeDeliveries, 1);
  assert.deepEqual(overview.attention, { stalled: 1, activations: 1, tickets: 1, verification: 1 });
  assert.deepEqual((await read({ view: "list", kind: "attention", queue: "stalled" })).rows.map(({ id }) => id), ["stalled"]);
  assert.deepEqual((await read({ view: "list", kind: "people", search: "Akshay", searchBy: "name" })).rows.map(({ id }) => id), ["customer"]);
  assert.deepEqual((await read({ view: "list", kind: "people", search: "SAMPLE@example.com", searchBy: "email" })).rows.map(({ id }) => id), ["customer"]);
  assert.equal((await read({ view: "list", kind: "riders" })).rows.find(({ id }) => id === "rider").status, "Available");
  assert.equal((await read({ view: "list", kind: "riders" })).rows.find(({ id }) => id === "stale").status, "Offline");
  assert.equal((await read({ view: "list", kind: "riders" })).rows.find(({ id }) => id === "busy").status, "On a delivery");
  assert.equal((await read({ view: "list", kind: "riders" })).rows.find(({ id }) => id === "pending").status, "Pending activation");
  const orderSearch = await read({ view: "list", kind: "orders", search: "px-test-tracking", searchBy: "trackingId" });
  assert.equal(orderSearch.rows[0].payment, "COD collected");
  const order = await read({ view: "detail", kind: "orders", id: "order" });
  assert.equal(order.record.payment, "COD collected");
  assert.deepEqual(order.items.map((item) => item.productName), ["Filter", "Oil"]);
  assert.equal(order.related.afterSales[0].kind, "replacement");
  assert.equal(order.related.deliveries[0].riderId, "rider");
  assert.equal(JSON.stringify(order).includes("DO-NOT-SHOW"), false);
  assert.equal(JSON.stringify(await read({ view: "detail", kind: "people", id: "customer" })).includes("DO-NOT-SHOW"), false);
  assert.equal((await read({ view: "detail", kind: "orders", id: "other-order" })).record.payment, "Razorpay test · Confirmed");
  assert.equal((await read({ view: "detail", kind: "orders", id: "waiting" })).record.payment, "UPI awaiting seller verification");
  assert.equal((await read({ view: "detail", kind: "orders", id: "seller-verified" })).record.payment, "UPI confirmed by seller");

  await Promise.all(Array.from({ length: 27 }, (_, i) => db.doc(`stores/store-${i}`).set({ name: `Sample Store ${String(i).padStart(2, "0")}` })));
  for (const input of [{}, { search: "Sample", searchBy: "name" }]) {
    const first = await read({ view: "list", kind: "stores", ...input });
    assert.equal(first.rows.length, 25);
    assert.ok(first.next);
    const second = await read({ view: "list", kind: "stores", cursor: first.next, ...input });
    assert.equal(new Set([...first.rows, ...second.rows].map(({ id }) => id)).size, input.search ? 27 : 28);
    assert.equal(second.next, null);
  }
});

function createActivityFixture() {
  const sqlite = new DatabaseSync(":memory:");
  let alarmTime = null;
  const storage = {
    sql: {},
    getAlarm: async () => alarmTime,
    setAlarm: async (when) => { alarmTime = when; },
    transactionSync: (callback) => {
      sqlite.exec("BEGIN");
      try { callback(); sqlite.exec("COMMIT"); }
      catch (error) { sqlite.exec("ROLLBACK"); throw error; }
    },
  };
  storage.sql.exec = (query, ...args) => {
    const statement = sqlite.prepare(query);
    if (!query.trim().startsWith("SELECT")) { statement.run(...args); return; }
    return { toArray: () => statement.all(...args) };
  };
  const instance = new PartXAdminActivity({ storage, blockConcurrencyWhile: (callback) => callback() });
  return { instance, binding: {
    idFromName: (name) => name,
    get: () => ({ fetch: (url, options) => instance.fetch(new Request(url, options)) }),
  }, close: () => sqlite.close() };
}

test("activity is verified, deduplicated across devices, and cleaned up after the retention window", async (t) => {
  const activity = createActivityFixture();
  t.after(activity.close);
  const config = { ...env, PARTX_ADMIN_UID: owner, PARTX_ADMIN_ACTIVITY: activity.binding };
  const now = Date.now();
  const signedInAt = Math.floor(now / 1000);
  await db.doc("users/customer").update({ activeRole: "customer", name: "Test Customer" });
  await db.doc("users/rider").update({ activeRole: "rider", name: "Test Rider" });
  assert.equal((await call("recordPartXSignIn", null, {}, {}, config)).status, 401);
  assert.equal((await call("checkInPartXPresence", "no-partx-profile", {}, {}, config)).status, 403);
  for (const offset of [0, 1]) {
    const tokenClaims = { auth_time: signedInAt, iat: signedInAt - offset };
    assert.equal((await call("recordPartXSignIn", "customer", { uid: "seller" }, tokenClaims, config)).status, 200);
    assert.equal((await call("checkInPartXPresence", "customer", { role: "seller" }, tokenClaims, config)).status, 200);
  }
  assert.equal((await call("recordPartXSignIn", "rider", {}, { auth_time: signedInAt - 600 }, config)).status, 200);
  assert.equal((await call("checkInPartXPresence", "rider", {}, {}, config)).status, 200);
  assert.equal((await call("partxAdmin", "customer", { view: "activity" }, verified, config)).status, 403);
  const read = () => call("partxAdmin", owner, { view: "activity" }, verified, config);
  const first = (await read()).body.data;
  assert.deepEqual(first.signIns, [{ uid: "customer", name: "Test Customer", role: "customer", signedInAt: signedInAt * 1000 }]);
  assert.deepEqual(first.counts, [{ role: "customer", total: 1 }]);
  const originalClock = Date.now;
  try {
    Date.now = () => now + 150_100;
    assert.equal((await read()).body.data.presence.length, 0);
    Date.now = () => now + 31 * 86_400_000;
    await activity.instance.alarm();
    const archive = await activity.instance.fetch(new Request("https://activity.internal/read", { method: "POST", body: "{}" }));
    assert.equal((await archive.json()).signIns.length, 0);
    const latest = await activity.instance.fetch(new Request("https://activity.internal/latest", { method: "POST", body: '{"uids":["customer"]}' }));
    assert.deepEqual(await latest.json(), { customer: signedInAt * 1000 });
  } finally { Date.now = originalClock; }
});

test("guest session reports are anonymous, deduplicated, rate-limited, and visible only in the owner feed", async (t) => {
  const activity = createActivityFixture();
  t.after(activity.close);
  let rateAllowed = true;
  const config = {
    ...env, PARTX_ADMIN_UID: owner, PARTX_ADMIN_ACTIVITY: activity.binding,
    PARTX_GUEST_RATE_LIMIT: { limit: async () => ({ success: rateAllowed }) },
  };
  const sessionId = crypto.randomUUID();
  const guestRequest = (data) => call("recordPartXGuestSession", null, data, {}, config);
  const read = (filter, before) => call("partxAdmin", owner, { view: "activity", activity: filter, before }, verified, config);
  const now = Date.now();
  const originalClock = Date.now;
  try {
    Date.now = () => now;
    assert.equal((await guestRequest({ sessionId: "account-name" })).status, 400);
    const noOrigin = await worker.fetch(new Request("https://delivery.test/recordPartXGuestSession", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ data: { sessionId } }),
    }), config);
    assert.equal(noOrigin.status, 403);
    const otherOrigin = await worker.fetch(new Request("https://delivery.test/recordPartXGuestSession", {
      method: "POST", headers: { "Content-Type": "application/json", Origin: "https://somewhere.test" }, body: JSON.stringify({ data: { sessionId } }),
    }), config);
    assert.equal(otherOrigin.status, 403);
    rateAllowed = false;
    assert.equal((await guestRequest({ sessionId })).status, 429);
    rateAllowed = true;
    const report = await guestRequest({ sessionId, name: "Untrusted name", role: "seller", signedInAt: 1 });
    assert.equal(report.status, 200);
    assert.deepEqual(report.body, { data: { ok: true } });

    Date.now = () => now + 500;
    assert.equal((await guestRequest({ sessionId })).status, 200);
    assert.equal(databaseRequests, 0);
    assert.equal((await call("partxAdmin", null, { view: "activity", activity: "guests" }, {}, config)).status, 401);
    assert.equal((await call("partxAdmin", "customer", { view: "activity", activity: "guests" }, verified, config)).status, 403);
    assert.equal((await read("other")).status, 400);

    await db.doc("users/customer").update({ activeRole: "customer" });
    assert.equal((await call("recordPartXSignIn", "customer", {}, {}, config)).status, 200);
    assert.deepEqual((await read("all")).body.data.signIns.map(({ role }) => role).sort(), ["customer", "guest"]);
    assert.equal((await read("accounts")).body.data.signIns.length, 1);
    const guests = (await read("guests")).body.data;
    assert.deepEqual(guests.signIns, [{ uid: `guest:${sessionId}`, name: "Guest session", role: "guest", signedInAt: now }]);
    assert.deepEqual(guests.presence, []);

    for (let index = 0; index < 26; index++) {
      assert.equal((await guestRequest({ sessionId: crypto.randomUUID() })).status, 200);
    }
    const first = (await read("guests")).body.data;
    const second = (await read("guests", first.next)).body.data;
    assert.equal(first.signIns.length, 25);
    assert.equal(second.signIns.length, 2);
    assert.equal(second.next, null);
    assert.equal(new Set([...first.signIns, ...second.signIns].map(({ uid }) => uid)).size, 27);

    Date.now = () => now + 31 * 86_400_000;
    await activity.instance.alarm();
    assert.deepEqual((await read("guests")).body.data.signIns, []);
  } finally { Date.now = originalClock; }
});

test("admin order details expose saved pickup line items and support legacy orders", async () => {
  const config = { ...env, PARTX_ADMIN_UID: owner };
  await Promise.all([
    db.doc("orders/pickup-items").set({
      fulfilment: "pickup", productName: "Air filter + 1 more", total: 169,
      items: [
        { productName: "Air filter", partNumber: "AF-100", quantity: 2, unitPrice: 69.5, privateField: "DO-NOT-SHOW" },
        { productName: "Bolt", partNumber: "BL-2", quantity: 3, unitPrice: 10 },
      ],
    }),
    db.doc("orders/legacy-pickup").set({ fulfilment: "pickup", productName: "Oil filter", partNumber: "OF-1", quantity: "2", total: 320 }),
    db.doc("orders/no-saved-items").set({ fulfilment: "pickup", total: 50 }),
  ]);
  const detail = async (id) => {
    const result = await call("partxAdmin", owner, { view: "detail", kind: "orders", id }, verified, config);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body.data;
  };
  const pickup = await detail("pickup-items");
  assert.deepEqual(pickup.items, [
    { productName: "Air filter", partNumber: "AF-100", quantity: 2, unitPrice: 69.5 },
    { productName: "Bolt", partNumber: "BL-2", quantity: 3, unitPrice: 10 },
  ]);
  assert.deepEqual(pickup.related.deliveries, []);
  assert.deepEqual((await detail("legacy-pickup")).items, [{ productName: "Oil filter", partNumber: "OF-1", quantity: 2, unitPrice: null }]);
  assert.deepEqual((await detail("no-saved-items")).items, []);
  const list = await call("partxAdmin", owner, { view: "list", kind: "orders", search: "pickup-items", searchBy: "id" }, verified, config);
  assert.equal(list.status, 200);
  assert.equal(list.body.data.rows[0].items, undefined);
});

test("the verified owner can close an open ticket and remove it from the attention queue", async () => {
  const config = { ...env, PARTX_ADMIN_UID: owner };
  const ticket = db.doc("tickets/admin-close");
  const createdAt = Timestamp.fromMillis(Date.now() - 60_000);
  await Promise.all([
    ticket.set({ status: "Open", issue: "Wrong part", storeId: "store", orderId: "order", customerId: "customer", internalNote: "Existing note", createdAt }),
    db.doc("tickets/legacy-open").set({ status: "In progress" }),
    db.doc("tickets/other-state").set({ status: "Archived" }),
  ]);
  const admin = (data, uid = owner, claims = verified) => call("partxAdmin", uid, data, claims, config);
  const close = { action: "closeTicket", id: ticket.id };
  const detail = { view: "detail", kind: "tickets", id: ticket.id };
  const list = { view: "list", kind: "attention", queue: "tickets" };
  assert.equal((await admin(close, null)).status, 401);
  assert.equal((await admin(close, "seller")).status, 403);
  assert.equal((await admin(close, owner, {})).status, 403);
  assert.equal((await admin({ ...close, id: ".." })).status, 400);
  assert.equal((await admin({ ...close, id: "missing-ticket" })).status, 404);
  assert.equal((await admin({ ...close, id: "other-state" })).status, 409);
  assert.equal((await admin(detail)).body.data.record.issueType, "Wrong part");
  assert.equal((await admin(detail)).body.data.record.canClose, true);
  assert.ok((await admin(list)).body.data.rows.some(({ id }) => id === ticket.id));
  abortNextCommit = true;
  assert.deepEqual(await admin(close), { status: 200, body: { data: { status: "Resolved" } } });
  const saved = (await ticket.get()).data();
  assert.equal(saved.status, "Resolved");
  assert.equal(saved.internalNote, "Existing note");
  assert.equal(saved.customerId, "customer");
  assert.equal(saved.createdAt.toMillis(), createdAt.toMillis());
  assert.ok(saved.resolvedAt.toMillis() > createdAt.toMillis());
  assert.equal(saved.resolvedAt.toMillis(), saved.updatedAt.toMillis());
  assert.equal((await admin(close)).status, 200);
  assert.equal((await ticket.get()).data().resolvedAt.toMillis(), saved.resolvedAt.toMillis());
  assert.equal((await admin(detail)).body.data.record.canClose, false);
  assert.equal((await admin(detail)).body.data.record.resolvedAt, saved.resolvedAt.toMillis());
  assert.equal((await admin({ ...close, id: "legacy-open" })).status, 200);
  assert.deepEqual((await admin(list)).body.data.rows, []);
});

test("payment follow-up closure is private, keeps payment pending and reopens for a new submission", async () => {
  const config = { ...env, PARTX_ADMIN_UID: owner };
  const payment = db.doc("orders/payment-review");
  const marker = db.doc("adminPaymentReviews/payment-review");
  const submittedAt = Timestamp.now();
  await Promise.all([
    payment.set({ paymentStatus: "PAYMENT_SUBMITTED", orderStatus: "PAYMENT_VERIFICATION_PENDING", paymentMethod: "upi", paymentSubmittedAt: submittedAt, upiTransactionReference: "OLD-PRIVATE-REFERENCE", customerId: "customer", storeId: "store", sellerId: "ignored-seller", customer: { name: "Saved customer", email: "saved@example.test", phone: "5551112222" } }),
    db.doc("users/customer").update({ name: "Current customer", mobile: "+91 (99999) 12345", email: "bad@example.test?bcc=unsafe" }),
    db.doc("users/seller").update({ name: "Store owner", mobile: "+919876543210", email: "seller+support@example.test" }),
    db.doc("stores/store").update({ phone: "80000-12345" }),
    db.doc("tickets/payment-ticket").set({ orderId: payment.id, status: "Open", issue: "Payment issue" }),
  ]);
  const admin = (data, uid = owner, claims = verified) => call("partxAdmin", uid, data, claims, config);
  const detailInput = { view: "detail", kind: "orders", id: payment.id };
  const listInput = { view: "list", kind: "attention", queue: "verification" };
  const overviewInput = { view: "overview" };
  const original = (await admin(detailInput)).body.data;
  assert.deepEqual(original.contacts, {
    customer: { name: "Current customer", email: "saved@example.test", phone: "+919999912345" },
    seller: { name: "Test store", email: "seller+support@example.test", phone: "8000012345" },
  });
  assert.deepEqual((await admin({ view: "detail", kind: "tickets", id: "payment-ticket" })).body.data.contacts, original.contacts);
  assert.equal(original.related.tickets[0].id, "payment-ticket");
  assert.equal(original.paymentReview.closedAt, null);
  assert.ok(!JSON.stringify(original).includes("OLD-PRIVATE-REFERENCE"));
  const action = { action: "closePaymentReview", id: payment.id, submissionKey: original.paymentReview.submissionKey };
  assert.equal((await admin(action, "seller")).status, 403);
  assert.equal((await admin(action, owner, {})).status, 403);
  const initial = await admin(listInput);
  assert.equal(initial.body.data.rows[0].id, payment.id);
  assert.equal(initial.body.data.rows[0].contacts, undefined);
  assert.equal((await admin(overviewInput)).body.data.attention.verification, 1);

  abortNextCommit = true;
  assert.equal((await admin(action)).status, 200);
  const saved = (await marker.get()).data();
  assert.ok(saved.closedAt.toMillis() >= submittedAt.toMillis());
  assert.equal((await admin(action)).status, 200);
  assert.equal((await marker.get()).data().closedAt.toMillis(), saved.closedAt.toMillis());
  assert.deepEqual((await admin(listInput)).body.data.rows, []);
  assert.equal((await admin(overviewInput)).body.data.attention.verification, 0);
  assert.equal((await payment.get()).data().paymentStatus, "PAYMENT_SUBMITTED");
  assert.equal((await payment.get()).data().orderStatus, "PAYMENT_VERIFICATION_PENDING");
  assert.equal((await db.doc("tickets/payment-ticket").get()).data().status, "Open");

  await payment.update({ paymentSubmittedAt: Timestamp.fromMillis(submittedAt.toMillis() + 5_000), upiTransactionReference: "NEW-PRIVATE-REFERENCE" });
  assert.equal((await admin(action)).status, 409);
  assert.equal((await admin(listInput)).body.data.rows[0].id, payment.id);
  assert.equal((await admin(overviewInput)).body.data.attention.verification, 1);
  const current = (await admin(detailInput)).body.data.paymentReview;
  assert.equal(current.closedAt, null);
  assert.notEqual(current.submissionKey, action.submissionKey);
  await payment.update({ paymentStatus: "PAID" });
  assert.equal((await admin({ ...action, submissionKey: current.submissionKey })).status, 409);
  assert.equal((await admin(detailInput)).body.data.paymentReview, undefined);
});

test("payment review pagination skips closed entries across Firestore batches", async () => {
  const config = { ...env, PARTX_ADMIN_UID: owner };
  const check = (data) => call("partxAdmin", owner, data, verified, config);
  await db.doc("orders/review-000").set({ paymentStatus: "PAYMENT_SUBMITTED" });
  const detail = (await check({ view: "detail", kind: "orders", id: "review-000" })).body.data;
  const batch = db.batch();
  for (let index = 0; index < 127; index++) {
    const id = `review-${String(index).padStart(3, "0")}`;
    batch.set(db.doc(`orders/${id}`), { paymentStatus: "PAYMENT_SUBMITTED" });
    if (index < 100) batch.set(db.doc(`adminPaymentReviews/${id}`), { submissionKey: detail.paymentReview.submissionKey, closedAt: Timestamp.now() });
  }
  await batch.commit();
  const request = { view: "list", kind: "attention", queue: "verification" };
  const first = (await check(request)).body.data;
  assert.equal(first.rows.length, 25);
  assert.equal(first.rows[0].id, "review-100");
  const second = (await check({ ...request, cursor: first.next })).body.data;
  assert.deepEqual(second.rows.map(({ id }) => id), ["review-125", "review-126"]);
  assert.equal(second.next, null);
});

const completedEarning = {
  state: "DELIVERED", riderId: "rider", orderId: "order",
  earnings: { amountPaise: 5000, status: "EARNED", payer: "partx", currency: "INR" },
};
const payoutInput = () => ({
  action: "recordRiderPayout", riderId: "rider", deliveryIds: ["payout-a", "payout-b"],
  expectedAmountPaise: 11000, method: "upi", reference: "LOCAL123456", paidAt: Date.now() - 60_000,
});
const payoutAdmin = (input, uid = owner, claims = verified) => call("partxAdmin", uid, input, claims, { ...env, PARTX_ADMIN_UID: owner });

test("only the verified owner can look up a rider’s current payout destination", async () => {
  const ref = db.doc("riders/rider/payoutSettings/default");
  const input = { view: "riderPayoutSettings", riderId: "rider" };
  const updatedAt = Timestamp.now();
  await ref.set({ upiId: "rider.name@bank", updatedAt });
  assert.equal((await payoutAdmin(input, null)).status, 401);
  assert.equal((await payoutAdmin(input, owner, {})).status, 403);
  for (const uid of ["seller", "rider", "customer"]) assert.equal((await payoutAdmin(input, uid)).status, 403);
  assert.deepEqual((await payoutAdmin(input)).body.data, { upiId: "rider.name@bank", updatedAt: updatedAt.toMillis() });
  assert.equal((await payoutAdmin({ ...input, riderId: "rider/settings" })).status, 400);
  await ref.update({ upiId: "another@bank" });
  assert.equal((await payoutAdmin(input)).body.data.upiId, "another@bank");
  await ref.delete();
  assert.deepEqual((await payoutAdmin(input)).body.data, { upiId: null, updatedAt: null });
});

test("verified owner records a payout for multiple deliveries, with an identical retry and history", async () => {
  const payload = payoutInput();
  const pending = { view: "riderEarnings", riderId: "rider" };
  const history = { view: "riderPayoutHistory", riderId: "rider" };
  const jobs = {
    "payout-a": { ...completedEarning, trackingId: "TRACK-A", codCollected: true, codAmount: 825 },
    "payout-b": { ...completedEarning, trackingId: "TRACK-B", earnings: { ...completedEarning.earnings, amountPaise: 6000 } },
    "different-rider": { ...completedEarning, riderId: "other-rider" },
    "test": { ...completedEarning, razorpayTest: true },
    "legacy": { ...completedEarning, earnings: null },
    "store-paid": { ...completedEarning, earnings: { ...completedEarning.earnings, payer: "store" } },
    "zero": { ...completedEarning, earnings: { ...completedEarning.earnings, amountPaise: 0 } },
    "paid": { ...completedEarning, earnings: { ...completedEarning.earnings, status: "PAID", paidAt: Timestamp.fromMillis(1000) } },
    "in-transit": { ...completedEarning, state: "PICKED_UP" },
  };
  await Promise.all(Object.entries(jobs).map(([id, delivery]) => db.doc(`deliveries/${id}`).set(delivery)));
  for (const input of [pending, history, payload]) {
    assert.equal((await payoutAdmin(input, null)).status, 401);
    for (const role of ["seller", "customer", "rider"]) assert.equal((await payoutAdmin(input, role)).status, 403);
    assert.equal((await payoutAdmin(input, owner, {})).status, 403);
  }
  assert.deepEqual((await payoutAdmin(pending)).body.data.rows.map(({ id }) => id), payload.deliveryIds);
  assert.deepEqual((await payoutAdmin(history)).body.data.rows, []);
  for (const id of Object.keys(jobs).filter((id) => !payload.deliveryIds.includes(id))) {
    assert.equal((await payoutAdmin({ ...payload, deliveryIds: ["payout-a", id] })).status, 409, id);
  }
  assert.equal((await payoutAdmin({ ...payload, expectedAmountPaise: 11001 })).status, 409);
  assert.equal((await db.doc("deliveries/payout-a").get()).data().earnings.status, "EARNED");
  assert.equal((await db.doc("deliveries/payout-b").get()).data().earnings.status, "EARNED");
  assert.equal((await db.collection("riderPayouts").get()).size, 0);

  const recorded = await payoutAdmin(payload);
  assert.equal(recorded.status, 200, JSON.stringify(recorded.body));
  const receipt = recorded.body.data;
  assert.equal(receipt.amountPaise, 11000);
  assert.deepEqual(receipt.deliveries.map(({ trackingId }) => trackingId), ["TRACK-A", "TRACK-B"]);
  assert.deepEqual((await payoutAdmin({ ...payload, deliveryIds: ["payout-b", "payout-a"], reference: " local 123456 " })).body.data, receipt);
  assert.equal((await payoutAdmin({ ...payload, paidAt: payload.paidAt - 1000 })).body.error.code, "already-exists");
  assert.equal((await payoutAdmin({ ...payload, reference: "NEWREF123" })).body.error.code, "failed-precondition");
  assert.deepEqual((await payoutAdmin(pending)).body.data.rows, []);
  assert.deepEqual((await payoutAdmin(history)).body.data.rows, [receipt]);
  const first = (await db.doc("deliveries/payout-a").get()).data();
  assert.equal(first.earnings.status, "PAID");
  assert.equal(first.earnings.paidAt.toMillis(), payload.paidAt);
  assert.equal(first.codAmount, 825);
  assert.equal(first.codCollected, true);
  assert.equal(first.earnings.reference, undefined);
  assert.equal((await db.doc("deliveries/paid").get()).data().earnings.paidAt.toMillis(), 1000);
  assert.equal((await db.doc(`riderPayouts/${receipt.id}`).get()).data().recordedBy, owner);
});

test("payouts paginate without duplicate rows and simultaneous records cannot pay the same delivery twice", async () => {
  const batch = db.batch();
  for (let i = 0; i < 27; i++) {
    const id = `eligible-${String(i).padStart(2, "0")}`;
    batch.set(db.doc(`deliveries/${id}`), completedEarning);
    batch.set(db.doc(`riderPayouts/history-${id}`), {
      riderId: "rider", deliveries: [], method: "bank", reference: id, amountPaise: 1000,
      paidAt: Timestamp.fromMillis(1000), recordedAt: new Timestamp(1, i * 1000),
    });
  }
  await batch.commit();
  for (const view of ["riderEarnings", "riderPayoutHistory"]) {
    const input = { view, riderId: "rider" };
    const first = (await payoutAdmin(input)).body.data;
    const second = (await payoutAdmin({ ...input, cursor: first.next })).body.data;
    assert.equal(first.rows.length, 25);
    assert.equal(second.rows.length, 2);
    assert.equal(second.next, null);
    assert.equal(new Set([...first.rows, ...second.rows].map(({ id }) => id)).size, 27);
  }
  const payload = { ...payoutInput(), deliveryIds: ["eligible-01"], expectedAmountPaise: 5000 };
  const both = await Promise.all([payoutAdmin(payload), payoutAdmin({ ...payload, reference: "NEWREF123" })]);
  assert.deepEqual(both.map(({ status }) => status).sort(), [200, 409]);
  assert.equal((await db.doc("deliveries/eligible-01").get()).data().earnings.status, "PAID");
  assert.equal((await db.collection("riderPayouts").get()).size, 28);
});

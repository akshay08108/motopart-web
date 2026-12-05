import { ACTIVE_DELIVERY_STATES, DeliveryError } from "../../functions/rider-core.js";
import { SERVER_TIMESTAMP } from "./firestore-rest.js";

const transitions = {
  New: "Accepted",
  Accepted: "Packing",
  Packing: "Packed",
  Packed: "Dispatched",
  Dispatched: "Delivered",
};
const stages = { Accepted: "Preparing", Packing: "Preparing", Packed: "Preparing", Dispatched: "On the way", Delivered: "Delivered" };
const fail = (code, message) => { throw new DeliveryError(code, message); };
const validId = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,160}$/.test(value);

export function customerOrderAlert(order, orderId, milestone) {
  if (!order.customerId) return null;
  const pickup = order.fulfilment === "pickup";
  const titles = {
    payment: order.paymentMethod === "razorpay" && order.paymentMode === "test" ? "Test payment confirmed" : "Payment confirmed",
    codCollected: "Cash payment received",
    Accepted: "Seller accepted your order",
    Packing: "Your order is being prepared",
    Packed: "Your order is packed",
    assigned: "PartX rider assigned",
    Dispatched: pickup ? "Your order is ready for pickup" : "Your order was handed to the courier",
    Delivered: pickup ? "Your order was collected" : "Your PartX order was delivered",
  };
  if (!Object.hasOwn(titles, milestone)) return null;
  return {
    userId: order.customerId, role: "customer", title: titles[milestone],
    body: `Order ${orderId}${order.storeName ? ` · ${order.storeName}` : ""}`,
    link: `/orders/${orderId}`, tag: `order-${orderId}-${milestone}`,
  };
}

async function confirmUpi(database, tx, uid, orderRef, order, orderId) {
  if (order.paymentMethod !== "upi") fail("failed-precondition", "Only direct UPI payments can be verified here.");
  if (order.paymentStatus === "PAID") return false;
  if (order.paymentStatus !== "PAYMENT_SUBMITTED") fail("failed-precondition", "This payment is not awaiting verification.");
  if (!validId(order.upiTransactionReference)) fail("failed-precondition", "The customer has not submitted a valid payment reference.");
  const referenceRef = database.doc(`paymentReferences/${order.upiTransactionReference}`);
  const reference = (await tx.get(referenceRef)).data();
  if (reference?.orderId !== orderId || reference.status !== "PAYMENT_SUBMITTED" || reference.storeId !== order.storeId) {
    fail("failed-precondition", "The submitted payment reference could not be matched to this order.");
  }

  if (!Array.isArray(order.items) || !order.items.length) fail("failed-precondition", "This order has no products.");
  const quantities = new Map();
  for (const item of order.items) {
    if (!validId(item?.productId) || !Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
      fail("failed-precondition", "An order item has an invalid quantity or product.");
    }
    quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + item.quantity);
  }
  const inventory = await Promise.all([...quantities].map(async ([id, quantity]) => {
    const ref = database.doc(`products/${id}`);
    const item = (await tx.get(ref)).data();
    if (!item || item.storeId !== order.storeId || !Number.isSafeInteger(item.stock) || !Number.isSafeInteger(quantity) || item.stock < quantity) {
      fail("failed-precondition", "An ordered product is out of stock or no longer belongs to this store.");
    }
    return { ref, stock: item.stock - quantity };
  }));
  for (const { ref, stock } of inventory) {
    tx.update(ref, { stock, status: stock > 0 ? "published" : "out-of-stock", lastOrderId: orderId, updatedAt: SERVER_TIMESTAMP });
  }
  tx.update(referenceRef, { status: "PAID", paymentVerifiedBy: uid, paymentVerifiedAt: SERVER_TIMESTAMP, updatedAt: SERVER_TIMESTAMP });
  tx.update(orderRef, {
    paymentStatus: "PAID", orderStatus: "PLACED", status: "New", stage: "Confirmed",
    eta: order.fulfilment === "pickup" ? "Ready in 45 minutes" : "Tomorrow by 11 AM",
    paymentVerifiedBy: uid, paymentVerifiedAt: SERVER_TIMESTAMP, updatedAt: SERVER_TIMESTAMP,
  });
  return true;
}

export function updateSellerOrder(database, uid, input) {
  const { orderId, action, status } = input;
  if (!validId(orderId) || !["confirmPayment", "updateStatus"].includes(action) || (action === "updateStatus" && !Object.hasOwn(stages, status))) {
    fail("invalid-argument", "Choose a valid order action.");
  }
  return database.runTransaction(async (tx) => {
    const orderRef = database.doc(`orders/${orderId}`);
    const [profileSnapshot, orderSnapshot] = await Promise.all([tx.get(database.doc(`users/${uid}`)), tx.get(orderRef)]);
    const profile = profileSnapshot.data();
    const role = profile?.activeRole ?? (profile?.roles?.length === 1 ? profile.roles[0] : null);
    if (role !== "seller" || !profile?.roles?.includes("seller")) fail("permission-denied", "A PartX seller account is required.");
    const order = orderSnapshot.data();
    if (!order) fail("not-found", "Order not found.");
    if (!validId(order.storeId)) fail("failed-precondition", "This order has no store.");
    const store = (await tx.get(database.doc(`stores/${order.storeId}`))).data();
    if (store?.ownerId !== uid || (order.sellerId && order.sellerId !== uid)) fail("permission-denied", "This order belongs to another store.");
    const notify = (milestone) => ({ alert: customerOrderAlert({ ...order, storeName: order.storeName || store.name }, orderId, milestone), orderId });
    if (action === "confirmPayment") return await confirmUpi(database, tx, uid, orderRef, order, orderId) ? notify("payment") : {};

    const current = order.status || "New";
    if (current === status || (status === "Delivered" && order.stage === "Delivered")) return {};
    if (order.stage === "Delivered" || (order.orderStatus && order.orderStatus !== "PLACED") || transitions[current] !== status) {
      fail("failed-precondition", "This order has moved to another stage. Refresh the order and try again.");
    }
    if (order.riderDeliveryId) {
      if (!validId(order.riderDeliveryId)) fail("failed-precondition", "Check the order’s rider assignment.");
      const delivery = (await tx.get(database.doc(`deliveries/${order.riderDeliveryId}`))).data();
      if (delivery && [...ACTIVE_DELIVERY_STATES, "DELIVERED"].includes(delivery.state)) {
        fail("failed-precondition", "The assigned rider updates delivery progress for this order.");
      }
    }
    tx.update(orderRef, {
      status, stage: stages[status], updatedAt: SERVER_TIMESTAMP,
      ...(status === "Delivered" ? { eta: "Delivered", deliveredAt: SERVER_TIMESTAMP } : {}),
    });
    return notify(status);
  });
}

import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from "@firebase/rules-unit-testing";
import { collection, deleteDoc, doc, getDoc, getDocs, query, runTransaction, serverTimestamp, setDoc, Timestamp, updateDoc, where, writeBatch } from "firebase/firestore";

const projectId = "demo-partx-rules";
let environment;

test("verified fitment is readable in the catalogue and writable only through trusted administration", async () => {
  const collectionName = "verifiedProductFitments";
  const mapping = { productId: "part-1", vehicleModelId: "swift", year: 2022, fuel: "Petrol", variant: "VXi" };
  await environment.withSecurityRulesDisabled((context) => setDoc(doc(context.firestore(), collectionName, "part-1-swift"), mapping));
  const guest = environment.unauthenticatedContext().firestore();
  await assertSucceeds(getDocs(query(collection(guest, collectionName), where("vehicleModelId", "==", mapping.vehicleModelId))));
  for (const uid of ["seller-1", "customer-1"]) {
    const database = environment.authenticatedContext(uid, { email_verified: true }).firestore();
    await assertFails(updateDoc(doc(database, collectionName, "part-1-swift"), { year: 2023 }));
    await assertFails(setDoc(doc(database, collectionName, "unverified"), mapping));
  }
});

test("rider payout receipts are private to the Worker, even for the rider and owner", async () => {
  await environment.withSecurityRulesDisabled((context) => setDoc(doc(context.firestore(), "riderPayouts", "receipt"), { riderId: "rider-1", reference: "TRANSFER1234" }));
  for (const uid of ["rider-1", "seller-1", "customer-1", "owner"]) {
    const db = environment.authenticatedContext(uid).firestore();
    const receipt = doc(db, "riderPayouts", "receipt");
    await assertFails(getDoc(receipt));
    await assertFails(getDocs(collection(db, "riderPayouts")));
    await assertFails(updateDoc(receipt, { amountPaise: 100 }));
    await assertFails(setDoc(doc(db, "riderPayouts", "forged"), { riderId: uid }));
  }
});

test("riders can manage their own private payout UPI ID without sharing it with dispatch", async () => {
  const riderId = "payout-rider";
  const path = `riders/${riderId}/payoutSettings/default`;
  await environment.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", riderId), { roles: ["rider"], activeRole: "rider", riderSelfRegistered: true });
    await setDoc(doc(db, "riders", riderId), { active: true });
  });
  const rider = environment.authenticatedContext(riderId, { email_verified: true }).firestore();
  const unverified = environment.authenticatedContext(riderId).firestore();
  const payment = doc(rider, path);
  const data = { upiId: "rider.name@bank", updatedAt: serverTimestamp() };
  await assertFails(setDoc(doc(unverified, path), data));
  await assertFails(setDoc(payment, { ...data, upiId: "invalid" }));
  await assertFails(setDoc(payment, { ...data, upiId: " name@bank " }));
  await assertFails(setDoc(payment, { ...data, earnings: 100 }));
  await assertSucceeds(setDoc(payment, data));
  await assertSucceeds(getDoc(payment));
  await assertSucceeds(updateDoc(payment, { upiId: "other@bank", updatedAt: serverTimestamp() }));
  for (const uid of ["seller-1", "customer-1", "another-rider", "owner"]) {
    const db = environment.authenticatedContext(uid, { email_verified: true }).firestore();
    await assertFails(getDoc(doc(db, path)));
    await assertFails(setDoc(doc(db, path), data));
    await assertFails(deleteDoc(doc(db, path)));
  }
  const seller = environment.authenticatedContext("seller-1").firestore();
  const dispatchProfile = await assertSucceeds(getDoc(doc(seller, "riders", riderId)));
  if ("upiId" in dispatchProfile.data()) throw new Error("Dispatch profile exposed the payout UPI ID.");
  await assertSucceeds(deleteDoc(payment));
});

before(async () => {
  environment = await initializeTestEnvironment({
    projectId,
    firestore: { rules: await readFile(new URL("../firestore.rules", import.meta.url), "utf8") },
  });

  await environment.clearFirestore();

  await environment.withSecurityRulesDisabled(async (context) => {
    const database = context.firestore();
    await setDoc(doc(database, "users", "customer-1"), {
      roles: ["customer"], activeRole: "customer",
    });
    await setDoc(doc(database, "users", "customer-2"), {
      roles: ["customer"], activeRole: "customer",
    });
    await setDoc(doc(database, "users", "seller-1"), {
      roles: ["seller"], activeRole: "seller", storeIds: ["store-1", "store-1b"],
    });
    await setDoc(doc(database, "users", "seller-2"), {
      roles: ["seller"], activeRole: "seller", storeIds: ["store-2"],
    });
    await setDoc(doc(database, "stores", "store-1"), {
      ownerId: "seller-1",
      name: "ARR Autostore",
      status: "approved",
      paymentSettings: {
        upiId: "arr.autostore@ybl",
        upiDisplayName: "ARR Autostore",
        upiEnabled: true,
        codEnabled: true,
      },
    });
    await setDoc(doc(database, "stores", "store-1b"), {
      ownerId: "seller-1", name: "F1 Automotives", status: "approved",
    });
    await setDoc(doc(database, "stores", "store-2"), {
      ownerId: "seller-2", name: "Other Store", status: "approved",
    });
    await setDoc(doc(database, "vehicleMakes", "tata_motors"), {
      name: "Tata Motors", market: "India",
    });
    await setDoc(doc(database, "vehicleModels", "tata_motors__nexon"), {
      make: "Tata Motors", model: "Nexon", market: "India",
    });
  });
});

after(async () => {
  await environment?.cleanup();
});

test("rider registration creates only a pending self-owned account", async () => {
  const uid = "new-rider";
  const email = "new-rider@example.com";
  const rider = environment.authenticatedContext(uid, { email, email_verified: false }).firestore();
  const verified = environment.authenticatedContext(uid, { email, email_verified: true }).firestore();
  const customer = environment.authenticatedContext("customer-1", { email_verified: true }).firestore();
  const seller = environment.authenticatedContext("seller-1").firestore();
  const userDoc = doc(rider, "users", uid);
  const riderDoc = doc(rider, "riders", uid);
  const name = "New Rider";
  const phone = "+919876543210";
  const profile = {
    roles: ["rider"], activeRole: "rider", riderSelfRegistered: true, name, email, mobile: phone,
    createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  };
  const dispatchProfile = {
    name, phone, active: false, online: false, activationPending: true, activeDeliveryId: null,
    createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  };
  const signUp = (profileChanges = {}, dispatchChanges = {}) => {
    const batch = writeBatch(rider);
    batch.set(userDoc, { ...profile, ...profileChanges });
    batch.set(riderDoc, { ...dispatchProfile, ...dispatchChanges });
    return batch.commit();
  };

  await assertFails(setDoc(userDoc, profile));
  await assertFails(setDoc(riderDoc, dispatchProfile));
  await assertFails(signUp({ email: "another@example.com" }));
  await assertFails(signUp({}, { active: true, online: true }));
  await assertFails(signUp({}, { earningsPolicy: { amountPaise: 999999, payer: "store" } }));
  await assertSucceeds(signUp());
  await assertSucceeds(getDoc(riderDoc));
  await assertFails(getDoc(doc(seller, "riders", uid)));
  await assertFails(updateDoc(userDoc, { riderSelfRegistered: false }));
  await assertFails(updateDoc(riderDoc, { active: true, activationPending: false }));
  await assertFails(updateDoc(doc(customer, "users/customer-1"), { roles: ["customer", "rider"] }));
  await assertFails(setDoc(doc(customer, "riders/customer-1"), dispatchProfile));

  await environment.withSecurityRulesDisabled(async (context) => {
    await updateDoc(doc(context.firestore(), "riders", uid), { active: true, activationPending: false });
  });
  const presence = { online: true, lastSeenAt: serverTimestamp(), updatedAt: serverTimestamp() };
  await assertFails(updateDoc(riderDoc, presence));
  await assertSucceeds(updateDoc(doc(verified, "riders", uid), presence));
  await assertSucceeds(getDoc(doc(seller, "riders", uid)));
});

test("rider assignments, OTP secrets, GPS and order completion are isolated by account", async () => {
  const id = "rider-rules-delivery";
  await environment.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users/rider-1"), { roles: ["rider"], activeRole: "rider" });
    await setDoc(doc(db, "users/rider-2"), { roles: ["rider"], activeRole: "rider" });
    for (const uid of ["rider-1", "rider-2"]) await setDoc(doc(db, `riders/${uid}`), { active: true, online: true, activeDeliveryId: id, name: uid });
    await setDoc(doc(db, `orders/${id}`), { ...pendingUpiOrder(), orderStatus: "PLACED", paymentStatus: "PAID", status: "Dispatched", stage: "On the way", riderDeliveryId: id });
    await setDoc(doc(db, `deliveries/${id}`), { riderId: "rider-1", customerId: "customer-1", storeId: "store-1", state: "PICKED_UP" });
    await setDoc(doc(db, `deliverySecrets/${id}`), { code: "123456" });
  });
  const rider = environment.authenticatedContext("rider-1").firestore();
  const otherRider = environment.authenticatedContext("rider-2").firestore();
  const customer = environment.authenticatedContext("customer-1", { email_verified: true }).firestore();
  const otherCustomer = environment.authenticatedContext("customer-2", { email_verified: true }).firestore();
  const seller = environment.authenticatedContext("seller-1").firestore();
  const otherSeller = environment.authenticatedContext("seller-2").firestore();
  const gps = { riderId: "rider-1", latitude: 19.06, longitude: 72.83, accuracy: 12, updatedAt: serverTimestamp() };
  await assertFails(getDoc(doc(customer, "riders/rider-1")));
  await assertFails(getDoc(doc(otherRider, "riders/rider-1")));
  await assertSucceeds(getDoc(doc(seller, "riders/rider-1")));
  await environment.withSecurityRulesDisabled(async (context) => updateDoc(doc(context.firestore(), `deliveries/${id}`), { state: "ACCEPTED" }));
  await assertFails(setDoc(doc(rider, `deliveries/${id}/location/current`), gps));
  await environment.withSecurityRulesDisabled(async (context) => updateDoc(doc(context.firestore(), `deliveries/${id}`), { state: "PICKED_UP" }));
  await assertSucceeds(setDoc(doc(rider, `deliveries/${id}/location/current`), gps));
  for (const db of [rider, customer, seller]) await assertSucceeds(getDoc(doc(db, `deliveries/${id}/location/current`)));
  for (const db of [otherRider, otherCustomer, otherSeller]) {
    await assertFails(getDoc(doc(db, `deliveries/${id}`)));
    await assertFails(getDoc(doc(db, `deliveries/${id}/location/current`)));
    await assertFails(setDoc(doc(db, `deliveries/${id}/location/current`), gps));
  }
  for (const db of [rider, customer, seller]) {
    await assertFails(getDoc(doc(db, `deliverySecrets/${id}`)));
    await assertFails(updateDoc(doc(db, `deliveries/${id}`), { state: "DELIVERED" }));
    await assertFails(updateDoc(doc(db, `deliveries/${id}`), { "earnings.amountPaise": 999999, "earnings.status": "PAID", "earnings.paidAt": serverTimestamp() }));
    await assertFails(updateDoc(doc(db, `orders/${id}`), { status: "Delivered", stage: "Delivered", deliveredAt: serverTimestamp() }));
  }
  await assertFails(updateDoc(doc(rider, "riders/rider-1"), { active: true, activeDeliveryId: null }));
  await assertFails(updateDoc(doc(rider, "riders/rider-1"), { earningsPolicy: { amountPaise: 999999, payer: "store" } }));
  await assertSucceeds(updateDoc(doc(rider, "riders/rider-1"), { online: false, lastSeenAt: serverTimestamp(), updatedAt: serverTimestamp() }));
  await assertFails(setDoc(doc(rider, `deliveries/${id}/location/current`), { ...gps, latitude: 200 }));
  await assertFails(setDoc(doc(rider, `deliveries/${id}/location/current`), { ...gps, updatedAt: Timestamp.fromMillis(100) }));
  await environment.withSecurityRulesDisabled(async (context) => updateDoc(doc(context.firestore(), `deliveries/${id}`), { state: "DELIVERED" }));
  await assertFails(setDoc(doc(rider, `deliveries/${id}/location/current`), gps));
});

test("customer checkout cannot forge rider assignment, delivery completion or cash collection", async () => {
  const customer = environment.authenticatedContext("customer-1", { email_verified: true }).firestore();
  for (const extra of [{ riderDeliveryId: "fake" }, { codCollected: true }, { deliveredAt: serverTimestamp() }, { status: "Delivered", stage: "Delivered" }]) {
    await assertFails(setDoc(doc(customer, "orders/forged-rider-checkout"), { ...pendingUpiOrder(), ...extra }));
  }
});

test("delivery addresses belong only to their customer", async () => {
  const owner = environment.authenticatedContext("customer-1", { email_verified: true }).firestore();
  const other = environment.authenticatedContext("customer-2", { email_verified: true }).firestore();
  const address = { id: "default", label: "Home", address: "Bandra West, Mumbai 400050", latitude: 19.06, longitude: 72.83 };
  await assertSucceeds(setDoc(doc(owner, "users/customer-1/deliveryLocations/default"), address));
  await assertSucceeds(getDoc(doc(owner, "users/customer-1/deliveryLocations/default")));
  await assertFails(getDoc(doc(other, "users/customer-1/deliveryLocations/default")));
  await assertFails(setDoc(doc(other, "users/customer-1/deliveryLocations/default"), address));
  await assertFails(updateDoc(doc(owner, "users/customer-1/deliveryLocations/default"), { latitude: 200 }));
});

test("only the account owner can access saved vehicles and garages", async () => {
  const owner = environment.authenticatedContext("customer-1", { email_verified: true }).firestore();
  const other = environment.authenticatedContext("customer-2", { email_verified: true }).firestore();
  const path = "users/customer-1/preferences/garage";
  const garage = { vehicles: [{ id: "nexon", make: "Tata", model: "Nexon" }], garages: [], activeVehicleId: "nexon", needsVehicle: false };
  await assertSucceeds(setDoc(doc(owner, path), garage));
  await assertSucceeds(getDoc(doc(owner, path)));
  await assertFails(getDoc(doc(other, path)));
  await assertFails(updateDoc(doc(other, path), { activeVehicleId: "" }));
});

test("free delivery requires an atomic order claim and a live claim cannot be reassigned", async () => {
  const customer = environment.authenticatedContext("customer-1", { email_verified: true }).firestore();
  const order = { ...pendingUpiOrder(), fulfilment: "delivery", deliveryPricingV1: true, deliveryOfferSlot: "first" };
  const slot = doc(customer, "users/customer-1/deliveryOffer/first");
  await assertFails(setDoc(doc(customer, "orders/offer-without-claim"), order));

  const initial = writeBatch(customer);
  initial.set(doc(customer, "orders/offer-first"), order);
  initial.set(slot, { orderId: "offer-first" });
  await assertSucceeds(initial.commit());

  const replacement = writeBatch(customer);
  replacement.set(doc(customer, "orders/offer-reuse"), order);
  replacement.set(slot, { orderId: "offer-reuse" });
  await assertFails(replacement.commit());
  await assertSucceeds(updateDoc(doc(customer, "orders/offer-first"), {
    paymentStatus: "PAYMENT_CANCELLED", orderStatus: "PAYMENT_CANCELLED", updatedAt: serverTimestamp(),
  }));

  const afterCancellation = writeBatch(customer);
  afterCancellation.set(doc(customer, "orders/offer-reuse"), order);
  afterCancellation.set(slot, { orderId: "offer-reuse" });
  await assertSucceeds(afterCancellation.commit());
});

test("store owners can update map locations but other sellers cannot", async () => {
  const owner = environment.authenticatedContext("seller-1").firestore();
  const other = environment.authenticatedContext("seller-2").firestore();
  const location = { id:"store-location",label:"Store",address:"Bandra West, Mumbai 400050",latitude:19.06,longitude:72.83 };
  await assertSucceeds(updateDoc(doc(owner,"stores/store-1"), { address:location.address,location,updatedAt:serverTimestamp() }));
  await assertFails(updateDoc(doc(other,"stores/store-1"), { address:location.address,location }));
  await assertFails(updateDoc(doc(owner,"stores/store-1"), { location:{...location,latitude:200} }));
});

function pendingUpiOrder(customerId = "customer-1") {
  return {
    customerId,
    sellerId: "seller-1",
    customer: { name: "Customer", phone: "", email: "customer@example.com" },
    trackingId: "TRK-TEST",
    storeId: "store-1",
    storeName: "ARR Autostore",
    placedAt: "Just now",
    eta: "Waiting for payment verification",
    stage: "Confirmed",
    status: "New",
    subtotal: 1,
    deliveryCharge: 0,
    discount: 0,
    total: 1,
    totalAmount: 1,
    currency: "INR",
    fulfilment: "pickup",
    paymentStatus: "PENDING",
    paymentMethod: "upi",
    paymentMode: "live",
    orderStatus: "PAYMENT_PENDING",
    sellerUpiIdSnapshot: "arr.autostore@ybl",
    sellerUpiNameSnapshot: "ARR Autostore",
    expiresAt: Timestamp.fromMillis(Date.now() + 15 * 60_000),
    deadline: "Ready within 45 minutes",
    productName: "Bolt 10 Number",
    partNumber: "BOLT233",
    quantity: 1,
    items: [{
      productId: "product-1", productName: "Bolt 10 Number", partNumber: "BOLT233",
      quantity: 1, unitPrice: 1, storeId: "store-1", storeName: "ARR Autostore",
    }],
    itemQuantities: { "product-1": 1 },
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
  };
}

test("delivery time is server recorded once and cannot be forged or overwritten", async () => {
  const id = "DELIVERY-TIMESTAMP";
  await environment.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "orders", id), { ...pendingUpiOrder(), status:"Dispatched", stage:"On the way", paymentStatus:"PAID", orderStatus:"PLACED" });
  });
  const seller = environment.authenticatedContext("seller-1").firestore();
  const customer = environment.authenticatedContext("customer-1", { email_verified: true }).firestore();
  const otherSeller = environment.authenticatedContext("seller-2").firestore();
  const markDelivered = { status:"Delivered", stage:"Delivered", eta:"Delivered", deliveredAt:serverTimestamp(), updatedAt:serverTimestamp() };
  await assertFails(updateDoc(doc(customer, "orders", id), markDelivered));
  await assertFails(updateDoc(doc(otherSeller, "orders", id), markDelivered));
  await assertFails(updateDoc(doc(seller, "orders", id), { ...markDelivered, deliveredAt:Timestamp.fromMillis(1000) }));
  await assertSucceeds(updateDoc(doc(seller, "orders", id), markDelivered));
  const delivered = await getDoc(doc(customer, "orders", id));
  if (!delivered.data().deliveredAt?.toMillis()) throw new Error("No delivery timestamp was saved");
  await assertFails(updateDoc(doc(seller, "orders", id), { deliveredAt:serverTimestamp(), updatedAt:serverTimestamp() }));
  await assertFails(updateDoc(doc(seller, "orders", id), { status:"Dispatched", stage:"On the way", updatedAt:serverTimestamp() }));
});

test("customer can create an ARR-style pending UPI order", async () => {
  const database = environment.authenticatedContext("customer-1", { email_verified: true }).firestore();
  await assertSucceeds(setDoc(doc(database, "orders", "PRTX-TEST-CUSTOMER"), pendingUpiOrder()));
});

test("seller cannot use customer checkout to create an order", async () => {
  const database = environment.authenticatedContext("seller-1").firestore();
  await assertFails(setDoc(doc(database, "orders", "PRTX-TEST-SELLER"), pendingUpiOrder("seller-1")));
});

test("customer can submit a new UTR without reading a nonexistent reference", async () => {
  const database = environment.authenticatedContext("customer-1", { email_verified: true }).firestore();
  const orderRef = doc(database, "orders", "PRTX-TEST-REFERENCE");
  await assertSucceeds(setDoc(orderRef, pendingUpiOrder()));

  await assertSucceeds(runTransaction(database, async (transaction) => {
    const orderSnapshot = await transaction.get(orderRef);
    const reference = "423456789012";
    transaction.set(doc(database, "paymentReferences", reference), {
      reference,
      orderId: orderRef.id,
      customerId: "customer-1",
      storeId: orderSnapshot.data().storeId,
      status: "PAYMENT_SUBMITTED",
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    transaction.update(orderRef, {
      upiTransactionReference: reference,
      paymentReference: reference,
      paymentStatus: "PAYMENT_SUBMITTED",
      orderStatus: "PAYMENT_VERIFICATION_PENDING",
      paymentSubmittedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }));
});

test("seller can read a legacy store order even when sellerId is missing", async () => {
  await environment.withSecurityRulesDisabled(async (context) => {
    const legacyOrder = pendingUpiOrder();
    delete legacyOrder.sellerId;
    await setDoc(doc(context.firestore(), "orders", "PRTX-LEGACY-STORE"), legacyOrder);
  });
  const database = environment.authenticatedContext("seller-1").firestore();
  await assertSucceeds(getDoc(doc(database, "orders", "PRTX-LEGACY-STORE")));
});

test("seller can publish, unpublish and remove a store announcement", async () => {
  const database = environment.authenticatedContext("seller-1").firestore();
  const announcementRef = doc(database, "announcements", "announcement-1");
  await assertSucceeds(setDoc(announcementRef, {
    type: "arrival",
    text: "BMW X1 air filters now available",
    sellerId: "seller-1",
    storeId: "store-1",
    storeName: "ARR Autostore",
    active: true,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }));
  await assertSucceeds(updateDoc(announcementRef, { active: false, updatedAt: serverTimestamp() }));
  await assertSucceeds(deleteDoc(announcementRef));
});

test("customer cannot publish a seller announcement", async () => {
  const database = environment.authenticatedContext("customer-1", { email_verified: true }).firestore();
  await assertFails(setDoc(doc(database, "announcements", "forged-announcement"), {
    type: "seller",
    text: "Untrusted seller joining soon",
    sellerId: "customer-1",
    storeId: "store-1",
    storeName: "Wrong store",
    active: true,
  }));
});

test("vehicle master data is publicly readable but client writes are denied", async () => {
  const anonymous = environment.unauthenticatedContext().firestore();
  await assertSucceeds(getDoc(doc(anonymous, "vehicleMakes", "tata_motors")));
  await assertSucceeds(getDoc(doc(anonymous, "vehicleModels", "tata_motors__nexon")));

  const seller = environment.authenticatedContext("seller-1").firestore();
  await assertFails(setDoc(doc(seller, "vehicleModels", "invented-car"), {
    make: "Invented", model: "Car", market: "India",
  }));
});

test("users can register only their own notification devices", async () => {
  const customer = environment.authenticatedContext("customer-1", { email_verified: true }).firestore();
  const deviceRef = doc(customer, "notificationDevices", "device-customer-1");
  await assertSucceeds(setDoc(deviceRef, {
    userId: "customer-1", token: "valid-firebase-registration-token", platform: "web",
    roles: ["customer"], activeRole: "customer", storeIds: [], updatedAt: serverTimestamp(),
  }));
  await assertSucceeds(getDoc(deviceRef));

  const otherCustomer = environment.authenticatedContext("customer-2", { email_verified: true }).firestore();
  await assertFails(getDoc(doc(otherCustomer, "notificationDevices", "device-customer-1")));
  await assertFails(setDoc(doc(otherCustomer, "notificationDevices", "device-customer-1"), {
    userId: "customer-2", token: "a-different-valid-registration-token", platform: "web", roles: ["customer"], activeRole: "customer", storeIds: [], updatedAt: serverTimestamp(),
  }));
  await assertSucceeds(setDoc(doc(otherCustomer, "notificationDevices", "customer-2-own-device"), {
    userId: "customer-2", token: "a-different-valid-registration-token", platform: "web", roles: ["customer"], activeRole: "customer", storeIds: [], updatedAt: serverTimestamp(),
  }));
  await assertFails(setDoc(doc(otherCustomer, "notificationDevices", "forged-device"), {
    userId: "customer-1", token: "another-valid-registration-token", platform: "web",
    roles: ["customer"], activeRole: "customer", storeIds: [], updatedAt: serverTimestamp(),
  }));
  await assertSucceeds(deleteDoc(deviceRef));
  const androidData = { userId: "customer-1", token: "valid-android-registration-token", platform: "android", roles: ["customer"], activeRole: "customer", storeIds: [], updatedAt: serverTimestamp() };
  await assertSucceeds(setDoc(deviceRef, androidData));
  await assertSucceeds(updateDoc(deviceRef, { token: "valid-rotated-registration-token" }));
  await assertFails(getDoc(doc(otherCustomer, "notificationDevices", "device-customer-1")));
  await assertFails(deleteDoc(doc(otherCustomer, "notificationDevices", "device-customer-1")));
  const seller = environment.authenticatedContext("seller-1").firestore();
  await assertFails(setDoc(doc(seller, "notificationDevices", "forged-android"), { ...androidData, userId: "seller-1" }));
  await assertSucceeds(deleteDoc(deviceRef));
});

test("native assignment alerts can be registered only by the active rider account", async () => {
  await environment.withSecurityRulesDisabled(async (context) => {
    const admin = context.firestore();
    await setDoc(doc(admin, "users/push-rider"), { roles: ["rider"], activeRole: "rider", riderSelfRegistered: true });
    await setDoc(doc(admin, "riders/push-rider"), { active: true });
  });
  const payload = { userId: "push-rider", token: "valid-rider-registration-token", platform: "android",
    activeRole: "rider", roles: ["rider"], storeIds: [], updatedAt: serverTimestamp() };
  const rider = environment.authenticatedContext("push-rider", { email_verified: true }).firestore();
  const pending = environment.authenticatedContext("push-rider", { email_verified: false }).firestore();
  const customer = environment.authenticatedContext("customer-1", { email_verified: true }).firestore();
  await assertFails(setDoc(doc(customer, "notificationDevices", "rider-device"), payload));
  await assertFails(setDoc(doc(pending, "notificationDevices", "rider-device"), payload));
  await assertSucceeds(setDoc(doc(rider, "notificationDevices", "rider-device"), payload));
  await assertSucceeds(updateDoc(doc(rider, "notificationDevices", "rider-device"), { token: "valid-new-rider-registration-token" }));
});

test("only the owning seller can remove or restore a failed payment without changing money/status", async () => {
  const id = "FAILED-ARCHIVE";
  await environment.withSecurityRulesDisabled(async (context) => setDoc(doc(context.firestore(), "orders", id), { ...pendingUpiOrder(), paymentStatus: "VERIFICATION_FAILED", orderStatus: "PAYMENT_VERIFICATION_PENDING" }));
  const seller = environment.authenticatedContext("seller-1").firestore();
  const other = environment.authenticatedContext("seller-2").firestore();
  const customer = environment.authenticatedContext("customer-1", { email_verified: true }).firestore();
  const archive = { paymentArchivedAt: serverTimestamp(), updatedAt: serverTimestamp() };
  await assertFails(updateDoc(doc(other, "orders", id), archive));
  await assertFails(updateDoc(doc(customer, "orders", id), archive));
  await assertFails(updateDoc(doc(seller, "orders", id), { ...archive, paymentStatus: "PAID" }));
  await assertSucceeds(updateDoc(doc(seller, "orders", id), archive));
  const saved = (await getDoc(doc(seller, "orders", id))).data();
  if (saved.paymentStatus !== "VERIFICATION_FAILED" || saved.totalAmount !== pendingUpiOrder().totalAmount) throw new Error("Archiving changed payment or amount");
  await assertSucceeds(updateDoc(doc(seller, "orders", id), { paymentArchivedAt: null, updatedAt: serverTimestamp() }));
  await environment.withSecurityRulesDisabled(async (context) => updateDoc(doc(context.firestore(), "orders", id), { paymentStatus: "PAYMENT_SUBMITTED" }));
  await assertFails(updateDoc(doc(seller, "orders", id), archive));
  await assertFails(setDoc(doc(customer, "orders", "FORGED-ARCHIVE"), { ...pendingUpiOrder(), paymentArchivedAt: serverTimestamp() }));
});

test("ticket reaches the selected store and can be resolved only by its seller", async () => {
  await environment.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "orders", "ORDER-TICKET-1"), {
      ...pendingUpiOrder(), storeId: "store-1b", storeName: "F1 Automotives", stage: "Delivered",
    });
  });
  const customer = environment.authenticatedContext("customer-1", { email_verified: true }).firestore();
  const ticketRef = doc(customer, "tickets", "TKT-STORE-1B");
  await assertSucceeds(setDoc(ticketRef, {
    id: "TKT-STORE-1B", orderId: "ORDER-TICKET-1", storeId: "store-1b", storeName: "F1 Automotives",
    customerId: "customer-1", customer: { name: "Customer", phone: "9999999999", email: "customer@example.com" },
    issue: "Wrong part received", message: "The delivered part does not match my order.",
    priority: "Urgent", status: "Open", orderedProduct: "Bolt 10 Number",
    createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  }));
  await assertSucceeds(getDocs(query(collection(customer, "tickets"), where("customerId", "==", "customer-1"))));

  const owner = environment.authenticatedContext("seller-1").firestore();
  await assertSucceeds(getDocs(query(collection(owner, "tickets"), where("storeId", "==", "store-1b"))));
  await assertSucceeds(updateDoc(doc(owner, "tickets", "TKT-STORE-1B"), {
    status: "Resolved", internalNote: "Replacement arranged", resolvedAt: serverTimestamp(), updatedAt: serverTimestamp(),
  }));

  const otherSeller = environment.authenticatedContext("seller-2").firestore();
  await assertFails(getDoc(doc(otherSeller, "tickets", "TKT-STORE-1B")));
});

test("only the customer can review the delivered order once", async () => {
  const customer = environment.authenticatedContext("customer-1", { email_verified: true }).firestore();
  const rating = {
    id: "ORDER-TICKET-1", orderId: "ORDER-TICKET-1", storeId: "store-1b", storeName: "F1 Automotives",
    customerId: "customer-1", customerName: "Customer", stars: 5, comment: "Correct replacement and helpful service.",
    verified: true, createdAt: serverTimestamp(),
  };
  await assertSucceeds(setDoc(doc(customer, "ratings", "ORDER-TICKET-1"), rating));
  await assertSucceeds(getDocs(collection(environment.unauthenticatedContext().firestore(), "ratings")));
  await assertFails(updateDoc(doc(customer, "ratings", "ORDER-TICKET-1"), { stars: 1 }));

  const otherCustomer = environment.authenticatedContext("customer-2", { email_verified: true }).firestore();
  await assertFails(setDoc(doc(otherCustomer, "ratings", "ORDER-TICKET-1"), { ...rating, customerId: "customer-2" }));
});

test("profile and vehicle photos are private, role-scoped, size-limited, and removable", async () => {
  const owner = environment.authenticatedContext("customer-1").firestore();
  const otherCustomer = environment.authenticatedContext("customer-2").firestore();
  const seller = environment.authenticatedContext("seller-1").firestore();
  const guest = environment.unauthenticatedContext().firestore();
  const profile = (db) => doc(db, "users", "customer-1", "photos", "profile");
  const vehicle = (db) => doc(db, "users", "customer-1", "photos", "vehicle-abc");
  const data = { dataUrl: "data:image/jpeg;base64," + "AAAB".repeat(35_000), updatedAt: serverTimestamp() };
  await assertSucceeds(setDoc(profile(owner), data));
  await assertSucceeds(setDoc(vehicle(owner), data));
  await assertSucceeds(getDoc(profile(owner)));
  await assertFails(getDoc(profile(guest)));
  await assertFails(getDoc(vehicle(otherCustomer)));
  await assertFails(setDoc(vehicle(otherCustomer), data));
  await assertFails(getDoc(profile(seller)));
  await assertFails(setDoc(doc(seller, "users", "seller-1", "photos", "profile"), data));
  await assertFails(setDoc(vehicle(owner), { ...data, dataUrl: "data:image/svg+xml;base64,AAAB" }));
  await assertFails(setDoc(vehicle(owner), { ...data, dataUrl: "data:image/jpeg;base64," + "AAAB".repeat(40_000) }));
  await assertSucceeds(deleteDoc(vehicle(owner)));
});

test("only a rider can manage their own rider profile photo, including while awaiting activation", async () => {
  const uid = "photo-rider";
  await environment.withSecurityRulesDisabled(async (context) => {
    const database = context.firestore();
    await setDoc(doc(database, "users", uid), { roles: ["rider"], activeRole: "rider", riderSelfRegistered: true });
    await setDoc(doc(database, "riders", uid), { active: false, activationPending: true });
  });
  const rider = environment.authenticatedContext(uid, { email_verified: true }).firestore();
  const customer = environment.authenticatedContext("customer-1").firestore();
  const profile = (db) => doc(db, "users", uid, "photos", "profile");
  const data = { dataUrl: "data:image/jpeg;base64,AAAB", updatedAt: serverTimestamp() };
  await assertSucceeds(setDoc(profile(rider), data));
  await assertSucceeds(getDoc(profile(rider)));
  await assertFails(getDoc(profile(customer)));
  await assertFails(setDoc(doc(rider, "users", uid, "photos", "vehicle-abc"), data));
});

test("only the store owner can publish or remove a photo scoped to that store", async () => {
  const owner = environment.authenticatedContext("seller-1").firestore();
  const other = environment.authenticatedContext("seller-2").firestore();
  const guest = environment.unauthenticatedContext().firestore();
  const store = (db) => doc(db, "stores", "store-1b");
  const photoPublicId = "partx/stores/seller-1/store-1b/photo-12345678-abcd-1234-abcd-123456789abc";
  const photoUrl = `https://res.cloudinary.com/partx/image/upload/f_auto,q_auto,c_limit,w_640/v1234/${photoPublicId}.jpg`;
  const change = { photoUrl, photoPublicId, updatedAt: serverTimestamp() };
  await assertSucceeds(updateDoc(store(owner), change));
  await assertSucceeds(getDoc(store(guest)));
  await assertFails(updateDoc(store(other), change));
  await assertFails(updateDoc(store(owner), { ...change, photoUrl: "https://example.com/image.jpg" }));
  await assertFails(updateDoc(doc(owner, "stores", "store-1"), change));
  await assertFails(updateDoc(store(owner), { ...change, ownerId: "seller-2" }));
  await assertSucceeds(updateDoc(store(owner), { photoUrl: "", photoPublicId: "", updatedAt: serverTimestamp() }));
});

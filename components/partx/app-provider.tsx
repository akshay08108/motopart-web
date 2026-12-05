"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { App as CapacitorApp } from "@capacitor/app";
import { Network } from "@capacitor/network";
import { appRole } from "@/lib/app-role";
import { GoogleAuthProvider, browserLocalPersistence, browserSessionPersistence, setPersistence, createUserWithEmailAndPassword, deleteUser, onAuthStateChanged, sendEmailVerification, sendPasswordResetEmail, signInWithEmailAndPassword, signInWithPopup, signOut as firebaseSignOut, updateProfile, type User } from "firebase/auth";
import { arrayUnion, collection, doc, getDoc, getDocFromServer, getDocsFromServer, onSnapshot, query, runTransaction, serverTimestamp, setDoc, updateDoc, where } from "firebase/firestore";
import type { AppLocation, CartLine, CustomerUser, Garage, LiveAnnouncement, Order, OrderStage, PartnerStore, PaymentMethod, PaymentOrderStatus, Product, SellerPaymentStatus, SellerProduct, StorePaymentSettings, UserRole, Vehicle, VerifiedProductFitment } from "@/lib/types";
import { readVerifiedFitment, sellerListsVehicle } from "@/lib/vehicle-fitment";
import { getDemoCatalog } from "@/lib/demo-data";
import { firebaseAuth, firestore } from "@/lib/firebase";
import { demoStores } from "@/lib/marketplace-data";
import { createPartXId } from "@/lib/seller-data";
import { createPaymentOrderId, developmentPaymentSettings, isValidUtr, normalizeUtr, paymentExpiresAt } from "@/lib/upi-payments";
import { readBrowserStorage, removeBrowserStorage, writeBrowserStorage } from "@/lib/browser-storage";
import { androidPush, usesAndroidPush } from "@/lib/android-push";
import { pushNotificationPermission, registerPushNotifications, unregisterPushNotifications } from "@/lib/push-notifications";
import { formatDeliveryTime } from "@/lib/delivery-time";
import { freeDeliverySlots, hasMapPin, occupiesDeliveryOffer, quoteDelivery } from "@/lib/delivery-pricing";
import { deliveryCall } from "@/lib/rider";
import { recordPartXGuestSession, recordPartXSignIn, usePartXPresence } from "@/lib/partx-presence";
import type { RoadRoute } from "@/lib/road-routing";

import { removePurchasedItems } from "@/lib/cart-checkout";

import { useAccountCart } from "./use-account-cart";
import { useGuestCart } from "./use-guest-cart";
import { guestCartLimit, mergeGuestCart } from "@/lib/customer-guest";
import { removeAccountVehicle } from "@/lib/account-garage";
const AUTH_PROFILE_CACHE_KEY = "partx-firebase-profile-v1";

export type PartXOrder = Order & {
  riderDeliveryId?: string;
  deliveryCharge?: number;
  deliveryPricingV1?: boolean;
  deliveryOfferSlot?: string;
  codCollected?: boolean;
  deliveredAt?: string;
  deliveredAtMs?: number;
  items?: CartLine[];
  fulfilment?: "delivery" | "pickup" | "garage";
  trackingId?: string;
  storeId?: string;
  storeName?: string;
  paymentMethod?: PaymentMethod;
  paymentStatus?: SellerPaymentStatus;
  orderStatus?: PaymentOrderStatus;
  paymentReference?: string;
  sellerUpiIdSnapshot?: string;
  sellerUpiNameSnapshot?: string;
  paymentSubmittedAt?: string;
  expiresAt?: Date;
};

export type CartSellerSelection = { storeId: string; storeName: string; price: number };
export type RegisterInput = { name: string; email: string; mobile: string; password: string; role: UserRole; storeName?: string };

type GoogleSignInResult =
  | { kind: "ok" }
  | { kind: "setup"; uid: string; email: string; name: string }
  | { kind: "error"; message: string };

type ProfileDetails = Pick<RegisterInput, "name" | "mobile" | "role" | "storeName">;

type AppContextValue = {
  cartNotice: { id: number; productName: string; message: string; added: boolean; expiresAt: number } | null;
  dismissCartNotice: (id: number) => void;
  theme: "light" | "dark";
  toggleTheme: () => void;
  cart: CartLine[];
  cartCount: number;
  cartTotal: number;
  cartReady: boolean;
  cartError: string;
  retryCart: () => void;
  trackRazorpayCheckout: (orderId: string) => Promise<void>;
  addToCart: (product: CartLine["product"], quantity?: number, seller?: CartSellerSelection) => void;
  setQuantity: (id: string, quantity: number) => void;
  removeFromCart: (id: string) => void;
  vehicles: Vehicle[];
  activeVehicleId: string;
  setActiveVehicleId: (id: string) => Promise<void>;
  addVehicle: (vehicle: Vehicle) => Promise<void>;
  removeVehicle: (id: string) => Promise<void>;
  garageReady: boolean;
  needsVehicle: boolean;
  skipVehicleSetup: () => Promise<void>;
  browsingLocation: AppLocation;
  setBrowsingLocation: (value: AppLocation) => void;
  location: AppLocation;
  setLocation: (location: AppLocation) => Promise<void>;
  garages: Garage[];
  addGarage: (garage: Garage) => Promise<void>;
  stores: PartnerStore[];
  announcements: LiveAnnouncement[];
  catalog: Product[];
  addStore: (store: PartnerStore) => void;
  submitStoreRating: (storeId: string, stars: number) => void;
  orders: PartXOrder[];
  ordersReady: boolean;
  freeDeliveriesRemaining: number;
  placeOrder: (fulfilment: PartXOrder["fulfilment"], payment: PaymentMethod, attemptId?: string, expectedFee?: number | null) => Promise<PartXOrder>;
  submitUpiReference: (orderId: string, reference: string) => Promise<void>;
  cancelPayment: (orderId: string) => Promise<void>;
  updateOrderStage: (orderId: string, stage: OrderStage) => void;
  liveOrderUpdate: { orderId: string; stage: OrderStage } | null;
  user: CustomerUser | null;
  authHydrated: boolean;
  customerDevice: boolean;
  isGuest: boolean;
  continueAsGuest: () => boolean;
  emailVerified: boolean;
  requestEmailVerification: () => Promise<void>;
  refreshEmailVerification: () => Promise<boolean>;
  signIn: (identifier: string, password: string, role: UserRole, remember: boolean) => Promise<"ok" | "credentials" | "role" | "network" | "retry">;
  signInWithGoogle: (role: UserRole) => Promise<GoogleSignInResult>;
  completeGoogleProfile: (uid: string, input: ProfileDetails) => Promise<void>;
  register: (input: RegisterInput) => Promise<boolean>;
  resetPassword: (email: string) => Promise<boolean>;
  notificationPermission: NotificationPermission | "unsupported";
  notificationsEnabled: boolean;
  notificationError: string;
  enableNotifications: () => Promise<boolean>;
  signOut: () => Promise<void>;
};

const AppContext = createContext<AppContextValue | null>(null);

const emptyGarage = { vehicles: [] as Vehicle[], garages: [] as Garage[], activeVehicleId: "", needsVehicle: false };
const emptyOrders: PartXOrder[] = [];
const emptyLocation: AppLocation = { id: "default", label: "Home", address: "" };

export function PartXProvider({ children }: { children: React.ReactNode }) {
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [cartNotice, setCartNotice] = useState<AppContextValue["cartNotice"]>(null);
  const cartNoticeSequence = useRef(0);
  const clearingCheckouts = useRef(new Set<string>());
  const [savedGarage, setSavedGarage] = useState<(typeof emptyGarage & { uid: string }) | null>(null);
  const [savedLocation, setSavedLocation] = useState<{ uid: string; value: AppLocation } | null>(null);
  const [stores, setStores] = useState<PartnerStore[]>(demoStores);
  const [firebaseStores, setFirebaseStores] = useState<FirebaseStoreRecord[]>([]);
  const [firebaseProducts, setFirebaseProducts] = useState<SellerProduct[]>([]);
  const [fitmentRecords, setFitmentRecords] = useState<{ modelId: string; byProduct: Map<string, VerifiedProductFitment[]> }>();
  const [firebaseRatings, setFirebaseRatings] = useState<Array<{ storeId: string; stars: number }>>([]);
  const [announcements, setAnnouncements] = useState<LiveAnnouncement[]>([]);
  const [orderState, setOrderState] = useState<{ uid: string; entries: PartXOrder[]; ready: boolean } | null>(null);
  const [liveOrderUpdate, setLiveOrderUpdate] = useState<{ orderId: string; stage: OrderStage } | null>(null);
  const [customerDevice, setCustomerDevice] = useState(false);
  const [verifiedUid, setVerifiedUid] = useState<string | null>(null);
  const [user, setUser] = useState<CustomerUser | null>(null);
  usePartXPresence(user?.id, user?.activeRole);
  const emailVerified = Boolean(verifiedUid && verifiedUid === user?.id);
  const [hydrated, setHydrated] = useState(false);
  const [firebaseHydrated, setFirebaseHydrated] = useState(false);
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission | "unsupported">("default");
  const [notificationError, setNotificationError] = useState("");
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const ordersRef = useRef<PartXOrder[]>([]);

  const customerId = user?.roles.includes("customer") ? user.id : undefined;
  const { items: guestItems, restore: restoreGuest, start: startGuest, clear: clearGuest, save: saveGuestCart } = useGuestCart();
  const isGuest = !user && guestItems !== null;
  const {
    cart: accountCart, pendingCheckouts, ready: accountCartReady, error: accountCartError,
    retry: retryCart, save: saveAccountCart, trackCheckout,
  } = useAccountCart(customerId);
  const importingGuestCart = Boolean(user?.activeRole === "customer" && emailVerified && guestItems?.length);
  const cart = isGuest ? guestItems : accountCart;
  const cartReady = isGuest || (accountCartReady && !importingGuestCart);
  const cartError = isGuest ? "" : accountCartError;
  const saveCart = isGuest ? saveGuestCart : saveAccountCart;

  useEffect(() => {
    if (!customerId || user?.activeRole !== "customer" || !emailVerified || !guestItems) return;
    if (!guestItems.length) {
      queueMicrotask(clearGuest);
      return;
    }
    if (!accountCartReady || accountCartError) return;
    let active = true;
    void saveAccountCart((items) => mergeGuestCart(items, guestItems)).then(() => {
      if (active && firebaseAuth.currentUser?.uid === customerId) clearGuest();
    }).catch(() => undefined);
    return () => { active = false; };
  }, [accountCartError, accountCartReady, clearGuest, customerId, emailVerified, guestItems, saveAccountCart, user?.activeRole]);

  const continueAsGuest = useCallback(() => {
    if (firebaseAuth.currentUser) return false;
    recordPartXGuestSession(startGuest());
    return true;
  }, [startGuest]);
  const changeCart = useCallback((change: (items: CartLine[]) => CartLine[], checkoutId?: string) => {
    return saveCart(change, checkoutId).catch(() => {
      setCartNotice({ id: ++cartNoticeSequence.current, productName: "Your cart", message: "Cart could not sync. Please try again.", added: false, expiresAt: Date.now() + 5000 });
    });
  }, [saveCart]);
  const orders = customerId && orderState?.uid === customerId ? orderState.entries : emptyOrders;
  const ordersReady = Boolean(customerId && orderState?.uid === customerId && orderState.ready);
  const freeDeliveriesRemaining = Math.max(0, freeDeliverySlots.length - orders.filter((order) =>
    occupiesDeliveryOffer(order) && (!order.deliveryPricingV1 || order.deliveryOfferSlot)).length);
  const garageReady = Boolean(customerId && savedGarage?.uid === customerId);
  const { vehicles, garages, activeVehicleId, needsVehicle } = garageReady && savedGarage ? savedGarage : emptyGarage;
  const vehicleModelId = (vehicles.find(({ id }) => id === activeVehicleId) ?? vehicles[0])?.vehicleModelId;
  const [area, setArea] = useState<{ owner: string | undefined; value: AppLocation } | null>(null);
  const location = customerId && savedLocation?.uid === customerId ? savedLocation.value : emptyLocation;

  useEffect(() => {
    if (!vehicleModelId) return;
    return onSnapshot(query(collection(firestore, "verifiedProductFitments"), where("vehicleModelId", "==", vehicleModelId)), (snapshot) => {
      const byProduct = new Map<string, VerifiedProductFitment[]>();
      for (const source of snapshot.docs) {
        const data = source.data();
        const fitment = readVerifiedFitment(data);
        if (!fitment || typeof data.productId !== "string" || !data.productId) continue;
        byProduct.set(data.productId, [...(byProduct.get(data.productId) ?? []), fitment]);
      }
      setFitmentRecords({ modelId: vehicleModelId, byProduct });
    }, () => setFitmentRecords(undefined));
  }, [vehicleModelId]);

  useEffect(() => {
    if (!customerId) return;
    return onSnapshot(doc(firestore, "users", customerId, "preferences", "garage"), { includeMetadataChanges: true }, (snapshot) => {
      if (!snapshot.exists() && snapshot.metadata.fromCache) return;
      const data = snapshot.data();
      setSavedGarage({
        uid: customerId,
        vehicles: Array.isArray(data?.vehicles) ? data.vehicles : [],
        garages: Array.isArray(data?.garages) ? data.garages : [],
        activeVehicleId: typeof data?.activeVehicleId === "string" ? data.activeVehicleId : "",
        needsVehicle: data?.needsVehicle === true,
      });
    });
  }, [customerId]);

  useEffect(() => {
    if (!customerId) return;
    return onSnapshot(doc(firestore, "users", customerId, "deliveryLocations", "default"), (snapshot) => {
      const data = snapshot.data();
      setSavedLocation({ uid: customerId, value: data && typeof data.address === "string" ? data as AppLocation : emptyLocation });
    });
  }, [customerId]);

  useEffect(() => {
    let cancelled = false;
    let checking = false;
    let refreshQueued = false;
    const native = usesAndroidPush();
    const pushUser = native && user?.activeRole !== appRole ? null : user;
    async function refreshNotifications() {
      if (cancelled || (native && !firebaseHydrated)) return;
      if (checking) {
        refreshQueued = true;
        return;
      }
      checking = true;
      try {
        if (native) await androidPush.clearRecipientUnless({ userId: pushUser?.id });
        const permission = await pushNotificationPermission();
        if (cancelled) return;
        const result = pushUser && permission === "granted" ? await registerPushNotifications(pushUser, false) : null;
        if (cancelled) return;
        setNotificationPermission(permission);
        setNotificationsEnabled(result?.enabled ?? false);
        setNotificationError(result?.enabled === false ? result.reason : "");
      } catch {
        if (!cancelled) setNotificationsEnabled(false);
      } finally {
        checking = false;
        if (refreshQueued) {
          refreshQueued = false;
          void refreshNotifications();
        }
      }
    }
    void refreshNotifications();
    if (!native) return () => { cancelled = true; };
    const tokenChanges = androidPush.addListener("tokenChanged", () => void refreshNotifications());
    const foreground = CapacitorApp.addListener("appStateChange", ({ isActive }) => {
      if (isActive) void refreshNotifications();
    });
    const connection = Network.addListener("networkStatusChange", ({ connected }) => {
      if (!connected) return;
      void CapacitorApp.getState().then(({ isActive }) => {
        if (isActive) void refreshNotifications();
      }).catch(() => undefined);
    });
    return () => {
      cancelled = true;
      for (const listener of [tokenChanges, foreground, connection]) {
        void listener.then((handle) => handle.remove()).catch(() => undefined);
      }
    };
  }, [user, firebaseHydrated]);

  useEffect(() => {
    const stopStores = onSnapshot(collection(firestore, "stores"), (snapshot) => {
      setFirebaseStores(snapshot.docs.map((storeDoc) => ({ id: storeDoc.id, ...storeDoc.data() } as FirebaseStoreRecord)).filter((store) => store.status === "approved" || store.status === "pending"));
    }, () => setFirebaseStores([]));
    const stopProducts = onSnapshot(collection(firestore, "products"), (snapshot) => {
      setFirebaseProducts(snapshot.docs.map((productDoc) => ({ id: productDoc.id, ...productDoc.data() } as SellerProduct)).filter((product) => product.status === "published" || product.status === "out-of-stock"));
    }, () => setFirebaseProducts([]));
    const stopAnnouncements = onSnapshot(collection(firestore, "announcements"), (snapshot) => {
      setAnnouncements(snapshot.docs.map((announcementDoc) => ({ id: announcementDoc.id, ...announcementDoc.data() } as LiveAnnouncement)).filter((announcement) => announcement.active && announcement.text.trim()));
    }, () => setAnnouncements([]));
    const stopRatings = onSnapshot(collection(firestore, "ratings"), (snapshot) => {
      setFirebaseRatings(snapshot.docs.map((ratingDoc) => ({ storeId: String(ratingDoc.data().storeId ?? ""), stars: Number(ratingDoc.data().stars ?? 0) })).filter((rating) => rating.storeId && Number.isInteger(rating.stars) && rating.stars >= 1 && rating.stars <= 5));
    }, () => setFirebaseRatings([]));
    return () => { stopStores(); stopProducts(); stopAnnouncements(); stopRatings(); };
  }, []);

  const isCustomer = user?.roles.includes("customer") ?? false;

  useEffect(() => {
    if (!user?.id || !isCustomer) return;
    ordersRef.current = [];
    return onSnapshot(
      query(collection(firestore, "orders"), where("customerId", "==", user.id)),
      { includeMetadataChanges: true },
      (snapshot) => {
        const liveOrders = snapshot.docs.map((orderDoc) => toCustomerOrder(orderDoc.id, orderDoc.data()));
        const previous = ordersRef.current;
        const changed = liveOrders.find((nextOrder) => {
          const current = previous.find((order) => order.id === nextOrder.id);
          return current && current.stage !== nextOrder.stage;
        });
        ordersRef.current = liveOrders;
        setOrderState({ uid: user.id, entries: liveOrders, ready: !snapshot.metadata.fromCache });
        if (changed) setLiveOrderUpdate({ orderId: changed.id, stage: changed.stage });
      },
      () => {
        ordersRef.current = [];
        setOrderState({ uid: user.id, entries: [], ready: false });
      },
    );
  }, [isCustomer, user?.id]);

  useEffect(() => {
    if (!user?.id || !isCustomer) return;
    const pending = orders.filter((order) => order.paymentStatus === "PENDING" && order.expiresAt instanceof Date && Number.isFinite(order.expiresAt.getTime()));
    if (!pending.length) return;
    const nextExpiry = Math.min(...pending.map((order) => order.expiresAt!.getTime()));
    const expire = async () => {
      const expired = pending.filter((order) => order.expiresAt!.getTime() <= Date.now());
      await Promise.all(expired.map((order) => updateDoc(doc(firestore, "orders", order.id), {
        paymentStatus: "PAYMENT_EXPIRED",
        orderStatus: "PAYMENT_EXPIRED",
        updatedAt: serverTimestamp(),
      }).catch(() => undefined)));
    };
    const delay = Math.max(0, Math.min(nextExpiry - Date.now(), 2_147_000_000));
    const timer = window.setTimeout(() => void expire(), delay);
    return () => window.clearTimeout(timer);
  }, [isCustomer, orders, user?.id]);

  useEffect(() => {
    const hydrate = () => {
      restoreGuest();
      setCustomerDevice(readBrowserStorage("local", "partx-device-role") === "customer");
      const savedTheme = readBrowserStorage("local", "partx-theme") ?? readBrowserStorage("local", "motopart-theme");
      if (savedTheme === "dark" || savedTheme === "light") setTheme(savedTheme);
      const savedProfile = readBrowserStorage("local", "partx-profile-v1");
      try {
        if (savedProfile) {
          const profile = JSON.parse(savedProfile);
          if (Array.isArray(profile.stores)) setStores(profile.stores.map((saved: PartnerStore) => {
            const seed = demoStores.find((store) => store.id === saved.id);
            if (!seed || (saved.ratingCount ?? 0) >= (seed.ratingCount ?? 0)) return saved;
            return { ...saved, rating: seed.rating, ratingCount: seed.ratingCount };
          }));
        }
      } catch {}
      removeBrowserStorage("local", "partx-auth-v1");
      removeBrowserStorage("local", "partx-orders-v1");
      removeBrowserStorage("local", "motopart-orders-v1");
      setHydrated(true);
    };
    queueMicrotask(hydrate);
  }, [restoreGuest]);

  useEffect(() => {
    let stopProfile = () => {};
    let profileTimeout: number | undefined;
    const clearProfileTimeout = () => {
      if (profileTimeout !== undefined) window.clearTimeout(profileTimeout);
      profileTimeout = undefined;
    };
    const stopAuth = onAuthStateChanged(firebaseAuth, (authUser) => {
      stopProfile();
      clearProfileTimeout();
      setVerifiedUid(authUser?.emailVerified ? authUser.uid : null);
      if (!authUser) {
        setUser(null);
        removeBrowserStorage("local", AUTH_PROFILE_CACHE_KEY);
        setFirebaseHydrated(true);
        return;
      }
      const cachedUser = readCachedFirebaseUser(authUser.uid, authUser.email ?? "");
      if (cachedUser) {
        setUser(cachedUser);
        setFirebaseHydrated(true);
      } else {
        setFirebaseHydrated(false);
        profileTimeout = window.setTimeout(() => setFirebaseHydrated(true), 10_000);
      }
      stopProfile = onSnapshot(doc(firestore, "users", authUser.uid), (snapshot) => {
        clearProfileTimeout();
        const profile = snapshot.exists() ? parseFirebaseUser(authUser.uid, authUser.email ?? "", snapshot.data()) : null;
        setUser(profile);
        if (profile?.activeRole === "customer") {
          writeBrowserStorage("local", "partx-device-role", "customer");
          setCustomerDevice(true);
        }
        if (profile) writeBrowserStorage("local", AUTH_PROFILE_CACHE_KEY, JSON.stringify(profile));
        else removeBrowserStorage("local", AUTH_PROFILE_CACHE_KEY);
        setFirebaseHydrated(true);
      }, () => {
        clearProfileTimeout();
        if (!cachedUser) setUser(null);
        setFirebaseHydrated(true);
      });
    }, () => {
      clearProfileTimeout();
      setUser(null);
      setFirebaseHydrated(true);
    });
    return () => { clearProfileTimeout(); stopProfile(); stopAuth(); };
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    if (hydrated) writeBrowserStorage("local", "partx-theme", theme);
  }, [theme, hydrated]);

  useEffect(() => {
    if (!hydrated) return;
    writeBrowserStorage("local", "partx-profile-v1", JSON.stringify({ stores }));
  }, [stores, hydrated]);

  useEffect(() => {
    if (!hydrated || !customerId || !ordersReady) return;
    const completed = orders.filter((order) =>
      order.paymentMethod === "razorpay" && (order.paymentStatus === "PAID" || order.stage === "Delivered")
      && pendingCheckouts[order.id] && !clearingCheckouts.current.has(`${customerId}:${order.id}`)
    );
    for (const order of completed) {
      const key = `${customerId}:${order.id}`;
      clearingCheckouts.current.add(key);
      void changeCart((current) => removePurchasedItems(current, pendingCheckouts[order.id]), order.id)
        .finally(() => clearingCheckouts.current.delete(key));
    }
  }, [customerId, hydrated, orders, ordersReady, pendingCheckouts, changeCart]);

  const marketplaceStores = useMemo(() => {
    const combined = new Map(stores.map((store) => [store.id, store]));
    for (const store of firebaseStores) {
      const existing = combined.get(store.id);
      const sellerProducts = firebaseProducts.filter((product) => product.storeId === store.id);
      const storeRatings = firebaseRatings.filter((rating) => rating.storeId === store.id);
      const partnerStore = toPartnerStore(store, sellerProducts, existing);
      combined.set(store.id, storeRatings.length ? {
        ...partnerStore,
        rating: Number((storeRatings.reduce((sum, rating) => sum + rating.stars, 0) / storeRatings.length).toFixed(1)),
        ratingCount: storeRatings.length,
      } : partnerStore);
    }
    return [...combined.values()];
  }, [firebaseProducts, firebaseRatings, firebaseStores, stores]);

  const catalog = useMemo(() => {
    const verified = fitmentRecords?.modelId === vehicleModelId ? fitmentRecords?.byProduct : undefined;
    const storesById = new Map(marketplaceStores.map((store) => [store.id, store]));
    const ratingsBySeller = new Map(marketplaceStores.map((store) => [store.name.toLowerCase(), { rating: store.rating, reviews: store.ratingCount ?? 0 }]));
    const combined = new Map(getDemoCatalog().map((product) => {
      const liveRating = ratingsBySeller.get(product.seller.toLowerCase());
      return [product.id, liveRating ? { ...product, rating: liveRating.rating, reviews: liveRating.reviews } : product];
    }));
    for (const product of firebaseProducts) {
      const store = storesById.get(product.storeId);
      const listing = toCatalogProduct(product, store?.name ?? "PartX seller", vehicles, store?.rating ?? 0, store?.ratingCount ?? 0);
      combined.set(product.id, { ...listing, verifiedFitments: verified?.get(product.id) });
    }
    return [...combined.values()];
  }, [firebaseProducts, fitmentRecords, marketplaceStores, vehicleModelId, vehicles]);

  const catalogById = useMemo(() => new Map(catalog.map((product) => [product.id, product])), [catalog]);
  const storesById = useMemo(() => new Map(marketplaceStores.map((store) => [store.id, store])), [marketplaceStores]);
  const resolvedCart = useMemo(() => cart.map((line) => {
    const selectedStore = line.storeId ? storesById.get(line.storeId) : undefined;
    const selectedListing = selectedStore?.listings.find((listing) => listing.productId === line.product.id)
      ?? selectedStore?.listings.find((listing) => listing.partNumber === line.product.partNumber);
    const selectedProduct = selectedListing ? catalogById.get(selectedListing.productId) : undefined;
    if (!selectedStore || !selectedListing || !selectedProduct) return line;
    return {
      ...line,
      product: selectedProduct,
      storeName: selectedStore.name,
      unitPrice: selectedListing.price,
      quantity: Math.max(1, Math.min(line.quantity, selectedProduct.stock)),
    };
  }), [cart, catalogById, storesById]);

  const saveGaragePreferences = useCallback(async (data: Record<string, unknown>) => {
    if (!customerId || firebaseAuth.currentUser?.uid !== customerId) throw new Error("Sign in as a customer to update My Garage.");
    await setDoc(doc(firestore, "users", customerId, "preferences", "garage"), data, { merge: true });
  }, [customerId]);

  const value = useMemo<AppContextValue>(() => ({
    cartNotice,
    dismissCartNotice: (id) => setCartNotice((current) => current?.id === id ? null : current),
    theme,
    toggleTheme: () => setTheme((current) => current === "light" ? "dark" : "light"),
    cart: resolvedCart,
    cartCount: resolvedCart.reduce((sum, line) => sum + line.quantity, 0),
    cartTotal: resolvedCart.reduce((sum, line) => sum + (line.unitPrice ?? line.product.price) * line.quantity, 0),
    cartReady, cartError, retryCart,
    trackRazorpayCheckout: async (orderId) => {
      if (!cartReady) throw new Error("Wait for your cart to sync, then try again.");
      await trackCheckout(orderId, resolvedCart.map(({ product, quantity, storeId, cartEntryId }) => ({
        productId: product.id, partNumber: product.partNumber, quantity, storeId, cartEntryId,
      })));
    },
    addToCart: (product, quantity = 1, seller) => {
      if (!cartReady || cartError) {
        setCartNotice({ id: ++cartNoticeSequence.current, productName: product.name, message: cartError ? "Your cart could not sync. Open your cart to retry." : "Your cart is syncing. Please try again in a moment.", added: false, expiresAt: Date.now() + 5000 });
        return;
      }
      const exactStore = marketplaceStores.find((store) => store.listings.some((listing) => listing.productId === product.id));
      const defaultStore = exactStore ?? marketplaceStores.find((store) => store.listings.some((listing) => listing.partNumber === product.partNumber));
      const defaultListing = defaultStore?.listings.find((listing) => listing.productId === product.id)
        ?? defaultStore?.listings.find((listing) => listing.partNumber === product.partNumber);
      const selection = seller ?? { storeId: defaultStore?.id ?? "autohub-mumbai", storeName: defaultStore?.name ?? product.seller, price: defaultListing?.price ?? product.price };
      const selectedStore = storesById.get(selection.storeId);
      const selectedListing = selectedStore?.listings.find((listing) => listing.productId === product.id)
        ?? selectedStore?.listings.find((listing) => listing.partNumber === product.partNumber);
      const selectedProduct = selectedListing ? catalogById.get(selectedListing.productId) ?? product : product;
      const requestedQuantity = Number.isFinite(quantity) ? Math.max(1, Math.floor(quantity)) : 1;
      const existing = resolvedCart.find((line) => line.product.id === selectedProduct.id || line.product.partNumber === selectedProduct.partNumber);
      if (isGuest && !existing && resolvedCart.length >= guestCartLimit) {
        setCartNotice({ id: ++cartNoticeSequence.current, productName: selectedProduct.name, message: "Your cart can contain up to 100 different parts.", added: false, expiresAt: Date.now() + 5000 });
        return;
      }
      const sameStore = existing?.storeId === selection.storeId;
      const canAdd = selectedProduct.stock > 0 && (!sameStore || (existing?.quantity ?? 0) < selectedProduct.stock);
      setCartNotice({ id: ++cartNoticeSequence.current, productName: selectedProduct.name, message: canAdd ? (existing && !sameStore ? "Store updated in cart" : "Added to cart") : selectedProduct.stock <= 0 ? "Currently out of stock" : "Maximum available stock already in cart", added: canAdd, expiresAt: Date.now() + 3500 });
      if (!canAdd) return;
      const cartEntryId = crypto.randomUUID();
      void changeCart((current) => {
      const found = current.find((line) => line.product.id === selectedProduct.id || line.product.partNumber === selectedProduct.partNumber);
      if (!found) return [...current, { product: selectedProduct, cartEntryId, quantity: Math.min(requestedQuantity, selectedProduct.stock), storeId: selection.storeId, storeName: selection.storeName, unitPrice: selection.price }];
      if (found.storeId !== selection.storeId) return current.map((line) => line.product.id === found.product.id ? { ...line, product: selectedProduct, cartEntryId, storeId: selection.storeId, storeName: selection.storeName, unitPrice: selection.price } : line);
      return current.map((line) => line.product.id === found.product.id ? { ...line, product: selectedProduct, quantity: Math.min(line.quantity + requestedQuantity, selectedProduct.stock), unitPrice: selection.price } : line);
      });
    },
    setQuantity: (id, quantity) => {
      const partNumber = resolvedCart.find((line) => line.product.id === id)?.product.partNumber;
      void changeCart((current) => current.map((line) => line.product.id === id || (partNumber && line.product.partNumber === partNumber) ? { ...line, quantity: Math.max(1, Math.min(quantity, line.product.stock)) } : line));
    },
    removeFromCart: (id) => {
      const partNumber = resolvedCart.find((line) => line.product.id === id)?.product.partNumber;
      void changeCart((current) => current.filter((line) => line.product.id !== id && (!partNumber || line.product.partNumber !== partNumber)));
    },
    vehicles,
    activeVehicleId,
    garageReady,
    needsVehicle,
    setActiveVehicleId: (id) => saveGaragePreferences({ activeVehicleId: id }),
    addVehicle: (vehicle) => saveGaragePreferences({
      vehicles: arrayUnion(Object.fromEntries(Object.entries(vehicle).filter(([, value]) => value !== undefined))),
      activeVehicleId: vehicle.id,
      needsVehicle: false,
    }),
    removeVehicle: async (id) => {
      if (!customerId || firebaseAuth.currentUser?.uid !== customerId) throw new Error("Sign in as a customer to update My Garage.");
      await removeAccountVehicle(firestore, customerId, id);
    },
    skipVehicleSetup: () => saveGaragePreferences({ needsVehicle: false }),
    browsingLocation: area && area.owner === customerId ? area.value : location,
    setBrowsingLocation: (value) => setArea({ owner: customerId, value }),
    location,
    setLocation: async (nextLocation) => {
      const saved = Object.fromEntries(Object.entries(nextLocation).filter(([, value]) => value !== undefined)) as AppLocation;
      if (!customerId || firebaseAuth.currentUser?.uid !== customerId) throw new Error("Sign in as a customer to save a delivery address.");
      await setDoc(doc(firestore, "users", customerId, "deliveryLocations", "default"), saved);
    },
    garages,
    addGarage: (garage) => saveGaragePreferences({ garages: arrayUnion({
      ...garage,
      location: Object.fromEntries(Object.entries(garage.location).filter(([, value]) => value !== undefined)),
    }) }),
    stores: marketplaceStores,
    announcements,
    catalog,
    addStore: (store) => setStores((current) => [...current, store]),
    submitStoreRating: (storeId, stars) => setStores((current) => current.map((store) => {
      if (store.id !== storeId) return store;
      const count = store.ratingCount ?? 0;
      return { ...store, rating: Number(((store.rating * count + stars) / (count + 1)).toFixed(1)), ratingCount: count + 1 };
    })),
    orders,
    ordersReady,
    freeDeliveriesRemaining,
    placeOrder: async (fulfilment, payment, attemptId, expectedFee) => {
      if (payment !== "upi" && payment !== "cod") throw new Error("Choose a supported direct payment method.");
      if (!user || !customerId || firebaseAuth.currentUser?.uid !== customerId) throw new Error("Sign in as a customer before placing an order.");
      if (!resolvedCart.length) throw new Error("Your cart is empty.");
      if (fulfilment === "garage" && (!garages[0] || garages[0].location.address.trim().length < 10)) throw new Error("Add a garage with a full address before ordering a garage delivery.");
      if (fulfilment === "delivery" && location.address.trim().length < 10) throw new Error("Choose a full delivery address before placing your order.");
      const orderStoreIds = new Set(resolvedCart.map((item) => item.storeId ?? "autohub-mumbai"));
      if (orderStoreIds.size > 1) throw new Error("Products from different stores must be checked out separately so each seller receives the correct order.");
      const storeId = resolvedCart[0]?.storeId ?? "autohub-mumbai";
      const selectedStore = storesById.get(storeId);
      if (!selectedStore) throw new Error("The selected store is no longer available.");
      const paymentSettings = selectedStore.paymentSettings;
      if (payment === "upi" && (!paymentSettings?.upiEnabled || !paymentSettings.upiId)) throw new Error(`${selectedStore.name} has not enabled UPI payments.`);
      if (payment === "cod" && !paymentSettings?.codEnabled) throw new Error(`${selectedStore.name} has not enabled cash on delivery.`);
      const subtotal = resolvedCart.reduce((sum, line) => sum + (line.unitPrice ?? line.product.price) * line.quantity, 0);
      const mode = fulfilment ?? "delivery";
      const address = mode === "garage" ? garages[0]?.location : location;
      const road = mode !== "pickup" && hasMapPin(selectedStore.location) && hasMapPin(address)
        ? await deliveryCall<RoadRoute>("quotePartXRoute", { storeId, fulfilment: mode, destination: { latitude: address.latitude, longitude: address.longitude } }) : null;
      const history = mode === "pickup" ? null : await getDocsFromServer(query(collection(firestore, "orders"), where("customerId", "==", customerId)));
      const priorDeliveries = history?.docs.filter((entry) => {
        const data = entry.data();
        return !data.deliveryPricingV1 && occupiesDeliveryOffer(data);
      }).length ?? 0;
      const discount = 0;
      const orderId = attemptId ?? createPaymentOrderId();
      const expiresAt = payment === "upi" ? paymentExpiresAt() : undefined;
      const order: PartXOrder = {
        id: orderId,
        trackingId: createPartXId("TRK"),
        storeId,
        storeName: selectedStore.name,
        placedAt: "Just now",
        eta: payment === "upi" ? "Waiting for payment verification" : fulfilment === "pickup" ? "Ready in 45 minutes" : "Tomorrow by 11 AM",
        stage: "Confirmed",
        total: subtotal,
        items: resolvedCart,
        fulfilment,
        paymentMethod: payment,
        paymentStatus: payment === "upi" ? "PENDING" : "PAYMENT_DUE",
        orderStatus: payment === "upi" ? "PAYMENT_PENDING" : "PLACED",
        sellerUpiIdSnapshot: payment === "upi" ? paymentSettings?.upiId : undefined,
        sellerUpiNameSnapshot: payment === "upi" ? paymentSettings?.upiDisplayName : undefined,
        expiresAt,
      };
      const primaryItem = resolvedCart[0];
      const itemQuantities = Object.fromEntries(resolvedCart.map((item) => [item.product.id, item.quantity]));
      const orderData = {
        customerId: user.id,
        sellerId: selectedStore.sellerId ?? "",
        customer: { name: user.name, phone: user.mobile, email: user.email },
        trackingId: order.trackingId,
        storeId: order.storeId,
        storeName: order.storeName,
        placedAt: order.placedAt,
        eta: order.eta,
        stage: order.stage,
        status: "New",
        subtotal,
        discount,
        currency: "INR",
        fulfilment: mode,
        paymentStatus: order.paymentStatus,
        ...(mode !== "pickup" && address ? { deliveryLocation: Object.fromEntries(Object.entries(address).filter(([, value]) => value !== undefined)) } : {}),
        paymentMethod: payment,
        paymentMode: "live",
        orderStatus: order.orderStatus,
        ...(payment === "upi" ? {
          sellerUpiIdSnapshot: paymentSettings!.upiId.trim(),
          sellerUpiNameSnapshot: paymentSettings!.upiDisplayName.trim(),
          expiresAt,
        } : {}),
        deadline: fulfilment === "pickup" ? "Ready within 45 minutes" : "Tomorrow, 11:00 AM",
        productId: primaryItem.product.id,
        productName: resolvedCart.length > 1 ? `${primaryItem.product.name} + ${resolvedCart.length - 1} more` : primaryItem.product.name,
        partNumber: primaryItem.product.partNumber,
        imageUrl: primaryItem.product.imageUrl ?? null,
        imageIndex: primaryItem.product.imageIndex,
        quantity: resolvedCart.reduce((sum, item) => sum + item.quantity, 0),
        items: resolvedCart.map((item) => ({
          productId: item.product.id,
          productName: item.product.name,
          ...(item.cartEntryId ? { cartEntryId: item.cartEntryId } : {}),
          partNumber: item.product.partNumber,
          imageUrl: item.product.imageUrl ?? null,
          imageIndex: item.product.imageIndex,
          quantity: item.quantity,
          unitPrice: item.unitPrice ?? item.product.price,
          storeId: item.storeId ?? order.storeId,
          storeName: item.storeName ?? order.storeName,
        })),
        itemQuantities,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      const savedData = await runTransaction(firestore, async (transaction) => {
        const orderRef = doc(firestore, "orders", order.id);
        if (attemptId) {
          const existingOrder = await transaction.get(orderRef);
          if (existingOrder.exists()) {
            const data = existingOrder.data();
            if (data.customerId !== user.id) throw new Error("This payment attempt belongs to another customer.");
            const existingExpiry = firestoreDate(data.expiresAt);
            if (data.paymentStatus !== "PENDING" || (existingExpiry && existingExpiry.getTime() <= Date.now())) {
              throw new Error("SAVED_PAYMENT_ATTEMPT_INACTIVE");
            }
            return data;
          }
        }
        const slots = mode === "pickup" ? [] : freeDeliverySlots.slice(0, Math.max(0, freeDeliverySlots.length - priorDeliveries));
        const claims = await Promise.all(slots.map(async (slot) => {
          const ref = doc(firestore, "users", customerId, "deliveryOffer", slot);
          const claim = await transaction.get(ref);
          const claimedOrderId = claim.data()?.orderId;
          if (typeof claimedOrderId !== "string") return { slot, ref, available: true };
          const claimedOrder = await transaction.get(doc(firestore, "orders", claimedOrderId));
          return { slot, ref, available: claimedOrder.exists() && !occupiesDeliveryOffer(claimedOrder.data()) };
        }));
        const claim = claims.find((candidate) => candidate.available);
        const quote = quoteDelivery(mode, selectedStore, address, Boolean(claim), road ? road.distanceMeters / 1000 : null);
        if (quote.fee === null) throw new Error(quote.message);
        if (expectedFee !== undefined && quote.fee !== expectedFee) {
          throw new Error("Your delivery fee changed. Review the updated total and try again.");
        }
        const totalAmount = subtotal + quote.fee - discount;
        const pricing = {
          ...orderData,
          total: totalAmount,
          totalAmount,
          deliveryCharge: quote.fee,
          deliveryPricingV1: true,
          ...(road ? { deliveryRoute: road } : {}),
          ...(claim ? { deliveryOfferSlot: claim.slot } : {}),
        };
        const productRefs = resolvedCart.map((item) => doc(firestore, "products", item.product.id));
        const productSnapshots = await Promise.all(productRefs.map((productRef) => transaction.get(productRef)));
        productSnapshots.forEach((productSnapshot, index) => {
          if (!productSnapshot.exists()) return;
          const line = resolvedCart[index];
          const productData = productSnapshot.data();
          if (productData.storeId !== order.storeId) throw new Error(`${line.product.name} is no longer assigned to the selected store.`);
          const currentStock = Number(productData.stock ?? 0);
          if (currentStock < line.quantity) throw new Error(`Only ${currentStock} unit${currentStock === 1 ? " is" : "s are"} left for ${line.product.name}. Update your cart and try again.`);
          if (payment === "cod") {
            const nextStock = currentStock - line.quantity;
            transaction.update(productRefs[index], {
              stock: nextStock,
              status: nextStock > 0 ? "published" : "out-of-stock",
              lastOrderId: order.id,
              updatedAt: serverTimestamp(),
            });
          }
        });
        const pricedOrder = {
          ...pricing,
          items: orderData.items.map((item, index) => ({
            ...item,
            returnable: productSnapshots[index].data()?.returnable === true,
            replaceable: productSnapshots[index].data()?.replaceable === true,
          })),
        };
        transaction.set(orderRef, pricedOrder);
        if (claim) transaction.set(claim.ref, { orderId: order.id });
        return pricedOrder;
      });
      const savedOrder = toCustomerOrder(order.id, savedData as Record<string, unknown>);
      setOrderState((current) => current && current.uid === customerId
        ? { ...current, entries: [savedOrder, ...current.entries.filter((item) => item.id !== savedOrder.id)] }
        : current);
      if (payment === "cod") await changeCart((current) => removePurchasedItems(current, resolvedCart.map((line) => ({
        productId: line.product.id, partNumber: line.product.partNumber, quantity: line.quantity, storeId: line.storeId, cartEntryId: line.cartEntryId,
      }))), savedOrder.id);
      return savedOrder;
    },
    submitUpiReference: async (orderId, reference) => {
      if (!user) throw new Error("Sign in before submitting a payment reference.");
      if (!isValidUtr(reference)) throw new Error("Enter the 12–35 digit bank UTR shown after a successful UPI payment.");
      const normalizedReference = normalizeUtr(reference);
      await runTransaction(firestore, async (transaction) => {
        const orderRef = doc(firestore, "orders", orderId);
        const referenceRef = doc(firestore, "paymentReferences", normalizedReference);
        const orderSnapshot = await transaction.get(orderRef);
        if (!orderSnapshot.exists()) throw new Error("The pending payment order could not be found.");
        const data = orderSnapshot.data();
        if (data.customerId !== user.id) throw new Error("This payment attempt belongs to another customer.");
        if (data.paymentMethod !== "upi") throw new Error("This order does not use UPI.");
        if (!new Set(["PENDING", "VERIFICATION_FAILED"]).has(String(data.paymentStatus))) throw new Error("This payment attempt cannot accept another reference.");
        const expiry = firestoreDate(data.expiresAt);
        if (expiry && expiry.getTime() <= Date.now()) throw new Error("This payment attempt has expired. Start a new payment from checkout.");
        transaction.set(referenceRef, {
          reference: normalizedReference,
          orderId,
          customerId: user.id,
          storeId: String(data.storeId ?? ""),
          status: "PAYMENT_SUBMITTED",
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        transaction.update(orderRef, {
          upiTransactionReference: normalizedReference,
          paymentReference: normalizedReference,
          paymentStatus: "PAYMENT_SUBMITTED",
          orderStatus: "PAYMENT_VERIFICATION_PENDING",
          paymentSubmittedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });
      setOrderState((current) => current && current.uid === customerId ? { ...current, entries: current.entries.map((item) => item.id === orderId ? { ...item, paymentReference: normalizedReference, paymentStatus: "PAYMENT_SUBMITTED", orderStatus: "PAYMENT_VERIFICATION_PENDING", paymentSubmittedAt: "Just now", eta: "Payment verification in progress" } : item) } : current);
      const purchased = orders.find((item) => item.id === orderId)?.items ?? resolvedCart;
      await changeCart((current) => removePurchasedItems(current, purchased.map((line) => ({
        productId: line.product.id, partNumber: line.product.partNumber, quantity: line.quantity, storeId: line.storeId, cartEntryId: line.cartEntryId,
      }))), orderId);
    },
    cancelPayment: async (orderId) => {
      if (!user) throw new Error("Sign in before cancelling a payment attempt.");
      await updateDoc(doc(firestore, "orders", orderId), { paymentStatus: "PAYMENT_CANCELLED", orderStatus: "PAYMENT_CANCELLED", updatedAt: serverTimestamp() });
      setOrderState((current) => current && current.uid === customerId ? { ...current, entries: current.entries.map((item) => item.id === orderId ? { ...item, paymentStatus: "PAYMENT_CANCELLED", orderStatus: "PAYMENT_CANCELLED" } : item) } : current);
    },
    updateOrderStage: (orderId, stage) => {
      setOrderState((current) => current && current.uid === customerId ? { ...current, entries: current.entries.map((order) => order.id === orderId ? { ...order, stage, eta: stage === "Delivered" ? order.deliveredAt ? `Delivered ${order.deliveredAt}` : "Delivery time unavailable" : order.eta } : order) } : current);
      setLiveOrderUpdate({ orderId, stage });
    },
    liveOrderUpdate,
    user,
    authHydrated: hydrated && firebaseHydrated,
    customerDevice,
    isGuest, continueAsGuest,
    emailVerified,
    requestEmailVerification: async () => {
      const authUser = firebaseAuth.currentUser;
      if (!authUser || authUser.uid !== user?.id) throw new Error("Sign in to request a verification email.");
      await sendEmailVerification(authUser);
    },
    refreshEmailVerification: async () => {
      const authUser = firebaseAuth.currentUser;
      if (!authUser || authUser.uid !== user?.id) return false;
      await authUser.reload();
      if (!authUser.emailVerified || firebaseAuth.currentUser?.uid !== authUser.uid) return false;
      await authUser.getIdToken(true);
      setVerifiedUid(authUser.uid);
      return true;
    },
    signIn: async (identifier, password, role, remember) => {
      if (!identifier.trim() || !password) return "credentials";
      let signedInUid: string | undefined;
      try {
        await setPersistence(firebaseAuth, remember ? browserLocalPersistence : browserSessionPersistence);
        const credential = await signInWithEmailAndPassword(firebaseAuth, identifier.trim().toLowerCase(), password);
        signedInUid = credential.user.uid;
        const profileSnapshot = await getDoc(doc(firestore, "users", credential.user.uid));
        const profile = profileSnapshot.exists() ? parseFirebaseUser(credential.user.uid, credential.user.email ?? identifier, profileSnapshot.data()) : null;
        if (!profile?.roles.includes(role) || profile.activeRole !== role) {
          await firebaseSignOut(firebaseAuth);
          return "role";
        }
        setVerifiedUid(credential.user.emailVerified ? credential.user.uid : null);
        const activeProfile = { ...profile, activeRole: role };
        setUser(activeProfile);
        writeBrowserStorage("local", AUTH_PROFILE_CACHE_KEY, JSON.stringify(activeProfile));
        recordPartXSignIn(credential.user);
        return "ok";
      } catch (reason) {
        if (signedInUid && firebaseAuth.currentUser?.uid === signedInUid) await firebaseSignOut(firebaseAuth).catch(() => undefined);
        const code = (reason as { code?: string } | null)?.code;
        if (code === "auth/network-request-failed" || code === "unavailable") return "network";
        if (["auth/invalid-credential", "auth/user-not-found", "auth/wrong-password", "auth/invalid-email"].includes(code ?? "")) return "credentials";
        return "retry";
      }
    },
    signInWithGoogle: async (role) => {
      let authUser: User | undefined;
      try {
        const provider = new GoogleAuthProvider();
        provider.setCustomParameters({ prompt: "select_account" });
        authUser = (await signInWithPopup(firebaseAuth, provider)).user;
        if (!authUser.email || !authUser.emailVerified) {
          throw new Error("Choose a Google account with a verified email address.");
        }
        const snapshot = await getDocFromServer(doc(firestore, "users", authUser.uid));
        if (!snapshot.exists()) return { kind: "setup", uid: authUser.uid, email: authUser.email, name: authUser.displayName ?? "" };
        const profile = parseFirebaseUser(authUser.uid, authUser.email, snapshot.data());
        if (profile?.activeRole !== role || !profile.roles.includes(role)) {
          throw new Error(`This Google account is linked to a different PartX role. Use the email you registered as a ${role}.`);
        }
        recordPartXSignIn(authUser);
        return { kind: "ok" };
      } catch (reason) {
        if (authUser && firebaseAuth.currentUser?.uid === authUser.uid) {
          await firebaseSignOut(firebaseAuth).catch(() => undefined);
        }
        return { kind: "error", message: googleSignInError(reason) };
      }
    },
    completeGoogleProfile: async (uid, input) => {
      const authUser = firebaseAuth.currentUser;
      if (authUser?.uid !== uid || !authUser.emailVerified || !authUser.providerData.some(({ providerId }) => providerId === "google.com")) {
        throw new Error("Your Google session expired. Cancel and sign in again.");
      }
      if (!/^\+?[1-9]\d{9,14}$/.test(cleanPhone(input.mobile))) {
        throw new Error("Enter a valid mobile number, including the country code if needed.");
      }
      await saveNewProfile(authUser, input);
      recordPartXSignIn(authUser);
    },
    register: async (input) => {
      if (!input.name.trim() || !input.email.trim() || !input.mobile.trim() || input.password.length < 6) return false;
      if (input.role === "rider" && (input.name.trim().length > 120 || !/^\+?[1-9]\d{9,14}$/.test(cleanPhone(input.mobile)))) return false;
      let credential;
      try {
        await setPersistence(firebaseAuth, browserLocalPersistence);
        credential = await createUserWithEmailAndPassword(firebaseAuth, input.email.trim().toLowerCase(), input.password);
        await updateProfile(credential.user, { displayName: input.name.trim() });
        await saveNewProfile(credential.user, input);
        if (input.role === "customer" || input.role === "rider") {
          void sendEmailVerification(credential.user).catch(() => undefined);
        }
        return true;
      } catch {
        if (credential?.user) await deleteUser(credential.user).catch(() => undefined);
        return false;
      }
    },
    resetPassword: async (email) => {
      if (!email.includes("@")) return false;
      try { await sendPasswordResetEmail(firebaseAuth, email.trim().toLowerCase()); return true; }
      catch (reason) { return (reason as { code?: string } | null)?.code === "auth/user-not-found"; }
    },
    notificationPermission,
    notificationsEnabled,
    notificationError,
    enableNotifications: async () => {
      if (!user) {
        setNotificationError("Sign in before enabling notifications.");
        return false;
      }
      const result = await registerPushNotifications(user);
      if (firebaseAuth.currentUser?.uid !== user.id) return false;
      setNotificationPermission(await pushNotificationPermission().catch(() => "unsupported" as const));
      setNotificationsEnabled(result.enabled);
      setNotificationError(result.enabled ? "" : result.reason);
      return result.enabled;
    },
    signOut: async () => {
      if (user) await unregisterPushNotifications(user.id);
      setNotificationsEnabled(false); setNotificationError("");
      setUser(null);
      removeBrowserStorage("local", AUTH_PROFILE_CACHE_KEY);
      await firebaseSignOut(firebaseAuth);
    },
  }), [area, cartReady, cartError, retryCart, changeCart, trackCheckout, cartNotice, theme, saveGaragePreferences, resolvedCart, vehicles, activeVehicleId, location, garages, garageReady, needsVehicle, customerId, customerDevice, isGuest, continueAsGuest, emailVerified, marketplaceStores, announcements, catalog, catalogById, storesById, orders, ordersReady, freeDeliveriesRemaining, liveOrderUpdate, user, hydrated, firebaseHydrated, notificationPermission, notificationError, notificationsEnabled]);

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

type FirebaseStoreRecord = {
  photoUrl?: string;
  location?: AppLocation;
  id: string;
  ownerId: string;
  name: string;
  status: "pending" | "approved";
  rating?: number;
  ratingCount?: number;
  owner?: string;
  phone?: string;
  businessHours?: string;
  deliveryRadiusKm?: number;
  address?: string;
  paymentSettings?: StorePaymentSettings;
};

function toPartnerStore(store: FirebaseStoreRecord, products: SellerProduct[], existing?: PartnerStore): PartnerStore {
  return {
    id: store.id,
    photoUrl: typeof store.photoUrl === "string" && store.photoUrl.startsWith("https://res.cloudinary.com/") ? store.photoUrl : undefined,
    sellerId: store.ownerId,
    name: store.name,
    owner: store.owner ?? existing?.owner ?? "PartX seller",
    phone: store.phone ?? existing?.phone ?? "Contact through PartX",
    businessHours: store.businessHours ?? existing?.businessHours ?? "Store hours not added",
    deliveryRadiusKm: store.deliveryRadiusKm ?? existing?.deliveryRadiusKm ?? 0,
    rating: store.rating ?? existing?.rating ?? 0,
    ratingCount: store.ratingCount ?? existing?.ratingCount ?? 0,
    distanceKm: existing?.distanceKm ?? 0,
    location: store.location ?? (store.address ? { ...existing?.location, id: `${store.id}-location`, label: "Store", address: store.address } : existing?.location ?? { id: `${store.id}-location`, label: "Store", address: "" }),
    paymentSettings: store.paymentSettings ?? developmentPaymentSettings(store.name) ?? existing?.paymentSettings,
    listings: products.map((product) => ({
      id: product.id,
      productId: product.id,
      productName: product.name,
      partNumber: product.partNumber,
      category: product.category,
      price: product.sellingPrice,
      mrp: product.mrp,
      stock: product.stock,
    })),
  };
}

function toCatalogProduct(product: SellerProduct, storeName: string, vehicles: Vehicle[], rating: number, ratingCount: number): Product {
  return {
    id: product.id,
    brand: product.brand.toUpperCase(),
    name: product.name,
    partNumber: product.partNumber,
    oemNumber: product.partNumber,
    kind: product.condition === "New" ? "Premium aftermarket" : "Budget aftermarket",
    price: product.sellingPrice,
    listPrice: Math.max(product.mrp, product.sellingPrice),
    rating,
    reviews: ratingCount,
    category: product.category,
    subcategory: product.subcategory,
    imageIndex: stableImageIndex(product.id),
    imageUrl: product.imageUrl,
    barcode: product.barcode,
    compatibleVehicleIds: vehicles.filter((vehicle) => sellerListsVehicle(product.compatibility, vehicle)).map((vehicle) => vehicle.id),
    stock: product.stock,
    deliveryLabel: "Delivery estimate at checkout",
    warranty: product.warranty,
    returnable: product.returnable === true,
    replaceable: product.replaceable === true,
    seller: storeName,
  };
}

function stableImageIndex(value: string) {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) hash = (hash * 31 + value.charCodeAt(index)) | 0;
  return Math.abs(hash) % 6;
}

function toCustomerOrder(id: string, data: Record<string, unknown>): PartXOrder {
  const rawItems = Array.isArray(data.items) && data.items.length ? data.items : data.productId || data.partNumber ? [data] : [];
  const items = rawItems.length ? rawItems.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const line = item as Record<string, unknown>;
    const unitPrice = Number(line.unitPrice ?? 0);
    const imageIndex = Number(line.imageIndex ?? 0);
    return [{
      product: {
        id: String(line.productId ?? ""), name: String(line.productName ?? "Order item"), partNumber: String(line.partNumber ?? ""),
        brand: "PARTX", oemNumber: String(line.partNumber ?? ""), kind: "OEM-equivalent" as const, price: unitPrice,
        listPrice: unitPrice, rating: 0, reviews: 0, category: "Other", imageIndex: Number.isInteger(imageIndex) ? imageIndex : 0,
        imageUrl: typeof line.imageUrl === "string" && line.imageUrl ? line.imageUrl : undefined, compatibleVehicleIds: [], stock: 0,
        returnable: line.returnable === true, replaceable: line.replaceable === true,
        deliveryLabel: "Order item", warranty: "See product details", seller: String(line.storeName ?? data.storeName ?? "PartX seller"),
      },
      ...(typeof line.cartEntryId === "string" ? { cartEntryId: line.cartEntryId } : {}),
      quantity: Number(line.quantity ?? 1), storeId: String(line.storeId ?? data.storeId ?? ""),
      storeName: String(line.storeName ?? data.storeName ?? "PartX seller"), unitPrice,
    }];
  }) : undefined;
  return {
    id,
    deliveryCharge: typeof data.deliveryCharge === "number" ? data.deliveryCharge : undefined,
    deliveryPricingV1: data.deliveryPricingV1 === true,
    deliveryOfferSlot: typeof data.deliveryOfferSlot === "string" ? data.deliveryOfferSlot : undefined,
    riderDeliveryId: typeof data.riderDeliveryId === "string" ? data.riderDeliveryId : undefined,
    codCollected: data.codCollected === true,
    trackingId: String(data.trackingId ?? "PX-TRK-PENDING"),
    storeId: String(data.storeId ?? ""),
    storeName: String(data.storeName ?? "PartX seller"),
    placedAt: firestoreDate(data.createdAt)?.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) ?? String(data.placedAt ?? "Date unavailable"),
    eta: data.stage === "Delivered" ? formatDeliveryTime(data.deliveredAt) ? `Delivered ${formatDeliveryTime(data.deliveredAt)}` : "Delivery time unavailable" : String(data.eta ?? "Delivery estimate pending"),
    deliveredAt: formatDeliveryTime(data.deliveredAt),
    deliveredAtMs: firestoreDate(data.deliveredAt)?.getTime(),
    stage: isOrderStage(data.stage) ? data.stage : "Confirmed",
    total: Number(data.totalAmount ?? data.total ?? 0),
    items,
    fulfilment: data.fulfilment === "pickup" || data.fulfilment === "garage" ? data.fulfilment : "delivery",
    paymentMethod: data.paymentMethod === "upi" || data.paymentMethod === "cod" || data.paymentMethod === "razorpay" ? data.paymentMethod : undefined,
    paymentStatus: isSellerPaymentStatus(data.paymentStatus) ? data.paymentStatus : undefined,
    orderStatus: isPaymentOrderStatus(data.orderStatus) ? data.orderStatus : undefined,
    paymentReference: typeof data.upiTransactionReference === "string" ? data.upiTransactionReference : typeof data.paymentReference === "string" ? data.paymentReference : undefined,
    sellerUpiIdSnapshot: typeof data.sellerUpiIdSnapshot === "string" ? data.sellerUpiIdSnapshot : undefined,
    sellerUpiNameSnapshot: typeof data.sellerUpiNameSnapshot === "string" ? data.sellerUpiNameSnapshot : undefined,
    paymentSubmittedAt: data.paymentSubmittedAt ? "Submitted" : undefined,
    expiresAt: firestoreDate(data.expiresAt),
  };
}

function firestoreDate(value: unknown) {
  if (value instanceof Date) return value;
  if (value && typeof value === "object" && "toDate" in value && typeof value.toDate === "function") return value.toDate();
  if (typeof value === "string" || typeof value === "number") {
    const date = new Date(value);
    if (Number.isFinite(date.getTime())) return date;
  }
  return undefined;
}

function isSellerPaymentStatus(value: unknown): value is SellerPaymentStatus {
  return value === "Paid" || value === "Pending" || value === "COD" || value === "PENDING" || value === "PAYMENT_SUBMITTED" || value === "PAID" || value === "VERIFICATION_FAILED" || value === "PAYMENT_DUE" || value === "PAYMENT_EXPIRED" || value === "PAYMENT_CANCELLED";
}

function isPaymentOrderStatus(value: unknown): value is PaymentOrderStatus {
  return value === "PAYMENT_PENDING" || value === "PAYMENT_VERIFICATION_PENDING" || value === "PLACED" || value === "PAYMENT_EXPIRED" || value === "PAYMENT_CANCELLED";
}

function isOrderStage(value: unknown): value is OrderStage {
  return value === "Confirmed" || value === "Preparing" || value === "Picked up" || value === "On the way" || value === "Delivered";
}

function cleanPhone(phone: string) {
  return phone.replace(/[\s()-]/g, "");
}

async function saveNewProfile(authUser: User, input: ProfileDetails) {
  const name = input.name.trim();
  const mobile = input.role === "rider" ? cleanPhone(input.mobile) : input.mobile.trim();
  const storeName = input.storeName?.trim();
  const email = authUser.email;
  if (!email || !name || !mobile || (input.role === "seller" && !storeName)) {
    throw new Error("Fill in all the required account details.");
  }

  const uid = authUser.uid;
  const reference = doc(firestore, "users", uid);
  await runTransaction(firestore, async (transaction) => {
    const current = await transaction.get(reference);
    if (firebaseAuth.currentUser?.uid !== uid) throw new Error("Your session changed. Sign in again.");
    if (current.exists()) {
      if (parseFirebaseUser(uid, email, current.data())?.activeRole !== input.role) {
        throw new Error("This account already has a different PartX role.");
      }
      return;
    }

    const storeId = input.role === "seller" ? `store-${uid}` : undefined;
    const timestamps = { createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
    transaction.set(reference, {
      name, email, mobile, roles: [input.role], activeRole: input.role, ...timestamps,
      ...(input.role === "rider" ? { riderSelfRegistered: true } : {}),
      ...(storeId ? { sellerStatus: "approved", storeIds: [storeId], storeName } : {}),
    });
    if (input.role === "customer") {
      transaction.set(doc(firestore, "users", uid, "preferences", "garage"), { ...emptyGarage, needsVehicle: true });
    }
    if (storeId) {
      transaction.set(doc(firestore, "stores", storeId), {
        ownerId: uid, name: storeName, status: "approved", rating: 0, ratingCount: 0, ...timestamps,
      });
    }
    if (input.role === "rider") {
      transaction.set(doc(firestore, "riders", uid), {
        name, phone: mobile, active: false, online: false, activationPending: true, activeDeliveryId: null, ...timestamps,
      });
    }
  });
}

function googleSignInError(reason: unknown) {
  const code = (reason as { code?: string } | null)?.code;
  switch (code) {
    case "auth/popup-closed-by-user":
    case "auth/cancelled-popup-request": return "Google sign-in was cancelled. Try again when you’re ready.";
    case "auth/popup-blocked": return "Allow pop-ups for PartX, then try Google sign-in again.";
    case "auth/account-exists-with-different-credential": return "This email already uses another sign-in method. Sign in with your existing PartX account.";
    case "auth/network-request-failed":
    case "unavailable": return "Couldn’t connect. Check your internet connection and try again.";
    case "auth/operation-not-allowed":
    case "auth/unauthorized-domain": return "Google sign-in is unavailable here. You can still sign in with email and password.";
    default: return reason instanceof Error && !code ? reason.message : "Couldn’t sign in with Google. Please try again.";
  }
}

function parseFirebaseUser(uid: string, authEmail: string, data: Record<string, unknown>): CustomerUser | null {
  const roles = Array.isArray(data.roles) ? data.roles.filter((role): role is UserRole => role === "customer" || role === "seller" || role === "rider") : [];
  if (!roles.length) return null;
  const requestedRole = data.activeRole === "rider" ? "rider" : data.activeRole === "seller" ? "seller" : "customer";
  const activeRole = roles.includes(requestedRole) ? requestedRole : roles[0];
  return {
    id: uid,
    name: typeof data.name === "string" ? data.name : "PartX user",
    email: typeof data.email === "string" ? data.email : authEmail,
    mobile: typeof data.mobile === "string" ? data.mobile : "",
    roles,
    activeRole,
    riderSelfRegistered: activeRole === "rider" && data.riderSelfRegistered === true,
    sellerStatus: data.sellerStatus === "approved" ? "approved" : data.sellerStatus === "pending" ? "pending" : undefined,
    storeIds: Array.isArray(data.storeIds) ? data.storeIds.filter((id): id is string => typeof id === "string") : undefined,
    storeName: typeof data.storeName === "string" ? data.storeName : undefined,
  };
}

function readCachedFirebaseUser(uid: string, authEmail: string) {
  const cached = readBrowserStorage("local", AUTH_PROFILE_CACHE_KEY);
  if (!cached) return null;
  try {
    const data = JSON.parse(cached) as Record<string, unknown>;
    if (data.id !== uid) return null;
    return parseFirebaseUser(uid, authEmail, data);
  } catch {
    return null;
  }
}

export function usePartX() {
  const context = useContext(AppContext);
  if (!context) throw new Error("usePartX must be used inside PartXProvider");
  return context;
}

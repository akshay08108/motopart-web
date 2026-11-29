export type Vehicle = {
  id: string;
  vehicleModelId?: string;
  year?: number;
  make: string;
  model: string;
  variant?: string;
  fuel?: string;
  engine?: string;
  transmission?: string;
  registration?: string;
};

export type ProductKind = "Genuine/OEM" | "OEM-equivalent" | "Premium aftermarket" | "Budget aftermarket";

export type VerifiedProductFitment = {
  vehicleModelId: string;
  year: number;
  fuel: string;
  variant: string;
  engine?: string;
};

export type Product = {
  returnable?: boolean;
  replaceable?: boolean;
  id: string;
  brand: string;
  name: string;
  partNumber: string;
  oemNumber: string;
  kind: ProductKind;
  price: number;
  listPrice: number;
  rating: number;
  reviews: number;
  category: string;
  subcategory?: string;
  imageIndex: number;
  imageUrl?: string;
  barcode?: string;
  compatibleVehicleIds: string[];
  verifiedFitments?: VerifiedProductFitment[];
  stock: number;
  deliveryLabel: string;
  warranty: string;
  seller: string;
};

export type SellerProduct = {
  returnable?: boolean;
  replaceable?: boolean;
  id: string;
  sellerId: string;
  storeId: string;
  name: string;
  brand: string;
  category: string;
  subcategory?: string;
  partNumber: string;
  sku: string;
  barcode?: string;
  condition: "New" | "Refurbished" | "Used";
  mrp: number;
  sellingPrice: number;
  gstRate: number;
  stock: number;
  warranty: string;
  description: string;
  compatibility: string;
  imageUrl?: string;
  imagePublicId?: string;
  status: "published" | "out-of-stock";
};

export type NewSellerProduct = Omit<SellerProduct, "id" | "sellerId" | "storeId" | "status">;

export type CartLine = {
  cartEntryId?: string;
  product: Product;
  quantity: number;
  storeId?: string;
  storeName?: string;
  unitPrice?: number;
};

export type CustomerUser = {
  id: string;
  name: string;
  email: string;
  mobile: string;
  roles: UserRole[];
  activeRole: UserRole;
  riderSelfRegistered?: boolean;
  sellerStatus?: "pending" | "approved";
  storeIds?: string[];
  storeName?: string;
};

export type UserRole = "customer" | "seller" | "rider";

export type OrderStage = "Confirmed" | "Preparing" | "Picked up" | "On the way" | "Delivered";

export type Order = {
  id: string;
  placedAt: string;
  eta: string;
  stage: OrderStage;
  total: number;
};

export type AppLocation = {
  id: string;
  label: string;
  address: string;
  placeId?: string;
  latitude?: number;
  longitude?: number;
};

export type Garage = {
  id: string;
  name: string;
  phone: string;
  services: string;
  distanceKm: number;
  location: AppLocation;
};

export type StoreListing = {
  id: string;
  productId: string;
  productName: string;
  partNumber: string;
  category: string;
  price: number;
  mrp: number;
  stock: number;
};

export type PartnerStore = {
  id: string;
  photoUrl?: string;
  sellerId?: string;
  name: string;
  owner: string;
  phone: string;
  gstin?: string;
  businessHours: string;
  deliveryRadiusKm: number;
  rating: number;
  ratingCount?: number;
  distanceKm: number;
  location: AppLocation;
  listings: StoreListing[];
  paymentSettings?: StorePaymentSettings;
};

export type StorePaymentSettings = {
  upiId: string;
  upiDisplayName: string;
  upiEnabled: boolean;
  codEnabled: boolean;
};

export type LiveAnnouncement = {
  id: string;
  type: "arrival" | "seller";
  text: string;
  sellerId: string;
  storeId: string;
  storeName: string;
  active: boolean;
};

export type SellerOrderStatus = "New" | "Accepted" | "Packing" | "Packed" | "Dispatched" | "Delivered";

export type SellerCustomer = {
  name: string;
  phone: string;
  email: string;
};

export type SellerOrderItem = {
  productId?: string;
  productName: string;
  partNumber: string;
  imageUrl?: string;
  imageIndex?: number;
  quantity: number;
  unitPrice?: number;
  storeId?: string;
  storeName?: string;
};

export type SellerOrder = {
  afterSalesCount?: number;
  riderDeliveryId?: string;
  codCollected?: boolean;
  deliveredAt?: string;
  deliveryLocation?: AppLocation;
  id: string;
  trackingId: string;
  productId?: string;
  imageUrl?: string;
  imageIndex?: number;
  storeId?: string;
  storeName?: string;
  customer: SellerCustomer;
  placedAt: string;
  productName: string;
  partNumber: string;
  quantity: number;
  items?: SellerOrderItem[];
  fulfilment: FulfilmentMode;
  paymentStatus: SellerPaymentStatus;
  paymentMethod?: PaymentMethod;
  paymentReference?: string;
  paymentVerifiedAt?: string;
  paymentVerifiedAtMillis?: number;
  paymentVerifiedBy?: string;
  paymentMode?: "test" | "live";
  orderStatus?: PaymentOrderStatus;
  sellerUpiIdSnapshot?: string;
  sellerUpiNameSnapshot?: string;
  paymentSubmittedAt?: string;
  paymentSubmittedAtMillis?: number;
  paymentArchivedAt?: Date;
  expiresAt?: Date;
  deadline: string;
  status: SellerOrderStatus;
  total: number;
};

export type SellerTicketPriority = "Urgent" | "High" | "Normal";

export type SellerTicket = {
  id: string;
  orderId: string;
  storeId: string;
  storeName: string;
  customerId: string;
  customer: SellerCustomer;
  issue: string;
  message: string;
  createdAt: string;
  priority: SellerTicketPriority;
  status: "Open" | "Resolved";
  orderedProduct: string;
  deliveredProduct?: string;
  internalNote?: string;
  resolvedAt?: string;
};

export type StoreRating = {
  id: string;
  orderId: string;
  storeId: string;
  storeName: string;
  customerId: string;
  customerName: string;
  stars: number;
  comment: string;
  createdAt: string;
  verified: true;
};

export type FulfilmentMode = "delivery" | "pickup" | "garage";
export type PaymentMethod = "upi" | "card" | "cod" | "razorpay";
export type SellerPaymentStatus = "Paid" | "Pending" | "COD" | "PENDING" | "PAYMENT_SUBMITTED" | "PAID" | "VERIFICATION_FAILED" | "PAYMENT_DUE" | "PAYMENT_EXPIRED" | "PAYMENT_CANCELLED";
export type PaymentOrderStatus = "PAYMENT_PENDING" | "PAYMENT_VERIFICATION_PENDING" | "PLACED" | "PAYMENT_EXPIRED" | "PAYMENT_CANCELLED";

export type Offer = {
  code: string;
  title: string;
  description: string;
  discountPercent: number;
  maxDiscount: number;
  newUserOnly: boolean;
};

export type PaymentResult = {
  id: string;
  status: "approved" | "declined";
  mode: "test";
  amount: number;
  message: string;
};

export type SupportIssueType = "delivery" | "wrong-part" | "fitment" | "payment" | "return" | "other";

export type SupportTicket = {
  id: string;
  orderId: string;
  issueType: SupportIssueType;
  message: string;
  status: "open";
  createdAt: string;
};

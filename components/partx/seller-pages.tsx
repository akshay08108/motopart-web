"use client";

import Image from "next/image";
import Link from "next/link";
import { useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { categorySelection, partCategories } from "@/lib/part-categories";
import type { NewSellerProduct, SellerOrder, SellerOrderItem, SellerOrderStatus, SellerProduct, StorePaymentSettings } from "@/lib/types";
import { getDemoCatalog } from "@/lib/demo-data";
import { usePartX } from "./app-provider";
import { Icon } from "./icons";
import { sellerOrderHref } from "@/lib/navigation";
import { useSeller } from "./seller-provider";
import { saveStorePhoto } from "@/lib/cloudinary-client";
import { PhotoControls, UploadedPhoto } from "./photo-controls";
import { StoreLocationEditor } from "./store-location-editor";
import { SellerAfterSales, SellerRideLookup } from "./after-sales";
import { SellerDispatch } from "./seller-dispatch";
import { isRemovedPayment } from "@/lib/seller-payment-state";
import { checkRazorpayTransfer, useRazorpayAvailability, type RazorpayTransferStatus } from "@/lib/razorpay";

const packStatuses: SellerOrderStatus[] = ["New", "Accepted", "Packing"];
const nextStatus: Partial<Record<SellerOrderStatus, SellerOrderStatus>> = { New: "Accepted", Accepted: "Packing", Packing: "Packed", Packed: "Dispatched", Dispatched: "Delivered" };

export function SellerDashboardPage() {
  const { sellerOrders, paymentVerifications, tickets, ratings, sellerProducts } = useSeller();
  const storeRatings = ratings;
  const rating = ratingSummary(storeRatings);
  const openTickets = tickets.filter((ticket) => ticket.status === "Open");
  const toPack = sellerOrders.filter((order) => packStatuses.includes(order.status));
  const lowStock = sellerProducts.filter((product) => product.stock < 5).toSorted((a, b) => a.stock - b.stock);
  return <>
    <SellerTitle title="Seller command center" subtitle="Overview of your store operations" />
    <div className="sx-stats">
      <Stat href="/seller/orders" icon="cart" label="New orders" value={sellerOrders.filter((order) => order.status === "New").length} action="View orders"/>
      <Stat href="/seller/payments" icon="orders" label="Payments to verify" value={paymentVerifications.filter((order) => order.paymentStatus === "PAYMENT_SUBMITTED").length} action="Review payments"/>
      <Stat href="/seller/packing" icon="box" label="To pack" value={toPack.length} action="Go to packing queue"/>
      <Stat href="/seller/tickets" icon="ticket" label="Open tickets" value={openTickets.length} action="View tickets"/>
      <Stat href="/seller/reviews" icon="star" label="Store rating" value={rating.count ? `${rating.average.toFixed(1)} / 5` : "New"} action="View reviews"/>
    </div>
    <RazorpayPayments orders={sellerOrders} preview/>
    <div className="sx-dashboard-main">
      <section className="sx-panel sx-orders-panel"><PanelHead title="Orders to pack" href="/seller/orders" link="View all orders"/><SellerOrderTable orders={toPack}/></section>
      <section className="sx-panel sx-attention"><PanelHead title="Needs attention" href="/seller/tickets" link="View all tickets"/>{openTickets.slice(0, 1).map((ticket) => <article key={ticket.id}><div><b>{ticket.id}</b><span>{ticket.priority}</span></div><small>Order ID</small><strong>{ticket.orderId}</strong><small>Issue</small><h3>{ticket.issue}</h3><small>Customer</small><b>{ticket.customer.name}</b><p>{ticket.createdAt}</p><Link className="sx-primary" href={`/seller/tickets?ticket=${ticket.id}`}>Review ticket</Link></article>)}</section>
    </div>
    <div className="sx-lower-grid">
      <section className="sx-panel"><PanelHead title="Stock needs attention" href="/seller/products" link="View all products"/><div className="sx-stock-list">{lowStock.map((product) => <div key={product.id}><b>{product.name}</b><span>{product.partNumber}</span><strong>{product.stock} units</strong><em>{product.stock === 0 ? "Out of stock" : "Low stock"}</em><Link href="/seller/products">Update stock</Link></div>)}{!lowStock.length ? <p className="sx-stock-clear"><Icon name="check"/>All Firebase inventory has at least 5 units.</p> : null}</div></section>
      <section className="sx-panel sx-rating-summary"><PanelHead title="Verified ratings" href="/seller/reviews" link="View all reviews"/><div><strong>{rating.count ? rating.average.toFixed(1) : "New"}{rating.count ? <small>/ 5</small> : null}</strong><div className="sx-stars">{rating.stars}</div><span>{rating.count ? `Based on ${rating.count} verified ${rating.count === 1 ? "review" : "reviews"}` : "No verified ratings yet"}</span></div><div className="sx-rating-bars">{rating.distribution.map(({ star, percentage }) => <div key={star}><b>{star} ★</b><i><span style={{width:`${percentage}%`}}/></i><em>{percentage}%</em></div>)}</div><small>Across all stores on this seller account</small></section>
    </div>
  </>;
}

export function SellerOrdersPage() {
  const { sellerOrders } = useSeller(); const [filter, setFilter] = useState("All");
  const shown = filter === "All" ? sellerOrders : sellerOrders.filter((order) => order.status === filter);
  return <><SellerTitle title="Seller orders" subtitle="Receive, prepare and complete every order assigned to your store"/><div className="sx-toolbar"><div className="sx-tabs">{["All","New","Packing","Packed","Dispatched","Delivered"].map((item) => <button className={filter === item ? "active" : ""} onClick={() => setFilter(item)} key={item}>{item}</button>)}</div><label className="sx-search"><Icon name="search"/><input placeholder="Search order, tracking ID or customer"/></label></div><section className="sx-panel"><SellerRideLookup/><SellerOrderTable orders={shown} all/></section></>;
}

export function SellerPaymentsPage() {
  const { sellerOrders, paymentVerifications, confirmPayment, markPaymentNotFound, setPaymentArchived } = useSeller();
  const [removed, setRemoved] = useState(false);
  const removedPayments = paymentVerifications.filter(isRemovedPayment);
  const visiblePayments = paymentVerifications.filter((order) => !isRemovedPayment(order));
  const shown = removed ? removedPayments : visiblePayments;
  const [workingId, setWorkingId] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const act = async (orderId: string, action: "confirm" | "missing" | "remove" | "restore") => {
    setWorkingId(orderId); setMessage(""); setError("");
    try {
      if (action === "confirm") await confirmPayment(orderId);
      else if (action === "missing") await markPaymentNotFound(orderId);
      else await setPaymentArchived(orderId, action === "remove");
      setMessage(action === "confirm" ? `${orderId} is paid and has moved to the fulfilment queue.` : action === "missing" ? `${orderId} was marked payment not found. The customer can correct the UTR.` : action === "remove" ? `${orderId} was removed from this list. Restore it from the Removed tab.` : `${orderId} was restored to Needs attention.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The payment could not be updated.");
    } finally {
      setWorkingId("");
    }
  };
  return <><SellerTitle title="Payments awaiting verification" subtitle="Confirm direct UPI receipts before orders enter the packing queue"/>
    <div className="sx-payment-tabs" role="group" aria-label="Payment list"><button type="button" aria-pressed={!removed} onClick={() => setRemoved(false)}>Needs attention <span>{visiblePayments.length}</span></button><button type="button" aria-pressed={removed} onClick={() => setRemoved(true)}>Removed <span>{removedPayments.length}</span></button></div>
    {message ? <div className="sx-product-success" role="status"><Icon name="check"/>{message}</div> : null}{error ? <p className="sx-form-error" role="alert">{error}</p> : null}
    <section className="sx-payment-verification-list">{shown.map((order) => <article className="sx-panel" key={order.id}><header><div><span>PARTX ORDER</span><h2>{order.id}</h2><p>{order.paymentSubmittedAt ?? order.placedAt}</p></div><Status status={order.paymentStatus === "VERIFICATION_FAILED" ? "Payment not found" : "Awaiting verification"}/></header><div className="sx-payment-amount"><span>Amount customer says they paid</span><strong>₹{order.total.toLocaleString("en-IN")}</strong><small>Direct to {order.sellerUpiNameSnapshot ?? order.storeName}</small></div><dl><div><dt>UPI reference / UTR</dt><dd>{order.paymentReference ?? "Not submitted"}</dd></div><div><dt>Customer</dt><dd>{order.customer.name}<small>{order.customer.phone}</small></dd></div><div><dt>Order items</dt><dd className="sx-payment-order-items">{sellerOrderItems(order).map((item) => <span key={`${item.productId ?? item.partNumber}-${item.productName}`}>{item.productName}<small>{item.partNumber} · Qty {item.quantity}</small></span>)}<small>{labelFulfilment(order.fulfilment)}</small></dd></div></dl>
      {removed ? <footer><span>Removed from the active list. Order and payment history are retained.</span><button className="sx-secondary" disabled={workingId === order.id} onClick={() => void act(order.id,"restore")}>Restore to list</button></footer> : order.paymentStatus === "PAYMENT_SUBMITTED" ? <footer><button className="sx-secondary" disabled={workingId === order.id} onClick={() => void act(order.id,"missing")}>Payment not found</button><button className="sx-primary" disabled={workingId === order.id} onClick={() => void act(order.id,"confirm")}>{workingId === order.id ? "Updating…" : "Confirm payment received"}</button></footer> : <footer><span>Waiting for a corrected reference. Removing this entry keeps its history; a new submission reappears automatically.</span><button className="sx-secondary" disabled={workingId === order.id} onClick={() => void act(order.id,"remove")}><Icon name="trash"/>{workingId === order.id ? "Removing…" : "Remove from list"}</button></footer>}
    </article>)}{!shown.length ? <div className="sx-panel sx-payment-empty"><Icon name="check"/><h2>{removed ? "No removed payments" : "No payments waiting"}</h2><p>{removed ? "Entries you remove can be restored from here." : "New and corrected UPI submissions will appear here in real time."}</p></div> : null}</section>
    <RazorpayPayments orders={sellerOrders}/>
  </>;
}

const razorpayCurrency = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });

function RazorpayPayments({ orders, preview = false }: { orders: SellerOrder[]; preview?: boolean }) {
  const captures = orders.filter((order) => order.paymentMethod === "razorpay" && order.paymentMode === "test"
    && order.paymentStatus === "PAID" && Number.isFinite(order.total) && order.total > 0)
    .toSorted((a, b) => (b.paymentVerifiedAtMillis ?? 0) - (a.paymentVerifiedAtMillis ?? 0));
  const total = captures.reduce((paise, order) => paise + Math.round(order.total * 100), 0) / 100;
  const rows = preview ? captures.slice(0, 5) : captures;

  return <section id="razorpay-payments" className="sx-panel sx-razorpay-payments" aria-label="Razorpay payments">
    <PanelHead title="Razorpay payments" href={preview ? "/seller/payments#razorpay-payments" : undefined} link={preview ? "View all Razorpay payments" : undefined}/>
    <div className="sx-razorpay-summary">
      <div><span>Captured in Test Mode</span><strong>{razorpayCurrency.format(total)}</strong></div>
      <p>{captures.length} captured {captures.length === 1 ? "payment" : "payments"} · Test Mode uses simulated funds.</p>
    </div>
    {rows.length > 0
      ? <ul className="sx-razorpay-list">{rows.map((order) => <RazorpayTestReceipt key={order.id} order={order} showTransfer={!preview}/>)}</ul>
      : <p className="sx-empty-row">Captured Razorpay test payments for your stores will appear here.</p>}
  </section>;
}

const testTransferLabels: Record<RazorpayTransferStatus, string> = {
  unlinked: "Route linked account was not configured for this order.",
  pending: "Test transfer pending.",
  processed: "Test transfer processed.",
  failed: "Test transfer failed. Check the Razorpay Route dashboard.",
  reversed: "Test transfer reversed.",
  partially_reversed: "Test transfer partially reversed.",
};

function RazorpayTestReceipt({ order, showTransfer }: { order: SellerOrder; showTransfer: boolean }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const refresh = async () => {
    setBusy(true);
    try { setMessage(testTransferLabels[(await checkRazorpayTransfer(order.id)).status]); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Could not check the test transfer."); }
    finally { setBusy(false); }
  };
  return <li>
    <div className="sx-razorpay-order">
      <Link href={sellerOrderHref(order.id)}>{order.id}</Link>
      <small>{order.storeName}{order.paymentVerifiedAt ? ` · ${order.paymentVerifiedAt}` : ""}</small>
      {order.paymentReference && <small>Payment ID {order.paymentReference}</small>}
      {message && <small role="status">{message}</small>}
    </div>
    <strong>{razorpayCurrency.format(order.total)}</strong>
    {showTransfer && <button type="button" className="sx-secondary" onClick={() => void refresh()} disabled={busy}>{busy ? "Checking…" : "Check test transfer"}</button>}
  </li>;
}

export function SellerPackingPage() {
  const { sellerOrders, sellerProducts } = useSeller();
  const queue = sellerOrders.filter((order) => ["New","Accepted","Packing","Packed"].includes(order.status));
  return <><SellerTitle title="Packing queue" subtitle="Pack every listed item before each fulfilment deadline"/><div className="sx-packing-list">{queue.map((order, index) => <article key={order.id}><div className="sx-pack-number">{String(index + 1).padStart(2,"0")}</div><div className="sx-pack-items"><span className="sx-pack-order-id">{order.id} · {sellerOrderItems(order).length} product{sellerOrderItems(order).length === 1 ? "" : "s"}</span>{sellerOrderItems(order).map((item) => <div className="sx-pack-item" key={`${item.productId ?? item.partNumber}-${item.productName}`}><Image src={sellerOrderItemImage(item, sellerProducts)} alt={item.productName} width={90} height={70}/><div><h2>{item.productName}</h2><p>{item.partNumber || "No part number"} · Quantity <b>{item.quantity}</b></p></div></div>)}<small>Tracking {order.trackingId}</small></div><div className="sx-pack-meta"><span>Fulfilment<b>{labelFulfilment(order.fulfilment)}</b></span><span>Pack by<b className="urgent">{order.deadline}</b></span><span>Customer<b>{order.customer.name}</b></span></div><div className="sx-pack-actions"><Status status={order.status}/><Link href={sellerOrderHref(order.id)}>Open order</Link>{nextStatus[order.status] && !order.riderDeliveryId ? <SellerOrderAction order={order}/> : null}</div></article>)}{!queue.length ? <div className="sx-queue-empty"><Icon name="box"/><h2>No orders waiting to be packed</h2><p>New paid or cash-on-delivery orders assigned to this store will appear here in real time.</p></div> : null}</div></>;
}

export function SellerOrderDetailPage({ id }: { id: string }) {
  const { sellerOrders, sellerProducts } = useSeller(); const order = sellerOrders.find((item) => item.id === id);
  if (!order) return <div className="sx-empty"><h1>Order not found</h1><Link href="/seller/orders">Return to orders</Link></div>;
  const items = sellerOrderItems(order);
  return <><Link className="sx-back" href="/seller/orders"><Icon name="back"/>All seller orders</Link><div className="sx-order-detail-head"><div><span>ORDER {order.id}</span><h1>{items.length} product{items.length === 1 ? "" : "s"} to pack</h1><p>Tracking ID {order.trackingId} · Assigned to {order.storeName ?? "AutoHub Mumbai"}</p></div><Status status={order.status}/></div><SellerDispatch key={order.id} order={order}/><SellerAfterSales order={order}/><div className="sx-detail-grid"><section className="sx-panel"><PanelHead title="Packing information"/><div className="sx-product-focus-list">{items.map((item, index) => <div className="sx-product-focus" key={`${item.productId ?? item.partNumber}-${item.productName}`}><Image src={sellerOrderItemImage(item, sellerProducts)} alt={item.productName} width={260} height={200}/><div><span>ITEM {index + 1} OF {items.length}</span><h2>{item.productName}</h2><p>Part number <b>{item.partNumber || "Not provided"}</b></p><strong>Quantity {item.quantity}</strong></div></div>)}</div><dl className="sx-detail-list">{order.status === "Delivered" ? <div><dt>Delivered at</dt><dd>{order.deliveredAt ?? "Delivery time unavailable"}</dd></div> : null}<div><dt>Pack deadline</dt><dd>{order.deadline}</dd></div><div><dt>Fulfilment</dt><dd>{labelFulfilment(order.fulfilment)}</dd></div><div><dt>Payment</dt><dd className="sx-payment-detail">{paymentLabel(order)}{order.paymentReference ? <small>Ref: {order.paymentReference}</small> : null}</dd></div><div><dt>Order total</dt><dd>₹{order.total.toLocaleString("en-IN")}</dd></div></dl>{nextStatus[order.status] && !order.riderDeliveryId ? <SellerOrderAction order={order}/> : null}</section><aside className="sx-panel"><PanelHead title="Customer & delivery"/><div className="sx-customer-card"><div className="sx-avatar">{initials(order.customer.name)}</div><div><b>{order.customer.name}</b><span>{order.customer.phone}</span><small>{maskEmail(order.customer.email)}</small></div></div><div className="sx-contact-actions"><a href={`tel:${order.customer.phone}`}><Icon name="phone"/>Call customer</a><button onClick={() => navigator.clipboard?.writeText(order.customer.phone)}><Icon name="copy"/>Copy number</button></div>{order.deliveryLocation ? <div className="sx-customer-card"><div><b>Delivery address</b><p>{order.deliveryLocation.address}</p>{typeof order.deliveryLocation.latitude === "number" && typeof order.deliveryLocation.longitude === "number" ? <a href={`https://www.google.com/maps/search/?api=1&query=${order.deliveryLocation.latitude},${order.deliveryLocation.longitude}`} target="_blank" rel="noopener noreferrer">Open delivery map</a> : null}</div></div> : null}<p className="sx-privacy-note">Customer details are shown only for fulfilment and order support.</p><Link className="sx-secondary sx-wide" href={`/seller/tickets?order=${order.id}`}><Icon name="ticket"/>View related tickets</Link></aside></div></>;
}

export function SellerTicketsPage() {
  const { tickets, resolveTicket } = useSeller(); const [tab,setTab] = useState("Open"); const [selectedId,setSelectedId] = useState(tickets.find((ticket) => ticket.status === "Open")?.id ?? tickets[0]?.id); const [note,setNote] = useState(""); const [resolved,setResolved] = useState(false); const [closing,setClosing]=useState(false); const [error,setError]=useState("");
  const shown = tab === "All" ? tickets : tickets.filter((ticket) => ticket.status === tab);
  const selected = tickets.find((ticket) => ticket.id === selectedId) ?? shown[0];
  const close = async () => { if (!selected) return; setClosing(true); setError(""); try { await resolveTicket(selected.id,note); setResolved(true); } catch(reason) { setError(reason instanceof Error?reason.message:"The ticket could not be resolved."); } finally { setClosing(false); } };
  return <><SellerTitle title="Customer support tickets" subtitle="Manage issues across all stores on this seller account"/><div className="sx-toolbar"><div className="sx-tabs">{["Open","Resolved","All"].map((item) => <button className={tab===item?"active":""} onClick={() => setTab(item)} key={item}>{item}<span>{item === "Open" ? tickets.filter((ticket)=>ticket.status==="Open").length : item === "Resolved" ? tickets.filter((ticket)=>ticket.status==="Resolved").length : tickets.length}</span></button>)}</div><label className="sx-search"><Icon name="search"/><input placeholder="Search ticket, order or customer"/></label></div><div className="sx-ticket-layout"><section className="sx-panel sx-ticket-list"><div className="sx-ticket-table-head"><span>Ticket ID</span><span>Order</span><span>Customer</span><span>Issue</span><span>Created</span><span>Priority</span><span>Status</span></div>{shown.map((ticket) => <button className={selected?.id===ticket.id?"active":""} onClick={() => {setSelectedId(ticket.id);setResolved(false);setNote(ticket.internalNote??"");setError("");}} key={ticket.id}><b>{ticket.id}</b><span>{ticket.orderId}</span><span>{ticket.customer.name}</span><span>{ticket.issue}</span><span>{ticket.createdAt}</span><em className={`priority-${ticket.priority.toLowerCase()}`}>{ticket.priority}</em><Status status={ticket.status}/></button>)}{!shown.length ? <div className="sx-empty-row">No {tab.toLowerCase()} tickets.</div> : null}</section>{selected ? <aside className="sx-panel sx-ticket-detail"><div className="sx-ticket-title"><div><h2>{selected.id}</h2><p>{selected.storeName} · Order: {selected.orderId}</p></div><div><em className={`priority-${selected.priority.toLowerCase()}`}>{selected.priority}</em><Status status={selected.status}/></div></div><DetailBlock icon="user" label="Customer"><div className="sx-detail-customer"><div><b>{selected.customer.name}</b><span>{selected.customer.phone}</span><small>{maskEmail(selected.customer.email)}</small></div><div><a href={`tel:${selected.customer.phone}`}><Icon name="phone"/>Call customer</a><button onClick={()=>navigator.clipboard?.writeText(selected.customer.phone)}><Icon name="copy"/>Copy number</button></div></div></DetailBlock><DetailBlock icon="ticket" label="Issue"><b>{selected.issue}</b></DetailBlock><DetailBlock icon="orders" label="Customer message"><p>{selected.message}</p></DetailBlock><div className="sx-product-compare"><div><span>Ordered product</span><b>{selected.orderedProduct}</b></div><div><span>Delivered product</span><b>{selected.deliveredProduct ?? "Not provided"}</b></div></div><label className="sx-note">Seller internal note (optional)<textarea value={note} onChange={(event)=>setNote(event.target.value)} placeholder="Add a note for internal reference…"/><small>Notes are only visible to your team.</small></label>{error?<p className="sx-form-error" role="alert">{error}</p>:null}{selected.status === "Open" ? <div className="sx-ticket-actions"><a href={`tel:${selected.customer.phone}`} className="sx-secondary"><Icon name="phone"/>Contact customer</a><button className="sx-primary" disabled={closing} onClick={()=>void close()}>{closing?"Closing…":"Resolve & close ticket"}</button></div> : <div className="sx-resolved"><Icon name="check"/>Resolved {selected.resolvedAt}. Resolution saved to ticket history.</div>}{resolved ? <div className="sx-resolved"><Icon name="check"/>Ticket closed successfully and moved to Resolved.</div> : null}</aside> : null}</div></>;
}

export function SellerProductsPage() {
  const { productOverrides, updateProduct, sellerProducts, addProduct, addProducts, updateSellerProduct, uploadProductImage } = useSeller();
  const products = getDemoCatalog();
  const [catalogView, setCatalogView] = useState<"inventory" | "demo">("inventory");
  const [adding, setAdding] = useState(false);
  const [spreadsheet, setSpreadsheet] = useState<ProductSpreadsheet | null>(null);
  const [readingSpreadsheet, setReadingSpreadsheet] = useState(false);
  const [message, setMessage] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const chooseSpreadsheet = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setReadingSpreadsheet(true); setMessage("");
    try { setSpreadsheet(await readProductSpreadsheet(file, sellerProducts)); }
    catch (reason) { setSpreadsheet({ fileName: file.name, products: [], errors: [reason instanceof Error ? reason.message : "The workbook could not be read."] }); }
    finally { setReadingSpreadsheet(false); }
  };
  return <>
    <div className="sx-product-page-head">
      <SellerTitle title="Products & prices" subtitle="Manage what your store sells, its price and live stock"/>
      <div className="sx-product-head-actions">
        <a className="sx-secondary" href="/templates/PartX_Product_Upload_Template.xlsx" download><Icon name="download"/>Download Excel template</a>
        <button className="sx-secondary" disabled={readingSpreadsheet} onClick={() => fileInput.current?.click()}><Icon name="upload"/>{readingSpreadsheet?"Reading Excel…":"Upload Excel"}</button>
        <button className="sx-primary" onClick={() => setAdding(true)}><Icon name="plus"/>Add product</button>
        <input ref={fileInput} className="sx-hidden-file" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => void chooseSpreadsheet(event)}/>
      </div>
    </div>
    {message ? <div className="sx-product-success" role="status"><Icon name="check"/>{message}</div> : null}
    <div className="sx-catalog-tabs" role="tablist" aria-label="Product catalogue view">
      <button type="button" role="tab" aria-selected={catalogView === "inventory"} className={catalogView === "inventory" ? "active" : ""} onClick={() => setCatalogView("inventory")}>My products <span>{sellerProducts.length}</span></button>
      <button type="button" role="tab" aria-selected={catalogView === "demo"} className={catalogView === "demo" ? "active" : ""} onClick={() => setCatalogView("demo")}>Demo catalogue <span>{products.length}</span></button>
    </div>
    {catalogView === "inventory" ? <section className="sx-panel">
      <PanelHead title={`Your Firebase products (${sellerProducts.length})`}/>
      {sellerProducts.length ? <div className="sx-product-table"><div className="sx-product-table-head"><span>Product</span><span>Part number</span><span>Your price</span><span>Stock</span><span>Status</span><span>Action</span></div>{sellerProducts.map((product) => <SellerProductEditor key={`${product.id}-${product.sellingPrice}-${product.stock}`} product={product} save={updateSellerProduct} uploadImage={uploadProductImage}/>)}</div> : <div className="sx-product-empty"><span><Icon name="box"/></span><h2>No products added yet</h2><p>Add your first part with its price, stock and vehicle compatibility.</p><button className="sx-primary" onClick={() => setAdding(true)}>Add your first product</button></div>}
    </section> : <section className="sx-panel">
      <PanelHead title="Demo catalogue pricing"/>
      <div className="sx-product-table"><div className="sx-product-table-head"><span>Product</span><span>Part number</span><span>Your price</span><span>Stock</span><span>Status</span><span>Action</span></div>{products.map((product) => <ProductEditor key={product.id} product={product} current={productOverrides[product.partNumber] ?? {price:product.price,stock:product.stock}} save={updateProduct}/>)}</div>
    </section>}
    {adding ? <AddProductDialog existingProducts={sellerProducts} close={() => setAdding(false)} submit={async (product, image) => { await addProduct(product, image); setAdding(false); setMessage(`${product.name} was published${image ? " with its product image" : ""} to your store.`); }}/> : null}
    {spreadsheet ? <SpreadsheetImportDialog spreadsheet={spreadsheet} close={() => setSpreadsheet(null)} submit={async () => { await addProducts(spreadsheet.products); setSpreadsheet(null); setMessage(`${spreadsheet.products.length} products were imported into your Firebase inventory.`); }}/> : null}
  </>;
}

export function SellerReviewsPage() {
  const { ratings } = useSeller();
  const { user } = usePartX();
  const storeRatings = ratings;
  const summary = ratingSummary(storeRatings);
  return <><SellerTitle title="Verified customer ratings" subtitle={`Ratings submitted across ${user?.storeIds?.length ?? 0} seller ${user?.storeIds?.length === 1 ? "store" : "stores"}`}/><div className="sx-reviews-layout"><section className="sx-panel sx-rating-hero"><strong>{summary.count ? summary.average.toFixed(1) : "New"}{summary.count ? <small>/ 5</small> : null}</strong><div className="sx-stars">{summary.stars}</div><p>{summary.count ? `${summary.count} verified store ${summary.count === 1 ? "rating" : "ratings"}` : "No verified ratings yet"}</p><span>Displayed during customer store selection</span></section><section className="sx-review-list">{storeRatings.map((rating) => <article className="sx-panel" key={rating.id}><div><b>{rating.customerName}</b><span>{"★".repeat(rating.stars)}{"☆".repeat(5-rating.stars)}</span></div><p>{rating.comment || "No written comment."}</p><small><Icon name="check"/>Verified purchase · {rating.storeName} · {rating.orderId} · {rating.createdAt}</small></article>)}{!storeRatings.length ? <div className="sx-empty-row">No verified customer ratings for your stores yet.</div> : null}</section></div></>;
}

export function SellerSettingsPage() {
  const [profileSaved,setProfileSaved] = useState(false);
  const [paymentSaved, setPaymentSaved] = useState(false);
  const [savingPayment, setSavingPayment] = useState(false);
  const [paymentError, setPaymentError] = useState("");
  const [announcementMessage, setAnnouncementMessage] = useState("");
  const [announcementError, setAnnouncementError] = useState("");
  const [savingAnnouncement, setSavingAnnouncement] = useState(false);
  const { user, stores } = usePartX();
  const currentStore = stores.find((store) => user?.storeIds?.includes(store.id));
  const [photoStoreId, setPhotoStoreId] = useState("");
  const ownedStores = stores.filter((store) => store.sellerId === user?.id && Boolean(user?.id));
  const photoStore = ownedStores.find((store) => store.id === photoStoreId) ?? ownedStores[0];
  const razorpay = useRazorpayAvailability(currentStore?.id, user?.id);
  const { paymentSettings, announcements, savePaymentSettings, addAnnouncement, setAnnouncementActive, removeAnnouncement } = useSeller();
  const defaults: StorePaymentSettings = paymentSettings ?? { upiId: "", upiDisplayName: user?.storeName ?? "", upiEnabled: false, codEnabled: true };
  const savePayments = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setPaymentError(""); setSavingPayment(true);
    const data = new FormData(event.currentTarget);
    try {
      await savePaymentSettings({ upiId: String(data.get("upiId") ?? ""), upiDisplayName: String(data.get("upiDisplayName") ?? ""), upiEnabled: data.get("upiEnabled") === "on", codEnabled: data.get("codEnabled") === "on" });
      setPaymentSaved(true);
    } catch (reason) {
      setPaymentError(reason instanceof Error ? reason.message : "Payment settings could not be saved.");
    } finally {
      setSavingPayment(false);
    }
  };
  const publishAnnouncement = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setAnnouncementError(""); setAnnouncementMessage(""); setSavingAnnouncement(true);
    const form = event.currentTarget;
    const data = new FormData(form);
    try {
      await addAnnouncement(data.get("type") === "seller" ? "seller" : "arrival", String(data.get("text") ?? ""));
      form.reset();
      setAnnouncementMessage("Live banner update published.");
    } catch (reason) {
      setAnnouncementError(reason instanceof Error ? reason.message : "The live update could not be published.");
    } finally {
      setSavingAnnouncement(false);
    }
  };
  return <>
    <SellerTitle title="Store settings" subtitle="Manage seller identity, hours, fulfilment and payment preferences"/>
    <div className="sx-settings-grid">
      <section className="sx-panel sx-settings">
      <form onSubmit={(event)=>{event.preventDefault();setProfileSaved(true);}}>
        <PanelHead title="Store profile"/><div className="sx-form-grid"><label>Store name<input defaultValue={user?.storeName ?? "Your store"}/></label><label>Seller owner<input defaultValue={user?.name ?? "Store owner"}/></label><label>Phone<input defaultValue={user?.mobile ?? ""}/></label><label>GSTIN<input placeholder="Add GSTIN"/></label><label>Business hours<input defaultValue="9:00 AM – 9:00 PM"/></label><label>Delivery radius<input defaultValue="8 km"/></label></div><label className="sx-check"><input type="checkbox" defaultChecked/>Receive new-order and urgent-ticket browser alerts</label><button className="sx-primary" type="submit">{profileSaved?"Settings saved":"Save store settings"}</button><p>Your seller account can add products and receive orders immediately.</p>
      </form>
        {currentStore ? <StoreLocationEditor key={currentStore.id} storeId={currentStore.id} initialLocation={currentStore.location}/> : null}
        {user && photoStore && <section className="sx-store-photo">
          <h2>Store photo</h2>
          <p>This photo appears in Shop by store and on your store page.</p>
          {ownedStores.length > 1 && <label>Store<select value={photoStore.id} onChange={(event) => setPhotoStoreId(event.target.value)}>
            {ownedStores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}
          </select></label>}
          <div className="sx-store-photo-preview"><UploadedPhoto url={photoStore.photoUrl} alt={photoStore.name} fallback={<Icon name="store"/>}/></div>
          <PhotoControls key={photoStore.id} label="store photo" hasPhoto={Boolean(photoStore.photoUrl)}
            save={(image) => saveStorePhoto(user.id, photoStore.id, image)}/>
        </section>}
      </section>
      <form className="sx-panel sx-settings sx-payment-settings" key={`${defaults.upiId}-${defaults.upiEnabled}-${defaults.codEnabled}`} onSubmit={(event) => void savePayments(event)}>
        <PanelHead title="Payment settings"/>{razorpay?.enabled && <p><b>Razorpay Test Mode enabled.</b> {razorpay.route ? "Linked seller account configured for test transfers." : "Test checkout is available. Route is required to test seller transfers."}</p>}<p>Customers pay your store directly. PartX currently charges 0% commission and does not hold the payment.</p><label>UPI ID<input name="upiId" defaultValue={defaults.upiId} placeholder="store@bank" autoComplete="off"/></label><label>UPI account / display name<input name="upiDisplayName" defaultValue={defaults.upiDisplayName} placeholder="Name customers see in their UPI app"/></label><label className="sx-check"><input name="upiEnabled" type="checkbox" defaultChecked={defaults.upiEnabled}/>Enable direct UPI payments</label><label className="sx-check"><input name="codEnabled" type="checkbox" defaultChecked={defaults.codEnabled}/>Enable cash on delivery</label>{paymentError ? <p className="sx-form-error" role="alert">{paymentError}</p> : null}<button className="sx-primary" type="submit" disabled={savingPayment}>{savingPayment ? "Saving…" : paymentSaved ? "Payment settings saved" : "Save payment settings"}</button><small>Use a verified business/merchant UPI ID. Personal VPAs may be flagged or declined by payment apps. PartX never asks for or stores your UPI PIN.</small>
      </form>
      <section className="sx-panel sx-settings sx-announcement-settings">
        <PanelHead title="Live banner updates"/><p>Publish a new arrival or announce an upcoming seller. Active updates appear instantly on the customer banner.</p>
        <form onSubmit={(event) => void publishAnnouncement(event)}><label>Update type<select name="type" defaultValue="arrival"><option value="arrival">New arrival</option><option value="seller">Upcoming seller</option></select></label><label>Banner message<input name="text" required minLength={5} maxLength={100} placeholder="e.g. BMW X1 air filters now available"/></label><button className="sx-primary" type="submit" disabled={savingAnnouncement}>{savingAnnouncement ? "Publishing…" : "Publish live update"}</button></form>
        {announcementMessage ? <p className="sx-product-success" role="status"><Icon name="check"/>{announcementMessage}</p> : null}{announcementError ? <p className="sx-form-error" role="alert">{announcementError}</p> : null}
        <div className="sx-announcement-list">{announcements.map((announcement) => <article key={announcement.id}><div><span>{announcement.type === "seller" ? "UPCOMING SELLER" : "NEW ARRIVAL"}</span><b>{announcement.text}</b></div><button type="button" onClick={() => void setAnnouncementActive(announcement.id, !announcement.active)}>{announcement.active ? "Unpublish" : "Publish"}</button><button type="button" onClick={() => void removeAnnouncement(announcement.id)}>Remove</button></article>)}{!announcements.length ? <small>No store updates published yet.</small> : null}</div>
      </section>
    </div>
  </>;
}

function SellerOrderTable({ orders, all=false }: { orders: SellerOrder[]; all?: boolean }) {
  return <div className="sx-table-wrap"><div className="sx-order-table sx-order-head"><span>Order ID</span><span>Placed at</span><span>Customer</span><span>Products to pack</span><span>Total qty</span><span>Fulfilment</span><span>Payment</span><span>{all?"Status":"Deadline"}</span><span>Action</span></div>{orders.map((order) => <div className="sx-order-table" key={order.id}><b>{order.id}</b>{Boolean(order.afterSalesCount) && <small>{order.afterSalesCount} return / replacement requests</small>}<span>{order.placedAt}</span><span><b>{order.customer.name}</b><small>{order.customer.phone}</small></span><span className="sx-order-items">{sellerOrderItems(order).map((item) => <span key={`${item.productId ?? item.partNumber}-${item.productName}`}><b>{item.productName}</b><small>{item.partNumber || "No part number"} · Qty {item.quantity}</small></span>)}<small>{order.storeName ?? "PartX seller"}</small></span><span>{sellerOrderItems(order).reduce((total, item) => total + item.quantity, 0)}</span><span>{labelFulfilment(order.fulfilment)}</span><span className={`payment-${order.paymentStatus.toLowerCase()}`}>{paymentLabel(order)}{order.paymentReference ? <small>{order.paymentReference}</small> : null}</span><span>{all?<Status status={order.status}/>:order.deadline}</span><Link className="sx-primary" href={sellerOrderHref(order.id)}>Open order</Link></div>)}{!orders.length ? <div className="sx-empty-row">No real orders have been assigned to this store yet.</div> : null}</div>;
}

function paymentLabel(order: SellerOrder) {
  if (order.paymentMethod === "razorpay") return order.paymentStatus === "PAID" ? "Razorpay test payment verified" : "Razorpay test payment pending";
  if (order.codCollected) return "Cash collected by rider · Settlement to reconcile";
  if (order.paymentStatus === "COD" || order.paymentStatus === "PAYMENT_DUE") return "Collect on delivery";
  if (order.paymentStatus === "Pending" || order.paymentStatus === "PENDING") return "Payment pending";
  if (order.paymentStatus === "PAYMENT_SUBMITTED") return "Verify UPI payment";
  if (order.paymentStatus === "VERIFICATION_FAILED") return "Payment not found";
  return order.paymentMode === "live" ? "Payment verified" : "Test payment";
}

function ProductEditor({ product,current,save }: { product: ReturnType<typeof getDemoCatalog>[number]; current:{price:number;stock:number}; save:(partNumber:string,price:number,stock:number)=>void }) {
  const [price,setPrice]=useState(current.price); const [stock,setStock]=useState(current.stock); const [saved,setSaved]=useState(false);
  return <div className="sx-product-row"><span><Image src={`/parts/${product.imageIndex}-v2.png`} alt="" width={74} height={58}/><b>{product.name}</b></span><span>{product.partNumber}</span><label>₹<input type="number" value={price} onChange={(event)=>setPrice(Number(event.target.value))}/></label><input type="number" value={stock} onChange={(event)=>setStock(Number(event.target.value))}/><Status status={stock===0?"Out of stock":stock<5?"Low stock":"Active"}/><button onClick={()=>{save(product.partNumber,price,stock);setSaved(true);}}>{saved?"Saved":"Save"}</button></div>;
}

function SellerProductEditor({ product, save, uploadImage }: { product: SellerProduct; save: (productId: string, sellingPrice: number, stock: number, policy: { returnable: boolean; replaceable: boolean }) => Promise<void>; uploadImage: (productId: string, image: File, onProgress?: (progress: number) => void) => Promise<void> }) {
  const [price, setPrice] = useState(product.sellingPrice);
  const [stock, setStock] = useState(product.stock);
  const [returnable, setReturnable] = useState(product.returnable === true);
  const [replaceable, setReplaceable] = useState(product.replaceable === true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [imageError, setImageError] = useState("");
  const submit = async () => {
    setSaving(true); setSaved(false);
    try { await save(product.id, price, stock, { returnable, replaceable }); setSaved(true); } catch { setImageError("Product settings could not be saved."); } finally { setSaving(false); }
  };
  const chooseImage = async (event: ChangeEvent<HTMLInputElement>) => {
    const image = event.target.files?.[0]; event.target.value = "";
    if (!image) return;
    setUploadingImage(true); setUploadProgress(0); setImageError("");
    try { await uploadImage(product.id, image, setUploadProgress); }
    catch (reason) { setImageError(reason instanceof Error ? reason.message : "Image upload failed."); }
    finally { setUploadingImage(false); }
  };
  return <div className="sx-product-row"><span>{product.imageUrl ? <Image src={product.imageUrl} alt={product.name} width={74} height={58}/> : <span className="sx-product-placeholder"><Icon name="box"/></span>}<b>{product.name}<small>{product.brand} · {product.sku}{product.barcode ? ` · ${product.barcode}` : ""}</small><span className="sx-product-policy"><label><input type="checkbox" checked={returnable} onChange={(event) => setReturnable(event.target.checked)}/>Returnable</label><label><input type="checkbox" checked={replaceable} onChange={(event) => setReplaceable(event.target.checked)}/>Replaceable</label></span><label className="sx-product-image-upload"><Icon name="upload"/>{uploadingImage?`Uploading ${uploadProgress}%`:product.imageUrl?"Change image":"Add image"}<input className="sx-hidden-file" type="file" accept="image/jpeg,image/png,image/webp" disabled={uploadingImage} onChange={(event) => void chooseImage(event)}/></label>{uploadingImage ? <span className="sx-upload-progress" aria-label={`Image upload ${uploadProgress}%`}><i style={{ width: `${uploadProgress}%` }}/></span> : null}{imageError ? <small className="sx-image-error" role="alert">{imageError}</small> : null}</b></span><span>{product.partNumber}</span><label>₹<input type="number" min="0" value={price} onChange={(event) => setPrice(Number(event.target.value))}/></label><input type="number" min="0" value={stock} onChange={(event) => setStock(Number(event.target.value))}/><Status status={stock===0?"Out of stock":stock<5?"Low stock":"Active"}/><button disabled={saving} onClick={() => void submit()}>{saving?"Saving…":saved?"Saved":"Save"}</button></div>;
}

type ProductSpreadsheet = { fileName: string; products: NewSellerProduct[]; errors: string[] };

async function readProductSpreadsheet(file: File, existingProducts: SellerProduct[]): Promise<ProductSpreadsheet> {
  const { readSheet } = await import("read-excel-file/browser");
  const rows = await readSheet(file, "Products");
  const expectedHeaders = ["Product Name", "Brand", "Category", "Part Number", "SKU", "Barcode", "Condition", "MRP", "Selling Price", "GST Rate", "Stock", "Warranty", "Vehicle Compatibility", "Description"];
  const headerIndex = rows.findIndex((row) => expectedHeaders.every((header, index) => String(row[index] ?? "").trim() === header));
  if (headerIndex < 0) throw new Error("The Products sheet or PartX column headings are missing. Download a fresh template and try again.");
  const errors: string[] = [];
  const products: NewSellerProduct[] = [];
  const knownSkus = new Set(existingProducts.map((product) => product.sku.trim().toLowerCase()));
  const importedSkus = new Set<string>();
  const conditions = new Set(["New", "Refurbished", "Used"]);
  rows.slice(headerIndex + 1).forEach((row, offset) => {
    const excelRow = headerIndex + offset + 2;
    if (row.every((cell) => cell === null || String(cell).trim() === "")) return;
    const text = (index: number) => String(row[index] ?? "").trim();
    const sku = text(4).toUpperCase();
    if (sku.startsWith("SAMPLE-")) return;
    const barcode = text(5);
    const product: NewSellerProduct = {
      name: text(0), brand: text(1), category: text(2), partNumber: text(3).toUpperCase(), sku,
      ...(barcode ? { barcode } : {}), condition: text(6) as NewSellerProduct["condition"], mrp: Number(row[7]), sellingPrice: Number(row[8]),
      gstRate: Number(row[9]), stock: Number(row[10]), warranty: text(11), compatibility: text(12), description: text(13),
    };
    const missing = expectedHeaders.filter((_, index) => ![5, 9].includes(index) && (row[index] === null || String(row[index]).trim() === ""));
    const rowErrors: string[] = [];
    if (missing.length) rowErrors.push(`missing ${missing.join(", ")}`);
    if (!categorySelection(product.category).category) rowErrors.push("invalid category");
    if (!conditions.has(product.condition)) rowErrors.push("invalid condition");
    if (![0, 5, 12, 18, 28].includes(product.gstRate)) rowErrors.push("invalid GST rate");
    if (!Number.isFinite(product.mrp) || product.mrp < 0) rowErrors.push("invalid MRP");
    if (!Number.isFinite(product.sellingPrice) || product.sellingPrice < 0) rowErrors.push("invalid selling price");
    if (product.sellingPrice > product.mrp) rowErrors.push("selling price is higher than MRP");
    if (!Number.isInteger(product.stock) || product.stock < 0) rowErrors.push("stock must be a whole number");
    if (knownSkus.has(sku.toLowerCase())) rowErrors.push("SKU already exists in your store");
    if (importedSkus.has(sku.toLowerCase())) rowErrors.push("duplicate SKU in this workbook");
    if (rowErrors.length) { errors.push(`Row ${excelRow}: ${rowErrors.join("; ")}.`); return; }
    importedSkus.add(sku.toLowerCase());
    products.push(product);
  });
  if (!products.length && !errors.length) errors.push("No products were found. Delete the sample row and add at least one real product.");
  return { fileName: file.name, products, errors };
}

function SpreadsheetImportDialog({ spreadsheet, close, submit }: { spreadsheet: ProductSpreadsheet; close: () => void; submit: () => Promise<void> }) {
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");
  const runImport = async () => {
    setImporting(true); setError("");
    try { await submit(); } catch (reason) { setError(reason instanceof Error ? reason.message : "Products could not be imported."); setImporting(false); }
  };
  return <div className="sx-dialog-backdrop" role="presentation"><div className="sx-product-dialog sx-import-dialog" role="dialog" aria-modal="true" aria-labelledby="import-products-title"><header><div><span>EXCEL BULK UPLOAD</span><h2 id="import-products-title">Review product import</h2><p>{spreadsheet.fileName}</p></div><button type="button" onClick={close} aria-label="Close Excel import"><Icon name="close"/></button></header><div className="sx-import-body"><div className="sx-import-summary"><div><strong>{spreadsheet.products.length}</strong><span>Ready to import</span></div><div className={spreadsheet.errors.length ? "has-errors" : ""}><strong>{spreadsheet.errors.length}</strong><span>Rows needing attention</span></div><div><Icon name="box"/><span>Images can be added later from product editing.</span></div></div>{spreadsheet.products.length ? <div className="sx-import-preview"><div><b>Product</b><b>SKU</b><b>Price</b><b>Stock</b></div>{spreadsheet.products.slice(0,8).map((product) => <div key={product.sku}><span>{product.name}<small>{product.brand} · {product.category}</small></span><span>{product.sku}</span><span>₹{product.sellingPrice.toLocaleString("en-IN")}</span><span>{product.stock}</span></div>)}{spreadsheet.products.length > 8 ? <p>+ {spreadsheet.products.length - 8} more valid products</p> : null}</div> : null}{spreadsheet.errors.length ? <section className="sx-import-errors"><h3>Fix these rows</h3>{spreadsheet.errors.map((message) => <p key={message}>{message}</p>)}</section> : null}{error ? <p className="sx-form-error" role="alert">{error}</p> : null}</div><footer><button type="button" className="sx-secondary" onClick={close}>Cancel</button><button type="button" className="sx-primary" disabled={importing || !spreadsheet.products.length} onClick={() => void runImport()}>{importing?"Importing…":`Import ${spreadsheet.products.length} products`}</button></footer></div></div>;
}

function AddProductDialog({ existingProducts, close, submit }: { existingProducts: SellerProduct[]; close: () => void; submit: (product: NewSellerProduct, image?: File) => Promise<void> }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const selectedCategory = partCategories.find((group) => group.id === categoryId);
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setError("");
    const data = new FormData(event.currentTarget);
    if (!selectedCategory) { setError("Choose a category."); return; }
    const { subcategory } = categorySelection(categoryId, String(data.get("subcategory") ?? ""));
    const barcode = String(data.get("barcode") ?? "").trim();
    const product: NewSellerProduct = {
      returnable: data.get("returnable") === "on",
      replaceable: data.get("replaceable") === "on",
      name: String(data.get("name") ?? "").trim(),
      brand: String(data.get("brand") ?? "").trim(),
      category: selectedCategory.name,
      ...(subcategory ? { subcategory } : {}),
      partNumber: String(data.get("partNumber") ?? "").trim().toUpperCase(),
      sku: String(data.get("sku") ?? "").trim().toUpperCase(),
      ...(barcode ? { barcode } : {}),
      condition: String(data.get("condition")) as NewSellerProduct["condition"],
      mrp: Number(data.get("mrp")),
      sellingPrice: Number(data.get("sellingPrice")),
      gstRate: Number(data.get("gstRate")),
      stock: Number(data.get("stock")),
      warranty: String(data.get("warranty") ?? "").trim(),
      description: String(data.get("description") ?? "").trim(),
      compatibility: String(data.get("compatibility") ?? "").trim(),
    };
    if (product.sellingPrice > product.mrp) { setError("Selling price cannot be higher than MRP."); return; }
    if (existingProducts.some((item) => item.sku.toLowerCase() === product.sku.toLowerCase())) { setError("This SKU already exists in your store."); return; }
    setSaving(true);
    const image = data.get("image");
    try { await submit(product, image instanceof File && image.size ? image : undefined); } catch (reason) { setError(reason instanceof Error ? reason.message : "Product could not be saved. Check Firebase access and try again."); setSaving(false); }
  };
  return <div className="sx-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}><div className="sx-product-dialog" role="dialog" aria-modal="true" aria-labelledby="add-product-title"><header><div><span>SELLER INVENTORY</span><h2 id="add-product-title">Add a product</h2><p>Publish a part with its image, price, stock and fitment details.</p></div><button type="button" onClick={close} aria-label="Close add product form"><Icon name="close"/></button></header><form onSubmit={save}><fieldset className="sx-product-policy"><legend>48-hour policy after delivery</legend><label><input name="returnable" type="checkbox"/>Allow returns</label><label><input name="replaceable" type="checkbox"/>Allow replacements</label></fieldset><label className="sx-product-image-field">Product image <span>JPG, PNG or WebP · maximum 5 MB</span><input name="image" type="file" accept="image/jpeg,image/png,image/webp"/></label><div className="sx-product-form-grid"><label>Product name<input name="name" required placeholder="e.g. BMW Air Filter"/></label><label>Brand<input name="brand" required placeholder="e.g. Bosch"/></label><label>Category<select name="category" required value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
          <option value="" disabled>Select category</option>
          {partCategories.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
        </select></label>
        {selectedCategory && selectedCategory.children.length > 0 && <label>Part type (optional)
          <select name="subcategory" key={categoryId} defaultValue="">
            <option value="">Select part type</option>
            {selectedCategory.children.map((type) => <option key={type.id} value={type.id}>{type.name}</option>)}
          </select>
        </label>}
        <label>Condition<select name="condition" defaultValue="New"><option>New</option><option>Refurbished</option><option>Used</option></select></label><label>Manufacturer part number<input name="partNumber" required placeholder="e.g. F026400492"/></label><label>Your SKU<input name="sku" required placeholder="e.g. ARR-BMW-AF-001"/></label><label>Barcode / EAN / UPC (optional)<input name="barcode" inputMode="numeric" placeholder="Scan or enter the code"/></label><label>MRP (₹)<input name="mrp" type="number" min="0" required/></label><label>Selling price (₹)<input name="sellingPrice" type="number" min="0" required/></label><label>GST rate<select name="gstRate" defaultValue="18"><option value="0">0%</option><option value="5">5%</option><option value="12">12%</option><option value="18">18%</option><option value="28">28%</option></select></label><label>Available stock<input name="stock" type="number" min="0" required/></label><label>Warranty<input name="warranty" required placeholder="e.g. 6 months"/></label><label>Vehicle compatibility<input name="compatibility" required placeholder="e.g. BMW X1 2020–2024 Diesel"/></label></div><label className="sx-product-description">Description<textarea name="description" required placeholder="Part specifications, fitment notes and box contents"/></label>{error ? <p className="sx-form-error" role="alert">{error}</p> : null}<footer><button type="button" className="sx-secondary" onClick={close}>Cancel</button><button type="submit" className="sx-primary" disabled={saving}>{saving?"Publishing…":"Publish product"}</button></footer></form></div></div>;
}

function SellerTitle({ title,subtitle }: { title:string;subtitle:string }) { return <div className="sx-page-title"><h1>{title}</h1><p>{subtitle}</p></div>; }
function PanelHead({ title,href,link }: { title:string;href?:string;link?:string }) { return <div className="sx-panel-head"><h2>{title}<i/></h2>{href&&link?<Link href={href}>{link}<Icon name="arrow"/></Link>:null}</div>; }
function Stat({href,icon,label,value,action}:{href:string;icon:string;label:string;value:string|number;action:string}) { return <Link href={href}><Icon name={icon}/><span>{label}<i/></span><strong>{value}</strong><small>{action}<Icon name="arrow"/></small></Link>; }
function Status({status}:{status:string}) { return <em className={`sx-status status-${status.toLowerCase().replaceAll(" ","-")}`}>{status}</em>; }
function DetailBlock({icon,label,children}:{icon:string;label:string;children:React.ReactNode}) { return <section className="sx-detail-block"><span><Icon name={icon}/>{label}</span>{children}</section>; }
function labelFulfilment(value: SellerOrder["fulfilment"]) { return value === "delivery" ? "Delivery" : value === "pickup" ? "Pickup" : "Garage"; }
function SellerOrderAction({ order }: { order: SellerOrder }) {
  const { updateOrderStatus } = useSeller();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const next = nextStatus[order.status];
  if (!next) return null;
  const label = order.fulfilment === "pickup" && order.status === "Packed" ? "Mark ready for pickup"
    : order.fulfilment === "pickup" && order.status === "Dispatched" ? "Mark collected" : actionFor(order.status);
  return <div>
    <button type="button" className="sx-primary" disabled={busy} onClick={async () => {
      setBusy(true);
      setError("");
      try { await updateOrderStatus(order.id, next); }
      catch (reason) { setError(reason instanceof Error ? reason.message : "Could not update the order."); }
      finally { setBusy(false); }
    }}>{busy ? "Saving…" : label}</button>
    {error && <small role="alert">{error}</small>}
  </div>;
}

function actionFor(status: SellerOrderStatus) { return status === "New" ? "Accept order" : status === "Accepted" ? "Start packing" : status === "Packing" ? "Mark as packed" : status === "Packed" ? "Hand to courier" : status === "Dispatched" ? "Mark delivered" : "Completed"; }

function sellerOrderItems(order: SellerOrder): SellerOrderItem[] {
  if (order.items?.length) return order.items;
  return [{
    productId: order.productId,
    productName: order.productName,
    partNumber: order.partNumber,
    imageUrl: order.imageUrl,
    imageIndex: order.imageIndex,
    quantity: order.quantity,
    storeId: order.storeId,
    storeName: order.storeName,
  }];
}

function sellerOrderItemImage(item: SellerOrderItem, sellerProducts: SellerProduct[]) {
  if (item.imageUrl) return item.imageUrl;
  const inventoryProduct = sellerProducts.find((product) => product.id === item.productId || product.partNumber === item.partNumber);
  if (inventoryProduct?.imageUrl) return inventoryProduct.imageUrl;
  const demoProduct = getDemoCatalog().find((product) => product.id === item.productId || product.partNumber === item.partNumber);
  if (demoProduct?.imageUrl) return demoProduct.imageUrl;
  const imageIndex = item.imageIndex ?? demoProduct?.imageIndex ?? 0;
  return `/parts/${Math.max(0, Math.min(imageIndex, 5))}-v2.png`;
}
function initials(name:string){return name.split(" ").map((part)=>part[0]).join("").slice(0,2).toUpperCase();}
function maskEmail(email:string){const [name,domain]=email.split("@");return `${name.slice(0,2)}***@${domain}`;}
function ratingSummary(ratings: Array<{ stars: number }>) {
  const count = ratings.length;
  const average = count ? ratings.reduce((total, rating) => total + rating.stars, 0) / count : 0;
  const rounded = Math.round(average);
  const distribution = [5, 4, 3, 2, 1].map((star) => ({ star, percentage: count ? Math.round((ratings.filter((rating) => rating.stars === star).length / count) * 100) : 0 }));
  return { count, average, stars: count ? `${"★".repeat(rounded)}${"☆".repeat(5 - rounded)}` : "☆☆☆☆☆", distribution };
}

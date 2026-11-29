"use client";

import Image from "next/image";
import Link from "next/link";
import { useMemo, useState } from "react";
import type { Product } from "@/lib/types";
import { vehicleName } from "@/lib/vehicle-display";
import { fitmentLabels, productFitment } from "@/lib/vehicle-fitment";
import { hasMapPin, quoteDelivery } from "@/lib/delivery-pricing";
import { useRoadRoute } from "@/lib/use-road-route";
import { getProduct } from "@/lib/demo-data";
import { normalizePartSearch } from "@/lib/catalog-search";
import { usePartX } from "./app-provider";
import { Icon } from "./icons";

const partReference = (value: string) => normalizePartSearch(value).replaceAll(" ", "");

export function ProductPage({ product }: { product: Product }) {
  const { addToCart, activeVehicleId, vehicles, stores, catalog, location, user, ordersReady, freeDeliveriesRemaining } = usePartX();
  const vehicle = vehicles.find((item) => item.id === activeVehicleId) ?? vehicles[0];
  const isDemo = Boolean(getProduct(product.id));
  const sellerOptions = useMemo(() => {
    const catalogById = new Map(catalog.map((item) => [item.id, item]));
    const partNumber = partReference(product.partNumber);
    const listings = stores.flatMap((store) => {
      const listing = store.listings.find((item) => {
        if (item.productId === product.id) return true;
        const candidate = catalogById.get(item.productId);
        return Boolean(partNumber && candidate && partReference(item.partNumber) === partNumber
          && candidate.brand.toLowerCase() === product.brand.toLowerCase());
      });
      if (!listing) return [];
      return [{ store, product: catalogById.get(listing.productId) ?? product, price: listing.price, stock: listing.stock }];
    });
    if (!listings.length && isDemo) {
      const fixtureStore = stores.find((store) => !store.sellerId && store.name === product.seller);
      if (fixtureStore) listings.push({ store: fixtureStore, product, price: product.price, stock: product.stock });
    }
    return listings.sort((a, b) => Number(b.stock > 0) - Number(a.stock > 0) || a.price - b.price);
  }, [catalog, isDemo, product, stores]);
  const [selectedStoreId, setSelectedStoreId] = useState("");
  const selected = sellerOptions.find((option) => option.store.id === selectedStoreId) ?? sellerOptions[0];
  const selectedProduct = selected?.product ?? product;
  const fitment = productFitment(selectedProduct, vehicle);
  const selectedPrice = selected?.price ?? product.price;
  const selectedStoreName = selected?.store.name ?? product.seller;
  const pickup = selected?.store.location;
  const canOrder = Boolean(selected && selected.stock > 0);
  const route = useRoadRoute(user?.id, canOrder && selected?.store.sellerId && hasMapPin(pickup) && hasMapPin(location)
    ? { storeId: selected.store.id, fulfilment: "delivery", origin: { latitude: pickup.latitude, longitude: pickup.longitude }, destination: { latitude: location.latitude, longitude: location.longitude } }
    : null);
  const quote = route.route ? quoteDelivery("delivery", selected?.store, location, ordersReady && freeDeliveriesRemaining > 0, route.route.distanceMeters / 1000) : undefined;
  const reference = selectedProduct.oemNumber || selectedProduct.partNumber;
  return <div className="px-page px-container">
    <Link className="px-back-link" href="/shop"><Icon name="back"/>Back to parts</Link>
    <div className="px-detail-grid">
      <div className="px-detail-image"><Image src={selectedProduct.imageUrl ?? `/parts/${selectedProduct.imageIndex}-v2.png`} alt={selectedProduct.name} width={900} height={720} priority/><span>{selectedProduct.kind}</span></div>
      <div className="px-detail-copy">
        <div className="px-eyebrow">{selectedProduct.brand} · {selectedProduct.category}</div>
        <h1>{selectedProduct.name}</h1>
        <div className="px-rating">{selectedProduct.reviews ? <>★ {selectedProduct.rating.toFixed(1)} <span>{selectedProduct.reviews.toLocaleString("en-IN")} verified ratings</span></> : <><span>New · no verified ratings yet</span></>}</div>
        <div className="px-detail-price"><strong>₹{selectedPrice.toLocaleString("en-IN")}</strong><s>₹{selectedProduct.listPrice.toLocaleString("en-IN")}</s><span>Inclusive of taxes · {selectedStoreName}</span></div>
        <div className={fitment === "verified" ? "px-fitment-box fits" : "px-fitment-box"}>
          <Icon name={fitment === "verified" ? "check" : "garage"}/>
          <div><b>{fitmentLabels[fitment]}</b>
            {vehicle && <span>{vehicleName(vehicle)}{fitment === "model" ? " · Confirm the year, fuel, and variant before ordering." : fitment === "unknown" ? " · Compare the manufacturer’s part number before ordering." : ""}</span>}
            {fitment === "noVehicle" ? <Link href="/garage?add=vehicle">Add your vehicle</Link> : fitment !== "verified" && reference && <Link href={`/shop?q=${encodeURIComponent(reference)}`}>Search part number {reference}</Link>}
          </div>
        </div>
        <dl className="px-specs"><div><dt>Part number</dt><dd>{selectedProduct.partNumber}</dd></div><div><dt>{selectedProduct.barcode ? "Barcode" : "OEM reference"}</dt><dd>{selectedProduct.barcode ?? selectedProduct.oemNumber}</dd></div><div><dt>Warranty</dt><dd>{selectedProduct.warranty}</dd></div><div><dt>Stock</dt><dd>{selected?.stock ?? selectedProduct.stock} available</dd></div></dl>
        <button className="px-btn px-btn-red px-btn-large" disabled={!canOrder} onClick={() => {
          if (selected && canOrder) addToCart(selectedProduct, 1, { storeId: selected.store.id, storeName: selectedStoreName, price: selectedPrice });
        }}>{canOrder ? `Add from ${selectedStoreName} · ₹${selectedPrice.toLocaleString("en-IN")}` : "Currently unavailable"} <Icon name="cart"/></button>
        {canOrder && <div className="px-detail-delivery">
          <b>Pickup · ₹{selectedPrice.toLocaleString("en-IN")}</b>
          {route.loading ? <span role="status">Checking delivery…</span>
            : quote && quote.fee !== null ? <span><b>Estimated total with delivery · ₹{(selectedPrice + quote.fee).toLocaleString("en-IN")}</b> ({quote.fee ? `₹${quote.fee} delivery` : "free delivery"})</span>
              : quote?.message ? <span>{quote.message}</span> : <span>{route.error ? "Delivery estimate unavailable. You can choose pickup." : "Delivery estimate available at checkout."}</span>}
          {route.error && <button className="px-link-button" type="button" onClick={route.retry}>Retry delivery estimate</button>}
        </div>}
      </div>
    </div>
    <section className="px-subsection"><div className="px-section-head"><div><span>COMPARE SELLERS</span><h2>Available stores</h2></div></div>
      {sellerOptions.length ? <div className="px-seller-list">{sellerOptions.map(({ store, price, stock }, index) => { const isSelected = store.id === selected?.store.id; return <button type="button" className={isSelected ? "active" : ""} aria-pressed={isSelected} onClick={() => setSelectedStoreId(store.id)} key={store.id}><i className="px-store-radio">{isSelected ? <Icon name="check"/> : null}</i><div><b>{store.name}{index === 0 && stock > 0 ? <em>LOWEST PART PRICE</em> : null}</b><span>★ {store.rating} · {store.ratingCount ?? 0} verified ratings</span></div><strong>₹{price.toLocaleString("en-IN")}</strong><span>{stock > 0 ? `${stock} in stock` : "Out of stock"}</span><small>{isSelected ? "Selected seller" : "Choose seller"}</small></button>; })}</div> : <p>No store currently lists this part.</p>}
    </section>
  </div>;
}

export function CatalogProductPage({ id }: { id: string }) {
  const { catalog } = usePartX();
  const product = catalog.find((item) => item.id === id);
  if (!product) return <div className="px-page px-container px-empty"><h2>Loading product…</h2><p>If this product was removed by the seller, return to the catalog.</p><Link href="/shop" className="px-btn px-btn-dark">Back to parts</Link></div>;
  return <ProductPage product={product}/>;
}

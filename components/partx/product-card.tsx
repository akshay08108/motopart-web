"use client";

import Image from "next/image";
import Link from "next/link";
import type { Product } from "@/lib/types";
import { productHref } from "@/lib/navigation";
import { fitmentLabels, productFitment } from "@/lib/vehicle-fitment";
import { usePartX } from "./app-provider";
import { Icon } from "./icons";

export function ProductCard({ product }: { product: Product }) {
  const { addToCart, activeVehicleId, vehicles } = usePartX();
  const activeVehicle = vehicles.find((vehicle) => vehicle.id === activeVehicleId) ?? vehicles[0];
  const fitment = productFitment(product, activeVehicle);
  const discount = Math.round((1 - product.price / product.listPrice) * 100);
  return <article className="px-product-card">
    <Link href={productHref(product.id)} className="px-product-image">
      {discount > 0 && <span className="px-discount">-{discount}%</span>}
      <Image src={product.imageUrl ?? `/parts/${product.imageIndex}-v2.png`} alt={product.name} width={520} height={390} />
    </Link>
    <div className="px-product-body">
      <div className="px-product-meta"><b>{product.brand}</b><span aria-label={product.reviews ? `${product.rating} out of 5 from ${product.reviews} verified ratings` : "No verified ratings yet"}>{product.reviews ? <>★ {product.rating.toFixed(1)} <small>({product.reviews.toLocaleString("en-IN")})</small></> : "New"}</span></div>
      <Link href={productHref(product.id)}><h3>{product.name}</h3></Link>
      <p className="px-product-store"><Icon name="store"/>Sold by <b>{product.seller}</b></p>
      <p className={fitment === "verified" ? "px-fitment fits" : "px-fitment"}><Icon name={fitment === "verified" ? "check" : "garage"}/>{fitmentLabels[fitment]}</p>
      <p className="px-product-policy">
        {product.returnable && product.replaceable ? "48-hour returns or replacements" : product.returnable ? "48-hour returns" : product.replaceable ? "48-hour replacements" : "No returns or replacements"}
      </p>
      <div className="px-product-price"><strong>₹{product.price.toLocaleString("en-IN")}</strong>{discount > 0 ? <s>₹{product.listPrice.toLocaleString("en-IN")}</s> : null}</div>
      {product.deliveryLabel ? <div className="px-product-delivery">{product.deliveryLabel}</div> : null}
      <button className="px-btn px-btn-dark" disabled={product.stock <= 0} onClick={() => addToCart(product)}>{product.stock > 0 ? "Add to cart" : "Out of stock"} <Icon name="cart"/></button>
    </div>
  </article>;
}

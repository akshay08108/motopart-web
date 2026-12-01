"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { usePartX } from "./app-provider";
import { Icon } from "./icons";
import { RoleChoicePage } from "./auth-page";
import { SellerShell } from "./seller-shell";
import { CartFeedback } from "./cart-feedback";
import { PartSearch } from "./part-search";
import { sameDeliveryArea } from "@/lib/delivery-pricing";
import { RiderShell } from "./rider-portal";
import { appRole, roleHome, roleLogin } from "@/lib/app-role";
import { canBrowseAsGuest, isGuestAccountPage } from "@/lib/customer-guest";

const nav = [
  ["/", "Home", "home"], ["/shop", "Shop Parts", "grid"], ["/garage", "My Garage", "garage"], ["/orders", "Orders", "orders"], ["/offers", "Offers", "offer"],
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname().replace(/\/$/, "") || "/";
  const router = useRouter();
  const { theme, toggleTheme, cartCount, cartNotice, announcements, stores, location, garageReady, needsVehicle, user, authHydrated, customerDevice, emailVerified, isGuest } = usePartX();
  const [open, setOpen] = useState(false);
  const active = (href: string) => href === "/" ? pathname === "/" : pathname.startsWith(href);
  const sellerRoute = pathname === "/seller" || pathname === "/seller-order" || pathname.startsWith("/seller/");
  const authRoute = pathname === "/login" || pathname.startsWith("/login/");
  const publicHome = !appRole && pathname === "/";
  const riderRoute = pathname === "/rider" || pathname.startsWith("/rider/");
  const isCustomer = Boolean(user?.roles.includes("customer"));
  const isSeller = user?.activeRole === "seller";
  const needsEmailVerification = !emailVerified && (
    user?.activeRole === "customer" || (user?.activeRole === "rider" && user.riderSelfRegistered)
  );

  const guestWorkspace = isGuest && (!appRole || appRole === "customer");
  const guestGate = guestWorkspace && isGuestAccountPage(pathname);
  const guestRoute = guestGate || (guestWorkspace && canBrowseAsGuest(pathname));
  const accountHref = isCustomer || guestWorkspace ? "/account" : isSeller ? "/seller" : "/login";
  const accountLabel = guestWorkspace ? "Guest account" : user ? "Account" : "Sign in";

  const vehicleSetupHref = pathname === "/checkout" ? "/garage?checkout=1" : "/garage";

  let destination: string | undefined;
  if (authHydrated && !guestRoute) {
    if (appRole) {
      const login = roleLogin(appRole);
      const signedIn = user?.activeRole === appRole;
      const inWorkspace = appRole === "seller" ? sellerRoute : appRole === "rider" ? riderRoute : !sellerRoute && !riderRoute && !authRoute && pathname !== "/sell";

      if (!signedIn || needsEmailVerification) {
        if (pathname !== login) destination = login;
      } else if (!inWorkspace) {
        if (pathname !== login) destination = roleHome[appRole];
      } else if (appRole === "customer" && needsVehicle && pathname !== "/garage") {
        destination = vehicleSetupHref;
      } else if (pathname === "/seller/pending") {
        destination = "/seller";
      }
    } else if (customerDevice && pathname === "/login") destination = "/login/customer";
    else if (!user && !authRoute && (!publicHome || customerDevice)) destination = riderRoute ? "/login/rider" : sellerRoute ? "/login/seller" : customerDevice ? "/login/customer" : "/login";
    else if (user && needsEmailVerification && !authRoute) destination = roleLogin(user.activeRole);
    else if (user?.activeRole === "customer" && pathname === "/sell") destination = "/";
    else if (riderRoute && user?.activeRole !== "rider") destination = "/login/rider";
    else if (sellerRoute && !isSeller) destination = roleLogin("seller");
    else if (sellerRoute && pathname === "/seller/pending") destination = "/seller";
    else if (user && !authRoute && !sellerRoute && !riderRoute) {
      if (!isCustomer) destination = roleHome[user.activeRole];
      else if (needsVehicle && pathname !== "/garage") destination = vehicleSetupHref;
      else if (pathname === "/" && user.activeRole === "seller") destination = "/seller";
    }
  }
  useEffect(() => {
    if (destination) router.replace(destination);
  }, [destination, router]);

  if (destination) return <AuthLoading label="Opening PartX…"/>;
  if (publicHome && (!authHydrated || (!user && !guestRoute))) {
    return <RoleChoicePage storefront showSeller={authHydrated && !customerDevice}/>;
  }
  if (!authHydrated) {
    const keepAuthFormMounted = authRoute && pathname !== "/login" && (!appRole || pathname === roleLogin(appRole));
    return keepAuthFormMounted ? children : <AuthLoading label="Opening PartX…"/>;
  }
  if (authRoute) return children;
  if (!user && !guestRoute) return <AuthLoading label="Opening PartX…"/>;
  if (riderRoute && user) return <RiderShell key={user.id}>{children}</RiderShell>;
  if (sellerRoute) return <SellerShell>{children}</SellerShell>;
  if (!garageReady && !guestRoute) return <AuthLoading label="Loading your garage…"/>;
  const liveUpdates = announcements.filter((announcement) => {
    const store = stores.find((item) => item.id === announcement.storeId);
    return store && sameDeliveryArea(location, store.location);
  });

  return <div className="px-app">
    <header className="px-header">
      <div className="px-container px-header-inner">
        <Link href="/" className="px-brand" aria-label="PartX home">
          <Image className="px-mark px-mark-light" src="/brand/partx-light.png" alt="" width={46} height={46} priority />
          <Image className="px-mark px-mark-dark" src="/brand/partx-dark.png" alt="" width={46} height={46} priority />
          <span>Part<b>X</b></span>
        </Link>
        <nav className={open ? "px-nav is-open" : "px-nav"} aria-label="Primary navigation">
          {nav.map(([href, label, icon]) => <Link key={href} className={active(href) ? "active" : ""} aria-current={active(href) ? "page" : undefined} href={href} onClick={() => setOpen(false)}><Icon name={icon}/><span>{label}</span></Link>)}
        </nav>
        <PartSearch className={pathname === "/" ? "px-nav-search px-nav-search-home" : "px-nav-search"} placeholder={pathname === "/" ? "Search parts" : undefined}/>
        <div className="px-header-actions">
          <button className="px-icon-button" onClick={toggleTheme} aria-label={`Switch to ${theme === "light" ? "dark" : "light"} mode`}><Icon name={theme === "light" ? "moon" : "sun"}/></button>
          <Link href={accountHref} className="px-icon-button" aria-label={accountLabel}><Icon name="user"/></Link>
          <Link href="/cart" className="px-icon-button px-cart-button" aria-label={`Cart with ${cartCount} items`}><Icon name="cart" key={cartNotice?.id ?? 0} className={cartNotice?.added ? "px-cart-bump" : undefined}/>{cartCount > 0 && <span>{cartCount}</span>}</Link>
          <button className="px-menu-button" onClick={() => setOpen((value) => !value)} aria-label="Toggle menu"><Icon name={open ? "close" : "menu"}/></button>
        </div>
      </div>
    </header>
    {liveUpdates.length > 0 && <div className="px-ticker" aria-label="Local store updates"><span>LIVE UPDATES</span><div>{liveUpdates.map((announcement) => <Link className="px-ticker-item" key={announcement.id} href={`/shop?store=${encodeURIComponent(announcement.storeId)}`}>{announcement.text}</Link>)}</div></div>}
    <main>{guestGate ? <GuestAccountGate checkout={pathname === "/checkout"}/> : children}</main>
    <CartFeedback/>
    <footer className="px-footer">
      <div className="px-container px-footer-grid">
        <div><div className="px-footer-brand">Part<span>X</span></div><p>The right part. The first time.</p></div>
        <div><b>Shop</b><Link href="/shop">All parts</Link><Link href="/offers">Offers</Link><Link href="/garage">My garage</Link></div>
        <div><b>Help</b><Link href="/support">Contact support</Link><Link href="/orders">Track order</Link><Link href="/account">Account</Link></div>
      </div>
      <div className="px-container px-footer-bottom">© 2026 PartX · Built with Codex</div>
    </footer>
    <nav className="px-mobile-nav" aria-label="Mobile navigation">
      {[["/", "home", "Home"], ["/shop", "grid", "Shop"], ["/cart", "cart", "Cart"], ["/orders", "orders", "Orders"], [accountHref, "user", guestWorkspace ? "Guest" : accountLabel]].map(([href, icon, label]) => <Link key={href} className={active(href) ? "active" : ""} href={href}><span><Icon name={icon} key={href === "/cart" ? cartNotice?.id ?? 0 : icon} className={href === "/cart" && cartNotice?.added ? "px-cart-bump" : undefined}/>{href === "/cart" && cartCount > 0 && <em>{cartCount}</em>}</span>{label}</Link>)}
    </nav>
  </div>;
}

function GuestAccountGate({ checkout }: { checkout: boolean }) {
  return <div className="px-page px-container">
    <div className="px-empty px-guest-gate">
      <Icon name={checkout ? "cart" : "user"}/>
      <div>
        <h1>{checkout ? "Sign in to check out" : "You’re browsing as a guest"}</h1>
        <p>{checkout
          ? "Sign in or create a customer account to place your order. The parts in your guest cart will carry over."
          : "Sign in or create a customer account to save vehicles and addresses, view orders and manage support tickets."}</p>
      </div>
      <div className="px-guest-actions">
        <Link href={checkout ? "/login/customer?checkout=1" : "/login/customer?signin=1"} className="px-btn px-btn-red">
          Sign in or create account<Icon name="arrow"/>
        </Link>
        <Link href={checkout ? "/cart" : "/shop"} className="px-btn px-btn-outline">{checkout ? "Back to cart" : "Keep shopping"}</Link>
      </div>
    </div>
  </div>;
}

function AuthLoading({ label }: { label: string }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), 6_000);
    return () => window.clearTimeout(timer);
  }, []);
  return <div className="px-auth-loading"><Image src="/brand/partx-light.png" alt="PartX" width={62} height={62} priority/><span>{label}</span>{slow ? <><small>This is taking longer than expected. Check your connection and try again.</small><button type="button" onClick={() => window.location.reload()}>Retry</button></> : null}</div>;
}

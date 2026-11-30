"use client";

import { useState } from "react";
import { hasMapPin } from "@/lib/delivery-pricing";
import { usePartX } from "./app-provider";
import { lookup } from "./delivery-location-picker";

export function NearbyLocation() {
  const { browsingLocation, setBrowsingLocation } = usePartX();
  const [manual, setManual] = useState(false);
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  function save(latitude: number, longitude: number, name: string) {
    setBrowsingLocation({ id: "nearby", label: "Nearby", address: name, latitude, longitude });
    setManual(false);
    setMessage("");
  }

  async function locate() {
    setBusy(true);
    setMessage("");
    try {
      const { coords } = await new Promise<GeolocationPosition>((resolve, reject) =>
        navigator.geolocation.getCurrentPosition(resolve, reject, { timeout: 12000, maximumAge: 60000 }));
      const places = process.env.NEXT_PUBLIC_MAPTILER_API_KEY
        ? await lookup(`${coords.longitude},${coords.latitude}`).catch(() => []) : [];
      save(coords.latitude, coords.longitude, places[0]?.place_name ?? "Current location");
    } catch {
      setMessage("You can continue browsing and enter your location later.");
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const [place] = await lookup(address.trim());
      if (!place) { setMessage("Address not found. Include your area, city and PIN code."); return; }
      save(place.center[1], place.center[0], place.place_name);
    } catch {
      setMessage("Address lookup is unavailable. Try again later.");
    } finally {
      setBusy(false);
    }
  }

  return <section aria-label="Nearby store location">
    <p>{hasMapPin(browsingLocation) ? `Stores near ${browsingLocation.address}` : "Allow location access to find stores within 20 km, or enter your address."}</p>
    <button type="button" className="px-btn px-btn-outline" disabled={busy} onClick={locate}>Use my location</button>
    <button type="button" className="px-btn px-btn-outline" disabled={busy} onClick={() => setManual(!manual)} aria-expanded={manual}>Enter location manually</button>
    {manual && <form onSubmit={submit}><label>Area, city or full address <input required value={address} onChange={(event) => setAddress(event.target.value)}/></label>
      <button disabled={busy || !address.trim()}>Find stores</button></form>}
    <p role="status">{busy ? "Finding location…" : message}</p>
  </section>;
}

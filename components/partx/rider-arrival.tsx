"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons";
import styles from "./rider-arrival.module.css";

type ArrivalProps = {
  deliveryId: string;
  status: "on-the-way" | "almost-there" | "delivered";
  trackingId: string;
  pickupId?: string;
  detail?: string;
  expanded?: boolean;
  onTrack?: () => void;
};

const headlines = {
  "on-the-way": "Your rider is on the way",
  "almost-there": "Your rider is almost there",
  delivered: "Delivered",
};

function RiderIllustration() {
  return <svg viewBox="0 0 56 36" fill="none" aria-hidden="true">
    <circle cx="13" cy="28" r="5" stroke="currentColor" strokeWidth="2"/>
    <circle cx="42" cy="28" r="5" stroke="currentColor" strokeWidth="2"/>
    <path d="M9 23h11l6 6h8l4-13h-4m7 2 2 9M14 28l6-7m6 0h6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
    <path d="M6 12h13v9H6z" fill="var(--px-red)" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"/>
    <path d="M12.5 12v4m14-2-4 7 7 2 1 4m-3-13 5 5h5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
    <path d="M25 10a4.5 4.5 0 0 1 9 0v2h-7a2 2 0 0 1-2-2Z" fill="var(--px-red)" stroke="currentColor" strokeWidth="1.5"/>
  </svg>;
}

export function RiderArrival({ deliveryId, status, trackingId, pickupId, detail, expanded, onTrack }: ArrivalProps) {
  const active = status !== "delivered";
  const played = useRef(false);
  const [showJourney, setShowJourney] = useState(false);

  useEffect(() => {
    if (!active || played.current || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const key = `partx:rider-arrival:${deliveryId}`;
    let cleanupTimer: number | undefined;
    const frame = window.requestAnimationFrame(() => {
      try {
        if (localStorage.getItem(key)) return;
        localStorage.setItem(key, "1");
      } catch { /* The intro can still play once in this view when browser storage is blocked. */ }
      played.current = true;
      setShowJourney(true);
      cleanupTimer = window.setTimeout(() => setShowJourney(false), 1750);
    });
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(cleanupTimer);
    };
  }, [active, deliveryId]);

  return <div className={styles.card} data-status={status}>
    <div className={styles.summary}>
      <span className={styles.badge} aria-hidden="true">{active ? <RiderIllustration/> : <Icon name="check"/>}</span>
      <div className={styles.copy}>
        <span className={styles.trackingId}>{trackingId}</span>
        <h2 className={styles.title} aria-live="polite" aria-atomic="true">{headlines[status]}</h2>
        {detail && <p className={styles.detail}>{detail}</p>}
        {pickupId && <p className={styles.detail}>Pickup ID {pickupId}</p>}
      </div>
      {active && onTrack && <button type="button" className={styles.trackButton} aria-expanded={expanded} onClick={onTrack}><Icon name="pin"/>{expanded ? "Hide map" : "Track rider"}</button>}
    </div>
    {active && showJourney && <div className={styles.journey} data-rider-journey aria-hidden="true">
      <span className={styles.endpoint}><Icon name="store"/></span>
      <div className={styles.road}><span className={styles.rider}><RiderIllustration/></span></div>
      <span className={styles.endpoint}><Icon name="home"/></span>
    </div>}
  </div>;
}

"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from "react";
import type { User } from "firebase/auth";
import { Icon } from "@/components/partx/icons";
import { PartXAdminError, requestPartXAdmin } from "@/lib/partx-admin-api";
import { signOutAdmin, useAdminSession } from "./session";
import styles from "./admin.module.css";

type Kind = "people" | "stores" | "riders" | "orders" | "deliveries" | "tickets" | "afterSales";
type Queue = "stalled" | "activations" | "tickets" | "verification";
type Page = "overview" | "activity" | "attention" | "riderPayouts" | Exclude<Kind, "tickets" | "afterSales">;
type DataRow = { id: string; [key: string]: unknown };
type Cursor = { id: string; value: string; cutoff: number };
type Overview = Record<"customers" | "sellers" | "stores" | "riders" | "todayOrders" | "activeDeliveries" | "asOf", number> & { attention: Record<Queue, number> };
type SignIn = { uid: string; name: string; role: string; signedInAt: number };
type Activity = { signIns: SignIn[]; presence: { uid: string; name: string; role: string; seenAt: number }[]; counts: { role: string; total: number }[]; asOf: number; next: SignIn | null };
type Listing = { kind: Kind; rows: DataRow[]; next: Cursor | null; activityAvailable?: boolean };
type OrderItem = { productName: string; partNumber: string | null; quantity: number | null; unitPrice: number | null };
type Contact = { name: string | null; phone: string | null; email: string | null };
type Detail = {
  kind: Kind; record: DataRow; related: Partial<Record<Kind, DataRow[]>>; items?: OrderItem[];
  contacts?: { customer: Contact; seller: Contact };
  paymentReview?: { submissionKey: string; closedAt: number | null };
};
type FetchAdmin = <T>(data: object, signal?: AbortSignal) => Promise<T>;

const tabs: { id: Page; label: string; icon: string }[] = [
  { id: "overview", label: "Overview", icon: "grid" },
  { id: "activity", label: "Live activity", icon: "bell" },
  { id: "people", label: "People", icon: "user" },
  { id: "stores", label: "Stores", icon: "store" },
  { id: "riders", label: "Riders", icon: "pin" },
  { id: "riderPayouts", label: "Rider payouts", icon: "wallet" },
  { id: "orders", label: "Orders", icon: "orders" },
  { id: "deliveries", label: "Deliveries", icon: "truck" },
  { id: "attention", label: "Needs attention", icon: "ticket" },
];
const queues: { id: Queue; label: string }[] = [
  { id: "stalled", label: "Stalled deliveries" },
  { id: "activations", label: "Pending rider activations" },
  { id: "tickets", label: "Open support tickets" },
  { id: "verification", label: "Payments awaiting verification" },
];
const names: Record<Kind, string> = { people: "Accounts", stores: "Stores", riders: "Riders", orders: "Orders", deliveries: "Deliveries", tickets: "Tickets", afterSales: "Returns and replacements" };
const columns: Record<Kind, string[]> = {
  people: ["name", "email", "roles", "createdAt", "lastSignIn"],
  stores: ["name", "status", "ownerId", "createdAt"],
  riders: ["name", "status", "lastSeenAt", "lastSignIn", "activeDeliveryId"],
  orders: ["id", "trackingId", "storeName", "status", "payment", "total", "createdAt"],
  deliveries: ["trackingId", "riderName", "status", "kind", "orderId", "createdAt"],
  tickets: ["id", "issueType", "status", "orderId", "createdAt"],
  afterSales: ["kind", "productName", "partNumber", "quantity", "status", "deliveryId"],
};
const labels: Record<string, string> = {
  id: "Record ID", name: "Name", email: "Email", roles: "Roles", status: "Status", orderStatus: "Order status",
  ownerId: "Owner ID", activeDeliveryId: "Active delivery ID", riderDeliveryId: "Delivery ID", orderId: "Order ID", deliveryId: "Delivery ID",
  customerId: "Customer ID", sellerId: "Seller ID", storeId: "Store ID", riderId: "Rider ID", trackingId: "Tracking ID",
  storeName: "Store", riderName: "Rider", payment: "Payment", total: "Total", fulfilment: "Fulfilment",
  createdAt: "Created", updatedAt: "Updated", deliveredAt: "Delivered", resolvedAt: "Resolved", lastSeenAt: "Last check-in", lastSignIn: "Last sign-in",
  issueType: "Issue type", issue: "Reported issue", kind: "Type", productName: "Part", partNumber: "Part number", quantity: "Quantity",
};
const formatTime = (value: number) => new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(value);
const formatMoney = (value: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(value);

function valueText(key: string, value: unknown) {
  if (typeof value === "number" && ["createdAt", "updatedAt", "deliveredAt", "resolvedAt", "lastSeenAt", "lastSignIn"].includes(key)) return formatTime(value);
  if (typeof value === "number" && key === "total") return formatMoney(value);
  if (Array.isArray(value)) return value.join(", ") || "—";
  if (typeof value === "string" && value) return value;
  return typeof value === "number" ? String(value) : "—";
}

export default function AdminPage() {
  const router = useRouter();
  const session = useAdminSession();
  useEffect(() => {
    if (["signed-out", "denied", "verify-email"].includes(session.state)) router.replace("/admin/login");
  }, [router, session.state]);

  if (session.state !== "owner" || !session.user) return <main className={styles.login}>
    {session.state === "unavailable" ? <div role="alert" className={styles.loginCard}>Owner access could not be checked. <button onClick={session.retry}>Try again</button></div> : <p role="status">Checking owner access…</p>}
  </main>;
  return <Dashboard key={session.user.uid} user={session.user}/>;
}

function Dashboard({ user }: { user: User }) {
  const [page, setPage] = useState<Page>("overview");
  const [queue, setQueue] = useState<Queue>("stalled");
  const [signOutError, setSignOutError] = useState("");
  const [resolutionNotice, setResolutionNotice] = useState("");
  const [queueVersion, setQueueVersion] = useState(0);
  const [selected, setSelected] = useState<{ kind: Kind; id: string }>();
  const [role, setRole] = useState("");
  const [active, setActive] = useState(false);
  const [today, setToday] = useState(false);
  const fetchAdmin: FetchAdmin = useCallback(async <T,>(data: object, signal?: AbortSignal) => {
    try { return await requestPartXAdmin<T>(user, "partxAdmin", data, signal); }
    catch (error) {
      if (error instanceof PartXAdminError && [401, 403].includes(error.status)) void signOutAdmin().catch(() => undefined);
      throw error;
    }
  }, [user]);

  function navigate(destination: Page, options: { queue?: Queue; role?: string; active?: boolean; today?: boolean } = {}) {
    setSelected(undefined);
    setResolutionNotice("");
    setPage(destination);
    setRole(options.role ?? "");
    setActive(options.active ?? false);
    setToday(options.today ?? false);
    if (options.queue) setQueue(options.queue);
  }

  return <div className={styles.shell}>
    <aside className={styles.rail}>
      <div className={styles.brand}><Image src="/brand/partx-dark.png" alt="" width={36} height={36}/><span>Part<b>X</b></span></div>
      <nav aria-label="Admin navigation">
        {tabs.map((tab) => <button type="button" key={tab.id} aria-current={page === tab.id ? "page" : undefined} onClick={() => navigate(tab.id)}><Icon name={tab.icon}/>{tab.label}</button>)}
      </nav>
    </aside>
    <main className={styles.main}>
      <header className={styles.header}>
        <div><p className={styles.eyebrow}>PartX operations</p><h1>{tabs.find((tab) => tab.id === page)?.label}</h1></div>
        <button className={styles.secondary} onClick={() => void signOutAdmin().catch(() => setSignOutError("Could not sign out. Try again."))}>Sign out</button>
      </header>
      {signOutError && <p role="alert" className={styles.error}>{signOutError}</p>}
      {resolutionNotice && <p role="status" className={styles.success}>{resolutionNotice}</p>}
      {page === "overview" && <OverviewPanel fetchAdmin={fetchAdmin} navigate={navigate}/>}
      {page === "activity" && <ActivityPanel fetchAdmin={fetchAdmin} open={(id) => setSelected({ kind: "people", id })}/>}
      {page === "riderPayouts" && <RiderPayouts fetchAdmin={fetchAdmin}/>}
      {page === "attention" && <div className={styles.filters} aria-label="Attention queues">
        {queues.map((item) => <button type="button" key={item.id} aria-pressed={queue === item.id} onClick={() => { setSelected(undefined); setResolutionNotice(""); setQueue(item.id); }}>{item.label}</button>)}
      </div>}
      {page !== "activity" && page !== "overview" && page !== "riderPayouts" && <Records key={`${page}:${role}:${active}:${today}:${page === "attention" ? queue : ""}:${page === "attention" ? queueVersion : 0}`} page={page} queue={queue} initialRole={role} initialActive={active} initialToday={today} fetchAdmin={fetchAdmin} open={(kind, id) => setSelected({ kind, id })}/>}
      {selected && <RecordDetail key={`${selected.kind}:${selected.id}`} {...selected} fetchAdmin={fetchAdmin} close={() => setSelected(undefined)} open={(kind, id) => setSelected({ kind, id })} onResolved={(message) => {
        setSelected(undefined);
        setResolutionNotice(message);
        setQueueVersion((version) => version + 1);
      }}/>}
    </main>
  </div>;
}

function useAdminData<T>(fetchAdmin: FetchAdmin, input: object, refresh?: number) {
  const [data, setData] = useState<{ request: string; value: T }>();
  const [error, setError] = useState<{ request: string; message: string }>();
  const [attempt, setAttempt] = useState(0);
  // Stable request content keeps automatic refreshes and React renders independent.
  const request = JSON.stringify(input);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      if (controller.signal.aborted) return;
      try {
        if (!refresh || document.visibilityState === "visible") {
          const value = await fetchAdmin<T>(JSON.parse(request), controller.signal);
          if (!controller.signal.aborted) { setData({ request, value }); setError(undefined); }
        }
      } catch (error) {
        if (!controller.signal.aborted) setError({ request, message: error instanceof Error ? error.message : "The latest data could not be loaded." });
      } finally {
        if (refresh && !controller.signal.aborted) timer = setTimeout(load, refresh);
      }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [fetchAdmin, request, refresh, attempt]);
  return { data: data?.request === request ? data.value : undefined, error: error?.request === request ? error.message : "", reload: () => setAttempt((value) => value + 1) };
}

function Feedback({ error, loading, reload }: { error: string; loading?: boolean; reload: () => void }) {
  if (error) return <div className={styles.error} role="alert">{error} <button type="button" onClick={reload}>Try again</button></div>;
  return loading ? <p className={styles.empty} role="status">Loading…</p> : null;
}

function Panel({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return <section className={styles.panel}><header><h2>{title}</h2>{action}</header>{children}</section>;
}

type PayoutPageCursor = { id: string; value: string };
type PayableDelivery = { id: string; trackingId: string; orderId: string | null; amountPaise: number; deliveredAt: number | null };
type RiderPayout = { id: string; deliveries: PayableDelivery[]; amountPaise: number; method: "upi" | "bank"; reference: string; paidAt: number };
type PayoutList<T> = { rows: T[]; next: PayoutPageCursor | null };
type PayoutSettings = { upiId: string | null; updatedAt: number | null };
const indiaPaymentInput = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 16);

function PayoutPagination<T>({ pages, next, change }: { pages: (T | null)[]; next: T | null; change: (pages: (T | null)[]) => void }) {
  if (pages.length === 1 && !next) return null;
  return <div className={styles.footer}>
    <button type="button" className={styles.secondary} disabled={pages.length <= 1} onClick={() => change(pages.slice(0, -1))}>Previous</button>
    <span>Page {pages.length}</span>
    <button type="button" className={styles.secondary} disabled={!next} onClick={() => next && change([...pages, next])}>Next</button>
  </div>;
}

function RiderPayouts({ fetchAdmin }: { fetchAdmin: FetchAdmin }) {
  const [input, setInput] = useState("");
  const [search, setSearch] = useState("");
  const [searchBy, setSearchBy] = useState("name");
  const [mode, setMode] = useState("name");
  const [pages, setPages] = useState<(Cursor | null)[]>([null]);
  const [rider, setRider] = useState<DataRow>();
  const { data, error, reload } = useAdminData<Listing>(fetchAdmin, { view: "list", kind: "riders", search, searchBy: mode, cursor: pages.at(-1) });
  return <>
    <Panel title={rider ? `Rider · ${rider.name ?? rider.id}` : "Find a rider"} action={rider &&
      <button type="button" className={styles.secondary} onClick={() => setRider(undefined)}>Change rider</button>}>
      {rider && <p className={styles.panelNote}>Rider ID {rider.id}</p>}
      {!rider && <>
        <form className={styles.search} onSubmit={(event) => { event.preventDefault(); setPages([null]); setSearch(input.trim()); setMode(searchBy); reload(); }}>
          <label>Search by<select value={searchBy} onChange={(event) => setSearchBy(event.target.value)}><option value="name">Name starts with</option><option value="id">Rider ID</option></select></label>
          <label>Search riders<input type="search" maxLength={200} value={input} onChange={(event) => setInput(event.target.value)}/></label>
          <button className={styles.primary}>Search</button>
          {search && <button type="button" className={styles.secondary} onClick={() => { setInput(""); setSearch(""); setPages([null]); }}>Clear</button>}
        </form>
        <Feedback error={error} loading={!data} reload={reload}/>
        {data && (data.rows.length ? <div className={styles.queue}>{data.rows.map((row) => <button type="button" key={row.id} onClick={() => setRider(row)}>
          <span><strong>{valueText("name", row.name ?? row.id)}</strong><br/><small>{row.id}</small></span><span>{valueText("status", row.status)}</span><Icon name="chevron"/>
        </button>)}</div> : <p className={styles.empty}>No matching riders.</p>)}
        {data && <PayoutPagination pages={pages} next={data.next} change={setPages}/>}
      </>}
    </Panel>
    {rider && <RiderPayoutLedger key={rider.id} riderId={rider.id} fetchAdmin={fetchAdmin}/>}
  </>;
}

function RiderPayoutDestination({ riderId, fetchAdmin }: { riderId: string; fetchAdmin: FetchAdmin }) {
  const { data, error, reload } = useAdminData<PayoutSettings>(fetchAdmin, { view: "riderPayoutSettings", riderId }, 10000);
  const [copy, setCopy] = useState<{ upiId: string; message: string }>();
  const upiId = data?.upiId;
  return <section className={styles.payoutDestination} aria-label="Rider payout destination">
    <strong>Rider’s UPI ID</strong>
    <Feedback error={error} loading={!data} reload={reload}/>
    {!error && data && (upiId ? <>
      <div><code>{upiId}</code> <button type="button" className={styles.secondary} onClick={async () => {
        try {
          await navigator.clipboard.writeText(upiId);
          setCopy({ upiId, message: "UPI ID copied." });
        } catch { setCopy({ upiId, message: "Select and copy the UPI ID above." }); }
      }}>Copy UPI ID</button></div>
      {data.updatedAt && <small>Updated {formatTime(data.updatedAt)} IST</small>}
      {copy?.upiId === upiId && <p role="status">{copy.message}</p>}
      <p>Check the recipient name in your UPI app before sending the payout.</p>
    </> : <p>This rider hasn’t saved a payout UPI ID. They can add one in Rider Profile.</p>)}
  </section>;
}

function RiderPayoutLedger({ riderId, fetchAdmin }: { riderId: string; fetchAdmin: FetchAdmin }) {
  const [history, setHistory] = useState(false);
  const [pages, setPages] = useState<(PayoutPageCursor | null)[]>([null]);
  const [selected, setSelected] = useState<PayableDelivery[]>([]);
  const [reference, setReference] = useState("");
  const [method, setMethod] = useState("upi");
  const [paymentTime, setPaymentTime] = useState(indiaPaymentInput);
  const [recording, setRecording] = useState(false);
  const [notice, setNotice] = useState("");
  const [saveError, setSaveError] = useState("");
  const { data, error, reload } = useAdminData<PayoutList<PayableDelivery | RiderPayout>>(fetchAdmin, {
    view: history ? "riderPayoutHistory" : "riderEarnings", riderId, cursor: pages.at(-1),
  });
  const total = selected.reduce((amount, delivery) => amount + delivery.amountPaise, 0);

  async function record(event: FormEvent) {
    event.preventDefault();
    if (recording || !selected.length) return;
    setRecording(true);
    setSaveError("");
    setNotice("");
    try {
      const receipt = await fetchAdmin<RiderPayout>({ action: "recordRiderPayout", riderId, deliveryIds: selected.map(({ id }) => id),
        expectedAmountPaise: total, reference, method, paidAt: Date.parse(`${paymentTime}:00+05:30`) });
      setNotice(`Recorded ${formatMoney(receipt.amountPaise / 100)} · Reference ${receipt.reference}`);
      setSelected([]);
      setReference("");
      setPaymentTime(indiaPaymentInput());
      setHistory(true);
      setPages([null]);
    } catch (reason) {
      setSaveError(reason instanceof PartXAdminError && reason.status < 500 ? reason.message : "PartX could not confirm the record. Check payout history or retry with the same transfer reference.");
      if (reason instanceof PartXAdminError && reason.status === 409) {
        if (reason.code === "failed-precondition") setSelected([]);
        setPages([null]);
        reload();
      }
    } finally { setRecording(false); }
  }

  return <>
    <div className={styles.filters} role="group" aria-label="Rider payout view">
      <button type="button" aria-pressed={!history} disabled={recording} onClick={() => { setHistory(false); setPages([null]); }}>Awaiting payment</button>
      <button type="button" aria-pressed={history} disabled={recording} onClick={() => { setHistory(true); setPages([null]); }}>Payout history</button>
    </div>
    {notice && <p className={styles.success} role="status">{notice}</p>}
    <Panel title={history ? "Payout history" : "Earnings awaiting payment"} action={<button type="button" className={styles.secondary} disabled={recording} onClick={reload}>Refresh</button>}>
      <Feedback error={error} loading={!data} reload={reload}/>
      {data && !data.rows.length && <p className={styles.empty}>{history ? "No recorded payouts for this rider." : "No payable deliveries on this page."}</p>}
      {data?.rows.length ? <div className={styles.tableScroll}><table className={styles.table}>
        {history ? <>
          <thead><tr><th scope="col">Paid (IST)</th><th scope="col">Transfer</th><th scope="col">Total</th><th scope="col">Covered deliveries</th></tr></thead>
          <tbody>{(data.rows as RiderPayout[]).map((payout) => <tr key={payout.id}>
            <td>{formatTime(payout.paidAt)}</td><td>{payout.method === "upi" ? "UPI" : "Bank transfer"}<br/>{payout.reference}</td><td>{formatMoney(payout.amountPaise / 100)}</td>
            <td><details><summary>{payout.deliveries.length} {payout.deliveries.length === 1 ? "delivery" : "deliveries"}</summary><ul>
              {payout.deliveries.map((delivery) => <li key={delivery.id}>{delivery.trackingId} · {formatMoney(delivery.amountPaise / 100)}</li>)}
            </ul></details></td>
          </tr>)}</tbody>
        </> : <>
          <thead><tr><th scope="col">Select</th><th scope="col">Tracking ID</th><th scope="col">Order ID</th><th scope="col">Delivered (IST)</th><th scope="col">Earnings</th></tr></thead>
          <tbody>{(data.rows as PayableDelivery[]).map((delivery) => {
            const checked = selected.some(({ id }) => id === delivery.id);
            return <tr key={delivery.id}><td><input type="checkbox" checked={checked} disabled={recording || (!checked && selected.length >= 25)}
              aria-label={`Select delivery ${delivery.trackingId}`} onChange={() => {
                setSelected((current) => checked ? current.filter(({ id }) => id !== delivery.id) : [...current, delivery]);
              }}/></td><td>{delivery.trackingId}</td><td>{delivery.orderId ?? "—"}</td>
              <td>{delivery.deliveredAt ? formatTime(delivery.deliveredAt) : "—"}</td><td>{formatMoney(delivery.amountPaise / 100)}</td></tr>;
          })}</tbody>
        </>}
      </table></div> : null}
      {data && <PayoutPagination pages={pages} next={data.next} change={setPages}/>}
    </Panel>
    {!history && (selected.length > 0 || saveError) && <Panel title="Record payout">
      {selected.length > 0 && <div className={styles.panelNote}>
        <strong>{selected.length} of 25 selected · {formatMoney(total / 100)}</strong>
        <details><summary>Review selected deliveries</summary><ul>
          {selected.map((delivery) => <li key={delivery.id}>{delivery.trackingId} · {formatMoney(delivery.amountPaise / 100)}</li>)}
        </ul></details>
        After paying the selected total in your UPI or bank app, enter the transfer details.
      </div>}
      {saveError && <p role="alert" className={styles.error}>{saveError}</p>}
      {selected.length > 0 && method === "upi" && <RiderPayoutDestination riderId={riderId} fetchAdmin={fetchAdmin}/>}
      {selected.length > 0 && <form className={styles.search} onSubmit={record}>
        <label>Method<select value={method} disabled={recording} onChange={(event) => setMethod(event.target.value)}><option value="upi">UPI</option><option value="bank">Bank transfer</option></select></label>
        <label>Transfer reference<input required minLength={6} maxLength={80} value={reference} disabled={recording} onChange={(event) => setReference(event.target.value)}/></label>
        <label>Payment date and time (IST)<input type="datetime-local" required max={indiaPaymentInput()} value={paymentTime} disabled={recording} onChange={(event) => setPaymentTime(event.target.value)}/></label>
        <button className={styles.primary} disabled={recording}>{recording ? "Recording…" : `Record ${formatMoney(total / 100)} payout`}</button>
        <button type="button" className={styles.secondary} disabled={recording} onClick={() => setSelected([])}>Clear selection</button>
      </form>}
    </Panel>}
  </>;
}

function OverviewPanel({ fetchAdmin, navigate }: { fetchAdmin: FetchAdmin; navigate: (page: Page, options?: { queue?: Queue; role?: string; active?: boolean; today?: boolean }) => void }) {
  const { data, error, reload } = useAdminData<Overview>(fetchAdmin, { view: "overview" });
  const cards = [
    { key: "customers", label: "Registered customers", open: () => navigate("people", { role: "customer" }) },
    { key: "sellers", label: "Registered sellers", open: () => navigate("people", { role: "seller" }) },
    { key: "stores", label: "Stores", open: () => navigate("stores") },
    { key: "riders", label: "Registered riders", open: () => navigate("people", { role: "rider" }) },
    { key: "todayOrders", label: "Orders today", open: () => navigate("orders", { today: true }) },
    { key: "activeDeliveries", label: "Active deliveries", open: () => navigate("deliveries", { active: true }) },
  ] as const;
  return <>
    <div className={styles.update}>{data && <span>Updated {formatTime(data.asOf)} IST</span>}<button type="button" className={styles.secondary} onClick={reload}>Refresh</button></div>
    <Feedback error={error} loading={!data} reload={reload}/>
    <div className={styles.metrics}>{cards.map((card) => <button key={card.key} type="button" onClick={card.open}><span>{card.label}</span><strong>{data?.[card.key]?.toLocaleString("en-IN") ?? "—"}</strong><Icon name="arrow"/></button>)}</div>
    <Panel title="Needs attention">
      <div className={styles.queue}>{queues.map((item) => <button key={item.id} type="button" onClick={() => navigate("attention", { queue: item.id })}><span>{item.label}</span><b>{data?.attention[item.id] ?? "—"}</b><Icon name="chevron"/></button>)}</div>
    </Panel>
  </>;
}

const activityFilters = [
  { id: "all", label: "All activity" },
  { id: "accounts", label: "Account sign-ins" },
  { id: "guests", label: "Guest sessions" },
] as const;
type ActivityFilter = typeof activityFilters[number]["id"];
type ActivityProps = { fetchAdmin: FetchAdmin; open: (id: string) => void };

function ActivityPanel({ fetchAdmin, open }: ActivityProps) {
  const [activity, setActivity] = useState<ActivityFilter>("all");
  return <>
    <div className={styles.filters} role="group" aria-label="Activity filter">
      {activityFilters.map(({ id, label }) => <button type="button" key={id} aria-pressed={activity === id} onClick={() => setActivity(id)}>{label}</button>)}
    </div>
    <ActivityFeed key={activity} activity={activity} fetchAdmin={fetchAdmin} open={open}/>
  </>;
}

function ActivityFeed({ activity, fetchAdmin, open }: ActivityProps & { activity: ActivityFilter }) {
  const { data, error, reload } = useAdminData<Activity>(fetchAdmin, { view: "activity", activity }, 10_000);
  const [history, setHistory] = useState<{ rows: SignIn[]; next: SignIn | null }>({ rows: [], next: null });
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const newer = data?.signIns ?? [];
  const loaded = new Set(newer.map((row) => `${row.uid}:${row.signedInAt}`));
  const signIns = [...newer, ...history.rows.filter((row) => !loaded.has(`${row.uid}:${row.signedInAt}`))];
  const before = history.rows.length ? history.next : data?.next;
  const clients = ["customer", "seller"];
  async function older() {
    setLoadingOlder(true);
    setHistoryError("");
    try {
      const result = await fetchAdmin<Activity>({ view: "activity", activity, before });
      setHistory({ rows: [...history.rows, ...result.signIns], next: result.next });
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : "Could not load older activity.");
    } finally { setLoadingOlder(false); }
  }
  return <>
    <div className={styles.update}><span>{data ? `Updated ${formatTime(data.asOf)} IST · refreshes every 10 seconds` : "Refreshes every 10 seconds"}</span><button type="button" className={styles.secondary} onClick={reload}>Refresh</button></div>
    <Feedback error={error} loading={!data} reload={reload}/>
    <div className={styles.split}>
      <Panel title={activity === "guests" ? "Guest sessions" : activity === "accounts" ? "Recent sign-ins" : "Recent activity"}>
        <p className={styles.panelNote}>{activity === "guests" ? "Anonymous sessions started through Continue as guest. History covers the past 30 days." : "30-day history from updated PartX apps."}</p>
        {!signIns.length && data && <p className={styles.empty}>{activity === "guests" ? "No guest sessions recorded yet." : "No activity recorded yet."}</p>}
        <ul className={styles.activity}>{signIns.map(({ uid, name, role, signedInAt }) => <li key={`${uid}:${signedInAt}`}>
          {role === "guest" ? <strong>{name}</strong> : <button onClick={() => open(uid)}>{name}</button>}
          <span>{role === "guest" ? "Guest" : role} · {formatTime(signedInAt)}</span>
        </li>)}</ul>
        {historyError && <p className={styles.error} role="alert">{historyError}</p>}
        {before && <div className={styles.footer}><button className={styles.secondary} disabled={loadingOlder} onClick={() => void older()}>{loadingOlder ? "Loading…" : "Older activity"}</button></div>}
      </Panel>
      <Panel title="Recently active">
        <div className={styles.presenceCounts}>{clients.map((role) => <div key={role}><b>{data ? data.counts.find((row) => row.role === role)?.total ?? 0 : "—"}</b><span>{role === "customer" ? "Customers" : "Sellers"}</span></div>)}</div>
        <p className={styles.panelNote}>Accounts with a foreground check-in in the last 2½ minutes. Showing up to 50.</p>
        {data?.presence.length === 0 && <p className={styles.empty}>No recent check-ins.</p>}
        <ul className={styles.activity}>{data?.presence.map(({ uid, name, role, seenAt }) => <li key={uid}><button onClick={() => open(uid)}>{name}</button><span>{role} · {formatTime(seenAt)}</span></li>)}</ul>
      </Panel>
    </div>
  </>;
}

function Records({ page, queue, initialRole, initialActive, initialToday, fetchAdmin, open }: {
  page: Exclude<Page, "overview" | "activity" | "riderPayouts">; queue: Queue; initialRole: string; initialActive: boolean; initialToday: boolean; fetchAdmin: FetchAdmin; open: (kind: Kind, id: string) => void;
}) {
  const [input, setInput] = useState("");
  const [search, setSearch] = useState("");
  const [searchBy, setSearchBy] = useState<string>(({ people: "email", stores: "name", riders: "name", orders: "trackingId", deliveries: "trackingId" } as const)[page as Exclude<typeof page, "attention">] ?? "id");
  const [mode, setMode] = useState<string>(searchBy);
  const [role, setRole] = useState(initialRole);
  const [active, setActive] = useState(initialActive);
  const [today, setToday] = useState(initialToday);
  const [pages, setPages] = useState<(Cursor | null)[]>([null]);
  const { data, error, reload } = useAdminData<Listing>(fetchAdmin, { view: "list", kind: page, queue, search, searchBy: mode, role, active, today, cursor: pages.at(-1) });
  const options = page === "people" ? [["email", "Email"], ["name", "Name starts with"], ["id", "Account ID"]] :
    page === "stores" || page === "riders" ? [["name", "Name starts with"], ["id", "Record ID"]] :
    [["trackingId", "Tracking ID"], ["id", "Record ID"]];
  function submit(event: FormEvent) {
    event.preventDefault();
    setMode(searchBy);
    setSearch(input.trim());
    setPages([null]);
    reload();
  }
  return <Panel title={page === "attention" ? queues.find((item) => item.id === queue)?.label ?? "Needs attention" : names[page]}
    action={<button type="button" className={styles.secondary} onClick={reload}>Refresh</button>}>
    {page === "attention" && queue === "stalled" && <p className={styles.panelNote}>Active deliveries with no status or issue update for at least 45 minutes.</p>}
    {page !== "attention" && <form className={styles.search} onSubmit={submit}>
      <label>Search by<select value={searchBy} onChange={(event) => setSearchBy(event.target.value)}>{options.map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></label>
      <label>Search records<input type="search" maxLength={200} value={input} onChange={(event) => setInput(event.target.value)}/></label>
      <button className={styles.primary}>Search</button>
      {search && <button type="button" className={styles.secondary} onClick={() => { setInput(""); setSearch(""); setPages([null]); }}>Clear</button>}
      {page === "people" && !search && <label>Role<select value={role} onChange={(event) => { setRole(event.target.value); setPages([null]); }}><option value="">All roles</option><option value="customer">Customers</option><option value="seller">Sellers</option><option value="rider">Riders</option></select></label>}
      {page === "deliveries" && !search && <label className={styles.check}><input type="checkbox" checked={active} onChange={(event) => { setActive(event.target.checked); setPages([null]); }}/>Active only</label>}
      {page === "orders" && !search && <label className={styles.check}><input type="checkbox" checked={today} onChange={(event) => { setToday(event.target.checked); setPages([null]); }}/>Today only (IST)</label>}
    </form>}
    <Feedback error={error} loading={!data} reload={reload}/>
    {data?.activityAvailable === false && <p className={styles.panelNote}>Sign-in history is temporarily unavailable.</p>}
    {data && <><RecordsTable kind={data.kind} rows={data.rows} open={open}/>
      {(pages.length > 1 || data.next) && <div className={styles.footer}>
        <button type="button" className={styles.secondary} disabled={pages.length <= 1} onClick={() => setPages(pages.slice(0, -1))}>Previous</button>
        <span>Page {pages.length}</span>
        <button type="button" className={styles.secondary} disabled={!data.next} onClick={() => setPages([...pages, data.next])}>Next</button>
      </div>}
    </>}
  </Panel>;
}

function RecordsTable({ kind, rows, open }: { kind: Kind; rows: DataRow[]; open: (kind: Kind, id: string) => void }) {
  if (!rows.length) return <p className={styles.empty}>No matching records.</p>;
  return <div className={styles.tableScroll}><table className={styles.table}><thead><tr>{columns[kind].map((key) => <th key={key} scope="col">{labels[key]}</th>)}{kind !== "afterSales" && <th scope="col">Details</th>}</tr></thead>
    <tbody>{rows.map((row) => <tr key={row.id}>{columns[kind].map((key) => <td key={key}>{valueText(key, row[key])}</td>)}{kind !== "afterSales" && <td><button type="button" onClick={() => open(kind, row.id)} aria-label={`View ${row.name ?? row.trackingId ?? row.id}`}>View</button></td>}</tr>)}</tbody></table></div>;
}

function OrderItems({ items }: { items: OrderItem[] }) {
  return <section aria-labelledby="admin-order-items">
    <h3 id="admin-order-items">Order items</h3>
    {items.length === 0 ? <p className={styles.empty}>No item details were saved for this order.</p> :
      <div className={styles.tableScroll}><table className={styles.table} aria-labelledby="admin-order-items">
        <thead><tr><th scope="col">Part</th><th scope="col">Part number</th><th scope="col">Qty</th><th scope="col">Unit price</th><th scope="col">Line subtotal</th></tr></thead>
        <tbody>{items.map(({ productName, partNumber, quantity, unitPrice }, index) => <tr key={index}>
          <th scope="row">{productName}</th><td>{partNumber ?? "—"}</td><td>{quantity ?? "—"}</td>
          <td>{unitPrice === null ? "—" : formatMoney(unitPrice)}</td>
          <td>{unitPrice === null || quantity === null ? "—" : formatMoney(unitPrice * quantity)}</td>
        </tr>)}</tbody>
      </table></div>}
  </section>;
}

const links: Record<string, Kind> = { orderId: "orders", customerId: "people", sellerId: "people", ownerId: "people", storeId: "stores", riderId: "riders", riderDeliveryId: "deliveries", activeDeliveryId: "deliveries", deliveryId: "deliveries" };

function IssueContacts({ contacts, reference }: { contacts: NonNullable<Detail["contacts"]>; reference: string }) {
  return <section className={styles.issueContacts} aria-labelledby="admin-issue-contacts">
    <h3 id="admin-issue-contacts">Contact about this issue</h3>
    <div className={styles.contactGrid}>
      {(["customer", "seller"] as const).map((role) => {
        const { name, phone, email } = contacts[role];
        const label = role === "customer" ? "Customer" : "Seller";
        const subject = encodeURIComponent(`PartX follow-up for ${reference}`);
        return <div className={styles.contactCard} key={role}>
          <strong>{label}</strong>
          {name && <span>{name}</span>}
          {phone && <a href={`tel:${phone}`} aria-label={`Call ${role} at ${phone}`}>Call {role} · {phone}</a>}
          {email && <a href={`mailto:${encodeURIComponent(email).replace("%40", "@")}?subject=${subject}`} aria-label={`Email ${role} at ${email}`}>Email {role} · {email}</a>}
          {!phone && !email && <span>No contact details saved.</span>}
        </div>;
      })}
    </div>
  </section>;
}

function RecordDetail({ kind, id, fetchAdmin, close, open, onResolved }: {
  kind: Kind; id: string; fetchAdmin: FetchAdmin; close: () => void; open: (kind: Kind, id: string) => void; onResolved: (message: string) => void;
}) {
  const { data, error, reload } = useAdminData<Detail>(fetchAdmin, { view: "detail", kind, id });
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [closing, setClosing] = useState(false);
  const [closeError, setCloseError] = useState("");
  useEffect(() => {
    if (dialog && !dialog.open) dialog.showModal();
  }, [dialog]);
  const review = data?.paymentReview;
  const paymentFollowUp = kind === "orders" && review?.closedAt === null;
  const closeAction = paymentFollowUp ? "closePaymentReview" : kind === "tickets" && data?.record.canClose === true ? "closeTicket" : null;

  async function resolve(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (closing || !confirming || !closeAction) return;
    setClosing(true);
    setCloseError("");
    try {
      await fetchAdmin({ action: closeAction, id, ...(paymentFollowUp ? { submissionKey: review.submissionKey } : {}) });
      onResolved(paymentFollowUp ? `Payment follow-up closed for order ${id}.` : `Ticket ${id} marked as resolved.`);
    } catch (reason) {
      setCloseError(reason instanceof PartXAdminError ? reason.message : "Could not save the closure. Try again.");
      setClosing(false);
    }
  }

  return <dialog className={styles.detail} ref={setDialog} onCancel={(event) => { if (closing) event.preventDefault(); else close(); }} aria-labelledby="admin-record-title">
    <header><div><p className={styles.eyebrow}>{names[kind]}</p><h2 id="admin-record-title">{String(data?.record.name ?? data?.record.trackingId ?? id)}</h2></div><button type="button" className={styles.secondary} onClick={close} disabled={closing} autoFocus>{kind === "tickets" ? "Close details" : "Close"}</button></header>
    <Feedback error={error} loading={!data} reload={reload}/>
    {data && <>
      {data.contacts && <IssueContacts contacts={data.contacts} reference={String(data.record.orderId ?? id)}/>}
      {typeof review?.closedAt === "number" && <p className={styles.success}>Payment follow-up closed on {formatTime(review.closedAt)}. Seller verification is still pending.</p>}
      {closeAction && <form className={styles.ticketActions} onSubmit={(event) => void resolve(event)}>
        {confirming ? <>
          <p>{paymentFollowUp ? "Remove this payment follow-up from Needs attention? The seller can still verify the payment." : "Mark this ticket as resolved and remove it from the open queue?"}</p>
          <button type="button" className={styles.secondary} disabled={closing} onClick={() => { setConfirming(false); setCloseError(""); }}>Cancel</button>
          <button type="submit" className={styles.primary} disabled={closing}>{closing ? "Closing…" : "Confirm close"}</button>
        </> : <button type="button" className={styles.primary} onClick={() => setConfirming(true)}>{paymentFollowUp ? "Close payment review" : "Close ticket"}</button>}
        {closeError && <div className={styles.error} role="alert">{closeError} <button type="button" onClick={() => { setConfirming(false); setCloseError(""); reload(); }}>Refresh details</button></div>}
      </form>}
      {kind === "orders" && <OrderItems items={data.items ?? []}/>}
      {data.record.activityAvailable === false && <p className={styles.panelNote}>Sign-in history is temporarily unavailable.</p>}
      <dl className={kind === "orders" ? styles.orderMetadata : undefined}>{Object.entries(data.record).filter(([key]) => labels[key]).map(([key, value]) => <div key={key}><dt>{labels[key]}</dt><dd>{links[key] && typeof value === "string" && value ? <button type="button" onClick={() => open(links[key], value)}>{value}</button> : valueText(key, value)}</dd></div>)}</dl>
      {Object.entries(data.related).map(([relatedKind, rows]) => <section key={relatedKind}><h3>{names[relatedKind as Kind]}</h3><RecordsTable kind={relatedKind as Kind} rows={rows} open={open}/></section>)}

    </>}
  </dialog>;
}

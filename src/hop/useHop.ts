import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isAuthRetryableFetchError } from "@supabase/supabase-js";
import { supabase } from "../supabase";
import * as store from "../offline/idb";
import { EVENT, istDay, uuid, type HopItem } from "./menu";
import {
  bySeq,
  classify,
  nextSeq,
  nextTag,
  overlay,
  targets,
  ticket,
  total,
  type CreateOp,
  type Op,
  type Payment,
  type Target,
} from "./outbox";

export type Line = { key: string; item: HopItem; qty: number; option: string };
export type Status = "Queued" | "Preparing" | "Collected" | "Cancelled";
export type Order = {
  /** Server id; negative while the order exists only on this device. */
  id: number;
  /** Server ticket number; 0 until the server has assigned one. */
  no: number;
  version: number;
  lines: Line[];
  payment: Payment;
  status: Status | "Ready";
  created: number;
  note: string;
  total: number;
  cancellationReason?: string;
  /** Request ID, while the order has not reached the server yet. */
  local?: string;
  /** Server's request ID, used to find orders made offline once they sync. */
  request?: string;
  /** Provisional ticket handed out offline on this device, e.g. "L3". */
  tag?: string;
  /** Changes made on this device that the server hasn't confirmed yet. */
  unsynced?: number;
};
type Row = Record<string, any>;
type Snapshot = { menu: Row[]; orders: Row[]; at: number };
type Waiter = (r: { orderId?: number; failed?: string }) => void;

const db = supabase!;
const message = (e: unknown) =>
  e && typeof e === "object" && "message" in e
    ? String(e.message)
    : "Connection lost. Please retry.";
const keys = (u: string) => ({
  snapshot: `${EVENT}-snapshot:${u}`,
  tags: `${EVENT}-tags:${u}`,
  counter: `${EVENT}-tag-counter:${u}`,
  legacy: `${EVENT}-pending-${u}`,
});
/** Wait this long for the server before treating a new order as saved offline. */
export const QUICK_SAVE_MS = 2500;
const TAG_DAYS = 3;
// After a long outage the login token has usually expired, and after a failed
// refresh supabase-js waits up to a minute before trying again. Measured: that
// held back syncing for up to ~55 s after reconnecting. When the connection is
// back (or staff tap Retry), let it try at once. supabase-js is pinned, so the
// field exists; if it's ever renamed this does nothing and the minute applies.
const retryLoginNow = () => {
  const auth = db.auth as unknown as { lastRefreshFailure?: unknown };
  if ("lastRefreshFailure" in auth) auth.lastRefreshFailure = null;
};
/** The browser knows there's no network (it can't know the opposite for sure). */
const knownOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;
class Failure extends Error {
  constructor(
    msg: string,
    readonly code?: unknown,
    readonly status = 0,
  ) {
    super(msg);
  }
}
const check = <T extends { error: any; status?: number }>(r: T) => {
  if (r.error) throw new Failure(message(r.error), r.error.code, r.status);
  return r;
};

const toMenu = (rows: Row[]): HopItem[] =>
  rows.map((x) => ({
    id: x.id,
    name: x.name,
    category: x.category,
    description: x.description,
    art: x.art,
    price: x.price_paise / 100,
    options: x.options,
  }));
const toOrders = (rows: Row[], catalog: HopItem[]): Order[] => {
  const items = new Map(catalog.map((c) => [c.id, c]));
  return rows.map((x) => ({
    id: x.id,
    no: x.ticket_no ?? x.id,
    version: x.version,
    payment: x.payment,
    status: x.status,
    created: Date.parse(x.created_at),
    note: x.note,
    total: x.total_paise / 100,
    cancellationReason: x.cancellation_reason ?? undefined,
    request: x.request_id ?? undefined,
    lines: [...x.order_items]
      .sort((a: Row, b: Row) => a.id - b.id)
      .map((l: Row) => ({
        key: String(l.id),
        item: {
          ...(items.get(l.menu_item_id) ?? {
            id: l.menu_item_id,
            category: "",
            description: "",
            art: "americano",
            options: [],
          }),
          name: l.name,
          price: l.unit_price_paise / 100,
        },
        qty: l.quantity,
        option: l.option,
      })),
  }));
};

// Offline-first counter. Changes are written to this device first (IndexedDB),
// shown at once, and replayed to the server in order whenever it can be reached.
// The server's guarantees are unchanged: server prices, idempotent request and
// mutation IDs, version-checked moves. A change that loses to another device is
// dropped and reported, never forced through.
export function useHop(userId: string) {
  const k = keys(userId);
  const [menu, setMenu] = useState<HopItem[]>([]),
    [server, setServer] = useState<Order[]>([]),
    [ops, setOps] = useState<Op[]>([]),
    [tags, setTags] = useState<Record<number, string>>({}),
    [refreshError, setRefreshError] = useState(""),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [synced, setSynced] = useState(false),
    [syncing, setSyncing] = useState(false),
    [needsSignIn, setNeedsSignIn] = useState(false),
    [syncProblem, setSyncProblem] = useState(""),
    [submitting, setSubmitting] = useState(false),
    [lastSync, setLastSync] = useState(0);
  const serverRef = useRef(server),
    opsRef = useRef(ops),
    alive = useRef(true),
    epoch = useRef(0),
    refreshing = useRef(false),
    refreshAgain = useRef(false),
    syncBusy = useRef(false),
    syncAgain = useRef(false),
    fromServer = useRef(false),
    snapshotSig = useRef(""),
    busy = useRef(false),
    waiters = useRef(new Map<string, Waiter>()),
    created = useRef(new Map<string, number>()),
    chain = useRef<Promise<unknown>>(Promise.resolve());

  const orders = useMemo(() => overlay(server, ops, tags), [server, ops, tags]);
  const tagsRef = useRef(tags);
  tagsRef.current = tags;
  const ordersRef = useRef(orders);
  ordersRef.current = orders;

  // This tab's queue writes run one at a time, so read-modify-write is safe.
  const exclusive = useCallback(<T>(fn: () => Promise<T>): Promise<T> => {
    const p = chain.current.then(fn);
    chain.current = p.catch(() => {});
    return p;
  }, []);
  // The sync loop reads server state right after changing it, so keep the ref
  // current synchronously (React runs updater functions only at the next render).
  const updateServer = useCallback((fn: (prev: Order[]) => Order[]) => {
    serverRef.current = fn(serverRef.current);
    setServer(serverRef.current);
  }, []);
  const reloadOps = useCallback(async () => {
    const mine = (await store.listOps<Op>()).filter((o) => o.user === userId).sort(bySeq);
    if (alive.current) {
      opsRef.current = mine;
      setOps(mine);
    }
    return mine;
  }, [userId]);
  const saveTag = useCallback(
    async (orderId: number, tag: string) => {
      const all = (await store.getKv<Record<number, { tag: string; at: number }>>(k.tags)) ?? {};
      all[orderId] = { tag, at: Date.now() };
      await store.setKv(k.tags, all);
      if (alive.current) setTags((t) => ({ ...t, [orderId]: tag }));
    },
    [k.tags],
  );

  // Never talk to the server without a real session: supabase-js would quietly
  // use the anonymous key instead, and RLS answers that with empty lists.
  const session = useCallback(async () => {
    try {
      const { data, error } = await db.auth.getSession();
      if (data.session) return data.session.user.id === userId ? "ok" : "gone";
      return error && isAuthRetryableFetchError(error) ? "offline" : "gone";
    } catch {
      return "offline";
    }
  }, [userId]);

  const apply = useCallback(
    (menuRows: Row[], orderRows: Row[]) => {
      const catalog = toMenu(menuRows);
      setMenu(catalog);
      const list = toOrders(orderRows, catalog);
      updateServer((prev) => {
        const old = new Map(prev.map((o) => [o.id, o]));
        // A slower read must not undo a change the server already confirmed.
        return list.map((o) => {
          const p = old.get(o.id);
          return p && p.version > o.version ? p : o;
        });
      });
    },
    [updateServer],
  );

  /** Read the server's menu and orders. True if fresh data was applied. */
  const refreshOnce = useCallback(async (): Promise<boolean> => {
    const n = ++epoch.current;
    try {
      // Known offline: don't wait out network timeouts and retries.
      if (knownOffline()) throw new Failure("Offline", "", 0);
      const s = await session();
      if (s !== "ok") throw new Failure(s === "offline" ? "Offline" : "Signed out", "", 0);
      const page = (start: number, ceiling?: number) => {
        let q = db
          .from("orders")
          .select(
            "id,ticket_no,request_id,version,payment,status,created_at,note,total_paise,cancellation_reason,order_items(*)",
          )
          .eq("event", EVENT)
          .order("id", { ascending: false })
          .range(start, start + 499);
        if (ceiling !== undefined) q = q.lte("id", ceiling);
        return q;
      };
      const loadOrders = async () => {
        const rows = [...check(await page(0)).data!];
        const ceiling = rows[0]?.id;
        for (let start = 500; rows.length === start; start += 500)
          rows.push(...check(await page(start, ceiling)).data!);
        return rows;
      };
      const [m, rows] = await Promise.all([
        db
          .from("menu_items")
          .select("*")
          .eq("event", EVENT)
          .eq("available", true)
          .order("sort_order")
          .then(check),
        loadOrders(),
      ]);
      if (!alive.current || n !== epoch.current) {
        refreshAgain.current = alive.current;
        return false;
      }
      fromServer.current = true;
      apply(m.data!, rows);
      const at = Date.now();
      setLastSync(at);
      setRefreshError("");
      // An answer can land just after the connection dropped: still offline.
      setSynced(!knownOffline());
      setLoading(false);
      // Keep the latest server copy on the device for opening offline.
      const sig = `${JSON.stringify(m.data)}|${rows.length}|${rows[0]?.id}|${rows.reduce((t, r) => t + r.version, 0)}`;
      if (sig !== snapshotSig.current) {
        snapshotSig.current = sig;
        await store
          .setKv(k.snapshot, {
            menu: m.data!,
            orders: rows,
            at,
          } satisfies Snapshot)
          .catch(() => (snapshotSig.current = ""));
      }
      return true;
    } catch (e) {
      if (alive.current && n === epoch.current) {
        setSynced(false);
        // No connection is expected here and the status already shows it.
        const f = e instanceof Failure ? e : undefined;
        setRefreshError(f && classify({ code: f.code }, f.status) === "retry" ? "" : message(e));
        setLoading(false);
      }
      return false;
    }
  }, [apply, k.snapshot, session]);

  const refresh = useCallback(async () => {
    if (refreshing.current) {
      refreshAgain.current = true;
      return;
    }
    refreshing.current = true;
    try {
      do {
        refreshAgain.current = false;
        await refreshOnce();
      } while (refreshAgain.current && alive.current);
    } finally {
      refreshing.current = false;
    }
  }, [refreshOnce]);

  /** Server id for a queued change, once the order it belongs to has synced. */
  const resolve = (t: Target) =>
    "orderId" in t
      ? t.orderId
      : (created.current.get(t.requestId) ??
        serverRef.current.find((o) => o.request === t.requestId)?.id);

  // One replay pass: oldest change first, stopping at the first one that can't
  // be sent yet, so tickets are numbered in the order they were taken.
  const pass = async () => {
    const queue = (await reloadOps()).filter((o) => !o.failed);
    const release = () => {
      for (const op of queue) waiters.current.get(op.id)?.({});
    };
    if (!queue.length) return setSyncProblem("");
    if (knownOffline()) return release();
    const s = await session();
    if (s !== "ok") {
      setSynced(false);
      if (s === "gone") setNeedsSignIn(true);
      return release();
    }
    setSyncing(true);
    let progressed = false,
      looked = false;
    while (queue.length && alive.current) {
      let op = queue[0];
      if (op.kind !== "create") {
        let orderId = resolve(op.target);
        let base = op.base ?? serverRef.current.find((o) => o.id === orderId)?.version;
        if ((orderId === undefined || base === undefined) && !looked) {
          looked = true; // it may have synced from another tab: look again
          if (!(await refreshOnce())) break; // can't check right now: never drop on a blip
          orderId = resolve(op.target);
          base = op.base ?? serverRef.current.find((o) => o.id === orderId)?.version;
        }
        if (orderId === undefined || base === undefined) {
          await exclusive(() => store.writeOps([], [op.id]));
          queue.shift();
          setError("A change to an order that never reached the server was dropped.");
          continue;
        }
        if (!("orderId" in op.target) || op.base === undefined) {
          // Persist exactly what is sent, so a resend is recognised as the same change.
          op = queue[0] = { ...op, target: { orderId }, base };
          const fixed = op;
          await exclusive(() => store.writeOps([fixed]));
        }
      }
      const res = await send(op);
      if (!alive.current) return;
      if (!res.error) {
        progressed = true;
        setNeedsSignIn(false);
        setSyncProblem("");
        queue.splice(0, queue.length, ...(await settle(op, res.data, queue.slice(1))));
        continue;
      }
      const outcome = classify(res.error, res.status);
      if (outcome === "retry" || outcome === "auth") {
        // An error answer means the connection works: say why it's waiting.
        // No answer at all means we're offline.
        if (res.status) setSyncProblem(message(res.error));
        else setSynced(false);
        if (outcome === "auth") setNeedsSignIn(true);
        break;
      }
      progressed = true; // refresh to show what the server has instead
      queue.splice(
        0,
        queue.length,
        ...(await drop(op, message(res.error), outcome, queue.slice(1))),
      );
    }
    release();
    if (progressed) {
      epoch.current++; // reads that started before these changes are stale
      void refresh();
    }
  };

  const send = (op: Op) => {
    if (op.kind === "create")
      return db.rpc("create_event_order", {
        p_event: EVENT,
        p_request_id: op.id,
        p_payment: op.payment,
        p_note: op.note,
        p_lines: op.lines.map((l) => ({
          item_id: l.item.id,
          quantity: l.qty,
          option: l.option,
        })),
      });
    const target = op.target as { orderId: number };
    return op.kind === "move"
      ? db.rpc("move_order", {
          p_order_id: target.orderId,
          p_expected_version: op.base,
          p_status: op.status,
          p_mutation_id: op.id,
        })
      : db.rpc("cancel_order", {
          p_order_id: target.orderId,
          p_expected_version: op.base,
          p_reason: op.reason,
          p_mutation_id: op.id,
        });
  };

  /** The server accepted `op`. Record it and point later changes at the result. */
  const settle = (op: Op, data: any, rest: Op[]) =>
    exclusive(async () => {
      let next = rest;
      if (op.kind === "create") {
        const orderId = Number(data);
        created.current.set(op.id, orderId);
        let first = true;
        next = rest.map((o) => {
          if (!targets(o, { requestId: op.id })) return o;
          const r = {
            ...o,
            target: { orderId },
            base: first ? (o.base ?? 1) : o.base,
          };
          first = false;
          return r;
        });
        const current = (await store.listOps<Op>()).find((o) => o.id === op.id);
        const tag = (current as CreateOp | undefined)?.tag ?? op.tag;
        await store.writeOps(
          next.filter((o, i) => o !== rest[i]),
          [op.id],
        );
        if (tag) await saveTag(orderId, tag);
        // Show it as a server order straight away; the refresh fills in its number.
        updateServer((prev) =>
          prev.some((o) => o.id === orderId)
            ? prev
            : [
                {
                  id: orderId,
                  no: 0,
                  version: 1,
                  lines: op.lines,
                  payment: op.payment,
                  status: "Queued",
                  created: op.at,
                  note: op.note,
                  total: total(op.lines),
                  request: op.id,
                },
                ...prev,
              ],
        );
        waiters.current.get(op.id)?.({ orderId });
      } else {
        const orderId = (op.target as { orderId: number }).orderId;
        const row = data as Row;
        updateServer((prev) =>
          prev.map((o) =>
            o.id === orderId && row.version >= o.version
              ? {
                  ...o,
                  status: row.status,
                  version: row.version,
                  cancellationReason: row.cancellation_reason ?? undefined,
                }
              : o,
          ),
        );
        let first = true;
        next = rest.map((o) => {
          if (!first || !targets(o, { orderId })) return o;
          first = false;
          return o.base === undefined ? { ...o, base: row.version } : o;
        });
        await store.writeOps(
          next.filter((o, i) => o !== rest[i]),
          [op.id],
        );
      }
      await reloadOps();
      return next;
    });

  /** The server refused `op`. Nothing is retried over another device's change. */
  const drop = (op: Op, why: string, outcome: string, rest: Op[]) =>
    exclusive(async () => {
      if (op.kind === "create") {
        // Paid for but refused: keep it for staff to re-enter; drop its follow-ups.
        const deps = rest.filter((o) => targets(o, { requestId: op.id }));
        await store.writeOps(
          [{ ...op, failed: why }],
          deps.map((d) => d.id),
        );
        await reloadOps();
        waiters.current.get(op.id)?.({ failed: why });
        return rest.filter((o) => !(deps as Op[]).includes(o));
      }
      const orderId = (op.target as { orderId: number }).orderId;
      const deps = rest.filter((o) => targets(o, { orderId }));
      await store.writeOps([], [op.id, ...deps.map((d) => d.id)]);
      await reloadOps();
      const o = serverRef.current.find((x) => x.id === orderId);
      const name = o ? ticket({ no: o.no, tag: tagsRef.current[o.id] }) : "An order";
      const n = deps.length + 1;
      setError(
        outcome === "conflict"
          ? `${name} was changed on another device, so ${n > 1 ? `${n} changes` : "your change"} from this device ${n > 1 ? "were" : "was"} not applied.`
          : `${name}: ${why} ${n > 1 ? `${n} changes were` : "The change was"} not applied.`,
      );
      return rest.filter((x) => !(deps as Op[]).includes(x));
    });

  const passRef = useRef(pass);
  passRef.current = pass;
  const sync = useCallback(async () => {
    if (syncBusy.current) {
      syncAgain.current = true;
      return;
    }
    syncBusy.current = true;
    try {
      do {
        syncAgain.current = false;
        // One tab at a time sends the queue; the others just show it.
        if (navigator.locks)
          await navigator.locks.request(`${EVENT}-sync:${userId}`, { ifAvailable: true }, (lock) =>
            lock ? passRef.current() : undefined,
          );
        else await passRef.current();
      } while (syncAgain.current && alive.current);
    } catch {
      /* storage or lock failure: everything stays queued for the next try */
    } finally {
      syncBusy.current = false;
      if (alive.current) setSyncing(false);
    }
  }, [userId]);
  const syncRef = useRef(sync);
  syncRef.current = sync;

  const enqueue = async (op: Op) => {
    await exclusive(() => store.writeOps([op]));
    await reloadOps();
    void syncRef.current();
  };

  useEffect(() => {
    alive.current = true;
    store.requestPersistence();
    void refresh();
    void (async () => {
      // An uncertain checkout from the previous version becomes a queued order
      // with the SAME request ID, so it still can't be saved twice.
      try {
        const legacy = JSON.parse(localStorage.getItem(k.legacy) || "null");
        if (legacy?.id && legacy.lines?.length) {
          await store.writeOps<Op>([
            {
              kind: "create",
              id: legacy.id,
              user: userId,
              seq: 1,
              at: Date.now(),
              lines: legacy.lines,
              payment: legacy.payment,
              note: legacy.note ?? "",
            },
          ]);
          localStorage.removeItem(k.legacy);
        }
      } catch {
        /* leave it in place; the next start tries again */
      }
      const [snap, saved] = await Promise.all([
        store.getKv<Snapshot>(k.snapshot),
        store.getKv<Record<number, { tag: string; at: number }>>(k.tags),
        reloadOps(),
      ]);
      if (!alive.current) return;
      if (saved) {
        const keep = Date.now() - TAG_DAYS * 864e5;
        setTags(
          Object.fromEntries(
            Object.entries(saved)
              .filter(([, v]) => v.at > keep)
              .map(([id, v]) => [id, v.tag]),
          ),
        );
      }
      if (snap && !fromServer.current) {
        apply(snap.menu, snap.orders);
        setLastSync(snap.at);
        setLoading(false);
      }
    })()
      .catch(() => {})
      .finally(() => void syncRef.current());
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void refresh();
      void syncRef.current();
    }, 5000);
    const reconnected = () => {
      retryLoginNow();
      wake();
    };
    const wake = () => {
      void syncRef.current();
      void refresh();
    };
    const offline = () => setSynced(false);
    const stopWatching = store.onOpsChanged(() => void reloadOps());
    window.addEventListener("online", reconnected);
    window.addEventListener("offline", offline);
    document.addEventListener("visibilitychange", wake);
    return () => {
      alive.current = false;
      epoch.current++;
      clearInterval(timer);
      stopWatching();
      window.removeEventListener("online", reconnected);
      window.removeEventListener("offline", offline);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [refresh, reloadOps, apply, k.legacy, k.snapshot, k.tags, userId]);

  const assignTag = (opId: string) =>
    exclusive(async () => {
      const all = (await store.listOps<Op>()).filter((o) => o.user === userId);
      const counter = await store.getKv<{ day: string; n: number }>(k.counter);
      const t = nextTag(all, counter, istDay(Date.now()));
      await store.setKv(k.counter, t.counter);
      const current = all.find((o) => o.id === opId);
      if (current?.kind === "create") await store.writeOps([{ ...current, tag: t.tag }]);
      else {
        const orderId = created.current.get(opId);
        if (orderId !== undefined) await saveTag(orderId, t.tag);
      }
      await reloadOps();
      return t.tag;
    });

  /**
   * Save an order. Resolves `{}` once the server has it, `{ tag }` when it was
   * saved on this device only (give the customer that provisional ticket), or
   * null if nothing was saved.
   */
  async function checkout(
    lines: Line[],
    payment: Payment,
    note: string,
  ): Promise<{ tag?: string } | null> {
    if (busy.current || !lines.length) return null;
    busy.current = true;
    setSubmitting(true);
    setError("");
    const op: CreateOp = {
      kind: "create",
      id: uuid(),
      user: userId,
      seq: nextSeq(),
      at: Date.now(),
      lines: structuredClone(lines),
      payment,
      note,
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answer = new Promise<{ orderId?: number; failed?: string }>((done) => {
      const finish: Waiter = (r) => {
        clearTimeout(timer);
        waiters.current.delete(op.id);
        done(r);
      };
      waiters.current.set(op.id, finish);
      timer = setTimeout(() => finish({}), QUICK_SAVE_MS);
    });
    try {
      try {
        await enqueue(op);
      } catch {
        waiters.current.get(op.id)?.({});
        setError("This device couldn't store the order. Nothing was saved; please try again.");
        return null;
      }
      const r = await answer;
      if (r.failed) {
        // Refused while staff are still at the counter: keep the basket to fix it.
        await exclusive(() => store.writeOps([], [op.id]));
        await reloadOps();
        setError(`${r.failed} Nothing was saved. Please adjust the order.`);
        return null;
      }
      if (r.orderId !== undefined) return {};
      return { tag: await assignTag(op.id) };
    } finally {
      busy.current = false;
      setSubmitting(false);
    }
  }

  /** Queue a status change or cancellation; it shows at once and syncs later. */
  async function change(
    order: Order,
    what: { kind: "move"; status: Status } | { kind: "cancel"; reason: string },
    expectedVersion?: number,
  ) {
    const target: Target = order.local ? { requestId: order.local } : { orderId: order.id };
    // Right after another unsynced change, its base is only known once that one syncs.
    const chained = !!order.local || opsRef.current.some((o) => !o.failed && targets(o, target));
    setError("");
    try {
      await enqueue({
        ...what,
        id: uuid(),
        user: userId,
        seq: nextSeq(),
        at: Date.now(),
        target,
        base: chained ? undefined : (expectedVersion ?? order.version),
      } as Op);
      return true;
    } catch {
      setError("This device couldn't store that change. Please try again.");
      return false;
    }
  }

  async function move(id: number, status: Status, expectedVersion?: number) {
    const order = ordersRef.current.find((o) => o.id === id);
    if (!order || order.status === status) return false;
    return change(order, { kind: "move", status }, expectedVersion);
  }

  async function cancel(order: Order, reason: string) {
    const current = ordersRef.current.find((o) => o.id === order.id);
    if (!current || current.status === "Cancelled") return false;
    return change(current, { kind: "cancel", reason }, order.version);
  }

  /** Remove a refused order from the "needs attention" list. */
  async function dismiss(id: string) {
    await exclusive(() => store.writeOps([], [id]));
    await reloadOps();
  }

  /** Forget this account's cached data on the device (after signing out). */
  async function forget() {
    await Promise.all([store.delKv(k.snapshot), store.delKv(k.tags), store.delKv(k.counter)]).catch(
      () => {},
    );
  }

  const queued = ops.filter((o) => !o.failed);
  return {
    menu,
    orders,
    error: error || refreshError,
    clearError: () => setError(""),
    loading,
    submitting,
    synced,
    syncing,
    lastSync,
    /** Changes saved on this device that the server doesn't have yet. */
    unsynced: queued.length,
    unsyncedOrders: queued.filter((o) => o.kind === "create").length,
    /** Orders the server refused; kept until staff re-enter or dismiss them. */
    attention: ops.filter((o): o is CreateOp => o.kind === "create" && !!o.failed),
    needsSignIn,
    durable: store.isDurable(),
    move,
    cancel,
    checkout,
    dismiss,
    forget,
    /** Why queued changes can't be sent, when the server keeps refusing for now. */
    syncProblem,
    refresh,
    sync,
    /** Try the server right now (the "Retry" button). */
    retry: () => {
      retryLoginNow();
      void sync();
      void refresh();
    },
  };
}

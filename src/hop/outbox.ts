// Offline queue ("outbox") for the HOP counter.
//
// Every change staff make (new order, move, cancel) is first written to the
// device as an operation, shown immediately, then sent to the server in the
// order it was made. Each operation carries the UUID the server already uses for
// idempotency (create request ID / move+cancel mutation ID), so resending after
// a dropped connection, reload or crash can never save anything twice.
import type { Line, Order, Status } from "./useHop";

export type Payment = "UPI" | "Cash";
/** A server order, or an order that so far exists only on this device. */
export type Target = { orderId: number } | { requestId: string };
type Base = {
  id: string; // request ID (create) or mutation ID (move/cancel)
  user: string;
  seq: number; // replay order
  at: number;
  /** Set when the server refused it; kept so nothing paid for is lost silently. */
  failed?: string;
};
export type CreateOp = Base & {
  kind: "create";
  lines: Line[];
  payment: Payment;
  note: string;
  /** Provisional ticket given to the customer while offline, e.g. "L3". */
  tag?: string;
};
export type MoveOp = Base & {
  kind: "move";
  target: Target;
  status: Status;
  /** Version the change was made against; unset = right after the previous queued change. */
  base?: number;
};
export type CancelOp = Base & {
  kind: "cancel";
  target: Target;
  reason: string;
  base?: number;
};
export type Op = CreateOp | MoveOp | CancelOp;

let lastSeq = 0;
export const nextSeq = () => (lastSeq = Math.max(Date.now() * 1000, lastSeq + 1));
export const bySeq = (a: Op, b: Op) => a.seq - b.seq;
export const total = (ls: Line[]) => ls.reduce((n, l) => n + l.item.price * l.qty, 0);
export const targets = (op: Op, t: Target): op is MoveOp | CancelOp =>
  op.kind !== "create" &&
  ("orderId" in t
    ? "orderId" in op.target && op.target.orderId === t.orderId
    : "requestId" in op.target && op.target.requestId === t.requestId);

/** How a ticket is called out: server number, or the provisional tag. */
export const ticket = (o: Pick<Order, "no" | "tag">) => (o.no ? `#${o.no}` : (o.tag ?? "New"));

/**
 * What staff see: the last server state with every queued change applied on
 * top. Orders created offline get a negative id until the server assigns one.
 */
export function overlay(server: Order[], ops: Op[], tags: Record<number, string>): Order[] {
  const byId = new Map<number, Order>(
    server.map((o) => [o.id, tags[o.id] ? { ...o, tag: tags[o.id] } : o]),
  );
  const local = new Map<string, number>();
  for (const op of [...ops].sort(bySeq)) {
    if (op.failed) continue;
    if (op.kind === "create") {
      const id = -op.seq;
      local.set(op.id, id);
      byId.set(id, {
        id,
        no: 0,
        version: 0,
        lines: op.lines,
        payment: op.payment,
        status: "Queued",
        created: op.at,
        note: op.note,
        total: total(op.lines),
        local: op.id,
        tag: op.tag,
        unsynced: 1,
      });
      continue;
    }
    const id = "orderId" in op.target ? op.target.orderId : local.get(op.target.requestId);
    const o = id === undefined ? undefined : byId.get(id);
    if (!o || id === undefined) continue;
    byId.set(id, {
      ...o,
      status: op.kind === "cancel" ? "Cancelled" : op.status,
      cancellationReason: op.kind === "cancel" ? op.reason : o.cancellationReason,
      unsynced: (o.unsynced ?? 0) + 1,
    });
  }
  return [...byId.values()].sort((a, b) => b.created - a.created || b.id - a.id);
}

/**
 * What to do with a failed request.
 *  retry    – no answer or a server hiccup: keep it and try again later.
 *  auth     – not signed in / session expired: keep it, sync after sign-in.
 *  conflict – someone else changed the order first: drop the change, tell staff.
 *  rejected – the server refused the details: never retried as-is.
 */
export type Outcome = "retry" | "auth" | "conflict" | "rejected";
// Validation errors raised by the order functions: resending can't change them.
const REFUSED = ["P0001", "23514", "22P02", "23505", "23503", "22023", "22003"];
export function classify(error: { code?: unknown } | null | undefined, status = 0): Outcome {
  const code = String(error?.code ?? "");
  if (code === "40001") return "conflict";
  if (REFUSED.includes(code)) return "rejected";
  if (status === 401 || code === "42501" || code.startsWith("PGRST30")) return "auth";
  if (!status || status === 408 || status === 429 || status >= 500) return "retry";
  return "rejected";
}

/** Next provisional ticket for this device: L1, L2… restarting each day. */
export function nextTag(ops: Op[], counter: { day: string; n: number } | undefined, day: string) {
  const inUse = ops
    .filter((o): o is CreateOp => o.kind === "create" && !!o.tag)
    .map((o) => Number(o.tag!.slice(1)) || 0);
  const n = Math.max(counter?.day === day ? counter.n : 0, ...inUse) + 1;
  return { tag: `L${n}`, counter: { day, n } };
}

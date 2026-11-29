// @vitest-environment jsdom
// Offline mode for /hop: orders and changes are stored on the device and
// replayed to the server, in order, exactly once.
import "fake-indexeddb/auto";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { AuthRetryableFetchError } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  auth: { getSession: vi.fn() },
}));
vi.mock("../src/supabase", () => ({ supabase: mocks }));

import { delKv, listOps, writeOps } from "../src/offline/idb";
import { classify, nextTag, overlay, type Op } from "../src/hop/outbox";
import { useHop, type Line, type Order } from "../src/hop/useHop";

const USER = "staff-1";
const americano = {
  id: 100,
  name: "Americano",
  category: "Standard",
  description: "",
  art: "americano",
  price: 249,
  options: ["Hot", "Iced"],
};
const line = (item_id = 100): Line => ({
  key: crypto.randomUUID(),
  item: { ...americano, id: item_id },
  qty: 1,
  option: "Hot",
});

// A small stand-in for Supabase with the same rules as the real functions:
// idempotent request/mutation IDs, version checks, validation errors.
type Row = Record<string, any>;
const server = {
  online: true,
  orders: [] as Row[],
  mutations: new Set<string>(),
  /** Apply the next create but lose the answer, like a dropped connection. */
  loseNextAnswer: false,
  /** Answer every write with this server error (reads still work). */
  failWith: null as null | { code: string; message: string; status: number },
};
const offline = () => ({
  data: null,
  error: { message: "TypeError: Failed to fetch", code: "" },
  status: 0,
});
const fail = (code: string, message: string, status: number) => ({
  data: null,
  error: { code, message },
  status,
});
const ok = (data: unknown) => ({ data, error: null, status: 200 });
function rpc(fn: string, a: Row) {
  if (!server.online) return offline();
  if (server.failWith)
    return fail(
      server.failWith.code,
      server.failWith.message,
      server.failWith.status,
    );
  if (fn === "create_event_order") {
    const known = server.orders.find((o) => o.request_id === a.p_request_id);
    if (known) return ok(known.id);
    if (a.p_lines.some((l: Row) => l.item_id === 999))
      return fail("P0001", "Item unavailable", 400);
    const id = server.orders.length + 1;
    server.orders.unshift({
      id,
      ticket_no: id,
      request_id: a.p_request_id,
      version: 1,
      payment: a.p_payment,
      status: "Queued",
      created_at: new Date().toISOString(),
      note: a.p_note,
      total_paise: 24900 * a.p_lines.length,
      cancellation_reason: null,
      order_items: a.p_lines.map((l: Row, i: number) => ({
        id: id * 100 + i,
        menu_item_id: l.item_id,
        name: "Americano",
        quantity: l.quantity,
        option: l.option,
        unit_price_paise: 24900,
      })),
    });
    if (server.loseNextAnswer) {
      server.loseNextAnswer = false;
      return offline();
    }
    return ok(id);
  }
  const o = server.orders.find((x) => x.id === a.p_order_id);
  if (!o) return fail("P0001", "Order not found", 400);
  if (server.mutations.has(a.p_mutation_id)) return ok({ ...o });
  if (o.version !== a.p_expected_version)
    return fail(
      "40001",
      "Order changed on another device. Refresh and try again.",
      500,
    );
  server.mutations.add(a.p_mutation_id);
  o.version++;
  if (fn === "cancel_order") {
    o.status = "Cancelled";
    o.cancellation_reason = a.p_reason;
  } else o.status = a.p_status;
  return ok({ ...o });
}
const signedIn = {
  data: { session: { user: { id: USER } } },
  error: null,
};

beforeEach(async () => {
  localStorage.clear();
  server.online = true;
  server.orders = [];
  server.mutations = new Set();
  server.loseNextAnswer = false;
  server.failWith = null;
  const ops = await listOps<Op>();
  await writeOps(
    [],
    ops.map((o) => o.id),
  );
  for (const k of ["hop-snapshot", "hop-tags", "hop-tag-counter"])
    await delKv(`${k}:${USER}`);
  mocks.auth.getSession.mockReset().mockResolvedValue(signedIn);
  mocks.rpc
    .mockReset()
    .mockImplementation(async (fn: string, a: Row) => rpc(fn, a));
  mocks.from.mockReset().mockImplementation((table: string) => {
    const q: any = {
      select: () => q,
      eq: () => q,
      order: () => q,
      range: () => q,
      lte: () => q,
      then: (f: any, r: any) =>
        Promise.resolve(
          server.online
            ? ok(
                structuredClone(
                  table === "menu_items"
                    ? [{ ...americano, price_paise: 24900 }]
                    : server.orders,
                ),
              )
            : offline(),
        ).then(f, r),
    };
    return q;
  });
});
afterEach(() => cleanup());

const open = async () => {
  const h = renderHook(() => useHop(USER));
  await waitFor(() => expect(h.result.current.loading).toBe(false));
  return h;
};
const calls = (fn: string) =>
  mocks.rpc.mock.calls.filter(([name]) => name === fn).map(([, args]) => args);

describe("offline orders", () => {
  it("are kept on the device across a reload and synced in order once back online", async () => {
    server.online = false;
    const first = await open();
    let a: any, b: any;
    await act(async () => {
      a = await first.result.current.checkout([line()], "Cash", "oat milk");
      b = await first.result.current.checkout([line(), line()], "UPI", "");
    });
    expect(a).toEqual({ tag: "L1" });
    expect(b).toEqual({ tag: "L2" });
    expect(first.result.current.orders.map((o) => o.tag)).toEqual(["L2", "L1"]);
    expect(first.result.current.unsynced).toBe(2);
    first.unmount();

    const again = await open(); // a reload: nothing in memory, only the device
    await waitFor(() => expect(again.result.current.orders).toHaveLength(2));
    server.online = true;
    await act(async () => {
      await again.result.current.sync();
    });
    await waitFor(() => expect(again.result.current.unsynced).toBe(0));
    expect(server.orders.map((o) => [o.ticket_no, o.note])).toEqual([
      [2, ""],
      [1, "oat milk"], // ticket numbers follow the order they were taken in
    ]);
    await waitFor(() =>
      expect(again.result.current.orders.map((o) => [o.no, o.tag])).toEqual([
        [2, "L2"],
        [1, "L1"],
      ]),
    );
  });

  it("resend after a lost answer uses the same request ID and saves once", async () => {
    const h = await open();
    server.loseNextAnswer = true;
    let saved: any;
    await act(async () => {
      saved = await h.result.current.checkout([line()], "Cash", "");
    });
    expect(saved).toEqual({ tag: "L1" }); // no answer: kept on the device
    expect(server.orders).toHaveLength(1); // …though the server did save it
    await act(async () => {
      await h.result.current.sync();
    });
    await waitFor(() => expect(h.result.current.unsynced).toBe(0));
    const sent = calls("create_event_order");
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(server.orders).toHaveLength(1);
    await waitFor(() => expect(h.result.current.orders).toHaveLength(1));
  });

  it("replays moves made offline on a new order against the server's versions", async () => {
    server.online = false;
    const h = await open();
    await act(async () => {
      await h.result.current.checkout([line()], "Cash", "");
    });
    const local = h.result.current.orders[0];
    expect(local.id).toBeLessThan(0);
    await act(async () => {
      await h.result.current.move(local.id, "Preparing");
    });
    await act(async () => {
      await h.result.current.move(local.id, "Collected");
    });
    expect(h.result.current.orders[0]).toMatchObject({
      status: "Collected",
      unsynced: 3,
    });

    server.online = true;
    await act(async () => {
      await h.result.current.sync();
    });
    await waitFor(() => expect(h.result.current.unsynced).toBe(0));
    expect(
      calls("move_order").map((m) => [
        m.p_order_id,
        m.p_expected_version,
        m.p_status,
      ]),
    ).toEqual([
      [1, 1, "Preparing"],
      [1, 2, "Collected"],
    ]);
    expect(server.orders[0]).toMatchObject({ status: "Collected", version: 3 });
  });

  it("drops an offline change that lost to another device, and says so", async () => {
    rpc("create_event_order", {
      p_request_id: "r1",
      p_lines: [{ item_id: 100 }],
      p_payment: "UPI",
      p_note: "",
    });
    const h = await open();
    await waitFor(() => expect(h.result.current.orders).toHaveLength(1));
    server.online = false;
    await act(async () => {
      await h.result.current.refresh();
      await h.result.current.move(1, "Preparing");
      await h.result.current.cancel(
        h.result.current.orders[0],
        "Customer left",
      );
    });
    expect(h.result.current.orders[0].status).toBe("Cancelled");
    // Meanwhile the bar hands it over on another device.
    Object.assign(server.orders[0], { status: "Collected", version: 2 });

    server.online = true;
    await act(async () => {
      await h.result.current.sync();
    });
    await waitFor(() => expect(h.result.current.unsynced).toBe(0));
    expect(h.result.current.error).toContain("changed on another device");
    expect(h.result.current.error).toContain("2 changes");
    expect(calls("cancel_order")).toHaveLength(0); // never forced over it
    await waitFor(() =>
      expect(h.result.current.orders[0].status).toBe("Collected"),
    );
  });

  it("keeps an order the server refuses after the fact, for staff to re-enter", async () => {
    server.online = false;
    const h = await open();
    await act(async () => {
      await h.result.current.checkout([line(999)], "UPI", "");
    });
    server.online = true;
    await act(async () => {
      await h.result.current.sync();
    });
    await waitFor(() => expect(h.result.current.attention).toHaveLength(1));
    expect(h.result.current.attention[0]).toMatchObject({
      tag: "L1",
      failed: "Item unavailable",
    });
    expect(h.result.current.unsynced).toBe(0); // it doesn't block later orders
    expect(h.result.current.orders).toHaveLength(0); // and isn't counted as a sale
    await act(async () => {
      await h.result.current.dismiss(h.result.current.attention[0].id);
    });
    expect(h.result.current.attention).toHaveLength(0);
  });

  it("refused while online: nothing is saved and the basket stays for fixing", async () => {
    const h = await open();
    let saved: any;
    await act(async () => {
      saved = await h.result.current.checkout([line(999)], "UPI", "");
    });
    expect(saved).toBe(null);
    expect(h.result.current.error).toContain("Nothing was saved");
    expect(h.result.current.attention).toHaveLength(0);
    expect(await listOps()).toHaveLength(0);
  });

  it("never drops a queued change because the server couldn't be reached to check it", async () => {
    rpc("create_event_order", {
      p_request_id: "r1",
      p_lines: [{ item_id: 100 }],
      p_payment: "UPI",
      p_note: "",
    });
    server.online = false;
    // A change whose base version is only known from the server's data.
    await writeOps<Op>([
      {
        kind: "move",
        id: "22222222-2222-4222-8222-222222222222",
        user: USER,
        seq: 5,
        at: 5,
        target: { orderId: 1 },
        status: "Preparing",
      },
    ]);
    const h = await open();
    await act(async () => {
      await h.result.current.sync();
    });
    expect(await listOps()).toHaveLength(1);
    expect(h.result.current.error).toBe("");
    server.online = true;
    await act(async () => {
      await h.result.current.sync();
    });
    await waitFor(() =>
      expect(server.orders[0]).toMatchObject({
        status: "Preparing",
        version: 2,
      }),
    );
    expect(await listOps()).toHaveLength(0);
  });

  it("lets the login renew straight away when the connection comes back", async () => {
    // supabase-js otherwise waits up to a minute after a failed refresh: measured
    // up to ~55 s of not syncing after reconnecting from a long outage.
    const auth = mocks.auth as any;
    await open();
    auth.lastRefreshFailure = {
      refreshToken: "t",
      result: {},
      expiresAt: Date.now() + 60_000,
    };
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(auth.lastRefreshFailure).toBe(null);
    delete auth.lastRefreshFailure;
  });

  it("says why changes are waiting when the server keeps answering with an error, and keeps them", async () => {
    const h = await open();
    server.failWith = {
      code: "XX000",
      message: "Internal server error",
      status: 500,
    };
    let saved: any;
    await act(async () => {
      saved = await h.result.current.checkout([line()], "Cash", "");
    });
    expect(saved).toEqual({ tag: "L1" });
    expect(h.result.current.syncProblem).toBe("Internal server error");
    expect(h.result.current.synced).toBe(true); // the connection works: not "Offline"
    expect(await listOps()).toHaveLength(1);

    server.failWith = null;
    await act(async () => {
      await h.result.current.sync();
    });
    await waitFor(() => expect(h.result.current.unsynced).toBe(0));
    expect(h.result.current.syncProblem).toBe("");
    expect(server.orders).toHaveLength(1);
  });

  it("online orders are confirmed by the server straight away", async () => {
    const h = await open();
    let saved: any;
    await act(async () => {
      saved = await h.result.current.checkout([line()], "UPI", "");
    });
    expect(saved).toEqual({});
    await waitFor(() => expect(h.result.current.orders[0].no).toBe(1));
    expect(h.result.current.orders[0].unsynced).toBeFalsy();
    expect(h.result.current.orders[0].tag).toBeUndefined(); // no provisional ticket needed
  });
});

describe("opening offline", () => {
  it("shows the menu and orders last read from the server", async () => {
    rpc("create_event_order", {
      p_request_id: "r1",
      p_lines: [{ item_id: 100 }],
      p_payment: "UPI",
      p_note: "",
    });
    const online = await open();
    await waitFor(() => expect(online.result.current.synced).toBe(true));
    await new Promise((r) => setTimeout(r, 50)); // let the copy reach storage
    online.unmount();

    server.online = false;
    const h = await open();
    await waitFor(() => expect(h.result.current.menu).toHaveLength(1));
    expect(h.result.current.orders.map((o) => o.no)).toEqual([1]);
    expect(h.result.current.synced).toBe(false);
    expect(h.result.current.error).toBe(""); // being offline isn't an error
  });

  it("never reads or writes without a session (no silent anonymous requests)", async () => {
    mocks.auth.getSession.mockResolvedValue({
      data: { session: null },
      error: new AuthRetryableFetchError("Failed to fetch", 0),
    });
    const h = await open();
    let saved: any;
    await act(async () => {
      saved = await h.result.current.checkout([line()], "Cash", "");
    });
    expect(saved).toEqual({ tag: "L1" });
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("turns an uncertain checkout from the previous version into a queued order with the same ID", async () => {
    localStorage.setItem(
      `hop-pending-${USER}`,
      JSON.stringify({
        id: "11111111-1111-4111-8111-111111111111",
        lines: [line()],
        payment: "Cash",
        note: "",
      }),
    );
    const h = await open();
    await waitFor(() => expect(server.orders).toHaveLength(1));
    expect(server.orders[0].request_id).toBe(
      "11111111-1111-4111-8111-111111111111",
    );
    expect(localStorage.getItem(`hop-pending-${USER}`)).toBe(null);
    await waitFor(() => expect(h.result.current.unsynced).toBe(0));
  });
});

describe("outbox rules", () => {
  it("classifies failures", () => {
    expect(classify({ code: "" }, 0)).toBe("retry");
    expect(classify({ code: "" }, 503)).toBe("retry");
    expect(classify({ code: "40001" }, 500)).toBe("conflict");
    expect(classify({ code: "P0001" }, 400)).toBe("rejected");
    expect(classify({ code: "P0001" })).toBe("rejected");
    expect(classify({ code: "42501" }, 403)).toBe("auth");
    expect(classify({ code: "PGRST301" }, 401)).toBe("auth");
  });

  it("numbers provisional tickets per day without reusing one still waiting", () => {
    const waiting = [{ kind: "create", tag: "L7" }] as Op[];
    expect(nextTag([], undefined, "2026-11-29").tag).toBe("L1");
    expect(nextTag([], { day: "2026-11-29", n: 3 }, "2026-11-29").tag).toBe(
      "L4",
    );
    expect(nextTag([], { day: "2026-11-28", n: 3 }, "2026-11-29").tag).toBe(
      "L1",
    );
    expect(
      nextTag(waiting, { day: "2026-11-28", n: 3 }, "2026-11-29").tag,
    ).toBe("L8");
  });

  it("overlays queued changes on the server's orders", () => {
    const base: Order = {
      id: 5,
      no: 5,
      version: 2,
      lines: [],
      payment: "UPI",
      status: "Queued",
      created: 1,
      note: "",
      total: 0,
    };
    const ops = [
      {
        kind: "move",
        id: "m",
        user: USER,
        seq: 2,
        at: 2,
        target: { orderId: 5 },
        status: "Preparing",
        base: 2,
      },
      {
        kind: "create",
        id: "c",
        user: USER,
        seq: 3,
        at: 3,
        lines: [line()],
        payment: "Cash",
        note: "",
        tag: "L1",
      },
      {
        kind: "cancel",
        id: "x",
        user: USER,
        seq: 4,
        at: 4,
        target: { requestId: "c" },
        reason: "Test",
      },
    ] as Op[];
    const view = overlay([base], ops, { 5: "L9" });
    expect(view.map((o) => [o.id, o.status, o.tag, o.unsynced])).toEqual([
      [-3, "Cancelled", "L1", 2],
      [5, "Preparing", "L9", 1],
    ]);
    expect(view[0].total).toBe(249);
  });
});

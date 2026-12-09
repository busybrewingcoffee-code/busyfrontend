import { useEffect, useState, type FormEvent } from "react";
import { isAuthRetryableFetchError } from "@supabase/supabase-js";
import { supabase } from "../supabase";
import { listOps } from "../offline/idb";
import HopApp from "./HopApp";
import { Logo } from "./HopArt";
import { CURRENT } from "./events";
import { classify } from "./outbox";
import "./hop.css";

// The account last confirmed as active staff on this device. Lets the counter
// open without a connection; cleared on sign-out or when access is refused.
const APPROVED = "hop-approved";
const approved = () => {
  try {
    return localStorage.getItem(APPROVED);
  } catch {
    return null;
  }
};
const remember = (id: string | null) => {
  try {
    if (id) localStorage.setItem(APPROVED, id);
    else localStorage.removeItem(APPROVED);
  } catch {
    /* private mode: offline opening just isn't available */
  }
};

// Same access rules as /staff: signed-in Supabase user with an active staff membership.
// Offline, a device that already confirmed this user opens with that answer;
// the server still checks every change when it syncs.
export default function HopGate() {
  const [user, setUser] = useState<string | null>(null),
    [checking, setChecking] = useState(true),
    [allowed, setAllowed] = useState(false),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [waiting, setWaiting] = useState(0);
  useEffect(() => {
    document.title = `Busy Brewing · ${CURRENT.name}`;
    if (!supabase) {
      setChecking(false);
      return;
    }
    let generation = 0,
      alive = true,
      lastId: string | null | undefined = undefined;
    const openOffline = (id: string) => {
      if (id === lastId) return;
      lastId = id;
      generation++;
      setUser(id);
      setAllowed(true);
      setError("");
      setChecking(false);
    };
    const check = async (id: string | null) => {
      if (id === lastId) return;
      lastId = id;
      const n = ++generation;
      setUser(id);
      setAllowed(false);
      setChecking(true);
      if (id && navigator.onLine === false && approved() === id) {
        // Known offline and approved here before: open without waiting on the network.
        setAllowed(true);
        setError("");
      } else if (id) {
        const { data, error, status } = await supabase!
          .from("staff_members")
          .select("active")
          .eq("user_id", id)
          .maybeSingle();
        if (!alive || n !== generation) return;
        const unreachable = !!error && classify(error, status) === "retry";
        if (unreachable && approved() === id) {
          setAllowed(true);
          setError("");
        } else {
          const ok = !error && data?.active === true;
          if (ok) remember(id);
          else if (!error) remember(null);
          setAllowed(ok);
          setError(
            unreachable
              ? "No connection. This device needs to be online the first time you sign in."
              : error
                ? "Unable to check access. Please sign in again."
                : ok
                  ? ""
                  : "This account has not been approved for the workspace.",
          );
        }
      }
      if (alive && n === generation) setChecking(false);
    };
    // A bad connection can stall the token refresh for a while; don't keep a
    // previously approved device waiting on it.
    const slow = setTimeout(() => {
      const id = approved();
      if (alive && id && lastId === undefined) openOffline(id);
    }, 3000);
    supabase.auth.getSession().then(({ data, error }) => {
      clearTimeout(slow);
      if (!alive) return;
      if (data.session) return void check(data.session.user.id);
      // Signed in before, but the expired token can't be renewed while offline.
      const id = approved();
      if (error && isAuthRetryableFetchError(error) && id) return openOffline(id);
      if (error) {
        setError(error.message);
        setChecking(false);
      } else void check(null);
    });
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      setTimeout(() => {
        if (!alive) return;
        if (event === "SIGNED_OUT") {
          remember(null);
          void check(null);
        } else if (session) void check(session.user.id);
        // A null INITIAL_SESSION can just mean "offline with an expired
        // token"; getSession above tells the two apart.
      }, 0);
    });
    return () => {
      alive = false;
      generation++;
      clearTimeout(slow);
      data.subscription.unsubscribe();
    };
  }, []);
  useEffect(() => {
    if (checking || (user && allowed)) return;
    // Orders taken offline wait on the device for the account that took them.
    listOps<{ id: string; failed?: string }>()
      .then((ops) => setWaiting(ops.filter((o) => !o.failed).length))
      .catch(() => {});
  }, [checking, user, allowed]);
  async function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase || busy) return;
    setBusy(true);
    setError("");
    const form = new FormData(e.currentTarget);
    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: String(form.get("email")).trim(),
        password: String(form.get("password")),
      });
      if (error) setError("Could not sign in. Check your email and password.");
    } catch {
      setError("Connection unavailable. Please try again.");
    } finally {
      setBusy(false);
    }
  }
  if (checking)
    return (
      <div className="hop h-auth">
        <p role="status" className="h-auth-wait">
          <Logo className="h-logo" />
        </p>
      </div>
    );
  if (user && allowed) return <HopApp userId={user} />;
  return (
    <main className="hop h-auth">
      <section className="h-auth-card">
        <Logo full className="h-logo-full" />
        <p className="h-eyebrow">{CURRENT.name.toUpperCase()}</p>
        <h1>
          A little busy.
          <br />
          Welcome back.
        </h1>
        <p>Sign in to open the counter.</p>
        {!supabase ? (
          <p role="alert">Workspace connection is not configured yet.</p>
        ) : user ? (
          <button className="h-primary" onClick={() => supabase!.auth.signOut()}>
            Sign out
          </button>
        ) : (
          <form onSubmit={login}>
            <label>
              Email
              <input name="email" type="email" autoComplete="username" required autoFocus />
            </label>
            <label>
              Password
              <input name="password" type="password" autoComplete="current-password" required />
            </label>
            <button className="h-primary" disabled={busy}>
              {busy ? "Signing in…" : "Open the counter"}
            </button>
          </form>
        )}
        {error && (
          <p role="alert" className="h-auth-error">
            {error}
          </p>
        )}
        {waiting > 0 && (
          <p role="status" className="h-auth-waiting">
            {waiting === 1 ? "1 change" : `${waiting} changes`} saved on this device
            {waiting === 1 ? " hasn’t" : " haven’t"} reached the server yet. Sign in with the
            account that made {waiting === 1 ? "it" : "them"} to send{" "}
            {waiting === 1 ? "it" : "them"}.
          </p>
        )}
      </section>
    </main>
  );
}

// Boot page logic. See index.html.
(async function () {
  "use strict";
  const V = window.Vero;
  const $ = (id) => document.getElementById(id);

  /* A failed probe is retried quickly before the page calls itself offline.
     One slow cold start (Windows waking up, DNS or TLS taking longer than the
     shell's 2.5 s HEAD) used to put the saved snapshot up for 30 s and then
     sit on "Opening…" over it (Dec 4 2026). The retries ask the shell
     for a longer probe. */
  const QUICK_RETRY_MS = [1000, 2000, 4000];
  const RETRY_PROBE_TIMEOUT_MS = 5000;
  /* Offline: one probe every 30 s, and only while the page is visible. */
  const RETRY_MS = 30000;
  /* EVERY "Opening" has a watchdog. On an answer the shell navigates this
     window to the app, and this page is gone as soon as that navigation
     commits. Still here after OPEN_WAIT_MS means it did not: probe and
     navigate once more, then show the offline screen with its buttons. Never
     an "Opening" with no way out. */
  const OPEN_WAIT_MS = 10000;
  const OPEN_TRIES = 2;
  /* "Open Vero anyway" skips the probe and gets longer to commit (B-069). */
  const FORCE_WAIT_MS = 15000;

  let snap = null;
  let state = "connecting";
  /* The saved snapshot shows only once Vero can't be reached. On a normal
     launch it painted for a second and was then replaced by the real app,
     which read as an example screen swapping for the actual one
     (Nov 22 2026). Until then the page shows calm skeleton placeholders. */
  let showSnapshot = false;
  let failedOpen = false; // the last navigation never left this page
  let probing = false;
  let burst = true; // this round may use the quick retries
  let quick = 0; // quick retries used this round
  let opens = 0; // navigations tried this round
  let timer = null; // the next probe
  let watchdog = null; // the current "Opening" deadline

  function offlineText() {
    if (failedOpen) return "Vero didn't open. Check your connection, then try again.";
    if (snap && snap.any) return "Showing what was saved on this computer.";
    return "Vero will open as soon as it can connect.";
  }

  function setState(next) {
    state = next;
    $("island").dataset.state = next;
    const status = $("status");
    status.replaceChildren();
    if (next === "offline") {
      const b = document.createElement("strong");
      b.textContent = "Offline.";
      status.append(b, " ", offlineText());
    } else if (next === "opening") {
      status.append("Opening Vero…");
    } else {
      status.append(quick > 0 ? "Still connecting…" : "Connecting to Vero…");
    }
    $("actions").hidden = next !== "offline";
    render();
  }

  function render() {
    const saved = showSnapshot && snap && snap.any;
    const view = saved ? "snapshot" : state === "offline" ? "blank" : snap && snap.any ? "skeleton" : "skeleton-plain";
    for (const id of ["snapshot", "blank", "skeleton", "skeleton-plain"]) $(id).hidden = id !== view;
    if (!saved) {
      $("foot-text").textContent = "";
      return;
    }
    V.renderWatchlist($("watchlist"), snap.watchlist);
    const alerts = V.todaysAlerts(snap.alerts, 6);
    V.renderAlerts($("alerts"), alerts);
    $("alerts-empty").hidden = alerts.length > 0;
    const events = V.upcomingEvents(snap.events, 6);
    V.renderEvents($("events"), events);
    $("events-empty").hidden = events.length > 0;
    $("wl-asof").textContent = snap.asOf ? `Prices as of ${V.asOfLabel(snap.asOf)}` : "Saved";
    const at = snap.savedAt || snap.asOf;
    $("foot-text").textContent = at
      ? `Saved ${V.savedLabel(at)}. Not live yet.`
      : "Saved from your last session. Not live yet.";
  }

  function clearTimer() {
    clearTimeout(timer);
    timer = null;
  }

  function clearWatchdog() {
    clearTimeout(watchdog);
    watchdog = null;
  }

  /** Offline: the 30 s re-probe, only while visible (a hidden boot page, the
   *  window in the tray, costs nothing). */
  function schedule() {
    clearTimer();
    if (state === "offline" && document.visibilityState === "visible") {
      timer = setTimeout(() => probe("scheduled"), RETRY_MS);
    }
  }

  function goOffline() {
    clearWatchdog();
    showSnapshot = true;
    setState("offline");
    schedule();
  }

  /** The navigation (or "Open anyway") did not leave this page in time. */
  function openDidNotTake() {
    watchdog = null;
    if (state !== "opening") return;
    if (opens < OPEN_TRIES) {
      probe("watchdog");
      return;
    }
    failedOpen = true;
    goOffline();
  }

  /**
   * Ask the shell whether Vero answers; on an answer it navigates this window
   * to the app. `why`: "launch" | "retry" | "visible" | "deeplink" start a new
   * round with the quick retries; "scheduled" (the 30 s offline re-probe) is a
   * single try; "quick" and "watchdog" continue the current round.
   */
  async function probe(why) {
    if (probing) return;
    clearTimer();
    clearWatchdog();
    if (why !== "quick" && why !== "watchdog") {
      burst = why !== "scheduled";
      quick = 0;
      opens = 0;
    }
    failedOpen = false;
    probing = true;
    setState("connecting");
    let online = false;
    try {
      const args = why === "launch" ? undefined : { timeout_ms: RETRY_PROBE_TIMEOUT_MS };
      online = !!(await V.invoke("desktop_probe", args)).online;
    } catch (_) {
      online = false;
    }
    probing = false;
    if (online) {
      opens += 1;
      setState("opening");
      watchdog = setTimeout(openDidNotTake, OPEN_WAIT_MS);
      return;
    }
    if (burst && quick < QUICK_RETRY_MS.length) {
      timer = setTimeout(() => probe("quick"), QUICK_RETRY_MS[quick]);
      quick += 1;
      setState("connecting");
      return;
    }
    goOffline();
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      // Only the idle 30 s re-probe stops; a quick retry or a watchdog runs on.
      if (state === "offline") clearTimer();
      return;
    }
    if (state === "offline" && !timer && !probing) probe("visible");
  });
  $("retry").addEventListener("click", () => probe("retry"));
  $("force").addEventListener("click", () => {
    clearTimer();
    clearWatchdog();
    failedOpen = false;
    // No automatic second try: this path skips the probe on purpose.
    opens = OPEN_TRIES;
    setState("opening");
    watchdog = setTimeout(openDidNotTake, FORCE_WAIT_MS);
    V.invoke("desktop_probe", { force: true }).catch(() => {
      if (state !== "opening") return;
      failedOpen = true;
      goOffline();
    });
  });
  V.listen("vero://boot-retry", () => {
    if (state !== "opening") probe("deeplink");
  }).catch(() => {});

  try {
    snap = await V.loadSnapshot();
  } catch (_) {
    snap = null;
  }
  setState("connecting");
  // The window was created invisible; reporting the paint is what shows it.
  // Reported straight after the first view is in the DOM (layout forced) and
  // BEFORE probing: a hidden webview gets no frame callbacks and throttled
  // timers, so waiting for rAF here would only delay the first paint.
  void document.body.offsetHeight;
  try {
    await V.invoke("desktop_boot_painted", { cached: !!(snap && snap.any) });
  } catch (_) {
    /* the 2 s fallback in the shell shows the window anyway */
  }
  // The window is on screen now: let the content fade/scale in (boot.css).
  document.documentElement.classList.replace("opening", "opened");
  probe("launch");
})();

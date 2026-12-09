// Load-Bearing client. No framework: one state object, render functions,
// and fetch calls to /api (a single Netlify Function backed by Netlify Database).

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const STORE = "lb.board";
const state = {
  slug: null,
  data: null,
  selected: null,
  filter: "review",
  ledgerLimit: 24,
};

// ---------- api ----------

async function api(path, opts = {}) {
  const res = await fetch("/api" + path, {
    method: opts.method || "GET",
    headers: opts.body ? { "content-type": "application/json" } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch {}
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// ---------- helpers ----------

const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const initials = (name) => (name || "?").trim().charAt(0).toUpperCase();

function ago(iso) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return plural(Math.round(s / 60), "minute") + " ago";
  if (s < 86400) return plural(Math.round(s / 3600), "hour") + " ago";
  const d = Math.round(s / 86400);
  if (d === 1) return "yesterday";
  if (d < 45) return `${d} days ago`;
  const m = Math.round(d / 30);
  if (m < 12) return plural(m, "month") + " ago";
  return plural(Math.round(d / 365), "year") + " ago";
}
const fmtDate = (iso) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

let toastTimer;
function toast(msg, isErr = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.toggle("err", isErr);
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), isErr ? 6000 : 3800);
}

function busy(btn, on) {
  btn.toggleAttribute("disabled", on);
  btn.setAttribute("aria-busy", on ? "true" : "false");
}

// The same walk the database does in blast_radius(), used to draw the map
// instantly. The dry run asks the database for the authoritative answer.
function radiusOf(code) {
  const kids = new Map();
  for (const d of state.data.decisions) {
    for (const r of d.rests_on) {
      if (!kids.has(r)) kids.set(r, []);
      kids.get(r).push(d.code);
    }
  }
  const out = new Map();
  let frontier = [code];
  let depth = 0;
  while (frontier.length && depth < 12) {
    depth++;
    const next = [];
    for (const parent of frontier) {
      for (const k of kids.get(parent) || []) {
        if (out.has(k)) continue;
        out.set(k, { code: k, depth, parent });
        next.push(k);
      }
    }
    frontier = next;
  }
  return [...out.values()];
}

const decision = (code) => state.data.decisions.find((d) => d.code === code);
const assumption = (code) => state.data.assumptions.find((a) => a.code === code);

// ---------- routing ----------

function show(id) {
  for (const s of ["intro", "board", "missing"]) $("#" + s).hidden = s !== id;
  $("[data-board-only]").hidden = id !== "board";
}

async function openBoard(fresh = false) {
  const stored = localStorage.getItem(STORE);
  if (stored && !fresh) {
    location.assign("/b/" + stored);
    return;
  }
  const btns = $$("[data-open-board]");
  btns.forEach((b) => busy(b, true));
  try {
    const { slug } = await api("/boards", { method: "POST" });
    localStorage.setItem(STORE, slug);
    location.assign("/b/" + slug);
  } catch (e) {
    toast(e.message, true);
    btns.forEach((b) => busy(b, false));
  }
}

async function boot() {
  const m = location.pathname.match(/^\/b\/([a-z0-9-]{3,40})\/?$/);
  const stored = localStorage.getItem(STORE);
  if (!m) {
    show("intro");
    if (stored) {
      $("#open-board-label").textContent = "Open your board";
    }
    return;
  }
  state.slug = m[1];
  $("#open-board-label").textContent = "Start over";
  $("#open-board").dataset.fresh = "";
  show("board");
  try {
    await load();
    localStorage.setItem(STORE, state.slug);
  } catch (e) {
    if (e.status === 404) {
      if (stored === state.slug) localStorage.removeItem(STORE);
      show("missing");
      $("#missing-text").textContent = e.message + " You can start a fresh copy of the sample.";
    } else {
      toast(e.message, true);
    }
  }
}

async function load() {
  state.data = await api("/boards/" + state.slug);
  const codes = state.data.assumptions.map((a) => a.code);
  if (!codes.includes(state.selected)) {
    const note = latestNote();
    state.selected = note ? note.subject : codes[0];
  }
  render();
  $("#board").setAttribute("aria-busy", "false");
}

// ---------- render: today ----------

function latestNote() {
  const ev = state.data.events.find((e) => e.kind === "note");
  if (!ev) return null;
  const a = assumption(ev.subject);
  if (!a || a.status !== "holds") return null;
  return ev;
}

function renderToday() {
  const { morning, board, assumptions } = state.data;
  $("#board-name").textContent = board.name;
  $("#today-date").textContent = new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  document.title = `${board.name} · Load-Bearing`;

  const note = latestNote();
  const n = morning.in_review;
  $("#today-title").replaceChildren(
    ...(note
      ? ["A new number doesn't match ", h("em", {}, "what the board believes.")]
      : n
        ? [`${plural(n, "decision")} ${n === 1 ? "needs" : "need"} `, h("em", {}, "a second look.")]
        : ["Everything on this board ", h("em", {}, "still holds.")]),
  );
  const bits = [`${plural(morning.standing, "decision")} standing on ${plural(assumptions.length, "assumption")}.`];
  if (n) bits.push(`${plural(n, "decision")} went to review because something under ${n === 1 ? "it" : "them"} stopped holding.`);
  if (morning.overdue) bits.push(`${plural(morning.overdue, "assumption")} ${morning.overdue === 1 ? "is" : "are"} past ${morning.overdue === 1 ? "its" : "their"} recheck date.`);
  $("#today-lede").textContent = bits.join(" ");

  $("#t-review").textContent = morning.in_review;
  const lbl = (tile, one, many, n) => ($(`[data-tile="${tile}"] .tile-l`).textContent = n === 1 ? one : many);
  lbl("in_review", "decision waiting for review", "decisions waiting for review", morning.in_review);
  lbl("not_holding", "assumption not holding", "assumptions not holding", morning.not_holding);
  lbl("overdue", "assumption past its recheck date", "assumptions past their recheck date", morning.overdue);
  lbl("standing", "decision standing", "decisions standing", morning.standing);
  $("#t-not").textContent = morning.not_holding;
  $("#t-overdue").textContent = morning.overdue;
  $("#t-standing").textContent = morning.standing;
  $('[data-tile="in_review"]').toggleAttribute("data-hot", morning.in_review > 0);
  $('[data-tile="not_holding"]').toggleAttribute("data-bad", morning.not_holding > 0);
  $('[data-tile="overdue"]').toggleAttribute("data-hot", morning.overdue > 0);

  const c = $("#callout");
  c.hidden = !note;
  if (note) {
    const a = assumption(note.subject);
    $("#callout-avatar").textContent = initials(note.actor);
    $("#callout-actor").textContent = note.actor;
    $("#callout-code").textContent = note.subject;
    $("#callout-when").textContent = ago(note.at);
    $("#callout-text").textContent = note.detail.note;
    $("#callout-vs").textContent =
      `${a.code} says “${a.statement}” It's still marked as holding, and ${plural(a.total, "decision")} ${a.total === 1 ? "rests" : "rest"} on it.`;
    $("#callout-go").textContent = `Check ${a.code}`;
  }
}

// ---------- render: assumptions ----------

function renderAssumptions() {
  const list = $("#alist");
  const max = Math.max(1, ...state.data.assumptions.map((a) => a.total));
  list.replaceChildren(
    ...state.data.assumptions.map((a) =>
      h("li", {},
        h("button", {
          type: "button",
          class: "a-item",
          "aria-current": a.code === state.selected ? "true" : "false",
          onclick: () => select(a.code),
        },
          h("span", { class: "code" }, a.code),
          h("span", { class: "a-text" }, a.statement),
          h("span", { class: "a-meta" },
            h("span", { class: `status st-${a.status}` }, a.status),
            h("span", { class: "load", title: `${a.total} decisions rest on this` },
              h("span", { class: "load-bar" }, h("i", { style: `width:${(a.total / max) * 100}%` })),
              `${a.total} resting`),
            a.overdue ? h("span", { class: "overdue" }, "recheck overdue") : null,
          ),
        ),
      ),
    ),
  );
}

function select(code, scroll = false) {
  state.selected = code;
  renderAssumptions();
  renderRadius();
  if (scroll) $("#map").scrollIntoView({ block: "start" });
}

// ---------- render: the radius map ----------

function renderRadius() {
  const a = assumption(state.selected);
  if (!a) return;
  const hits = radiusOf(a.code);
  const direct = hits.filter((x) => x.depth === 1).length;

  $("#sel-meta").textContent = [
    a.code,
    a.owner && `owned by ${a.owner}`,
    `checked ${ago(a.checked_at)}`,
    a.overdue ? "recheck overdue" : `recheck every ${a.recheck_days} days`,
  ].filter(Boolean).join(" · ");
  $("#sel-statement").textContent = a.statement;
  $$(".seg-b").forEach((b) => b.setAttribute("aria-pressed", b.dataset.status === a.status ? "true" : "false"));
  $("#radius-sum").textContent = hits.length
    ? `${plural(hits.length, "decision")} ${hits.length === 1 ? "rests" : "rest"} on this: ${direct} directly` +
      (hits.length > direct ? `, ${hits.length - direct} through other decisions.` : ".")
    : "Nothing rests on this yet. Add a decision that depends on it and it will show up here.";

  drawGraph(a, hits);
}

const NODE_H = 66;

function drawGraph(a, hits) {
  const graph = $("#graph");
  const nodesEl = $("#graph-nodes");
  const svg = $("#graph-lines");
  const W = graph.clientWidth;
  const narrow = W < 560;
  const hubSize = narrow ? 104 : 132;

  const byDepth = new Map();
  for (const x of hits) {
    if (!byDepth.has(x.depth)) byDepth.set(x.depth, []);
    byDepth.get(x.depth).push(x);
  }
  const cols = Math.max(1, byDepth.size);
  const pos = new Map();
  let height;

  if (!narrow) {
    const gap = 44;
    const nodeW = Math.max(150, Math.min(214, (W - hubSize - gap * cols) / cols));
    const rowGap = 12;
    const tallest = Math.max(1, ...[...byDepth.values()].map((l) => l.length));
    height = Math.max(hubSize + 60, tallest * (NODE_H + rowGap) - rowGap + 20);
    pos.set(a.code, { x: 0, y: height / 2 - hubSize / 2, w: hubSize, h: hubSize });
    for (const [depth, list] of byDepth) {
      // keep children near their parent: sort by the parent's row
      list.sort((p, q) => (pos.get(p.parent)?.y ?? 0) - (pos.get(q.parent)?.y ?? 0) || p.code.localeCompare(q.code, "en", { numeric: true }));
      const colH = list.length * (NODE_H + rowGap) - rowGap;
      const x = hubSize + gap + (depth - 1) * (nodeW + gap);
      list.forEach((n, i) => pos.set(n.code, { x, y: height / 2 - colH / 2 + i * (NODE_H + rowGap), w: nodeW, h: NODE_H }));
    }
  } else {
    // Phones: hub on top, then the walk as an indented list.
    const order = [];
    const visit = (parent) => {
      hits.filter((x) => x.parent === parent)
        .sort((p, q) => p.code.localeCompare(q.code, "en", { numeric: true }))
        .forEach((x) => { order.push(x); visit(x.code); });
    };
    visit(a.code);
    pos.set(a.code, { x: W / 2 - hubSize / 2, y: 0, w: hubSize, h: hubSize });
    let y = hubSize + 28;
    for (const n of order) {
      const indent = 18 + (n.depth - 1) * 18;
      pos.set(n.code, { x: indent, y, w: W - indent, h: NODE_H });
      y += NODE_H + 10;
    }
    height = order.length ? y - 10 : hubSize + 20;
  }

  graph.style.height = height + "px";
  svg.setAttribute("viewBox", `0 0 ${W} ${height}`);

  const broken = a.status !== "holds";
  const paths = hits.map((x) => {
    const p = pos.get(x.parent), c = pos.get(x.code);
    const d = decision(x.code);
    let dpath;
    if (!narrow) {
      const x1 = p.x + p.w, y1 = p.y + p.h / 2, x2 = c.x, y2 = c.y + c.h / 2, mx = (x1 + x2) / 2;
      dpath = `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
    } else {
      const isHub = x.parent === a.code;
      const x1 = isHub ? 8 : p.x + 8, y1 = isHub ? p.y + p.h / 2 : p.y + p.h;
      const x2 = c.x, y2 = c.y + c.h / 2;
      dpath = isHub
        ? `M${p.x},${y1} H${x1 + 10} Q${x1},${y1} ${x1},${y1 + 10} V${y2 - 10} Q${x1},${y2} ${x1 + 10},${y2} H${x2}`
        : `M${x1},${y1} V${y2 - 8} Q${x1},${y2} ${x1 + 8},${y2} H${x2}`;
    }
    const cls = broken && d.state === "review" ? "hit" : "lit";
    return `<path class="${cls}" d="${dpath}"/>`;
  });
  // Only numbers and fixed class names go into this markup, never user text.
  svg.innerHTML = paths.join("");

  const hub = h("div", { class: `hub st-${a.status}`, style: place(pos.get(a.code)) },
    h("div", {}, h("span", { class: "hub-n" }, a.code), h("small", {}, a.status)));
  const nodes = hits.map((x) => {
    const d = decision(x.code);
    return h("button", {
      type: "button",
      class: `node${broken && d.state === "review" ? " hit" : ""}`,
      style: place(pos.get(x.code)),
      title: d.title,
      onclick: () => focusDecision(d.code),
    },
      h("span", { class: `dot s-${d.state}` }),
      h("span", {}, h("span", { class: "node-code" }, `${d.code} · ${d.state}`), h("span", { class: "node-title" }, d.title)),
    );
  });
  nodesEl.replaceChildren(hub, ...nodes);
  graph.setAttribute("aria-label", hits.length
    ? `${a.code} holds up ${hits.map((x) => x.code).join(", ")}`
    : `${a.code} holds up nothing yet`);
}

const place = (p) => `transform:translate(${p.x}px,${p.y}px);width:${p.w}px;${p.h ? `height:${p.h}px;` : ""}`;

// ---------- render: decisions ----------

function reviewReason(code) {
  const ev = state.data.events.find((e) => e.kind === "decision.review" && e.subject === code);
  return ev ? ev.detail : null;
}

function renderDecisions() {
  const all = state.data.decisions;
  const review = all.filter((d) => d.state === "review");
  $("#n-review").textContent = review.length;
  $("#n-all").textContent = all.length;
  $$(".tab").forEach((t) => t.setAttribute("aria-selected", t.dataset.filter === state.filter ? "true" : "false"));
  const list = state.filter === "review" ? review : [...all].sort((p, q) => order(p) - order(q));
  $("#d-empty").hidden = list.length > 0;

  $("#dlist").replaceChildren(...list.map((d) => {
    const why = d.state === "review" ? reviewReason(d.code) : null;
    return h("li", { class: `d-card${d.state === "review" ? " is-review" : ""}`, id: "d-" + d.code },
      h("div", { class: "d-top" },
        h("span", { class: "code" }, d.code),
        h("span", { class: "d-state" }, h("span", { class: `dot s-${d.state}` }), d.state === "review" ? "in review" : d.state),
      ),
      h("p", { class: "d-title" }, d.title),
      d.rationale ? h("p", { class: "d-why" }, d.rationale) : null,
      why ? h("p", { class: "d-because" }, `Flagged because ${why.because} stopped holding: ${why.path.join(" → ")}`) : null,
      d.revised_note && d.state !== "review"
        ? h("p", { class: `d-note${d.state === "revised" ? " revised" : ""}` }, (d.state === "revised" ? "Revised: " : "Reaffirmed: ") + d.revised_note)
        : null,
      h("div", { class: "d-rests" }, "Rests on",
        ...d.rests_on.map((r) => {
          const a = assumption(r);
          const up = decision(r);
          const cls = a ? (a.status === "broken" ? " bad" : a.status === "shaky" ? " warn" : "") : up && up.state === "review" ? " warn" : "";
          return h("button", {
            type: "button",
            class: "code" + cls,
            title: a ? a.statement : up ? up.title : "",
            onclick: () => (a ? select(r, true) : focusDecision(r)),
          }, r);
        }),
      ),
      d.state === "review"
        ? h("div", { class: "d-actions" },
            h("button", { type: "button", class: "btn btn-sm btn-primary", onclick: () => openResolve(d, "reaffirm") }, "It still stands"),
            h("button", { type: "button", class: "btn btn-sm", onclick: () => openResolve(d, "revise") }, "Revise it"))
        : null,
    );
  }));
}
const order = (d) => ({ review: 0, standing: 1, reaffirmed: 2, revised: 3 })[d.state] * 1000 + Number(d.code.slice(2));

function focusDecision(code) {
  const d = decision(code);
  if (state.filter === "review" && d.state !== "review") {
    state.filter = "all";
    renderDecisions();
  }
  const el = $("#d-" + code);
  if (!el) return;
  el.scrollIntoView({ block: "center" });
  el.classList.remove("flash");
  void el.offsetWidth;
  el.classList.add("flash");
}

// ---------- render: ledger ----------

function ledgerGroups() {
  const out = [];
  for (const e of state.data.events) {
    const last = out[out.length - 1];
    if (e.kind === "decision.review" && last && last.kind === "decision.review" &&
        last.because === e.detail.because && Math.abs(new Date(last.at) - new Date(e.at)) < 5000) {
      last.codes.push(e.subject);
      continue;
    }
    out.push(e.kind === "decision.review" ? { ...e, because: e.detail.because, codes: [e.subject] } : e);
  }
  return out;
}

function eventLine(e) {
  const who = e.actor || "Someone";
  const [type, what] = e.kind.split(".");
  if (e.kind === "decision.review") {
    return {
      cls: "ev-review",
      head: [`${plural(e.codes.length, "decision")} went to review because `, h("span", { class: "code" }, e.because), " stopped holding"],
      detail: e.codes.sort((p, q) => p.localeCompare(q, "en", { numeric: true })).join(", "),
    };
  }
  if (e.kind === "decision.made") return { cls: "ev-made", head: [h("span", { class: "code" }, e.subject), ` ${who} decided`], detail: e.detail.title };
  if (e.kind === "decision.reaffirmed") return { cls: "ev-reaffirmed", head: [h("span", { class: "code" }, e.subject), ` ${who} reaffirmed it`], detail: e.detail.note };
  if (e.kind === "decision.revised") return { cls: "ev-review", head: [h("span", { class: "code" }, e.subject), ` ${who} revised it`], detail: e.detail.note };
  if (e.kind === "assumption.added") return { cls: "ev-added", head: [h("span", { class: "code" }, e.subject), ` ${who} added an assumption`], detail: e.detail.statement };
  if (e.kind === "note") return { cls: "ev-made", head: [h("span", { class: "code" }, e.subject), ` ${who} left a note`], detail: e.detail.note };
  if (type === "assumption") {
    const same = e.detail.from === e.detail.to;
    return {
      cls: "ev-" + what,
      head: [h("span", { class: "code" }, e.subject), same ? ` ${who} checked it: still ${what}` : ` ${who} marked it ${what}`],
      detail: e.detail.note,
    };
  }
  return { cls: "", head: [h("span", { class: "code" }, e.subject), " " + e.kind], detail: "" };
}

function renderLedger() {
  const groups = ledgerGroups();
  const shown = groups.slice(0, state.ledgerLimit);
  const items = shown.map((e) => {
    const l = eventLine(e);
    return h("li", { class: `e-item ${l.cls}` },
      h("div", { class: "e-head" }, ...l.head),
      l.detail ? h("p", { class: "e-detail" }, l.detail) : null,
      h("time", { class: "e-when", datetime: e.at, title: new Date(e.at).toLocaleString("en-GB") }, `${ago(e.at)} · ${fmtDate(e.at)}`),
    );
  });
  const more = groups.length > shown.length
    ? h("li", { class: "e-more" }, h("button", { type: "button", class: "btn btn-sm btn-ghost", onclick: () => { state.ledgerLimit += 40; renderLedger(); } }, `Show ${Math.min(40, groups.length - shown.length)} older`))
    : null;
  $("#elist").replaceChildren(...items, more || "");
}

function render() {
  renderToday();
  renderAssumptions();
  renderRadius();
  renderDecisions();
  renderLedger();
}

// ---------- dialogs ----------

let pendingStatus = null;

async function openStatus(status) {
  const a = assumption(state.selected);
  if (!a || a.status === status) return;
  pendingStatus = status;
  const dlg = $("#dlg-status");
  $("#ds-sub").textContent = `${a.code} · now ${a.status}`;
  $("#ds-title").textContent = `Mark “${a.statement}” as ${status}?`;
  $("#ds-hits").replaceChildren();
  $("#ds-dry-text").textContent = "Asking the database what rests on this…";
  const note = latestNote();
  $("#ds-note").value = note && note.subject === a.code ? note.detail.note : "";
  $("#ds-actor").value = localStorage.getItem("lb.name") || "";
  const commit = $("#ds-commit");
  commit.textContent = status === "holds" ? "Mark as holding" : `Mark ${status}`;
  commit.classList.toggle("danger", status === "broken");
  busy(commit, true);
  dlg.showModal();
  dlg.scrollTop = 0;

  try {
    const r = await api(`/boards/${state.slug}/assumptions/${a.code}/status`, {
      method: "POST",
      body: { status, dry_run: true },
    });
    if (pendingStatus !== status) return;
    const n = r.affected.length;
    if (status === "holds") {
      $("#ds-dry-text").textContent = "Marking it as holding doesn't move any decision. Anything already in review stays there until someone reaffirms or revises it.";
    } else if (!n) {
      $("#ds-dry-text").textContent = "Nothing that's still standing rests on this. Only the assumption changes.";
    } else {
      $("#ds-dry-text").replaceChildren(h("strong", {}, plural(n, "decision")), ` would go back to review. Nothing has changed yet.`);
      commit.textContent = `Mark ${status} and flag ${plural(n, "decision")}`;
    }
    $("#ds-hits").replaceChildren(...r.affected.map((x) => {
      const d = decision(x.decision_code);
      return h("li", {},
        h("span", {}, h("strong", {}, x.decision_code), " ", d ? d.title : ""),
        h("span", { class: "hit-path" }, ...x.path.flatMap((p, i) => (i ? [" → ", h("span", { class: "code" }, p)] : [h("span", { class: "code" }, p)]))),
      );
    }));
    busy(commit, false);
  } catch (e) {
    $("#ds-dry-text").textContent = e.message;
  }
}

async function commitStatus() {
  const a = assumption(state.selected);
  const status = pendingStatus;
  const actor = $("#ds-actor").value.trim();
  if (actor) localStorage.setItem("lb.name", actor);
  try {
    const r = await api(`/boards/${state.slug}/assumptions/${a.code}/status`, {
      method: "POST",
      body: { status, actor, note: $("#ds-note").value.trim() },
    });
    await load();
    const n = r.affected.length;
    toast(n ? `${a.code} marked ${status}. ${plural(n, "decision")} went to review.` : `${a.code} marked ${status}.`);
    if (n) { state.filter = "review"; renderDecisions(); }
  } catch (e) {
    toast(e.message, true);
  }
}

let pendingResolve = null;
function openResolve(d, action) {
  pendingResolve = { code: d.code, action };
  const why = reviewReason(d.code);
  $("#dr-sub").textContent = `${d.code} · in review`;
  $("#dr-title").textContent = d.title;
  $("#dr-why").textContent = why
    ? `It went to review because ${why.because} stopped holding (${why.path.join(" → ")}).`
    : "It went to review because something under it stopped holding.";
  $("#dr-note-label").textContent = action === "reaffirm" ? "Why does it still stand?" : "What changes?";
  $("#dr-note").value = "";
  $("#dr-actor").value = localStorage.getItem("lb.name") || "";
  $("#dr-commit").textContent = action === "reaffirm" ? "Reaffirm" : "Save revision";
  const dlg = $("#dlg-resolve");
  dlg.showModal();
  dlg.scrollTop = 0;
}

async function commitResolve() {
  const { code, action } = pendingResolve;
  const actor = $("#dr-actor").value.trim();
  if (actor) localStorage.setItem("lb.name", actor);
  try {
    await api(`/boards/${state.slug}/decisions/${code}/resolve`, {
      method: "POST",
      body: { action, note: $("#dr-note").value.trim(), actor },
    });
    await load();
    toast(action === "reaffirm" ? `${code} reaffirmed.` : `${code} revised.`);
  } catch (e) {
    toast(e.message, true);
  }
}

function openAddDecision() {
  const { assumptions, decisions } = state.data;
  const pick = (code, text) => h("label", { class: "pick" },
    h("input", { type: "checkbox", value: code, ...(code === state.selected ? { checked: true } : {}) }),
    h("span", { class: "code" }, code), h("span", {}, text));
  $("#dd-picks").replaceChildren(
    h("p", { class: "pick-group" }, "Assumptions"),
    ...assumptions.map((a) => pick(a.code, a.statement)),
    h("p", { class: "pick-group" }, "Other decisions"),
    ...decisions.map((d) => pick(d.code, d.title)),
  );
  $("#dd-err").textContent = "";
  $("#dd-owner").value = localStorage.getItem("lb.name") || "";
  $("#dlg-add-d").showModal();
  $("#dlg-add-d").scrollTop = 0;
}

// ---------- wiring ----------

function wire() {
  $$("[data-open-board]").forEach((b) => b.addEventListener("click", () => openBoard(b.hasAttribute("data-fresh"))));
  $$(".seg-b").forEach((b) => b.addEventListener("click", () => openStatus(b.dataset.status)));
  $$(".tab").forEach((t) => t.addEventListener("click", () => { state.filter = t.dataset.filter; renderDecisions(); }));
  $("#callout-go").addEventListener("click", () => {
    const note = latestNote();
    if (note) select(note.subject, true);
  });
  $("#add-assumption").addEventListener("click", () => {
    $("#da-form").reset();
    $("#da-owner").value = localStorage.getItem("lb.name") || "";
    $("#dlg-add-a").showModal();
  });
  $("#add-decision").addEventListener("click", openAddDecision);

  $("#dlg-status").addEventListener("close", () => {
    const ok = $("#dlg-status").returnValue === "commit";
    $("#dlg-status").returnValue = "";
    if (ok) commitStatus();
    else pendingStatus = null;
  });
  $("#dlg-resolve").addEventListener("close", () => {
    if ($("#dlg-resolve").returnValue === "commit") commitResolve();
    $("#dlg-resolve").returnValue = "";
  });
  $("#dlg-add-a").addEventListener("close", async () => {
    const dlg = $("#dlg-add-a");
    if (dlg.returnValue !== "commit") return;
    dlg.returnValue = "";
    try {
      const owner = $("#da-owner").value.trim();
      if (owner) localStorage.setItem("lb.name", owner);
      const r = await api(`/boards/${state.slug}/assumptions`, {
        method: "POST",
        body: { statement: $("#da-statement").value, owner, recheck_days: Number($("#da-days").value) },
      });
      state.selected = r.code;
      await load();
      toast(`${r.code} added. Now say which decisions rest on it.`);
    } catch (e) { toast(e.message, true); }
  });
  $("#dd-form").addEventListener("submit", (ev) => {
    if (ev.submitter?.value !== "commit") return;
    if (!$$("#dd-picks input:checked").length) {
      ev.preventDefault();
      $("#dd-err").textContent = "Pick at least one thing this decision rests on.";
    }
  });
  $("#dlg-add-d").addEventListener("close", async () => {
    const dlg = $("#dlg-add-d");
    if (dlg.returnValue !== "commit") return;
    dlg.returnValue = "";
    try {
      const owner = $("#dd-owner").value.trim();
      if (owner) localStorage.setItem("lb.name", owner);
      const r = await api(`/boards/${state.slug}/decisions`, {
        method: "POST",
        body: {
          title: $("#dd-title-in").value,
          rationale: $("#dd-why").value,
          owner,
          rests_on: $$("#dd-picks input:checked").map((i) => i.value),
        },
      });
      $("#dd-form").reset();
      await load();
      state.filter = "all";
      renderDecisions();
      focusDecision(r.code);
      toast(`${r.code} added.`);
    } catch (e) { toast(e.message, true); }
  });

  let w = 0, raf = 0;
  new ResizeObserver(([entry]) => {
    const nw = Math.round(entry.contentRect.width);
    if (nw !== w && state.data) {
      w = nw;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => renderRadius());
    }
  }).observe($("#graph"));
}

wire();
boot();

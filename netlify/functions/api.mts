// All of Load-Bearing's server code: one function, a small router, and SQL.
import type { Config, Context } from "@netlify/functions";
import { getDatabase } from "@netlify/database";
import { randomBytes } from "node:crypto";

const db = getDatabase();

type Json = Record<string, unknown>;

// db.pool is either pg.Pool or Neon's Pool depending on runtime; both clients
// share this shape.
type Client = {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }>;
  release: () => void;
};
const connect = async () => (await db.pool.connect()) as unknown as Client;

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const STATUSES = new Set(["holds", "shaky", "broken"]);

function text(v: unknown, field: string, max: number, required = true): string {
  const s = typeof v === "string" ? v.trim() : "";
  if (required && !s) throw new HttpError(400, `${field} is required`);
  if (s.length > max) throw new HttpError(400, `${field} is longer than ${max} characters`);
  return s;
}

async function body(req: Request): Promise<Json> {
  try {
    const b = await req.json();
    return b && typeof b === "object" ? (b as Json) : {};
  } catch {
    return {};
  }
}

async function boardId(slug: string): Promise<number> {
  const rows = await db.sql<{ id: number }>`
    UPDATE boards SET last_seen_at = NOW()
    WHERE slug = ${slug} AND is_template = FALSE
    RETURNING id`;
  if (!rows.length) throw new HttpError(404, "No board at this address. It may have been cleared after 45 quiet days.");
  return Number(rows[0].id);
}

// Boards are anonymous, so every write route checks the board still has room.
// The sample board starts at 10 assumptions, 16 decisions and a few dozen events.
const LIMITS = { assumptions: 80, decisions: 160, eventsPerHour: 300, events: 4000 };

async function writableBoard(slug: string): Promise<number> {
  const id = await boardId(slug);
  const [c] = await db.sql<{ a: number; d: number; eh: number; e: number }>`
    SELECT (SELECT COUNT(*)::int FROM assumptions WHERE board_id = ${id}) AS a,
           (SELECT COUNT(*)::int FROM decisions WHERE board_id = ${id}) AS d,
           (SELECT COUNT(*)::int FROM events WHERE board_id = ${id} AND at > NOW() - INTERVAL '1 hour') AS eh,
           (SELECT COUNT(*)::int FROM events WHERE board_id = ${id}) AS e`;
  if (c.e >= LIMITS.events) throw new HttpError(429, "This board's ledger is full. Start a fresh board to keep going.");
  if (c.eh >= LIMITS.eventsPerHour) throw new HttpError(429, "That's a lot of changes for one hour. Try again in a little while.");
  return id;
}

async function roomFor(id: number, kind: "assumptions" | "decisions"): Promise<void> {
  const [{ n }] =
    kind === "assumptions"
      ? await db.sql<{ n: number }>`SELECT COUNT(*)::int AS n FROM assumptions WHERE board_id = ${id}`
      : await db.sql<{ n: number }>`SELECT COUNT(*)::int AS n FROM decisions WHERE board_id = ${id}`;
  if (n >= LIMITS[kind]) throw new HttpError(429, `This board holds up to ${LIMITS[kind]} ${kind}.`);
}

// ---------- boards ----------

async function createBoard(): Promise<Response> {
  const [{ recent }] = await db.sql<{ recent: number }>`
    SELECT COUNT(*)::int AS recent FROM boards WHERE created_at > NOW() - INTERVAL '1 hour'`;
  if (recent > 400) throw new HttpError(429, "Lots of new boards this hour. Try again in a few minutes.");

  // Quiet boards are cleared so the database stays small.
  await db.sql`DELETE FROM boards WHERE is_template = FALSE AND last_seen_at < NOW() - INTERVAL '45 days'`;

  const slug = "tw-" + randomBytes(5).toString("base64url").toLowerCase().replace(/[^a-z0-9]/g, "x");
  await db.sql`SELECT clone_board('sample', ${slug}, 'Tidewater')`;
  return json({ slug }, 201);
}

async function readBoard(slug: string): Promise<Response> {
  const id = await boardId(slug);
  const [board] = await db.sql<Json>`SELECT slug, name, created_at FROM boards WHERE id = ${id}`;

  const assumptions = await db.sql<Json>`
    SELECT a.code, a.statement, a.owner, a.status, a.recheck_days, a.checked_at,
           a.checked_at + make_interval(days => a.recheck_days) AS due_at,
           (a.checked_at + make_interval(days => a.recheck_days)) < NOW() AS overdue,
           l.direct, l.total
    FROM assumptions a
    JOIN assumption_load(${id}) l ON l.assumption_id = a.id
    ORDER BY l.total DESC, a.id`;

  const decisions = await db.sql<Json>`
    SELECT d.code, d.title, d.rationale, d.owner, d.decided_on, d.state, d.revised_note,
           COALESCE(ARRAY_AGG(COALESCE(a.code, u.code) ORDER BY COALESCE(a.code, u.code))
                    FILTER (WHERE s.id IS NOT NULL), '{}') AS rests_on
    FROM decisions d
    LEFT JOIN supports s ON s.decision_id = d.id
    LEFT JOIN assumptions a ON a.id = s.assumption_id
    LEFT JOIN decisions u ON u.id = s.upstream_decision_id
    WHERE d.board_id = ${id}
    GROUP BY d.id
    ORDER BY d.id`;

  const events = await db.sql<Json>`
    SELECT at, kind, subject, actor, detail FROM events
    WHERE board_id = ${id} ORDER BY at DESC, id DESC LIMIT 80`;

  // The morning view: what to look at today, computed in one query.
  const [morning] = await db.sql<Json>`
    SELECT
      (SELECT COUNT(*)::int FROM decisions WHERE board_id = ${id} AND state = 'review') AS in_review,
      (SELECT COUNT(*)::int FROM assumptions
         WHERE board_id = ${id} AND checked_at + make_interval(days => recheck_days) < NOW()) AS overdue,
      (SELECT COUNT(*)::int FROM assumptions WHERE board_id = ${id} AND status <> 'holds') AS not_holding,
      (SELECT COUNT(*)::int FROM events WHERE board_id = ${id} AND at > NOW() - INTERVAL '24 hours') AS last_day,
      (SELECT COUNT(*)::int FROM decisions WHERE board_id = ${id} AND state IN ('standing', 'reaffirmed')) AS standing`;

  return json({ board, assumptions, decisions, events, morning });
}

// ---------- assumptions ----------

async function setStatus(slug: string, code: string, req: Request): Promise<Response> {
  const id = await writableBoard(slug);
  const b = await body(req);
  const status = String(b.status ?? "");
  if (!STATUSES.has(status)) throw new HttpError(400, "status must be holds, shaky or broken");
  const actor = text(b.actor, "actor", 40, false) || "Someone";
  const note = text(b.note, "note", 400, false);
  const dryRun = b.dry_run === true;

  const client = await connect();
  try {
    await client.query("BEGIN");
    const r = await client.query(
      "SELECT decision_code, depth, path, previous_state FROM set_assumption_status($1, $2, $3, $4, $5)",
      [id, code, status, actor, note],
    );
    // A dry run is the real thing inside a transaction that never commits.
    await client.query(dryRun ? "ROLLBACK" : "COMMIT");
    return json({ dry_run: dryRun, status, affected: r.rows });
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    if ((e as { code?: string }).code === "P0002") throw new HttpError(404, `No assumption ${code} on this board`);
    throw e;
  } finally {
    client.release();
  }
}

async function addAssumption(slug: string, req: Request): Promise<Response> {
  const id = await writableBoard(slug);
  await roomFor(id, "assumptions");
  const b = await body(req);
  const statement = text(b.statement, "statement", 200);
  const owner = text(b.owner, "owner", 40, false);
  const days = Math.min(365, Math.max(1, Number(b.recheck_days) || 30));
  const [row] = await db.sql<Json>`
    WITH next AS (
      SELECT 'A-' || (COALESCE(MAX(SUBSTRING(code FROM 3)::int), 0) + 1) AS code
      FROM assumptions WHERE board_id = ${id}
    ), ins AS (
      INSERT INTO assumptions (board_id, code, statement, owner, recheck_days)
      SELECT ${id}, next.code, ${statement}, ${owner}, ${days} FROM next
      RETURNING code, statement
    )
    INSERT INTO events (board_id, kind, subject, actor, detail)
    SELECT ${id}, 'assumption.added', ins.code, ${owner}, jsonb_build_object('statement', ins.statement) FROM ins
    RETURNING subject AS code`;
  return json(row, 201);
}

// ---------- decisions ----------

async function addDecision(slug: string, req: Request): Promise<Response> {
  const id = await writableBoard(slug);
  await roomFor(id, "decisions");
  const b = await body(req);
  const title = text(b.title, "title", 160);
  const rationale = text(b.rationale, "rationale", 600, false);
  const owner = text(b.owner, "owner", 40, false);
  const restsOn = Array.isArray(b.rests_on) ? b.rests_on.map(String).slice(0, 12) : [];
  if (!restsOn.length) throw new HttpError(400, "A decision needs at least one thing it rests on");

  const client = await connect();
  try {
    await client.query("BEGIN");
    const { rows: [d] } = await client.query(
      `INSERT INTO decisions (board_id, code, title, rationale, owner)
       SELECT $1, 'D-' || (COALESCE(MAX(SUBSTRING(code FROM 3)::int), 0) + 1), $2, $3, $4
       FROM decisions WHERE board_id = $1
       RETURNING id, code`,
      [id, title, rationale, owner],
    );
    const { rowCount: a } = await client.query(
      `INSERT INTO supports (board_id, decision_id, assumption_id)
       SELECT $1, $2, id FROM assumptions WHERE board_id = $1 AND code = ANY($3::text[])`,
      [id, d.id, restsOn],
    );
    const { rowCount: u } = await client.query(
      `INSERT INTO supports (board_id, decision_id, upstream_decision_id)
       SELECT $1, $2, id FROM decisions WHERE board_id = $1 AND code = ANY($3::text[]) AND id <> $2`,
      [id, d.id, restsOn],
    );
    if ((a ?? 0) + (u ?? 0) === 0) throw new HttpError(400, "None of those codes exist on this board");
    await client.query(
      `INSERT INTO events (board_id, kind, subject, actor, detail)
       VALUES ($1, 'decision.made', $2, $3, jsonb_build_object('title', $4::text, 'rests_on', $5::text[]))`,
      [id, d.code, owner, title, restsOn],
    );
    await client.query("COMMIT");
    return json({ code: d.code }, 201);
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

async function resolveDecision(slug: string, code: string, req: Request): Promise<Response> {
  const id = await writableBoard(slug);
  const b = await body(req);
  const action = String(b.action ?? "");
  if (action !== "reaffirm" && action !== "revise") throw new HttpError(400, "action must be reaffirm or revise");
  const note = text(b.note, "note", 400);
  const actor = text(b.actor, "actor", 40, false) || "Someone";
  const state = action === "reaffirm" ? "reaffirmed" : "revised";
  const rows = await db.sql<Json>`
    WITH upd AS (
      UPDATE decisions SET state = ${state}, revised_note = ${note}
      WHERE board_id = ${id} AND code = ${code} AND state = 'review'
      RETURNING code
    )
    INSERT INTO events (board_id, kind, subject, actor, detail)
    SELECT ${id}, ${"decision." + state}, upd.code, ${actor}, jsonb_build_object('note', ${note}::text) FROM upd
    RETURNING subject`;
  if (!rows.length) throw new HttpError(409, `${code} is not waiting for review`);
  return json({ code, state });
}

// ---------- router ----------

export default async (req: Request, _ctx: Context) => {
  const url = new URL(req.url);
  // `netlify dev` retries a 404 with .html / index.html appended; strip those
  // so the retry reaches the same handler and keeps the real error message.
  const clean = url.pathname.replace(/(\/index)?\.html?$/, "");
  const parts = clean.replace(/^\/api\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  const m = req.method;
  try {
    if (parts[0] !== "boards") throw new HttpError(404, "Not found");
    if (parts.length === 1 && m === "POST") return await createBoard();
    const slug = parts[1];
    if (!slug || !/^[a-z0-9-]{3,40}$/.test(slug)) throw new HttpError(404, "Not found");
    if (parts.length === 2 && m === "GET") return await readBoard(slug);
    if (parts[2] === "assumptions") {
      if (parts.length === 3 && m === "POST") return await addAssumption(slug, req);
      if (parts.length === 5 && parts[4] === "status" && m === "POST") return await setStatus(slug, parts[3], req);
    }
    if (parts[2] === "decisions") {
      if (parts.length === 3 && m === "POST") return await addDecision(slug, req);
      if (parts.length === 5 && parts[4] === "resolve" && m === "POST") return await resolveDecision(slug, parts[3], req);
    }
    throw new HttpError(404, "Not found");
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: "Something went wrong on our side." }, 500);
  }
};

export const config: Config = { path: ["/api/*"] };

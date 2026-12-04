import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { freshDatabase } from "./helpers.mjs";

let db;
before(async () => { ({ db } = await freshDatabase()); });
after(async () => { await db.stop(); });

const q = async (sql, params) => (await db.query(sql, params)).rows;

test("sample board is seeded", async () => {
  const [b] = await q("SELECT id, is_template FROM boards WHERE slug = 'sample'");
  assert.equal(b.is_template, true);
  const [{ n }] = await q("SELECT COUNT(*)::int AS n FROM decisions WHERE board_id = $1", [b.id]);
  assert.equal(n, 16);
});

test("clone gives a separate board with the same shape", async () => {
  const [{ id }] = await q("SELECT clone_board('sample', 'judge-one', 'Tidewater') AS id");
  const [{ n }] = await q("SELECT COUNT(*)::int AS n FROM supports WHERE board_id = $1", [id]);
  const [{ m }] = await q("SELECT COUNT(*)::int AS m FROM supports WHERE board_id = (SELECT id FROM boards WHERE slug='sample')");
  assert.equal(n, m);
  // supports on the clone point at the clone's own rows only
  const [{ leaks }] = await q(`
    SELECT COUNT(*)::int AS leaks FROM supports s
    JOIN decisions d ON d.id = s.decision_id
    LEFT JOIN assumptions a ON a.id = s.assumption_id
    LEFT JOIN decisions u ON u.id = s.upstream_decision_id
    WHERE s.board_id = $1 AND (d.board_id <> $1 OR a.board_id <> $1 OR u.board_id <> $1)`, [id]);
  assert.equal(leaks, 0);
  // the latest event lands close to now
  const [{ age }] = await q("SELECT EXTRACT(EPOCH FROM NOW() - MAX(at))::int AS age FROM events WHERE board_id = $1", [id]);
  assert.ok(age < 60, `latest event is ${age}s old`);
});

test("blast radius walks through decisions", async () => {
  const [{ id }] = await q("SELECT clone_board('sample', 'judge-two', 'Tidewater') AS id");
  const rows = await q(`
    SELECT d.code, b.depth, b.path FROM blast_radius((SELECT id FROM assumptions WHERE board_id=$1 AND code='A-7')) b
    JOIN decisions d ON d.id = b.decision_id ORDER BY b.depth, d.code`, [id]);
  const codes = rows.map(r => r.code).sort();
  assert.deepEqual(codes, ["D-1", "D-13", "D-15", "D-16", "D-3", "D-4", "D-5"].sort());
  const d16 = rows.find(r => r.code === "D-16");
  assert.equal(d16.depth, 2);
  assert.deepEqual(d16.path, ["A-7", "D-1", "D-16"]);
});

test("breaking an assumption sends the radius to review, atomically", async () => {
  const [{ id }] = await q("SELECT clone_board('sample', 'judge-three', 'Tidewater') AS id");
  const hit = await q("SELECT * FROM set_assumption_status($1, 'A-7', 'broken', 'Mara', '41% phones')", [id]);
  assert.equal(hit.length, 7);
  const states = await q("SELECT code, state FROM decisions WHERE board_id=$1 AND code IN ('D-1','D-2','D-16')", [id]);
  const m = Object.fromEntries(states.map(r => [r.code, r.state]));
  assert.equal(m["D-1"], "review");
  assert.equal(m["D-16"], "review");
  assert.equal(m["D-2"], "standing");
  const [{ n }] = await q("SELECT COUNT(*)::int AS n FROM events WHERE board_id=$1 AND kind='decision.review' AND detail->>'because'='A-7'", [id]);
  assert.equal(n, 7);
  // the template is untouched
  const [{ s }] = await q("SELECT status AS s FROM assumptions WHERE code='A-7' AND board_id=(SELECT id FROM boards WHERE slug='sample')");
  assert.equal(s, "holds");
});

test("a dry run in a rolled-back transaction leaves nothing behind", async () => {
  const [{ id }] = await q("SELECT clone_board('sample', 'judge-four', 'Tidewater') AS id");
  const preview = await db.transaction(async (tx) => {
    const r = await tx.query("SELECT * FROM set_assumption_status($1, 'A-5', 'broken', 'x', '')", [id]);
    throw Object.assign(new Error("rollback"), { rows: r.rows });
  }).catch(e => e.rows);
  assert.ok(preview.length >= 3);
  const [{ s }] = await q("SELECT status AS s FROM assumptions WHERE board_id=$1 AND code='A-5'", [id]);
  assert.equal(s, "holds");
  const [{ n }] = await q("SELECT COUNT(*)::int AS n FROM decisions WHERE board_id=$1 AND state='review'", [id]);
  assert.equal(n, 1); // only D-9 from the seed
});

test("decisions already under review are not counted twice", async () => {
  const [{ id }] = await q("SELECT clone_board('sample', 'judge-five', 'Tidewater') AS id");
  const hit = await q("SELECT * FROM set_assumption_status($1, 'A-2', 'shaky', 'x', '')", [id]);
  const codes = hit.map(r => r.decision_code).sort();
  // D-9 is already in review and D-12/D-14 hang off it; D-2 and D-8 are standing/reaffirmed
  assert.ok(codes.includes("D-2"));
  assert.ok(codes.includes("D-8"));
  assert.ok(!codes.includes("D-9"));
});

test("unknown assumption raises", async () => {
  const [{ id }] = await q("SELECT clone_board('sample', 'judge-six', 'Tidewater') AS id");
  await assert.rejects(q("SELECT * FROM set_assumption_status($1, 'A-99', 'broken', 'x', '')", [id]));
});

test("load counts what rests on each assumption", async () => {
  const [{ id }] = await q("SELECT id FROM boards WHERE slug='sample'");
  const rows = await q(`SELECT a.code, l.direct, l.total FROM assumption_load($1) l JOIN assumptions a ON a.id=l.assumption_id`, [id]);
  const a7 = rows.find(r => r.code === "A-7");
  assert.equal(a7.direct, 2);
  assert.equal(a7.total, 7);
});

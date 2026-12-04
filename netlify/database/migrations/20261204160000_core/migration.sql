-- Boards are isolated workspaces. Every visitor gets their own copy of the
-- sample board, so nobody edits anyone else's data.
CREATE TABLE boards (
  id            BIGSERIAL PRIMARY KEY,
  slug          TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  is_template   BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Things the team believes to be true. Decisions rest on them.
CREATE TABLE assumptions (
  id            BIGSERIAL PRIMARY KEY,
  board_id      BIGINT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  code          TEXT NOT NULL,
  statement     TEXT NOT NULL,
  owner         TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'holds' CHECK (status IN ('holds', 'shaky', 'broken')),
  recheck_days  INT  NOT NULL DEFAULT 30 CHECK (recheck_days BETWEEN 1 AND 365),
  checked_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (board_id, code)
);

-- What the team decided, and why.
CREATE TABLE decisions (
  id            BIGSERIAL PRIMARY KEY,
  board_id      BIGINT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  code          TEXT NOT NULL,
  title         TEXT NOT NULL,
  rationale     TEXT NOT NULL DEFAULT '',
  owner         TEXT NOT NULL DEFAULT '',
  decided_on    DATE NOT NULL DEFAULT CURRENT_DATE,
  state         TEXT NOT NULL DEFAULT 'standing'
                CHECK (state IN ('standing', 'review', 'reaffirmed', 'revised')),
  revised_note  TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (board_id, code)
);

-- "Decision D rests on assumption A" or "decision D rests on decision U".
CREATE TABLE supports (
  id                    BIGSERIAL PRIMARY KEY,
  board_id              BIGINT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  decision_id           BIGINT NOT NULL REFERENCES decisions(id) ON DELETE CASCADE,
  assumption_id         BIGINT REFERENCES assumptions(id) ON DELETE CASCADE,
  upstream_decision_id  BIGINT REFERENCES decisions(id) ON DELETE CASCADE,
  CHECK ((assumption_id IS NULL) <> (upstream_decision_id IS NULL)),
  CHECK (upstream_decision_id IS NULL OR upstream_decision_id <> decision_id)
);
CREATE UNIQUE INDEX supports_on_assumption ON supports (decision_id, assumption_id) WHERE assumption_id IS NOT NULL;
CREATE UNIQUE INDEX supports_on_decision ON supports (decision_id, upstream_decision_id) WHERE upstream_decision_id IS NOT NULL;
CREATE INDEX supports_by_assumption ON supports (assumption_id);
CREATE INDEX supports_by_upstream ON supports (upstream_decision_id);

-- Append-only ledger of everything that happened on a board.
CREATE TABLE events (
  id         BIGSERIAL PRIMARY KEY,
  board_id   BIGINT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  kind       TEXT NOT NULL,
  subject    TEXT NOT NULL,
  actor      TEXT NOT NULL DEFAULT '',
  detail     JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX events_by_board ON events (board_id, at DESC);

-- Every decision that rests on an assumption, directly or through other
-- decisions, with the path that connects them. Cycle-safe.
CREATE FUNCTION blast_radius(p_assumption BIGINT)
RETURNS TABLE (decision_id BIGINT, depth INT, path TEXT[])
LANGUAGE sql STABLE AS $$
  WITH RECURSIVE walk(decision_id, depth, path, seen) AS (
    SELECT s.decision_id, 1,
           ARRAY[a.code, d.code],
           ARRAY[s.decision_id]
    FROM supports s
    JOIN assumptions a ON a.id = s.assumption_id
    JOIN decisions d ON d.id = s.decision_id
    WHERE s.assumption_id = p_assumption
    UNION ALL
    SELECT s.decision_id, w.depth + 1,
           w.path || d.code,
           w.seen || s.decision_id
    FROM walk w
    JOIN supports s ON s.upstream_decision_id = w.decision_id
    JOIN decisions d ON d.id = s.decision_id
    WHERE NOT s.decision_id = ANY (w.seen) AND w.depth < 12
  )
  SELECT DISTINCT ON (decision_id) decision_id, depth, path
  FROM walk
  ORDER BY decision_id, depth;
$$;

-- How much rests on each assumption: count of decisions in its blast radius.
CREATE FUNCTION assumption_load(p_board BIGINT)
RETURNS TABLE (assumption_id BIGINT, direct INT, total INT)
LANGUAGE sql STABLE AS $$
  SELECT a.id,
         (SELECT COUNT(*)::int FROM supports s WHERE s.assumption_id = a.id),
         (SELECT COUNT(*)::int FROM blast_radius(a.id))
  FROM assumptions a
  WHERE a.board_id = p_board;
$$;

-- Change an assumption's status. If it stops holding, every decision resting
-- on it (directly or downstream) that is still standing goes to review, in the
-- same transaction as the change itself. Returns the decisions it touched.
CREATE FUNCTION set_assumption_status(
  p_board BIGINT, p_code TEXT, p_status TEXT, p_actor TEXT, p_note TEXT
)
RETURNS TABLE (decision_code TEXT, depth INT, path TEXT[], previous_state TEXT)
LANGUAGE plpgsql AS $$
DECLARE
  a assumptions%ROWTYPE;
BEGIN
  SELECT * INTO a FROM assumptions WHERE board_id = p_board AND code = p_code FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no assumption % on this board', p_code USING ERRCODE = 'no_data_found';
  END IF;

  UPDATE assumptions SET status = p_status, checked_at = NOW() WHERE id = a.id;
  INSERT INTO events (board_id, kind, subject, actor, detail)
  VALUES (p_board, 'assumption.' || p_status, a.code, p_actor,
          jsonb_build_object('from', a.status, 'to', p_status, 'note', p_note, 'statement', a.statement));

  IF p_status = 'holds' THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH hit AS (
    SELECT d.id, d.code, b.depth, b.path, d.state AS prev
    FROM blast_radius(a.id) b
    JOIN decisions d ON d.id = b.decision_id
    WHERE d.state IN ('standing', 'reaffirmed')
    FOR UPDATE OF d
  ), upd AS (
    UPDATE decisions d SET state = 'review'
    FROM hit WHERE d.id = hit.id
    RETURNING d.id
  ), ev AS (
    INSERT INTO events (board_id, kind, subject, actor, detail)
    SELECT p_board, 'decision.review', hit.code, p_actor,
           jsonb_build_object('because', a.code, 'path', hit.path, 'depth', hit.depth)
    FROM hit
    RETURNING id
  )
  SELECT hit.code, hit.depth, hit.path, hit.prev FROM hit ORDER BY hit.depth, hit.code;
END;
$$;

-- Copy a board (normally the template) into a fresh one with new ids.
CREATE FUNCTION clone_board(p_source TEXT, p_slug TEXT, p_name TEXT)
RETURNS BIGINT
LANGUAGE plpgsql AS $$
DECLARE
  src BIGINT;
  dst BIGINT;
  shift INTERVAL;
BEGIN
  SELECT id INTO src FROM boards WHERE slug = p_source;
  IF src IS NULL THEN
    RAISE EXCEPTION 'no board %', p_source USING ERRCODE = 'no_data_found';
  END IF;
  INSERT INTO boards (slug, name) VALUES (p_slug, p_name) RETURNING id INTO dst;

  -- Template timestamps are written relative to the day the template was
  -- made; shift them so the sample always looks like it is happening now.
  SELECT NOW() - MAX(at) INTO shift FROM events WHERE board_id = src;
  shift := COALESCE(shift, INTERVAL '0');

  CREATE TEMP TABLE IF NOT EXISTS _amap (old BIGINT PRIMARY KEY, new BIGINT) ON COMMIT DROP;
  CREATE TEMP TABLE IF NOT EXISTS _dmap (old BIGINT PRIMARY KEY, new BIGINT) ON COMMIT DROP;
  DELETE FROM _amap; DELETE FROM _dmap;

  WITH src_rows AS (
    SELECT * FROM assumptions WHERE board_id = src ORDER BY id
  ), ins AS (
    INSERT INTO assumptions (board_id, code, statement, owner, status, recheck_days, checked_at, created_at)
    SELECT dst, code, statement, owner, status, recheck_days, checked_at + shift, created_at + shift FROM src_rows
    RETURNING id, code
  )
  INSERT INTO _amap SELECT s.id, i.id FROM src_rows s JOIN ins i USING (code);

  WITH src_rows AS (
    SELECT * FROM decisions WHERE board_id = src ORDER BY id
  ), ins AS (
    INSERT INTO decisions (board_id, code, title, rationale, owner, decided_on, state, revised_note, created_at)
    SELECT dst, code, title, rationale, owner, (decided_on + shift)::date, state, revised_note, created_at + shift FROM src_rows
    RETURNING id, code
  )
  INSERT INTO _dmap SELECT s.id, i.id FROM src_rows s JOIN ins i USING (code);

  INSERT INTO supports (board_id, decision_id, assumption_id, upstream_decision_id)
  SELECT dst, dm.new, am.new, um.new
  FROM supports s
  JOIN _dmap dm ON dm.old = s.decision_id
  LEFT JOIN _amap am ON am.old = s.assumption_id
  LEFT JOIN _dmap um ON um.old = s.upstream_decision_id
  WHERE s.board_id = src;

  INSERT INTO events (board_id, at, kind, subject, actor, detail)
  SELECT dst, at + shift, kind, subject, actor, detail FROM events WHERE board_id = src;

  RETURN dst;
END;
$$;

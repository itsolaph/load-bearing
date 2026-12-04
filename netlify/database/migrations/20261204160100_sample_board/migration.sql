-- The sample board every visitor starts from. A fictional seven-person team
-- ("Tidewater") building booking software for climbing gyms. All people and
-- numbers are made up.
INSERT INTO boards (slug, name, is_template) VALUES ('sample', 'Tidewater', TRUE);

INSERT INTO assumptions (board_id, code, statement, owner, status, recheck_days, checked_at, created_at)
SELECT b.id, v.code, v.statement, v.owner, v.status, v.recheck_days, v.checked_at::timestamptz, v.created_at::timestamptz
FROM boards b, (VALUES
  ('A-1',  'Most gyms already take bookings on a tablet at the front desk.', 'Priya',  'holds', 60, '2026-11-02 10:00+00', '2026-02-11 09:00+00'),
  ('A-2',  'Gyms would rather pay a flat monthly fee than a cut of each booking.', 'Tomás', 'holds', 90, '2026-10-20 10:00+00', '2026-02-11 09:00+00'),
  ('A-3',  'Our payments provider approves the account before launch.', 'Ines', 'holds', 14, '2026-11-12 10:00+00', '2026-04-03 09:00+00'),
  ('A-4',  'The two big chains stay on their current contracts until spring.', 'Tomás', 'shaky', 30, '2026-11-25 10:00+00', '2026-05-19 09:00+00'),
  ('A-5',  'Members check in at a desk, not at the door.', 'Priya', 'holds', 120, '2026-09-08 10:00+00', '2026-02-11 09:00+00'),
  ('A-6',  'One backend engineer can own the booking engine full time.', 'Dele', 'holds', 30, '2026-10-29 10:00+00', '2026-03-02 09:00+00'),
  ('A-7',  'Phones are under 30% of booking traffic.', 'Mara', 'holds', 30, '2026-10-01 10:00+00', '2026-02-11 09:00+00'),
  ('A-8',  'EU gyms are under 10% of signups.', 'Ines', 'holds', 60, '2026-10-14 10:00+00', '2026-04-03 09:00+00'),
  ('A-9',  'Partner sites can live without the old calendar widget.', 'Dele', 'holds', 30, '2026-11-18 10:00+00', '2026-06-22 09:00+00'),
  ('A-10', 'The auth vendor''s free tier covers us to 10,000 members.', 'Dele', 'holds', 60, '2026-08-30 10:00+00', '2026-05-05 09:00+00')
) AS v(code, statement, owner, status, recheck_days, checked_at, created_at)
WHERE b.slug = 'sample';

INSERT INTO decisions (board_id, code, title, rationale, owner, decided_on, state, revised_note, created_at)
SELECT b.id, v.code, v.title, v.rationale, v.owner, v.decided_on::date, v.state, v.note, (v.decided_on || ' 12:00+00')::timestamptz
FROM boards b, (VALUES
  ('D-1',  'Build the front-desk tablet app first. The phone app waits.',
           'Desk staff take most bookings and phones are a small slice of traffic. One surface done well beats two done halfway.',
           'Priya', '2026-02-18', 'standing', ''),
  ('D-2',  'Charge a flat monthly fee per gym.',
           'Every gym we interviewed hated per-booking fees. A flat fee is also easier to sell over the phone.',
           'Tomás', '2026-02-25', 'standing', ''),
  ('D-3',  'Launch on 2 March 2027.',
           'Tablet app ready by January, payments approved by February, one month of buffer.',
           'Mara', '2026-04-14', 'standing', ''),
  ('D-4',  'No offline mode in version one.',
           'The tablet sits on the desk next to the router. Offline sync costs six weeks we do not have.',
           'Dele', '2026-03-10', 'standing', ''),
  ('D-5',  'A contractor builds the member booking pages; no iOS hire.',
           'Members book on their phones rarely enough that responsive web pages will do.',
           'Mara', '2026-03-24', 'standing', ''),
  ('D-6',  'Keep all data in one US region.',
           'EU demand is small. A second region doubles the ops work for a tenth of the customers.',
           'Ines', '2026-04-20', 'standing', ''),
  ('D-7',  'Ship without consent tooling; revisit when EU passes 10%.',
           'Follows from the single region call. We will add it when the EU share says so.',
           'Ines', '2026-05-02', 'standing', ''),
  ('D-8',  'Annual plan: twelve months for the price of ten.',
           'Flat pricing makes annual prepay easy to explain and improves cash before launch.',
           'Tomás', '2026-05-12', 'reaffirmed', 'Rechecked after the October pricing survey; still the most-picked plan.'),
  ('D-9',  'Sell to independent gyms first; chains in spring.',
           'The chains are locked into contracts until spring, so independents are where the doors are open.',
           'Tomás', '2026-05-26', 'review', ''),
  ('D-10', 'Turn off the old calendar widget on 31 January.',
           'Partners told us they only embed the booking link now.',
           'Dele', '2026-07-01', 'standing', ''),
  ('D-11', 'The booking engine stays one service.',
           'One engineer owns it. Splitting it means a second owner we do not have.',
           'Dele', '2026-03-31', 'standing', ''),
  ('D-12', 'Use the auth vendor''s free tier; no single sign-on at launch.',
           'Independent gyms do not ask for SSO, and the free tier covers our first year.',
           'Dele', '2026-06-09', 'standing', ''),
  ('D-13', 'The marketing site leads with tablet screenshots.',
           'Show what we built first, which is the desk app.',
           'Mara', '2026-08-04', 'standing', ''),
  ('D-14', 'Support runs 9 to 5, gym local time.',
           'Independents close the desk at night, and the desk is where problems happen.',
           'Priya', '2026-08-18', 'standing', ''),
  ('D-15', 'Check-in is a QR scan at the desk tablet.',
           'Members already walk past the desk, and the tablet has a camera.',
           'Priya', '2026-09-01', 'standing', ''),
  ('D-16', 'Launch week demo runs on the desk tablet, live.',
           'The tablet app is the product. Demo the thing people will buy.',
           'Mara', '2026-10-06', 'standing', '')
) AS v(code, title, rationale, owner, decided_on, state, note)
WHERE b.slug = 'sample';

-- Who rests on what.
INSERT INTO supports (board_id, decision_id, assumption_id)
SELECT b.id, d.id, a.id
FROM boards b
JOIN (VALUES
  ('D-1','A-1'), ('D-1','A-7'), ('D-2','A-2'), ('D-3','A-3'), ('D-3','A-6'),
  ('D-4','A-5'), ('D-5','A-7'), ('D-6','A-8'), ('D-9','A-4'), ('D-10','A-9'),
  ('D-11','A-6'), ('D-12','A-10'), ('D-14','A-5'), ('D-15','A-5')
) AS v(dcode, acode) ON TRUE
JOIN decisions d ON d.board_id = b.id AND d.code = v.dcode
JOIN assumptions a ON a.board_id = b.id AND a.code = v.acode
WHERE b.slug = 'sample';

INSERT INTO supports (board_id, decision_id, upstream_decision_id)
SELECT b.id, d.id, u.id
FROM boards b
JOIN (VALUES
  ('D-3','D-1'), ('D-4','D-1'), ('D-5','D-1'), ('D-7','D-6'), ('D-8','D-2'),
  ('D-9','D-2'), ('D-12','D-9'), ('D-13','D-1'), ('D-14','D-9'), ('D-15','D-1'),
  ('D-16','D-3'), ('D-16','D-1')
) AS v(dcode, ucode) ON TRUE
JOIN decisions d ON d.board_id = b.id AND d.code = v.dcode
JOIN decisions u ON u.board_id = b.id AND u.code = v.ucode
WHERE b.slug = 'sample';

-- History: each decision being made, plus a few checks along the way.
INSERT INTO events (board_id, at, kind, subject, actor, detail)
SELECT b.id, d.created_at, 'decision.made', d.code, d.owner, jsonb_build_object('title', d.title)
FROM boards b JOIN decisions d ON d.board_id = b.id
WHERE b.slug = 'sample';

INSERT INTO events (board_id, at, kind, subject, actor, detail)
SELECT b.id, v.at::timestamptz, v.kind, v.subject, v.actor, v.detail::jsonb
FROM boards b, (VALUES
  ('2026-10-20 10:00+00', 'decision.reaffirmed', 'D-8', 'Tomás',
   '{"note": "Rechecked after the October pricing survey; still the most-picked plan."}'),
  ('2026-11-12 10:00+00', 'assumption.holds', 'A-3', 'Ines',
   '{"from": "holds", "to": "holds", "note": "Underwriting call done. Approval expected mid-January."}'),
  ('2026-11-18 10:00+00', 'assumption.holds', 'A-9', 'Dele',
   '{"from": "holds", "to": "holds", "note": "Only two partners still load the widget, both on old pages."}'),
  ('2026-11-25 10:00+00', 'assumption.shaky', 'A-4', 'Tomás',
   '{"from": "holds", "to": "shaky", "note": "One chain is running a tender in January, not April."}'),
  ('2026-11-25 10:01+00', 'decision.review', 'D-9', 'Tomás',
   '{"because": "A-4", "path": ["A-4", "D-9"], "depth": 1}'),
  ('2026-12-03 16:00+00', 'note', 'A-7', 'Mara',
   '{"note": "November traffic report is in. Phones were 41% of bookings."}')
) AS v(at, kind, subject, actor, detail)
WHERE b.slug = 'sample';

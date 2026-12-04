# Load-Bearing

A decision ledger for small teams. Each decision records the assumptions it rests on, and it can also rest on other decisions. When an assumption stops being true, Load-Bearing shows every decision that depended on it, including the ones two or three steps away. It then sends those decisions back to review in a single transaction.

Built for Netlify Unwrapped, week 2 (work tools). The required primitive is **Netlify Database**, and it does most of the work.

## What the database does

- **The walk.** `blast_radius(assumption)` is a recursive CTE. It follows `supports` edges from an assumption through every decision built on top of it, and returns each affected decision with its depth and the full path back (`A-7 → D-1 → D-3`).
- **The cascade.** `set_assumption_status(...)` is one plpgsql function. It updates the assumption, flips every standing decision in the radius to `review`, and appends one row per change to an append-only `events` table, all in one transaction. A decision already in review is not counted twice.
- **The dry run.** Before you commit, the function calls the same `set_assumption_status` inside `BEGIN … ROLLBACK` and returns the rows it would have changed. The preview runs the exact code the commit runs, and it leaves nothing behind.
- **The morning view.** Counts, overdue rechecks (`checked_at + recheck_days`), and how many decisions rest on each assumption are plain SQL aggregates over the same tables.
- **One board per visitor.** A migration seeds a template board: a made-up seven-person team building booking software for climbing gyms. `clone_board()` copies it for each new visitor under a random slug and shifts every timestamp so the sample always looks current. Boards idle for 45 days are pruned, and new boards are capped per hour.

## Layout

```
netlify/database/migrations/   schema, functions, and the sample board (applied on deploy)
netlify/functions/api.mts      one function, routes /api/*
public/                        static client (no framework)
tests/                         node --test against an in-memory Postgres
```

## Run it

```
npm install
npm test            # SQL behaviour against @netlify/database-dev
npm run typecheck
npm run dev         # netlify dev on :8920
```

## Credits

- Type: [DM Sans](https://github.com/googlefonts/dm-fonts), SIL Open Font License 1.1 (`public/fonts/DM-Sans-OFL.txt`), via Fontsource.
- The sample team, its people, and its numbers are made up.

## License

MIT

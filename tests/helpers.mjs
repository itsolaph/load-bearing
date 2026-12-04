// Shared test helper: an in-memory Postgres with every migration applied.
import { NetlifyDB } from "@netlify/database-dev";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
export const migrationsDir = path.join(here, "..", "netlify", "database", "migrations");

export async function freshDatabase() {
  const db = new NetlifyDB({ logger: () => {} });
  const url = await db.start();
  await db.applyMigrations(migrationsDir);
  return { db, url };
}

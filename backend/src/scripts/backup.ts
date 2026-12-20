import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { DatabaseSync } from 'node:sqlite'

/**
 * Makes a consistent copy of the database (safe while the API is running):  npm run backup
 *
 *   DATABASE_PATH   the live database (the same setting the API uses)
 *   BACKUP_DIR      where copies go (default: a "backups" folder next to the database)
 *
 * Copy the file it prints somewhere OFF the server (your computer, cloud storage). A backup that lives only on the
 * same disk as the database is lost together with it.
 */
export function backupDatabase(dbPath: string, dir: string, when = new Date()): string {
  if (dbPath === ':memory:') throw new Error('An in-memory database cannot be backed up.')
  mkdirSync(dir, { recursive: true })
  const stamp = when.toISOString().replace(/[:.]/g, '-')
  const target = join(dir, `karta-${stamp}.db`)
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    // VACUUM INTO writes a complete, consistent snapshot in one step.
    db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`)
  } finally {
    db.close()
  }
  return target
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dbPath = process.env.DATABASE_PATH ?? './data/karta.db'
  const dir = process.env.BACKUP_DIR ?? join(dirname(dbPath), 'backups')
  console.log(backupDatabase(dbPath, dir))
}

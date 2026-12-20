import assert from 'node:assert/strict'
import { mkdtempSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { DatabaseSync } from 'node:sqlite'

import { backupDatabase } from '../src/scripts/backup.ts'

describe('database backup', () => {
  it('writes a complete, readable copy of a live database', () => {
    const dir = mkdtempSync(join(tmpdir(), 'karta-backup-'))
    try {
      const live = join(dir, 'karta.db')
      const db = new DatabaseSync(live)
      db.exec('PRAGMA journal_mode = WAL; CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT); INSERT INTO t (v) VALUES (\'hello\'), (\'world\');')
      const copy = backupDatabase(live, join(dir, 'backups'), new Date('2026-12-18T10:00:00Z'))
      assert.ok(existsSync(copy)); assert.match(copy, /karta-2026-12-18T10-00-00-000Z\.db$/)
      // changes made after the backup do not appear in it
      db.exec("INSERT INTO t (v) VALUES ('later')"); db.close()
      const restored = new DatabaseSync(copy, { readOnly: true })
      assert.deepEqual((restored.prepare('SELECT v FROM t ORDER BY id').all() as { v: string }[]).map((r) => r.v), ['hello', 'world'])
      restored.close()
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  it('refuses an in-memory database', () => {
    assert.throws(() => backupDatabase(':memory:', tmpdir()), /in-memory/)
  })
})

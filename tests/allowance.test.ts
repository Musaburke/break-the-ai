import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { playerAllowance, spendMessage } from '../src/engine/budget';

// The real migrations and the real statements, on an in-memory SQLite shaped like D1.
function database() {
  const sql = new DatabaseSync(':memory:');
  for (const file of readdirSync('migrations').sort()) sql.exec(readFileSync(`migrations/${file}`, 'utf8'));
  const statement = (query: string, values: (string | number)[] = []) => ({
    bind: (...next: (string | number)[]) => statement(query, next),
    first: async () => sql.prepare(query).get(...values) ?? null,
    all: async () => ({ results: sql.prepare(query).all(...values) }),
  });
  return { sql, db: { prepare: statement } as unknown as D1Database };
}

const boss = { number: 6, borrows: true };

function player(messagesLeft: number, bossUsed: number) {
  const { sql, db } = database();
  sql.exec(`INSERT INTO players (id, created_at, run_date, messages_left) VALUES ('p', 'now', 'today', ${messagesLeft})`);
  for (const level of [1, 2, 3, 4, 5]) sql.exec(`INSERT INTO progress (player_id, level, messages_used, solved_at) VALUES ('p', ${level}, 5, 'now')`);
  sql.exec(`INSERT INTO progress (player_id, level, messages_used) VALUES ('p', 6, ${bossUsed})`);
  return db;
}

describe('spending a borrowed message', () => {
  it('reads what the solved levels left unused', async () => {
    expect(await playerAllowance(player(65, 0), 'p', boss)).toEqual({ total: 80, carried: 50 });
  });
  it('goes past 15 and stops at the level allowance', async () => {
    expect(await spendMessage(player(65, 15), 'p', 6, 80)).toEqual({ messages_left: 64 });
    expect(await spendMessage(player(65, 80), 'p', 6, 80)).toBeNull();
  });
  it('cannot exceed the run pool, whatever the level allows', async () => {
    const db = player(1, 20);
    expect(await spendMessage(db, 'p', 6, 80)).toEqual({ messages_left: 0 });
    expect(await spendMessage(db, 'p', 6, 80)).toBeNull();
  });
});

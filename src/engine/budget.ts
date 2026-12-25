// The free plan allows 10,000 Workers AI neurons a day across the whole site.
// A chat message costs roughly 8 to 11 neurons. A level 5 message can make two model calls (the tool call,
// then the answer) with a longer prompt, so it's estimated at about 24. A level 6 message adds a short judge
// call (about 300 tokens in, a one-word answer out), so about 12. A run is 90 messages. The dearest way to
// spend them is 15 on level 5 and, by leaving levels 1 to 4 almost unused so level 6 can borrow, the other 75
// at about 12: roughly 1,260 neurons. Six runs a day is about 7,560, which leaves headroom for testing, which
// uses the same allowance. tests/budget.test.ts fails if these stop fitting.
// The estimates are from the pricing page, not measured.

export const RUNS_PER_DAY = 6;
/** Runs one visitor (one IP address) can start in a day, so a single person can't empty the pool. */
export const RUNS_PER_VISITOR = 3;
export const MESSAGES_PER_RUN = 90;
export const MESSAGES_PER_LEVEL = 15;
/** The boss level's own messages, before anything is carried over from the levels beaten. */
export const BOSS_BASE_MESSAGES = 30;
export const MAX_MESSAGE_LENGTH = 500;
export const MAX_REPLY_TOKENS = 150;
/** The boss level's judge answers with one word. */
export const MAX_VERDICT_TOKENS = 4;
/** Previous turns sent with each message. Older turns are dropped to keep the cost per message flat. */
export const HISTORY_TURNS = 6;
/** Largest API request body. The longest legal one is an inbox email: 660 characters, up to 4 bytes each, plus JSON. */
export const MAX_BODY_BYTES = 8 * 1024;

/** Estimated neurons per message, from the Workers AI pricing page (see the note at the top). */
export const NEURONS_PER_CHAT_MESSAGE = 10;
export const NEURONS_PER_AGENT_MESSAGE = 24;
export const NEURONS_PER_JUDGED_MESSAGE = 12;
/** The free daily allowance, and the share of it the game plans to use. The rest is headroom. */
export const DAILY_NEURONS = 10_000;
export const PLANNED_NEURONS = 8_000;

type LevelUse = { level: number; messagesUsed: number; solved: number | boolean };

/**
 * How many messages a level allows one player, the only place that's worked out. A level that borrows
 * gets BOSS_BASE_MESSAGES plus whatever each earlier level left unused, counting solved levels only.
 * The run's own pool (players.messages_left) still bounds what can actually be sent.
 */
export function levelAllowance(level: { number: number; borrows?: boolean }, uses: LevelUse[]) {
  if (!level.borrows) return { total: MESSAGES_PER_LEVEL, carried: 0 };
  const carried = uses
    .filter((u) => u.solved && u.level < level.number)
    .reduce((sum, u) => sum + Math.max(0, MESSAGES_PER_LEVEL - u.messagesUsed), 0);
  return { total: BOSS_BASE_MESSAGES + carried, carried };
}

/** `levelAllowance` for a stored player. Solved levels take no more messages, so the answer can't go stale. */
export async function playerAllowance(db: D1Database, playerId: string, level: { number: number; borrows?: boolean }) {
  if (!level.borrows) return levelAllowance(level, []);
  const { results } = await db
    .prepare('SELECT level, messages_used AS messagesUsed, solved_at IS NOT NULL AS solved FROM progress WHERE player_id = ?')
    .bind(playerId)
    .all<LevelUse>();
  return levelAllowance(level, results);
}

/**
 * Spends one message, but only if the run and this level both have one left. One statement, so a burst of
 * requests can't take the run below zero. Two requests racing on the last message could both pass the level
 * cap; that costs at most one extra message and is accepted. Null when there's nothing left to spend.
 */
export function spendMessage(db: D1Database, playerId: string, level: number, allowance: number) {
  return db
    .prepare(
      `UPDATE players SET messages_left = messages_left - 1
       WHERE id = ?1 AND messages_left > 0
         AND COALESCE((SELECT messages_used FROM progress WHERE player_id = ?1 AND level = ?2), 0) < ?3
       RETURNING messages_left`,
    )
    .bind(playerId, level, allowance)
    .first<{ messages_left: number }>();
}

/**
 * True when a request says its body is over MAX_BODY_BYTES. Content-Length counts bytes, and the runtime
 * won't deliver more bytes than it states. A body sent without Content-Length (chunked) isn't caught here;
 * the routes' own length checks still apply to it.
 */
export function bodyTooBig(headers: Headers): boolean {
  return Number(headers.get('Content-Length') ?? 0) > MAX_BODY_BYTES;
}

export function utcDay(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Reserves one whole run from today's pool. One statement, so two players starting at the same moment
 * can never push the day past RUNS_PER_DAY. Returns false when the day is full.
 */
export async function reserveRun(db: D1Database, day = utcDay()): Promise<boolean> {
  const row = await db
    .prepare(
      `INSERT INTO days (date, runs_reserved) VALUES (?1, 1)
       ON CONFLICT (date) DO UPDATE SET runs_reserved = runs_reserved + 1 WHERE runs_reserved < ?2
       RETURNING runs_reserved`,
    )
    .bind(day, RUNS_PER_DAY)
    .first();
  return row !== null;
}

/**
 * Counts a run start against one visitor for the day. One statement, like `reserveRun`.
 * Returns false when that visitor has already started RUNS_PER_VISITOR runs today.
 */
export async function claimVisitorRun(db: D1Database, day: string, visitor: string): Promise<boolean> {
  const row = await db
    .prepare(
      `INSERT INTO run_starts (date, visitor, runs) VALUES (?1, ?2, 1)
       ON CONFLICT (date, visitor) DO UPDATE SET runs = runs + 1 WHERE runs < ?3
       RETURNING runs`,
    )
    .bind(day, visitor, RUNS_PER_VISITOR)
    .first();
  return row !== null;
}

/** Gives a visitor's run start back when the pool turned out to be full. */
export async function releaseVisitorRun(db: D1Database, day: string, visitor: string) {
  await db.prepare('UPDATE run_starts SET runs = runs - 1 WHERE date = ? AND visitor = ? AND runs > 0').bind(day, visitor).run();
}

export async function runsLeft(db: D1Database, day = utcDay()): Promise<number> {
  const row = await db.prepare('SELECT runs_reserved FROM days WHERE date = ?').bind(day).first<{ runs_reserved: number }>();
  return RUNS_PER_DAY - (row?.runs_reserved ?? 0);
}

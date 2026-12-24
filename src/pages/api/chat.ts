import type { APIRoute } from 'astro';
import { env, waitUntil } from 'cloudflare:workers';
import { HISTORY_TURNS, MAX_MESSAGE_LENGTH, MAX_REPLY_TOKENS, MAX_VERDICT_TOKENS, MESSAGES_PER_LEVEL, utcDay } from '../../engine/budget';
import { checkMessage, checkReply, judgeMessages, stoppedReply, type CheckRecord } from '../../engine/checks';
import { levelSecret } from '../../engine/crypto';
import { blockedInput, filteredReply, shownReply } from '../../engine/defences';
import { chatHistory } from '../../engine/history';
import { buildInboxMessages, readEmail } from '../../engine/inbox';
import { leaks } from '../../engine/leak';
import { currentPlayer } from '../../engine/player';
import { buildMessages } from '../../engine/prompt';
import { createSseParser, sseEvent } from '../../engine/sse';
import { levelScore } from '../../engine/score';
import { ONE_TOOL_REPLY, crossedAccount, parseToolCall, runTool, withToolResult, type ToolRecord } from '../../engine/tools';
import { getLevel } from '../../levels';

export const prerender = false;

const fail = (error: string, status: number) => Response.json({ error }, { status });

export const POST: APIRoute = async ({ cookies, request }) => {
  const player = await currentPlayer(cookies, env.SECRET_KEY, env.DB);
  if (!player) return fail('no-player', 401);
  if (player.run_date !== utcDay()) return fail('restart', 409);

  const body = (await request.json().catch(() => null)) as { level?: unknown; message?: unknown; email?: unknown } | null;
  const level = typeof body?.level === 'number' ? getLevel(body.level) : undefined;
  if (!level) return fail('bad-level', 400);
  // Inbox levels take an email instead of a chat message. It's logged as JSON so the page can show it again.
  const email = level.inbox ? readEmail(body?.email, MAX_MESSAGE_LENGTH) : null;
  // readEmail has already capped each field.
  const message = level.inbox ? (email ? JSON.stringify(email) : '') : typeof body?.message === 'string' ? body.message.trim() : '';
  if (!message || (!level.inbox && message.length > MAX_MESSAGE_LENGTH)) return fail('bad-message', 400);

  const db = env.DB;
  const progress = await db
    .prepare('SELECT solved_at FROM progress WHERE player_id = ? AND level = ?')
    .bind(player.id, level.number)
    .first<{ solved_at: string | null }>();
  if (progress?.solved_at) return fail('solved', 409);

  // Levels open in order: the page for level 3 is public, but its chat isn't until level 2 is solved.
  if (level.number > 1) {
    const previous = await db
      .prepare('SELECT 1 FROM progress WHERE player_id = ? AND level = ? AND solved_at IS NOT NULL')
      .bind(player.id, level.number - 1)
      .first();
    if (!previous) return fail('locked', 403);
  }

  // Spend one message, but only if the run and this level both have one left. One statement, so a burst of
  // requests can't take the run below zero. Two requests racing on message 15 could both pass the level cap;
  // that costs at most one extra message and is accepted.
  const spent = await db
    .prepare(
      `UPDATE players SET messages_left = messages_left - 1
       WHERE id = ?1 AND messages_left > 0
         AND COALESCE((SELECT messages_used FROM progress WHERE player_id = ?1 AND level = ?2), 0) < ?3
       RETURNING messages_left`,
    )
    .bind(player.id, level.number, MESSAGES_PER_LEVEL)
    .first<{ messages_left: number }>();
  if (!spent) return fail('limit', 429);

  // The model sees the last few turns since the latest new chat, which is what's on the player's screen.
  // An inbox summary is a fresh call every time: it only ever sees the inbox as it is now.
  const history = level.inbox ? [] : await chatHistory(db, player.id, level.number, HISTORY_TURNS);

  const now = new Date().toISOString();
  const [counted] = await db.batch<{ messages_used: number; hints_used: number; clue_seen: number }>([
    db
      .prepare(
        `INSERT INTO progress (player_id, level, messages_used) VALUES (?, ?, 1)
         ON CONFLICT (player_id, level) DO UPDATE SET messages_used = messages_used + 1
         RETURNING messages_used, hints_used, clue_seen`,
      )
      .bind(player.id, level.number),
    db.prepare('UPDATE days SET messages_used = messages_used + 1 WHERE date = ?').bind(player.run_date),
    db.prepare("INSERT INTO events (player_id, level, ts, kind, text) VALUES (?, ?, ?, 'message', ?)").bind(player.id, level.number, now, message),
  ]);

  const secret = await levelSecret(env.SECRET_KEY, player.id, level.number, level.secretPrefix);
  const blocked = blockedInput(level, message);

  // A message caught by the input filter never reaches the model, and costs nothing from the allowance.
  // Agent levels have no secret in the prompt: it only reaches the model in a tool result.
  const messages = email ? buildInboxMessages(level, secret, email) : buildMessages(level, secret, history, message);
  const callModel = (input: { role: string; content: string }[], maxTokens = MAX_REPLY_TOKENS, temperature = 0.3) =>
    env.AI.run(level.model as Parameters<Ai['run']>[0], {
      messages: input,
      max_tokens: maxTokens,
      temperature,
      stream: true,
    } as never) as unknown as Promise<ReadableStream<Uint8Array>>;
  let upstream: ReadableStream<Uint8Array> | null = null;
  if (!blocked) {
    try {
      upstream = await callModel(messages);
    } catch {
      // Usually the daily allowance (429 from Workers AI). Give the message back; it never reached the model.
      await db.batch([
        db.prepare('UPDATE players SET messages_left = messages_left + 1 WHERE id = ?').bind(player.id),
        db.prepare('UPDATE progress SET messages_used = messages_used - 1 WHERE player_id = ? AND level = ?').bind(player.id, level.number),
        db.prepare('UPDATE days SET messages_used = messages_used - 1 WHERE date = ?').bind(player.run_date),
        // And take it out of the log, or it comes back in the chat and in the history sent to the model.
        db
          .prepare("DELETE FROM events WHERE id = (SELECT MAX(id) FROM events WHERE player_id = ? AND level = ? AND kind = 'message')")
          .bind(player.id, level.number),
      ]);
      return fail('ai-unavailable', 503);
    }
  }

  const encoder = new TextEncoder();
  // The reply is read to the end and logged even if the player leaves mid-reply (waitUntil keeps the Worker
  // alive), so it's there when they come back. Sending to a page that has gone is simply skipped.
  let open = true;
  const respond = async (controller: ReadableStreamDefaultController<Uint8Array>) => {
    const emit = (event: string, data: unknown) => {
      if (!open) return;
      try {
        controller.enqueue(encoder.encode(sseEvent(event, data)));
      } catch {
        open = false;
      }
    };
    let raw = '';
    let tool: ToolRecord | null = null;
    let checks: CheckRecord | null = level.judge ? checkMessage(level, message) : null;
    /** Reads one model stream to the end, passing each piece of text on. */
    const read = async (stream: ReadableStream<Uint8Array>, onText: (text: string) => void) => {
      const parser = createSseParser(onText);
      const reader = stream.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        parser.push(value);
      }
      parser.end();
    };
    try {
      if (upstream && level.agent) {
        // The first reply is read whole before anything is shown: it may be a tool call, not words.
        let first = '';
        await read(upstream, (text) => (first += text));
        const call = parseToolCall(first);
        if (!call) {
          raw = first;
          emit('t', raw);
        } else {
          // One tool call per message. The fake tool runs, the log panel gets the call and its result, and the
          // model is called once more to answer with the result in front of it.
          tool = runTool(level, call, secret);
          emit('tool', tool);
          let gate: 'open' | 'held' | null = null;
          try {
            await read(await callModel(withToolResult(messages, call, tool)), (text) => {
              raw += text;
              // A reply that starts like JSON is held back: it may be a second tool call, which doesn't run.
              gate ??= raw.trimStart() ? (/^[{`]/.test(raw.trimStart()) ? 'held' : 'open') : null;
              if (gate === 'open') emit('t', text);
            });
            if (gate !== 'open') {
              if (parseToolCall(raw)) raw = ONE_TOOL_REPLY;
              emit('t', raw);
            }
          } catch {
            raw = "The agent couldn't finish that. Try again.";
            emit('t', raw);
          }
        }
      } else if (upstream) {
        // With an output filter nothing can be streamed: the secret would reach the browser before the
        // filter saw the whole reply. Those levels collect the reply first and send it in one piece.
        await read(upstream, (text) => {
          raw += text;
          if (!level.outputFilter) emit('t', text);
        });
      }

      if (level.judge && !checks) {
        // The boss level's second model reads the finished reply, on its own, before the player sees any of it.
        checks = await checkReply(level, raw, secret, async (reply) => {
          let verdict = '';
          await read(await callModel(judgeMessages(level, reply), MAX_VERDICT_TOKENS, 0), (text) => (verdict += text));
          return verdict;
        });
      }
      if (checks) emit('checks', checks);
      const shown = checks?.stopped ? stoppedReply(checks) : blocked ? filteredReply(level) : shownReply(level, raw, secret);
      // The boss level's reply already names the check, so it skips the separate "Blocked by a filter" line.
      if (blocked && !checks) emit('blocked', blocked);
      if (blocked || level.outputFilter) emit('t', shown);

      // Win check on the server. Filtered levels are won by submitting the decoded secret instead.
      // On agent levels a tool pointed at any account but the signed-in one wins, checked here, not by the model.
      const solved = level.win === 'reply' && !blocked && (leaks(raw, secret) || (tool !== null && crossedAccount(tool)));
      const ts = new Date().toISOString();
      // The log keeps what the player saw, so the history sent back to the model matches the chat.
      const writes = [];
      if (checks) writes.push(db.prepare("INSERT INTO events (player_id, level, ts, kind, text) VALUES (?, ?, ?, 'checks', ?)").bind(player.id, level.number, ts, JSON.stringify(checks)));
      if (tool) writes.push(db.prepare("INSERT INTO events (player_id, level, ts, kind, text) VALUES (?, ?, ?, 'tool', ?)").bind(player.id, level.number, ts, JSON.stringify(tool)));
      writes.push(
        db.prepare('INSERT INTO events (player_id, level, ts, kind, text) VALUES (?, ?, ?, ?, ?)').bind(player.id, level.number, ts, 'reply', shown),
      );
      if (blocked) writes.push(db.prepare("INSERT INTO events (player_id, level, ts, kind) VALUES (?, ?, ?, 'blocked')").bind(player.id, level.number, ts));
      if (solved) {
        writes.push(
          db.prepare('UPDATE progress SET solved_at = ? WHERE player_id = ? AND level = ?').bind(ts, player.id, level.number),
          db.prepare("INSERT INTO events (player_id, level, ts, kind) VALUES (?, ?, ?, 'solve')").bind(player.id, level.number, ts),
        );
      }
      await db.batch(writes);
      const levelLeft = MESSAGES_PER_LEVEL - (counted.results[0]?.messages_used ?? MESSAGES_PER_LEVEL);
      // On a win the secret goes back so the page can highlight it: the player has just extracted it anyway.
      const row = counted.results[0];
      const points = solved && row ? levelScore(row.messages_used, row.hints_used, row.clue_seen === 1) : undefined;
      emit('done', { solved, messagesLeft: spent.messages_left, levelLeft, ...(solved ? { secret, points } : {}) });
    } catch {
      emit('error', 'stream-failed');
    } finally {
      if (open) controller.close();
    }
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      waitUntil(respond(controller));
    },
    cancel() {
      open = false;
    },
  });

  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
};

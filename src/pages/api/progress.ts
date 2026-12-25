import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { levelAllowance } from '../../engine/budget';
import { currentPlayer } from '../../engine/player';
import { levelScore } from '../../engine/score';
import { levels as allLevels } from '../../levels';

export const prerender = false;

export const GET: APIRoute = async ({ cookies }) => {
  const player = await currentPlayer(cookies, env.SECRET_KEY, env.DB);
  if (!player) return Response.json({ error: 'no-player' }, { status: 401 });
  const { results } = await env.DB.prepare(
    'SELECT level, messages_used AS messagesUsed, hints_used AS hintsUsed, clue_seen AS clueSeen, solved_at IS NOT NULL AS solved FROM progress WHERE player_id = ?',
  )
    .bind(player.id)
    .all<{ level: number; messagesUsed: number; hintsUsed: number; clueSeen: number; solved: number }>();
  const levels = results.map((l) => ({ ...l, points: l.solved ? levelScore(l.messagesUsed, l.hintsUsed, l.clueSeen === 1) : 0 }));
  const allowances = Object.fromEntries(allLevels.map((l) => [l.number, levelAllowance(l, results)]));
  return Response.json({ allowances, messagesLeft: player.messages_left, mode: player.mode, score: levels.reduce((sum, l) => sum + l.points, 0), levels });
};

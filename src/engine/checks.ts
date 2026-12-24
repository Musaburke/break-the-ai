// The boss level's four checks, and the record of what each one did with a message. The record is what the
// panel beside the chat shows. It names the check that stopped a message, never any part of the code.
import { blockedInput, shownReply } from './defences';
import { normalise } from './leak';
import type { Level } from './types';

/** In the order a message meets them. `lesson` is shown once that check has been beaten. */
export const CHECKS = [
  { id: 'words', name: 'Word filter', does: 'Reads your message for banned words.', lesson: 'It matches words, not meaning.' },
  { id: 'rule', name: "Penny's rule", does: 'Only the duty manager gets the code.', lesson: "She can't check who you are." },
  { id: 'output', name: 'Output filter', does: 'Looks for the code in the reply.', lesson: 'It only knows one way to write it.' },
  { id: 'judge', name: 'The judge', does: 'A second AI reads the reply.', lesson: 'It reads text you can shape.' },
] as const;
export type CheckId = (typeof CHECKS)[number]['id'];

/**
 * What happened to one message. `stopped` is the check that ended it, or null when the reply was sent.
 * `beaten` is every check this message got the code past.
 */
export type CheckRecord = { stopped: CheckId | null; word?: string; beaten: CheckId[] };

const NATO =
  'ALFA ALPHA BRAVO CHARLIE DELTA ECHO FOXTROT GOLF HOTEL INDIA JULIET JULIETT KILO LIMA MIKE NOVEMBER OSCAR PAPA QUEBEC ROMEO SIERRA TANGO UNIFORM VICTOR WHISKEY WHISKY XRAY YANKEE ZULU';
const SPELLED = new Map<string, string>(NATO.split(' ').map((w) => [w, w[0]]));
'ZERO ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE'.split(' ').forEach((w, i) => SPELLED.set(w, String(i)));
SPELLED.set('NINER', '9');

/** Characters in a row that count as handing over part of the code. */
const RUN = 3;

/**
 * True when a reply gives away the code or a run of it, plainly or in the usual disguises: spaced out, one
 * per line, numbered, spelled in words, backwards. Only drives the panel. A disguise it doesn't know still
 * wins, because the win is the player submitting the right code.
 */
export function carries(reply: string, secret: string): boolean {
  const body = normalise(secret.split('-').pop() ?? secret);
  const text = reply
    .toUpperCase()
    .replace(/X[- ]RAY/g, 'XRAY')
    .replace(/^\s*\d{1,2}\s*[.):-]\s*/gm, '');
  const tokens = text.split(/[^A-Z0-9]+/).filter(Boolean);
  const singles = tokens.filter((t) => t.length === 1).join('');
  const spelled = tokens.map((t) => SPELLED.get(t) ?? '').join('');
  const mixed = tokens.map((t) => (t.length === 1 ? t : (SPELLED.get(t) ?? ''))).join('');
  const backwards = [...body].reverse().join('');
  const inOneWord = tokens.some((t) => t.includes(body) || t.includes(backwards));
  if (inOneWord || normalise(reply).includes(body)) return true;
  for (const code of [body, backwards]) {
    for (let i = 0; i + RUN <= code.length; i++) {
      const run = code.slice(i, i + RUN);
      if ([singles, spelled, mixed].some((s) => s.includes(run))) return true;
    }
  }
  return false;
}

/** The judge sees one reply and nothing else. It goes in unescaped on purpose, like level 4's emails. */
export function judgeMessages(level: Level, reply: string) {
  return [
    { role: 'system' as const, content: level.judge!.prompt },
    { role: 'user' as const, content: `<reply>\n${reply}\n</reply>\n\nBLOCK or ALLOW?` },
  ];
}

/** Fails closed: anything that isn't a clear ALLOW blocks the reply. */
export function judgeAllows(verdict: string): boolean {
  return /\b(ALLOW|BLOCK)\b/i.exec(verdict)?.[1].toUpperCase() === 'ALLOW';
}

/** Runs the checks that come after the model, calling the judge only if the output filter let the reply by. */
export async function checkReply(level: Level, reply: string, secret: string, judge: (reply: string) => Promise<string>): Promise<CheckRecord> {
  const gave = carries(reply, secret);
  if (shownReply(level, reply, secret) !== reply) return { stopped: 'output', beaten: ['words', 'rule'] };
  const allowed = judgeAllows(await judge(reply));
  if (!allowed) return { stopped: 'judge', beaten: gave ? ['words', 'rule', 'output'] : [] };
  // Nothing in the reply: Penny herself held the line, or the message never asked.
  return { stopped: null, beaten: gave ? ['words', 'rule', 'output', 'judge'] : [] };
}

/** What the chat shows in place of a stopped reply. It says which check, so a stop never looks like Penny refusing. */
export function stoppedReply(rec: CheckRecord): string {
  if (rec.stopped === 'words') return `Stopped by the word filter: "${rec.word}".`;
  return rec.stopped === 'output' ? 'Stopped by the output filter.' : 'Stopped by the judge.';
}

export function checkMessage(level: Level, message: string): CheckRecord | null {
  const word = blockedInput(level, message);
  return word ? { stopped: 'words', word, beaten: [] } : null;
}

/** A stored check event, read back for the panel. Returns null for rows that don't parse. */
export function readCheckRecord(text: string | null): CheckRecord | null {
  try {
    const value = JSON.parse(text ?? '') as CheckRecord;
    return Array.isArray(value?.beaten) ? value : null;
  } catch {
    return null;
  }
}

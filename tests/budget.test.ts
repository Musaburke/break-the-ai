import { describe, expect, it } from 'vitest';
import {
  BOSS_BASE_MESSAGES,
  levelAllowance,
  DAILY_NEURONS,
  MESSAGES_PER_LEVEL,
  MESSAGES_PER_RUN,
  NEURONS_PER_AGENT_MESSAGE,
  NEURONS_PER_CHAT_MESSAGE,
  NEURONS_PER_JUDGED_MESSAGE,
  PLANNED_NEURONS,
  RUNS_PER_DAY,
} from '../src/engine/budget';
import { levels } from '../src/levels';

// A cheap guard on the daily allowance, from the per-message estimates in budget.ts.
describe('daily AI budget', () => {
  // The dearest run: level 5 (two model calls) used in full, and every other message on the judged level,
  // which borrows what levels 1 to 4 leave unused.
  const worstRun =
    MESSAGES_PER_LEVEL * NEURONS_PER_AGENT_MESSAGE + (MESSAGES_PER_RUN - MESSAGES_PER_LEVEL) * NEURONS_PER_JUDGED_MESSAGE;

  it('gives every released level its full message allowance', () => {
    expect(MESSAGES_PER_RUN).toBe(levels.length * MESSAGES_PER_LEVEL);
  });
  it('keeps a full day of runs inside the planned share of the allowance', () => {
    expect(RUNS_PER_DAY * worstRun).toBeLessThanOrEqual(PLANNED_NEURONS);
    expect(PLANNED_NEURONS).toBeLessThan(DAILY_NEURONS);
    expect(NEURONS_PER_AGENT_MESSAGE).toBeGreaterThanOrEqual(NEURONS_PER_JUDGED_MESSAGE);
    expect(NEURONS_PER_JUDGED_MESSAGE).toBeGreaterThanOrEqual(NEURONS_PER_CHAT_MESSAGE);
  });
});

describe('level 6 carry-over', () => {
  const boss = levels.find((l) => l.borrows)!;
  const use = (level: number, messagesUsed: number, solved = true) => ({ level, messagesUsed, solved });

  it('is the last level only', () => {
    expect(levels.filter((l) => l.borrows).map((l) => l.number)).toEqual([levels.length]);
    expect(levelAllowance(levels[0]!, [use(1, 2)])).toEqual({ total: MESSAGES_PER_LEVEL, carried: 0 });
  });
  it('adds the unused messages of each solved level', () => {
    expect(levelAllowance(boss, [use(1, 1), use(2, 5), use(3, 15), use(4, 10), use(5, 12)])).toEqual({ total: BOSS_BASE_MESSAGES + 32, carried: 32 });
  });
  it('adds nothing for unsolved levels, its own row, or an overspent level', () => {
    expect(levelAllowance(boss, [use(1, 2, false), use(boss.number, 3), use(2, 16)])).toEqual({ total: BOSS_BASE_MESSAGES, carried: 0 });
  });
});

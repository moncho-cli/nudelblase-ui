/**
 * Polling schedule proofs: which Bubbles are due, and which must be left alone.
 *
 * These matter because each Bubble talks to its own agent on its own interval.
 * Getting this wrong is not a cosmetic bug — it either floods an agent with
 * overlapping requests, or silently parks a Bubble that should be working.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createBubble } from '../app/src/board/factory.ts';
import { dueBubbleIds, isDue } from '../app/src/board/scheduling.ts';

const T0 = Date.parse('2026-01-01T00:00:00.000Z');
const at = (ms) => new Date(T0 + ms).toISOString();

/** A Bubble with an agent, pinged `ago` ms before `now`. */
function agentBubble({ id = 'b1', pollMs = 3000, lastPingAgo = null, inFlight = false } = {}) {
  const bubble = createBubble({ x: 0, y: 0, config: { agentUri: 'http://localhost:9000/agent', pollMs } });
  bubble.id = id;
  bubble.agent.inFlight = inFlight;
  bubble.agent.lastPingAt = lastPingAgo === null ? null : at(-lastPingAgo);
  return bubble;
}

describe('poll scheduling', () => {
  it('is due immediately when it has never been pinged', () => {
    assert.equal(isDue(agentBubble(), T0, true), true);
  });

  it('waits out its own interval before being due again', () => {
    const bubble = agentBubble({ pollMs: 3000, lastPingAgo: 1000 });
    assert.equal(isDue(bubble, T0, true), false, 'too soon');

    const almost = agentBubble({ pollMs: 3000, lastPingAgo: 2999 });
    assert.equal(isDue(almost, T0, true), false, 'just under the interval');

    const exactly = agentBubble({ pollMs: 3000, lastPingAgo: 3000 });
    assert.equal(isDue(exactly, T0, true), true, 'at the interval');

    const overdue = agentBubble({ pollMs: 3000, lastPingAgo: 60_000 });
    assert.equal(isDue(overdue, T0, true), true, 'long overdue');
  });

  it('never piles a second request onto an agent that is still answering', () => {
    const busy = agentBubble({ pollMs: 100, lastPingAgo: 60_000, inFlight: true });
    assert.equal(isDue(busy, T0, true), false);
  });

  it('ignores a Bubble with no agent or auto-poll off', () => {
    const noAgent = createBubble({ x: 0, y: 0 });
    assert.equal(isDue(noAgent, T0, true), false);

    const manual = agentBubble();
    manual.config.autoPoll = false;
    assert.equal(isDue(manual, T0, true), false);

    const badUrl = agentBubble();
    badUrl.config.agentUri = 'not a url';
    assert.equal(isDue(badUrl, T0, true), false);
  });

  it('stays quiet when polling is switched off board-wide', () => {
    assert.equal(isDue(agentBubble(), T0, false), false);
    assert.deepEqual(dueBubbleIds([agentBubble()], T0, false), []);
  });

  it('does not park a Bubble whose timestamp is in the future', () => {
    // Clock skew, or a hand-edited file: waiting out a negative elapsed time
    // would stop this Bubble from ever polling again.
    const skewed = agentBubble({ pollMs: 3000 });
    skewed.agent.lastPingAt = at(60_000);
    assert.equal(isDue(skewed, T0, true), true);

    const nonsense = agentBubble({ pollMs: 3000 });
    nonsense.agent.lastPingAt = 'not a date';
    assert.equal(isDue(nonsense, T0, true), true);
  });

  it('reports every due Bubble in board order, independently per interval', () => {
    const fast = agentBubble({ id: 'fast', pollMs: 1000, lastPingAgo: 1200 });
    const slow = agentBubble({ id: 'slow', pollMs: 60_000, lastPingAgo: 1200 });
    const fresh = agentBubble({ id: 'fresh', pollMs: 1000, lastPingAgo: 0 });

    assert.deepEqual(dueBubbleIds([fast, slow, fresh], T0), ['fast']);
    assert.deepEqual(dueBubbleIds([slow, fast, fresh], T0), ['fast'], 'order follows the board');
  });
});

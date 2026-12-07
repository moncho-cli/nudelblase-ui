# Polling schedule

Each Bubble is pinged on its own timetable, decided by
`app/src/board/scheduling.ts#isDue`.

This lives in its own module rather than inside the React hook so the rule can be proven
without a DOM — and because the rule is the part that misbehaves when it is wrong.

## The rules

| Condition | Due? |
| --- | --- |
| No usable `agentUri`, or `autoPoll` off | No |
| A request already in flight | No |
| Never pinged before | Yes, immediately |
| `pollMs` elapsed since the last ping | Yes |
| Otherwise | No |

**`pollMs` is floored at 250 ms** (`app/src/board/scheduling.ts#isDue`, the protocol's
`nudelblase/model.ts#POLL_FLOOR_MS`). A document or a hand-edit that names a shorter interval
is clamped **up**, never honoured: four requests a second is already abusive, and `PROTOCOL.md`
§12 puts the obligation to police it on the holder rather than trusting the document. The
clamp lives here rather than at the config field so it holds however the value arrived.

**A Bubble is never pinged while its own request is in flight.** This is the rule that
matters most: `pollMs` is short (seconds) and an agent may take longer than that to
answer. Without this, a slow agent would accumulate overlapping requests until it fell
over — and since every answer is merged, the replies would arrive out of order and the
transcript would interleave.

**A timestamp in the future is treated as due**, not as "wait". Clock skew, or a
hand-edited board file, could otherwise park a Bubble forever with an interval that never
elapses. Failing toward polling is the safe direction: the cost is one extra request, and
the alternative is a Bubble that silently stops working.

## Why per-Bubble and not one board-wide interval

Every Bubble names its own agent and its own `pollMs`. A board-wide tick would have to
either poll everything at the rate of the fastest Bubble — hammering a slow agent — or at
the rate of the slowest, starving a fast one. Independent schedules also mean a Bubble
whose agent is down does not slow the Bubbles whose agents are healthy, and the board can
hold an agent polled every second beside one polled once a minute.

`app/src/board/scheduling.ts#dueBubbleIds` returns every due Bubble in board order, so
the order requests go out is stable rather than dependent on object iteration.

## Proven by

`tests/agent-scheduling.test.mjs`.

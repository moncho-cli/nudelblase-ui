import { useEffect, useMemo, useRef, useState } from 'react';

import { runDuePings } from './agentLoop.ts';
import { assetBytes } from './assetFetch.ts';
import { clearSentQueryContent, mergeQueryAnswers, pingAgent } from './merge.ts';
import { answerQueries, type ReadBytesResult } from './queryAnswer.ts';
import { dueBubbleIds } from './scheduling.ts';
import type { BoardController } from './useBoard.ts';
import type { Bubble } from './model.ts';

/**
 * Read the bytes behind a `uri` an agent asked for, so §6.1 can answer with them.
 *
 * It goes through `assetBytes`, which is the board's one reader: it resolves the URI against the
 * serving peer's origin, keeps a token off the URL, and spends the browser cache §5.3's digest
 * keys. Reading the URI any other way would be a second answer to a question already answered.
 */
async function readAssetBytes(
  bubble: Bubble,
  uri: string,
  token: string | undefined,
): Promise<ReadBytesResult | null> {
  // §6.1: a `sha256:` uri names bytes the holder already holds. The route for them is the
  // holder's own content route, which is what an asset carrying that digest resolves to.
  const asset = bubble.assets.find((held) => held.uri === uri);
  const entry = await assetBytes({ uri, source: asset?.source ?? 'holder', id: asset?.id }, bubble, token);
  if (!entry) return null;
  return { bytes: new Uint8Array(await entry.blob.arrayBuffer()), contentType: entry.mediaType };
}

/**
 * The agent heartbeat.
 *
 * Every Bubble with `config.agentUri` and `config.autoPoll` is POSTed to its own
 * agent once per `config.pollMs`, and the reply is merged back into that Bubble
 * only. Each Bubble is therefore free to point at a different agent — local or
 * remote — and a slow or dead one never blocks the others.
 *
 * Polling is per-Bubble and independent, driven off the last ping time rather
 * than a global interval, so a Bubble whose agent takes 10s to answer is not
 * asked again while its request is still open.
 *
 * The loop itself is `app/src/board/agentLoop.ts`, which is pure: this hook owns only
 * the heartbeat that makes a Bubble become due on time and the two refs the loop needs.
 * Splitting them is what lets "nothing is asked twice at once" and "no answer is
 * abandoned" be proved without a DOM — see that module for why the second one matters.
 */
export interface AgentActivity {
  /** Bubbles currently waiting on an agent, for the status chip. */
  inFlight: number;
}

export function useAgentPolling(controller: BoardController, enabled = true): AgentActivity {
  const { state, dispatch } = controller;
  const [tick, setTick] = useState(0);

  /**
   * Whether this hook is still on the page.
   *
   * The reply of an in-flight request must survive the *due set* changing under it, and
   * a cleanup keyed on the signature would drop precisely that reply: dispatching
   * `agentStart` takes the Bubble out of the due set, so the effect re-runs on the very
   * tick it started a request. Only an unmount cancels — and the flag is re-armed on
   * mount, because StrictMode invokes an effect twice and a flag that stayed false after
   * the first cleanup would silence the board in dev while working in the built view.
   */
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /**
   * The Bubbles with a request open right now.
   *
   * `agent.inFlight` is the document's record of the same thing, but it only becomes
   * true on the next render, so it cannot stop a second request dispatched within one
   * commit — which is what StrictMode's double-invoked effect attempts. This ref is the
   * commit-time guard; the flag stays the board's record of the exchange.
   */
  const pendingRef = useRef(new Set<string>());

  // A single coarse heartbeat; per-Bubble due-ness is decided below.
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => setTick((n) => n + 1), 500);
    return () => clearInterval(timer);
  }, [enabled]);

  // `tick` is what re-evaluates due-ness: the heartbeat advances it every
  // 500ms, and this memo reads it so a Bubble becomes due on time even though
  // nothing in the document changed. The rule itself lives in `scheduling.ts`.
  const signature = useMemo(() => {
    void tick;
    return dueBubbleIds(state.board.objects, Date.now(), enabled).join(',');
  }, [enabled, state.board.objects, tick]);

  /**
   * The §9 credential for one Bubble: its own token, else the board-wide one.
   *
   * A token stored for this Bubble wins; otherwise the board-wide one stands in, which is what
   * spares the same token being pasted into every card. Both are published under keys no Bubble
   * id can be (`api/agent-tokens.js#isAgentId`), and in proxy mode the server spends the
   * credential itself, so the page passes none — a view that sent it anyway would be sending a
   * secret the server already holds, over a connection nobody asked it to open.
   */
  const tokenFor = (bubble: Bubble): string | undefined =>
    controller.transport === 'direct'
      ? controller.agentTokens[bubble.id] ?? controller.agentTokens.env
      : undefined;

  useEffect(() => {
    if (!signature) return;

    // §6.3: the `content` a previous poll carried has been delivered, so the bytes are dropped
    // before the next one. Done at the top of a poll, rather than when an answer is written,
    // because only the poll that goes out is a delivery.
    for (const bubble of state.board.objects) {
      if (clearSentQueryContent(bubble) !== bubble) dispatch({ type: 'queryContentSent', id: bubble.id });
    }

    void runDuePings(state.board.objects, Date.now(), enabled, {
      ping: async (bubble) => {
        // §6: answer what the agent asked *before* sending, and send the **answered** bubble, so
        // the answers ride this very poll. The holder is the one making the request — that is the
        // whole point of the piggyback — and an answer that waited for the next interval would
        // leave the agent idle for one poll per question it asked.
        let outgoing = bubble;
        try {
          const answers = await answerQueries(bubble, state.board.looseAssets, {
            readBytes: (uri) => readAssetBytes(bubble, uri, tokenFor(bubble)),
          });
          if (answers.length > 0) {
            outgoing = mergeQueryAnswers(bubble, answers);
            // Dispatched too, so the document the user sees already holds the answer: the merged
            // `outgoing` is what goes on the wire, and this is what makes the two agree.
            dispatch({ type: 'queryAnswers', id: bubble.id, answers });
          }
        } catch {
          // An answer that could not be worked out is not a reason to fail the poll: the query
          // stays `requested`, and the next tick tries again.
        }

        return pingAgent(outgoing, {
          transport: controller.transport,
          // Direct mode needs the credential in the page to put it in the header; proxy mode
          // passes none and lets the server attach its own (`app/src/board/merge.ts#pingAgent`).
          token: tokenFor(bubble),
        });
      },
      dispatch,
      pending: pendingRef.current,
      mounted: () => mountedRef.current,
    });
    // Deliberately keyed on the signature, not the whole board: editing an
    // unrelated Bubble must not restart in-flight requests.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, dispatch]);

  return {
    inFlight: state.board.objects.filter((bubble) => bubble.agent.inFlight).length,
  };
}

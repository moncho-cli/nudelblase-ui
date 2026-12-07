import { useEffect, useState } from 'react';

import { Markdown } from './Markdown.tsx';

/**
 * A text or markdown asset, shown as a **widget that displays its contents**.
 *
 * The alternative — and what every other kind gets — is a tile with an icon and a name.
 * That is right for a picture, which says what it is by being drawn, and wrong for a
 * document, where the name is the one thing that is *not* the content. So a `text` asset
 * fetches its own bytes and renders them.
 *
 * The fetch is deferred until `active`. A ring is drawn at every zoom level and a
 * Bubble's assets mount whenever the Bubble is on screen, so fetching on mount would mean
 * a document per asset per Bubble, for widgets too small to read. `active` is the view's
 * way of saying "this one is big enough to be looked at", which is the same condition as
 * "worth the bytes".
 *
 * The markup is built by `app/src/board/Markdown.tsx`, which is the board's one markdown
 * renderer and is shared with the conversation. It walks a parse tree into React elements,
 * so text from another peer is escaped rather than injected.
 */

interface TextWidgetProps {
  /** Where the bytes are. Fetched on demand, never inlined into the document. */
  url: string;
  /** Whether to fetch at all — that is, whether this is big enough to be read. */
  active: boolean;
  /**
   * Bytes the caller already holds, which are the ones to show instead of fetching afresh.
   *
   * An agent asset the board could not classify is fetched to find out what it is, and those
   * same bytes are the document: re-fetching them here would ask the peer twice for one file,
   * and would show nothing at all on a board whose credential the first fetch already spent.
   */
  blob?: Blob | null;
}

/** How much text a 4x widget shows before it stops being a widget and starts scrolling. */
const MAX_CHARS = 8000;

/** The largest response we will render, so a huge file cannot hang the tab. */
const MAX_BYTES = 512 * 1024;

export function TextWidget({ url, active, blob }: TextWidgetProps) {
  const [state, setState] = useState<
    { status: 'idle' | 'loading' } | { status: 'ready'; text: string } | { status: 'failed'; reason: string }
  >({ status: 'idle' });

  useEffect(() => {
    if (!active) return;

    // The bytes are already in hand, so there is nothing to fetch and nothing to abandon —
    // this is the path a peeked agent asset takes, and it is also what makes a reload show
    // the document from the store rather than asking the peer again.
    if (blob) {
      let live = true;
      setState({ status: 'loading' });
      void blob.text().then((text) => {
        if (live) {
          setState({
            status: 'ready',
            text: text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}\n\n… (truncated)` : text,
          });
        }
      });
      return () => {
        live = false;
      };
    }

    if (!url) return;

    // The fetch is abandoned when the widget goes inactive or the URL changes, so a pan
    // that resizes a dozen widgets does not leave a dozen responses to arrive into state
    // that no longer exists.
    const controller = new AbortController();
    setState({ status: 'loading' });

    fetch(url, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const text = await response.text();
        // Truncated rather than refused: a document too big to show is still worth
        // showing the start of, and the marker says why it ends.
        setState({
          status: 'ready',
          text: text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}\n\n… (truncated)` : text,
        });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setState({ status: 'failed', reason: String((error as Error)?.message ?? error) });
      });

    return () => controller.abort();
  }, [active, url, blob]);

  if (!active) {
    // Big enough to be read is the condition for fetching, so at any smaller size this
    // shows the same glyph every other kind does — and says nothing about a document
    // nobody asked to see.
    return <span className="asset__glyph">txt</span>;
  }

  if (state.status === 'failed') {
    // A document that cannot be fetched says so. Silently rendering nothing would look
    // exactly like a document that is empty, and the difference matters to a demo.
    return (
      <span className="md__status md__status--bad" title={state.reason}>
        unreachable
      </span>
    );
  }

  if (state.status !== 'ready') {
    return <span className="md__status">loading…</span>;
  }

  return <Markdown source={state.text.slice(0, MAX_BYTES)} />;
}

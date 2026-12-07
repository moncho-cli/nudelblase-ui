import { useEffect, useState } from 'react';

import { parseMarkdown, type Block, type Inline } from './markdown.ts';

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
 * Nothing here builds HTML. `parseMarkdown` returns a tree and this walks it into React
 * elements, so the text is escaped by React rather than injected — which is what makes it
 * safe to render a document that arrived from another peer.
 */

interface TextWidgetProps {
  /** Where the bytes are. Fetched on demand, never inlined into the document. */
  url: string;
  /** Whether to fetch at all — that is, whether this is big enough to be read. */
  active: boolean;
}

/** How much text a 4x widget shows before it stops being a widget and starts scrolling. */
const MAX_CHARS = 8000;

/** The largest response we will render, so a huge file cannot hang the tab. */
const MAX_BYTES = 512 * 1024;

function InlineRun({ node }: { node: Inline }) {
  switch (node.type) {
    case 'code':
      return <code className="md__code">{node.value}</code>;
    case 'strong':
      return <strong>{node.value}</strong>;
    case 'em':
      return <em>{node.value}</em>;
    case 'link':
      // `rel` and `target` together: the href is already scheme-checked, and a document
      // opened from another peer must not get a handle on this window.
      return (
        <a href={node.href} target="_blank" rel="noreferrer noopener">
          {node.value}
        </a>
      );
    default:
      return <>{node.value}</>;
  }
}

function Inline({ nodes }: { nodes: Inline[] }) {
  return (
    <>
      {nodes.map((node, index) => (
        <InlineRun key={index} node={node} />
      ))}
    </>
  );
}

function Blocks({ blocks }: { blocks: Block[] }) {
  return (
    <>
      {blocks.map((block, index) => {
        switch (block.type) {
          case 'heading': {
            const Tag = `h${block.level}` as 'h1' | 'h2' | 'h3';
            return (
              <Tag key={index} className="md__heading">
                <Inline nodes={block.inline} />
              </Tag>
            );
          }
          case 'list':
            return block.ordered ? (
              <ol key={index} className="md__list">
                {block.items.map((item, itemIndex) => (
                  <li key={itemIndex}>
                    <Inline nodes={item} />
                  </li>
                ))}
              </ol>
            ) : (
              <ul key={index} className="md__list">
                {block.items.map((item, itemIndex) => (
                  <li key={itemIndex}>
                    <Inline nodes={item} />
                  </li>
                ))}
              </ul>
            );
          case 'code':
            return (
              <pre key={index} className="md__pre">
                <code>{block.text}</code>
              </pre>
            );
          case 'quote':
            return (
              <blockquote key={index} className="md__quote">
                <Inline nodes={block.inline} />
              </blockquote>
            );
          case 'rule':
            return <hr key={index} className="md__rule" />;
          default:
            return (
              <p key={index} className="md__p">
                <Inline nodes={block.inline} />
              </p>
            );
        }
      })}
    </>
  );
}

export function TextWidget({ url, active }: TextWidgetProps) {
  const [state, setState] = useState<
    { status: 'idle' | 'loading' } | { status: 'ready'; text: string } | { status: 'failed'; reason: string }
  >({ status: 'idle' });

  useEffect(() => {
    if (!active || !url) return;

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
  }, [active, url]);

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

  const text = state.text.slice(0, MAX_BYTES);
  return (
    <div className="md">
      <Blocks blocks={parseMarkdown(text)} />
    </div>
  );
}

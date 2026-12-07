import { parseMarkdown, type Block, type Inline as InlineNode } from './markdown.ts';

/**
 * A parsed markdown tree, walked into React elements.
 *
 * There is exactly one renderer for the whole board, and it is here. Two things use it — a
 * `text` asset, which shows a document's own bytes, and a conversation line, which shows
 * markdown an agent wrote — and they differ in *where* the text came from, not in how a
 * heading or a list should look. A second renderer would be a second answer to that.
 *
 * Every value below is placed as a React child, never as raw markup: `markdown.ts` returns a
 * tree and this walks it into elements, so the text is escaped by construction. That is what
 * makes it safe to render text from another peer — an agent's message is exactly that — and
 * it is why nothing here has to sanitise an HTML string.
 */

function InlineRun({ node }: { node: InlineNode }) {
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

function Inline({ nodes }: { nodes: InlineNode[] }) {
  return (
    <>
      {nodes.map((node, index) => (
        <InlineRun key={index} node={node} />
      ))}
    </>
  );
}

export function Blocks({ blocks }: { blocks: Block[] }) {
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

/**
 * A markdown string, rendered.
 *
 * `className` is the container: a `text` asset wants `.md`, which fills and scrolls a tile,
 * and a message wants `.md--msg`, which is as tall as its content and selectable. The block
 * classes inside are the same either way, so a heading looks like a heading wherever it is
 * drawn.
 */
export function Markdown({ source, className = 'md' }: { source: string; className?: string }) {
  return (
    <div className={className}>
      <Blocks blocks={parseMarkdown(source)} />
    </div>
  );
}

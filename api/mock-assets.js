/**
 * The mock assets: the bytes a mock path produces.
 *
 * A path states *what* its asset shows (`app/src/board/mockPaths.ts#MockFigure`) and
 * this module turns that into a picture. The split is the point: ten paths describe
 * themselves in numbers, one renderer draws all ten, and changing how a chart looks
 * is a change in one place rather than in every path.
 *
 * ## Why the figure varies, but not at random
 *
 * An asset a real agent produced is about *your* message, so two different messages
 * must not hand back the identical picture — a demo where the chart is always the
 * same is a demo of a broken agent. The variation is therefore a function of the
 * seed, which is a function of the message: the same words redraw the same chart,
 * and a repaint or a reload never shuffles the picture under the user. A `Math.random`
 * call would give the opposite of both.
 *
 * ## Why the server serves the bytes
 *
 * An asset is its `uri`, and whoever creates one serves it
 * (`nudelblase/protocol.ts#CHANNELS`). The mock agent is the creator, so this is the
 * module its asset route reads; the view only ever resolves the URI it was handed.
 */
import { brief, renderTemplate, seedFrom } from '../app/src/board/mockPaths.ts';

/** The picture's own canvas. Small on purpose: it is a tile, not a poster. */
const WIDTH = 260;
const HEIGHT = 170;
const PLOT = { left: 20, right: 240, top: 40, bottom: 138 };
const INK = '#e7e9f0';
const DIM = '#8e919c';
const BACKDROP = '#1b1d24';

/** Round for a compact document — a figure does not need sub-pixel precision. */
const n = (value) => Math.round(value * 10) / 10;

function escapeXml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * A deterministic pseudo-random in [0, 1) from a seed and a position.
 *
 * Not a generator with state, deliberately: the jitter of the fifth point must not
 * depend on how many points came before it, or a path with a longer series would draw
 * a differently-shaped one.
 */
function rand(seed, index) {
  let hash = Math.imul(seed ^ (index + 1), 0x27d4eb2d);
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  return (hash >>> 0) / 4294967296;
}

/** The series, nudged about its stated values, kept inside the plot. */
function jitter(points, seed, spread = 0.13) {
  return points.map((value, index) => {
    const nudge = (rand(seed, index * 7 + 3) - 0.5) * 2 * spread;
    return Math.min(1, Math.max(0.03, value + nudge));
  });
}

/** The x of point `index` of `count`, spread evenly across the plot. */
function pointX(index, count) {
  if (count <= 1) return (PLOT.left + PLOT.right) / 2;
  return PLOT.left + ((PLOT.right - PLOT.left) * index) / (count - 1);
}

/** The y of a 0…1 value, with 0 at the baseline. */
function pointY(value) {
  return PLOT.bottom - value * (PLOT.bottom - PLOT.top);
}

/** Three quiet rules behind the data, so the plot reads as a measured space. */
function gridlines() {
  return [0, 0.5, 1]
    .map((step) => {
      const y = n(pointY(step));
      return `<line x1="${PLOT.left}" y1="${y}" x2="${PLOT.right}" y2="${y}" stroke="${DIM}" stroke-width="0.5" opacity="0.18"/>`;
    })
    .join('');
}

const dots = (values, color) =>
  values
    .map((value, index) => `<circle cx="${n(pointX(index, values.length))}" cy="${n(pointY(value))}" r="3.2" fill="${color}"/>`)
    .join('');

function line(values, color) {
  const path = values.map((value, index) => `${n(pointX(index, values.length))},${n(pointY(value))}`).join(' ');
  const area = `${PLOT.left},${PLOT.bottom} ${path} ${PLOT.right},${PLOT.bottom}`;
  return [
    `<polygon points="${area}" fill="${color}" opacity="0.16"/>`,
    `<polyline points="${path}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`,
    dots(values, color),
  ].join('');
}

function bars(values, color) {
  const slot = (PLOT.right - PLOT.left) / values.length;
  const width = Math.max(3, slot * 0.6);
  return values
    .map((value, index) => {
      const x = n(PLOT.left + slot * index + (slot - width) / 2);
      const y = n(pointY(value));
      return `<rect x="${x}" y="${y}" width="${n(width)}" height="${n(PLOT.bottom - y)}" rx="2" fill="${color}" opacity="${index === values.length - 1 ? 1 : 0.72}"/>`;
    })
    .join('');
}

function scatter(values, color) {
  // A straight least-squares line, so "off the trend" means what it says.
  const count = values.length;
  const meanX = (count - 1) / 2;
  const meanY = values.reduce((sum, value) => sum + value, 0) / count;
  let top = 0;
  let bottom = 0;
  values.forEach((value, index) => {
    top += (index - meanX) * (value - meanY);
    bottom += (index - meanX) ** 2;
  });
  const slope = bottom === 0 ? 0 : top / bottom;
  const at = (index) => Math.min(1, Math.max(0, meanY + slope * (index - meanX)));
  const trend = `<polyline points="${n(PLOT.left)},${n(pointY(at(0)))} ${n(PLOT.right)},${n(pointY(at(count - 1)))}" fill="none" stroke="${DIM}" stroke-width="1.2" stroke-dasharray="4 3" opacity="0.7"/>`;
  return `${trend}${
    values
      .map((value, index) => {
        const off = Math.abs(value - at(index)) > 0.18;
        return `<circle cx="${n(pointX(index, count))}" cy="${n(pointY(value))}" r="${off ? 5 : 3.2}" fill="${off ? '#f6ad55' : color}" opacity="${off ? 1 : 0.85}"/>`;
      })
      .join('')
  }`;
}

function steps(values, color) {
  const path = values
    .map((value, index) => {
      const x = n(pointX(index, values.length));
      const y = n(pointY(value));
      return index === 0 ? `${x},${y}` : `${x},${n(pointY(values[index - 1]))} ${x},${y}`;
    })
    .join(' ');
  return [
    `<polyline points="${path}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round"/>`,
    dots(values, color),
  ].join('');
}

/** A single score, because a mood is one number and a line would imply a series. */
function gauge(values, color) {
  const value = values[0] ?? 0.5;
  const cx = (PLOT.left + PLOT.right) / 2;
  const cy = PLOT.bottom;
  const radius = 66;
  const angle = Math.PI * (1 - value);
  const tipX = cx + Math.cos(angle) * radius;
  const tipY = cy - Math.sin(angle) * radius;
  const arc = `M ${cx - radius} ${cy} A ${radius} ${radius} 0 0 1 ${cx + radius} ${cy}`;
  const filled = `M ${cx - radius} ${cy} A ${radius} ${radius} 0 0 1 ${n(tipX)} ${n(tipY)}`;
  return [
    `<path d="${arc}" fill="none" stroke="${DIM}" stroke-width="8" opacity="0.22" stroke-linecap="round"/>`,
    `<path d="${filled}" fill="none" stroke="${color}" stroke-width="8" stroke-linecap="round"/>`,
    `<line x1="${cx}" y1="${cy}" x2="${n(tipX)}" y2="${n(tipY)}" stroke="${INK}" stroke-width="2.5" stroke-linecap="round"/>`,
    `<circle cx="${cx}" cy="${cy}" r="5" fill="${INK}"/>`,
    `<text x="${cx}" y="${cy - 18}" fill="${color}" font-family="sans-serif" font-size="20" font-weight="600" text-anchor="middle">${Math.round(value * 100)}</text>`,
  ].join('');
}

const RENDERERS = { line, bars, scatter, steps, gauge };

/**
 * One figure as an SVG. `seed` decides the variation, so the same seed draws the
 * same picture — see the note at the top on why that matters.
 */
export function renderFigure(figure, { seed = 0 } = {}) {
  const values = jitter(figure.points ?? [], seed);
  const draw = RENDERERS[figure.style] ?? line;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">`,
    `<rect width="${WIDTH}" height="${HEIGHT}" rx="12" fill="${BACKDROP}"/>`,
    `<text x="${PLOT.left}" y="24" fill="${DIM}" font-family="sans-serif" font-size="11">${escapeXml(figure.caption)}</text>`,
    gridlines(),
    draw(values, figure.accent),
    '</svg>',
  ].join('');
}

/**
 * A document asset, with the placeholders filled.
 *
 * The words are the point here — a review that did not say what was reported would be
 * a template with a hole in it — so the message travels in the asset's URI rather than
 * being lost at merge time.
 */
export function renderDocument(spec, { said = '', turn = 1 } = {}) {
  return renderTemplate(spec.body ?? '# Nothing to report\n', { said: brief(said, 72), turn });
}

/**
 * The media type for a path's asset.
 *
 * Apart from the bytes so the asset route can answer a `HEAD` — and set a correct
 * `content-type` — without drawing a picture it is about to throw away.
 */
export function mockAssetMediaType(path) {
  return path.asset.kind === 'text'
    ? 'text/markdown; charset=utf-8'
    : 'image/svg+xml; charset=utf-8';
}

/**
 * The bytes for one path's asset, with the media type they must be served as.
 *
 * The two are returned together because they cannot be decided apart: a route that
 * guessed one from the other would serve a markdown document as an image the first
 * time a path's kind and slug disagreed.
 */
export function renderMockAsset(path, { turn = 1, said = '' } = {}) {
  const spec = path.asset;
  if (spec.kind === 'text') {
    return { mediaType: mockAssetMediaType(path), body: renderDocument(spec, { turn, said }) };
  }
  // The seed is a function of the message *and* the turn, so a second question redraws
  // a different picture while a second poll of the first one redraws the same.
  const seed = seedFrom(`${said}\u0000${turn}`);
  // A path that states no figure still has to produce something a view can draw, and
  // an empty plot labelled with the asset's own name is honest about what it is.
  const figure = spec.figure ?? { style: 'line', caption: spec.label, points: [0.3, 0.5, 0.4, 0.72], accent: '#6f8cff' };
  return { mediaType: mockAssetMediaType(path), body: renderFigure(figure, { seed }) };
}

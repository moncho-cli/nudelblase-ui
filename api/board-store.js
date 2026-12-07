import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

// The document shape is defined once, in the model, and the server imports it
// rather than restating it: two copies of a shape drift, and the server's copy
// is the one nobody looks at. Node strips the types, exactly as the tests do.
import { emptyBoard, normalizeBoard } from '../app/src/board/factory.ts';

// Overridable so the test suite can point at a scratch file instead of writing
// into the real board. The default is the repo's own `data/` directory.
const DATA_FILE = process.env.BLACKBOARD_DATA_FILE ?? join(process.cwd(), 'data', 'board.json');

/**
 * The board the server starts from. Derived from the model so a cold start and
 * a saved board are the same shape, and so a field added to the model appears
 * here without anyone remembering to add it twice.
 */
export function emptyBoardDocument() {
  return emptyBoard();
}

/**
 * Read the stored board, falling back to an empty one on a cold start.
 * Whatever comes off disk is put through the model's normaliser, so a file
 * written by an older build or edited by hand is served in the current shape
 * instead of handing a partial document to the view.
 */
export async function readBoard() {
  try {
    const raw = await readFile(DATA_FILE, 'utf8');
    return normalizeBoard(JSON.parse(raw));
  } catch (error) {
    if (error.code === 'ENOENT') return emptyBoardDocument();
    if (error instanceof SyntaxError) {
      // A corrupt file must not take the board down; start clean and say so.
      console.error(`board file is not valid JSON, starting empty: ${error.message}`);
      return emptyBoardDocument();
    }
    throw error;
  }
}

/** Persist the board document, creating the data directory on first write. */
export async function writeBoard(board) {
  await mkdir(dirname(DATA_FILE), { recursive: true });
  const payload = JSON.stringify(normalizeBoard(board), null, 2);
  await writeFile(DATA_FILE, payload, 'utf8');
  return { bytes: Buffer.byteLength(payload) };
}

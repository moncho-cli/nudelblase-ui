import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';

import { normalizeBoard } from './factory.ts';
import { acceptableVersion } from '../../../nudelblase/protocol.ts';
import { lodFor, type Board } from './model.ts';
import { boardReducer, type BoardAction, type BoardState } from './store.ts';

const INITIAL: BoardState = {
  board: normalizeBoard(undefined),
  selectedId: null,
  lod: 'full',
};

export interface BoardController {
  state: BoardState;
  dispatch: React.Dispatch<BoardAction>;
  /** 'loading' until the stored board has been fetched, then 'ready' or 'error'. */
  status: 'loading' | 'ready' | 'error';
  error: string | null;
  /** True while an autosave is in flight, for the status chip. */
  saving: boolean;
  reload: () => void;
}

const SAVE_DEBOUNCE_MS = 600;

/**
 * Owns the board document.
 *
 * The document is loaded once from the server and autosaved back, debounced so
 * dragging a Bubble does not fire a request per mouse move. The browser stays
 * the authority while you are working — the server is the durable copy — which
 * is why a failed save surfaces a warning rather than reverting your edits.
 */
export function useBoard(): BoardController {
  const [state, dispatch] = useReducer(boardReducer, INITIAL);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);

  const boardRef = useRef<Board>(state.board);
  boardRef.current = state.board;

  const loadedRef = useRef(false);

  const load = useCallback(async () => {
    setStatus('loading');
    setError(null);
    try {
      const response = await fetch('/api/board');
      if (!response.ok) throw new Error(`board fetch failed: ${response.status}`);
        const loaded = normalizeBoard(await response.json());
        // The stored copy is a peer's document too, so its version is checked on
        // receipt rather than trusted. A foreign major is refused outright: the
        // shape may have changed in a way this build would misread, and the board
        // is better off saying so than quietly reinterpreting the user's work.
        for (const nudelblase of loaded.objects) {
          const verdict = acceptableVersion(nudelblase.version);
          if (!verdict.ok) throw new Error(verdict.reason ?? 'incompatible nudelblase');
        }
        const board = loaded;
        loadedRef.current = true;
      dispatch({ type: 'replace', board });
      setStatus('ready');
    } catch (cause) {
      // A board that will not load is still usable: you keep working locally
      // and the autosave below re-establishes the server copy on the next edit.
      loadedRef.current = true;
      setStatus('error');
      setError(String((cause as Error)?.message ?? cause));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, reloadToken]);

  // Autosave. Skips the render that follows the load itself, so opening the
  // board is not immediately an overwrite.
  const lastSavedRef = useRef<Board | null>(null);
  useEffect(() => {
    if (!loadedRef.current) return;
    if (lastSavedRef.current === null) {
      lastSavedRef.current = state.board;
      return;
    }
    if (lastSavedRef.current === state.board) return;

    const board = state.board;
    const timer = setTimeout(async () => {
      setSaving(true);
      try {
        const response = await fetch('/api/board', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(board),
        });
        if (!response.ok) throw new Error(`save failed: ${response.status}`);
        lastSavedRef.current = board;
        setError(null);
      } catch (cause) {
        setError(String((cause as Error)?.message ?? cause));
      } finally {
        setSaving(false);
      }
    }, SAVE_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [state.board]);

  const reload = useCallback(() => setReloadToken((n) => n + 1), []);

  // Level of detail is derived from the camera, never set by hand.
  const derived = useMemo<BoardState>(
    () => ({ ...state, lod: lodFor(state.board.camera.zoom) }),
    [state],
  );

  return { state: derived, dispatch, status, error, saving, reload };
}

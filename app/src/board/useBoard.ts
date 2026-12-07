import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';

import { normalizeBoard } from './factory.ts';
import { loadAgentTokens } from './agentTokenStore.ts';
import { isSaveableChange, loadGrantsWrite } from './autosave.ts';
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
  /**
   * Whether this server serves the scripted mock paths (`api/server.js#mocksEnabled`).
   *
   * The server owns the switch, so the view reads it rather than re-deriving it: a view
   * that guessed could assign a new Bubble a mock path the server refuses to serve, and
   * the Bubble would sit answering nothing. Until the answer arrives it is `false`, which
   * is the safe direction — it means "do not reach for a mock" rather than the reverse.
   */
  mocks: boolean;
  /**
   * The agent a new Bubble should point at, from `BLACKBOARD_AGENT_URL`, or `''`.
   *
   * Read from the same config answer as `mocks`, because the same rule applies: the server
   * owns what a new Bubble is born as, and a view that guessed could point one at an agent
   * that is not there. `''` means "no default", which is what makes a Bubble blank rather
   * than pointed at something nobody configured.
   */
  agentUrl: string;
  /**
   * Whether an agent token is set once for the whole board (`BLACKBOARD_AGENT_TOKEN`).
   *
   * A boolean and never the value, for the same reason the card can only ever say *set*
   * (`api/agent-tokens.js#envAgentToken`). It lets the card say the environment covers this
   * Bubble, rather than looking like a Bubble with no credential at all.
   */
  agentToken: boolean;
  /**
   * Whether this server sends agent tokens over plaintext http to non-loopback hosts.
   *
   * A dev-only escape hatch from `PROTOCOL.md` §12 (`api/server.js#insecureAgentAuthAllowed`),
   * read here so the board can warn while it is on. It is a warning and not a refusal: the
   * server has already decided, and a view that silently dropped the token would be a second,
   * invisible rule rather than the one honest note that says the guarantee is currently off.
   */
  insecureAgentAuth: boolean;
  /**
   * Who makes the agent request: the page (direct, the default) or the server (proxy).
   *
   * The server owns the choice (`api/server.js#agentTransport`) because it decides whether the
   * page is served the token values it needs to send the header. The view only acts on it.
   */
  transport: 'direct' | 'proxy';
  /**
   * The token values the page may use, by Bubble id, plus the board-wide one under `env`.
   *
   * Empty in proxy mode, where the server spends the credential and the page is never told it
   * (`app/src/board/agentTokenStore.ts#loadAgentTokens`). In direct mode the page must send the
   * header, so it must hold the value — the deliberate cost of that transport.
   */
  agentTokens: Record<string, string>;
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
  const [mocks, setMocks] = useState(false);
  const [agentUrl, setAgentUrl] = useState('');
  const [agentToken, setAgentToken] = useState(false);
  const [insecureAgentAuth, setInsecureAgentAuth] = useState(false);
  const [transport, setTransport] = useState<'direct' | 'proxy'>('direct');
  const [agentTokens, setAgentTokens] = useState<Record<string, string>>({});
  const [reloadToken, setReloadToken] = useState(0);

  const boardRef = useRef<Board>(state.board);
  boardRef.current = state.board;

  const loadedRef = useRef<boolean>(loadGrantsWrite('pending'));

  // What the server says a new Bubble should be born as: whether the demo is served, which
  // agent URL to point at, and whether a board-wide token is set. Read once, beside the board
  // itself, and deliberately not fatal when it fails: an unreachable config route is not a
  // broken board, and the safe reading — no mocks, no default agent — is what the defaults
  // already say, so a Bubble is blank rather than pointed at something nobody configured.
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const response = await fetch('/api/config');
        if (!response.ok) return;
        const config = await response.json();
        if (live) {
          setMocks(Boolean(config?.mocks));
          setAgentUrl(typeof config?.agentUrl === 'string' ? config.agentUrl : '');
          setAgentToken(Boolean(config?.agentToken));
          setInsecureAgentAuth(Boolean(config?.insecureAgentAuth));
          setTransport(config?.transport === 'proxy' ? 'proxy' : 'direct');
          // Direct mode needs the token values in the page to send the header; proxy mode gets
          // an empty object and the server spends the credential instead.
          if (config?.transport === 'proxy') setAgentTokens({});
          else setAgentTokens(await loadAgentTokens());
        }
      } catch {
        // Leave the demo off rather than guess; see the `mocks` field for why that is safe.
      }
    })();
    return () => {
      live = false;
    };
  }, [reloadToken]);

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
        loadedRef.current = loadGrantsWrite('loaded');
      dispatch({ type: 'replace', board });
      setStatus('ready');
    } catch (cause) {
      // A board that will not load is **not** replaced. Arming the autosave here would PUT
      // whatever is in memory over the stored document — and after a failed load what is in
      // memory is the empty starting board, because nothing was read. So one refused document
      // plus one later edit destroyed the good one: this is the path that emptied
      // `data/board.json` when a stored `1.2.0` nudelblase met a build that had become `0.1.0`.
      //
      // Leaving the flag false is the safe direction and not a mute cell: the error is shown,
      // and the board is still usable locally — it simply does not get to overwrite a document
      // it could not read. Refusing to save is recoverable; overwriting is not.
        loadedRef.current = loadGrantsWrite('refused');
      setStatus('error');
      setError(String((cause as Error)?.message ?? cause));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, reloadToken]);

  // Autosave. `loadedRef` is the licence to write: it is set only once the stored document has
  // been read, so a load that failed cannot be followed by an overwrite of it. The skip below
  // stops the render that follows a successful load from being an immediate rewrite.
  const lastSavedRef = useRef<Board | null>(null);
  useEffect(() => {
    if (!loadedRef.current) return;
    if (lastSavedRef.current === null) {
      lastSavedRef.current = state.board;
      return;
    }
    if (!isSaveableChange(lastSavedRef.current, state.board)) return;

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

  return {
    state: derived,
    dispatch,
    status,
    error,
    saving,
    mocks,
    agentUrl,
    agentToken,
    insecureAgentAuth,
    transport,
    agentTokens,
    reload,
  };
}

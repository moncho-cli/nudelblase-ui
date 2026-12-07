import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { AssetToolbar } from './board/AssetToolbar.tsx';
import { BoardHud } from './board/BoardHud.tsx';
import { LooseAssetView } from './board/LooseAssetView.tsx';
import { BubbleView, type BubbleHandlers } from './board/BubbleView.tsx';
import { fitCamera, focusCamera, gridStyle, layerTransform, panBy, zoomAbout, zoomBy } from './board/camera.ts';
import { boardBounds, bubbleAt, bubbleBounds, screenToBoard, viewportBounds } from './board/geometry.ts';
import { assetBytes } from './board/assetFetch.ts';
import { createAsset, newId } from './board/factory.ts';
import { loadAgentTokenIds } from './board/agentTokenStore.ts';
import type { CreateBubbleInput } from './board/factory.ts';
import { mockBubbleInput } from './board/mockPaths.ts';
import { BOARD_SURFACE_ATTRIBUTE, panStart } from './board/panning.ts';
import { useAgentPolling } from './board/useAgentPolling.ts';
import { useBoard } from './board/useBoard.ts';
import { useElementSize } from './board/useElementSize.ts';
import { uploadAssetFile } from './board/uploadStore.ts';
import { bubbleTabs, visibleBubbles, visibleLooseAssets } from './board/store.ts';
import type { Asset, AssetScale, Bubble } from './board/model.ts';

/**
 * Save an asset's bytes to the user's machine.
 *
 * The bytes come from the asset's **own** store, not from a URL the browser is pointed at. A
 * download is the one action that must not depend on where the bytes happen to live: an anchor
 * pointed at `asset.uri` resolves a relative URI against *this page's* origin, so a board asking
 * for `christmas-shopping-list.txt` fetched `http://board:34001/christmas-shopping-list.txt` —
 * the single-page app's fallback, i.e. an HTML shell saved under a `.txt` name. That is the
 * "file not found" page, and it is the board answering a question only the agent can answer.
 *
 * So the same cached bytes the tile draws are what is saved: `assetBytes` resolves the URI
 * against the serving peer's origin (§5), spends the §9 credential when there is one, verifies
 * the §5.3 digest, and hands back what it has — fetching from the agent only on a miss. A
 * download and the tile therefore agree by construction, and a digest that changed since the
 * last look is a miss that re-fetches rather than a stale file under a fresh name.
 *
 * The blob is written through the anchor's `download` attribute, so the browser's own save
 * machinery still owns the naming, the media type and cancellation — what changed is only where
 * the bytes came from.
 */
export async function downloadAsset(asset: Asset, bubble: Bubble, token?: string): Promise<boolean> {
  const entry = await assetBytes(asset, bubble, token);
  // No bytes, no file: saving the shell that a failed fetch would produce is worse than saying
  // nothing, because a file that exists looks like a file that worked.
  if (!entry) return false;

  const url = URL.createObjectURL(entry.blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = entry.name || asset.label || 'asset';
    anchor.rel = 'noopener';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    // The click is synchronous and the browser has taken a reference to the blob by the time it
    // returns, so revoking here frees the copy rather than cancelling the save.
    URL.revokeObjectURL(url);
  }
  return true;
}

/**
 * The infinite blackboard.
 *
 * Every Bubble lives in one absolutely-positioned layer carrying a single CSS
 * transform, so panning and zooming is a composited move of one element rather
 * than a layout pass over the board. Only Bubbles whose bounds intersect the
 * viewport are mounted, which is what lets the board hold thousands of them —
 * each with its own agent — without the space drowning in resources.
 *
 * The gesture handlers are built once and read the camera through a ref, so a
 * pan does not invalidate every Bubble's props and re-render the whole view.
 */
export function Board() {
  const controller = useBoard();
  const { state, dispatch } = controller;
  const { inFlight } = useAgentPolling(controller);

  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const viewport = useElementSize(surfaceRef);

  const { board, selectedId, lod } = state;
  const { camera, config } = board;

  // Read by the stable handlers below; kept in refs so those handlers never
  // need to be rebuilt when the camera moves.
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;

  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
  // Which Bubbles have a token stored on the server, by id. Never the tokens themselves:
  // the value is write-only across the wire (`app/src/board/agentTokenStore.ts`).
  const [tokenIds, setTokenIds] = useState<ReadonlySet<string>>(() => new Set());

  // Read once at mount, for the same reason the board loads once: it decorates the card and
  // a failure must cost a missing "set" badge rather than a board that will not open.
  useEffect(() => {
    void loadAgentTokenIds().then(setTokenIds);
  }, []);

  // The same value in a ref, because the stable handlers below read it without being
  // rebuilt on every selection change. A press on an asset has to be told apart from
  // a press on the Bubble *around* it — see the Bubble's `select` handler. */
  const selectedAssetRef = useRef<string | null>(null);
  selectedAssetRef.current = selectedAssetId;

  const dragRef = useRef<
    | { kind: 'bubble'; id: string; offsetX: number; offsetY: number }
    // An asset inside a Bubble. It is dragged but *not* moved while the pointer is down:
    // where it sits inside a Bubble is its index on the ring, so there is no position to
    // update mid-drag. What the drag decides is where it is let go — back on the ring, or
    // off onto the board.
    | { kind: 'asset'; id: string; assetId: string }
    // An asset already loose. This one does follow the pointer, because a loose asset has
    // a position of its own and dragging it is how that position is chosen.
    | { kind: 'loose'; assetId: string; offsetX: number; offsetY: number }
    | null
  >(null);
  const panRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);

  /** A pointer position in board coordinates. */
  const boardPoint = useCallback((clientX: number, clientY: number) => {
    const rect = surfaceRef.current?.getBoundingClientRect();
    return screenToBoard(
      { x: clientX - (rect?.left ?? 0), y: clientY - (rect?.top ?? 0) },
      cameraRef.current,
      viewportRef.current,
    );
  }, []);

  /**
   * The input for a new Bubble, honouring the demo switch and the agent URL default.
   *
   * With the demo on, a Bubble is born attached to a scripted path
   * (`app/src/board/mockPaths.ts#mockBubbleInput`), which is what makes a fresh board show
   * something thinking and answering within seconds. With it off the Bubble is pointed at
   * `BLACKBOARD_AGENT_URL` when one is set (`api/server.js#agentUrlDefault`), so a board for
   * one real agent does not need the same URL pasted into every card; a blank Bubble, to be
   * pointed by hand, is what is left when no default is set at all. The demo wins when both
   * are configured, because the demo is the louder statement of intent, and both choices are
   * the server's, read through the controller, so the view can never pick one the server
   * would not serve.
   *
   * The token is deliberately absent here: it is spent server-side (`api/server.js#handleAgent`)
   * and never enters a Bubble, so there is no `config` field for it to go into.
   */
  const newBubbleInput = useCallback(
    (point: { x: number; y: number }): CreateBubbleInput => {
      if (controller.mocks) return mockBubbleInput(point, { origin: window.location.origin });
      return controller.agentUrl
        ? { x: point.x, y: point.y, config: { agentUri: controller.agentUrl } }
        : { x: point.x, y: point.y };
    },
    [controller.mocks, controller.agentUrl],
  );

  // ---- pointer gestures ----------------------------------------------------
  /**
   * Beginning a gesture. Reached in the **capture** phase, on the board root.
   *
   * Both of those are load-bearing. A Bubble, an asset and every panel answer their own
   * `pointerdown` with `stopPropagation()`, so a handler on the surface never sees a press
   * that landed on anything — which is exactly what the middle button has to do, since it
   * is navigation and means the board whatever is under it. Capturing at the root runs
   * before those handlers, so the button is offered the press first; the rule that decides
   * what to do with it is `app/src/board/panning.ts#panStart`, kept pure so it can be
   * proved without a rendered tree.
   */
  const onPointerDownSurface = useCallback(
    (event: React.PointerEvent) => {
      const verdict = panStart(event.target, event.button);
      if (!verdict.pan) return;

      // A middle press belongs to the board and nothing else, so it is stopped here before
      // it reaches whatever is under the pointer: a Bubble's own handler answers
      // `pointerdown` by starting a drag of *itself*, and a middle-drag across a title bar
      // would otherwise move the Bubble instead of the space. `preventDefault` suppresses
      // the browser's middle-click autoscroll, which would fight the pan for the pointer.
      if (event.button === 1) {
        event.stopPropagation();
        event.preventDefault();
      }

      if (verdict.deselect) dispatch({ type: 'select', id: null });
      panRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
      // Captured on the board root rather than on whatever was hit, which is what makes the
      // pan survive the pointer leaving a Bubble — and what keeps that Bubble from being
      // handed a `pointerup` for a gesture it never began.
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    [dispatch],
  );

  const onPointerMoveSurface = useCallback(
    (event: React.PointerEvent) => {
      const camera = cameraRef.current;
      const drag = dragRef.current;

      if (drag?.kind === 'loose') {
        const point = boardPoint(event.clientX, event.clientY);
        dispatch({
          type: 'moveLooseAsset',
          assetId: drag.assetId,
          x: point.x + drag.offsetX,
          y: point.y + drag.offsetY,
        });
        return;
      }

      if (drag?.kind === 'bubble') {
        const point = boardPoint(event.clientX, event.clientY);
        dispatch({
          type: 'moveBubble',
          id: drag.id,
          x: point.x + drag.offsetX,
          y: point.y + drag.offsetY,
        });
        return;
      }

      const pan = panRef.current;
      if (!pan || pan.pointerId !== event.pointerId) return;

      // The maths is the camera module's (`panBy`), so the screen-to-board conversion that
      // makes the board follow the pointer at every zoom is proved once rather than
      // re-derived here. This handler only tracks where the pointer was.
      const dx = event.clientX - pan.x;
      const dy = event.clientY - pan.y;
      pan.x = event.clientX;
      pan.y = event.clientY;
      const moved = panBy(camera, dx, dy);
      if (moved !== camera) dispatch({ type: 'camera', x: moved.x, y: moved.y });
    },
    [board.objects, boardPoint, dispatch],
  );

  /**
   * A gesture ending. For an asset dragged out of a Bubble this is the moment the drop
   * is decided: let go over a Bubble and it stays there; let go anywhere else and it
   * becomes a loose asset at that spot.
   */
  const endGesture = useCallback(
    (event?: { clientX: number; clientY: number }) => {
      const drag = dragRef.current;
      panRef.current = null;
      dragRef.current = null;

      if (!drag || drag.kind !== 'asset' || !event) return;
      const point = boardPoint(event.clientX, event.clientY);
      const target = bubbleAt(point, boardRef.current.objects);

      if (target && target.id !== drag.id) {
        // Taken in by another Bubble — but only once it is *pulled off* the one it is in,
        // so a stray pointerup on its own Bubble leaves it exactly where it was.
        dispatch({ type: 'detachAsset', id: drag.id, assetId: drag.assetId, x: point.x, y: point.y });
        dispatch({ type: 'attachAsset', assetId: drag.assetId, id: target.id });
      } else if (!target) {
        dispatch({ type: 'detachAsset', id: drag.id, assetId: drag.assetId, x: point.x, y: point.y });
      }
    },
    [boardPoint, dispatch],
  );

  // ---- zooming -------------------------------------------------------------
  useEffect(() => {
    const element = surfaceRef.current;
    if (!element) return;

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const camera = cameraRef.current;
      dispatch({
        type: 'camera',
        ...zoomAbout(
          camera,
          { x: event.clientX - rect.left, y: event.clientY - rect.top },
          viewportRef.current,
          camera.zoom * Math.exp(-event.deltaY * 0.0015),
          config,
        ),
      });
    };

    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [config, dispatch]);

  // ---- keyboard ------------------------------------------------------------
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;

      if (event.key === '0') {
        dispatch({
          type: 'camera',
          ...fitCamera(boardBounds(board.objects), viewportRef.current, config),
        });
      } else if ((event.key === 'Delete' || event.key === 'Backspace') && selectedId) {
        dispatch({ type: 'removeBubble', id: selectedId });
      } else if (event.key === 'Escape') {
        dispatch({ type: 'select', id: null });
        setSelectedAssetId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [board.objects, config, dispatch, selectedId]);

  // ---- derived view --------------------------------------------------------
  const viewBounds = useMemo(
    () => viewportBounds(camera, viewport.width, viewport.height),
    [camera, viewport],
  );
  const loose = useMemo(() => visibleLooseAssets(board, viewBounds), [board, viewBounds]);
  const visible = useMemo(() => visibleBubbles(board, viewBounds), [board, viewBounds]);
  // The tab strip lists the *document*, not the viewport: it is how a Bubble that has been
  // panned off screen is reached, so culling it to what is already visible would defeat it.
  const tabs = useMemo(() => bubbleTabs(board), [board]);

  // Bubble lookup for the stable drag handler, without rebuilding it per render.
  const boardRef = useRef(board);
  boardRef.current = board;

  // ---- handlers, stable across camera moves --------------------------------
  const handlers = useMemo<BubbleHandlers>(() => {
    return {
        select: (id) => {
          dispatch({ type: 'select', id });
          // Clicking the Bubble selects the Bubble *and* clears the asset selection,
          // so the asset's panel closes when the user moves on to the Bubble.
          //
          // Not while an asset is still selected, though: the asset's own pointerdown
          // fires first and selects it, and this handler then runs on the Bubble
          // underneath — clearing the very selection that is about to be acted on, so
          // the panel unmounts before its buttons can be clicked. An asset's press
          // selects its Bubble, so this costs nothing and keeps the panel alive.
          if (selectedAssetRef.current === null) setSelectedAssetId(null);
        },
      dragStart: (id, event) => {
        const bubble = boardRef.current.objects.find((candidate) => candidate.id === id);
        if (!bubble || bubble.config.locked) return;
        const point = boardPoint(event.clientX, event.clientY);
        dragRef.current = {
          kind: 'bubble',
          id,
          offsetX: bubble.x - point.x,
          offsetY: bubble.y - point.y,
        };
      },
      config: (id, patch) => dispatch({ type: 'configBubble', id, config: patch }),
      nodeFields: (id, patch) => dispatch({ type: 'nodeFields', id, patch }),
      remove: (id) => dispatch({ type: 'removeBubble', id }),
      send: (id, text) => dispatch({ type: 'message', id, role: 'user', text }),
      // Overridden by `assetHandlers` below, which needs the current selection and so
      // cannot live in this memo. These stand-ins only have to satisfy the type.
      asset: {
        select: () => {},
        remove: () => {},
        dragStart: () => {},
        scale: () => {},
      },
      // The token itself lives on the server (`app/src/board/agentTokenStore.ts`); what the
      // board tracks is only *which* Bubbles have one, so the card can say "set".
      tokenChange: (id: string, set: boolean) =>
        setTokenIds((ids) => {
          const next = new Set(ids);
          if (set) next.add(id);
          else next.delete(id);
          return next;
        }),
    };
  }, [boardPoint, dispatch]);

    // The asset handlers need the current selection, so they are attached
    // separately rather than folded into the memo above.
    const assetHandlers = useMemo(
      () => ({
      select: (_bubbleId: string, assetId: string) => setSelectedAssetId(assetId),
      remove: (bubbleId: string, assetId: string) => {
        dispatch({ type: 'removeAsset', id: bubbleId, assetId });
        setSelectedAssetId(null);
      },
      scale: (bubbleId: string, assetId: string, scale: AssetScale) => {
        dispatch({ type: 'scaleAsset', id: bubbleId, assetId, scale });
      },
      dragStart: (bubbleId: string, assetId: string) => {
        dragRef.current = { kind: 'asset', id: bubbleId, assetId };
      },
    }),
    [dispatch],
  );

  // The handlers for an asset that is already loose. Separate from `assetHandlers`
  // because the drag means something different: inside a Bubble there is no position to
  // follow, and out here the position *is* the drag.
  const looseHandlers = useMemo(
    () => ({
      select: (assetId: string) => setSelectedAssetId(assetId),
      dragStart: (assetId: string, event: React.PointerEvent) => {
        const asset = boardRef.current.looseAssets.find((candidate) => candidate.id === assetId);
        if (!asset) return;
        const point = boardPoint(event.clientX, event.clientY);
        // The grab offset is what keeps the tile from jumping under the pointer: the
        // drag moves the asset by the pointer's delta, not to the pointer.
        dragRef.current = {
          kind: 'loose',
          assetId,
          offsetX: asset.x - point.x,
          offsetY: asset.y - point.y,
        };
      },
      remove: (assetId: string) => {
        dispatch({ type: 'removeLooseAsset', assetId });
        setSelectedAssetId(null);
      },
    }),
    [boardPoint, dispatch],
  );

    // The selected asset's own config panel. Built per Bubble because a panel is
    // rendered inside the rim of the Bubble that holds the asset, so it inherits that
    // Bubble's tint and its position in the paint order.
    const renderAssetPanel = useCallback(
      (bubble: Bubble) => (asset: Asset, anchor: { x: number; y: number }) => (
        <AssetToolbar
          asset={asset}
          bubble={bubble}
          anchor={anchor}
          onScale={(scale) => assetHandlers.scale(bubble.id, asset.id, scale)}
          onRemove={() => assetHandlers.remove(bubble.id, asset.id)}
          onDownload={() =>
            downloadAsset(asset, bubble, controller.agentTokens[bubble.id] ?? controller.agentTokens.env)
          }
          onClose={() => setSelectedAssetId(null)}
        />
      ),
      [assetHandlers, controller.agentTokens],
    );

  const bubbleHandlers = useMemo<BubbleHandlers>(
    () => ({ ...handlers, asset: assetHandlers }),
    [handlers, assetHandlers],
  );

  // ---- creating and dropping -----------------------------------------------
  const onDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault();
      const files = Array.from(event.dataTransfer.files ?? []);
      if (files.length === 0) return;

        const point = boardPoint(event.clientX, event.clientY);
        // A file dropped on a Bubble belongs to it; one dropped on empty board belongs to
        // nothing, which is a thing the board can now hold. The target is the Bubble the
        // point is actually *inside*, not the nearest one: making every drop attach to
        // something would leave no way to put an asset loose at all.
        const target = bubbleAt(point, boardRef.current.objects)?.id;

        if (!target) {
          for (const file of files) {
            const id = newId('ast');
            void uploadAssetFile(id, file)
              .then((uri) => {
                dispatch({
                  type: 'dropAsset',
                  x: point.x,
                  y: point.y,
                  input: createAsset({
                    uri,
                    label: file.name,
                    mediaType: file.type || undefined,
                    bytes: file.size,
                    source: 'holder',
                  }),
                });
              })
              .catch(() => {});
          }
          return;
        }

        for (const file of files) {
          const id = newId('ast');
          void uploadAssetFile(id, file)
            .then((uri) => {
              dispatch({
                type: 'addAsset',
                id: target,
                input: createAsset({
                  uri,
                  label: file.name,
                  mediaType: file.type || undefined,
                  bytes: file.size,
                  source: 'holder',
                }),
              });
            })
            .catch(() => {
              // A failed upload leaves the board unchanged. Recording a URI that
              // does not resolve would hang an asset that can never load, which is
              // worse than the file simply not appearing.
            });
        }
    },
    [boardPoint, dispatch],
  );

  const transform = layerTransform(camera, viewport);
  const grid = gridStyle(camera, viewport, config.gridSize);

  // The board root is the whole gesture region, and it answers in the capture phase: a
  // Bubble, an asset and every panel stop their own `pointerdown`, so this is the one place
  // a press is seen whichever of them it landed on. The move, up and cancel handlers sit
  // here too rather than on the surface below, because capturing the pointer retargets its
  // moves to the capturing element — a move handler further down the tree, on a Bubble the
  // pointer has already left, would never fire.
  return (
    <div
      className="board"
      ref={surfaceRef}
      onPointerDownCapture={onPointerDownSurface}
      onPointerMove={onPointerMoveSurface}
      onPointerUp={(event) => endGesture(event)}
      onPointerCancel={endGesture}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div
        className="board__surface"
        {...{ [BOARD_SURFACE_ATTRIBUTE]: '' }}
        style={{
          backgroundImage: config.showGrid
            ? 'radial-gradient(circle, var(--board-line) 1px, transparent 1px)'
            : 'none',
          backgroundSize: grid.backgroundSize,
          backgroundPosition: grid.backgroundPosition,
        }}
          onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => onDrop(event)}
      >
        <div className="board__layer" style={{ transform }}>
          {loose.map((asset) => (
            <LooseAssetView
              key={asset.id}
              asset={asset}
              board={board}
              selected={selectedAssetId === asset.id}
              handlers={looseHandlers}
            />
          ))}

          {visible.map((bubble: Bubble) => (
            <BubbleView
              key={bubble.id}
              bubble={bubble}
              lod={lod}
              selected={selectedId === bubble.id}
              selectedAssetId={selectedAssetId}
                assetPanel={renderAssetPanel(bubble)}
                  handlers={bubbleHandlers}
                  tokenSet={tokenIds.has(bubble.id)}
                  tokenFromEnv={controller.agentToken}
                  agentToken={controller.agentTokens[bubble.id] ?? controller.agentTokens.env}
                />
          ))}
        </div>
      </div>

      <BoardHud
        controller={controller}
        zoom={camera.zoom}
        lod={lod}
        bubbles={board.objects.length}
        visible={visible.length}
        inFlight={inFlight}
        tabs={tabs}
        activeId={selectedId}
        onZoom={(factor) =>
          dispatch({ type: 'camera', ...zoomBy(camera, factor, viewport, config) })
        }
        onFit={() =>
          dispatch({ type: 'camera', ...fitCamera(boardBounds(board.objects), viewport, config) })
        }
        onNew={() => {
          const point = boardPoint(viewport.width / 2, viewport.height / 2);
          dispatch({
            type: 'addBubble',
            input: newBubbleInput(point),
            id: newId('bub'),
          });
        }}
        onFocusBubble={(id) => {
          const target = boardRef.current.objects.find((bubble) => bubble.id === id);
          // Selecting is half of it: the strip marks the current Bubble from the selection,
          // so framing one is also how you make it the current one. The viewport comes from
          // the ref for the same reason the drag handlers read the camera from one — a click
          // must not close over a size that has since changed.
          dispatch({ type: 'select', id });
          if (!target) return;
          dispatch({
            type: 'camera',
            ...focusCamera(bubbleBounds(target), viewportRef.current, config),
          });
        }}
      />
    </div>
  );
}


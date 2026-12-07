import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { AssetToolbar } from './board/AssetToolbar.tsx';
import { BubbleView, type BubbleHandlers } from './board/BubbleView.tsx';
import { fitCamera, gridStyle, layerTransform, zoomAbout, zoomBy } from './board/camera.ts';
import { boardBounds, screenToBoard, viewportBounds } from './board/geometry.ts';
import { createAsset, newId } from './board/factory.ts';
import { useAgentPolling } from './board/useAgentPolling.ts';
import { useBoard } from './board/useBoard.ts';
import { useElementSize } from './board/useElementSize.ts';
import { uploadAssetFile } from './board/uploadStore.ts';
import { visibleBubbles } from './board/store.ts';
import type { Asset, Bubble } from './board/model.ts';

/**
 * Save an asset's bytes to the user's machine.
 *
 * A download is a navigation, not a fetch: pointing an anchor at the asset and
 * clicking it hands the bytes to the browser's own download machinery, which already
 * knows about the file name, the media type, cross-origin rules and cancellation.
 * Fetching the bytes first would mean holding the whole file in memory and rebuilding
 * every one of those decisions by hand.
 */
export function downloadAsset(asset: Asset): void {
  const anchor = document.createElement('a');
  anchor.href = asset.uri;
  anchor.download = asset.label || 'asset';
  anchor.rel = 'noopener';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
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

  // The same value in a ref, because the stable handlers below read it without being
  // rebuilt on every selection change. A press on an asset has to be told apart from
  // a press on the Bubble *around* it — see the Bubble's `select` handler. */
  const selectedAssetRef = useRef<string | null>(null);
  selectedAssetRef.current = selectedAssetId;

  const dragRef = useRef<
    | { kind: 'bubble'; id: string; offsetX: number; offsetY: number }
    | { kind: 'asset'; id: string; assetId: string }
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

  // ---- pointer gestures ----------------------------------------------------
  const onPointerDownSurface = useCallback(
    (event: React.PointerEvent) => {
      if (event.button !== 0 && event.button !== 1) return;
      if (event.button === 0) dispatch({ type: 'select', id: null });
      panRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    [dispatch],
  );

  const onPointerMoveSurface = useCallback(
    (event: React.PointerEvent) => {
      const camera = cameraRef.current;
      const drag = dragRef.current;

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
      const dx = (event.clientX - pan.x) / camera.zoom;
      const dy = (event.clientY - pan.y) / camera.zoom;
      pan.x = event.clientX;
      pan.y = event.clientY;
      dispatch({ type: 'camera', x: camera.x - dx, y: camera.y - dy });
    },
    [board.objects, boardPoint, dispatch],
  );

  const endGesture = useCallback(() => {
    panRef.current = null;
    dragRef.current = null;
  }, []);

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
  const visible = useMemo(() => visibleBubbles(board, viewBounds), [board, viewBounds]);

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
      asset: {
        select: () => {},
        remove: () => {},
        dragStart: () => {},
      },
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
        dragStart: (bubbleId: string, assetId: string) => {
          dragRef.current = { kind: 'asset', id: bubbleId, assetId };
        },
      }),
      [dispatch],
    );

    // The selected asset's own config panel. Built per Bubble because a panel is
    // rendered inside the rim of the Bubble that holds the asset, so it inherits that
    // Bubble's tint and its position in the paint order.
    const renderAssetPanel = useCallback(
      (bubble: Bubble) => (asset: Asset) => (
        <AssetToolbar
          asset={asset}
          bubble={bubble}
          onRemove={() => assetHandlers.remove(bubble.id, asset.id)}
          onDownload={() => downloadAsset(asset)}
        />
      ),
      [assetHandlers],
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
        // An asset needs a Bubble to live in, so the drop is routed to the nearest
        // one. Dropping directly onto a Bubble picks that Bubble, because it is by
        // definition the closest to the drop point.
        const target = nearestBubble(boardRef.current.objects, point)?.id;
        if (!target) return;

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
                  source: 'user',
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

  return (
    <div className="board" ref={surfaceRef}>
      <div
        className="board__surface"
        style={{
          backgroundImage: config.showGrid
            ? 'radial-gradient(circle, var(--board-line) 1px, transparent 1px)'
            : 'none',
          backgroundSize: grid.backgroundSize,
          backgroundPosition: grid.backgroundPosition,
        }}
        onPointerDown={onPointerDownSurface}
        onPointerMove={onPointerMoveSurface}
        onPointerUp={endGesture}
        onPointerCancel={endGesture}
        onDoubleClick={(event) => {
          const point = boardPoint(event.clientX, event.clientY);
          dispatch({
            type: 'addBubble',
            input: { x: point.x, y: point.y },
            id: newId('bub'),
          });
        }}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => onDrop(event)}
        onContextMenu={(event) => event.preventDefault()}
      >
        <div className="board__layer" style={{ transform }}>
          {visible.map((bubble: Bubble) => (
            <BubbleView
              key={bubble.id}
              bubble={bubble}
              lod={lod}
              selected={selectedId === bubble.id}
              selectedAssetId={selectedAssetId}
              assetPanel={renderAssetPanel(bubble)}
              handlers={bubbleHandlers}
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
        onZoom={(factor) =>
          dispatch({ type: 'camera', ...zoomBy(camera, factor, viewport, config) })
        }
        onFit={() =>
          dispatch({ type: 'camera', ...fitCamera(boardBounds(board.objects), viewport, config) })
        }
        onNew={() => {
          const point = boardPoint(viewport.width / 2, viewport.height / 2);
          dispatch({ type: 'addBubble', input: { x: point.x, y: point.y }, id: newId('bub') });
        }}
      />
    </div>
  );
}

/** The closest Bubble to a board point, used to route a drop on empty space. */
function nearestBubble(bubbles: Bubble[], point: { x: number; y: number }): Bubble | undefined {
  let best: Bubble | undefined;
  let bestDistance = Infinity;
  for (const bubble of bubbles) {
    const distance = (bubble.x - point.x) ** 2 + (bubble.y - point.y) ** 2;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = bubble;
    }
  }
  return best;
}

interface BoardHudProps {
  controller: ReturnType<typeof useBoard>;
  zoom: number;
  lod: string;
  bubbles: number;
  visible: number;
  inFlight: number;
  onZoom: (factor: number) => void;
  onFit: () => void;
  onNew: () => void;
}

function BoardHud({
  controller,
  zoom,
  lod,
  bubbles,
  visible,
  inFlight,
  onZoom,
  onFit,
  onNew,
}: BoardHudProps) {
  const { status, error, saving, reload } = controller;

  return (
    <div className="hud">
      <button type="button" className="hud__new" onClick={onNew}>
        + bubble
      </button>

      <div className="hud__stats">
        <strong>{bubbles}</strong> bubbles · <strong>{visible}</strong> drawn ·{' '}
        {zoom >= 1 ? `${Math.round(zoom * 100)}%` : `${(zoom * 100).toFixed(1)}%`} · {lod}
        {inFlight > 0 && <span className="hud__working"> · {inFlight} agent(s) working</span>}
      </div>

      <div className="hud__controls">
        <button type="button" onClick={() => onZoom(1 / 1.4)} title="Zoom out">
          −
        </button>
        <button type="button" onClick={() => onZoom(1.4)} title="Zoom in">
          +
        </button>
        <button type="button" onClick={onFit} title="Zoom to fit (0)">
          fit
        </button>
      </div>

      <div className="hud__status" data-status={status}>
        {status === 'loading' && 'loading board…'}
        {status === 'ready' && (saving ? 'saving…' : 'saved')}
        {status === 'error' && (
          <button type="button" onClick={reload} title={error ?? undefined}>
            board unavailable — retry
          </button>
        )}
      </div>
    </div>
  );
}

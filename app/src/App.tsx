import { Board } from './Board';

/**
 * The blackboard app. Room tone only: the board owns the whole viewport, and
 * anything that overlays it (the HUD, panels) is positioned inside it.
 */
export function App() {
  return <Board />;
}

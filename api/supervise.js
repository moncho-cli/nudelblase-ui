/**
 * Keep the blackboard app server running.
 *
 * `api/server.js` is a plain process: if it exits — a stray signal, an unhandled
 * error, an operator killing it by mistake — nothing brings it back, and the board
 * goes dark until someone notices. This wrapper is that "nothing": it starts the
 * server and, whenever it stops, starts it again after a short pause.
 *
 * The container gives us no startup hook to lean on. Its entrypoint is the agent's
 * own (moncho-cli appends it after the Monchofile's instructions, and a Monchofile
 * may not declare a CMD or ENTRYPOINT), so nothing starts a project process for us
 * at container boot. What the runner *does* offer is `MONCHO_PUBLISH`, which maps a
 * container port to the host (README.md, "Viewing the board"). This file is the other
 * half: once the server is started, this is what makes "started" mean "stays serving"
 * rather than "serving until the first hiccup".
 *
 * It is an entry point, not a module: it exports nothing, by design — the same reason
 * `app/src/main.tsx` exports nothing — so the docs realm has no symbol to reference
 * and nothing to keep in step. Run it in place of the server:
 *
 *   node api/supervise.js        # or: npm run supervise
 */
// Loaded first, so the port and the restart delay come from the board's own `.env`.
import './env.js';
import { spawn } from 'node:child_process';

const PORT = Number(process.env.PORT ?? 34001);
const RESTART_MS = Number(process.env.RESTART_MS ?? 1000);

/** The running server, or null while it is between restarts. */
let child = null;
/** Set once we are shutting down, so a killed child is not respawned. */
let stopping = false;

function start() {
  child = spawn(process.execPath, ['api/server.js'], {
    // Inherit stdio so the server's own log line reaches the same place this one does.
    stdio: 'inherit',
    env: { ...process.env, PORT: String(PORT) },
  });

  console.log(`blackboard server started (pid ${child.pid})`);
  child.on('exit', (code, signal) => {
    child = null;
    if (stopping) return;
    // The reason is logged rather than swallowed: a server that dies on every start
    // (a port already taken, a bad data file) must be visible, not a silent loop.
    console.error(
      `blackboard server exited (code ${code}, signal ${signal}) — restarting in ${RESTART_MS}ms`,
    );
    setTimeout(start, RESTART_MS);
  });

  child.on('error', (error) => {
    child = null;
    if (stopping) return;
    console.error(`blackboard server could not start: ${error.message} — retrying in ${RESTART_MS}ms`);
    setTimeout(start, RESTART_MS);
  });
}

// A supervisor that refuses to die politely is worse than none: forward the stop so
// the child goes down with us, and do not respawn it.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    stopping = true;
    if (child) child.kill(signal);
  });
}

start();

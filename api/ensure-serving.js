/**
 * Bring the blackboard up, or say it is already up. Idempotent, so it is always safe to run.
 *
 * This exists because the container has **no boot hook**. Its entrypoint is the agent's own
 * (`moncho-cli` appends `node /opt/moncho-cli/main.js` after the Monchofile's instructions,
 * and a Monchofile may not declare a `CMD` or `ENTRYPOINT`), so nothing in this project is
 * started when the container boots — and everything a previous session started dies with it.
 * After a restart the board is down until someone starts it again; this is that someone,
 * reduced to one command that cannot do harm by being run twice.
 *
 *   node api/ensure-serving.js     # or: npm run ensure-serving
 *
 * It checks before it acts: if the port already answers, it does nothing and says so. Only
 * when nothing is serving does it start `api/supervise.js` detached, which in turn keeps
 * `api/server.js` alive if it ever exits.
 *
 * An entry point, not a module — it exports nothing, like `app/src/main.tsx`.
 */
// Loaded first, so `PORT` below is the one the board's own `.env` names.
import './env.js';
import { spawn } from 'node:child_process';

const PORT = Number(process.env.PORT ?? 34001);

/** Is the board answering on this port right now? */
async function serving(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/board`, {
      signal: AbortSignal.timeout(1000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

if (await serving(PORT)) {
  console.log(`blackboard already serving on port ${PORT} — nothing to do`);
  process.exit(0);
}

const child = spawn(process.execPath, ['api/supervise.js'], {
  detached: true,
  stdio: 'ignore',
  env: { ...process.env, PORT: String(PORT) },
});
child.unref();

// Confirm it actually answers rather than assuming the spawn worked: a start that silently
// failed would otherwise be reported as success, which is the failure this script exists to
// remove.
let up = false;
for (let attempt = 0; attempt < 25 && !up; attempt++) {
  await new Promise((ready) => setTimeout(ready, 200));
  up = await serving(PORT);
}

if (!up) {
  console.error(`the board did not come up on port ${PORT} — check the data file and the port`);
  process.exit(1);
}

console.log(`blackboard serving on port ${PORT} (supervisor pid ${child.pid})`);

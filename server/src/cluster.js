// Runs one worker per CPU core so a single container uses the whole machine.
// Workers are stateless when DATABASE_URL and REDIS_URL are set. Without them
// each worker would hold its own in-memory data, so we fall back to one worker.
import cluster from 'node:cluster';
import os from 'node:os';

const shared = Boolean(process.env.DATABASE_URL && process.env.REDIS_URL);
const workers = shared ? Number(process.env.WEB_CONCURRENCY ?? os.availableParallelism()) : 1;

if (cluster.isPrimary && workers > 1) {
  console.log(`questival: primary ${process.pid} starting ${workers} workers`);
  for (let i = 0; i < workers; i++) cluster.fork();
  let shuttingDown = false;
  cluster.on('exit', (w, code) => {
    if (shuttingDown) return;
    console.error(`worker ${w.process.pid} exited (${code}), restarting`);
    cluster.fork();
  });
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.once(sig, () => {
      shuttingDown = true;
      for (const w of Object.values(cluster.workers)) w.process.kill(sig);
    });
  }
} else {
  if (!shared) console.warn('questival: no DATABASE_URL/REDIS_URL, running one worker with in-memory storage');
  await import('./index.js');
}

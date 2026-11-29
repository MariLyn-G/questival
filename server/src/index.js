// Single worker entry point.
import { buildApp } from './app.js';

const app = await buildApp();
const port = Number(process.env.PORT ?? 3000);
await app.listen({ port, host: process.env.HOST ?? '0.0.0.0' });

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.once(sig, async () => {
    // Stop accepting connections, finish in-flight requests, then exit.
    await app.close();
    process.exit(0);
  });
}

// Hourly Ladder — entrypoint. Strategy in strategy.ts, wired to the vendored bars shim.

import { runBars } from './vendor/makefun-bars.ts';
import { createStrategy } from './strategy.ts';

await runBars(createStrategy());

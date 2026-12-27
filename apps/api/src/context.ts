import type { MarketConfig } from "@payonpass/shared";
import type { Database } from "@payonpass/shared/db";
import type { ChainClient, Deployment, Logger } from "@payonpass/shared/node";

import type { JobFeed } from "./feed.ts";
import type { Storage } from "./storage.ts";
import type { Workbench } from "./workbench.ts";

/** What the routes need. Built in main.ts, or by a test. */
export interface Context {
  sql: Database;
  client: ChainClient;
  deployment: Deployment;
  market: MarketConfig;
  storage: Storage;
  workbench: Workbench;
  feed: JobFeed;
  log: Logger;
  /** Address of the web app, for example http://localhost:4310. The only origin that may sign in. */
  webOrigin: string;
  /** Requests per minute and address. */
  rateLimit: number;
}

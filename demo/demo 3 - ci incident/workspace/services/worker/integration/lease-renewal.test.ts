import { expect, test } from "vitest";
import { LeaseManager } from "../src/queue/lease";
import { Scheduler } from "../src/queue/scheduler";
import { LeaseStore } from "../src/store/lease-store";
import { redisClient } from "./redis-client";

test("renews the lease before expiry", async () => {
  const store = new LeaseStore(redisClient(), 5_000);
  const scheduler = new Scheduler(new LeaseManager(store), "worker-3", 10_000);
  const job = { id: "8841", run: () => new Promise<void>((resolve) => setTimeout(resolve, 12_000)) };
  const running = scheduler.start(job);
  await new Promise((resolve) => setTimeout(resolve, 8_500));
  await expect(scheduler.tick(Date.now())).resolves.toBeUndefined();
  await running;
});

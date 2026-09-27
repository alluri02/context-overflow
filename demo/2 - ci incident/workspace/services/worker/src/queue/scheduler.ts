import type { Lease, LeaseManager } from "./lease";

export interface Job {
  readonly id: string;
  run(): Promise<void>;
}

// Runs queued jobs and keeps each job's lease alive while it runs.
export class Scheduler {
  private readonly leases = new Map<string, Lease>();

  constructor(
    private readonly manager: LeaseManager,
    private readonly owner: string,
    private readonly ttlMs = 10_000,
  ) {}

  async start(job: Job): Promise<void> {
    const lease = await this.manager.acquire(job.id, this.owner, this.ttlMs);
    this.leases.set(job.id, lease);
    await job.run();
    this.leases.delete(job.id);
  }

  async tick(now: number): Promise<void> {
    for (const [jobId, lease] of this.leases) {
      if (!this.manager.shouldRenew(lease, now)) continue;
      const renewed = await this.manager.renew(lease, this.ttlMs);
      this.leases.set(jobId, renewed);
    }
  }
}

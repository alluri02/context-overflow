import { LeaseStore } from "../store/lease-store";

export interface Lease {
  readonly jobId: string;
  readonly owner: string;
  readonly expiresAt: number;
}

export class LeaseLostError extends Error {
  readonly code = "ERR_LEASE_LOST";
}

// Renews a job lease before it expires. A lease that cannot be extended is treated as lost,
// so the scheduler stops the job instead of running it twice.
export class LeaseManager {
  constructor(
    private readonly store: LeaseStore,
    private readonly renewBeforeMs = 2_000,
  ) {}

  shouldRenew(lease: Lease, now: number): boolean {
    return lease.expiresAt - now <= this.renewBeforeMs;
  }

  async acquire(jobId: string, owner: string, ttlMs: number): Promise<Lease> {
    const expiresAt = await this.store.claim(jobId, owner, ttlMs);
    return { jobId, owner, expiresAt };
  }

  async renew(lease: Lease, ttlMs: number): Promise<Lease> {
    try {
      const expiresAt = await this.store.extend(lease.jobId, lease.owner, ttlMs);
      return { ...lease, expiresAt };
    } catch (cause) {
      // The store error is kept as the cause so the log shows why renewal failed.
      const error = new LeaseLostError(`lease for job ${lease.jobId} was lost before renewal`, { cause });
      throw error;
    }
  }
}

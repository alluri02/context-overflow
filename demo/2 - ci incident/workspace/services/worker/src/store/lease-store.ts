export interface LeaseStoreClient {
  eval(script: string, keys: string[], args: string[], options: { timeoutMs: number }): Promise<number>;
}

const CLAIM = "if redis.call('set', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[2]) then return 1 end return 0";
const EXTEND = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) end return 0";

// Lease storage backed by Redis. Every call is bounded by requestTimeoutMs.
export class LeaseStore {
  constructor(
    private readonly client: LeaseStoreClient,
    private readonly requestTimeoutMs = 5_000,
  ) {}

  async claim(jobId: string, owner: string, ttlMs: number): Promise<number> {
    const claimed = await this.client.eval(CLAIM, [`lease:${jobId}`], [owner, String(ttlMs)], { timeoutMs: this.requestTimeoutMs });
    if (claimed !== 1) throw new Error(`lease for job ${jobId} is held by another worker`);
    return Date.now() + ttlMs;
  }

  async extend(jobId: string, owner: string, ttlMs: number): Promise<number> {
    const extended = await this.client.eval(EXTEND, [`lease:${jobId}`], [owner, String(ttlMs)], {
      timeoutMs: this.requestTimeoutMs,
    });
    if (extended !== 1) throw new Error(`lease for job ${jobId} is no longer owned by ${owner}`);
    return Date.now() + ttlMs;
  }
}

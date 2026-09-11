import { randomUUID } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import type { BigIntStats } from "node:fs";
import { dirname, join, parse, resolve, sep } from "node:path";
import { PREPARATION_LIMITS, RetrievalHandleSchema, hashBytes } from "@context-overflow/core";

export interface ContentStore {
  putBlob(bytes: Uint8Array): Promise<string>;
  getBlob(handle: string): Promise<Uint8Array>;
  putPackage(caseHandle: string, bytes: Uint8Array): Promise<void>;
  getPackage(caseHandle: string): Promise<Uint8Array>;
}

export class StoreError extends Error {
  override readonly name = "StoreError";
  readonly code: "invalid-handle" | "unsafe-path" | "missing-record" | "corrupt-record" | "record-limit" | "write-conflict" | "store-io";

  constructor(code: StoreError["code"], message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

function codeOf(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

function rethrowIO(error: unknown): never {
  const code = codeOf(error);
  if (code === "ENOENT" || code === "ENOTDIR") {
    throw new StoreError("missing-record", `A required local store entry is missing (${code}). Restore the original store or prepare a new case from the original inputs.`, { cause: error });
  }
  if (code === "ELOOP") {
    throw new StoreError("unsafe-path", "The store path contains a symbolic link or a reparse traversal. Use a private, ordinary local directory.", { cause: error });
  }
  if (code !== undefined && [
    "EACCES", "EPERM", "EBUSY", "EISDIR", "EIO", "EINVAL", "ENOSPC", "EDQUOT", "EROFS",
    "ENAMETOOLONG", "EMFILE", "ENFILE", "EAGAIN", "EBADF", "EXDEV", "ENOTSUP", "EOPNOTSUPP",
  ].includes(code)) {
    throw new StoreError("store-io", `Local store I/O failed (${code}). Check permissions, file locks, disk space and support for atomic hard-link publication; no successful result was produced.`, { cause: error });
  }
  throw error;
}

function digestOf(handle: string): string {
  if (!RetrievalHandleSchema.safeParse(handle).success) {
    throw new StoreError("invalid-handle", "Expected blob:sha256:<64 lowercase hexadecimal digits>; retrieval handles are not paths.");
  }
  return handle.slice("blob:sha256:".length);
}

function pathKey(path: string): string {
  const normalized = resolve(path);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function sameFile(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function unsafeDirectory(): StoreError {
  return new StoreError("unsafe-path", "Store directories and their ancestors must be ordinary directories, not symlinks, junctions or redirected paths.");
}

async function directoryStat(path: string, privateDirectory: boolean): Promise<BigIntStats> {
  const stat = await fs.lstat(path, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink() || pathKey(await fs.realpath(path)) !== pathKey(path)) {
    throw unsafeDirectory();
  }
  if (privateDirectory && process.platform !== "win32" && (stat.mode & 0o077n) !== 0n) {
    throw new StoreError("unsafe-path", "The store directory is accessible to other users. Use a private directory with mode 0700.");
  }
  return stat;
}

async function initializeDirectory(path: string, create: boolean): Promise<string> {
  const anchor = parse(path).root;
  await directoryStat(anchor, false);
  let current = anchor;
  for (const component of path.slice(anchor.length).split(sep).filter(Boolean)) {
    const candidate = join(current, component);
    if (create) {
      try {
        await fs.mkdir(candidate, { mode: 0o700 });
      } catch (error) {
        if (codeOf(error) !== "EEXIST") {
          throw error;
        }
      }
    }
    const initial = await fs.lstat(candidate, { bigint: true });
    if (!initial.isDirectory() || initial.isSymbolicLink()) {
      throw unsafeDirectory();
    }
    const canonical = await fs.realpath(candidate);
    // Expand ordinary Windows 8.3 names one component at a time, only within
    // the already checked parent and with the same exact filesystem identity.
    if (pathKey(dirname(canonical)) !== pathKey(current)
      || !sameFile(initial, await directoryStat(canonical, false))) {
      throw unsafeDirectory();
    }
    current = canonical;
  }
  return current;
}

async function syncDirectory(path: string): Promise<void> {
  // Windows does not expose directory fsync through Node. File fsync and atomic
  // publication still guarantee complete records across ordinary process restarts.
  if (process.platform === "win32") {
    return;
  }
  const directory = await fs.open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

export class FileSystemStore implements ContentStore {
  readonly directory: string;
  readonly #directories: ReadonlyMap<string, BigIntStats>;

  private constructor(directory: string, directories: ReadonlyMap<string, BigIntStats>) {
    this.directory = directory;
    this.#directories = directories;
  }

  static async open(path: string, options: { create?: boolean } = {}): Promise<FileSystemStore> {
    if (typeof path !== "string" || path.trim().length === 0 || path.includes("\0") || /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(path)) {
      throw new StoreError("unsafe-path", "Supply a nonempty local store directory without NUL characters, not a URL.");
    }
    const create = options.create ?? true;
    try {
      const directory = await initializeDirectory(resolve(path), create);
      const directories = new Map<string, BigIntStats>();
      directories.set(directory, await directoryStat(directory, true));
      for (const name of ["blobs", "packages"]) {
        const child = join(directory, name);
        if (create) {
          try {
            await fs.mkdir(child, { mode: 0o700 });
          } catch (error) {
            if (codeOf(error) !== "EEXIST") {
              throw error;
            }
          }
        }
        directories.set(child, await directoryStat(child, true));
      }
      const store = new FileSystemStore(directory, directories);
      const ignore = Buffer.from("*\n", "utf8");
      if (create) {
        await store.#publish(directory, ".gitignore", ignore, 2);
      } else {
        const existing = await store.#read(directory, ".gitignore", 2);
        if (!Buffer.from(existing).equals(ignore)) {
          throw new StoreError("corrupt-record", "The store's Git exclusion record has changed. Restore its exact contents before using the store.");
        }
      }
      return store;
    } catch (error) {
      rethrowIO(error);
    }
  }

  async #checkDirectories(): Promise<void> {
    for (const [path, expected] of this.#directories) {
      const actual = await directoryStat(path, true);
      if (!sameFile(actual, expected)) {
        throw new StoreError("unsafe-path", "A store directory was replaced after opening. Refusing access; reopen only after checking the trusted directory.");
      }
    }
  }

  async #read(directory: string, name: string, limit: number, expectedHash?: string): Promise<Uint8Array> {
    await this.#checkDirectories();
    const path = join(directory, name);
    const initial = await fs.lstat(path, { bigint: true });
    if (!initial.isFile() || initial.isSymbolicLink()) {
      throw new StoreError("unsafe-path", "A store entry is not an ordinary file. Symlinks, junctions and special devices are not allowed.");
    }
    if (initial.size > BigInt(limit)) {
      throw new StoreError("record-limit", `A store entry exceeds its read limit of ${limit} bytes; it was not loaded or truncated.`);
    }
    const file = await fs.open(path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
    let bytes: Uint8Array;
    try {
      const opened = await file.stat({ bigint: true });
      if (!opened.isFile() || !sameFile(initial, opened) || opened.size !== initial.size) {
        throw new StoreError("unsafe-path", "A store entry changed while opening. Refusing a redirected or inconsistent read.");
      }
      const buffer = Buffer.alloc(Number(initial.size) + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
        if (bytesRead === 0) {
          break;
        }
        length += bytesRead;
      }
      const final = await file.stat({ bigint: true });
      if (BigInt(length) !== initial.size || final.size !== opened.size || final.mtimeNs !== opened.mtimeNs) {
        throw new StoreError("corrupt-record", "A store entry was incomplete or changed during reading; no partial content is returned.");
      }
      bytes = buffer.subarray(0, length);
    } finally {
      await file.close();
    }
    const remaining = await fs.lstat(path, { bigint: true });
    if (!remaining.isFile() || remaining.isSymbolicLink() || !sameFile(initial, remaining)) {
      throw new StoreError("unsafe-path", "A store entry was replaced during reading.");
    }
    await this.#checkDirectories();
    if (expectedHash !== undefined && hashBytes(bytes) !== expectedHash) {
      throw new StoreError("corrupt-record", "Stored bytes do not match the independently requested content hash. Restore the original bytes; hashes are never repaired automatically.");
    }
    return bytes;
  }

  async #publish(directory: string, name: string, input: Uint8Array, limit: number): Promise<void> {
    if (input.byteLength > limit) {
      throw new StoreError("record-limit", `A store entry exceeds its write limit of ${limit} bytes; nothing was truncated.`);
    }
    const bytes = Buffer.from(input);
    await this.#checkDirectories();
    const temporary = join(directory, `tmp-${randomUUID()}`);
    const destination = join(directory, name);
    const file = await fs.open(temporary, "wx", 0o600);
    try {
      try {
        await file.writeFile(bytes);
        await file.sync();
      } finally {
        await file.close();
      }
      await this.#checkDirectories();
      try {
        // link is atomic and refuses to replace an existing entry on both CI OSes.
        await fs.link(temporary, destination);
      } catch (error) {
        if (codeOf(error) !== "EEXIST") {
          throw error;
        }
        const existing = await this.#read(directory, name, limit);
        if (!bytes.equals(existing)) {
          throw new StoreError("write-conflict", "An existing store entry has different bytes. Refusing to overwrite or silently repair it.");
        }
      }
    } finally {
      await fs.unlink(temporary);
    }
    await syncDirectory(directory);
    const published = await this.#read(directory, name, limit);
    if (!bytes.equals(published)) {
      throw new StoreError("corrupt-record", "Published store bytes did not survive re-verification. No package can be accepted.");
    }
  }

  async putBlob(input: Uint8Array): Promise<string> {
    if (input.byteLength > PREPARATION_LIMITS.maxRootBytes) {
      throw new StoreError("record-limit", `A blob exceeds its write limit of ${PREPARATION_LIMITS.maxRootBytes} bytes; nothing was truncated.`);
    }
    const bytes = Buffer.from(input);
    const hash = hashBytes(bytes);
    const handle = `blob:${hash}`;
    try {
      await this.#publish(join(this.directory, "blobs"), digestOf(handle), bytes, PREPARATION_LIMITS.maxRootBytes);
      return handle;
    } catch (error) {
      rethrowIO(error);
    }
  }

  async getBlob(handle: string): Promise<Uint8Array> {
    const digest = digestOf(handle);
    try {
      return await this.#read(join(this.directory, "blobs"), digest, PREPARATION_LIMITS.maxRootBytes, `sha256:${digest}`);
    } catch (error) {
      rethrowIO(error);
    }
  }

  async putPackage(caseHandle: string, bytes: Uint8Array): Promise<void> {
    const digest = digestOf(caseHandle);
    try {
      await this.#publish(join(this.directory, "packages"), `${digest}.json`, bytes, PREPARATION_LIMITS.maxDocumentBytes);
    } catch (error) {
      rethrowIO(error);
    }
  }

  async getPackage(caseHandle: string): Promise<Uint8Array> {
    const digest = digestOf(caseHandle);
    try {
      // Package files are keyed by the independently expected case, not by a
      // self-reported package digest. The reducer must validate their provenance.
      return await this.#read(join(this.directory, "packages"), `${digest}.json`, PREPARATION_LIMITS.maxDocumentBytes);
    } catch (error) {
      rethrowIO(error);
    }
  }
}

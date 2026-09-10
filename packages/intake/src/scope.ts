import { lstat, realpath } from "node:fs/promises";
import type { BigIntStats } from "node:fs";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";

export class ScopeError extends Error {
  override readonly name = "ScopeError";
  readonly code = "unsafe-source-scope";
  constructor() {
    super("Use selected ordinary local files under the configured workspace. Redirected, replaced, outside-workspace and special-file paths are not accepted.");
  }
}

function key(path: string): string {
  return process.platform === "win32" ? path.toLowerCase() : path;
}

export function sameIdentity(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

export function isWithin(directory: string, path: string): boolean {
  const child = relative(directory, path);
  return child === "" || (!isAbsolute(child) && child !== ".." && !child.startsWith(`..${sep}`));
}

/** Pins ordinary directory identities; portable Node opens are not same-user race-proof. */
export class LocalFileScope {
  readonly directory: string;
  readonly #directories: Map<string, BigIntStats>;

  private constructor(directory: string, directories: Map<string, BigIntStats>) {
    this.directory = directory;
    this.#directories = directories;
  }

  static async open(directory: string): Promise<LocalFileScope> {
    if (!isAbsolute(directory) || directory.includes("\0") || directory.startsWith("\\\\")) {
      throw new ScopeError();
    }
    const absolute = resolve(directory);
    let current = parse(absolute).root;
    const directories = new Map<string, BigIntStats>();
    for (const component of ["", ...absolute.slice(current.length).split(sep).filter(Boolean)]) {
      const candidate = component === "" ? current : join(current, component);
      const stat = await lstat(candidate, { bigint: true });
      const canonical = await realpath(candidate);
      if (!stat.isDirectory() || stat.isSymbolicLink()
        || (component !== "" && key(dirname(canonical)) !== key(current))
        || !sameIdentity(stat, await lstat(canonical, { bigint: true }))) {
        throw new ScopeError();
      }
      directories.set(canonical, stat);
      current = canonical;
    }
    return new LocalFileScope(current, directories);
  }

  async check(): Promise<void> {
    for (const [path, expected] of this.#directories) {
      const stat = await lstat(path, { bigint: true });
      if (!stat.isDirectory() || stat.isSymbolicLink() || key(await realpath(path)) !== key(path)
        || !sameIdentity(expected, stat)) {
        throw new ScopeError();
      }
    }
  }

  async file(locator: string): Promise<{ path: string; stat: BigIntStats }> {
    if (locator.length === 0 || isAbsolute(locator) || /[:\0]/.test(locator)
      || locator.split(/[\\/]/).some((part) => part === "..")) {
      throw new ScopeError();
    }
    await this.check();
    const path = resolve(this.directory, locator);
    if (!isWithin(this.directory, path) || path === this.directory) {
      throw new ScopeError();
    }
    const parent = await LocalFileScope.open(dirname(path));
    if (!isWithin(this.directory, parent.directory)) {
      throw new ScopeError();
    }
    await this.check();
    const stat = await lstat(path, { bigint: true });
    if (!stat.isFile() || stat.isSymbolicLink() || key(await realpath(path)) !== key(path)) {
      throw new ScopeError();
    }
    return { path, stat };
  }
}

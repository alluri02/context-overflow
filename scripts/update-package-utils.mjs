import { createHash } from "node:crypto";
import { chmod, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const updateProduct = "context-overflow";
export const updateSchemaVersion = 1;
export const updateStateFile = "update-state.json";

export function digestBytes(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function listBundleFiles(root, prefix = "") {
  const directory = prefix.length === 0 ? root : join(root, ...prefix.split("/"));
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const path = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isSymbolicLink()) throw new Error(`Update bundles must not contain symbolic links: ${path}`);
    if (entry.isDirectory()) {
      files.push(...await listBundleFiles(root, path));
      continue;
    }
    if (!entry.isFile()) throw new Error(`Update bundles must contain only ordinary files: ${path}`);
    const bytes = await readFile(join(root, ...path.split("/")));
    files.push({ path, sha256: digestBytes(bytes), size: bytes.byteLength });
  }
  return files;
}

export async function writeUpdateState(root, version) {
  const files = (await listBundleFiles(root)).filter((file) => file.path !== updateStateFile);
  const state = {
    schemaVersion: updateSchemaVersion,
    product: updateProduct,
    version,
    files,
  };
  await writeFile(join(root, updateStateFile), `${JSON.stringify(state, null, 2)}\n`);
  return state;
}

export async function packageFile(root, digest) {
  const path = join(root, ...digest.path.split("/"));
  const bytes = await readFile(path);
  const mode = (await stat(path)).mode;
  return {
    ...digest,
    content: bytes.toString("base64"),
    ...((digest.path === "context-overflow" || (mode & 0o111) !== 0) ? { executable: true } : {}),
  };
}

export async function makeFullPackage(root, version, files) {
  return {
    schemaVersion: updateSchemaVersion,
    product: updateProduct,
    kind: "full",
    toVersion: version,
    files: await Promise.all(files.map((file) => packageFile(root, file))),
    delete: [],
  };
}

export async function makeDeltaPackage(previousRoot, previousVersion, currentRoot, currentVersion, currentFiles) {
  const previousFiles = await listBundleFiles(previousRoot);
  const previousByPath = new Map(previousFiles.map((file) => [file.path, file]));
  const currentPaths = new Set(currentFiles.map((file) => file.path));
  const changed = currentFiles.filter((file) => {
    const old = previousByPath.get(file.path);
    return old === undefined || old.sha256 !== file.sha256 || old.size !== file.size;
  });
  return {
    schemaVersion: updateSchemaVersion,
    product: updateProduct,
    kind: "delta",
    fromVersion: previousVersion,
    toVersion: currentVersion,
    files: await Promise.all(changed.map((file) => packageFile(currentRoot, file))),
    delete: previousFiles.map((file) => file.path).filter((path) => !currentPaths.has(path)).sort(),
  };
}

export async function writePackage(path, value) {
  const bytes = Buffer.from(`${JSON.stringify(value)}\n`);
  await writeFile(path, bytes);
  if (process.platform !== "win32") await chmod(path, 0o644);
  return { sha256: digestBytes(bytes), size: bytes.byteLength };
}

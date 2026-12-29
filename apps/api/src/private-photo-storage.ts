import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
function isInside(root: string, abs: string) {
  const rel = path.relative(root, abs);
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel);
}
export function privatePhotoStorage(mediaRoot: string, directory: string, missing: () => Error) {
  // Check each directory before descending, including when cleaning up paths returned by the DB.
  async function resolve(rel: string, create = false) {
    const abs = path.resolve(mediaRoot, rel);
    if (!isInside(mediaRoot, abs) || !isInside(path.join(mediaRoot, directory), abs) || path.relative(mediaRoot, abs) !== rel) throw missing();
    let parent = mediaRoot;
    if (create) await mkdir(parent, { recursive: true });
    for (const part of path.dirname(rel).split(path.sep)) {
      parent = path.join(parent, part);
      if (create) await mkdir(parent, { recursive: true });
      if (!(await lstat(parent)).isDirectory()) throw missing();
    }
    return abs;
  }
  async function safeUnlink(paths: readonly string[]) {
    for (const rel of paths) {
      try { await unlink(await resolve(rel)); } catch { /* best effort after commit or rollback */ }
    }
  }
  async function writeAtomic(rel: string, data: Buffer) {
    const abs = await resolve(rel, true);
    const tmp = `${abs}.${randomUUID()}.tmp`;
    try {
      await writeFile(tmp, data, { flag: "wx", mode: 0o600 });
      await rename(tmp, abs);
    } catch (error) { await unlink(tmp).catch(() => {}); throw error; }
  }
  async function read(rel: string) {
    try {
      const abs = await resolve(rel);
      if (!(await lstat(abs)).isFile()) throw missing();
      return await readFile(abs);
    } catch { throw missing(); }
  }
  return { safeUnlink, writeAtomic, read };
}

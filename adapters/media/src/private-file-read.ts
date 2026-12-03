import { constants } from "node:fs";
import type { Stats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";

export function isContainedPath(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

export interface VerifiedPrivateFileReadOptions {
  readonly file: string;
  readonly root: string;
  readonly expected: Stats;
  readonly expectedSize: number;
  readonly assertActive: () => void;
  readonly assertAvailable: (ok: unknown) => void;
}

/**
 * Opens and reads a private file using O_NOFOLLOW | O_NONBLOCK while verifying
 * inode/dev/size/mtime stability and canonical realpath containment before and after reading.
 */
export async function readVerifiedPrivateFile(options: VerifiedPrivateFileReadOptions): Promise<Buffer> {
  const { file, root, expected, expectedSize, assertActive, assertAvailable } = options;
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await handle.stat();
    assertAvailable(before.isFile() && before.dev === expected.dev && before.ino === expected.ino && before.size === expectedSize);
    const buffer = Buffer.alloc(expectedSize + 1);
    let length = 0;
    while (length < buffer.length) {
      assertActive();
      const chunk = await handle.read(buffer, length, buffer.length - length, length);
      if (chunk.bytesRead === 0) break;
      length += chunk.bytesRead;
    }
    const after = await handle.stat();
    const current = await lstat(file);
    assertAvailable(
      length === expectedSize && after.size === before.size && after.mtimeMs === before.mtimeMs
      && after.ino === current.ino && after.dev === current.dev
      && !current.isSymbolicLink() && isContainedPath(root, await realpath(file))
    );
    return buffer.subarray(0, length);
  } finally {
    await handle.close();
  }
}

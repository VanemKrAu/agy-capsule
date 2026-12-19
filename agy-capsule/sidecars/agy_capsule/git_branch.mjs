import { readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Only read Git's small control files. A workspace may be a subdirectory
// of a checkout, or point at a separate Git directory via a .git file.
function readControlFile(path) {
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > 8192) return '';
  return readFileSync(path, 'utf8').trimEnd();
}

export function readGitBranch(uri) {
  try {
    const url = new URL(uri);
    if (url.protocol !== 'file:' || url.hostname) return null;
    const path = resolve(fileURLToPath(url));
    if (path.startsWith('\\\\') || !statSync(path).isDirectory()) return null;
    for (let dir = path; ; dir = dirname(dir)) {
      let gitDir = join(dir, '.git');
      const marker = statSync(gitDir, { throwIfNoEntry: false });
      if (!marker) {
        if (dirname(dir) === dir) return null;
        continue;
      }
      if (marker.isFile()) {
        const pointer = /^gitdir: (.+)$/.exec(readControlFile(gitDir));
        if (!pointer) return null;
        gitDir = resolve(dir, pointer[1]);
        if (gitDir.startsWith('\\\\')) return null;
      }
      const head = readControlFile(join(gitDir, 'HEAD'));
      const branch = /^ref: refs\/heads\/([^\s]+)$/.exec(head)?.[1];
      if (!branch && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(head)) return null;
      // Submodules also use a .git file. Only linked worktrees have commondir.
      const worktree = !!statSync(join(gitDir, 'commondir'), { throwIfNoEntry: false })?.isFile();
      return { path, ref: branch || head, detached: !branch, worktree };
    }
  } catch {
    // Removed worktree, inaccessible folder or invalid URI.
    return null;
  }
}

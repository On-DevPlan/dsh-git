// dsh-git new --from 的目录导入：把既有目录的内容复制进新检出的版本分支，并返回文件数。
//
// 跳过的东西：
//   - .git / node_modules：版本历史与依赖由 Git 管，不重复带进来；
//   - tree.json / tree.json.bak / .dsh-git / guide.txt / .gitignore：
//     dsh-git 自己的本地元数据。尤其是 .gitignore——覆盖它会让 tree.json 失去忽略，
//     破坏「元数据不入库」铁律。
// 符号链接也跳过（跨机器会失效）。所有普通文件原样复制。
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const SKIP = new Set([
  '.git',
  'node_modules',
  'tree.json',
  'tree.json.bak',
  '.dsh-git',
  'guide.txt',
  '.gitignore',
]);

/** 把 src 目录的内容递归复制进 dest（dest 已存在），返回复制的普通文件数。 */
export function copyDirInto(src: string, dest: string): number {
  let files = 0;
  const walk = (from: string, to: string): void => {
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      if (SKIP.has(entry.name)) continue;
      const s = join(from, entry.name);
      const d = join(to, entry.name);
      if (entry.isDirectory()) {
        mkdirSync(d, { recursive: true });
        walk(s, d);
      } else if (entry.isFile()) {
        copyFileSync(s, d);
        files++;
      }
    }
  };
  walk(src, dest);
  return files;
}

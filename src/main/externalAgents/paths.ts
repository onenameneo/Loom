import { realpathSync } from "fs";
import { basename, resolve } from "path";

/** 项目身份统一用真实路径；目录已删除时退回绝对路径。 */
export function normalizeCwd(cwd: string): string {
  const absolute = resolve(cwd);
  try {
    return realpathSync.native(absolute);
  } catch {
    return absolute;
  }
}

export function projectName(cwd: string): string {
  return basename(cwd) || cwd;
}

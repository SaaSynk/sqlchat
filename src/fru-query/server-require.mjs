import { createRequire } from "node:module";
import { isAbsolute, join } from "node:path";

export function serverRequire(packageRoot = process.cwd()) {
  if (typeof packageRoot !== "string" || !isAbsolute(packageRoot)) throw new TypeError("Invalid module root");
  return createRequire(join(packageRoot, "package.json"));
}

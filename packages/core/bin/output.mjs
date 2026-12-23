import {
  closeSync,
  constants,
  fstatSync,
  ftruncateSync,
  openSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";

// Shared by the Node CLIs only. Keep filesystem imports out of browser bundles.
export function outputPath(args, input, extension, suffix) {
  const index = args.indexOf("-o");
  if (index === -1) return `${input.replace(extension, "")}${suffix}`;
  const requested = args[index + 1];
  if (!requested || requested.startsWith("--")) {
    throw new Error("Missing output path after -o.");
  }
  return requested;
}

export function writeOutput(input, output, data) {
  const source = statSync(resolve(input), { bigint: true });
  // Open without truncating. Check the actual handle so links and path aliases cannot erase input.
  const fd = openSync(resolve(output), constants.O_WRONLY | constants.O_CREAT);
  try {
    const target = fstatSync(fd, { bigint: true });
    if (source.dev === target.dev && source.ino === target.ino) {
      throw new Error("Refusing to overwrite the input file. Choose a different path with -o.");
    }
    ftruncateSync(fd);
    writeFileSync(fd, data, "utf8");
  } finally {
    closeSync(fd);
  }
}

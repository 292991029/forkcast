import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const pkgDir = resolve("node_modules/@everruns/bashkit-wasm");
console.log("Checking package at:", pkgDir);
console.log("Exists:", existsSync(pkgDir));
if (!existsSync(pkgDir)) {
  process.exit(1);
}

const pkgJson = JSON.parse(readFileSync(resolve(pkgDir, "package.json"), "utf8"));
console.log("Name:", pkgJson.name, "Version:", pkgJson.version);
console.log("Exports:", JSON.stringify(pkgJson.exports, null, 2));
console.log("Files in package:", readdirSync(pkgDir));

const mod = await import("@everruns/bashkit-wasm");
console.log("Module exports:", Object.keys(mod));

const wasmBytes = readFileSync(resolve(pkgDir, "bashkit_wasm_bg.wasm"));
if (typeof mod.initBashkit === "function") {
  await mod.initBashkit(wasmBytes);
} else if (typeof mod.default === "function") {
  await mod.default(wasmBytes);
}

const Bash = mod.Bash;
if (!Bash) {
  console.error("Bash class not found in exports!");
  process.exit(1);
}

console.log("Bash prototype methods:", Object.getOwnPropertyNames(Bash.prototype));
console.log("Bash static methods:", Object.getOwnPropertyNames(Bash));

const bash = new Bash({
  cwd: "/workspace",
  env: { APP_ENV: "dev" },
  maxLoopIterations: 2000,
  maxCommands: 2000,
  timeoutMs: 5000,
});
const tests = [
  ["echo+pipe", 'echo "hello world" | tr a-z A-Z'],
  ["jq", `echo '{"a":1,"b":[{"c":2},{"c":3}]}' | jq '.b[].c'`],
  ["awk", `printf "a 10\\nb 20\\n" | awk '{s+=$2} END {print s}'`],
  ["sed", `echo "foo bar foo" | sed 's/foo/baz/g'`],
  ["grep+sort+uniq", `printf "err\\nok\\nerr\\nwarn\\n" | grep -v ok | sort | uniq -c`],
  [
    "find+fs",
    `mkdir -p "/workspace/my dir" && echo hi > "/workspace/my dir/test.txt" && find /workspace -type f`,
  ],
  ["bash-loop", `for i in 1 2 3; do echo "item-$i"; done`],
  ["env+pwd", `echo "$PWD|$APP_ENV"`],
];

for (const [label, cmd] of tests) {
  try {
    const res = await bash.execute(cmd);
    console.log(
      `[PASS] ${label}: exit=${res.exitCode} stdout=${JSON.stringify(res.stdout?.trim())} stderr=${JSON.stringify(res.stderr?.trim())}`,
    );
  } catch (err) {
    console.log(`[FAIL] ${label}:`, err?.message || err);
  }
}

const fs = bash.fs();
console.log("fs().ls('/workspace'):", fs.ls("/workspace"));
console.log("fs().ls('/workspace/my dir'):", fs.ls("/workspace/my dir"));
console.log(
  "fs().readFile('/workspace/my dir/test.txt'):",
  JSON.stringify(fs.readFile("/workspace/my dir/test.txt")),
);
fs.free?.();

// Test infinite loop behavior with default / explicit limits
try {
  const limited = new Bash({ maxLoopIterations: 100, maxCommands: 100, timeoutMs: 2000 });
  const t0 = Date.now();
  const res = await limited.execute("while true; do :; done");
  console.log(
    `[LOOP TEST] finished in ${Date.now() - t0}ms exit=${res.exitCode} stderr=${JSON.stringify(res.stderr?.trim())}`,
  );
  limited.free?.();
} catch (err) {
  console.log(`[LOOP TEST THREW]:`, err?.message || err);
}
bash.free?.();

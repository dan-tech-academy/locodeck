// Makes dist/: the JavaScript with esbuild and the types with tsc.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("./", import.meta.url));
const out = `${root}dist/`;
rmSync(out, { recursive: true, force: true });

await build({
  absWorkingDir: root,
  entryPoints: ["src/index.ts", "src/server.ts"],
  outdir: out,
  bundle: true,
  // what both entries need is one file, and the code for editing is one that nobody loads before its time
  splitting: true,
  format: "esm",
  target: "es2022",
  external: ["react"],
  logLevel: "warning",
});

// Only the entry for components is marked for the browser. The code it shares with the entry for servers
// has to run on both sides.
const DIRECTIVE = '"use client";\n';
for (const file of readdirSync(out)) {
  const code = readFileSync(out + file, "utf8").replaceAll(DIRECTIVE, "");
  writeFileSync(out + file, file === "index.js" ? DIRECTIVE + code : code);
  console.log(`${file}: ${code.length} characters`);
}

execFileSync("npx", ["tsc", "-p", root], { stdio: "inherit", cwd: root });

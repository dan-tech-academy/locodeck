// How much JavaScript the same small app gets from this package and from Tolgee's: a provider, a hook, a
// text with a link in it, a plural, and two languages from an address. Both are bundled the same way, for
// production, without React, and compressed with gzip as a server sends them. Tolgee's packages come in
// their newest versions, into a folder that is gone afterwards.
//
// npm run build && npm run size
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

const here = fileURLToPath(new URL("./", import.meta.url));

// What a page loads at once, and what it loads only when it is asked for, in bytes
async function measure(app, nodePaths) {
  const { metafile, outputFiles } = await build({
    absWorkingDir: here,
    entryPoints: [app],
    outdir: "out",
    write: false,
    metafile: true,
    bundle: true,
    splitting: true,
    minify: true,
    format: "esm",
    target: "es2022",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    // as Vite, webpack and Next.js do for production. Without the first one, Tolgee's package gives the
    // build for development, with all its tools for editing in it.
    conditions: ["production", "module"],
    external: ["react", "react/jsx-runtime", "react-dom"],
    nodePaths,
    logLevel: "warning",
  });
  const files = Object.entries(metafile.outputs);
  const atOnce = new Set();
  const follow = (path) => {
    if (atOnce.has(path)) return;
    atOnce.add(path);
    for (const next of metafile.outputs[path].imports) if (next.kind === "import-statement" && !next.external) follow(next.path);
  };
  follow(files.find(([, { entryPoint }]) => entryPoint === app)[0]);
  const sum = (chosen) => {
    const contents = files.flatMap(([path], i) => (chosen(path) ? [outputFiles[i].contents] : []));
    return { minified: contents.reduce((all, file) => all + file.length, 0), gzip: contents.reduce((all, file) => all + gzipSync(file, { level: 9 }).length, 0) };
  };
  return { atOnce: sum((path) => atOnce.has(path)), later: sum((path) => !atOnce.has(path)), inputs: metafile.inputs };
}

const folder = mkdtempSync(join(tmpdir(), "locodeck-size-"));
try {
  writeFileSync(join(folder, "package.json"), JSON.stringify({ private: true }));
  const packages = ["@tolgee/react", "@tolgee/format-icu"];
  execFileSync("npm", ["install", "--no-audit", "--no-fund", "--silent", "react", ...packages.map((name) => `${name}@latest`)], { cwd: folder, stdio: "inherit" });
  const versionOf = (name) => createRequire(join(folder, "package.json"))(`${name}/package.json`).version;
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

  const ours = await measure("app-locodeck.jsx", []);
  const theirs = await measure("app-tolgee.jsx", [join(folder, "node_modules")]);
  console.table({
    [`@locodeck/react ${version}`]: ours.atOnce,
    [packages.map((name) => `${name} ${versionOf(name)}`).join(" + ")]: theirs.atOnce,
    "editing, loaded on the first Alt": ours.later,
  });
  const files = Object.keys(theirs.inputs);
  if (files.some((file) => /development|tools/.test(file))) throw new Error(`This is not Tolgee's build for production: ${files.join(", ")}`);
  console.log(`${((ours.atOnce.gzip / theirs.atOnce.gzip) * 100).toFixed(0)}% of Tolgee's`);
  if (theirs.later.gzip) console.log(`Tolgee's app also loads ${theirs.later.gzip} bytes later`);
} finally {
  rmSync(folder, { recursive: true, force: true });
}

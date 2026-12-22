import { Hono } from "hono";
import type { Bindings, Variables } from "./types.ts";

// Serves the zero-dependency CLI straight from the instance, so `curl <origin>/install.sh | sh`
// installs a copy that already points at this instance.
export const cliDistRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

const DEFAULT_LINE = /^const DEFAULT_BASE_URL = ".*";$/m;

async function cliSource(origin: string): Promise<string> {
  // Imported lazily: wrangler bundles this file as a text module (see "rules" in wrangler.jsonc),
  // while Node-based tooling that imports the Worker never executes the CLI.
  const mod = (await import("../cli/bin/locodeck.mjs")) as { default: string };
  const src = mod.default;
  if (!DEFAULT_LINE.test(src)) throw new Error("CLI source is missing its DEFAULT_BASE_URL line");
  return src.replace(DEFAULT_LINE, `const DEFAULT_BASE_URL = ${JSON.stringify(origin)};`);
}

function text(body: string, contentType: string, filename?: string): Response {
  return new Response(body, {
    headers: {
      "content-type": `${contentType}; charset=utf-8`,
      "cache-control": "public, max-age=300",
      ...(filename ? { "content-disposition": `inline; filename="${filename}"` } : {}),
    },
  });
}

// Origins come from the request URL, which only holds scheme, host and port: safe to embed in a
// shell string, but quote-checked anyway so a script can never be broken out of.
function shellSafeOrigin(origin: string): string {
  if (!/^https?:\/\/[A-Za-z0-9.\-:[\]]+$/.test(origin)) throw new Error("Unexpected origin");
  return origin;
}

cliDistRoutes.get("/cli/locodeck.mjs", async (c) => {
  const origin = new URL(c.req.url).origin;
  return text(await cliSource(origin), "text/javascript", "locodeck.mjs");
});

cliDistRoutes.get("/install.sh", (c) => {
  const origin = shellSafeOrigin(new URL(c.req.url).origin);
  return text(installSh(origin), "text/x-shellscript", "install.sh");
});

cliDistRoutes.get("/install.ps1", (c) => {
  const origin = shellSafeOrigin(new URL(c.req.url).origin);
  return text(installPs1(origin), "text/plain", "install.ps1");
});

function installSh(origin: string): string {
  return `#!/bin/sh
# locodeck CLI installer for macOS and Linux.
# Downloads the single-file CLI from ${origin} and puts it on your PATH.
#   curl -fsSL ${origin}/install.sh | sh
# Set LOCODECK_INSTALL_DIR to choose the target directory (default: ~/.local/bin).
set -eu

ORIGIN="${origin}"
INSTALL_DIR="\${LOCODECK_INSTALL_DIR:-$HOME/.local/bin}"
# The CLI keeps its .mjs extension: Node.js 18 and 20 run a file as an ES module only because of
# it (or a package.json nearby). The locodeck command is a small launcher next to it.
SCRIPT="$INSTALL_DIR/locodeck.mjs"
TARGET="$INSTALL_DIR/locodeck"

if ! command -v node >/dev/null 2>&1; then
  echo "locodeck needs Node.js 18 or newer: https://nodejs.org" >&2
  exit 1
fi
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "locodeck needs Node.js 18 or newer, found $(node -v)" >&2
  exit 1
fi

mkdir -p "$INSTALL_DIR"
TMP="$SCRIPT.download.$$"
LAUNCHER="$TARGET.new.$$"
trap 'rm -f "$TMP" "$LAUNCHER"' EXIT
if command -v curl >/dev/null 2>&1; then
  curl -fsSL "$ORIGIN/cli/locodeck.mjs" -o "$TMP"
elif command -v wget >/dev/null 2>&1; then
  wget -qO "$TMP" "$ORIGIN/cli/locodeck.mjs"
else
  echo "locodeck installer needs curl or wget" >&2
  exit 1
fi
mv -f "$TMP" "$SCRIPT"
cat > "$LAUNCHER" <<'EOF'
#!/bin/sh
exec node "$(dirname "$0")/locodeck.mjs" "$@"
EOF
chmod +x "$LAUNCHER"
mv -f "$LAUNCHER" "$TARGET"
trap - EXIT

# report success only once the installed command has started
if ! VERSION=$("$TARGET" version); then
  echo "locodeck was installed to $TARGET but does not start with Node.js $(node -v)" >&2
  exit 1
fi
echo "Installed locodeck $VERSION to $TARGET"
case ":$PATH:" in
  *":$INSTALL_DIR:"*) ;;
  *) echo "Add it to your PATH:  export PATH=\\"$INSTALL_DIR:\\$PATH\\"" ;;
esac
echo "Next: locodeck login --token <token>   (create one at $ORIGIN/#/developers/tokens)"
`;
}

function installPs1(origin: string): string {
  return `# locodeck CLI installer for Windows (PowerShell).
#   irm ${origin}/install.ps1 | iex
# Set LOCODECK_INSTALL_DIR to choose the target directory (default: ~\\.locodeck\\bin).
$ErrorActionPreference = "Stop"
$Origin = "${origin}"

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw "locodeck needs Node.js 18 or newer: https://nodejs.org"
}
$major = [int](node -p "process.versions.node.split('.')[0]")
if ($major -lt 18) { throw "locodeck needs Node.js 18 or newer, found $(node -v)" }

$Dir = if ($env:LOCODECK_INSTALL_DIR) { $env:LOCODECK_INSTALL_DIR } else { Join-Path $HOME ".locodeck\\bin" }
New-Item -ItemType Directory -Force -Path $Dir | Out-Null
Invoke-WebRequest -UseBasicParsing -Uri "$Origin/cli/locodeck.mjs" -OutFile (Join-Path $Dir "locodeck.mjs")
Set-Content -Path (Join-Path $Dir "locodeck.cmd") -Value '@node "%~dp0locodeck.mjs" %*' -Encoding ASCII

$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if (-not (($userPath -split ";") -contains $Dir)) {
  $newPath = if ([string]::IsNullOrEmpty($userPath)) { $Dir } else { "$userPath;$Dir" }
  [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
  Write-Host "Added $Dir to your user PATH. Open a new terminal to use it."
}
Write-Host "Installed locodeck to $Dir"
Write-Host "Next: locodeck login --token <token>   (create one at $Origin/#/developers/tokens)"
`;
}

// Copy-ready snippets for the CLI, SDK, MCP clients and REST API, always built from
// the origin this dashboard is served from.
export const origin = () => location.origin;
export const mcpUrl = () => `${origin()}/mcp`;

export function cliInstall() {
  const o = origin();
  return {
    unix: `curl -fsSL ${o}/install.sh | sh`,
    windows: `irm ${o}/install.ps1 | iex`,
    manual: `curl -fsSLo locodeck.mjs ${o}/cli/locodeck.mjs\nnode locodeck.mjs --help`,
  };
}

export function cliQuickstart(slug = "my-app", lang = "vi") {
  return [
    "# Sign in with a personal access token",
    "locodeck login --token <your-token>",
    "",
    "# Link this folder to the project",
    `locodeck init --project ${slug}`,
    "",
    "# Download translations to ./locales, then upload your edits",
    "locodeck pull",
    "locodeck push",
    "",
    "# Fill missing strings with machine translation",
    `locodeck translate --lang ${lang}`,
  ].join("\n");
}

export function cliCi(slug = "my-app") {
  return [`export LOCODECK_API_KEY=ldk_prj_...`, `export LOCODECK_PROJECT=${slug}`, "locodeck pull"].join("\n");
}

export function sdkSnippet(slug = "my-app", lang = "vi", key = "home.title", text = "Welcome") {
  const o = origin();
  return [
    `<script src="${o}/sdk/locodeck.js"></script>`,
    "<script>",
    "  Locodeck.init({",
    `    baseUrl: "${o}",`,
    `    project: "${slug}",`,
    `    apiKey: "ldk_prj_...", // read scope on public pages`,
    `    language: "${lang}",`,
    "  });",
    "  Locodeck.load();",
    "</script>",
    "",
    `<span data-lk="${key}">${text}</span>`,
  ].join("\n");
}

export function restCurl(path = "/v1/projects") {
  return `curl ${origin()}${path} \\\n  -H "Authorization: Bearer $LOCODECK_TOKEN"`;
}

// MCP client setups. `steps` are plain sentences; `code` is optional.
export function mcpClients() {
  const url = mcpUrl();
  return [
    {
      id: "claude",
      label: "Claude",
      steps: [
        "In Claude (web or desktop), open Settings, then Connectors, and choose Add custom connector.",
        "Name it locodeck and paste the server URL.",
        "Choose Connect. A locodeck window opens; review the access and choose Allow.",
      ],
    },
    {
      id: "chatgpt",
      label: "ChatGPT",
      steps: [
        "In ChatGPT, open Settings, then Apps and Connectors, and turn on Developer mode under Advanced settings.",
        "Create a connector, paste the server URL and pick OAuth as the authentication.",
        "Approve access in the locodeck window that opens.",
      ],
    },
    {
      id: "claude-code",
      label: "Claude Code",
      steps: ["Add the server, then run /mcp inside Claude Code and choose locodeck to sign in."],
      code: `claude mcp add --transport http locodeck ${url}`,
      lang: "shell",
    },
    {
      id: "codex",
      label: "Codex",
      steps: ["Add the server, then sign in when Codex asks for authorization."],
      code: `codex mcp add locodeck --url ${url}`,
      lang: "shell",
    },
    {
      id: "cursor",
      label: "Cursor",
      steps: ["Add this to ~/.cursor/mcp.json (or .cursor/mcp.json in a project). Cursor shows a Connect button that opens the locodeck sign-in."],
      code: JSON.stringify({ mcpServers: { locodeck: { url } } }, null, 2),
      lang: "json",
    },
    {
      id: "vscode",
      label: "VS Code",
      steps: ["Add this to .vscode/mcp.json, then start the server from the editor. VS Code opens the locodeck sign-in."],
      code: JSON.stringify({ servers: { locodeck: { type: "http", url } } }, null, 2),
      lang: "json",
    },
  ];
}

export function mcpTokenVariants() {
  const url = mcpUrl();
  return {
    claudeCode: `claude mcp add --transport http locodeck ${url} \\\n  --header "Authorization: Bearer $LOCODECK_TOKEN"`,
    json: JSON.stringify({ mcpServers: { locodeck: { url, headers: { Authorization: "Bearer <PAT or ldk_prj_ key>" } } } }, null, 2),
  };
}

export function mcpStdio() {
  return JSON.stringify(
    { mcpServers: { locodeck: { command: "locodeck", args: ["mcp"], env: { LOCODECK_API_KEY: "ldk_prj_..." } } } },
    null,
    2,
  );
}

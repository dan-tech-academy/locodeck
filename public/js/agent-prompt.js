// What somebody gives to their coding agent so that it sets locodeck up in a repository. It is written for
// the agent, and in English in every language of the page.
import { origin } from "./snippets.js";

// The prompt behind "Set up with an AI agent": pasted into a coding agent, it installs the CLI
// and the MCP server, links the repository to this project and pushes the translations the
// repository already has. `key` is a project API key made for the agent. Every command in it is
// one the CLI runs as written (test/cli.test.mjs checks that).
export function agentSetupPrompt({ origin: o = origin(), project }) {
  const slug = project.slug;
  const base = project.languages.find((l) => l.is_base)?.tag || "en";
  const tags = project.languages.map((l) => l.tag);
  // every command that is not run inside the linked repository names the instance itself: the same
  // slug can be a different project on another instance this machine has a key or login for
  const login = `locodeck login --project ${slug} --base-url ${o}`;
  const mcpArgs = ["mcp", "--project", slug, "--base-url", o];
  const mcpCommand = `locodeck ${mcpArgs.join(" ")}`;
  const stdio = JSON.stringify({ mcpServers: { locodeck: { command: "locodeck", args: mcpArgs } } });
  const vscode = JSON.stringify({ servers: { locodeck: { type: "stdio", command: "locodeck", args: mcpArgs } } });
  return `Connect this repository to locodeck, my translation management system, and upload the translations it already has.

Project details
- locodeck instance: ${o}
- Project: ${project.name} (slug: ${slug})
- Base (source) language: ${base}
- Languages already in the project: ${tags.join(", ")}

You need no API key or password: in step 2 you ask for access to this one project, and I approve it in my browser. Never ask me to paste a key, a token or a password into this chat.

Run these steps yourself, from the root of the repository. If a step fails, stop and show me the command and its error instead of working around it.

1. Install the locodeck CLI (it needs Node.js 18 or newer).
   macOS, Linux or WSL: curl -fsSL ${o}/install.sh | sh
   Windows PowerShell: irm ${o}/install.ps1 | iex
   If locodeck is not on your PATH afterwards, call it by the full path the installer printed.

2. Ask me for access to the project:
   ${login}
   It prints a link and a code. Show me both, and ask me to open the link, check that the page shows the same code, and approve. If it says instead that this machine already has a working key for the project, go on with step 3. Then run:
   ${login} --wait
   It waits until I have decided, then saves a key for this project in ~/.locodeck/config.json, outside the repository, without printing it. If your tool stops the command before I decide, run it again: it continues the same request. If I deny the request, stop and ask me what to do. If the request expires (after 15 minutes), start again with the first command.

3. Add the locodeck MCP server to your own MCP settings, so you can work on these translations later. The server is the command ${mcpCommand}. It uses the key saved in step 2, so the configuration holds no secret.
   Claude Code: claude mcp add locodeck -- ${mcpCommand}
   Codex: codex mcp add locodeck -- ${mcpCommand}
   Cursor (.cursor/mcp.json), Windsurf, Gemini CLI and most other clients: ${stdio}
   VS Code (.vscode/mcp.json): ${vscode}
   If your app does not load your shell's PATH, use the full paths of locodeck and node. On Windows, start it through cmd /c. New MCP servers usually load after a restart; the remaining steps only need the CLI.

4. Find the translation files: for example locales/en.json, public/locales/en/common.json, src/i18n/vi.json, messages/*.json, *.po, *.xlf, *.csv, *.xlsx, *.yaml, config/locales/*.yml, *.properties, *.resx, Android and Compose values/strings.xml, iOS .strings, .stringsdict or .xcstrings, Flutter .arb. Skip dependencies, build output and test fixtures. Work out which language each file holds and which language is the source.

5. Link the repository to the project:
   locodeck init --project ${slug} --base-url ${o} --dir <folder> --format <format>
   <format> is one of json (nested JSON), flat-json (JSON with dotted keys), i18next, yaml, flat-yaml, rails-yaml, properties, resx, csv, xlsx, po, xliff, apple-xliff (from Xcode), android-xml, compose-xml, ios-strings, ios-stringsdict, xcstrings or arb. JSON with {{name}} or keys such as item_one and item_other is i18next.
   <folder> holds the files of every language: locales for locales/en.json, public/locales for public/locales/en/common.json, config/locales for Rails, the res folder for Android, the folder with the .lproj folders or with Localizable.xcstrings for iOS. ${o}/docs/cli#where-the-files-are lists what each format expects.
   This writes .locodeck.json, which holds no secrets and keeps the next commands on this project and instance.

6. Add the languages the files hold (languages already in the project are skipped):
   locodeck languages add <tag> <tag> ...
   If the source language is not ${base}, make it the base language: locodeck languages add <tag> --base

7. Push the translations. Pushing again is safe: it only writes what changed.
   - The files in the linked folder: locodeck push
     A line that starts with "left out" names a string locodeck has no place for, and why: list those in your summary.
   - Any other file in one of these formats: locodeck push --file <path> --lang <tag> --format <format>, with the format of that file, which can differ from the linked one. When one language is split over several files (such as InfoPlist.strings on iOS), add --namespace <file name without extension>.
   - Another format: convert each file to nested JSON in a temporary folder outside the repository, push it with --file <path> --lang <tag> --format json, then delete the temporary files. Keep keys and placeholders such as {name} or %s exactly as they are, and write plural forms as one ICU message, such as {count, plural, one {# file} other {# files}}.

8. Check the result: locodeck stats

When you are done, tell me which files you pushed, how many keys each language has, what you skipped and why, and whether I need to restart you before the locodeck MCP tools appear. Do not edit the existing translation files and do not commit anything; I will review the changes.
`;
}

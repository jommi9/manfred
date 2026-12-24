import { PLUGIN_HOST_API_VERSION, PROJECT_PUBLISHER, isPluginId } from "../shared/plugin-manifest.js";
import { PROJECT_PLUGINS_DIRECTORY } from "../shared/project-layout.js";
import { PLUGIN_MANIFEST_PATH } from "../shared/plugins.js";

// A new panel a person makes for one project from the app: the smallest
// `project/<name>` plugin that loads and opens, with one center panel and a
// project menu command to open it, so the project's agent builds it out from
// a package that already works.

/** The panel's id in its manifest. */
export const NEW_PANEL_ID = "main";
/** The longest name a panel can be given, as a manifest's `displayName` allows. */
export const NEW_PANEL_TITLE_MAX = 80;
/** The longest description of what it should do. The agent is given all of it. */
export const NEW_PANEL_PURPOSE_MAX = 4000;
/** As much of it as a manifest's `description` holds. */
const DESCRIPTION_MAX = 300;

export interface NewProjectPanel {
  /** What the person called it, shown as the panel's title and in the project menu. */
  title: string;
  /** What it should do, in the person's words; the agent is asked about it when there are none. */
  purpose?: string;
}

/**
 * The `<name>` of `project/<name>` for a panel called `title`: its letters
 * and digits in lowercase, joined with hyphens, or `panel` when it has none
 * of those; then the first that `taken` says is free, with a number after it.
 */
export function projectPanelName(title: string, taken: (name: string) => boolean): string {
  const base = title.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || "panel";
  for (let index = 1; ; index += 1) {
    const name = index === 1 ? base : `${base}-${index}`;
    if (isPluginId(`${PROJECT_PUBLISHER}/${name}`) && !taken(name)) return name;
  }
}

/** The package's files by their path inside it. */
export function projectPanelFiles(id: string, panel: NewProjectPanel): Record<string, string> {
  const title = panel.title.trim();
  const purpose = shortened(panel.purpose?.trim() ?? "");
  const manifest = {
    id,
    version: "0.1.0",
    engines: { "ohmygame-api": `^${PLUGIN_HOST_API_VERSION}` },
    displayName: title,
    description: purpose || `${title}, a panel this project made for itself.`,
    // The page components its page loads.
    ui: { major: 1 },
    contributes: {
      panels: [{ id: NEW_PANEL_ID, title, area: "center", entry: "./ui/panel.html" }],
      commands: [{ id: "open", title, run: { openPanel: NEW_PANEL_ID }, slots: [{ slot: "project.menu" }] }],
    },
  };
  return {
    [PLUGIN_MANIFEST_PATH]: `${JSON.stringify(manifest, null, 2)}\n`,
    "ui/panel.html": `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(title)}</title>
  <link rel="stylesheet" href="/_ohmygame/plugin-ui.css">
  <script type="module" src="/_ohmygame/ui/1/index.js"></script>
  <script type="module" src="./panel.js"></script>
</head>
<body>
  <omg-empty id="start" heading="${escapeHtml(title)}"
    description="${escapeHtml(purpose || "A new panel for this project.")}"></omg-empty>
</body>
</html>
`,
    "ui/panel.js": `import { connect } from "/_ohmygame/plugin-ui.js";

// This panel's page. The project's agent builds it out: ask it in chat.
const host = await connect();
const project = await host.request("project.info");
document.querySelector("#start").setAttribute("heading", \`\${document.title} · \${project.name}\`);
`,
  };
}

/** What the project's agent is asked to do with the new panel; in English, as all text sent to the agent. */
export function newProjectPanelPrompt(id: string, panel: NewProjectPanel): string {
  const folder = `${PROJECT_PLUGINS_DIRECTORY}/${id}`;
  const purpose = panel.purpose?.trim();
  return [
    `I started a new panel for this project, "${panel.title.trim()}": the plugin ${id} in ${folder}/, with one center panel (ui/panel.html and ui/panel.js) and a project menu command that opens it. It already loads.`,
    purpose ? `It should: ${purpose}` : "Ask me what it should do before you build it.",
    `Read project_guide({ topic: "plugins" }) and build it out in that folder, asking in its manifest only for the capabilities the page needs. Keep its id, its center panel and its project menu command.`,
    "Then say what it does and what I should check.",
  ].join("\n\n");
}

/** Text on one line, cut to what a manifest's `description` holds. */
function shortened(text: string): string {
  const characters = [...text.replace(/\s+/g, " ")];
  return characters.length > DESCRIPTION_MAX ? `${characters.slice(0, DESCRIPTION_MAX - 1).join("").trimEnd()}…` : characters.join("");
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

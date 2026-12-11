import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { addProviderModelConfig, writeGlobalDefaultModel } from "../src/main/modelConfig/files";
import type { PersistedMessage } from "../src/main/store/store";
import { dbPath, SqliteStore } from "../src/main/store/sqliteStore";

const projectName = "Courtyard research";
const sessionName = "A cooler library courtyard";
const question = "How can we cool the library courtyard without closing it?";
const branchQuestion = "Which direction should we explore next?";
const chartTitle = "Estimated afternoon shade";
const demoModel = { providerId: "demo", modelId: "research" };
const directions = [
  { title: "Shade trees", color: "green", prompt: "Where could trees shade the reading benches?", answer: "Start along the west edge. Cluster three trees where afternoon shadows reach the benches, and keep the center open for events." },
  { title: "Fabric canopy", color: "blue", prompt: "Could a removable canopy work this summer?", answer: "Pilot a sail over the busiest tables. Keep the anchors outside the walking route and test wind loads before expanding." },
];

function seed(userData: string) {
  const store = new SqliteStore(dbPath(userData));
  store.patchSettings({ appearance: { theme: "light", density: "comfortable" } });
  const project = store.createProject(projectName);
  store.setPinned(project.id, true);
  const research = store.createSession(project.id, sessionName, { titleState: "manual" });
  const root = store.createNode({ sessionId: research.id, title: "Courtyard cooling", titleState: "manual" });
  store.updateSessionUi(research.id, { mode: "chat", activeNodeId: root.id });
  store.updateNode(root.id, { color: "blue" });
  store.updateNodeLayout(root.id, { x: 0, y: 110, width: 480, height: 520 });
  const timestamp = Date.UTC(2026, 0, 15, 12);
  const assistant = (text: string): PersistedMessage["content"] => ({
    role: "assistant", content: [{ type: "text", text }], timestamp,
    api: "openai-completions", provider: demoModel.providerId, model: demoModel.modelId, stopReason: "stop",
    usage: { input: 0, output: 0, totalTokens: 0, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  });
  const transcript = (prompt: string, reply: string): PersistedMessage[] => [
    { id: "", seq: 0, role: "user", content: { role: "user", content: prompt, timestamp } },
    { id: "", seq: 1, role: "assistant", content: assistant(reply) },
  ];
  const reply = [
    "A canopy helps this summer. Trees offer more shade once mature.",
    "", "```openui", "root = Stack([shade])",
    `shade = Chart("bar", "${chartTitle}", "Illustrative share of seating in shade at 4 pm", null, "Seating in shade (%)", [{x: "Today", y: 18}, {x: "Canopy pilot", y: 48}, {x: "Mature trees", y: 67}], null, null, {height: 190})`,
    "```",
  ].join("\n");
  const options = directions.map(({ prompt }, index) => ({ id: `option-${index + 1}`, text: prompt }));
  const sourceId = "courtyard-directions";
  const [userMessage, finalReply] = transcript(question, reply);
  store.appendMessages(root.id, [userMessage, {
    id: "", seq: 1, role: "toolResult", meta: { researchChoiceSourceId: sourceId },
    content: { role: "toolResult", toolCallId: "courtyard-offer", toolName: "offer_branches", isError: false, timestamp,
      content: [{ type: "text", text: branchQuestion }],
      details: { kind: "researchBranches", version: 1, question: branchQuestion, options } },
  }, { ...finalReply, seq: 2 }]);
  directions.forEach(({ title, color, prompt, answer }, index) => {
    const child = store.createNode({
      sessionId: research.id, parentId: root.id, title, titleState: "manual",
      seed: { text: prompt, from: root.title, parent: root.id },
      branchPoint: { sourceNodeId: root.id, sourceMessageSeq: 1, choice: { sourceId, optionId: options[index].id } },
    });
    store.updateNode(child.id, { color });
    store.updateNodeLayout(child.id, { x: 610, y: index * 384, width: 390, height: 350 });
    store.appendMessages(child.id, transcript(prompt, answer));
  });
}

async function until<T>(label: string, check: () => Promise<T> | T): Promise<NonNullable<T>> {
  const deadline = Date.now() + 12_000;
  do {
    const result = await check();
    if (result) return result;
    await delay(50);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}`);
}

const require = createRequire(import.meta.url);

async function launch() {
  const profile = mkdtempSync(join(tmpdir(), "loom-screenshots-"));
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(?:ELECTRON_(RENDERER_URL|RUN_AS_NODE)$|LOOM_|NODE_OPTIONS$)|API[_-]?KEY|TOKEN|SECRET|CREDENTIAL/i.test(key)) delete env[key];
  }
  env.HOME = env.USERPROFILE = join(profile, "home");
  env.CLAUDE_CONFIG_DIR = join(env.HOME, ".claude");
  env.CODEX_HOME = join(env.HOME, ".codex");
  // A placeholder for the composer; all requests in the capture app are blocked.
  env.LOOM_DEMO_PLACEHOLDER = "offline-demo";
  try {
    const child = spawn(require("electron") as string, [fileURLToPath(import.meta.url), profile], { env, stdio: "inherit", timeout: 90_000 });
    await new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => code === 0 ? resolve() : reject(new Error(`Screenshot app exited: ${signal ?? code}`)));
    });
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

async function capture(profile: string) {
  assert(profile, "Run the screenshot script with Node to allocate an isolated Electron profile");
  const root = realpathSync(join(import.meta.dirname, "../../.."));
  const { app, BrowserWindow, session } = await import("electron");
  for (const name of ["home", "userData", "sessionData"] as const) {
    const path = join(profile, name);
    mkdirSync(path);
    app.setPath(name, path);
  }
  // The demo never needs a live model, an account, an external font or a catalog refresh.
  globalThis.fetch = async () => { throw new Error("Network disabled in screenshot app"); };
  addProviderModelConfig(app.getPath("home"), {
    ...demoModel, providerName: "Demo", modelName: "Research", baseUrl: "http://127.0.0.1:1/v1",
    api: "openai-completions", apiKey: "$LOOM_DEMO_PLACEHOLDER", contextWindow: 64_000, maxTokens: 4096,
    reasoning: false, images: false,
  });
  writeGlobalDefaultModel(app.getPath("home"), demoModel);
  seed(app.getPath("userData"));
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (_request, done) => done({ cancel: true }));
  require(join(root, "out/main/index.js"));

  const win = await until("Loom window", () => BrowserWindow.getAllWindows()[0]);
  win.setContentSize(1280, 940);
  const page = win.webContents;
  const evaluate = <T>(js: string): Promise<T> => page.executeJavaScript(js);
  const text = (selector: string, value: string) =>
    `[...document.querySelectorAll(${JSON.stringify(selector)})].find(el => el.getClientRects().length && el.textContent.trim() === ${JSON.stringify(value)})`;
  const click = (label: string, target: string) => until(label, () => evaluate<boolean>(`(() => { const el = ${target}; if (!el) return false; el.click(); return true; })()`));
  await until("Loom renderer", () => evaluate<boolean>(`Boolean(document.querySelector('.app'))`));
  if (await evaluate<string>("document.documentElement.lang") !== "en") {
    await evaluate(`localStorage.setItem('loom:locale', 'en')`);
    page.reload();
  }
  await click(projectName, text(".sb-project .project-name", projectName));
  await click(sessionName, text(".sb-session-title", sessionName));
  await click("Courtyard cooling", text(".sb-session-row.is-root button.sb-branch", "Courtyard cooling"));
  await until("English chat", () => evaluate<boolean>(`document.documentElement.lang === 'en' && document.querySelector('.chatview')?.innerText.includes(${JSON.stringify(question)})`));
  const paint = `new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`;
  const settle = () => evaluate(`(async () => {
    await document.fonts.ready;
    await Promise.allSettled(document.getAnimations().filter(animation =>
      Number.isFinite(animation.effect?.getComputedTiming().endTime)).map(animation => animation.finished));
    await ${paint};
  })()`);
  await settle();
  await until("chart and research choices fully in view", () => evaluate<boolean>(`(async () => {
    const scroll = document.querySelector('.chatview .scroll');
    const chart = scroll?.querySelector('.oui-chart__canvas :is(svg, canvas)');
    const choices = scroll?.querySelector('.m__choice-card');
    if (!chart || !choices?.innerText.includes(${JSON.stringify(branchQuestion)})) return false;
    const frame = scroll.getBoundingClientRect();
    const visibleBottom = Math.min(frame.bottom, document.querySelector('.chatview > .composer').getBoundingClientRect().top);
    const bottom = choices.getBoundingClientRect().bottom;
    if (bottom > visibleBottom - 12) scroll.scrollTop += bottom - visibleBottom + 12;
    await ${paint};
    const box = chart.getBoundingClientRect();
    return box.height > 0 && box.top >= frame.top && choices.getBoundingClientRect().bottom <= visibleBottom;
  })()`));

  const screenshot = async () => {
    await evaluate(paint);
    const image = await win.capturePage();
    assert(!image.isEmpty() && image.getSize().width >= 1280, "Screenshot is empty or undersized");
    return image.resize({ width: 1280 }).toPNG();
  };
  const chat = await screenshot();
  await click("Expand canvas", `document.querySelector('button[aria-label="Expand canvas"]')`);
  await until("root, branches and their edges", () => evaluate<boolean>(`document.querySelectorAll('.react-flow__node').length === ${directions.length + 1} && document.querySelectorAll('.react-flow__edge').length === ${directions.length}`));
  await click("Fit all nodes", `document.querySelector('button[aria-label="Fit all nodes"]')`);
  await settle();
  await until("all nodes inside the canvas", () => evaluate<boolean>(`(() => {
    const frame = document.querySelector('.loom-canvas').getBoundingClientRect();
    return [...document.querySelectorAll('.react-flow__node')].every(el => {
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.left >= frame.left && box.right <= frame.right && box.top >= frame.top && box.bottom <= frame.bottom;
    });
  })()`));
  await evaluate(`for (const body of document.querySelectorAll('.react-flow__node .card__body')) {
    const content = body.querySelector('.m__choice-card') ?? body.querySelector('.m--assistant');
    if (content) body.scrollTop += content.getBoundingClientRect().top - body.getBoundingClientRect().top - 12;
  }`);
  const canvas = await screenshot();
  assert(!chat.equals(canvas), "Chat and canvas produced identical images");
  writeFileSync(join(root, "assets/intro-chat.png"), chat);
  writeFileSync(join(root, "assets/intro-canvas.png"), canvas);
  console.log("Generated assets/intro-chat.png and assets/intro-canvas.png");
}

async function main() {
  if (!process.versions.electron) return launch();
  const { app } = await import("electron");
  try {
    await capture(process.argv[2]);
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

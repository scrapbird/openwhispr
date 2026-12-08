const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");
const { installInteractiveDom, findElement } = require("../lib/interactiveDom");

const MOCKS = {
  "react-i18next": `
    const t = (key, params) => (params ? key + " " + JSON.stringify(params) : key);
    export const useTranslation = () => ({ t, i18n: { language: "en" } });
    export const initReactI18next = { type: "3rdParty", init() {} };
  `,
};

function click(element) {
  element.dispatchEvent({
    type: "click",
    bubbles: true,
    button: 0,
    defaultPrevented: false,
    cancelBubble: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.cancelBubble = true;
    },
  });
}

const textOf = (root) => {
  let text = "";
  const walk = (node) => {
    if (node.nodeType === 3) text += node.textContent;
    for (const child of node.childNodes ?? []) walk(child);
  };
  walk(root);
  return text;
};

const rows = (root) => {
  const found = [];
  const walk = (node) => {
    if (node.getAttribute?.("data-testid") === "context-plugin") found.push(node);
    for (const child of node.childNodes ?? []) walk(child);
  };
  walk(root);
  return found;
};

const switchIn = (root) =>
  findElement(root, (element) => element.getAttribute?.("role") === "switch");

const TERMINAL = {
  id: "terminal",
  plugin: {
    id: "terminal",
    name: "Terminal context",
    description: "Words from the focused pane.",
    match: ["ghostty"],
    command: ["./run", "--fast"],
    permissions: ["windowTitle"],
  },
};
const BROKEN = { id: "broken", error: { code: "manifest_bad_command" } };

async function renderSection(t, plugins, settings = {}) {
  let root = null;
  t.after(async () => {
    if (root) await React.act(async () => root.unmount());
  });
  const calls = { list: 0, reveal: 0 };
  installBrowserGlobals(t, {
    window: {
      electronAPI: {
        listContextPlugins: async () => {
          calls.list++;
          return { root: "/data/context-plugins", plugins };
        },
        revealContextPlugins: async () => {
          calls.reveal++;
          return { success: true };
        },
      },
    },
  });
  const container = installInteractiveDom(t);
  const vite = await createRendererServer(t, {
    cachePrefix: "openwhispr-context-plugins-section-test-",
    noExternal: ["react-i18next"],
    mockModules: MOCKS,
  });
  const { useSettingsStore } = await vite.ssrLoadModule("/stores/settingsStore.ts");
  useSettingsStore.setState({ contextPlugins: [], contextPluginsCloud: true, ...settings });
  const { default: ContextPluginsSection } = await vite.ssrLoadModule(
    "/components/settings/ContextPluginsSection.tsx"
  );
  const { createRoot } = require("react-dom/client");
  root = createRoot(container);
  await React.act(async () => root.render(React.createElement(ContextPluginsSection)));
  return { container, store: useSettingsStore, calls };
}

test("a plugin shows what it runs and what it can read, and starts off", async (t) => {
  const { container, store } = await renderSection(t, [TERMINAL]);
  const [row] = rows(container);
  const text = textOf(row);
  assert.match(text, /Terminal context/);
  assert.match(text, /\.\/run --fast/);
  assert.match(text, /toneStyle\.contextPlugins\.windowTitlePermission/);
  assert.equal(switchIn(row).getAttribute("aria-checked"), "false");

  await React.act(async () => click(switchIn(row)));
  assert.deepEqual(store.getState().contextPlugins, ["terminal"]);
  assert.deepEqual(JSON.parse(localStorage.getItem("contextPlugins")), ["terminal"]);
  await React.act(async () => click(switchIn(rows(container)[0])));
  assert.deepEqual(store.getState().contextPlugins, []);
});

test("a broken plugin says why and can't be switched on", async (t) => {
  const { container } = await renderSection(t, [BROKEN, { ...TERMINAL, lastOutcome: "timeout" }]);
  const [broken, terminal] = rows(container);
  assert.match(textOf(broken), /manifest_bad_command/);
  assert.notEqual(switchIn(broken).getAttribute("disabled"), null);
  assert.match(textOf(terminal), /lastRunFailed.*timeout/);
});

test("the Cloud switch, folder and reload", async (t) => {
  const { container, store, calls } = await renderSection(t, []);
  assert.match(textOf(container), /toneStyle\.contextPlugins\.empty.*\/data\/context-plugins/);
  const cloud = switchIn(container);
  await React.act(async () => click(cloud));
  assert.equal(store.getState().contextPluginsCloud, false);

  const button = (label) =>
    findElement(container, (el) => el.tagName === "BUTTON" && textOf(el).includes(label));
  await React.act(async () => click(button("toneStyle.contextPlugins.openFolder")));
  assert.equal(calls.reveal, 1);
  await React.act(async () => click(button("toneStyle.contextPlugins.reload")));
  assert.equal(calls.list, 2);
});

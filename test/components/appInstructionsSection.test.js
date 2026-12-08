const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");
const { installInteractiveDom, findElement } = require("../lib/interactiveDom");

const MOCKS = {
  "react-i18next": `
    const t = (key) => key;
    export const useTranslation = () => ({ t, i18n: { language: "en" } });
    export const initReactI18next = { type: "3rdParty", init() {} };
  `,
};

function dispatch(element, type) {
  element.dispatchEvent({
    type,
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

const click = (element) => dispatch(element, "click");

// React's change event reads the new value from the element, then an input event.
// The fake DOM sets attributes only, and React treats an input as text by its type.
function type(element, value) {
  if (element.tagName === "INPUT" && !element.type) element.type = "text";
  element.value = value;
  dispatch(element, "input");
}

// No i18next instance is initialized, so labels render as their keys.
const findButton = (root, label) =>
  findElement(
    root,
    (element) =>
      element.tagName === "BUTTON" &&
      (element.textContent === label || element.getAttribute("aria-label") === label)
  );

function button(root, label) {
  const found = findButton(root, label);
  assert.ok(found, `button ${label} is rendered`);
  return found;
}

const hasText = (root, text) => !!findElement(root, (element) => element.textContent === text);
const fieldOf = (root, prefix) =>
  findElement(root, (element) => element.getAttribute?.("id")?.startsWith(prefix));
const ruleCards = (root) => {
  const cards = [];
  const walk = (node) => {
    if (node.getAttribute?.("data-testid") === "app-instruction-rule") cards.push(node);
    for (const child of node.childNodes ?? []) walk(child);
  };
  walk(root);
  return cards;
};

async function renderSection(t, settings, lastApp = null) {
  let root = null;
  t.after(async () => {
    if (root) await React.act(async () => root.unmount());
  });
  installBrowserGlobals(t, {
    window: { electronAPI: { getLastDictationApp: async () => lastApp } },
  });
  const container = installInteractiveDom(t);
  const vite = await createRendererServer(t, {
    cachePrefix: "openwhispr-app-instructions-section-test-",
    noExternal: ["react-i18next"],
    mockModules: MOCKS,
  });
  const { useSettingsStore } = await vite.ssrLoadModule("/stores/settingsStore.ts");
  useSettingsStore.setState({ useCleanupModel: true, appInstructions: [], ...settings });
  const { default: AppInstructionsSection } = await vite.ssrLoadModule(
    "/components/settings/AppInstructionsSection.tsx"
  );
  // react-dom decides at load whether the DOM has input events, so it loads
  // after the fake DOM is installed.
  const { createRoot } = require("react-dom/client");
  root = createRoot(container);
  await React.act(async () => root.render(React.createElement(AppInstructionsSection)));
  return { container, store: useSettingsStore };
}

const BYOK = { isSignedIn: false, cleanupMode: "providers", cleanupProvider: "openai" };

test("a new rule saves its apps and instruction as they are typed", async (t) => {
  const { container, store } = await renderSection(t, BYOK);
  assert.equal(ruleCards(container).length, 0);

  await React.act(async () => click(button(container, "toneStyle.appInstructions.addRule")));
  assert.equal(ruleCards(container).length, 1);
  assert.equal(store.getState().appInstructions[0].enabled, true);

  await React.act(async () =>
    type(fieldOf(container, "app-instruction-match-"), "Ghostty, com.mitchellh.ghostty, ")
  );
  // The field keeps what was typed, the setting keeps the terms.
  assert.equal(
    fieldOf(container, "app-instruction-match-").value,
    "Ghostty, com.mitchellh.ghostty, "
  );
  assert.deepEqual(store.getState().appInstructions[0].match, ["Ghostty", "com.mitchellh.ghostty"]);

  await React.act(async () =>
    type(fieldOf(container, "app-instruction-text-"), "Format commands as code.")
  );
  assert.equal(store.getState().appInstructions[0].instruction, "Format commands as code.");
  assert.deepEqual(
    JSON.parse(localStorage.getItem("appInstructions")),
    store.getState().appInstructions
  );
});

test("rules switch off, reorder and delete", async (t) => {
  const rules = [
    { id: "a", label: "Slack", match: ["slack"], instruction: "a", enabled: true },
    { id: "b", label: "Ghostty", match: ["ghostty"], instruction: "b", enabled: true },
  ];
  const { container, store } = await renderSection(t, { ...BYOK, appInstructions: rules });
  const [first, second] = ruleCards(container);

  assert.equal(isDisabled(button(first, "toneStyle.appInstructions.moveUp")), true);
  assert.equal(isDisabled(button(second, "toneStyle.appInstructions.moveDown")), true);

  const toggle = findElement(first, (element) => element.getAttribute?.("role") === "switch");
  await React.act(async () => click(toggle));
  assert.equal(store.getState().appInstructions[0].enabled, false);

  await React.act(async () => click(button(second, "toneStyle.appInstructions.moveUp")));
  assert.deepEqual(
    store.getState().appInstructions.map((rule) => rule.id),
    ["b", "a"]
  );

  await React.act(async () =>
    click(button(ruleCards(container)[1], "toneStyle.appInstructions.delete"))
  );
  assert.deepEqual(
    store.getState().appInstructions.map((rule) => rule.id),
    ["b"]
  );
});

function isDisabled(element) {
  return element.getAttribute("disabled") !== null;
}

test("the app last dictated into is offered as a one-click rule", async (t) => {
  const { container, store } = await renderSection(t, BYOK, {
    label: "Ghostty",
    match: ["com.mitchellh.ghostty"],
  });
  await React.act(async () => click(button(container, "toneStyle.appInstructions.addApp")));
  assert.equal(store.getState().appInstructions[0].label, "Ghostty");
  assert.deepEqual(store.getState().appInstructions[0].match, ["com.mitchellh.ghostty"]);
  // Once a rule names it, it isn't offered again.
  assert.equal(findButton(container, "toneStyle.appInstructions.addApp"), null);
});

test("with no app dictated into yet, only Add rule is offered", async (t) => {
  const { container } = await renderSection(t, BYOK, null);
  assert.equal(findButton(container, "toneStyle.appInstructions.addApp"), null);
  assert.ok(findButton(container, "toneStyle.appInstructions.addRule"));
});

test("Cloud cleanup says it doesn't use app instructions", async (t) => {
  const { container, store } = await renderSection(t, {
    isSignedIn: true,
    cleanupMode: "openwhispr",
    cleanupCloudMode: "openwhispr",
  });
  assert.ok(hasText(container, "toneStyle.appInstructions.cloudNotice"));

  await React.act(async () =>
    store.setState({ isSignedIn: false, cleanupMode: "providers", cleanupProvider: "openai" })
  );
  assert.equal(hasText(container, "toneStyle.appInstructions.cloudNotice"), false);
});

test("with cleanup off, rules say they aren't applied", async (t) => {
  const { container } = await renderSection(t, {
    ...BYOK,
    useCleanupModel: false,
    appInstructions: [{ id: "a", label: "", match: ["slack"], instruction: "x", enabled: true }],
  });
  assert.ok(hasText(container, "toneStyle.appInstructions.cleanupOff"));
});

import assert from "node:assert/strict";
import { appPath, source } from "./browser_product_source.mjs";
import vm from "node:vm";
import { TextEncoder } from "node:util";
import { webcrypto } from "node:crypto";

// Exercise real event handlers and editor rendering. Only network dependencies
// are replaced, so late replies must survive the same view fences as a browser.

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function reached(stage) {
  let timer;
  try {
    await Promise.race([
      stage.promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Expected asynchronous stage was not reached")), 1500);
      }),
    ]);
  } finally { clearTimeout(timer); }
}

function makeJob(id = "chart-a", status = "review", title = `Saved ${id}`) {
  return {
    review_revision: `${id}:${status}:${title}`, result_version: 1,
    id, status, source_name: `${id}.png`, source_mime: "image/png", page_index: 0,
    updated_at: "2026-09-10T12:00:00Z", progress_stage: "Extracting values",
    result: ["review", "approved"].includes(status) ? {
      chart_type: "bar", title, x_axis: { label: "Quarter" }, y_axis: { label: "Revenue", unit: "USD" },
      series: [{ name: "Revenue", points: [{ x: "Q1", y: 12 }, { x: "Q2", y: 18 }] }],
    } : null,
  };
}

function harness({ authenticated = true } = {}) {
  const nodes = new Map();
  const storage = new Map();
  const createdUrls = [];
  const revokedUrls = [];
  const downloads = [];
  const windowListeners = new Map();
  const timers = new Map();
  const timerDelays = new Map();
  let timerId = 0;

  class Node {
    constructor(tag = "div") {
      Object.assign(this, {
        tag, hidden: false, disabled: false, inert: false, open: false,
        textContent: "", value: "", children: [], dataset: {}, parent: null,
        style: { setProperty(name, value) { this[name] = value; } }, attributes: new Map(), listeners: new Map(), fields: new Map(), focused: false,
      });
      const classes = new Set();
      this.classList = {
        contains: (name) => classes.has(name),
        add: (name) => classes.add(name),
        remove: (name) => classes.delete(name),
        toggle: (name, on = !classes.has(name)) => {
          if (on) classes.add(name); else classes.delete(name);
          return on;
        },
      };
    }
    append(...children) {
      for (const child of children) { child.parent = this; this.children.push(child); }
    }
    replaceChildren(...children) {
      for (const child of this.children) child.parent = null;
      this.children = [];
      this.append(...children);
      if (this.tag === "select") this.value = children.find((child) => child.selected)?.value || children[0]?.value || "";
    }
    get tBodies() { return this.children.filter((child) => child.tag === "tbody"); }
    get lastElementChild() { return this.children.at(-1); }
    get src() { return this.attributes.get("src") || ""; }
    set src(value) { this.attributes.set("src", value); }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    removeAttribute(name) { this.attributes.delete(name); }
    addEventListener(name, handler) {
      const handlers = this.listeners.get(name) || [];
      handlers.push(handler);
      this.listeners.set(name, handlers);
    }
    async dispatch(name, extra = {}) {
      const event = { target: this, currentTarget: this, preventDefault() {}, ...extra };
      for (const handler of this.listeners.get(name) || []) await handler(event);
    }
    async click() {
      if (this.disabled) return;
      if (this.tag === "a") downloads.push({ href: this.href, filename: this.download });
      await this.dispatch("click");
    }
    focus() { this.focused = true; }
    reset() {
      this.value = "";
      this.fields.clear();
      for (const input of this.querySelectorAll("input")) input.value = "";
    }
    reportValidity() { return true; }
    showModal() { this.open = true; }
    close() { this.open = false; }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this); }
    querySelectorAll(selector) {
      const matches = (node) => {
        if (selector === "*") return true;
        if (/^[a-z]+$/.test(selector)) return node.tag === selector;
        const attributes = [...selector.matchAll(/\[data-([\w-]+)(?:="([^"]*)")?\]/g)];
        return attributes.length > 0 && attributes.every(([, key, value]) => {
          const camel = key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
          return camel in node.dataset && (value === undefined || node.dataset[camel] === value);
        });
      };
      return this.children.flatMap((child) => [
        ...(matches(child) ? [child] : []), ...child.querySelectorAll(selector),
      ]);
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  }

  const node = (id) => {
    if (!nodes.has(id)) { const created = new Node(); created.id = id; nodes.set(id, created); }
    return nodes.get(id);
  };
  node("chart-type-input").tag = "select";
  node("project-filter").tag = "select";
  node("library-dialog-form").append(node("library-dialog-fields"));
  node("review-divider").setAttribute("aria-valuenow", "55");
  const chartFilters = ["all", "review", "approved"].map((value) => {
    const button = new Node("button");
    button.dataset.chartFilter = value;
    return button;
  });
  node("result-table").tag = "table";
  for (const id of ["chart-title-input", "x-label-input", "y-label-input", "x-unit-input", "y-unit-input"]) node(id).tag = "input";
  node("result-form").append(...[
    "chart-type-input", "chart-title-input", "x-label-input", "y-label-input", "x-unit-input", "y-unit-input",
    "result-table", "series-editor-list",
  ].map(node));
  for (const id of ["login-form", "register-form"]) node(id).append(new Node("input"));
  for (const name of ["upload", "extract", "review", "export"]) {
    const step = new Node("li");
    step.dataset.step = name;
    node("workflow-steps").append(step);
  }
  node("export-completion").hidden = true;
  node("toast").hidden = true;
  const document = {
    cookie: "unrender_csrf=test-secret", visibilityState: "visible", body: new Node("body"),
    querySelectorAll: (selector) => selector === "[data-chart-filter]" ? chartFilters : [], getElementById: node, createElement: (tag) => new Node(tag), addEventListener() {},
  };
  class TestURL extends URL {
    static createObjectURL() {
      const value = `blob:test-${createdUrls.length + 1}`;
      createdUrls.push(value);
      return value;
    }
    static revokeObjectURL(value) { revokedUrls.push(value); }
  }
  class FormData {
    constructor(form) {
      this.fields = new Map(form?.fields);
      for (const input of form?.querySelectorAll("*") || []) {
        if (["input", "select"].includes(input.tag) && input.name) this.fields.set(input.name, input.value);
      }
    }
    get(name) { return this.fields.get(name) ?? null; }
  }
  const window = {
    location: { pathname: "/login" },
    history: { replaceState(_state, _unused, path) { window.location.pathname = path; } },
    confirm: () => true,
    setTimeout(handler, delay) { timers.set(++timerId, handler); timerDelays.set(timerId, delay); return timerId; },
    clearTimeout(id) { timers.delete(id); timerDelays.delete(id); },
    addEventListener(name, handler) { windowListeners.set(name, handler); },
  };
  const context = {
    AbortController, Error, FormData, Headers, URLSearchParams, Intl, JSON, Map, Math, Number, Object,
    Promise, Set, String, TextEncoder, Uint8Array, URL: TestURL, crypto: webcrypto,
    document, window, encodeURIComponent, decodeURIComponent,
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
    fetch: async () => { throw new Error("Unexpected network request"); },
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(`${source}
    globalThis.test = {
      library, renderLibrary, showLibrary, closeLibraryDialog, editProject, deleteProject, moveChart,
      loadJobs, loadProjects, refreshAccount, renderJobList, refreshLibrary,
      handleAuthLifecycleBoundary, renameChart, showProjects, deleteLibraryChart, openSettings,
      state, switchAuth, applyPublicConfig, renderJob, renderJobActions, markEditorDirty,
      showWorkspace, reconcilePrincipal,
      downloadExport, jobMutation, restoreVersion, saveCorrections, reloadLatestResult, openJob, beginViewSelection,
      resetPrivateState, syncAuthRecordFromStorage, showPublic, deleteCurrentJob,
      updateUploadPreview, buildEditedResult, checkpointEditor, travelEditor, pasteEditorRows,
      reviewHistory, setJobSourceImage, renderResultTable, compareVersion, resetReviewTools,
    };
    bindEvents();
  `, context, { filename: appPath.pathname });
  const test = context.test;
  const replace = (name, implementation) => {
    context.replacement = implementation;
    vm.runInContext(`${name} = globalThis.replacement`, context);
    delete context.replacement;
  };
  replace("loadJobs", async () => {
    test.library.total = test.state.jobs.length;
    test.library.counts = { all: test.state.jobs.length };
    for (const job of test.state.jobs) test.library.counts[job.status] = (test.library.counts[job.status] || 0) + 1;
    if (!node("library-view").hidden) test.renderLibrary();
  });
  replace("loadProjects", async () => {});
  replace("refreshAccount", async () => {});
  replace("renderJobList", () => {});
  // Thumbnail transport is separate from chart/account workflow requests.
  replace("drainLibraryPreviews", async () => {});
  if (authenticated) {
    storage.set("unrender.auth-state.v2", JSON.stringify({
      version: 2, revision: 1, id: "session-a", phase: "authenticated", principalMarker: "principal-a",
    }));
    test.syncAuthRecordFromStorage({ wipe: false });
    test.state.account = { id: "account-a", email: "a@example.com" };
    test.state.principalMarker = "principal-a";
  }
  const select = (job) => {
    test.beginViewSelection();
    test.state.currentJob = job;
    test.renderJob();
  };
  const editTitle = async (value) => {
    // Native inert prevents user edits and input events from reaching the form.
    if (node("result-form").inert) return false;
    node("chart-title-input").value = value;
    await node("result-form").dispatch("input", { target: node("chart-title-input") });
    return true;
  };
  return { test, node, context, window, windowListeners, replace, select, editTitle, createdUrls, revokedUrls, downloads, chartFilters, timers, timerDelays };
}

let passed = 0;
async function check(name, run) {
  try { await run(); passed += 1; }
  catch (error) { error.message = `${name}: ${error.message}`; throw error; }
}

for (const startup of ["login", "register", "restore", "demo"]) {
  for (const action of ["sample", "draft", "sign out"]) {
    await check(`late ${startup} refresh preserves a newer ${action}`, async () => {
      const h = harness({ authenticated: startup === "restore" });
      h.node("upload-view").hidden = true;
      let discardPrompts = 0;
      h.window.confirm = () => { discardPrompts += 1; return true; };
      const account = { id: "account-a", principal_marker: "principal-a", email: "a@example.com", credits: 3 };
      const initialRead = deferred();
      const initialStarted = deferred();
      const upload = deferred();
      const uploadStarted = deferred();
      const writes = [];
      let firstRead = true;
      h.replace("loadJobs", async () => {
        if (!firstRead) return;
        firstRead = false;
        initialStarted.resolve();
        await initialRead.promise;
      });
      h.replace("fetchAccount", async () => account);
      h.replace("publishAuthChange", async () => true);
      h.replace("api", async (path, options = {}) => {
        if (path.startsWith("/api/auth/")) return {};
        if (options.method === "POST") writes.push(path);
        if (path === "/api/uploads/demo") {
          uploadStarted.resolve();
          await upload.promise;
          return { id: "sample-upload" };
        }
        if (path === "/api/jobs" || path === "/api/jobs/sample") return makeJob("sample");
        throw new Error(`Unexpected request: ${path}`);
      });
      const pending = startup === "restore" ? h.test.reconcilePrincipal()
        : startup === "demo" ? h.node("open-sample-button").click()
          : h.node(`${startup}-form`).dispatch("submit");
      await reached(initialStarted);
      let sample;
      if (action === "sample") {
        sample = h.node("run-sample-button").click();
        await reached(uploadStarted);
        await h.node("run-sample-button").click();
      } else if (action === "draft") {
        h.select(makeJob("newer"));
        await h.editTitle("Keep this correction");
      } else {
        h.test.showPublic();
      }
      initialRead.resolve();
      await pending;
      assert.equal(discardPrompts, 0, "Late startup must not ask to discard a newer draft");
      if (action === "sample") {
        upload.resolve();
        await sample;
        assert.equal(h.test.state.currentJob?.id, "sample");
        assert.equal(h.node("job-title").textContent, "Review data");
        assert.deepEqual(writes, ["/api/uploads/demo", "/api/jobs"]);
        assert.equal(h.node("run-sample-button").disabled, false);
      } else if (action === "draft") {
        assert.equal(h.test.state.currentJob.id, "newer");
        assert.equal(h.node("chart-title-input").value, "Keep this correction");
        assert.equal(h.test.state.editorDirty, true);
      } else {
        assert.equal(h.test.state.account, null);
        assert.equal(h.node("workspace-view").hidden, true);
        assert.equal(h.test.state.currentJob, null);
      }
      assert.doesNotMatch(h.node("toast").textContent, /Signed in|Workspace created/);
    });
  }
}

for (const firstRecoveryFails of [false, true]) {
  await check(`durable recovery preserves a newer upload and releases admission${firstRecoveryFails ? " after a retry" : ""}`, async () => {
    const h = harness();
    const key = "unrender.job-submission.v1";
    h.node("upload-view").hidden = true;
    h.context.localStorage.setItem(key, JSON.stringify({
      version: 1, principalMarker: "principal-a", fingerprint: "old-fingerprint", key: "old-key",
      body: { upload_id: "old-upload", page_index: 0, crop: null }, phase: "prepared", createdAt: Date.now(),
    }));
    h.replace("fetchAccount", async () => ({ id: "account-a", principal_marker: "principal-a", credits: 3 }));
    const initialRead = deferred();
    const initialStarted = deferred();
    let firstRead = true;
    h.replace("loadJobs", async () => {
      h.test.state.jobsInitialized = true;
      if (firstRead) {
        firstRead = false;
        initialStarted.resolve();
        await initialRead.promise;
      }
    });
    const writes = [];
    let reads = 0;
    h.replace("api", async (path, options = {}) => {
      if (path === "/api/jobs") {
        writes.push(options);
        return makeJob(options.body.upload_id === "old-upload" ? "recovered" : "new-upload-job");
      }
      if (path === "/api/jobs/recovered") {
        if (++reads === 1 && firstRecoveryFails) throw new Error("Read unavailable");
        return makeJob("recovered");
      }
      if (path === "/api/jobs/new-upload-job") return makeJob("new-upload-job");
      throw new Error(`Unexpected request: ${path}`);
    });
    const pending = h.test.reconcilePrincipal();
    await reached(initialStarted);
    await h.node("new-upload-button").click();
    h.test.state.upload = { id: "new-upload" };
    initialRead.resolve();
    await pending;
    if (firstRecoveryFails) {
      assert.notEqual(h.context.localStorage.getItem(key), null);
      // Retry from a later lifecycle boundary without navigating away from the upload.
      await h.test.reconcilePrincipal();
    }
    assert.equal(h.context.localStorage.getItem(key), null);
    assert.equal(h.test.state.upload.id, "new-upload");
    assert.equal(h.node("upload-view").hidden, false);
    assert.equal(h.test.state.currentJob, null);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].headers["Idempotency-Key"], "old-key");
    await h.node("queue-job-button").click();
    assert.equal(writes.length, 2);
    assert.equal(writes[1].body.upload_id, "new-upload");
    assert.equal(h.test.state.currentJob.id, "new-upload-job");
  });
}

for (const boundary of ["draft", "sign out"]) {
  await check(`a failed recovery read cannot replace a ${boundary} selected while it was pending`, async () => {
    const h = harness();
    h.node("upload-view").hidden = true;
    let discardPrompts = 0;
    h.window.confirm = () => { discardPrompts += 1; return true; };
    h.context.localStorage.setItem("unrender.job-submission.v1", JSON.stringify({
      version: 1, principalMarker: "principal-a", fingerprint: "old-fingerprint", key: "old-key",
      body: { upload_id: "old-upload", page_index: 0, crop: null }, phase: "accepted", jobId: "old-job", createdAt: Date.now(),
    }));
    h.replace("fetchAccount", async () => ({ id: "account-a", principal_marker: "principal-a", credits: 3 }));
    const reply = deferred();
    const started = deferred();
    h.replace("api", async (path) => {
      assert.equal(path, "/api/jobs/old-job");
      started.resolve();
      return reply.promise;
    });
    const pending = h.test.reconcilePrincipal();
    await reached(started);
    if (boundary === "draft") {
      h.select(makeJob("newer"));
      await h.editTitle("Keep this correction");
    } else h.test.showPublic();
    reply.reject(new Error("Read unavailable"));
    await pending;
    assert.equal(discardPrompts, 0, "Failed recovery must not ask to discard newer work");
    if (boundary === "draft") {
      assert.equal(h.test.state.currentJob.id, "newer");
      assert.equal(h.node("chart-title-input").value, "Keep this correction");
      assert.equal(h.test.state.editorDirty, true);
    } else {
      assert.equal(h.test.state.account, null);
      assert.equal(h.node("workspace-view").hidden, true);
      assert.equal(h.test.state.currentJob, null);
    }
  });
}

for (const selection of ["existing draft", "pending chart"]) {
  await check(`background recovery preserves an ${selection} that predates reconciliation`, async () => {
    const h = harness();
    h.node("upload-view").hidden = true;
    let discardPrompts = 0;
    h.window.confirm = () => { discardPrompts += 1; return true; };
    h.test.state.jobsInitialized = true;
    const key = "unrender.job-submission.v1";
    h.context.localStorage.setItem(key, JSON.stringify({
      version: 1, principalMarker: "principal-a", fingerprint: "old-fingerprint", key: "old-key",
      body: { upload_id: "old-upload", page_index: 0, crop: null }, phase: "accepted", jobId: "old-job", createdAt: Date.now(),
    }));
    h.replace("fetchAccount", async () => ({ id: "account-a", principal_marker: "principal-a", credits: 3 }));
    const newerRead = deferred();
    const newerStarted = deferred();
    h.replace("api", async (path) => {
      if (path === "/api/jobs/newer") {
        newerStarted.resolve();
        return newerRead.promise;
      }
      assert.equal(path, "/api/jobs/old-job");
      if (selection === "existing draft") throw new Error("Read unavailable");
      return makeJob("old-job");
    });
    let opening;
    if (selection === "existing draft") {
      h.select(makeJob("newer"));
      await h.editTitle("Keep this correction");
    } else {
      opening = h.test.openJob("newer");
      await reached(newerStarted);
    }
    await h.test.reconcilePrincipal();
    assert.equal(discardPrompts, 0, "Background retry must not ask to discard an existing draft");
    if (opening) {
      newerRead.resolve(makeJob("newer"));
      await opening;
      assert.equal(h.context.localStorage.getItem(key), null);
    } else {
      assert.notEqual(h.context.localStorage.getItem(key), null);
      assert.equal(h.node("chart-title-input").value, "Keep this correction");
      assert.equal(h.test.state.editorDirty, true);
    }
    assert.equal(h.test.state.currentJob.id, "newer");
  });
}

await check("closed registration keeps signup private and existing sign-in usable", async () => {
  const h = harness({ authenticated: false });
  h.window.location.pathname = "/signup";
  h.test.state.publicConfig = { registration_open: false, sample_available: false };
  h.test.applyPublicConfig();
  h.test.showPublic();
  assert.equal(h.window.location.pathname, "/signup");
  assert.equal(h.node("register-form").hidden, true);
  assert.equal(h.node("login-form").hidden, true);
  assert.match(h.node("auth-description").textContent, /invitation/i);
  await h.node("login-tab").click();
  assert.equal(h.window.location.pathname, "/login");
  assert.equal(h.node("login-form").hidden, false);
  assert.equal(h.node("register-form").hidden, true);
  assert.equal(h.node("login-form").querySelector("input").focused, true);
  const requests = [];
  h.replace("api", async (path, options) => { requests.push({ path, options }); return {}; });
  h.replace("fetchAccount", async () => ({ id: "account-a", principal_marker: "principal-a", email: "a@example.com", credits: 2 }));
  h.replace("publishAuthChange", async () => true);
  h.node("login-form").fields = new Map([["email", " a@example.com "], ["password", "example-password"]]);
  await h.node("login-form").dispatch("submit");
  assert.equal(requests[0].path, "/api/auth/login");
  assert.equal(requests[0].options.body.email, "a@example.com");
  assert.equal(requests[0].options.body.password, "example-password");
  assert.equal(h.test.state.account.id, "account-a");
  assert.equal(h.window.location.pathname, "/app");
  assert.equal(h.node("marketing-view").hidden, true);
  assert.equal(h.node("workspace-view").hidden, false);
  assert.equal(h.node("login-form").getAttribute("aria-busy"), null);
});

await check("open registration exposes the requested form", async () => {
  const h = harness({ authenticated: false });
  h.test.state.publicConfig.registration_open = true;
  await h.node("register-tab").click();
  assert.equal(h.window.location.pathname, "/signup");
  assert.equal(h.node("login-form").hidden, true);
  assert.equal(h.node("register-form").hidden, false);
  assert.equal(h.node("register-tab").getAttribute("aria-selected"), "true");
  assert.equal(h.node("register-form").querySelector("input").focused, true);
});

await check("public password signup discloses zero credits and opens a usable account without email", async () => {
  const h = harness({ authenticated: false });
  h.window.location.pathname = "/signup";
  h.test.state.publicConfig = {
    registration_open: true, sample_available: false,
    email_available: false, email_verification_required: false, initial_credits: 0,
  };
  h.test.applyPublicConfig();
  assert.match(h.node("signup-access-note").textContent, /0 extraction credits/);
  assert.equal(h.node("signup-recovery-note").hidden, false);
  assert.equal(h.node("invitation-note").hidden, true);
  const requests = [];
  h.replace("api", async (path, options) => { requests.push({ path, options }); return { ok: true }; });
  h.replace("fetchAccount", async () => ({
    id: "account-a", principal_marker: "principal-a", email: "a@example.com",
    credits: 0, email_verified: false, billing_configured: false, retention_days: 30,
  }));
  h.replace("publishAuthChange", async () => true);
  h.node("register-form").fields = new Map([["email", "a@example.com"], ["password", "a strong test password"]]);
  await h.node("register-form").dispatch("submit");
  assert.deepEqual(requests.map(({ path }) => path), ["/api/auth/register"]);
  assert.equal(h.window.location.pathname, "/app");
  assert.equal(h.node("workspace-view").hidden, false);
  assert.equal(h.node("workspace-access-note").hidden, false);
  assert.equal(h.node("workspace-access-notice").hidden, false);
  assert.match(h.node("toast").textContent, /Request extraction access/);
  assert.match(h.node("workspace-access-note").textContent, /credits before you can upload/);
  assert.match(h.node("retention-note").textContent, /30 days after their last update/);
  assert.equal(h.node("new-upload-button").disabled, true);
  assert.equal(h.node("empty-upload-button").disabled, true);
  assert.equal(h.node("workspace-example-link").hidden, true);
  assert.equal(h.node("buy-credits-button").hidden, true);
  await h.node("empty-upload-button").click();
  assert.deepEqual(requests.map(({ path }) => path), ["/api/auth/register"]);

  h.test.state.account.credits = 1;
  h.test.showWorkspace();
  assert.equal(h.node("new-upload-button").disabled, false);
  assert.equal(h.node("empty-upload-button").disabled, false);
  assert.equal(h.node("workspace-access-note").hidden, true);
  assert.equal(h.node("workspace-example-link").hidden, true);
});

await check("a last-credit chart keeps access guidance visible and cannot open upload after export", async () => {
  const h = harness();
  h.test.state.account.credits = 0;
  h.test.state.account.billing_configured = false;
  h.test.showWorkspace();
  h.replace("api", async () => makeJob("chart-a", "approved"));
  await h.test.openJob("chart-a", { throwOnError: true });
  assert.equal(h.node("job-view").hidden, false);
  assert.equal(h.node("empty-view").hidden, true);
  assert.equal(h.node("workspace-access-notice").hidden, false);
  assert.equal(h.node("workspace-access-link").hidden, false);
  h.context.fetch = async () => ({ ok: true, blob: async () => ({ bytes: "workbook" }) });
  await h.node("job-actions").children[0].click();
  assert.equal(h.downloads.length, 1);
  assert.equal(h.node("export-another-button").disabled, true);
  await h.node("export-another-button").dispatch("click");
  assert.equal(h.node("job-view").hidden, false);
  assert.equal(h.node("upload-view").hidden, true);
});

await check("signup allowance and recovery copy follow the configured mode", async () => {
  const h = harness({ authenticated: false });
  h.test.state.publicConfig = { registration_open: true, initial_credits: 3, email_available: true };
  h.test.applyPublicConfig();
  assert.match(h.node("signup-access-note").textContent, /starts with 3 extraction credits/);
  assert.equal(h.node("signup-recovery-note").hidden, true);
});

await check("workflow follows extraction, review and approval", async () => {
  const h = harness();
  for (const [status, active, complete] of [
    ["queued", "extract", ["upload"]],
    ["running", "extract", ["upload"]],
    ["review", "review", ["upload", "extract"]],
    ["approved", "export", ["upload", "extract", "review"]],
  ]) {
    h.select(makeJob("chart-a", status));
    const steps = h.node("workflow-steps").children;
    assert.deepEqual(steps.filter((step) => step.classList.contains("is-current")).map((step) => step.dataset.step), [active]);
    assert.deepEqual(steps.filter((step) => step.classList.contains("is-complete")).map((step) => step.dataset.step), complete);
    assert.deepEqual(steps.filter((step) => step.getAttribute("aria-current") === "step").map((step) => step.dataset.step), [active]);
    assert.equal(h.node("result-form").hidden, ["queued", "running"].includes(status));
    assert.equal(h.node("export-completion").hidden, true);
    if (status === "review") assert.equal(h.node("job-actions").children[0].textContent, "Save & approve");
    if (status === "approved") assert.equal(h.node("job-actions").children[0].textContent, "Download workbook");
  }
});

await check("edits update dirty state, hide export completion and guard navigation", async () => {
  const h = harness();
  h.select(makeJob());
  h.node("export-completion").hidden = false;
  await h.editTitle("Unsaved title");
  assert.equal(h.test.state.editorDirty, true);
  assert.equal(h.node("editor-change-note").textContent, "Unsaved changes");
  assert.equal(h.node("edit-state").textContent, "Needs review");
  assert.equal(h.node("export-completion").hidden, true);
  let prevented = false;
  const unload = { preventDefault() { prevented = true; } };
  h.windowListeners.get("beforeunload")(unload);
  assert.equal(prevented, true);
  assert.equal(unload.returnValue, "");
  h.window.confirm = () => false;
  let requests = 0;
  h.replace("api", async () => { requests += 1; });
  await h.test.openJob("chart-b");
  assert.equal(requests, 0);
  assert.equal(h.test.state.currentJob.id, "chart-a");
  assert.equal(h.node("chart-title-input").value, "Unsaved title");
  assert.equal(h.test.state.editorDirty, true);
});

await check("failed navigation after discarding never labels unsaved data clean", async () => {
  const h = harness();
  h.select(makeJob());
  await h.editTitle("Unsaved title");
  h.replace("api", async () => { throw new Error("Chart unavailable"); });
  await h.test.openJob("chart-b");
  assert.equal(h.test.state.currentJob.id, "chart-a");
  assert.ok(h.test.state.editorDirty || h.node("chart-title-input").value === "Saved chart-a");
});

await check("failed navigation after discarding approved edits restores saved status and actions", async () => {
  const h = harness();
  const job = makeJob("chart-a", "approved");
  h.select(job);
  await h.editTitle("Unsaved approved title");
  assert.equal(h.node("job-actions").children[0].textContent, "Save & approve");
  h.replace("api", async () => { throw new Error("Chart unavailable"); });
  await h.test.openJob("chart-b");
  assert.equal(h.test.state.currentJob, job);
  assert.equal(h.test.state.editorDirty, false);
  assert.equal(h.node("chart-title-input").value, "Saved chart-a");
  assert.equal(h.node("editor-change-note").textContent, "");
  assert.equal(h.node("edit-state").textContent, "Approved");
  assert.equal(h.node("job-actions").children[0].textContent, "Download workbook");
  assert.equal(h.node("workflow-steps").querySelector('[data-step="export"]').getAttribute("aria-current"), "step");
  assert.match(h.node("toast").textContent, /Chart unavailable/);
});

await check("further edits do not rewrite an already dirty status", async () => {
  const h = harness();
  h.select(makeJob());
  const writes = [];
  for (const id of ["editor-change-note", "edit-state"]) {
    let value = h.node(id).textContent;
    Object.defineProperty(h.node(id), "textContent", {
      get: () => value,
      set(next) { value = next; writes.push(id); },
    });
  }
  await h.editTitle("First edit");
  await h.editTitle("Second edit");
  await h.node("result-form").dispatch("change");
  assert.deepEqual(writes, ["editor-change-note", "edit-state"]);
  assert.equal(h.node("chart-title-input").value, "Second edit");
  assert.equal(h.test.state.editorDirty, true);
});

for (const phase of ["patch", "approve"]) {
  for (const change of ["selected chart", "view", "authentication"]) {
    await check(`save and approve retires a late ${phase} after changed ${change}`, async () => {
      const h = harness();
      h.select(makeJob());
      await h.editTitle("Corrected title");
      const reply = deferred();
      const started = deferred();
      const requests = [];
      let refreshes = 0;
      h.replace("loadJobs", async () => { refreshes += 1; });
      h.replace("api", async (path, options) => {
        requests.push({ path, options });
        if (phase === "approve" && options.method === "PATCH") return makeJob("chart-a", "review", "Corrected title");
        started.resolve();
        return reply.promise;
      });
      const pending = h.node("job-actions").children[0].click();
      await reached(started);
      if (change === "selected chart") h.test.state.currentJob = makeJob("chart-b");
      if (change === "view") h.test.beginViewSelection();
      if (change === "authentication") h.test.state.authEpoch += 1;
      const current = h.test.state.currentJob;
      reply.resolve(makeJob("chart-a", phase === "approve" ? "approved" : "review", "Corrected title"));
      await pending;
      assert.equal(requests.length, phase === "approve" ? 2 : 1);
      assert.equal(refreshes, 0);
      assert.equal(h.test.state.currentJob, current);
      assert.equal(h.test.state.editorDirty, true);
      assert.equal(h.node("toast").hidden, true);
    });
  }
}

await check("save and approve performs both writes before its single sidebar refresh", async () => {
  const h = harness();
  h.select(makeJob());
  await h.editTitle("Corrected title");
  const approved = deferred();
  const approving = deferred();
  const list = deferred();
  const listing = deferred();
  const order = [];
  const requests = [];
  h.replace("api", async (path, options) => {
    requests.push({ path, options });
    order.push(options.method);
    if (options.method === "PATCH") return makeJob("chart-a", "review", "Corrected title");
    approving.resolve();
    return approved.promise;
  });
  h.replace("loadJobs", async () => { order.push("list"); listing.resolve(); return list.promise; });
  h.replace("refreshAccount", async () => { order.push("account"); });
  const pending = h.node("job-actions").children[0].click();
  await reached(approving);
  assert.deepEqual(order, ["PATCH", "POST"]);
  assert.equal(requests[0].path, "/api/jobs/chart-a/result");
  assert.equal(requests[0].options.body.result.title, "Corrected title");
  assert.equal(requests[0].options.body.expected_revision, makeJob().review_revision);
  assert.equal(requests[1].path, "/api/jobs/chart-a/approve");
  assert.equal(requests[1].options.body.expected_revision, makeJob("chart-a", "review", "Corrected title").review_revision);
  assert.equal(requests[0].options.signal, requests[1].options.signal);
  assert.equal(h.node("result-form").inert, true);
  assert.equal(await h.editTitle("Blocked while approving"), false);
  assert.equal(h.node("job-actions").children[0].disabled, true);
  approved.resolve(makeJob("chart-a", "approved", "Corrected title"));
  await reached(listing);
  assert.deepEqual(order, ["PATCH", "POST", "list"]);
  assert.equal(h.node("result-form").inert, true);
  list.resolve();
  await pending;
  assert.deepEqual(order, ["PATCH", "POST", "list"]);
  assert.equal(h.node("result-form").inert, false);
  assert.equal(h.node("result-form").getAttribute("aria-busy"), null);
  assert.equal(h.test.state.currentJob.status, "approved");
  assert.equal(h.test.state.editorDirty, false);
  assert.equal(h.node("chart-title-input").value, "Corrected title");
  assert.equal(h.node("job-actions").children[0].textContent, "Download workbook");
});

for (const approve of [false, true]) {
  await check(`confirmed save with approve=${approve} survives a failed list refresh`, async () => {
    const h = harness();
    h.select(makeJob());
    await h.editTitle("Saved correction");
    const methods = [];
    h.replace("api", async (path, options) => {
      methods.push(options.method);
      return makeJob("chart-a", path.endsWith("/approve") ? "approved" : "review", "Saved correction");
    });
    h.replace("loadJobs", async () => { throw new Error("List unavailable"); });
    assert.equal(await h.test.saveCorrections(null, { approve }), true);
    assert.deepEqual(methods, approve ? ["PATCH", "POST"] : ["PATCH"]);
    assert.equal(h.test.state.currentJob.status, approve ? "approved" : "review");
    assert.equal(h.test.state.editorDirty, false);
    assert.equal(h.node("editor-change-note").textContent, "");
    assert.equal(h.node("chart-title-input").value, "Saved correction");
    assert.equal(h.node("result-form").inert, false);
    assert.match(h.node("toast").textContent, /Corrections saved.*chart list could not refresh/);
    if (approve) assert.equal(h.node("job-actions").children[0].textContent, "Download workbook");
  });

  for (const change of ["authentication", "view"]) {
    await check(`save with approve=${approve} ignores a failed refresh after ${change} changes`, async () => {
      const h = harness();
      h.select(makeJob());
      await h.editTitle("Saved chart A");
      const listing = deferred();
      const reply = deferred();
      h.replace("api", async (path) => makeJob("chart-a", path.endsWith("/approve") ? "approved" : "review", "Saved chart A"));
      h.replace("loadJobs", async () => { listing.resolve(); return reply.promise; });
      const pending = h.test.saveCorrections(null, { approve });
      await reached(listing);
      if (change === "authentication") {
        h.test.state.authEpoch += 1;
        h.test.state.currentJob = makeJob("chart-b");
        h.test.renderJob();
      } else {
        h.select(makeJob("chart-b"));
      }
      await h.editTitle("Unsaved chart B");
      reply.reject(new Error("Late list failure"));
      assert.equal(await pending, false);
      assert.equal(h.test.state.currentJob.id, "chart-b");
      assert.equal(h.node("chart-title-input").value, "Unsaved chart B");
      assert.equal(h.test.state.editorDirty, true);
      assert.equal(h.node("toast").hidden, true);
    });
  }
}

await check("save and approve never approves a failed correction", async () => {
  const h = harness();
  h.select(makeJob());
  await h.editTitle("Corrected title");
  const requests = [];
  let refreshes = 0;
  h.replace("api", async (path) => { requests.push(path); throw new Error("Save unavailable"); });
  h.replace("loadJobs", async () => { refreshes += 1; });
  await h.node("job-actions").children[0].click();
  assert.deepEqual(requests, ["/api/jobs/chart-a/result"]);
  assert.equal(refreshes, 0);
  assert.equal(h.test.state.editorDirty, true);
  assert.equal(h.node("chart-title-input").value, "Corrected title");
  assert.equal(h.node("result-form").inert, false);
});

await check("a stale save keeps edits and reload requires an explicit discard", async () => {
  const h = harness();
  h.select(makeJob());
  await h.editTitle("My unsaved corrections");
  const requests = [];
  h.replace("api", async (path, options) => {
    requests.push({ path, options });
    const error = new Error("Changed in another tab");
    error.code = "result_conflict";
    throw error;
  });
  assert.equal(await h.test.saveCorrections(null, { approve: true }), false);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].options.body.expected_revision, makeJob().review_revision);
  assert.equal(h.test.state.editorDirty, true);
  assert.equal(h.node("chart-title-input").value, "My unsaved corrections");
  assert.equal(h.node("review-conflict").hidden, false);
  assert.equal(h.node("review-conflict").focused, true);
  h.window.confirm = () => false;
  await h.test.reloadLatestResult();
  assert.equal(requests.length, 1);
  assert.equal(h.node("chart-title-input").value, "My unsaved corrections");
  h.window.confirm = () => true;
  h.replace("api", async () => { throw new Error("Offline"); });
  await h.test.reloadLatestResult();
  assert.equal(h.test.state.editorDirty, true);
  assert.equal(h.node("chart-title-input").value, "My unsaved corrections");
  const latest = makeJob("chart-a", "review", "Other tab's saved version");
  h.replace("api", async () => latest);
  await h.test.reloadLatestResult();
  assert.equal(h.test.state.currentJob, latest);
  assert.equal(h.test.state.editorDirty, false);
  assert.equal(h.node("chart-title-input").value, "Other tab's saved version");
  assert.equal(h.node("review-conflict").hidden, true);
});

await check("a change between save and approve cannot silently approve the latest version", async () => {
  const h = harness();
  h.select(makeJob());
  await h.editTitle("My correction");
  const saved = makeJob("chart-a", "review", "My correction");
  h.replace("api", async (path, options) => {
    if (path.endsWith("/result")) return saved;
    assert.equal(options.body.expected_revision, saved.review_revision);
    const error = new Error("Changed in another tab");
    error.code = "result_conflict";
    throw error;
  });
  assert.equal(await h.test.saveCorrections(null, { approve: true }), false);
  assert.equal(h.test.state.currentJob, saved);
  assert.equal(h.test.state.currentJob.status, "review");
  assert.equal(h.node("chart-title-input").value, "My correction");
  assert.equal(h.node("review-conflict").hidden, false);
});

await check("a stale export requests the displayed revision and offers reload without a download", async () => {
  const h = harness();
  h.select(makeJob("chart-a", "approved"));
  h.replace("fetch", async (url) => {
    assert.match(url, /expected_revision=/);
    assert.equal(new URL(url, "http://test.local").searchParams.get("expected_revision"), h.test.state.currentJob.review_revision);
    return { ok: false, status: 409, json: async () => ({ error: { code: "result_conflict", message: "Changed in another tab" } }) };
  });
  await h.test.downloadExport(h.test.state.currentJob, "xlsx");
  assert.equal(h.node("review-conflict").hidden, false);
  assert.equal(h.downloads.length, 0);
});

await check("retrying failed approval retains saved corrections without another PATCH", async () => {
  const h = harness();
  h.select(makeJob());
  await h.editTitle("Corrected title");
  const methods = [];
  let approvals = 0;
  h.replace("api", async (_path, options) => {
    methods.push(options.method);
    if (options.method === "PATCH") return makeJob("chart-a", "review", "Corrected title");
    if (++approvals === 1) throw new Error("Approval unavailable");
    return makeJob("chart-a", "approved", "Corrected title");
  });
  await h.node("job-actions").children[0].click();
  assert.equal(h.test.state.editorDirty, false);
  assert.equal(h.test.state.currentJob.status, "review");
  assert.equal(h.node("chart-title-input").value, "Corrected title");
  assert.equal(h.node("result-form").inert, false);
  assert.equal(h.node("result-form").getAttribute("aria-busy"), null);
  assert.match(h.node("toast").textContent, /Approval unavailable/);
  await h.node("job-actions").children[0].click();
  assert.deepEqual(methods, ["PATCH", "POST", "POST"]);
  assert.equal(h.test.state.currentJob.status, "approved");
});

await check("dirty exports never request or announce a download", async () => {
  const h = harness();
  h.select(makeJob("chart-a", "approved"));
  await h.editTitle("Corrected title");
  let requests = 0;
  h.context.fetch = async () => { requests += 1; throw new Error("Must not export"); };
  await h.test.downloadExport(h.test.state.currentJob, "xlsx");
  assert.equal(requests, 0);
  assert.deepEqual(h.downloads, []);
  assert.deepEqual(h.createdUrls, []);
  assert.equal(h.node("export-completion").hidden, true);
});

await check("an edit while the export blob loads suppresses the stale download", async () => {
  const h = harness();
  h.select(makeJob("chart-a", "approved"));
  const blob = deferred();
  const started = deferred();
  h.context.fetch = async () => ({ ok: true, blob() { started.resolve(); return blob.promise; } });
  const pending = h.test.downloadExport(h.test.state.currentJob, "xlsx");
  await reached(started);
  await h.editTitle("Edited during download");
  blob.resolve({ bytes: "old workbook" });
  await pending;
  assert.deepEqual(h.downloads, []);
  assert.deepEqual(h.createdUrls, []);
  assert.equal(h.test.state.objectUrls.size, 0);
  assert.equal(h.node("export-completion").hidden, true);
  assert.equal(h.test.state.editorDirty, true);
  assert.match(h.node("toast").textContent, /changed during export/i);
});

await check("a clean export starts one download and revokes its URL", async () => {
  const h = harness();
  h.select(makeJob("chart-a", "approved"));
  h.context.fetch = async () => ({ ok: true, blob: async () => ({ bytes: "workbook" }) });
  await h.node("job-actions").children[0].click();
  assert.deepEqual(h.downloads, [{ href: "blob:test-1", filename: "unrender-chart-a.xlsx" }]);
  assert.deepEqual(h.createdUrls, h.revokedUrls);
  assert.equal(h.test.state.objectUrls.size, 0);
  assert.equal(h.node("export-completion").hidden, false);
});

for (const failure of ["refreshAccount", "loadJobs", "both"]) {
  await check(`saved example opens after ${failure} fails without repeating creation`, async () => {
    const h = harness();
    h.node("run-sample-button").textContent = "Use the saved example";
    const job = makeJob("sample");
    const requests = [];
    const refreshes = [];
    h.replace("api", async (path, options) => {
      requests.push([path, options?.method || "GET"]);
      if (path === "/api/uploads/demo") return { id: "sample-upload" };
      return job;
    });
    for (const name of ["refreshAccount", "loadJobs"]) h.replace(name, async () => {
      refreshes.push(name);
      if (failure === name || failure === "both") throw new Error("Refresh unavailable");
    });
    await h.node("run-sample-button").click();
    assert.equal(h.test.state.currentJob, job);
    assert.equal(h.node("job-view").hidden, false);
    assert.equal(h.node("result-form").hidden, false);
    assert.equal(h.node("chart-title-input").value, job.result.title);
    assert.deepEqual(requests, [["/api/uploads/demo", "POST"], ["/api/jobs", "POST"], ["/api/jobs/sample", "GET"]]);
    assert.deepEqual(refreshes, ["refreshAccount", "loadJobs"]);
    assert.match(h.node("toast").textContent, /example opened/i);
    assert.match(h.node("toast").textContent, /workspace details could not refresh/);
    assert.equal(h.node("run-sample-button").disabled, false);
    assert.equal(h.node("run-sample-button").getAttribute("aria-busy"), null);
    assert.equal(h.node("run-sample-button").textContent, "Use the saved example");
  });
}

await check("saved example continues polling to review while workspace refreshes fail", async () => {
  const h = harness();
  const queued = makeJob("sample", "queued");
  const finished = makeJob("sample", "review");
  const requests = [];
  const replies = [{ id: "upload" }, queued, queued, finished];
  h.replace("api", async (path, options) => {
    requests.push([path, options?.method || "GET"]);
    return replies.shift();
  });
  for (const name of ["refreshAccount", "loadJobs"]) h.replace(name, async () => { throw new Error("Refresh unavailable"); });
  await h.node("run-sample-button").click();
  assert.equal(h.test.state.currentJob, queued);
  assert.match(h.node("toast").textContent, /example opened/i);
  await h.timers.get(h.test.state.pollTimer)();
  assert.equal(h.test.state.currentJob, finished);
  assert.equal(h.node("result-form").hidden, false);
  assert.equal(h.node("chart-title-input").value, finished.result.title);
  assert.equal(h.test.state.pollTimer, null);
  assert.match(h.node("toast").textContent, /workspace details could not refresh/);
  assert.deepEqual(requests, [["/api/uploads/demo", "POST"], ["/api/jobs", "POST"], ["/api/jobs/sample", "GET"], ["/api/jobs/sample", "GET"]]);
});

for (const phase of ["upload", "creation", "refreshAccount", "loadJobs"]) {
  for (const boundary of ["authentication", "navigation"]) {
    await check(`saved example ignores late ${phase} replies after ${boundary}`, async () => {
      const h = harness();
      const started = deferred();
      const reply = deferred();
      const requests = [];
      h.replace("api", async (path) => {
        requests.push(path);
        if ((phase === "upload" && path === "/api/uploads/demo") || (phase === "creation" && path === "/api/jobs")) {
          started.resolve();
          return reply.promise;
        }
        return path === "/api/uploads/demo" ? { id: "upload" } : makeJob("sample");
      });
      if (["refreshAccount", "loadJobs"].includes(phase)) h.replace(phase, async () => {
        started.resolve();
        return reply.promise;
      });
      const pending = h.node("run-sample-button").click();
      await reached(started);
      await h.node("run-sample-button").click();
      if (boundary === "authentication") h.test.resetPrivateState();
      h.select(makeJob("new-chart"));
      await h.editTitle("New unsaved draft");
      h.node("run-sample-button").disabled = true;
      h.node("run-sample-button").textContent = "New account action";
      if (["refreshAccount", "loadJobs"].includes(phase)) reply.reject(new Error("Late refresh failure"));
      else reply.resolve(phase === "upload" ? { id: "upload" } : makeJob("sample"));
      await pending;
      assert.equal(h.test.state.currentJob.id, "new-chart");
      assert.equal(h.node("chart-title-input").value, "New unsaved draft");
      assert.equal(h.test.state.editorDirty, true);
      assert.equal(h.node("toast").hidden, true);
      assert.deepEqual(requests, phase === "upload" ? ["/api/uploads/demo"] : ["/api/uploads/demo", "/api/jobs"]);
      if (boundary === "authentication") {
        assert.equal(h.node("run-sample-button").disabled, true);
        assert.equal(h.node("run-sample-button").textContent, "New account action");
      }
    });
  }
}

for (const path of ["/api/uploads/demo", "/api/jobs", "/api/jobs/sample"]) {
  await check(`saved example preserves the current chart when ${path} fails`, async () => {
    const h = harness();
    const original = makeJob("original");
    h.select(original);
    const requests = [];
    h.replace("api", async (request) => {
      requests.push(request);
      if (request === path) throw new Error("Sample request failed");
      return request === "/api/uploads/demo" ? { id: "upload" } : makeJob("sample");
    });
    await h.node("run-sample-button").click();
    assert.equal(h.test.state.currentJob, original);
    assert.equal(h.node("chart-title-input").value, original.result.title);
    assert.equal(h.node("toast").textContent, "Sample request failed");
    assert.equal(h.node("run-sample-button").disabled, false);
    assert.equal(h.node("run-sample-button").getAttribute("aria-busy"), null);
    assert.deepEqual(requests, ["/api/uploads/demo", "/api/jobs", "/api/jobs/sample"].slice(0, requests.length));
    assert.equal(requests.at(-1), path);
  });
}

for (const [action, before, after] of [["approve", "review", "approved"], ["cancel", "running", "cancelled"], ["reprocess", "failed", "queued"]]) {
  for (const phase of ["refreshAccount", "loadJobs", "both"]) {
    await check(`confirmed ${action} survives ${phase} failure without repeating the write`, async () => {
      const h = harness();
      h.select(makeJob("chart-a", before));
      const updated = makeJob("chart-a", after);
      const writes = [];
      const refreshes = [];
      h.replace("api", async (path, options) => { writes.push({ path, options }); return updated; });
      for (const name of ["refreshAccount", "loadJobs"]) {
        h.replace(name, async () => {
          refreshes.push(name);
          if (phase === name || phase === "both") throw new Error("Refresh unavailable");
        });
      }
      await h.test.jobMutation(action);
      assert.equal(h.test.state.currentJob, updated);
      assert.equal(h.node("job-actions").children[0].textContent,
        action === "approve" ? "Download workbook" : action === "cancel" ? "Try again · 1 credit" : "Cancel extraction");
      assert.equal(h.node("result-form").inert, false);
      assert.equal(h.node("result-form").getAttribute("aria-busy"), null);
      assert.equal(h.test.state.editorDirty, false);
      assert.equal(writes.length, 1);
      assert.equal(writes[0].path, `/api/jobs/chart-a/${action}`);
      assert.equal(writes[0].options.method, "POST");
      assert.deepEqual(refreshes, ["refreshAccount", "loadJobs"]);
      assert.match(h.node("toast").textContent, /workspace details could not refresh/);
      assert.match(h.node("toast").textContent, /Reload the page/);
      assert.equal(h.test.state.pollTimer !== null, action === "reprocess");
      if (action === "reprocess") assert.equal(h.test.state.pollDelay, 1500);
    });
  }
}

for (const phase of ["refreshAccount", "loadJobs"]) {
  await check(`confirmed retry reaches its finished result while ${phase} remains unavailable`, async () => {
    const h = harness();
    h.select(makeJob("chart-a", "failed"));
    const requests = [];
    const replies = [makeJob("chart-a", "queued"), makeJob("chart-a", "running"), makeJob("chart-a", "review")];
    h.replace("api", async (path, options) => { requests.push({ path, options }); return replies.shift(); });
    h.replace(phase, async () => { throw new Error("Refresh still unavailable"); });
    await h.test.jobMutation("reprocess");
    await h.timers.get(h.test.state.pollTimer)();
    assert.equal(h.test.state.currentJob.status, "running");
    assert.notEqual(h.test.state.pollTimer, null);
    await h.timers.get(h.test.state.pollTimer)();
    assert.equal(h.test.state.currentJob.status, "review");
    assert.equal(h.test.state.pollTimer, null);
    assert.equal(h.node("result-form").hidden, false);
    assert.equal(h.node("job-actions").children[0].textContent, "Save & approve");
    assert.equal(h.node("chart-title-input").value, "Saved chart-a");
    assert.equal(requests.length, 3);
    assert.equal(requests.filter(({ options }) => options?.method === "POST").length, 1);
    assert.equal(requests[1].path, "/api/jobs/chart-a");
    assert.equal(requests[2].path, "/api/jobs/chart-a");
  });
}

for (const phase of ["refreshAccount", "loadJobs"]) {
  for (const change of ["authentication", "view"]) {
    await check(`polled completion ignores late ${phase} failure after ${change} changes`, async () => {
      const h = harness();
      h.select(makeJob("chart-a", "running"));
      const started = deferred();
      const reply = deferred();
      h.replace("api", async () => makeJob("chart-a", "review"));
      h.replace(phase, async () => { started.resolve(); return reply.promise; });
      const pending = h.test.openJob("chart-a");
      await reached(started);
      if (change === "authentication") h.test.state.authEpoch += 1;
      else h.test.beginViewSelection();
      h.test.state.currentJob = makeJob();
      h.test.renderJob();
      await h.editTitle("New unsaved draft");
      reply.reject(new Error("Late refresh failure"));
      await pending;
      assert.equal(h.node("chart-title-input").value, "New unsaved draft");
      assert.equal(h.test.state.editorDirty, true);
      assert.equal(h.node("toast").hidden, true);
      assert.equal(h.test.state.pollTimer, null);
    });
  }
}

for (const phase of ["refreshAccount", "loadJobs"]) {
  for (const change of ["authentication", "view"]) {
    await check(`failed mutation ${phase} after ${change} changes preserves the new draft and busy state`, async () => {
      const h = harness();
      h.select(makeJob());
      const started = deferred();
      const reply = deferred();
      h.replace("api", async () => makeJob("chart-a", "approved"));
      h.replace(phase, async () => { started.resolve(); return reply.promise; });
      const pending = h.test.jobMutation("approve");
      await reached(started);
      if (change === "authentication") h.test.state.authEpoch += 1;
      else h.test.beginViewSelection();
      h.test.state.currentJob = makeJob();
      h.test.renderJob();
      await h.editTitle("New unsaved draft");
      h.node("result-form").setAttribute("aria-busy", "true");
      h.node("result-form").inert = true;
      reply.reject(new Error("Late refresh failure"));
      await pending;
      assert.equal(h.node("chart-title-input").value, "New unsaved draft");
      assert.equal(h.test.state.editorDirty, true);
      assert.equal(h.node("result-form").inert, true);
      assert.equal(h.node("result-form").getAttribute("aria-busy"), "true");
      assert.equal(h.node("toast").hidden, true);
    });
  }
}

for (const code of ["unavailable", "result_conflict"]) {
  await check(`failed approval with ${code} does not claim success or refresh details`, async () => {
    const h = harness();
    const original = makeJob();
    h.select(original);
    let refreshes = 0;
    h.replace("api", async () => { const error = new Error("Approval failed"); error.code = code; throw error; });
    for (const name of ["refreshAccount", "loadJobs"]) h.replace(name, async () => { refreshes += 1; });
    await h.test.jobMutation("approve");
    assert.equal(h.test.state.currentJob, original);
    assert.equal(h.node("job-actions").children[0].textContent, "Save & approve");
    assert.equal(h.node("result-form").inert, false);
    assert.equal(h.node("result-form").getAttribute("aria-busy"), null);
    assert.equal(refreshes, 0);
    assert.match(h.node("toast").textContent, /Approval failed/);
    assert.equal(h.node("review-conflict").hidden, code !== "result_conflict");
  });
}

await check("mutation keeps the editor inert until refresh completes", async () => {
  const h = harness();
  h.select(makeJob());
  const mutation = deferred();
  const refresh = deferred();
  const refreshing = deferred();
  let requests = 0;
  h.replace("api", async () => { requests += 1; return mutation.promise; });
  h.replace("refreshAccount", async () => { refreshing.resolve(); return refresh.promise; });
  const pending = h.test.jobMutation("approve");
  assert.equal(h.node("result-form").inert, true);
  assert.equal(h.node("result-form").getAttribute("aria-busy"), "true");
  assert.equal(await h.editTitle("Must remain unchanged"), false);
  await h.test.jobMutation("approve");
  assert.equal(requests, 1);
  mutation.resolve(makeJob("chart-a", "approved"));
  await reached(refreshing);
  assert.equal(h.node("result-form").inert, true);
  refresh.resolve();
  await pending;
  assert.equal(h.node("result-form").inert, false);
  assert.equal(h.node("result-form").getAttribute("aria-busy"), null);
  assert.equal(h.node("chart-title-input").value, "Saved chart-a");
  assert.equal(h.node("edit-state").textContent, "Approved");
});

for (const phase of ["refreshAccount", "loadJobs"]) {
  await check(`late mutation ${phase} cannot overwrite the next editor`, async () => {
    const h = harness();
    h.select(makeJob());
    const gate = deferred();
    const started = deferred();
    h.replace("api", async () => makeJob("chart-a", "approved"));
    h.replace(phase, async () => { started.resolve(); return gate.promise; });
    const pending = h.test.jobMutation("approve");
    await reached(started);
    h.select(makeJob("chart-b"));
    await h.editTitle("Unsaved chart B");
    gate.resolve();
    await pending;
    assert.equal(h.test.state.currentJob.id, "chart-b");
    assert.equal(h.node("chart-title-input").value, "Unsaved chart B");
    assert.equal(h.test.state.editorDirty, true);
    assert.equal(h.node("toast").hidden, true);
  });
}

await check("dirty mutation and restore keep corrections and make no requests", async () => {
  const h = harness();
  h.select(makeJob());
  await h.editTitle("Unsaved title");
  let requests = 0;
  h.replace("api", async () => { requests += 1; });
  await h.test.jobMutation("approve");
  await h.test.restoreVersion({ version: 1 });
  assert.equal(requests, 0);
  assert.equal(h.node("chart-title-input").value, "Unsaved title");
  assert.equal(h.test.state.editorDirty, true);
  assert.equal(h.node("result-form").inert, false);
});

await check("restore response cannot replace an abandoned chart", async () => {
  const h = harness();
  h.select(makeJob());
  const version = deferred();
  const started = deferred();
  const requests = [];
  h.replace("api", async (path, options) => { requests.push({ path, options }); started.resolve(); return version.promise; });
  const pending = h.test.restoreVersion({ version: 2 });
  await reached(started);
  assert.equal(h.node("result-form").inert, true);
  const signal = requests[0].options.signal;
  h.select(makeJob("chart-b"));
  await h.editTitle("Unsaved chart B");
  version.resolve({ result: makeJob().result });
  await pending;
  assert.equal(signal.aborted, true);
  assert.equal(requests.length, 1);
  assert.equal(h.test.state.currentJob.id, "chart-b");
  assert.equal(h.node("chart-title-input").value, "Unsaved chart B");
  assert.equal(h.test.state.editorDirty, true);
});

for (const phase of ["restore", "list"]) {
  await check(`restore fences a late ${phase} response and retains its original signal`, async () => {
    const h = harness();
    h.select(makeJob());
    const gate = deferred();
    const started = deferred();
    const requests = [];
    h.replace("api", async (path, options) => {
      requests.push({ path, options });
      if (phase === "restore") { started.resolve(); return gate.promise; }
      return makeJob("chart-a", "review", "Historical title");
    });
    if (phase === "list") h.replace("loadJobs", async () => { started.resolve(); return gate.promise; });
    const pending = h.test.restoreVersion({ version: 2 });
    await reached(started);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].path, "/api/jobs/chart-a/restore");
    assert.equal(requests[0].options.body.version, 2);
    assert.equal(requests[0].options.body.expected_revision, makeJob().review_revision);
    h.select(makeJob("chart-b"));
    await h.editTitle("Unsaved chart B");
    gate.resolve(makeJob("chart-a", "review", "Historical title"));
    await pending;
    assert.equal(h.test.state.currentJob.id, "chart-b");
    assert.equal(h.node("chart-title-input").value, "Unsaved chart B");
    assert.equal(h.test.state.editorDirty, true);
    assert.equal(h.node("toast").hidden, true);
  });
}

await check("confirmed restore survives a failed list refresh and feeds the next correction", async () => {
  const h = harness();
  h.select(makeJob("chart-a", "approved"));
  const restored = makeJob("chart-a", "review", "Historical title");
  restored.result.series[0].points[0].y = 42;
  const requests = [];
  h.replace("api", async (path, options) => { requests.push({ path, options }); return restored; });
  h.replace("loadJobs", async () => { throw new Error("List unavailable"); });
  await h.test.restoreVersion({ version: 2 });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].path, "/api/jobs/chart-a/restore");
  assert.equal(h.test.state.currentJob, restored);
  assert.equal(h.node("chart-title-input").value, "Historical title");
  assert.equal(h.test.state.editorRows[0].y, "42");
  assert.equal(h.test.state.editorDirty, false);
  assert.equal(h.node("editor-change-note").textContent, "");
  assert.equal(h.node("job-actions").children[0].textContent, "Save & approve");
  assert.equal(h.node("result-form").inert, false);
  assert.equal(h.node("result-form").getAttribute("aria-busy"), null);
  assert.match(h.node("toast").textContent, /Version 2 restored.*chart list could not refresh/);
  await h.editTitle("Next correction");
  await h.test.saveCorrections();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].path, "/api/jobs/chart-a/result");
  assert.equal(requests[1].options.body.result.series[0].points[0].y, 42);
});

for (const change of ["authentication", "view"]) {
  await check(`restore ignores a failed refresh after ${change} changes`, async () => {
    const h = harness();
    h.select(makeJob());
    const listing = deferred();
    const reply = deferred();
    h.replace("api", async () => makeJob("chart-a", "review", "Historical title"));
    h.replace("loadJobs", async () => { listing.resolve(); return reply.promise; });
    const pending = h.test.restoreVersion({ version: 2 });
    await reached(listing);
    if (change === "authentication") h.test.state.authEpoch += 1;
    else h.test.beginViewSelection();
    h.test.state.currentJob = makeJob();
    h.test.renderJob();
    await h.editTitle("New unsaved draft");
    h.node("result-form").setAttribute("aria-busy", "true");
    h.node("result-form").inert = true;
    reply.reject(new Error("Late list failure"));
    await pending;
    assert.equal(h.node("chart-title-input").value, "New unsaved draft");
    assert.equal(h.test.state.editorDirty, true);
    assert.equal(h.node("result-form").inert, true);
    assert.equal(h.node("result-form").getAttribute("aria-busy"), "true");
    assert.equal(h.node("toast").hidden, true);
  });
}

for (const code of ["unavailable", "result_conflict"]) {
  await check(`failed restore with ${code} retains the displayed result`, async () => {
    const h = harness();
    const original = makeJob("chart-a", "approved");
    h.select(original);
    let refreshes = 0;
    h.replace("api", async () => { const error = new Error("Restore failed"); error.code = code; throw error; });
    h.replace("loadJobs", async () => { refreshes += 1; });
    await h.test.restoreVersion({ version: 2 });
    assert.equal(h.test.state.currentJob, original);
    assert.equal(h.node("chart-title-input").value, original.result.title);
    assert.equal(h.node("result-form").inert, false);
    assert.equal(h.node("result-form").getAttribute("aria-busy"), null);
    assert.equal(refreshes, 0);
    assert.match(h.node("toast").textContent, /Restore failed/);
  });
}

await check("restore succeeds in the same view and releases editor busy state", async () => {
  const h = harness();
  h.select(makeJob());
  const restored = makeJob("chart-a", "review", "Historical title");
  const requests = [];
  h.replace("api", async (path, options) => {
    requests.push({ path, options });
    return restored;
  });
  await h.test.restoreVersion({ version: 2 });
  assert.equal(requests.length, 1);
  assert.equal(h.test.state.currentJob, restored);
  assert.equal(h.node("chart-title-input").value, "Historical title");
  assert.equal(h.node("result-form").inert, false);
  assert.equal(h.node("result-form").getAttribute("aria-busy"), null);
  assert.equal(h.test.state.editorDirty, false);
  assert.match(h.node("toast").textContent, /Version 2 restored/);
});

for (const operation of ["save", "save-approve", "mutation", "restore"]) {
  await check(`switching jobs retires ${operation} busy state without unlocking a newer save`, async () => {
    const h = harness();
    h.select(makeJob());
    if (["save", "save-approve"].includes(operation)) await h.editTitle("Corrected chart A");
    const oldList = deferred();
    const listing = deferred();
    const newSave = deferred();
    h.replace("loadJobs", async () => { listing.resolve(); return oldList.promise; });
    h.replace("api", async (path, options = {}) => {
      if (path === "/api/jobs/chart-b") return makeJob("chart-b");
      if (path === "/api/jobs/chart-b/result") return newSave.promise;
      if (path.includes("/versions/")) return { result: makeJob().result };
      return makeJob("chart-a", path.endsWith("/approve") ? "approved" : "review");
    });
    const oldPending = operation === "save" ? h.test.saveCorrections()
      : operation === "save-approve" ? h.node("job-actions").children[0].click()
      : operation === "mutation" ? h.test.jobMutation("approve") : h.test.restoreVersion({ version: 1 });
    await reached(listing);
    await h.test.openJob("chart-b");
    assert.equal(h.node("result-form").inert, false);
    assert.equal(h.node("result-form").getAttribute("aria-busy"), null);
    assert.equal(await h.editTitle("Corrected chart B"), true);
    const newPending = h.test.saveCorrections();
    assert.equal(h.node("result-form").inert, true);
    oldList.resolve();
    await oldPending;
    assert.equal(h.node("result-form").inert, true);
    assert.equal(h.node("result-form").getAttribute("aria-busy"), "true");
    assert.equal(h.test.state.currentJob.id, "chart-b");
    assert.equal(h.node("chart-title-input").value, "Corrected chart B");
    assert.equal(h.test.state.editorDirty, true);
    newSave.resolve(makeJob("chart-b", "review", "Corrected chart B"));
    assert.equal(await newPending, true);
    assert.equal(h.node("result-form").inert, false);
    assert.equal(h.node("result-form").getAttribute("aria-busy"), null);
    assert.equal(h.test.state.editorDirty, false);
  });
}

await check("adding a single-series row focuses its visible category input", async () => {
  const h = harness();
  h.select(makeJob());
  await h.node("add-row-button").click();
  const table = h.node("result-table");
  const added = table.tBodies[0].lastElementChild;
  assert.equal(table.classList.contains("single-series"), true);
  assert.equal(added.querySelector('[data-kind="x"]').focused, true);
  assert.equal(added.querySelector('[data-kind="series"]').focused, false);
  assert.equal(h.test.state.editorRows.length, 3);
  assert.equal(h.test.state.editorDirty, true);
});

for (const remaining of [true, false]) {
  await check(`deleting a dirty chart ${remaining ? "returns to the library" : "clears the last editor"} without another discard prompt`, async () => {
    const h = harness();
    const job = makeJob();
    const next = makeJob("chart-b");
    h.select(job);
    h.test.state.jobs = remaining ? [job, next] : [job];
    await h.editTitle("Unsaved deleted title");
    h.node("export-completion").hidden = false;
    const account = h.test.state.account;
    const requests = [];
    let confirms = 0;
    h.window.confirm = () => ++confirms === 1;
    h.replace("api", async (path, options = {}) => {
      requests.push({ path, method: options.method || "GET" });
      return options.method === "DELETE" ? { status: "deleted" } : next;
    });
    const confirmed = h.test.deleteCurrentJob();
    assert.equal(h.node("library-dialog").open, true);
    await h.node("library-dialog-form").dispatch("submit");
    await confirmed;
    assert.equal(confirms, 0);
    assert.equal(h.test.state.account, account);
    assert.equal(h.test.state.editorDirty, false);
    assert.equal(h.node("export-completion").hidden, true);
    assert.equal(h.node("result-form").inert, false);
    assert.equal(h.node("result-form").getAttribute("aria-busy"), null);
    let prevented = false;
    h.windowListeners.get("beforeunload")({ preventDefault() { prevented = true; } });
    assert.equal(prevented, false);
    assert.deepEqual(requests, [{ path: "/api/jobs/chart-a", method: "DELETE" }]);
    assert.equal(h.test.state.currentJob, null);
    assert.equal(h.test.state.editorRows.length, 0);
    assert.equal(h.test.state.editorSeries.length, 0);
    assert.equal(h.node("chart-title-input").value, "");
    assert.equal(h.node("result-table").children.length, 0);
    assert.equal(h.node("job-source-image").getAttribute("src"), null);
    assert.equal(h.node("job-view").hidden, true);
    assert.equal(h.node("library-view").hidden, false);
    assert.equal(h.node("empty-view").hidden, remaining);
  });
}

for (const phase of ["delete", "list"]) {
  await check(`a late deletion ${phase} response preserves a newly selected dirty editor`, async () => {
    const h = harness();
    const job = makeJob();
    const next = makeJob("chart-b");
    h.select(job);
    h.test.state.jobs = [job, next];
    await h.editTitle("Unsaved chart A");
    const reply = deferred();
    const started = deferred();
    h.replace("api", async () => {
      if (phase === "delete") { started.resolve(); return reply.promise; }
      return { status: "deleted" };
    });
    if (phase === "list") h.replace("loadJobs", async () => { started.resolve(); return reply.promise; });
    const confirmation = h.test.deleteCurrentJob();
    const pending = h.node("library-dialog-form").dispatch("submit");
    await reached(started);
    h.select(next);
    await h.editTitle("Unsaved chart B");
    reply.resolve({ status: "deleted" });
    await pending;
    h.test.closeLibraryDialog(true);
    await confirmation;
    assert.equal(h.test.state.currentJob, next);
    assert.equal(h.node("chart-title-input").value, "Unsaved chart B");
    assert.equal(h.test.state.editorDirty, true);
    assert.equal(h.node("toast").hidden, true);
  });
}

await check("a failed deletion preserves corrections and the selected chart", async () => {
  const h = harness();
  const job = makeJob();
  h.select(job);
  await h.editTitle("Unsaved chart A");
  h.replace("api", async () => { throw new Error("Deletion unavailable"); });
  const confirmation = h.test.deleteCurrentJob();
  await h.node("library-dialog-form").dispatch("submit");
  assert.match(h.node("library-dialog-error").textContent, /Deletion unavailable/);
  h.test.closeLibraryDialog(true);
  await confirmation;
  assert.equal(h.test.state.currentJob, job);
  assert.equal(h.node("chart-title-input").value, "Unsaved chart A");
  assert.equal(h.test.state.editorDirty, true);

});

await check("editing approved data returns the review heading and workflow until saved and approved", async () => {
  const h = harness();
  h.select(makeJob("chart-a", "approved"));
  const activeSteps = () => h.node("workflow-steps").children
    .filter((step) => step.getAttribute("aria-current") === "step").map((step) => step.dataset.step);
  assert.equal(h.node("job-actions").children[0].textContent, "Download workbook");
  assert.equal(h.node("job-title").textContent, "Approved data");
  assert.deepEqual(activeSteps(), ["export"]);
  await h.editTitle("Corrected approved chart");
  assert.equal(h.node("job-actions").children[0].textContent, "Save & approve");
  assert.equal(h.node("job-title").textContent, "Review data");
  assert.equal(h.node("job-status").textContent, "Unsaved changes");
  assert.match(h.node("job-meta").textContent, /^Last saved/);
  assert.equal(h.node("review-notice").hidden, false);
  assert.deepEqual(activeSteps(), ["review"]);
  let exports = 0;
  h.context.fetch = async () => { exports += 1; throw new Error("Unsaved data must not be exported"); };
  const csv = h.node("job-actions").querySelectorAll("button").find((button) => button.textContent === "Download CSV");
  assert.ok(csv);
  await csv.click();
  assert.equal(exports, 0);
  assert.equal(h.node("export-completion").hidden, true);
  assert.match(h.node("toast").textContent, /Save your corrections before exporting/);
  const methods = [];
  h.replace("api", async (_path, options) => {
    methods.push(options.method);
    return makeJob("chart-a", options.method === "PATCH" ? "review" : "approved", "Corrected approved chart");
  });
  await h.node("job-actions").children[0].click();
  assert.deepEqual(methods, ["PATCH", "POST"]);
  assert.equal(h.test.state.editorDirty, false);
  assert.equal(h.node("job-actions").children[0].textContent, "Download workbook");
  assert.equal(h.node("job-title").textContent, "Approved data");
  assert.match(h.node("job-meta").textContent, /^Approved by you/);
  assert.equal(h.node("review-notice").hidden, true);
  assert.deepEqual(activeSteps(), ["export"]);
});

await check("a late chart request cannot dismiss the next selection's loading notice", async () => {
  const h = harness();
  h.select(makeJob());
  const oldReply = deferred();
  const newReply = deferred();
  h.replace("api", async (path) => path.endsWith("chart-b") ? oldReply.promise : newReply.promise);
  const oldPending = h.test.openJob("chart-b");
  assert.equal(h.node("workspace-loading").hidden, false);
  const newPending = h.test.openJob("chart-c");
  oldReply.resolve(makeJob("chart-b"));
  await oldPending;
  assert.equal(h.node("workspace-loading").hidden, false);
  newReply.resolve(makeJob("chart-c"));
  await newPending;
  assert.equal(h.node("workspace-loading").hidden, true);
  assert.equal(h.test.state.currentJob.id, "chart-c");
});

for (const kind of ["audit", "versions"]) {
  await check(`old ${kind} completion cannot unlock the next chart's history button`, async () => {
    const h = harness();
    h.select(makeJob());
    const oldReply = deferred();
    const newReply = deferred();
    const button = h.node(kind === "audit" ? "toggle-audit-button" : "toggle-versions-button");
    h.replace("api", async (path) => path.includes("chart-a") ? oldReply.promise : newReply.promise);
    const oldPending = button.click();
    assert.equal(button.disabled, true);
    assert.match(button.textContent, /Loading/);
    h.select(makeJob("chart-b"));
    assert.equal(button.disabled, false);
    const newPending = button.click();
    const payload = { items: [], rollups: [], next_cursor: null, next_before: null };
    oldReply.resolve(payload);
    await oldPending;
    assert.equal(button.disabled, true);
    assert.equal(button.getAttribute("aria-busy"), "true");
    assert.match(button.textContent, /Loading/);
    newReply.resolve(payload);
    await newPending;
    assert.equal(button.disabled, false);
    assert.equal(button.getAttribute("aria-busy"), null);
    assert.match(button.textContent, /Hide/);
  });
}

await check("old PDF preview completion cannot clear the current page's pending state", async () => {
  const h = harness();
  h.test.state.upload = { id: "upload-a", page_count: 3 };
  h.test.updateUploadPreview();
  const preview = h.node("upload-preview");
  const oldLoad = preview.onload;
  assert.equal(preview.getAttribute("aria-busy"), "true");
  h.test.state.uploadPage = 1;
  h.test.updateUploadPreview();
  oldLoad();
  assert.equal(preview.getAttribute("aria-busy"), "true");
  assert.match(h.node("page-counter").textContent, /Loading page 2/);
  preview.onload();
  assert.equal(preview.getAttribute("aria-busy"), null);
  assert.equal(h.node("page-counter").textContent, "Page 2 of 3");
  h.test.state.uploadPage = 2;
  h.test.updateUploadPreview();
  preview.onerror();
  assert.equal(preview.getAttribute("aria-busy"), null);
  assert.match(h.node("page-counter").textContent, /preview unavailable/);
  assert.equal(h.node("upload-error").hidden, false);
});


const flushHandlers = () => new Promise((resolve) => setImmediate(resolve));
function libraryField(h, name) {
  const input = h.node("library-dialog-fields").querySelectorAll("*").find((item) => item.name === name);
  assert.ok(input, `Missing dialog input ${name}`);
  return input;
}

function useLibraryNetwork(h, respond) {
  for (const name of ["loadJobs", "loadProjects", "refreshAccount", "renderJobList"]) {
    h.replace(name, h.test[name]);
  }
  h.context.fetch = async (path, options) => {
    const body = await respond(path, options);
    if (path.startsWith("/api/library?") && body?.items) {
      body.page = 0;
      body.total = body.items.length;
      body.counts = { all: body.items.length };
      for (const job of body.items) body.counts[job.status] = (body.counts[job.status] || 0) + 1;
    }
    return { ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), json: async () => body };
  };
}

const libraryAccount = () => ({ id: "account-a", email: "a@example.com", principal_marker: "principal-a", credits: 2, retention_days: 30 });

async function tickLibrary(h) {
  const timers = [...h.timerDelays].filter(([, delay]) => delay === 10000);
  assert.equal(timers.length, 1, "Active charts should have one scheduled library refresh");
  const [id] = timers[0];
  const callback = h.timers.get(id);
  h.timers.delete(id);
  h.timerDelays.delete(id);
  await callback();
  await flushHandlers();
}

await check("a chart completed in the background updates the library and permits deletion", async () => {
  const h = harness();
  let job = makeJob("background", "queued");
  let deleted = false;
  useLibraryNetwork(h, async (path, options) => {
    if (path.startsWith("/api/library?")) return { items: deleted ? [] : [job], next_cursor: null };
    if (path === "/api/projects") return { items: [] };
    if (path === "/api/me") return libraryAccount();
    assert.equal(path, "/api/jobs/background");
    if (options.method === "DELETE") { deleted = true; return { status: "deleted" }; }
    return job;
  });
  h.test.state.jobs = [job];
  await h.test.openJob(job.id);
  await h.node("back-to-library").click();
  await flushHandlers();
  assert.equal(h.node("library-view").hidden, false);
  assert.equal(h.node("count-review").textContent, "0");
  job = makeJob("background", "review");
  await tickLibrary(h);
  assert.equal(h.node("count-review").textContent, "1");
  assert.equal(h.test.state.jobs[0].status, "review");
  assert.ok(h.node("job-list").querySelectorAll("span").some((node) => node.textContent === "Review needed"));
  await h.chartFilters.find((button) => button.dataset.chartFilter === "review").click();
  assert.equal(h.node("job-list").children.length, 1);
  assert.equal([...h.timerDelays.values()].includes(10000), false, "Terminal charts should not keep polling");
  const confirmation = h.test.deleteLibraryChart(h.test.state.jobs[0]);
  assert.equal(h.node("library-dialog").open, true);
  await h.node("library-dialog-form").dispatch("submit");
  await confirmation;
  assert.equal(deleted, true);
  assert.equal(h.node("job-list").children.length, 0);
});

await check("a late library refresh preserves a newly opened chart and its unsaved corrections", async () => {
  const h = harness();
  const reply = deferred();
  useLibraryNetwork(h, async (path) => {
    if (path.startsWith("/api/library?")) return reply.promise;
    if (path === "/api/projects") return { items: [] };
    if (path === "/api/me") return libraryAccount();
    assert.equal(path, "/api/jobs/reviewing");
    return makeJob("reviewing");
  });
  h.test.state.jobs = [makeJob("background", "queued")];
  h.test.showLibrary();
  await h.test.openJob("reviewing");
  await h.editTitle("Keep the current review");
  reply.resolve({ items: [makeJob("background", "review"), makeJob("reviewing")], next_cursor: null });
  await flushHandlers();
  assert.equal(h.node("library-view").hidden, true);
  assert.equal(h.node("job-view").hidden, false);
  assert.equal(h.test.state.currentJob.id, "reviewing");
  assert.equal(h.node("chart-title-input").value, "Keep the current review");
  assert.equal(h.test.state.editorDirty, true);
  assert.equal([...h.timerDelays.values()].includes(10000), false);
});

await check("logout discards pending library, project, and account replies without restarting polling", async () => {
  const h = harness();
  const reply = deferred();
  useLibraryNetwork(h, async (path) => {
    await reply.promise;
    if (path.startsWith("/api/library?")) return { items: [makeJob("private", "queued")], next_cursor: null };
    if (path === "/api/projects") return { items: [{ id: "private-project", name: "Private project", chart_count: 1 }] };
    assert.equal(path, "/api/me");
    return libraryAccount();
  });
  h.test.state.jobs = [makeJob("private", "queued")];
  h.test.showLibrary();
  h.context.localStorage.setItem("unrender.auth-state.v2", JSON.stringify({
    version: 2, revision: 2, id: "signed-out", phase: "signed-out", principalMarker: null,
  }));
  h.test.syncAuthRecordFromStorage({ wipe: true });
  reply.resolve();
  await flushHandlers();
  assert.equal(h.test.state.account, null);
  assert.equal(h.test.state.jobs.length, 0);
  assert.equal(h.test.library.projects.length, 0);
  assert.equal(h.node("workspace-view").hidden, true);
  assert.equal(h.node("job-list").children.length, 0);
  assert.equal(h.test.state.pollTimer, null);
  assert.equal([...h.timerDelays.values()].includes(10000), false);
});

await check("returning before a pending library refresh completes resumes one polling loop", async () => {
  const h = harness();
  const first = deferred();
  let lists = 0;
  let job = makeJob("background", "queued");
  useLibraryNetwork(h, async (path) => {
    if (path.startsWith("/api/library?")) {
      lists += 1;
      return lists === 1 ? first.promise : { items: [job], next_cursor: null };
    }
    if (path === "/api/projects") return { items: [] };
    if (path === "/api/me") return libraryAccount();
    assert.equal(path, "/api/jobs/reviewing");
    return makeJob("reviewing");
  });
  h.test.state.jobs = [job];
  h.test.showLibrary();
  await h.test.openJob("reviewing");
  await h.node("back-to-library").click();
  assert.equal(lists, 1, "Returning should reuse the in-flight library request");
  first.resolve({ items: [job], next_cursor: null });
  await flushHandlers();
  job = makeJob("background", "review");
  await tickLibrary(h);
  assert.equal(lists, 2);
  assert.equal(h.node("count-review").textContent, "1");
  assert.equal([...h.timerDelays.values()].includes(10000), false);
});

await check("a hidden library pauses requests and refreshes completed charts when focus returns", async () => {
  const h = harness();
  let job = makeJob("background", "queued");
  let requests = 0;
  useLibraryNetwork(h, async (path) => {
    requests += 1;
    if (path.startsWith("/api/library?")) return { items: [job], next_cursor: null };
    if (path === "/api/projects") return { items: [] };
    assert.equal(path, "/api/me");
    return libraryAccount();
  });
  h.test.state.jobs = [job];
  h.test.showLibrary();
  await flushHandlers();
  h.context.document.visibilityState = "hidden";
  const before = requests;
  job = makeJob("background", "review");
  await tickLibrary(h);
  assert.equal(requests, before);
  h.context.document.visibilityState = "visible";
  h.test.handleAuthLifecycleBoundary();
  await flushHandlers();
  assert.ok(requests > before);
  assert.equal(h.node("count-review").textContent, "1");
  assert.equal([...h.timerDelays.values()].includes(10000), false);
});

await check("a stalled account refresh times out and permits later chart completion updates", async () => {
  const h = harness();
  let job = makeJob("background", "queued");
  let accounts = 0;
  useLibraryNetwork(h, async (path, options) => {
    if (path.startsWith("/api/library?")) return { items: [job], next_cursor: null };
    if (path === "/api/projects") return { items: [] };
    assert.equal(path, "/api/me");
    accounts += 1;
    if (accounts > 1) return libraryAccount();
    return new Promise((_, reject) => {
      options.signal.addEventListener("abort", () => reject(Object.assign(new Error("Aborted"), { name: "AbortError" })), { once: true });
    });
  });
  h.test.state.jobs = [job];
  h.test.showLibrary();
  await flushHandlers();
  const deadlines = [...h.timerDelays].filter(([, delay]) => delay === 30000);
  assert.equal(deadlines.length, 1, "The unfinished account request needs a deadline after the lists finish");
  h.timers.get(deadlines[0][0])();
  await flushHandlers();
  assert.match(h.node("toast").textContent, /timed out/);
  job = makeJob("background", "review");
  await tickLibrary(h);
  assert.equal(accounts, 2);
  assert.equal(h.node("count-review").textContent, "1");
  assert.equal([...h.timerDelays.values()].includes(10000), false);
});

await check("library requests bounded server pages and retains total counts", async () => {
  const h = harness();
  const requests = [];
  h.replace("loadJobs", h.test.loadJobs);
  h.replace("api", async (path) => {
    requests.push(path);
    const query = new URL(`https://example.test${path}`).searchParams;
    const page = Number(query.get("page"));
    return { items: Array.from({length: page === 2 ? 3 : 24}, (_, i) => makeJob(`chart-${page * 24 + i}`)),
      page, total: 51, counts: { all: 51, review: 51 } };
  });
  h.node("library-view").hidden = false;
  h.replace("renderJobList", h.test.renderJobList);
  await h.test.loadJobs();
  assert.equal(requests.length, 1);
  assert.equal(h.node("job-list").children.length, 24);
  assert.equal(h.node("library-page-note").textContent, "Page 1 of 3");
  await h.node("library-next").click();
  await flushHandlers();
  assert.equal(h.node("library-page-note").textContent, "Page 2 of 3");
  await h.node("library-next").click();
  await flushHandlers();
  assert.equal(h.node("job-list").children.length, 3);
  assert.equal(h.node("library-next").disabled, true);
  await h.node("list-view-button").click();
  assert.equal(h.node("job-list").classList.contains("is-list"), true);
});

await check("the signed-in logo returns to the dashboard and protects dirty corrections", async () => {
  const h = harness();
  h.test.showWorkspace();
  h.select(makeJob());
  await h.editTitle("Keep these changes");
  h.window.confirm = () => false;
  let prevented = false;
  await h.node("home-button").dispatch("click", { preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(h.node("home-button").href, "/app");
  assert.equal(h.test.state.currentJob.id, "chart-a");
  assert.equal(h.node("chart-title-input").value, "Keep these changes");
  h.window.confirm = () => true;
  await h.node("home-button").click();
  assert.equal(h.window.location.pathname, "/app");
  assert.equal(h.node("library-view").hidden, false);
  assert.equal(h.test.state.currentJob, null);
  assert.equal(h.test.state.editorDirty, false);
});

for (const status of ["review", "failed", "cancelled"]) {
  await check(`zero credits cannot reprocess a ${status} chart`, async () => {
    const h = harness();
    h.test.state.account.credits = 0;
    h.select(makeJob("chart-a", status));
    let requests = 0;
    h.replace("api", async () => { requests += 1; });
    const retry = h.node("job-actions").querySelectorAll("button").find((button) => /Reprocess|Try again/.test(button.textContent));
    assert.ok(retry);
    assert.equal(retry.disabled, true);
    await retry.dispatch("click");
    assert.equal(requests, 0);
    assert.equal(h.test.state.currentJob.status, status);
  });
}

await check("the review divider supports keyboard resizing with accessible bounds", async () => {
  const h = harness();
  const divider = h.node("review-divider");
  for (const [key, expected] of [["ArrowLeft", 50], ["Home", 30], ["ArrowLeft", 30], ["End", 70], ["ArrowRight", 70]]) {
    let prevented = false;
    await divider.dispatch("keydown", { key, preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(divider.getAttribute("aria-valuenow"), String(expected));
    assert.equal(h.node("review-layout").style["--source-share"], `${expected}%`);
  }
  await divider.dispatch("dblclick");
  assert.equal(divider.getAttribute("aria-valuenow"), "55");
});

await check("viewing and closing settings preserves a dirty editor without a discard prompt", async () => {
  const h = harness();
  h.select(makeJob());
  await h.editTitle("Unsaved source review");
  let prompts = 0;
  h.window.confirm = () => { prompts += 1; return true; };
  await h.node("settings-button").click();
  assert.equal(h.node("settings-dialog").open, true);
  await h.node("close-settings").click();
  assert.equal(h.node("settings-dialog").open, false);
  assert.equal(prompts, 0);
  assert.equal(h.node("chart-title-input").value, "Unsaved source review");
  assert.equal(h.test.state.editorDirty, true);
});

await check("Projects rechecks corrections entered during its pending request", async () => {
  const h = harness();
  h.select(makeJob());
  const reply = deferred();
  h.replace("loadProjects", h.test.loadProjects);
  h.replace("api", () => reply.promise);
  const pending = h.node("projects-button").click();
  await h.editTitle("Typed while projects loaded");
  h.window.confirm = () => false;
  reply.resolve({ items: [] });
  await pending;
  assert.equal(h.test.state.currentJob.id, "chart-a");
  assert.equal(h.node("chart-title-input").value, "Typed while projects loaded");
  assert.equal(h.test.state.editorDirty, true);
});

for (const kind of ["projects", "jobs"]) {
  await check(`older ${kind} replies cannot overwrite a newer list`, async () => {
    const h = harness();
    const older = deferred();
    const newer = deferred();
    let calls = 0;
    h.replace("api", () => ++calls === 1 ? older.promise : newer.promise);
    const load = kind === "projects" ? h.test.loadProjects : h.test.loadJobs;
    const first = load();
    const second = load();
    newer.resolve({ items: kind === "projects" ? [{ id: "new", name: "Current project", chart_count: 0 }] : [makeJob("new")], next_cursor: null });
    await second;
    older.resolve({ items: kind === "projects" ? [{ id: "old", name: "Stale project", chart_count: 0 }] : [makeJob("old")], next_cursor: null });
    await first;
    const items = kind === "projects" ? h.test.library.projects : h.test.state.jobs;
    assert.deepEqual(Array.from(items, (item) => item.id), ["new"]);
  });
}

await check("creating a project closes successfully when the subsequent refresh fails", async () => {
  const h = harness();
  let creations = 0;
  h.replace("api", async (path, options) => {
    assert.equal(path, "/api/projects");
    assert.equal(options.method, "POST");
    creations += 1;
    return { id: "created", name: "Report", chart_count: 0 };
  });
  h.replace("loadProjects", async () => { throw new Error("Refresh unavailable"); });
  const confirmation = h.test.editProject();
  libraryField(h, "project_name").value = " Report ";
  await h.node("library-dialog-form").dispatch("submit");
  await confirmation;
  assert.equal(h.node("library-dialog").open, false);
  assert.match(h.node("toast").textContent, /saved.*refresh/i);
  assert.equal(h.test.library.projects[0].id, "created");
  await h.node("library-dialog-form").dispatch("submit");
  assert.equal(creations, 1, "A refresh failure must not leave the successful POST repeatable");
});

await check("deleting a project without changing its default keeps the charts", async () => {
  const h = harness();
  const project = { id: "project-a", name: "Report", chart_count: 1 };
  const job = { ...makeJob(), project_id: project.id };
  h.test.library.projects = [project];
  h.test.state.jobs = [job];
  let deletions = 0;
  h.replace("api", async (path, options = {}) => {
    if (!options.method) return project;
    assert.equal(options.method, "DELETE");
    assert.equal(path, "/api/projects/project-a?mode=keep_charts&expected_chart_count=1");
    deletions += 1;
    return { status: "deleted", charts_kept: 1, charts_deleted: 0 };
  });
  const confirmation = h.test.deleteProject(project);
  await flushHandlers();
  assert.equal(libraryField(h, "mode").value, "keep_charts");
  await h.node("library-dialog-form").dispatch("submit");
  await confirmation;
  assert.equal(deletions, 1);
  assert.equal(h.node("library-dialog").open, false);
  assert.equal(h.test.library.projects.length, 0);
  assert.equal(h.test.state.jobs.length, 1);
  assert.equal(h.test.state.jobs[0].id, job.id);
  assert.equal(h.test.state.jobs[0].project_id, null);
});

for (const mode of ["keep_charts", "delete_charts"]) {
  await check(`deleting a project with ${mode} stays completed after a failed refresh`, async () => {
    const h = harness();
    const project = { id: "project-a", name: "Report", chart_count: 1 };
    h.test.library.projects = [project];
    h.test.state.jobs = [{ ...makeJob(), project_id: project.id }, { ...makeJob("outside"), project_id: null }];
    let deletes = 0;
    h.replace("api", async (path, options = {}) => {
      if (!options.method) return project;
      assert.equal(options.method, "DELETE");
      assert.match(path, new RegExp(`mode=${mode}&expected_chart_count=1`));
      deletes += 1;
      return { status: "deleted" };
    });
    h.replace("loadProjects", async () => { throw new Error("Refresh unavailable"); });
    const confirmation = h.test.deleteProject(project);
    await flushHandlers();
    libraryField(h, "mode").value = mode;
    await h.node("library-dialog-form").dispatch("submit");
    await confirmation;
    assert.equal(h.node("library-dialog").open, false);
    assert.equal(h.test.library.projects.length, 0);
    assert.equal(h.test.state.jobs.length, mode === "keep_charts" ? 2 : 1);
    assert.ok(h.test.state.jobs.every((job) => job.project_id !== project.id));
    assert.match(h.node("toast").textContent, /saved.*refresh/i);
    await h.node("library-dialog-form").dispatch("submit");
    assert.equal(deletes, 1);
  });
}

await check("deleting a chart remains completed after the following list refresh fails", async () => {
  const h = harness();
  const removed = makeJob();
  const kept = makeJob("kept");
  h.select(removed);
  h.test.state.jobs = [removed, kept];
  let deletions = 0;
  h.replace("api", async (_path, options) => {
    assert.equal(options.method, "DELETE");
    deletions += 1;
    return { status: "deleted" };
  });
  h.replace("loadJobs", async () => { throw new Error("List refresh unavailable"); });
  const confirmation = h.test.deleteLibraryChart(removed);
  await h.node("library-dialog-form").dispatch("submit");
  await confirmation;
  assert.equal(h.node("library-dialog").open, false);
  assert.equal(h.test.state.currentJob, null);
  assert.deepEqual(Array.from(h.test.state.jobs, (job) => job.id), ["kept"]);
  assert.equal(h.node("library-view").hidden, false);
  assert.match(h.node("toast").textContent, /saved.*refresh/i);
  await h.node("library-dialog-form").dispatch("submit");
  assert.equal(deletions, 1);
});

for (const operation of ["rename", "move"]) {
  await check(`${operation} applies returned metadata without rerendering unsaved corrections`, async () => {
    const h = harness();
    const job = { ...makeJob(), project_id: "old", display_name: "Original name" };
    h.select(job);
    h.test.state.jobs = [job];
    h.test.library.projects = [{ id: "old", name: "Old" }, { id: "new", name: "New" }];
    await h.editTitle("Unsaved extracted title");
    h.window.confirm = () => assert.fail("Metadata edits must preserve corrections without a discard prompt");
    const changed = { ...job, display_name: operation === "rename" ? "New name" : job.display_name, project_id: operation === "move" ? "new" : "old" };
    h.replace("api", async (path, options) => {
      assert.equal(path, "/api/jobs/chart-a");
      assert.equal(options.method, "PATCH");
      return changed;
    });
    const confirmation = operation === "rename" ? h.test.renameChart(job) : h.test.moveChart(job);
    await flushHandlers();
    libraryField(h, operation === "rename" ? "name" : "project").value = operation === "rename" ? "New name" : "new";
    await h.node("library-dialog-form").dispatch("submit");
    await confirmation;
    assert.equal(h.test.state.currentJob.project_id, changed.project_id);
    assert.equal(h.test.state.currentJob.display_name, changed.display_name);
    assert.equal(h.node("review-filename").textContent, changed.display_name);
    assert.equal(h.node("chart-title-input").value, "Unsaved extracted title");
    assert.equal(h.test.state.editorDirty, true);
    if (operation === "move") {
      const reopened = h.test.moveChart(h.test.state.currentJob);
      await flushHandlers();
      assert.equal(libraryField(h, "project").value, "new");
      await h.node("library-dialog-close").click();
      await reopened;
    }
  });
}

for (const operation of ["move", "delete project"]) {
  await check(`a late ${operation} preflight cannot open a dialog after navigation`, async () => {
    const h = harness();
    const job = makeJob();
    h.select(job);
    const reply = deferred();
    if (operation === "move") h.replace("loadProjects", h.test.loadProjects);
    h.replace("api", () => reply.promise);
    const pending = operation === "move" ? h.test.moveChart(job) : h.test.deleteProject({ id: "project-a" });
    h.test.showLibrary();
    reply.resolve(operation === "move" ? { items: [] } : { id: "project-a", name: "Report", chart_count: 1 });
    await pending;
    assert.equal(h.node("library-dialog").open, false);
    assert.equal(h.node("library-view").hidden, false);
  });
}

for (const failure of ["connection timeout", "body timeout", "network failure"]) {
  await check(`${failure} permits modal dismissal but blocks an uncertain create retry`, async () => {
    const h = harness();
    const started = deferred();
    let requests = 0;
    h.context.fetch = async (_path, options) => {
      requests += 1;
      const blocked = () => new Promise((_, reject) => {
        options.signal.addEventListener("abort", () => reject(Object.assign(new Error("Aborted"), { name: "AbortError" })), { once: true });
        started.resolve();
      });
      if (failure === "network failure") { started.resolve(); throw new TypeError("Network unavailable"); }
      if (failure === "connection timeout") return blocked();
      return { ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), json: blocked };
    };
    const confirmation = h.test.editProject();
    libraryField(h, "project_name").value = "Report";
    const submit = h.node("library-dialog-form").dispatch("submit");
    await reached(started);
    if (failure !== "network failure") {
      const deadlines = [...h.timerDelays].filter(([, delay]) => delay === 30000);
      assert.equal(deadlines.length, 1, "The whole request, including response body, needs a live deadline");
      h.timers.get(deadlines[0][0])();
    }
    await submit;
    assert.equal(h.node("library-dialog").open, true);
    assert.equal(h.node("library-dialog-close").disabled, false);
    assert.equal(h.node("library-dialog-submit").disabled, true);
    assert.match(h.node("library-dialog-error").textContent, /could not confirm.*refresh/i);
    await h.node("library-dialog-form").dispatch("submit");
    assert.equal(requests, 1, "An uncertain mutation must not be blindly repeated");
    await h.node("library-dialog-close").click();
    await confirmation;
    assert.equal(h.node("library-dialog").open, false);
    assert.equal([...h.timerDelays.values()].includes(30000), false);
  });
}

await check("extraction warnings persist after approval and cannot inject markup", async () => {
  const h = harness();
  const job = makeJob("chart-a", "approved");
  job.extraction_receipt = {
    model_version: "<img src=x onerror=alert(1)>",
    diagnostics: { parse_status: "syntax_repaired", finish_reason: "eos", output_tokens: 100, max_output_tokens: 4096 },
  };
  job.extraction_warnings = ["Model output needed formatting repair."];
  h.select(job);
  assert.equal(h.node("extraction-notice").hidden, false);
  assert.match(h.node("extraction-notice").textContent, /formatting repair/);
  assert.equal(h.node("review-notice").hidden, true);
  const details = h.node("extraction-evidence").children;
  assert(details.some((node) => node.textContent === "<img src=x onerror=alert(1)>"));
  assert(details.every((node) => ["dt", "dd"].includes(node.tag)));
  h.test.showLibrary();
  assert.equal(h.node("extraction-notice").hidden, true);
  assert.equal(h.node("extraction-details").hidden, true);
  assert.equal(h.node("extraction-evidence").children.length, 0);
  assert.equal(h.node("extraction-notice").textContent, "");
});

await check("both axis units remain editable and visible without changing values", async () => {
  const h = harness();
  const job = makeJob();
  job.result.x_axis.unit = "years";
  h.select(job);
  assert.equal(h.node("x-unit-input").value, "years");
  assert(h.node("result-table").querySelectorAll("th").some((node) => node.textContent === "Value (USD)"));
  h.node("y-unit-input").value = "USD millions";
  await h.node("result-form").dispatch("input", { target: h.node("y-unit-input") });
  assert(h.node("result-table").querySelectorAll("th").some((node) => node.textContent === "Value (USD millions)"));
  const result = h.test.buildEditedResult();
  assert.equal(result.x_axis.unit, "years");
  assert.equal(result.y_axis.unit, "USD millions");
  assert.equal(result.series[0].points[0].y, 12);
});


await check("undo to the saved approved result restores downloads without saving and keeps redo", async () => {
  const h = harness();
  h.select(makeJob("chart-a", "approved"));
  h.test.checkpointEditor();
  await h.editTitle("Temporary correction");
  h.test.travelEditor("undo");
  assert.equal(h.test.state.editorDirty, false);
  assert.equal(h.node("editor-change-note").textContent, "");
  assert.equal(h.node("job-title").textContent, "Approved data");
  assert.equal(h.node("edit-state").textContent, "Approved");
  assert.equal(h.node("review-notice").hidden, true);
  assert.equal(h.node("job-actions").children[0].textContent, "Download workbook");
  assert.match(h.node("job-meta").textContent, /Approved by you/);
  assert.equal(h.node("workflow-steps").querySelector('[data-step="export"]').getAttribute("aria-current"), "step");
  assert.equal(h.node("redo-edit").disabled, false);
  let prompts = 0;
  h.window.confirm = () => { prompts += 1; return false; };
  const event = { preventDefault() { prompts += 1; } };
  h.windowListeners.get("beforeunload")(event);
  assert.equal(prompts, 0);
  h.test.travelEditor("redo");
  assert.equal(h.test.state.editorDirty, true);
  assert.equal(h.node("chart-title-input").value, "Temporary correction");
  assert.equal(h.node("job-actions").children[0].textContent, "Save & approve");
  h.windowListeners.get("beforeunload")(event);
  assert.equal(prompts, 1);
});

await check("partial undo keeps other corrections dirty and full undo ignores the viewed table page", async () => {
  const h = harness();
  const job = makeJob();
  job.result.series[0].points = Array.from({ length: 45 }, (_, index) => ({ x: `Item ${index}`, y: index }));
  h.select(job);
  h.test.state.editorPage = 1;
  h.test.renderResultTable();
  h.test.checkpointEditor();
  await h.editTitle("Changed title");
  h.test.checkpointEditor();
  const value = h.node("result-table").querySelector('[data-kind="value"][data-row="44"]');
  value.value = "500";
  await h.node("result-form").dispatch("input", { target: value });
  h.test.travelEditor("undo");
  assert.equal(h.test.state.editorDirty, true);
  assert.equal(h.node("chart-title-input").value, "Changed title");
  assert.equal(h.test.state.editorRows[44].y, "44");
  h.test.travelEditor("undo");
  assert.equal(h.test.state.editorDirty, false);
  assert.equal(h.test.state.editorPage, 1);
  assert.equal(h.node("edit-state").textContent, "Not approved");
  assert.equal(h.node("review-notice").hidden, false);
  assert.match(h.node("job-meta").textContent, /Ready for your review/);
  h.test.travelEditor("redo");
  assert.equal(h.test.state.editorDirty, true);
});

await check("undo preserves unfinished rows and focusing preserves redo", async () => {
  const h = harness();
  h.select(makeJob());
  h.test.state.editorRows.push({seriesIndex: 0, x: "Draft", xType: "string", y: ""});
  h.test.renderResultTable();
  h.test.checkpointEditor();
  h.node("chart-title-input").value = "Changed";
  h.test.travelEditor("undo");
  assert.equal(h.test.state.editorRows.at(-1).x, "Draft");
  assert.equal(h.test.state.editorRows.at(-1).y, "");
  assert.equal(h.test.state.editorDirty, true);
  await h.node("result-form").dispatch("focusin", {target: {matches: () => true}});
  assert.equal(h.node("redo-edit").disabled, false);
  h.test.travelEditor("redo");
  assert.equal(h.node("chart-title-input").value, "Changed");
});

await check("undo clears validation only when returning to the saved data and preserves invalid redo", async () => {
  const h = harness();
  h.select(makeJob());
  h.test.checkpointEditor();
  const value = h.node("result-table").querySelector('[data-kind="value"][data-row="0"]');
  value.value = "";
  await h.node("result-form").dispatch("input", { target: value });
  assert.equal(await h.test.saveCorrections(null), false);
  assert.equal(h.test.state.editorValidationError, true);
  h.test.travelEditor("undo");
  assert.equal(h.test.state.editorDirty, false);
  assert.equal(h.test.state.editorValidationError, false);
  assert.equal(h.node("editor-change-note").textContent, "");
  h.test.travelEditor("redo");
  assert.equal(h.test.state.editorDirty, true);
  assert.equal(h.test.state.editorRows[0].y, "");
  assert.equal(await h.test.saveCorrections(null), false);
});

await check("a successful save establishes a new undo baseline and changing charts clears history", async () => {
  const h = harness();
  h.select(makeJob());
  await h.editTitle("New saved title");
  h.replace("api", async (_path, options) => ({ ...makeJob(), result: options.body.result }));
  assert.equal(await h.test.saveCorrections(null), true);
  h.test.checkpointEditor();
  await h.editTitle("Another correction");
  h.test.travelEditor("undo");
  assert.equal(h.test.state.editorDirty, false);
  assert.equal(h.node("chart-title-input").value, "New saved title");
  assert.equal(h.node("redo-edit").disabled, false);
  h.select(makeJob("chart-b"));
  assert.equal(h.node("redo-edit").disabled, true);
  h.test.checkpointEditor();
  await h.editTitle("New saved title");
  h.test.travelEditor("undo");
  assert.equal(h.test.state.editorDirty, false);
  assert.equal(h.node("chart-title-input").value, "Saved chart-b");
});

await check("paste normalizes accepted numeric formats without dropping values", async () => {
  const h = harness();
  h.select(makeJob());
  h.node("bulk-values").value = "Hex\t0x10\nEmpty\t";
  h.test.pasteEditorRows();
  assert.equal(h.test.state.editorRows[0].y, "16");
  assert.equal(h.test.state.editorRows[1].y, "");
});

await check("incomplete corrections cannot be saved or approved and zero repairs the row", async () => {
  const h = harness();
  h.select(makeJob());
  const value = h.node("result-table").querySelector('[data-kind="value"][data-row="0"]');
  value.value = "";
  await h.node("result-form").dispatch("input", { target: value });
  const requests = [];
  h.replace("api", async (path, options) => {
    requests.push({ path, options });
    return { ...makeJob(), result: options.body.result };
  });
  assert.equal(await h.test.saveCorrections(null, { approve: true }), false);
  assert.equal(requests.length, 0);
  assert.equal(h.test.state.editorRows.length, 2);
  assert.equal(h.test.state.editorRows[0].y, "");
  assert.equal(h.test.state.editorDirty, true);
  assert.equal(h.node("result-form").inert, false);
  const invalid = h.node("result-table").querySelector('[data-kind="value"][data-row="0"]');
  assert.equal(invalid.focused, true);
  assert.equal(invalid.getAttribute("aria-invalid"), "true");
  assert.equal(invalid.getAttribute("aria-describedby"), "editor-change-note");
  assert.match(h.node("editor-change-note").textContent, /Row 1:.*numeric value/);
  invalid.value = "0";
  await h.node("result-form").dispatch("input", { target: invalid });
  assert.equal(invalid.getAttribute("aria-invalid"), null);
  assert.equal(h.node("editor-change-note").textContent, "Unsaved changes");
  assert.equal(await h.test.saveCorrections(null), true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].options.body.result.series[0].points.length, 2);
  assert.equal(requests[0].options.body.result.series[0].points[0].y, 0);
  assert.equal(h.node("editor-change-note").textContent, "");
});

for (const [kind, value] of [["x", "   "], ["value", "NaN"], ["value", "1e309"], ["value", "   "]]) {
  await check(`invalid ${kind} ${JSON.stringify(value)} on an unmounted page is retained and located`, async () => {
    const h = harness();
    const job = makeJob();
    job.result.series[0].points = Array.from({ length: 45 }, (_, i) => ({ x: `Item ${i}`, y: i }));
    h.select(job);
    const row = h.test.state.editorRows[44];
    row[kind === "value" ? "y" : "x"] = value;
    h.test.markEditorDirty();
    const before = JSON.stringify(h.test.state.editorRows);
    let requests = 0;
    h.replace("api", async () => { requests += 1; });
    assert.equal(await h.test.saveCorrections(null), false);
    assert.equal(requests, 0);
    assert.equal(JSON.stringify(h.test.state.editorRows), before);
    assert.equal(h.test.state.editorPage, 1);
    assert.match(h.node("editor-change-note").textContent, /Row 45:/);
    assert.equal(h.node("result-table").querySelector(`[data-kind="${kind}"][data-row="44"]`).focused, true);
  });
}

for (const [value, expectedIndex] of [["", null], ["0", -1], ["3", 2], ["1.5", 0.5]]) {
  await check(`invalid series ${JSON.stringify(value)} survives pagination and cannot be dropped by reverse`, async () => {
    const h = harness();
    const job = makeJob();
    job.result.series[0].points = Array.from({ length: 41 }, (_, i) => ({ x: `Item ${i}`, y: i }));
    job.result.series.push({ name: "Other", points: [{ x: "Other", y: -2 }] });
    h.select(job);
    const series = h.node("result-table").querySelector('[data-kind="series"][data-row="0"]');
    series.value = value;
    await h.node("result-form").dispatch("input", { target: series });
    await h.node("editor-next-page").click();
    assert.equal(h.test.state.editorRows[0].seriesIndex, expectedIndex);
    const before = JSON.stringify(h.test.state.editorRows);
    await h.node("reverse-rows").click();
    assert.equal(JSON.stringify(h.test.state.editorRows), before);
    assert.equal(h.test.state.editorPage, 0);
    const invalid = h.node("result-table").querySelector('[data-kind="series"][data-row="0"]');
    assert.equal(invalid.value, value);
    assert.equal(invalid.focused, true);
    assert.match(h.node("editor-change-note").textContent, /Row 1:.*series number/);
    let requests = 0;
    h.replace("api", async () => { requests += 1; });
    assert.equal(await h.test.saveCorrections(null, { approve: true }), false);
    assert.equal(requests, 0);
    assert.equal(JSON.stringify(h.test.state.editorRows), before);
  });
}

await check("pasted missing values remain editable until completed or explicitly removed", async () => {
  const h = harness();
  h.select(makeJob());
  h.node("bulk-values").value = "Present\t-2.5\nMissing\t";
  h.test.pasteEditorRows();
  assert.equal(await h.test.saveCorrections(null), false);
  assert.equal(h.test.state.editorRows.length, 2);
  assert.match(h.node("editor-change-note").textContent, /Row 2:/);
  const remove = h.node("result-table").querySelectorAll("button")[1];
  await remove.click();
  assert.equal(h.test.state.editorValidationError, false);
  const result = h.test.buildEditedResult();
  assert.equal(result.series[0].points.length, 1);
  assert.equal(result.series[0].points[0].y, -2.5);
});

await check("numeric coordinates retain zero, negative and scientific values through a metadata correction", async () => {
  const h = harness();
  const job = makeJob();
  job.result.series[0].points = [0, -2e-7, 2e21].map((x) => ({ x, y: -3.5 }));
  h.select(job);
  await h.editTitle("Corrected metadata");
  const result = h.test.buildEditedResult();
  assert.deepEqual(Array.from(result.series[0].points, (point) => point.x), [0, -2e-7, 2e21]);
  const x = h.node("result-table").querySelector('[data-kind="x"][data-row="0"]');
  x.value = "Label instead of number";
  assert.equal(h.test.buildEditedResult().series[0].points[0].x, "Label instead of number");
  x.value = "+1.25E-3";
  assert.equal(h.test.buildEditedResult().series[0].points[0].x, 0.00125);
  x.value = "1e309";
  assert.equal(await h.test.saveCorrections(null), false);
  assert.match(h.node("editor-change-note").textContent, /Row 1:.*finite x value/);
  assert.equal(h.node("result-table").querySelector('[data-kind="x"][data-row="0"]').focused, true);
});

await check("numeric-looking category labels retain their string type", async () => {
  const h = harness();
  const job = makeJob();
  job.result.series[0].points[0].x = "1e-7";
  h.select(job);
  assert.equal(h.test.buildEditedResult().series[0].points[0].x, "1e-7");
});

await check("an empty table cannot save and clearing the chart removes validation state", async () => {
  const h = harness();
  h.select(makeJob());
  h.test.state.editorRows = [];
  h.test.renderResultTable();
  h.test.markEditorDirty();
  assert.equal(await h.test.saveCorrections(null), false);
  assert.match(h.node("editor-change-note").textContent, /at least one row/);
  assert.equal(h.node("add-row-button").focused, true);
  h.test.resetPrivateState();
  assert.equal(h.test.state.editorValidationError, false);
  assert.equal(h.node("editor-change-note").textContent, "");
});

await check("source retry survives same-job polling and stops on account change", async () => {
  const h = harness();
  const job = makeJob("pending", "running");
  h.select(job);
  const img = h.node("job-source-image");
  img.onerror();
  const retry = h.timers.get(h.test.state.sourceRetryTimer);
  h.test.beginViewSelection();
  img.removeAttribute("src");
  retry();
  assert.equal(img.getAttribute("src"), "/api/jobs/pending/source");
  img.onerror();
  const obsolete = h.timers.get(h.test.state.sourceRetryTimer);
  h.test.state.authEpoch += 1;
  img.removeAttribute("src");
  obsolete();
  assert.equal(img.getAttribute("src"), null);
});

await check("search input schedules the server page loader", async () => {
  const h = harness();
  let loads = 0;
  h.replace("loadJobs", async () => { loads += 1; });
  h.node("chart-search").value = "budget";
  await h.node("chart-search").dispatch("input");
  h.timers.get(h.test.library.searchTimer)();
  assert.equal(loads, 1);
  assert.equal(h.test.library.search, "budget");
});


await check("delayed comparison cannot reopen a reset or newer result", async () => {
  const h = harness();
  const old = makeJob();
  h.select(old);
  const pending = deferred();
  h.replace("api", () => pending.promise);
  const comparison = h.test.compareVersion({ version: 1 });
  h.test.state.currentJob = { ...old, result_version: 3 };
  h.test.resetReviewTools();
  pending.resolve({result: old.result});
  await comparison;
  assert.equal(h.node("version-comparison").hidden, true);
});

console.log(`Browser workflow regressions passed (${passed} scenarios)`);

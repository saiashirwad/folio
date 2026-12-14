import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { defaultModels } from "../src/client/state/session.ts";
import { createStore } from "../src/client/state/store.ts";
import { control } from "../src/client/web/helpers.ts";
import { bindKeys } from "../src/client/web/keys.ts";
import { bindRouter } from "../src/client/web/router.ts";
import { insert, type Tree } from "../src/domain/tree.ts";

class Field extends EventTarget {
  value = "Typed";
  closest() {
    return null;
  }
  blur() {
    page.activeElement = null;
  }
}
const page = {
  activeElement: null as Field | null,
  getElementById: () => null,
  getSelection: () => null,
};
const browser = new EventTarget();
const address = { pathname: "/b/root" };
Object.assign(globalThis, {
  window: browser,
  document: page,
  location: address,
  Element: Field,
  HTMLTextAreaElement: Field,
});

function setup() {
  const tree: Tree = { blocks: {}, roots: [] };
  insert(tree, "root", "Topic", undefined, "root");
  insert(tree, "root", "Other", undefined, "other");
  return createStore(
    "/project",
    {
      tree,
      focus: "root",
      active: "root",
      provider: "codex",
      models: defaultModels,
    },
    {
      stop: () => Effect.void,
      confirm: () => true,
      alert() {},
      reveal() {},
      scrollTop: () => 0,
      scrollTo() {},
    }
  );
}

function navigate(id: string) {
  address.pathname = "/b/" + id;
  browser.dispatchEvent(new Event("popstate"));
}

test("Forward supersedes Back while an editor blur is settling", (t) => {
  const store = setup();
  const stop = bindRouter(store);
  t.after(stop);
  store.actions.edit("root");
  page.activeElement = new Field();
  navigate("other");
  assert.equal(page.activeElement, null);
  navigate("root");
  store.actions.edit("root", "Typed");
  assert.equal(store.view().focus, "root");
  assert.equal(store.view().blocks.root.text, "Typed");

  store.actions.edit("root");
  page.activeElement = new Field();
  navigate("other");
  store.actions.edit("root", "Later");
  assert.equal(store.view().focus, "other");

  store.actions.edit("other");
  page.activeElement = new Field();
  navigate("root");
  stop();
  store.actions.edit("other", "Done");
  assert.equal(store.view().focus, "other");
});

test("window events are inert and ArrowLeft cannot select a missing parent", (t) => {
  const store = setup();
  t.after(bindKeys(store));
  assert.equal(control(browser), null);
  assert.equal(control(null), null);
  browser.dispatchEvent(Object.assign(new Event("keydown"), { key: "e" }));
  assert.equal(store.view().editing, null);
  store.actions.activate("other");
  const event = Object.assign(new Event("keydown", { cancelable: true }), {
    key: "ArrowLeft",
  });
  Object.defineProperty(event, "target", { value: new Field() });
  browser.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
  assert.equal(store.view().active, "other");
});

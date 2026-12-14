import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import { render } from "pele";

import {
  diagramInstruction,
  formatPrompt,
  promptFor,
  visualInstruction,
} from "../src/domain/prompt.ts";
import { withTools } from "../src/server/tools.ts";

async function connect(url: string) {
  const headers = new Headers({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  });
  let id = 0;
  async function call(method: string, params: object = {}, notify = false) {
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        method,
        params,
        id: notify ? undefined : ++id,
      }),
    });
    const session = response.headers.get("mcp-session-id");
    if (session) headers.set("mcp-session-id", session);
    if (notify) return;
    assert.equal(response.status, 200);
    return (await response.json()).result;
  }
  await call("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  });
  await call("notifications/initialized", {}, true);
  return {
    list: () => call("tools/list"),
    use: (name: string, args: object) =>
      call("tools/call", { name, arguments: args }),
  };
}
test("MCP discovers read-only visuals and places validated results within just this answer", async () => {
  const urls = new Set<string>();
  const answers = await Promise.all(
    ["Left", "Right"].map((label) =>
      Effect.runPromise(
        withTools((url) =>
          Effect.promise(async () => {
            urls.add(url);
            const { list, use } = await connect(url);
            const { tools } = await list();
            assert.deepEqual(
              tools.map((t: { name: string }) => t.name).sort(),
              ["render_html", "render_mermaid", "show_image", "visual_style"]
            );
            for (const tool of tools) {
              assert.equal(tool.annotations.readOnlyHint, true);
              assert.equal(tool.annotations.openWorldHint, false);
              assert.ok(tool.description);
              if (tool.name !== "visual_style")
                assert.ok(tool.inputSchema.required.length);
            }
            assert.equal(
              (await use("render_mermaid", { diagram: "invalid" })).isError,
              true
            );
            assert.equal(
              (await use("show_image", { alt: "a", src: "file:///etc/hosts" }))
                .isError,
              true
            );
            const style = await use("visual_style", {});
            assert.equal(style.content[0].text, visualInstruction);
            const first = await use("render_html", {
              html: "<button>" + label + "</button>\n<!-- ``` -->",
            });
            assert.match(first.content[0].text, /\[\[folio-1\]\]/);
            await use("render_mermaid", { diagram: "graph LR; A-->B" });
            await use("show_image", {
              alt: "A chart",
              src: "https://example.org/x.png",
            });
            return { text: "Start\n\n[[folio-2]]\n\n[[folio-1]]\n\nEnd" };
          })
        )
      )
    )
  );
  assert.equal(urls.size, 2);
  for (const url of urls) await assert.rejects(fetch(url));
  for (const [i, { text }] of answers.entries()) {
    assert.match(text, /^Start\s+```mermaid[\s\S]*````html-live/);
    assert.ok(text.includes(i === 0 ? "<button>Left" : "<button>Right"));
    assert.match(text, /End\s+!\[A chart\]/);
    assert.doesNotMatch(text, /\[\[folio-/);
  }
});
test("the prompt describes only the current provider's command permissions", () => {
  const prompt = (provider: "go" | "codex", write: boolean) =>
    formatPrompt({ blocks: {}, roots: [] }, "hi", undefined, [], undefined, {
      provider,
      write,
    });
  for (const provider of ["go", "codex"] as const) {
    assert.match(
      prompt(provider, false),
      /Prefer Mermaid.*render_mermaid.*mermaid fence.*ASCII only when explicitly requested/
    );
    assert.doesNotMatch(prompt(provider, false), /--accent|foliothemechange/);
  }
  assert.match(prompt("go", false), /websearch.*No shell/);
  assert.match(prompt("codex", false), /web_search.*read-only sandbox/);
  assert.match(prompt("codex", true), /detached, writable worktree/);
});

test("each recommended Mermaid form renders with the installed Pele", () => {
  for (const [kind, example] of [
    [
      "flowchart LR",
      'A["a = 2"] --> M(("×"))\nB["b = 3"] --> M\nM --> D["d = 6"]',
    ],
    ["sequenceDiagram", "Client->>Server: Request"],
    ["stateDiagram-v2", "[*] --> Open"],
    ["erDiagram", "USER ||--o{ ORDER : places"],
    ["classDiagram", "Base <|-- Child"],
    ["mindmap", "  root\n    child"],
    ["timeline", "  2024 : Start"],
    ["gantt", "  Task :2026-01-01, 3d"],
    ["xychart-beta", "  line [1,2,3]"],
    ["sankey-beta", "\nInput,Output,42"],
  ]) {
    assert.ok(diagramInstruction.includes(kind));
    assert.match(render(kind + "\n" + example).svg, /^<svg/, kind);
  }
});

test("playground generation and revision receive theme guidance directly, explanations stay lean", () => {
  const q = { id: "q", kind: "root" as const, text: "Try this", children: [] };
  const tree = { roots: ["q"], blocks: { q } };
  assert.ok(
    promptFor(
      { ...tree, blocks: { q: { ...q, activity: "playground" } } },
      "q"
    ).includes(visualInstruction)
  );
  for (const mode of ["revise", "explain"] as const) {
    const prompt = formatPrompt(
      tree,
      "Try this",
      undefined,
      [],
      undefined,
      undefined,
      { mode, values: [] }
    );
    assert.equal(prompt.includes(visualInstruction), mode === "revise");
  }
});

import {
  Archive,
  ArchiveRestore,
  BookOpen,
  ChevronRight,
  Folder,
  Plus,
  Search,
  X,
} from "lucide-react";
import React, { useEffect, useRef, useMemo, useState } from "react";

import { parents } from "../../domain/tree.ts";
import type { ViewProps } from "../react.ts";
import deep from "./examples/deep.md?raw";
import offline from "./examples/offline.md?raw";
import queue from "./examples/queue.md?raw";
import service from "./examples/service.md?raw";
import { line } from "./helpers.ts";
import { Settings } from "./Settings.tsx";

const examples = [
  {
    title: "When will the queue drain?",
    followUpAt: "Five workers leave",
    markdown: queue,
  },
  {
    title: "Two devices, one paragraph",
    followUpAt: "After receiving",
    markdown: offline,
  },
  {
    title: "Should we split the service?",
    followUpAt: "A database-backed",
    markdown: service,
    thread: { at: "Suppose the worker crashes", pairs: deep },
  },
];

export function Sidebar({
  v,
  current,
  go,
  newTopic,
  close,
}: {
  v: ViewProps;
  current: string;
  go: (id: string) => void;
  newTopic: () => void;
  close: () => void;
}) {
  const { blocks, roots, actions } = v;
  const [query, search] = useState("");
  const [archive, setArchive] = useState(false);
  const library = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!query)
      library.current
        ?.querySelector("[aria-current]")
        ?.scrollIntoView({ block: "nearest" });
  }, [current, query]);
  const term = query.trim().toLowerCase();
  const busy = useMemo(() => {
    const byRoot = new Set<string>();
    const running = Object.values(blocks).filter((b) => b.state === "running");
    if (!running.length) return byRoot;
    const owners = parents({ blocks, roots });
    for (const b of running) {
      let id = b.id;
      while (owners.has(id)) id = owners.get(id)!;
      byRoot.add(id);
    }
    return byRoot;
  }, [blocks, roots]);
  const matching = roots.filter(
    (id) =>
      blocks[id].text.toLowerCase().includes(term) ||
      blocks[id].title?.toLowerCase().includes(term)
  );
  const archiveCount = roots.filter((k) => blocks[k].archived).length;
  const archived = matching.filter((id) => blocks[id].archived);
  const active = matching.filter((id) => !blocks[id].archived);
  const unopened = examples.filter(
    (ex) => !roots.some((k) => blocks[k].example === ex.title)
  );
  function list(ids: string[]) {
    return (
      <ul className="roots">
        {ids.map((id) => {
          const b = blocks[id];
          const label = line(b, 140);
          const action = b.archived ? "Restore" : "Archive";
          return (
            <li key={id}>
              <button
                title={label}
                className={current === id ? "current" : undefined}
                aria-current={current === id ? "page" : undefined}
                onClick={() => {
                  setArchive(!!b.archived);
                  go(id);
                  search("");
                }}
              >
                <i
                  aria-label={busy.has(id) ? "Working" : undefined}
                  className={busy.has(id) ? "running" : b.state}
                />
                <span>{label}</span>
              </button>
              <button
                className="archive-action"
                aria-label={action + " " + label}
                title={action}
                onClick={() => {
                  actions.archive(id);
                  if (b.archived && !term && archived.length === 1)
                    setArchive(false);
                }}
              >
                {b.archived ? <ArchiveRestore /> : <Archive />}
              </button>
            </li>
          );
        })}
      </ul>
    );
  }
  return (
    <nav className="side" aria-label="Folio sessions">
      <div className="brand">
        <span>Folio</span>
        <button
          aria-label="New topic"
          title="New topic"
          onClick={() => {
            search("");
            setArchive(false);
            newTopic();
          }}
        >
          <Plus />
        </button>
      </div>
      <label className="find">
        <Search />
        <input
          aria-label="Find a session"
          placeholder="Find a session"
          value={query}
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              search("");
              e.currentTarget.blur();
            }
          }}
        />
        {query && (
          <button title="Clear search" onClick={() => search("")}>
            <X />
          </button>
        )}
      </label>
      <div className="library" ref={library}>
        {(!archive || term) && (
          <>
            <h2>Active</h2>
            {list(active)}
            {!active.length && (
              <p>{term ? "No active matches" : "No active sessions"}</p>
            )}
          </>
        )}
        {(archive || term) && (
          <>
            <h2>Archive</h2>
            {list(archived)}
            {!archived.length && <p>No archived sessions</p>}
          </>
        )}
      </div>
      <button
        className="archive-toggle"
        aria-pressed={archive}
        onClick={() => {
          search("");
          setArchive(!archive);
          library.current?.scrollTo(0, 0);
        }}
      >
        <Archive />
        {archive ? "Back to active" : "Archive"}{" "}
        <small>{archive ? roots.length - archiveCount : archiveCount}</small>
        <ChevronRight />
      </button>
      {unopened.length > 0 && (
        <div className="samples">
          <h2>Examples</h2>
          {unopened.map((example) => (
            <button
              key={example.title}
              onClick={() => {
                search("");
                setArchive(false);
                actions.openExample(example);
                close();
              }}
            >
              <BookOpen />
              <span>{example.title}</span>
            </button>
          ))}
        </div>
      )}
      <details className="shortcuts">
        <summary>Keyboard shortcuts</summary>
        <dl className="keys">
          {[
            ["↵", "Sibling"],
            ["⇥", "Indent"],
            ["Space", "Fold"],
            ["A", "Ask"],
            ["E", "Edit"],
            ["⌘↵", "Zoom"],
          ].map(([key, label]) => (
            <React.Fragment key={key}>
              <dt>{key}</dt>
              <dd>{label}</dd>
            </React.Fragment>
          ))}
        </dl>
      </details>
      <Settings />
      <div className="project" title={v.project}>
        <Folder />
        <bdi>{v.project.split("/").filter(Boolean).at(-1) || v.project}</bdi>
      </div>
    </nav>
  );
}

import React, { useEffect } from "react";

import { useAtomValue, type ViewProps } from "../react.ts";
import {
  draftAtom,
  modelAtom,
  providerAtom,
  writeAtom,
} from "../state/atoms.ts";
import { line, useGrow } from "./helpers.ts";
import PromptPreview from "./PromptPreview.tsx";

export function Composer({ v }: { v: ViewProps }) {
  const c = v.composer!;
  const { actions } = v;
  const draft = useAtomValue(draftAtom);
  const provider = useAtomValue(providerAtom);
  const model = useAtomValue(modelAtom);
  const write = useAtomValue(writeAtom);
  const ref = useGrow(draft);
  useEffect(() => ref.current?.focus(), [c.mode, c.target, ref]);
  const revise = c.playground?.mode === "revise";
  const label = c.rewrite
    ? c.quote
      ? "Rewrite selection"
      : "Rewrite block"
    : c.playground
      ? revise
        ? "Revise playground"
        : "Ask about this state"
      : c.mode === "ask"
        ? "Ask about this branch"
        : c.mode === "new"
          ? "New topic"
          : `Combine ${v.selected.length} blocks`;
  return (
    <form
      className={"composer " + c.mode}
      onSubmit={(e) => {
        e.preventDefault();
        actions.submit();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        actions.cancel();
      }}
    >
      <span className="dot" data-kind="question">
        <i />
      </span>
      <div className="body">
        {(c.mode !== "ask" || c.playground || c.rewrite) && (
          <div className="label">{label}</div>
        )}
        {c.playground &&
          (c.playground.values.length ? (
            <div className="snapshot">
              <details>
                <summary>
                  Captured state · {c.playground.values.length} values
                </summary>
                <dl>
                  {c.playground.values.map(([key, value], i) => (
                    <div key={i}>
                      <dt>{key}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
              </details>
              <button type="button" onClick={() => actions.omitSnapshot()}>
                Remove state
              </button>
            </div>
          ) : (
            <small>Source only · no state attached</small>
          ))}
        {c.quote && <blockquote className="quote">{c.quote}</blockquote>}
        {c.mode === "combine" && (
          <ul className="picked">
            {v.selected.map((id) => (
              <li key={id}>{line(v.blocks[id], 90)}</li>
            ))}
          </ul>
        )}
        <textarea
          ref={ref}
          rows={1}
          value={draft}
          aria-label={label}
          placeholder={
            c.rewrite
              ? "What should change?"
              : revise
                ? "What should change in the new version?"
                : c.playground
                  ? "What would you like to understand?"
                  : c.mode === "ask"
                    ? "Ask a follow-up about this branch…"
                    : c.mode === "new"
                      ? "What do you want to explore?"
                      : "What should the agent make of these?"
          }
          onChange={(e) => actions.setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing)
              return;
            e.preventDefault();
            actions.submit();
          }}
        />
        <PromptPreview />
        <div className="opts">
          <div className="seg" role="radiogroup" aria-label="Agent">
            {(["codex", "go"] as const).map((p) => (
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={provider === p}
                onClick={() => actions.setProvider(p)}
              >
                {p}
              </button>
            ))}
          </div>
          <input
            className="model"
            value={model}
            aria-label="Model"
            placeholder="model"
            spellCheck={false}
            style={{ width: Math.max(7, model.length + 1) + "ch" }}
            onChange={(e) => actions.setModel(e.target.value)}
          />
          {!c.rewrite && (
            <label
              className="write"
              title={
                provider === "go"
                  ? "OpenCode Go is read-only"
                  : "Writes happen in an isolated worktree from HEAD"
              }
            >
              <input
                type="checkbox"
                disabled={provider === "go"}
                checked={write}
                onChange={(e) => actions.setWrite(e.target.checked)}
              />
              {write ? "new worktree" : "read-only"}
            </label>
          )}
          <span className="grow" />
          <button
            type="button"
            className="quiet"
            onClick={() => actions.cancel()}
          >
            Cancel <kbd>esc</kbd>
          </button>
          <button
            type="submit"
            disabled={
              !draft.trim() || (c.mode === "combine" && !v.selected.length)
            }
            className="send"
          >
            {c.rewrite
              ? "Rewrite"
              : revise
                ? "Revise"
                : c.mode === "combine"
                  ? "Combine"
                  : c.mode === "new"
                    ? "Create"
                    : "Ask"}
            <kbd>↵</kbd>
          </button>
        </div>
      </div>
    </form>
  );
}

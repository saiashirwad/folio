import { SlidersHorizontal } from "lucide-react";
import React, { useEffect, useState } from "react";

import { Ask, providers } from "../../domain/contract.ts";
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
  const [options, setOptions] = useState(false);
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
      {c.recovered && (
        <small role="status">
          The original block was removed. Your draft is here as a new topic.
        </small>
      )}
      {c.playground &&
        (c.playground.values.length ? (
          <details className="snapshot">
            <summary>
              Captured state · {c.playground.values.length}{" "}
              {c.playground.values.length === 1 ? "value" : "values"}
            </summary>
            <dl>
              {c.playground.values.map(([key, value], i) => (
                <div key={i}>
                  <dt>{key}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            <button type="button" onClick={() => actions.omitSnapshot()}>
              Remove state
            </button>
          </details>
        ) : (
          <small className="source-only">Source only · no state attached</small>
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
          c.rewrite || revise
            ? "What should change?"
            : c.playground
              ? "Ask about these values…"
              : c.mode === "ask"
                ? "Ask a follow-up…"
                : c.mode === "new"
                  ? "What do you want to explore?"
                  : "How should these fit together?"
        }
        onChange={(e) => actions.setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing)
            return;
          e.preventDefault();
          actions.submit();
        }}
      />
      <div className="composer-actions">
        <button
          type="button"
          className={write ? "options-toggle writable" : "options-toggle"}
          aria-label={
            write ? "Request options, new worktree" : "Request options"
          }
          title="Model, access and prompt preview"
          aria-expanded={options}
          onClick={() => setOptions(!options)}
        >
          <SlidersHorizontal />
          {write ? "New worktree" : "Options"}
        </button>
        <button
          type="button"
          className="quiet"
          onClick={() => actions.cancel()}
        >
          Cancel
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
        </button>
      </div>
      {options && (
        <div className="request-options">
          <div className="opts">
            <div className="seg" role="radiogroup" aria-label="Agent">
              {Ask.input.fields.provider.literals.map((p) => (
                <button
                  key={p}
                  type="button"
                  role="radio"
                  aria-checked={provider === p}
                  onClick={() => actions.setProvider(p)}
                >
                  {providers[p].label}
                </button>
              ))}
            </div>
            <input
              className="model"
              value={model}
              aria-label="Model"
              placeholder={providers[provider].model}
              spellCheck={false}

              onChange={(e) => actions.setModel(e.target.value)}
            />
            {!c.rewrite && (
              <label
                className="write"
                title={
                  providers[provider].write
                    ? "Writes happen in an isolated worktree from HEAD"
                    : providers[provider].label + " is read-only"
                }
              >
                <input
                  type="checkbox"
                  disabled={!providers[provider].write}
                  checked={write}
                  onChange={(e) => actions.setWrite(e.target.checked)}
                />
                {write ? "new worktree" : "read-only"}
              </label>
            )}
          </div>
          <PromptPreview />
        </div>
      )}
    </form>
  );
}

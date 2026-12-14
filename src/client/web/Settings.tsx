import {
  Bot,
  BookOpen,
  Check,
  Monitor,
  Moon,
  Palette,
  Settings2,
  Sun,
  X,
} from "lucide-react";
import React, { useRef, useState } from "react";
import { createPortal } from "react-dom";

import {
  defaults,
  themeNames,
  type Preferences,
} from "../../domain/preferences.ts";
import { useAtomValue, useStore } from "../react.ts";
import { modelAtom, providerAtom } from "../state/atoms.ts";
import { defaultModels } from "../state/session.ts";
import { preferencesAtom, schemeAtom, themes } from "../state/themes.ts";

import "./settings.css";

const sections = [
  ["Appearance", Palette],
  ["Reading", BookOpen],
  ["Agents", Bot],
] as const;
const modes = [
  ["system", Monitor],
  ["light", Sun],
  ["dark", Moon],
] as const;

export function Settings() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [section, choose] =
    useState<(typeof sections)[number][0]>("Appearance");
  const p = useAtomValue(preferencesAtom);
  const scheme = useAtomValue(schemeAtom);
  const provider = useAtomValue(providerAtom);
  const model = useAtomValue(modelAtom);
  const { registry, actions } = useStore();
  function update(changes: Partial<Preferences>) {
    registry.set(preferencesAtom, { ...p, ...changes });
  }
  return (
    <>
      <button
        className="settings-open"
        onClick={() => dialog.current?.showModal()}
      >
        <Settings2 />
        Settings
      </button>
      {createPortal(
        <dialog className="settings" ref={dialog} aria-label="Settings">
          <header>
            <strong>Settings</strong>
            <button
              aria-label="Close settings"
              onClick={() => dialog.current?.close()}
            >
              <X />
            </button>
          </header>
          <div className="settings-body">
            <nav aria-label="Settings sections">
              {sections.map(([label, Icon]) => (
                <button
                  key={label}
                  aria-pressed={label === section}
                  onClick={() => choose(label)}
                >
                  <Icon />
                  {label}
                </button>
              ))}
            </nav>
            <section>
              {section === "Appearance" && (
                <>
                  <h2>Appearance</h2>
                  <div className="modes">
                    {modes.map(([mode, Icon]) => (
                      <button
                        key={mode}
                        aria-pressed={p.mode === mode}
                        onClick={() => update({ mode })}
                      >
                        <Icon />
                        {mode[0].toUpperCase() + mode.slice(1)}
                      </button>
                    ))}
                  </div>
                  <h3>{scheme === "dark" ? "Dark" : "Light"} theme</h3>
                  <div className="themes">
                    {themeNames.map((name) => {
                      const t = themes[name][scheme];
                      return (
                        <button
                          key={name}
                          aria-pressed={name === p[scheme]}
                          onClick={() => update({ [scheme]: name })}
                        >
                          <span
                            className="swatch"
                            style={{ background: t.bg, borderColor: t.line }}
                          >
                            <i
                              style={{
                                background: t.side,
                                borderColor: t.line,
                              }}
                            />
                            <i style={{ background: t.ink }} />
                            <i style={{ background: t.dim }} />
                            <i style={{ background: t.accent }} />
                          </span>
                          <span>
                            {name}
                            {name === p[scheme] && <Check />}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <p>
                    Light and dark remember separate themes on this device.
                    System follows your device’s appearance.
                  </p>
                  <button
                    className="reset"
                    onClick={() =>
                      update({
                        light: defaults.light,
                        dark: defaults.dark,
                        mode: defaults.mode,
                      })
                    }
                  >
                    Reset appearance
                  </button>
                </>
              )}
              {section === "Reading" && (
                <>
                  <h2>Reading</h2>
                  <div className="sample">
                    A good model makes a prediction you can test.
                  </div>
                  <label>
                    Text size
                    <select
                      value={p.size}
                      onChange={(e) =>
                        update({
                          size: Number(e.target.value) as Preferences["size"],
                        })
                      }
                    >
                      {[15, 16.5, 18, 20].map((n) => (
                        <option key={n} value={n}>
                          {n} px
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Page width
                    <select
                      value={p.width}
                      onChange={(e) =>
                        update({
                          width: Number(e.target.value) as Preferences["width"],
                        })
                      }
                    >
                      <option value="700">Narrow</option>
                      <option value="824">Standard</option>
                      <option value="980">Wide</option>
                    </select>
                  </label>
                  <label>
                    Layout on startup
                    <select
                      value={p.layout}
                      onChange={(e) =>
                        update({
                          layout: e.target.value as Preferences["layout"],
                        })
                      }
                    >
                      <option>Steps</option>
                      <option>Flat</option>
                      <option>Focus</option>
                    </select>
                  </label>
                  <label>
                    Tint reply branches
                    <input
                      type="checkbox"
                      checked={p.tint}
                      onChange={(e) => update({ tint: e.target.checked })}
                    />
                  </label>
                  <label>
                    Wrap code lines
                    <input
                      type="checkbox"
                      checked={p.wrap}
                      onChange={(e) => update({ wrap: e.target.checked })}
                    />
                  </label>
                  <button
                    className="reset"
                    onClick={() =>
                      update({
                        ...defaults,
                        light: p.light,
                        dark: p.dark,
                        mode: p.mode,
                      })
                    }
                  >
                    Reset reading
                  </button>
                </>
              )}
              {section === "Agents" && (
                <>
                  <h2>Agents</h2>
                  <p>
                    These choices apply to this project in this browser. Changes
                    here also update the Ask composer.
                  </p>
                  <label>
                    Provider
                    <select
                      value={provider}
                      onChange={(e) =>
                        actions.setProvider(e.target.value as typeof provider)
                      }
                    >
                      <option value="codex">Codex</option>
                      <option value="go">OpenCode Go</option>
                    </select>
                  </label>
                  <label>
                    Model
                    <input
                      type="text"
                      value={model}
                      spellCheck={false}
                      onChange={(e) => actions.setModel(e.target.value)}
                      onBlur={() =>
                        actions.setModel(
                          model.trim() || defaultModels[provider]
                        )
                      }
                    />
                  </label>
                  <button
                    className="reset"
                    onClick={() => actions.setModel(defaultModels[provider])}
                  >
                    Reset model
                  </button>
                  <h3>Project access</h3>
                  <p>
                    Quick asks are read-only. For code changes, enable a new
                    worktree in the Codex composer for that request.
                  </p>
                </>
              )}
            </section>
          </div>
        </dialog>,
        document.body
      )}
    </>
  );
}

import { Effect, Schema } from "effect";
import { RotateCcw } from "lucide-react";
import React, {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { Playground } from "../../domain/workspace.ts";
import { useAtomValue, useStore } from "../react.ts";
import { playgroundLinksAtom } from "../state/atoms.ts";
import { paletteAtom, schemeAtom } from "../state/themes.ts";

export const BlockId = createContext("");
const isValues = Schema.is(Playground.fields.values);
function capture(target: Window) {
  return Effect.callback<Playground["values"]>((resume) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data }: MessageEvent<unknown>) =>
      resume(Effect.succeed(isValues(data) ? data : []));
    target.postMessage("folio:capture", "*", [port2]);
    return Effect.sync(() => port1.close());
  }).pipe(
    Effect.timeout("800 millis"),
    Effect.orElseSucceed(() => [])
  );
}
const isSize = Schema.is(Schema.Struct({ folioHeight: Schema.Finite }));
const isFailure = Schema.is(
  Schema.Struct({ folioError: Schema.Literal(true) })
);

// Only accept sizing and failure signals from this specific opaque frame.
export function Interactive({
  source,
  paper,
}: {
  source: string;
  paper: string;
}) {
  const [revision, restart] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);
  const id = useContext(BlockId);
  const { actions } = useStore();
  const links = useAtomValue(playgroundLinksAtom).get(id);
  function jump(key: string) {
    const el = document.querySelector<HTMLElement>(
      `[data-block="${CSS.escape(key)}"], [data-focus="${CSS.escape(key)}"]`
    );
    if (el) {
      actions.activate(key);
      el.scrollIntoView({ block: "start" });
    } else actions.zoom(key);
  }
  function ask(mode: Playground["mode"]) {
    const target = frame.current?.contentWindow;
    if (!target) return;
    Effect.runFork(
      capture(target).pipe(
        Effect.tap((values) =>
          Effect.sync(() => {
            if (frame.current?.contentWindow === target)
              actions.ask(id, undefined, { mode, values });
          })
        )
      )
    );
  }
  const palette = useAtomValue(paletteAtom);
  const scheme = useAtomValue(schemeAtom);
  function sendTheme() {
    // Opaque origins require "*". Only send public palette data.
    frame.current?.contentWindow?.postMessage(
      { folioTheme: { ...palette, bg: paper, surface: paper }, scheme },
      "*"
    );
  }
  useLayoutEffect(sendTheme, [palette, scheme, paper]);
  const [height, resize] = useState(320);
  const [failed, fail] = useState(false);
  useLayoutEffect(() => {
    const receive = (event: MessageEvent<unknown>) => {
      if (
        event.origin !== "null" ||
        !frame.current ||
        event.source !== frame.current.contentWindow
      )
        return;
      if (isSize(event.data))
        resize(Math.min(1000, Math.max(1, event.data.folioHeight)));
      else if (isFailure(event.data)) fail(true);
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, []);
  return (
    <>
      <iframe
        key={revision}
        title="Interactive visual"
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        ref={frame}
        onLoad={sendTheme}
        style={{ height }}
        loading="lazy"
        src={"/visual.html#" + encodeURIComponent(source.toWellFormed())}
      />
      <div className="play-actions">
        {links?.parent && (
          <button type="button" onClick={() => jump(links.parent!)}>
            ← Previous
          </button>
        )}
        {links && links.children.length > 0 && (
          <select
            aria-label="Open revision"
            value=""
            onChange={(e) => jump(e.target.value)}
          >
            <option disabled value="">
              Revisions ({links.children.length})
            </option>
            {links.children.map(({ key, title }, index) => {
              return (
                <option key={key} value={key}>
                  {links.children.length - index}. {title.slice(0, 60)}
                </option>
              );
            })}
          </select>
        )}
        <button type="button" onClick={() => ask("explain")}>
          Ask about this state
        </button>
        <button type="button" onClick={() => ask("revise")}>
          Revise
        </button>
        <button
          type="button"
          className="reset-visual"
          aria-label="Reset"
          title="Reset playground"
          onClick={() => {
            fail(false);
            restart((n) => n + 1);
          }}
        >
          <RotateCcw />
        </button>
      </div>
      {failed && (
        <small role="status">
          This visual reported an error. Reset it or ask for a correction.
        </small>
      )}
    </>
  );
}

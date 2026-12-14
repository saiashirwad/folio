import React, { useLayoutEffect, useRef, useState } from "react";
import { Schema } from "effect";

const isSize = Schema.is(Schema.Struct({ folioHeight: Schema.Finite }));
const isFailure = Schema.is(
  Schema.Struct({ folioError: Schema.Literal(true) }),
);

// Only accept sizing and failure signals from this specific opaque frame.
export function Interactive({ source }: { source: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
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
        resize(Math.min(1000, Math.max(100, event.data.folioHeight)));
      else if (isFailure(event.data)) fail(true);
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, []);
  return (
    <>
      <iframe
        title="Interactive visual"
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        ref={frame}
        style={{ height }}
        loading="lazy"
        src={"/visual.html#" + encodeURIComponent(source.toWellFormed())}
      />
      {failed && (
        <small role="status">
          This visual reported an error. Open Source to inspect it or ask for a
          correction.
        </small>
      )}
    </>
  );
}

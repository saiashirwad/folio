import { Mount } from "@effect/ui";
import { Effect, Queue, Schema, Stream } from "effect";

import { placeInput } from "./selectionInput.ts";

function grow(node: HTMLTextAreaElement) {
  node.style.height = "0";
  node.style.height = node.scrollHeight + "px";
}

// The native half of a draft textarea: focus, caret, height and a blur that
// says whether only the window lost focus.
export const AttachTextField = Mount.makeStream(
  "AttachTextField",
  {
    args: {
      value: Schema.String,
      // A new key moves focus back to the field.
      focusKey: Schema.String,
      // A caret the component placed. seq tells two equal positions apart.
      caret: Schema.NullOr(Schema.Struct({ at: Schema.Int, seq: Schema.Int })),
    },
  },
  (node: HTMLTextAreaElement, initial, changes) =>
    Stream.callback<{ retained: boolean }>(
      Effect.fnUntraced(function* (queue) {
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const blur = () =>
              Queue.offerUnsafe(queue, {
                retained: node.ownerDocument.activeElement === node,
              });
            node.addEventListener("blur", blur);
            return blur;
          }),
          (blur) => Effect.sync(() => node.removeEventListener("blur", blur))
        );
        grow(node);
        node.focus();
        if (node.matches(".edit")) placeInput(node, initial.focusKey);
        else node.setSelectionRange(node.value.length, node.value.length);
        let previous = initial;
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            if (next.value !== previous.value) grow(node);
            if (next.focusKey !== previous.focusKey) node.focus();
            if (next.caret && next.caret.seq !== previous.caret?.seq)
              node.setSelectionRange(next.caret.at, next.caret.at);
            previous = next;
          })
        ).pipe(Effect.forkScoped);
      })
    )
);

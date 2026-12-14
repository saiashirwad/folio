import type { Html } from "@effect/ui/html";
import { Schema } from "effect";

import type { Example } from "../../domain/example.ts";
import type { Block } from "../../domain/tree.ts";
import { Intent } from "../state/intent.ts";
import type { State, View } from "../state/model.ts";
import {
  AskOptions as AskOptionsForm,
  Editor as EditorForm,
  editorText,
  type AskOptionsProps,
} from "./forms/index.ts";
import type { RichProps } from "./rich/contract.ts";
import { Rich } from "./rich/rich.ts";

// The seams between the reader and the components it places in more than one
// spot. Each takes the caller's `h` and `on`, which turns what the component
// asks for into the caller's message, as Status does.

// Values passed by reference. A block changes identity exactly when it
// changes; `View` and `State` change identity with what they hold.
const reference = <A>() => Schema.declare((u): u is A => u !== undefined);
export const BlockRef = reference<Block>();
export const ViewRef = reference<View>();
export const StateRef = reference<State>();
export const ExampleRef = reference<Example>();

// One block's Markdown, in an element of its own. A playground in it asks
// about its block, or moves to another revision.
export const Prose = <M>(
  h: Html.H<M>,
  on: (intent: Intent) => M,
  key: string,
  props: RichProps
) =>
  Rich(h, {
    key,
    props,
    onEmit: {
      RequestedAsk: ({ id, playground }) => on(Intent.Ask({ id, playground })),
      // A revision on screen is already scrolled to, so it takes the cursor.
      RequestedJump: ({ target, visible }) =>
        on(
          visible
            ? Intent.Activate({ id: target })
            : Intent.Zoom({ id: target })
        ),
    },
  });

export const Editor = <M>(
  h: Html.H<M>,
  on: (intent: Intent) => M,
  block: Block,
  title: boolean
) =>
  EditorForm(h, {
    key: block.id,
    props: { id: block.id, initialText: editorText(block), title },
    onEmit: {
      RequestedCommit: ({ id, text, next }) =>
        on(Intent.Commit({ id, text, next })),
      RequestedCancel: () => on(Intent.Cancel()),
      RequestedRemove: ({ id }) => on(Intent.Remove({ id })),
      // The draft stays in the editor until it is committed.
      UpdatedDraft: () => undefined,
    },
  });

// The quick requests for one block, or for a passage of it.
export const AskOptions = <M>(
  h: Html.H<M>,
  on: (intent: Intent) => M,
  key: string,
  props: AskOptionsProps
) =>
  AskOptionsForm(h, {
    key,
    props,
    onEmit: {
      RequestedExplore: ({ id, activity, quote }) =>
        on(Intent.Explore({ id, activity, quote })),
      RequestedRewrite: ({ id, mode, quote, offset }) =>
        on(Intent.Rewrite({ id, mode, quote, offset })),
    },
  });

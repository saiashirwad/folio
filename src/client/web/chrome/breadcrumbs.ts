import { Command, Component, Mount, UiSchema } from "@effect/ui";
import { Html, HtmlCommand } from "@effect/ui/html";
import { Effect, Schema } from "effect";

import { icon } from "../icons.ts";
import { focusSibling, listen } from "./dom.ts";
import { Crumb } from "./projection.ts";

export const BreadcrumbsEvents = UiSchema.TaggedEnum({
  RequestedZoom: { id: Schema.String },
});

const BreadcrumbsMessage = UiSchema.TaggedEnum({
  ClickedCrumb: { id: Schema.String },
  ToggledMenu: { id: Schema.String, open: Schema.Boolean },
  ChosePeer: { id: Schema.String },
});

const CurrentPeer = Html.ref("CurrentPeer", "button");

// Places the menu under its crumb before it shows, and walks it with arrows.
export const FollowCrumbMenu = Mount.make(
  "FollowCrumbMenu",
  {},
  (menu: HTMLElement) =>
    Effect.gen(function* () {
      yield* listen(menu, "beforetoggle", (event) => {
        if ((event as ToggleEvent).newState !== "open") return;
        const left = menu.previousElementSibling!.getBoundingClientRect().left;
        menu.style.setProperty("--anchor", left - 8 + "px");
      });
      yield* listen(menu, "keydown", focusSibling);
      return yield* Effect.never;
    }).pipe(Effect.as(Component.noop))
);

export const Breadcrumbs = Html.component({
  name: "Breadcrumbs",
  props: Schema.Struct({
    crumbs: Schema.Array(Crumb),
    focus: Schema.String,
    locked: Schema.Boolean,
  }),
  // The crumb whose menu is showing. Only that menu renders its peers.
  model: Schema.Struct({ open: Schema.NullOr(Schema.String) }),
  message: BreadcrumbsMessage,
  events: BreadcrumbsEvents,
}).make({
  init: () => ({ open: null }),
  update: {
    // Renders the peers before the browser shows the menu.
    ClickedCrumb: ($, { id }) => $.set({ open: id }),
    ToggledMenu: ($, { id, open }) => {
      if (!open)
        return $.set({ open: $.model.open === id ? null : $.model.open });
      return $.set({ open: id }).run(
        HtmlCommand.Focus.make({
          ref: CurrentPeer,
          options: { preventScroll: true },
        }).pipe(Command.asNoop),
        HtmlCommand.ScrollIntoView.make({
          ref: CurrentPeer,
          options: { block: "nearest" },
        }).pipe(Command.asNoop)
      );
    },
    ChosePeer: ($, { id }) =>
      id === $.props.focus
        ? $.model
        : $.emit(BreadcrumbsEvents.RequestedZoom({ id })),
  },
  view: (h, { open }) => {
    const { crumbs, focus, locked } = h.props;
    return h.ol
      .class("crumbs")
      .attr("aria-label", "Path")
      .children(
        crumbs.map((crumb) => {
          const menu = "crumb-menu-" + crumb.id;
          return h.li.key(crumb.id).children(
            h.button
              .attrs({
                popovertarget: menu,
                "aria-expanded": `${open === crumb.id}`,
                "aria-current": crumb.id === focus ? "location" : undefined,
                title: crumb.title,
              })
              .disabled(locked)
              .on("click", BreadcrumbsMessage.ClickedCrumb({ id: crumb.id }))
              .children(crumb.label),
            h.nav
              .attrs({
                id: menu,
                popover: "auto",
                "aria-label": crumb.nested ? "Sibling blocks" : "Sessions",
              })
              .class("crumb-menu")
              .on("toggle", ({ open: shown }) =>
                BreadcrumbsMessage.ToggledMenu({ id: crumb.id, open: shown })
              )
              .onMount(FollowCrumbMenu())
              .children(
                open === crumb.id &&
                  crumb.peers.map((peer) => {
                    const button = h.button
                      .key(peer.id)
                      .attrs({
                        popovertarget: menu,
                        popovertargetaction: "hide",
                        "aria-current":
                          peer.id === crumb.id ? "location" : undefined,
                      })
                      .on(
                        "click",
                        BreadcrumbsMessage.ChosePeer({ id: peer.id })
                      )
                      .children(
                        peer.id === crumb.id && icon(h, "check"),
                        h.span(peer.label)
                      );
                    return peer.id === crumb.id
                      ? button.ref(CurrentPeer)
                      : button;
                  })
              )
          );
        })
      );
  },
});

import { Command, Component, Mount, UiSchema } from "@effect/ui";
import { Html, HtmlCommand } from "@effect/ui/html";
import { Effect, Schema, Stream } from "effect";

import { icon } from "../icons.ts";
import { Session, SidebarData } from "./projection.ts";

export const SidebarEvents = UiSchema.TaggedEnum({
  RequestedZoom: { id: Schema.String },
  RequestedNewTopic: {},
  // Archives an active session and restores an archived one.
  RequestedArchive: { id: Schema.String },
  RequestedExample: { title: Schema.String },
  RequestedSettings: {},
});

const SidebarMessage = UiSchema.TaggedEnum({
  UpdatedQuery: { value: Schema.String },
  ClickedClearSearch: {},
  PressedSearchEscape: {},
  ClickedSession: { session: Session },
  ClickedArchiveAction: { session: Session },
  ClickedNewTopic: {},
  ClickedArchiveToggle: {},
  ClickedExample: { title: Schema.String },
  ClickedSettings: {},
});

const SearchInput = Html.ref("SearchInput", "input");

// Keeps the current session in view, but leaves search results where they are.
export const RevealCurrent = Mount.make(
  "RevealCurrent",
  { args: { searching: Schema.Boolean } },
  (node: Element, _args, changes) =>
    Stream.runForEach(changes, ({ searching }) =>
      Effect.sync(() => {
        if (!searching) node.scrollIntoView({ block: "nearest" });
      })
    ).pipe(Effect.as(Component.noop))
);

const shortcuts = [
  ["↵", "Sibling"],
  ["⇥", "Indent"],
  ["Space", "Fold"],
  ["A", "Ask"],
  ["E", "Edit"],
  ["⌘↵", "Zoom"],
] as const;

export const Sidebar = Html.component({
  name: "Sidebar",
  props: SidebarData,
  model: Schema.Struct({ query: Schema.String, archive: Schema.Boolean }),
  message: SidebarMessage,
  events: SidebarEvents,
}).make({
  init: () => ({ query: "", archive: false }),
  update: {
    UpdatedQuery: ($, { value }) => $.evolve({ query: value }),
    ClickedClearSearch: ($) => $.evolve({ query: "" }),
    PressedSearchEscape: ($) =>
      $.evolve({ query: "" }).run(
        HtmlCommand.Blur.make({ ref: SearchInput }).pipe(Command.asNoop)
      ),
    ClickedSession: ($, { session }) =>
      $.set({ query: "", archive: session.archived }).emit(
        SidebarEvents.RequestedZoom({ id: session.id })
      ),
    ClickedArchiveAction: ($, { session }) => {
      // Restoring the last archived session leaves nothing to show there.
      const emptied =
        session.archived &&
        !$.model.query.trim() &&
        $.props.sessions.filter((s) => s.archived).length === 1;
      return $.evolve({ archive: emptied ? false : $.model.archive }).emit(
        SidebarEvents.RequestedArchive({ id: session.id })
      );
    },
    ClickedNewTopic: ($) =>
      $.set({ query: "", archive: false }).emit(
        SidebarEvents.RequestedNewTopic()
      ),
    ClickedArchiveToggle: ($) =>
      $.set({ query: "", archive: !$.model.archive }),
    ClickedExample: ($, { title }) =>
      $.set({ query: "", archive: false }).emit(
        SidebarEvents.RequestedExample({ title })
      ),
    ClickedSettings: ($) => $.emit(SidebarEvents.RequestedSettings()),
  },
  view: (h, { query, archive }) => {
    const { sessions, current, examples, project } = h.props;
    const term = query.trim().toLowerCase();
    const matching = sessions.filter((s) => s.search.includes(term));
    const archived = matching.filter((s) => s.archived);
    const active = matching.filter((s) => !s.archived);
    const archiveCount = sessions.filter((s) => s.archived).length;
    const list = (shown: typeof active) =>
      h.ul.class("roots").children(
        shown.map((session) => {
          const action = session.archived ? "Restore" : "Archive";
          const isCurrent = current === session.id;
          const open = h.button
            .attrs({
              title: session.label,
              "aria-current": isCurrent ? "page" : undefined,
            })
            .class(isCurrent && "current")
            .on("click", SidebarMessage.ClickedSession({ session }))
            .children(
              h.i
                .attr("aria-label", session.busy ? "Working" : undefined)
                .class(session.busy ? "running" : session.state),
              h.span(session.label)
            );
          return h.li.key(session.id).children(
            isCurrent
              ? open.onMount(RevealCurrent({ searching: !!query }))
              : open,
            h.button
              .class("archive-action")
              .attrs({
                "aria-label": action + " " + session.label,
                title: action,
              })
              .on("click", SidebarMessage.ClickedArchiveAction({ session }))
              .children(
                icon(h, session.archived ? "archive-restore" : "archive")
              )
          );
        })
      );
    return h.nav
      .class("side")
      .attr("aria-label", "Folio sessions")
      .children(
        h.div
          .class("brand")
          .children(
            h.span("Folio"),
            h.button
              .attrs({ "aria-label": "New topic", title: "New topic" })
              .on("click", SidebarMessage.ClickedNewTopic())
              .children(icon(h, "plus"))
          ),
        h.label.class("find").children(
          icon(h, "search"),
          h.input
            .ref(SearchInput)
            .attrs({
              "aria-label": "Find a session",
              placeholder: "Find a session",
            })
            .value(query)
            .on("input", ({ value }) => SidebarMessage.UpdatedQuery({ value }))
            .on(
              "keydown",
              ({ key }) =>
                key === "Escape"
                  ? SidebarMessage.PressedSearchEscape()
                  : undefined,
              { preventDefault: true }
            ),
          query
            ? h.button
                .attr("title", "Clear search")
                .on("click", SidebarMessage.ClickedClearSearch())
                .children(icon(h, "x"))
            : undefined
        ),
        // A separate element per view, so switching starts at the top.
        h.div
          .key(archive ? "archive" : "active")
          .class("library")
          .children(
            (!archive || term) && [
              h.h2("Active"),
              list(active),
              !active.length &&
                h.p(term ? "No active matches" : "No active sessions"),
            ],
            (archive || !!term) && [
              h.h2("Archive"),
              list(archived),
              !archived.length && h.p("No archived sessions"),
            ]
          ),
        h.button
          .class("archive-toggle")
          .attr("aria-pressed", `${archive}`)
          .on("click", SidebarMessage.ClickedArchiveToggle())
          .children(
            icon(h, "archive"),
            archive ? "Back to active" : "Archive",
            " ",
            h.small(
              String(archive ? sessions.length - archiveCount : archiveCount)
            ),
            icon(h, "chevron-right")
          ),
        examples.length > 0 &&
          h.div.class("samples").children(
            h.h2("Examples"),
            examples.map((title) =>
              h.button
                .key(title)
                .on("click", SidebarMessage.ClickedExample({ title }))
                .children(icon(h, "book-open"), h.span(title))
            )
          ),
        h.details
          .class("shortcuts")
          .children(
            h.summary("Keyboard shortcuts"),
            h.dl
              .class("keys")
              .children(
                shortcuts.flatMap(([key, label]) => [h.dt(key), h.dd(label)])
              )
          ),
        h.button
          .class("settings-open")
          .on("click", SidebarMessage.ClickedSettings())
          .children(icon(h, "settings-2"), "Settings"),
        h.div
          .class("project")
          .attr("title", project)
          .children(
            icon(h, "folder"),
            h.bdi(project.split("/").filter(Boolean).at(-1) || project)
          )
      );
  },
});

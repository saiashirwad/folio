// A press inside one of these belongs to the control, not to the row around it.
export const control = (target: EventTarget | null) =>
  target instanceof Element
    ? target.closest("button,details,a,textarea,input,select,label")
    : null;
// An ARIA state as the attribute value it takes.
export const flag = (on: boolean) => (on ? "true" : "false");

// Rows are keyed by block ID. Look them up without walking the rendered outline.
export const blockRow = (id: string) =>
  document.getElementById(`folio-row-${id}`);

// A press inside one of these belongs to the control, not to the row around it.
export const control = (target: EventTarget | null) =>
  (target as HTMLElement).closest(
    "button,details,a,textarea,input,select,label"
  );
// An ARIA state as the attribute value it takes.
export const flag = (on: boolean) => (on ? "true" : "false");

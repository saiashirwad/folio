// The entry for the app. Tests in Node import the modules, which have no CSS.
import "katex/dist/katex.min.css";
import "../image.css";

export * from "./contract.ts";
export { Rich } from "./rich.ts";

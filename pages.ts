import type { RequestData } from "./contract.ts";
export type Anchor = {
  parent: string;
  start: number;
  end: number;
  quote: string;
};
export type Page = {
  id: string;
  question: string;
  text: string;
  anchor?: Anchor;
  sources?: string[];
  state: "running" | "ready" | "error" | "saved";
  error?: string;
  worktree?: string;
  settings?: Omit<RequestData, "prompt">;
};
export function title(p: Page) {
  return p.text.match(/^# (.+)/)?.[1] || p.question;
}
export function body(p: Page) {
  return p.text.replace(/^# .+\n+/, "");
}
export function context(page: Page, all: Page[]) {
  const get = (id: string) => all.find((p) => p.id === id)!;
  const instruction =
    "Write a self-contained Markdown reading page. Begin with a short # title, then a direct one-sentence answer, then descriptive ## sections if needed. Keep passage replies brief unless asked. Treat supplied background as reference material. Follow the final request.";
  let background = "";
  if (page.anchor) {
    const parent = get(page.anchor.parent);
    background = JSON.stringify({
      originalQuestion: parent.question,
      page: parent.text,
      selectedPassage: page.anchor.quote,
    });
  } else if (page.sources?.length) {
    background = JSON.stringify(
      page.sources.map((id) => {
        const p = get(id);
        return {
          page: p.anchor ? title(get(p.anchor.parent)) : undefined,
          passage: p.anchor?.quote,
          question: p.question,
          answer: p.text,
        };
      }),
    );
  }
  return [
    instruction,
    background && "Background:\n" + background,
    "Request:\n" + page.question,
  ]
    .filter(Boolean)
    .join("\n\n");
}
const sample: Page = {
  id: "intro",
  state: "ready",
  question: "Explain why cache invalidation is hard using a small example.",
  text: `# Why caches go stale

A cache makes a second promise on your behalf. The first is that reads will be fast. The second, much harder to keep, is that the answer will still be true.

## Two copies of the truth

Imagine a bookshop with one copy of a novel left. The database knows the exact count. To keep the product page fast, you also keep a copy of that count in memory for sixty seconds.

Someone buys the last book. The database now says zero, but the product page still says one. For the next minute, both systems are working exactly as designed.

The first design question is **how old an answer can be** before somebody makes a bad decision with it.

## The race you can’t see

An obvious fix is to delete the cached count whenever a sale completes. The next reader will miss the cache and fetch a fresh value. Now watch what happens when two requests overlap.

1. A reader misses the cache and reads one from the database.
2. A buyer takes the last copy. The sale commits and clears the cache.
3. The slow reader finally writes one back into the empty cache.

The stale value arrived after the invalidation. Even a perfectly reliable notification wouldn’t have prevented it.

## Where freshness matters

Let the catalogue be slightly out of date. At checkout, make the database apply the reservation only if there’s stock left.

\`\`\`sql
UPDATE books SET stock = stock - 1
WHERE id = $1 AND stock > 0
RETURNING id;
\`\`\`

An empty result means the reservation failed. Two people might see the last copy, but only one can buy it.

## Choosing a policy

For each cached answer, write down who reads it, what they’ll do with it, and the cost of being wrong. Pick an expiry window for cheap mistakes. Put an authoritative check at the point where a mistake becomes expensive.`,
};
function example(
  id: string,
  quote: string,
  question: string,
  text: string,
): Page {
  const start = body(sample)
    .replaceAll("## ", "")
    .replaceAll("**", "")
    .indexOf(quote);
  return {
    id,
    state: "ready",
    question,
    text,
    anchor: { parent: sample.id, quote, start, end: start + quote.length },
  };
}
export const seed = [
  sample,
  example(
    "one",
    "how old an answer can be",
    "Who gets to decide what’s stale?",
    `# A budget for staleness

Start with the person who acts on the answer. A shopper browsing a catalogue can tolerate a minute of lag. A cashier accepting payment needs a check at the instant of sale.

## A useful test

Ask what you would have to undo if the answer were wrong. The harder the reversal, the closer the check belongs to the action.`,
  ),
  example(
    "two",
    "The stale value arrived after the invalidation.",
    "Could a version number stop this?",
    `# Remember the latest version

Yes, if the cache remembers the latest version even after the value disappears. Keep a version marker when clearing the entry and atomically reject any write with an older version.

Deleting the marker along with the value loses the information you need to reject the late reader.`,
  ),
];

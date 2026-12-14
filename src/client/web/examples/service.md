Move thumbnail generation into a background worker and keep it in the notebook app’s codebase. If we upload twenty large photos at once, which part of the app will still feel slow?

## Where the time goes

Imagine three engineers maintaining Folio, a notebook app that supports image attachments. Saving a note takes 80 ms until someone attaches a photograph, at which point it takes two seconds.

The request handler stores the original, decodes it, resizes it, and saves a thumbnail before responding. The person writing the note waits for every step.

Let's use the Folio icon as a sample attachment. The original measures 192 × 192 pixels.

![Folio app icon](public/icon-192.png)

## Where can we return early?

What does the writer actually need before leaving the page? Once the original and its thumbnail job are safely recorded, we can acknowledge the save.

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 330 230" width="100%" role="img" aria-labelledby="title desc">
  <title id="title">A durable job separates saving a note from generating its thumbnail</title>
  <desc id="desc">The request saves the original and queues a job before replying. A worker later reads the job, resizes the image and stores the preview.</desc>
  <rect width="330" height="230" rx="14" fill="var(--bg)"/>
  <g font-family="system-ui,sans-serif" font-size="12" fill="var(--ink)">
    <text x="15" y="24" font-weight="700">Request path</text>
    <g fill="var(--surface)" stroke="var(--line)">
      <rect x="14" y="37" width="88" height="42" rx="7"/>
      <rect x="121" y="37" width="88" height="42" rx="7" fill="var(--side)" stroke="var(--agent)"/>
      <rect x="228" y="37" width="88" height="42" rx="7"/>
      <rect x="121" y="152" width="88" height="42" rx="7"/>
      <rect x="228" y="152" width="88" height="42" rx="7"/>
    </g>
    <g text-anchor="middle" font-weight="500">
      <text x="58" y="62">Store image</text>
      <text x="165" y="62" fill="var(--agent)">Queue job</text>
      <text x="272" y="62">Reply</text>
      <text x="165" y="177">Resize</text>
      <text x="272" y="177">Save preview</text>
    </g>
    <g stroke="var(--agent)" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round">
      <path d="M103 58H118m-5-4 5 4-5 4M210 58H225m-5-4 5 4-5 4"/>
      <path d="M165 80V149m-5-5 5 5 5-5"/>
      <path d="M210 173H225m-5-4 5 4-5 4"/>
    </g>
    <path d="M14 112H155M175 112H316" stroke="var(--dim)" stroke-dasharray="4 4"/>
    <text x="15" y="104" fill="var(--dim)">Saved job</text>
    <text x="15" y="143" font-weight="700">Worker</text>
    <text x="15" y="217" fill="var(--dim)">The writer can leave before resizing starts.</text>
  </g>
</svg>
```

A database-backed job queue gives us a useful place to experiment. We can run the worker separately while sharing the existing repository and deployment tooling.

| Option | What improves | What we take on |
|---|---|---|
| Resize inline | Simplicity | Slow saves |
| Background worker | Save latency | Jobs and retries |
| Separate service | Independent scaling | APIs and operations |

## When to split

Suppose the worker crashes after saving a thumbnail but before marking the job complete. A retry should overwrite the same thumbnail using a key derived from the original image and resize settings.

I'd measure save latency, queue age, and CPU usage during a busy afternoon. A separate service becomes attractive when thumbnail processing repeatedly needs its own scaling or release schedule.

**Design exercise.** Sketch the note immediately after a successful save and again thirty seconds later. Decide what the writer sees if the thumbnail is still missing.

---

Would a background worker make thumbnails appear faster?

The first thumbnail might actually arrive slightly later because the job spends time in a queue. The writer gets control of the notebook sooner.

Processing several jobs concurrently could improve throughput when many photos arrive together. We'd need to limit concurrency so resizing leaves enough CPU and memory for ordinary notebook requests.
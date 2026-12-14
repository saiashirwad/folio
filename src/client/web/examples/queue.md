I’d run five photo import workers until the backlog clears, then return to four. If 7,200 photos are waiting and six more arrive every second, will the queue empty within 30 minutes?

## Find the bottleneck

Each worker downloads a photo, generates a thumbnail, and writes its metadata. Measurements put sustained throughput at two photos per second per worker.

```text
                    7,200 waiting
                         |
6 photos/s ──────> [ queue ] ──────> [ 4 workers ] ──────> library
                                       8 photos/s
                                           ^
                                       bottleneck
```

Four workers finish eight photos per second, but incoming photos consume six of those slots. That leaves two slots per second for the backlog, so clearing it takes 3,600 seconds, or one hour.

## Predict the drain time

Divide the initial backlog by spare capacity to get the drain time in seconds. This estimate assumes steady arrivals and workers that stay busy while photos are waiting.

**Spare capacity** = (2 × workers) − arrival rate

```html-live
<div class="queue-study">
  <style>
    .queue-study {
      font: 15px/1.5 system-ui, sans-serif;
      color: var(--ink);
      background: var(--bg);
      border: 1px solid var(--line);
      border-radius: 16px;
      padding: clamp(16px, 4vw, 28px);
      max-width: 680px;
      margin: auto;
      font-variant-numeric: tabular-nums;
    }
    .queue-study * { box-sizing: border-box; }
    .queue-study .context {
      color: var(--dim);
      font-size: 13px;
      margin-bottom: 22px;
    }
    .queue-study label {
      display: flex;
      justify-content: space-between;
      gap: 12px;
      align-items: baseline;
    }
    .queue-study output { color: var(--accent); font-weight: 600; }
    .queue-study input {
      width: 100%;
      margin: 12px 0 22px;
      accent-color: var(--accent);
      cursor: pointer;
    }
    .queue-study .metrics {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(115px, 1fr));
      gap: 16px;
      padding: 18px 0;
      border-top: 1px solid var(--line);
    }
    .queue-study small {
      display: block;
      color: var(--dim);
      font-size: 13px;
    }
    .queue-study strong { font-size: 21px; font-weight: 550; }
    .queue-study .result {
      background: var(--surface);
      border-radius: 12px;
      padding: 18px;
    }
    .queue-study .time {
      color: var(--accent);
      font-size: clamp(24px, 5vw, 34px);
      font-weight: 600;
      letter-spacing: -.04em;
    }
    .queue-study .detail { font-size: 14px; margin-top: 4px; }
    .queue-study .track {
      height: 9px;
      border-radius: 9px;
      background: var(--line);
      margin: 18px 0 8px;
      overflow: hidden;
    }
    .queue-study .fill {
      height: 100%;
      background: var(--accent);
      border-radius: inherit;
    }
    .queue-study .legend {
      display: flex;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 4px;
      font-size: 12px;
      color: var(--dim);
    }
  </style>
  <div class="context">7,200 photos waiting · 2 photos/s per worker</div>
  <label for="arrival">Arrival rate <output id="arrivalValue"></output></label>
  <input id="arrival" type="range" min="0" max="16" step="0.5" value="6">
  <label for="workers">Workers <output id="workerValue"></output></label>
  <input id="workers" type="range" min="1" max="10" step="1" value="5">
  <div class="metrics">
    <div><small>Total capacity</small><strong id="capacity"></strong></div>
    <div><small>Spare capacity</small><strong id="spare"></strong></div>
  </div>
  <div class="result" aria-live="polite">
    <small>Time to empty</small>
    <div class="time" id="time"></div>
    <div class="detail" id="detail"></div>
    <div class="track"><div class="fill" id="fill"></div></div>
    <div class="legend">
      <span>Capacity used by arrivals</span>
      <span id="utilization"></span>
    </div>
  </div>
  <script>
    (() => {
      const root = document.currentScript.closest('.queue-study')
      const el = id => root.querySelector('#' + id)
      const format = n => n.toLocaleString('en-US', {maximumFractionDigits: 1})
      function update() {
        const arrival = Number(el('arrival').value)
        const workers = Number(el('workers').value)
        const capacity = workers * 2
        const spare = capacity - arrival
        const utilization = arrival / capacity * 100
        el('arrivalValue').textContent = arrival + ' photos/s'
        el('workerValue').textContent = workers
        el('capacity').textContent = capacity + ' photos/s'
        el('spare').textContent = (spare > 0 ? '+' : '') + spare + ' photos/s'
        el('fill').style.width = Math.min(100, utilization) + '%'
        el('utilization').textContent = format(utilization) + '%'
        if (spare > 0) {
          const minutes = 7200 / spare / 60
          el('time').textContent = format(minutes) + ' min'
          el('detail').textContent = '7,200 ÷ ' + spare + ' = ' +
            format(7200 / spare) + ' seconds'
        } else if (spare === 0) {
          el('time').textContent = 'Never · balanced'
          el('detail').textContent = 'The queue stays at 7,200 photos.'
        } else {
          el('time').textContent = 'Never · overloaded'
          el('detail').textContent = 'The queue grows by ' +
            format(-spare * 60) + ' photos every minute.'
        }
      }
      root.querySelectorAll('input').forEach(input =>
        input.addEventListener('input', update))
      update()
    })()
  </script>
</div>
```

Five workers leave four photos per second of spare capacity and meet the 30-minute target exactly. A sixth worker brings the prediction down to 20 minutes.

With three workers, arrivals equal capacity and all 7,200 photos remain in the queue by count. With two workers, the queue grows by 120 photos every minute.

## Check the scaling assumption

Suppose the shared storage service can sustain only nine photo writes per second. Five workers now leave just three photos per second of spare capacity, stretching the drain time to 40 minutes.

Adding a sixth worker buys nothing once storage saturates. I’d measure completed imports per second as each worker comes online to catch that limit early.

**Design exercise.** Keep the storage limit and the 30-minute deadline. What arrival rate could the importer sustain, and where would you hold excess uploads?

---

What happens if the fifth worker takes 15 minutes to start?

The original four workers clear 1,800 photos during those first 15 minutes. That leaves 5,400 photos waiting when the fifth worker joins.

At four photos per second of spare capacity, the remaining work takes another 22.5 minutes. The queue empties 37.5 minutes after the initial spike, missing the deadline by 7.5 minutes.
10WH (10x Win Hunt)

## What a user notices

Paired phones fetch much less data and reach a usable Folio sooner on slower connections. Catch-up after a phone was offline also transfers fewer bytes. The desktop's local loopback listener stays uncompressed: on a huge workspace, compression CPU cost would be paid without any bandwidth benefit.

## Before / after

Real browser timings are taken inside the page. First content is measured from navigation start to a MutationObserver observing the first session/row and then a frame. Catch-up begins when the page dispatches `online` and ends when a MutationObserver sees the final inserted block. This includes network, JSON parse, schema decode and render. `n=6` for LTE catch-up, `n=3` for slow catch-up; first-visit workloads were repeated 5 times except huge slow (5 runs) and huge loopback (7 runs). Main/branch runs were interleaved under the shared benchmark lock. Times are median (min–max).

| Workload | Main | Compressed branch |
| --- | --: | --: |
| 500 inserts, 40-child parent, 100 ms RTT / 10 Mbps, catch-up | 5.180 s (5.168–5.183) | 0.474 s (0.471–0.476) |
| Same catch-up, 400 ms RTT / 1.6 Mbps | 30.996 s (30.994–30.997) | 1.620 s (1.619–1.620) |
| Catch-up response body | 5,908,317 B | ~47,160 B |
| Small first visit, 100 ms / 10 Mbps | 1.649 s (1.616–1.654) | 1.083 s (1.079–1.089) |
| Small first visit, 400 ms / 1.6 Mbps | 7.894 s (7.875–7.898) | 4.332 s (4.288–4.339) |
| Typical first visit, 100 ms / 10 Mbps | 2.326 s (2.311–2.356) | 1.242 s (1.218–1.281) |
| Typical first visit, 400 ms / 1.6 Mbps | 12.170 s (12.137–12.208) | 5.384 s (5.357–5.449) |
| Huge first visit, 100 ms / 10 Mbps | 9.147 s (9.142–9.162) | 2.983 s (2.982–2.985) |
| Huge first visit, 400 ms / 1.6 Mbps | 53.523 s (one observation) | 14.789 s (one observation) |
| Huge workspace response, loopback HTTP | 36.4 ms (34.7–40.1), 9.09 MB | 36.2 ms (35.0–42.2), 9.09 MB |
| Huge first visit, loopback browser | 357 ms (356–399) | 390 ms (387–407) |

The huge slow-link figure is a single-run signal rather than a five-run result: the five-loop harness exceeded its 45-minute execution window, though all five one-run huge-slow pairs completed. Do not treat it as a stable estimate.

Paired `/workspace` response time in a direct no-shaper HTTP measurement (n=15) is 0.6 ms small, 7.1 ms typical and 73.4 ms huge, versus uncompressed 0.3 ms, 3.2 ms, and 36.2 ms. This intentionally moves compression work to the asynchronous zlib pool, but it is still server CPU/latency overhead. Concurrent huge reads (median of 5 rounds):

| Concurrent reads | All done main → branch | Worst `/project` main → branch | Event-loop delay max main → branch | Peak sampled RSS main → branch |
| --- | --: | --: | --: | --: |
| 1 | 49 → 107 ms | 45 → 44 ms | 42 → 5 ms | 500 → 560 MB |
| 4 | 152 → 197 ms | 150 → 149 ms | 40 → 105 ms | 691 → 784 MB |
| 8 | 279 → 323 ms | 272 → 275 ms | 172 → 181 ms | 1051 → 1063 MB |
| 16 | 574 → 638 ms | 562 → 579 ms | 492 → 481 ms | 1230 → 1675 MB |

These five-repeat concurrency measurements show extra server CPU and memory, and response-generation contention for several simultaneous huge `/workspace` reads. Event-loop delay does not consistently worsen, but the concurrent `/project` read is not a complete latency-isolation measure. In the synthetic paired-phone use case, fewer bytes and much lower end-to-end time justify this cost; uncompressed local response paths avoid the CPU penalty.

The source data matters more than the codec headline: the 5.9 MB catch-up delta becomes ~47 KB. JSON parsing, schema decoding and render still cost 66–85 ms in these catch-up runs. Brotli cannot remove that work.

## How it works

- Effect's HTTP compression middleware handles dynamic paired-listener responses, using asynchronous `node:zlib` Brotli quality 4, with gzip fallback and standards-based `Accept-Encoding` quality negotiation. It preserves content headers and security headers while setting correct encoding, length and `Vary`.
- Local listener skips compression entirely. Direct huge `/workspace` loopback GET timings show no slowdown (36.4 vs 36.2 ms); page-load medians were 357 vs 390 ms. The latter is a small noisy regression signal and supports the deliberate opt-out.
- Vite creates immutable `.br` and `.gz` variants for JS/CSS bundles once during build. The handler serves those files, rather than recompressing every asset request. The build embeds these sidecars into the Bun standalone binary alongside original assets.
- 204, empty/small/error responses, images, fonts and pair-code responses remain uncompressed. Pairing's Set-Cookie response is empty. No compression is applied to `/pair-code` (only the non-paired listener exposes that route).

## Risks and tradeoffs

- BREACH-style attacks need a secret and attacker-controlled text to influence the same compressed response, plus a way to compare compressed lengths. The paired JSON responses contain workspace data and change history, but no session secret or pairing code; the session cookie is a request header and the response that sets it is an empty 303. Origin validation and Strict cookies prevent a hostile site from making credentialed cross-site writes. An already-paired or compromised client can read the workspace regardless, so response compression does not create a new secret oracle there. Continue to keep credentials out of workspace bodies.
- Concurrent huge paired reads consume CPU and memory on the host. At 16 concurrent huge reads, total completion was 638 ms vs 574 ms uncompressed; peak RSS sampled at 1.68 GB vs 1.23 GB. This is a real cost; compression is suitable for the phone's bandwidth-constrained path, but concurrency stress warrants caution.
- The loopback page timing (n=7) leaned 33 ms slower after the build adds `.br`/`.gz` sidecars, but direct API measurements and downloaded bytes stayed identical. This may be noise; repeat on target hardware before claiming no effect to all local startup paths.
- Browser-network emulation and the test TLS proxy approximate a phone over Tailscale Serve; they do not measure real tailnet conditions or physical mobile CPU/battery.

## How it was tested

- `pnpm check`, `pnpm test`, `pnpm spock`, `pnpm build`
- `pnpm smoke`, `pnpm smoke:sync`, `pnpm smoke:phone`, `pnpm smoke:stress`
- `pnpm build:binary`, `pnpm smoke:binary` (Bun 1.4.5)
- New unit tests cover `q=0`, wildcard/quality preferences, Brotli/gzip/plain negotiation, decoded-body equality, content length, `Vary`, security headers, 204 and failure bodies, local opt-out, and clients disconnecting during concurrent compression. Phone and standalone smoke tests verify HTTPS and embedded compressed assets.
- Bench scripts in `/private/var/folders/_f/yb2trsh50c1gv2dpybhtbw7r0000gn/T/opencode/10wh/compress/`; timing runs used `lockf -k ../bench.lock node ...` and interleaved main/branch.

## Limits of the evidence

- It is one Mac and synthetic browser throttling, not a fleet sample. Small and typical browser cases have 5 runs, LTE catch-up has 6, slow catch-up has 3. Huge slow was only run once due to the time budget.
- Concurrent stress used synthetic huge reads. Compression trades host CPU/RSS for bytes; production concurrency and phone bandwidth vary.
- No physical phone or actual tailnet link was benchmarked. The disposable HTTPS phone smoke verifies behavior, not real-world throughput.

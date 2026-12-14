Keep both edits when the phone tries to save a stale paragraph. If the laptop saves first, what should you see when the phone reconnects?

## Two devices, one paragraph

Your notebook contains the sentence “Cache entries expire after 10 minutes.” Both devices have downloaded this paragraph with the same entity tag, `"v1"`.

On the train, you change the expiry to 30 minutes on your offline phone. Later, you open the laptop and change the expiry to 5 minutes.

```mermaid
sequenceDiagram
    participant Phone
    participant Server
    participant Laptop
    Phone->>Phone: Save 30 minutes offline
    Laptop->>Server: PUT 5 minutes with If-Match v1
    Server-->>Laptop: 200 OK with ETag v2
    Phone->>Server: PUT 30 minutes with If-Match v1
    Server-->>Phone: 412 Precondition Failed
```

The server accepts the laptop edit and assigns `"v2"`. The phone still carries `"v1"` because it never saw that edit.

[RFC 9110 §13.1.1](https://www.rfc-editor.org/rfc/rfc9110.html#section-13.1.1) requires strong comparison for `If-Match`. When the tags differ, the server must prevent the write and can return `412 Precondition Failed`.

## Who gets to decide?

| Strategy | Result | Cost |
|---|---|---|
| Last write wins | 30 minutes | Laptop edit disappears |
| Reject and discard | 5 minutes | Phone edit disappears |
| Preserve both | Pending decision | Manual review |

After receiving the rejection, the phone fetches the current paragraph and displays both versions. You choose which expiry reflects your intent.

```typescript
type SaveResult =
  | { kind: "saved", etag: string }
  | { kind: "offline", draft: string }
  | { kind: "conflict", local: string,
      remote: string, etag: string }
```

The conflict state carries everything needed to render a comparison and submit your choice. The interface can reserve its synced indicator for the `saved` state.

## The dangerous retry

Suppose the phone automatically retries its original edit with the newly fetched tag. The server accepts it, silently erasing the laptop edit despite both requests using `If-Match`.

**Design exercise.** Sketch a conflict screen with three actions that let you keep either version or write a replacement, then decide which entity tag each write should carry.

---

Could the notebook resolve some conflicts automatically?

Yes, if it retains the original paragraph alongside both edits. A three-way merge can identify changes that affect independent parts of the text.

Changing the expiry and correcting a spelling mistake could coexist. Changing the same expiry to two different values still needs your judgment.
import { ImageDown, ImageOff } from "lucide-react";
import { useState } from "react";

import { imagePath } from "../../domain/markdown.ts";

import "./image.css";

// A project path loads through the host. An HTTPS address waits for the reader. Nothing else loads.
function source(src: string) {
  if (URL.canParse(src)) {
    const url = new URL(src);
    return url.protocol === "https:"
      ? { src: url.href, host: url.hostname }
      : undefined;
  }
  if (!src || src.startsWith("/")) return;
  return { src: "/image?path=" + encodeURIComponent(imagePath(src)) };
}

export default function InlineImage({
  src = "",
  alt = "",
  title,
}: {
  src?: string | undefined;
  alt?: string | undefined;
  title?: string | undefined;
}) {
  const image = source(src);
  // Both remember the address they apply to, so an edited address starts over.
  const [allowed, allow] = useState("");
  const [failed, fail] = useState("");
  if (!image || failed === src)
    return (
      <span className="image" title={src || undefined}>
        <ImageOff />
        {alt ? alt + " (image unavailable)" : "Image unavailable"}
      </span>
    );
  if (image.host && allowed !== src)
    return (
      <button
        type="button"
        className="image"
        title={image.src}
        onClick={(e) => {
          // A linked image must not follow its link when the reader asks to see it.
          e.preventDefault();
          allow(src);
        }}
      >
        <ImageDown />
        {alt || "Image"}
        <small>Load from {image.host}</small>
      </button>
    );
  return (
    <img
      className="image"
      src={image.src}
      alt={alt}
      title={title}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => fail(src)}
    />
  );
}

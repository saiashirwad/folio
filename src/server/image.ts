import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { isAbsolute, join, normalize, relative, sep } from "node:path";

import { Data, Effect } from "effect";

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const notRaster = "Not a PNG, JPEG, GIF or WebP image";
class ImageError extends Data.TaggedError("ImageError")<{
  message: string;
  cause?: unknown;
}> {}
const failure = (message: string) => Effect.fail(new ImageError({ message }));
const attempt = <A>(io: () => Promise<A>, message: string) =>
  Effect.tryPromise({
    try: io,
    catch: (cause) => new ImageError({ message, cause }),
  });
const leaves = (path: string) =>
  isAbsolute(path) || path.split(sep)[0] === "..";

// The bytes decide the type. SVG and other markup never match.
function rasterType(body: Buffer) {
  const head = body.toString("latin1", 0, 12);
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (/^GIF8[79]a/.test(head)) return "image/gif";
  if (/^RIFF.{4}WEBP/s.test(head)) return "image/webp";
}

/** Reads a raster image by its path relative to the project. Symlinks may not lead out of the project. */
export const readImage = (
  project: string,
  path: string
): Effect.Effect<{ body: Uint8Array; type: string }, Error> =>
  Effect.gen(function* () {
    const name = normalize(path);
    if (leaves(name) || !/\.(png|jpe?g|gif|webp)$/i.test(name))
      return yield* failure("Not a project image path");
    const root = yield* attempt(() => realpath(project), "Project not found");
    const real = yield* attempt(
      () => realpath(join(root, name)),
      "Image not found"
    );
    if (leaves(relative(root, real)))
      return yield* failure("Image is outside the project");
    return yield* Effect.acquireUseRelease(
      // The resolved path must still be a plain file when opened. A pipe must not block the open.
      attempt(
        () =>
          open(
            real,
            constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
          ),
        "Image not found"
      ),
      (file) =>
        Effect.gen(function* () {
          const stat = yield* attempt(() => file.stat(), "Image not found");
          if (!stat.isFile()) return yield* failure(notRaster);
          if (stat.size > MAX_IMAGE_BYTES)
            return yield* failure(
              "Image is larger than " + MAX_IMAGE_BYTES / 2 ** 20 + " MB"
            );
          const { buffer, bytesRead } = yield* attempt(
            () => file.read(Buffer.allocUnsafe(stat.size), 0, stat.size, 0),
            "Image not found"
          );
          const body = buffer.subarray(0, bytesRead);
          const type = rasterType(body);
          if (!type) return yield* failure(notRaster);
          return { body, type };
        }),
      (file) => Effect.promise(() => file.close())
    );
  });

import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Effect } from "effect";
import { MAX_IMAGE_BYTES, readImage } from "../src/server/image.ts";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const gif = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  "base64",
);
const jpeg = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46,
]);
const webp = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.from([4, 0, 0, 0]),
  Buffer.from("WEBP"),
]);
const svg =
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';

// A real project directory beside a file the project must never serve.
const root = realpathSync(mkdtempSync(join(tmpdir(), "folio-image-")));
const project = join(root, "project");
mkdirSync(join(project, "docs", ".hidden"), { recursive: true });
writeFileSync(join(root, "outside.png"), png);
after(() => rmSync(root, { recursive: true, force: true }));

const put = (path: string, content: string | Uint8Array) =>
  writeFileSync(join(project, path), content);
const read = (path: string) => Effect.runPromise(readImage(project, path));
const refusal = async (path: string) =>
  (await Effect.runPromise(Effect.flip(readImage(project, path)))).message;

test("raster files inside the project load with a type taken from their bytes", async () => {
  put("a.png", png);
  put("docs/photo.JPG", jpeg);
  put("docs/.hidden/anim.gif", gif);
  put("docs/pic.webp", webp);
  put("mislabeled.png", gif);
  const shot = await read("a.png");
  assert.equal(shot.type, "image/png");
  assert.deepEqual(Buffer.from(shot.body), png);
  assert.equal((await read("./docs/photo.JPG")).type, "image/jpeg");
  assert.equal((await read("docs/.hidden/anim.gif")).type, "image/gif");
  assert.equal((await read("docs/../docs/pic.webp")).type, "image/webp");
  assert.equal((await read("mislabeled.png")).type, "image/gif");
});

test("paths that leave the project or name another file type are refused", async () => {
  for (const path of [
    "../outside.png",
    "docs/../../outside.png",
    join(root, "outside.png"),
    join(project, "a.png"),
    "",
    "docs",
  ])
    assert.equal(await refusal(path), "Not a project image path", path);
  assert.equal(await refusal("a\0.png"), "Image not found");
  assert.equal(await refusal("missing.png"), "Image not found");
});

test("symlinks may point inside the project but never out of it", async () => {
  put("target.png", png);
  symlinkSync("target.png", join(project, "inside.png"));
  symlinkSync(join(root, "outside.png"), join(project, "escape.png"));
  symlinkSync(root, join(project, "up"));
  assert.equal((await read("inside.png")).type, "image/png");
  assert.equal(await refusal("escape.png"), "Image is outside the project");
  assert.equal(await refusal("up/outside.png"), "Image is outside the project");
});

test("vector, text and disguised files are refused", async () => {
  put("logo.svg", svg);
  put("disguised.png", svg);
  put("notes.png", "API_KEY=secret");
  put("empty.png", "");
  put(".env", "API_KEY=secret");
  mkdirSync(join(project, "folder.png"));
  symlinkSync(".env", join(project, "secret.png"));
  for (const path of ["logo.svg", ".env", "a.png.txt"])
    assert.equal(await refusal(path), "Not a project image path", path);
  for (const path of [
    "disguised.png",
    "notes.png",
    "empty.png",
    "folder.png",
    "secret.png",
  ])
    assert.equal(
      await refusal(path),
      "Not a PNG, JPEG, GIF or WebP image",
      path,
    );
});

test("an image may fill the size limit but not exceed it", async () => {
  put("limit.png", png);
  truncateSync(join(project, "limit.png"), MAX_IMAGE_BYTES);
  assert.equal((await read("limit.png")).body.length, MAX_IMAGE_BYTES);
  truncateSync(join(project, "limit.png"), MAX_IMAGE_BYTES + 1);
  assert.equal(await refusal("limit.png"), "Image is larger than 10 MB");
});

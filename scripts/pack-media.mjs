// Packs media/ into one JSON file, so the demo is a single page that needs no server.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const files = {};
for (const name of readdirSync("media").toSorted()) {
  const data = readFileSync(`media/${name}`);
  files[name] = name.endsWith(".m3u8")
    ? { text: data.toString() }
    : { b64: data.toString("base64") };
}
writeFileSync("src/assets.json", JSON.stringify(files));

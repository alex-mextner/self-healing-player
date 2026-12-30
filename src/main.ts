import Hls, { type LoaderCallbacks, type LoaderConfiguration, type LoaderContext } from "hls.js";
import assets from "./assets.json";
import { broken, HealingVideo, PlayerEvent, type PlayerState, type Step } from "./healing-video";

const files = new Map<string, { text?: string; b64?: string }>(Object.entries(assets));
const raw = (n: string) => Uint8Array.from(atob(files.get(n)?.b64 ?? ""), (c) => c.charCodeAt(0));
function $(id: string) {
  const el = document.getElementById(id);
  if (!el) throw new Error(`No #${id} on the page`);
  return el;
}
const damaged = new Set<Step>();
/** Number of the first damaged segment. */
let damagedFrom = 0;

/**
 * Simulates a decoder that cannot handle the codec.
 *
 * An .m4s segment is a piece of MP4 made of boxes. "moof" says where each frame is and when to show
 * it, "mdat" holds the compressed frames. Only mdat is overwritten, so the segment still looks valid
 * and loads normally, and the failure appears only when the browser decodes it.
 */
function damage(name: string, data: Uint8Array) {
  const step = name.startsWith("av1_") ? "av01" : "avc1";
  const segment = /_(\d+)\.m4s$/.exec(name);
  if (!segment || Number(segment[1]) < damagedFrom || !damaged.has(step)) return data;
  const mdat = new TextDecoder("latin1").decode(data).indexOf("mdat");
  if (mdat > 0) data.fill(0xff, mdat + 4);
  return data;
}
class MemoryLoader extends Hls.DefaultConfig.loader {
  load(context: LoaderContext, _c: LoaderConfiguration, cb: LoaderCallbacks<LoaderContext>) {
    this.context = context;
    const name = context.url.split("/").pop() ?? "",
      f = files.get(name),
      s = this.stats,
      t = performance.now();
    // hls.js estimates the network speed from these times and the size, and picks the quality by it.
    s.loading = { start: t, first: t + 20, end: t + 40 };
    setTimeout(() => {
      if (s.aborted) return;
      if (!f) return cb.onError({ code: 404, text: "Not found" }, context, null, s);
      const data = f.text ?? damage(name, raw(name)).buffer;
      s.loaded = s.total = typeof data === "string" ? data.length : data.byteLength;
      cb.onSuccess({ url: context.url, data, code: 200 }, s, context, null);
    }, 40);
  }
}
const source = {
  hls: "https://media.invalid/master.m3u8",
  mp4: URL.createObjectURL(new Blob([raw("fallback.mp4")], { type: "video/mp4" })),
  config: { loader: MemoryLoader },
};
const names = { av01: "HLS, AV1", avc1: "HLS, H.264", mp4: "Plain MP4" } satisfies Record<
  Step,
  string
>;

function mount(id: string, heal: boolean) {
  const p = new HealingVideo();
  p.setAttribute("poster", `data:image/jpeg;base64,${files.get("poster.jpg")?.b64}`);
  p.source = source;
  p.heal = heal;
  const log = $(`${id}-log`),
    msg = $(`${id}-msg`),
    tap = $(`${id}-tap`);
  p.addEventListener("player", (e) => {
    if (!(e instanceof PlayerEvent)) return;
    const { state, step, detail, ms } = e;
    const n = step ? names[step] : "";
    const text = {
      try: `Trying ${n}`,
      playing: `Playing ${n}`,
      waiting: `Connection lost, ${detail}`,
      blocked: "Autoplay is blocked",
      fail: `${n} failed: ${detail}`,
      gaveup: `Stopped: ${detail}`,
    } satisfies Record<PlayerState, string>;
    const li = document.createElement("li");
    li.className = state;
    li.textContent = `${(ms / 1000).toFixed(1)} s  ${text[state]}`;
    log.append(li);
    // "waiting" and "fail" come in the middle of an attempt and must not remove the button.
    if (state === "waiting" || state === "fail") return;
    tap.hidden = state !== "blocked";
    msg.hidden = state !== "gaveup";
    msg.textContent =
      detail === "no connection" ? "No connection. Try again later." : "Unable to play video.";
  });
  tap.addEventListener("click", () => p.resume());
  $(id).prepend(p);
  return () => {
    log.replaceChildren();
    msg.hidden = true;
    p.start();
  };
}
const plain = mount("plain", false),
  heal = mount("heal", true);
const run = () => {
  plain();
  heal();
};
document.querySelectorAll<HTMLInputElement>("[name=fault]").forEach((r) =>
  r.addEventListener("change", () => {
    damaged.clear();
    broken.clear();
    if (r.value !== "none") damaged.add("av01");
    if (r.value === "both") damaged.add("avc1");
    damagedFrom = r.value === "later" ? 2 : 0;
    run();
  }),
);
$("play").addEventListener("click", () => {
  broken.clear();
  run();
});
$("next").addEventListener("click", run);
damaged.add("av01");

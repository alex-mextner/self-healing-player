import Hls from "hls.js";

/**
 * What the player tries, in order. A step is skipped once its codec has failed on this device.
 *
 * "av01" and "avc1" are the codec names an HLS playlist uses for AV1 and H.264. AV1 files are
 * smaller, but many devices cannot decode it. H.264 plays almost everywhere. "mp4" is one ordinary
 * file: no quality switching, but no HLS code that could fail either.
 */
const steps = ["av01", "avc1", "mp4"] as const;
export type Step = (typeof steps)[number];

/** Codecs that failed on this device, shared by every player on the page. */
export const broken = new Set<Step>();

export interface Source {
  /** Master playlist (.m3u8): a text file that lists the same video in several codecs and qualities. */
  hls: string;
  mp4: string;
  /** Replaces how hls.js downloads playlists and segments. */
  loader?: typeof Hls.DefaultConfig.loader;
}

/** Tells the page what the player is doing and how long it took. */
export class PlayerEvent extends Event {
  constructor(
    readonly state: "try" | "playing" | "fail" | "gaveup",
    readonly step: Step | undefined,
    readonly detail: string,
    readonly ms: number,
  ) {
    super("player");
  }
}

/**
 * <healing-video>: starts the best stream, watches for real frames, and moves on when there are none.
 * Set `heal = false` to get an ordinary player that gives up.
 */
export class HealingVideo extends HTMLElement {
  source!: Source;
  heal = true;
  /** How long we wait for a frame once data is in the buffer. */
  patience = 1200;
  #video = document.createElement("video");
  #hls?: Hls;
  #timer = 0;
  #step?: Step;
  #t0 = 0;

  connectedCallback() {
    if (this.#video.isConnected) return;
    Object.assign(this.#video, {
      muted: true,
      playsInline: true,
      loop: true,
      poster: this.getAttribute("poster") ?? "",
    });
    this.#video.addEventListener("error", () => {
      // Code 3 is MEDIA_ERR_DECODE: the data arrived, but the decoder rejected it.
      if (this.#video.src || this.#hls)
        this.#fail(this.#video.error?.code === 3 ? "cannot decode the picture" : "media error");
    });
    this.append(this.#video);
  }
  disconnectedCallback() {
    this.stop();
  }

  start() {
    this.stop();
    this.#t0 = performance.now();
    this.#next(0);
  }
  stop() {
    clearInterval(this.#timer);
    this.#step = undefined;
    this.#hls?.destroy();
    this.#hls = undefined;
    this.#video.removeAttribute("src");
    this.#video.load();
  }
  #say(state: PlayerEvent["state"], detail = "") {
    this.dispatchEvent(
      new PlayerEvent(state, this.#step, detail, Math.round(performance.now() - this.#t0)),
    );
  }
  #next(at: number) {
    const step = steps.find((s) => !this.heal || !broken.has(s));
    if (!step) return this.#say("gaveup");
    this.#step = step;
    this.#say("try");
    if (step === "mp4" || !Hls.isSupported()) this.#video.src = this.source.mp4;
    else this.#open(step, at);
    if (at)
      this.#video.addEventListener(
        "loadedmetadata",
        () => {
          this.#video.currentTime = at;
        },
        { once: true },
      );
    this.#video.play().catch(() => {});
    this.#watch();
  }
  #open(step: Step, at: number) {
    // Safari and Chrome 142+ can open a playlist by themselves, but then the page cannot choose the
    // codec. hls.js downloads the segments, a few seconds of video each, and feeds them to <video>
    // through Media Source Extensions, so the choice stays with us.
    const hls = (this.#hls = new Hls({
      ...(this.source.loader && { loader: this.source.loader }),
      enableWorker: false,
      // -1 lets hls.js choose: the beginning of a recording, the live edge of a broadcast.
      startPosition: at || -1,
      // Seconds to download ahead. The default is 30, too much for a short clip people may skip.
      maxBufferLength: 6,
    }));
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      // A "level" is one version of the video: a codec, a resolution and a bitrate. hls.js moves
      // between levels as the network changes, so leaving only one codec keeps it off the broken one.
      // videoCodec looks like "avc1.4d4015": the codec, then what the decoder must support.
      const wrong = hls.levels
        .map((l, i) => (l.videoCodec?.startsWith(step) ? -1 : i))
        .filter((i) => i >= 0);
      if (wrong.length === hls.levels.length) return this.#fail("no such codec");
      for (const i of wrong.toReversed()) hls.removeLevel(i);
    });
    hls.on(Hls.Events.ERROR, (_e, d) => {
      // hls.js retries non-fatal errors itself. A bad network is not a bad codec, so it must not
      // switch the codec either.
      if (d.fatal && d.type !== Hls.ErrorTypes.NETWORK_ERROR) this.#fail(d.details);
    });
    hls.loadSource(this.source.hls);
    hls.attachMedia(this.#video);
  }
  /** "play" can succeed on a black screen, so only decoded frames count. */
  #watch() {
    clearInterval(this.#timer);
    let since = 0;
    this.#timer = window.setInterval(() => {
      const v = this.#video,
        q = v.getVideoPlaybackQuality();
      if (q.totalVideoFrames - q.droppedVideoFrames > 2 && v.currentTime > 0) {
        clearInterval(this.#timer);
        return this.#say("playing");
      }
      // Nothing downloaded yet: this is a slow network, and the codec is not to blame.
      if (!v.buffered.length) return void (since = 0);
      since ||= performance.now();
      if (performance.now() - since > this.patience) this.#fail("data arrived, but no picture");
    }, 50);
  }
  #fail(why: string) {
    if (!this.#step) return;
    // Every version of the video shares one timeline, so the next one can continue from here.
    const at = this.#video.currentTime,
      step = this.#step;
    this.#say("fail", why);
    this.stop();
    if (!this.heal) return this.#say("gaveup");
    broken.add(step);
    // Leave the failing event handler before the next try.
    setTimeout(() => this.#next(at), 0);
  }
}
if (!customElements.get("healing-video")) customElements.define("healing-video", HealingVideo);

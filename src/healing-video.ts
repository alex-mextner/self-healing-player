import Hls, { type HlsConfig, type Level } from "hls.js";

/**
 * What the player tries, in order. A step is skipped once its codec has failed on this device.
 *
 * "av01" and "avc1" are the codec names an HLS playlist uses for AV1 and H.264. AV1 files are
 * smaller, but many devices cannot decode it. H.264 plays almost everywhere. "mp4" is one ordinary
 * file: no quality switching, but no HLS code that could fail either.
 */
const steps = ["av01", "avc1", "mp4"] as const;
export type Step = (typeof steps)[number];

/**
 * Codecs that failed on this device, shared by every player on the page. Kept until reload: a browser
 * update can fix a codec, so remembering it for longer would need an expiry date.
 */
export const broken = new Set<Step>();

export interface Source {
  /** Master playlist (.m3u8): a text file that lists the same video in several codecs and qualities. */
  hls: string;
  mp4: string;
  /** Extra hls.js settings, such as a custom loader. */
  config?: Partial<HlsConfig>;
}

/**
 * - `try`: opening a version of the video
 * - `playing`: the first frames are on screen
 * - `waiting`: the connection is lost, the player will try again
 * - `blocked`: the browser wants a tap before it plays, call `resume()` from a click
 * - `fail`: this version does not work
 * - `gaveup`: nothing left to try
 */
export type PlayerState = "try" | "playing" | "waiting" | "blocked" | "fail" | "gaveup";

/** Tells the page what the player is doing and how long it took. */
export class PlayerEvent extends Event {
  constructor(
    readonly state: PlayerState,
    readonly step: Step | undefined,
    readonly detail: string,
    readonly ms: number,
  ) {
    super("player");
  }
}

const maxRetries = 5;

/** Whether this version of the video is in the codec of the step. */
const usesCodec = (level: Level, step: Step) => level.videoCodec?.startsWith(step) ?? false;

/** True when enough has arrived to show the first picture. */
function hasDataAhead(v: HTMLVideoElement) {
  for (let i = 0; i < v.buffered.length; i++) {
    // Streams often start a fraction of a second after zero, hence the tolerance.
    if (v.buffered.start(i) <= v.currentTime + 0.5 && v.buffered.end(i) > v.currentTime + 0.3)
      return true;
  }
  return false;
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
  #step?: Step;
  /** Cancels the listeners and timers of the current attempt, so a late one cannot touch the next. */
  #attempt = new AbortController();
  /** Steps that failed for this video. */
  #tried = new Set<Step>();
  /** Codecs this video added to `broken`. */
  #blamed = new Set<Step>();
  #retries = 0;
  #started = false;
  #t0 = 0;

  connectedCallback() {
    if (this.#video.isConnected) return;
    Object.assign(this.#video, {
      muted: true,
      playsInline: true,
      loop: true,
      poster: this.getAttribute("poster") ?? "",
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
    this.#close();
    this.#tried.clear();
    this.#blamed.clear();
    this.#retries = 0;
  }
  /** Starts a video the browser has blocked. Browsers allow it only inside a click or tap. */
  resume() {
    this.#play(this.#attempt.signal);
  }

  #close() {
    this.#attempt.abort();
    this.#attempt = new AbortController();
    this.#step = undefined;
    this.#hls?.destroy();
    this.#hls = undefined;
    this.#video.removeAttribute("src");
    this.#video.load();
  }
  #say(state: PlayerState, detail = "") {
    this.dispatchEvent(
      new PlayerEvent(state, this.#step, detail, Math.round(performance.now() - this.#t0)),
    );
  }
  #after(ms: number, signal: AbortSignal, run: () => void) {
    const timer = setTimeout(run, ms);
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  }

  #next(at: number, why = "") {
    this.#retries = 0;
    // Old iPhones have no Media Source Extensions, so hls.js cannot work there.
    const possible = Hls.isSupported() ? steps : steps.filter((s) => s === "mp4");
    const step = possible.find((s) => !this.#tried.has(s) && !(this.heal && broken.has(s)));
    if (step) return this.#run(step, at);
    // Every version failed, so the video itself is damaged. Do not hold it against the codecs.
    for (const s of this.#blamed) broken.delete(s);
    this.#say("gaveup", why);
  }
  #run(step: Step, at: number) {
    this.#close();
    this.#step = step;
    this.#started = false;
    const { signal } = this.#attempt;
    this.#say("try");
    // The page may stop or remove the player while it handles any of these events.
    if (signal.aborted) return;
    this.#video.addEventListener("error", () => this.#onVideoError(at), { signal });
    if (at)
      this.#video.addEventListener(
        "loadedmetadata",
        () => {
          this.#video.currentTime = at;
        },
        { once: true, signal },
      );
    if (step === "mp4") this.#video.src = this.source.mp4;
    else this.#open(step, at);
    this.#play(signal);
    this.#watch(signal, at);
  }
  #play(signal: AbortSignal) {
    this.#video.play().catch((e: DOMException) => {
      // Battery saver and browser settings can forbid autoplay. That says nothing about the codec.
      // Other rejections come together with an "error" event, which has more detail.
      if (!signal.aborted && e.name === "NotAllowedError") this.#say("blocked");
    });
  }
  #onVideoError(at: number) {
    const code = this.#video.error?.code;
    if (code === MediaError.MEDIA_ERR_NETWORK) this.#onNetworkError(at);
    else if (code === MediaError.MEDIA_ERR_DECODE)
      this.#fail("cannot decode the picture", at, true);
    else this.#fail("cannot open the video", at, false);
  }

  #open(step: Step, at: number) {
    // Safari and Chrome 142+ can open a playlist by themselves, but then the page cannot choose the
    // codec. hls.js downloads the segments, a few seconds of video each, and feeds them to <video>
    // through Media Source Extensions, so the choice stays with us.
    const hls = (this.#hls = new Hls({
      enableWorker: false,
      // Seconds to download ahead. The default is 30, too much for a short clip people may skip.
      maxBufferLength: 6,
      ...this.source.config,
      // -1 lets hls.js choose: the beginning of a recording, the live edge of a broadcast.
      startPosition: at || -1,
    }));
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      // A "level" is one version of the video: a codec, a resolution and a bitrate. hls.js moves
      // between levels as the network changes, so leaving only one codec keeps it off the broken one.
      // videoCodec looks like "avc1.4d4015": the codec, then what the decoder must support.
      // Either the playlist has no such codec, or hls.js already dropped it because the browser says
      // it cannot play it.
      if (!hls.levels.some((l) => usesCodec(l, step)))
        return this.#fail("no such codec", at, false);
      for (let i = hls.levels.length - 1; i >= 0; i--)
        if (!usesCodec(hls.levels[i], step)) hls.removeLevel(i);
    });
    hls.on(Hls.Events.FRAG_LOADED, () => {
      const recovered = this.#retries > 0 && this.#started;
      this.#retries = 0;
      if (recovered) this.#say("playing");
    });
    hls.on(Hls.Events.ERROR, (_e, d) => {
      // hls.js retries non-fatal errors itself.
      if (!d.fatal) return;
      if (d.type !== Hls.ErrorTypes.NETWORK_ERROR)
        return this.#fail(d.details, at, d.type === Hls.ErrorTypes.MEDIA_ERROR);
      // hls.js also files a playlist it cannot read under network errors, with a successful status.
      const status = d.response?.code ?? 0;
      if (status >= 200 && status < 300) return this.#fail("the playlist is damaged", at, false);
      if (status === 401 || status === 403) return this.#fail("no access to the file", at, false);
      // 404 and the like: the file is not there, and waiting will not bring it back. 408 and 429 mean
      // "try later", as 5xx does.
      const permanent = status >= 400 && status < 500 && status !== 408 && status !== 429;
      if (permanent) return this.#fail("the file is missing", at, false);
      this.#onNetworkError(at);
    });
    hls.loadSource(this.source.hls);
    hls.attachMedia(this.#video);
  }

  /**
   * "play" can succeed on a black screen, so only decoded frames count.
   *
   * This runs until the first picture. Later a still picture proves nothing: a screen recording may
   * hold one frame for seconds. A decoder that fails in the middle reports an error by itself.
   */
  #watch(signal: AbortSignal, at: number) {
    const v = this.#video;
    let since = 0;
    const check = () => {
      const q = v.getVideoPlaybackQuality();
      if (q.totalVideoFrames - q.droppedVideoFrames > 2 && v.currentTime > at) {
        clearInterval(timer);
        this.#started = true;
        this.#retries = 0;
        return this.#say("playing");
      }
      // No frames is normal on pause, during a seek, in a hidden tab, and before the data arrives. In
      // the last case the network is slow, and the codec is not to blame.
      if (v.paused || v.seeking || document.hidden || !hasDataAhead(v)) since = 0;
      else since ||= performance.now();
      if (since && performance.now() - since > this.patience)
        this.#fail("data arrived, but no picture", at, true);
    };
    const timer = setInterval(check, 100);
    signal.addEventListener("abort", () => clearInterval(timer), { once: true });
  }

  #onNetworkError(at: number) {
    const step = this.#step;
    if (!step) return;
    const { signal } = this.#attempt;
    if (!this.heal || this.#retries >= maxRetries) return this.#fail("no connection", at, false);
    this.#retries++;
    this.#say("waiting", `retry ${this.#retries} of ${maxRetries}`);
    if (signal.aborted) return;
    // Retry when the browser says it is online again, or after 1, 2, 4, 8, 8 seconds.
    const wait = new AbortController();
    const retry = () => {
      if (wait.signal.aborted) return;
      wait.abort();
      const hls = this.#hls;
      // With the playlist already loaded, only downloading restarts, and what is buffered keeps playing.
      if (hls?.levels.length) hls.startLoad();
      else this.#run(step, this.#video.currentTime || at);
    };
    signal.addEventListener("abort", () => wait.abort(), { once: true });
    addEventListener("online", retry, { signal: wait.signal });
    this.#after(Math.min(1000 * 2 ** (this.#retries - 1), 8000), wait.signal, retry);
  }

  #fail(why: string, startedAt: number, blameCodec: boolean) {
    const step = this.#step;
    if (!step) return;
    // Every version of the video shares one timeline, so the next one can continue from here.
    // An attempt that dies early is still at zero, and then its own starting point is right.
    const at = this.#video.currentTime || startedAt;
    const { signal } = this.#attempt;
    this.#say("fail", why);
    if (signal.aborted) return;
    this.#tried.add(step);
    if (this.heal && blameCodec && step !== "mp4" && !broken.has(step)) {
      broken.add(step);
      this.#blamed.add(step);
    }
    this.#close();
    if (!this.heal) return this.#say("gaveup", why);
    // Leave the failing event handler before the next try.
    this.#after(0, this.#attempt.signal, () => this.#next(at, why));
  }
}
if (!customElements.get("healing-video")) customElements.define("healing-video", HealingVideo);

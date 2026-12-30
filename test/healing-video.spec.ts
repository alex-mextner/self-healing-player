import { expect, type Page, test } from "@playwright/test";
import type { LoaderCallbacks, LoaderConfiguration, LoaderContext } from "hls.js";
import type { HealingVideo } from "../src/healing-video";

declare global {
  interface Window {
    offline: boolean;
  }
}

const log = (page: Page, id = "heal") => page.locator(`#${id}-log`);
const choose = (page: Page, id: string) => page.locator(id).check({ force: true });
/** Runs in the page with the healing player. */
const withPlayer = (page: Page, run: (p: HealingVideo) => void) =>
  page.locator("#heal healing-video").evaluate(run);

test.beforeEach(async ({ page }) => {
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
});

test("switches to H.264, and the ordinary player stops", async ({ page }) => {
  await page.click("#play");
  await expect(log(page)).toContainText("Playing HLS, H.264");
  await expect(log(page, "plain")).toContainText("Stopped");
});

test("remembers the broken codec for the next video", async ({ page }) => {
  await page.click("#play");
  await expect(log(page)).toContainText("Playing HLS, H.264");
  await page.click("#next");
  await expect(log(page)).toContainText("Playing HLS, H.264");
  await expect(log(page)).not.toContainText("AV1");
});

test("switches in the middle and keeps the position", async ({ page }) => {
  await choose(page, "#f-later");
  await expect(log(page)).toContainText("Playing HLS, AV1");
  await expect(log(page)).toContainText("Playing HLS, H.264", { timeout: 9000 });
  const position = await page.evaluate(
    () => document.querySelector<HTMLVideoElement>("#heal video")?.currentTime,
  );
  expect(position).toBeGreaterThan(3);
});

test("clears the codecs when every version is damaged", async ({ page }) => {
  await choose(page, "#f-both");
  await expect(log(page)).toContainText("Playing Plain MP4");
  await withPlayer(page, (p) => {
    p.source = { ...p.source, mp4: "data:video/mp4;base64,AAAA" };
  });
  await page.click("#play");
  await expect(log(page)).toContainText("Stopped");
  await page.click("#next");
  await expect(log(page)).toContainText("HLS, AV1 failed");
});

test("a missing playlist does not count against the codec", async ({ page }) => {
  await choose(page, "#f-none");
  await withPlayer(page, (p) => {
    p.source = { ...p.source, hls: "https://media.invalid/nothing.m3u8" };
    p.start();
  });
  await expect(log(page)).toContainText("Playing Plain MP4");
  await withPlayer(page, (p) => {
    p.source = { ...p.source, hls: "https://media.invalid/master.m3u8" };
  });
  await page.click("#next");
  await expect(log(page)).toContainText("Playing HLS, AV1");
});

test("waits for the network and keeps the codec", async ({ page }) => {
  await withPlayer(page, (p) => {
    const Loader = p.source.config?.loader;
    if (!Loader) throw new Error("The demo sets a loader");
    window.offline = true;
    const once = {
      maxTimeToFirstByteMs: 9000,
      maxLoadTimeMs: 9000,
      timeoutRetry: null,
      errorRetry: null,
    };
    class OfflineLoader extends Loader {
      override load(
        context: LoaderContext,
        config: LoaderConfiguration,
        callbacks: LoaderCallbacks<LoaderContext>,
      ) {
        if (window.offline) callbacks.onError({ code: 0, text: "" }, context, null, this.stats);
        else super.load(context, config, callbacks);
      }
    }
    p.source = {
      ...p.source,
      config: { manifestLoadPolicy: { default: once }, loader: OfflineLoader },
    };
  });
  await choose(page, "#f-none");
  await expect(log(page)).toContainText("Connection lost");
  await page.evaluate(() => {
    window.offline = false;
    dispatchEvent(new Event("online"));
  });
  await expect(log(page)).toContainText("Playing HLS, AV1");
  await expect(log(page)).not.toContainText("failed");
});

for (const [status, text] of [
  [200, "the playlist is damaged"],
  [403, "no access to the file"],
  [404, "the file is missing"],
] as const) {
  test(`status ${status} moves on without blaming the codec`, async ({ page }) => {
    await page.evaluate((code) => {
      const p = document.querySelector<HealingVideo>("#heal healing-video");
      const Loader = p?.source.config?.loader;
      if (!p || !Loader) throw new Error("The demo sets a loader");
      class FailingLoader extends Loader {
        override load(
          context: LoaderContext,
          _config: LoaderConfiguration,
          callbacks: LoaderCallbacks<LoaderContext>,
        ) {
          const { url } = context;
          if (code === 200)
            callbacks.onSuccess({ url, data: "<html>", code }, this.stats, context, null);
          else callbacks.onError({ code, text: "" }, context, null, this.stats);
        }
      }
      p.source = { ...p.source, config: { loader: FailingLoader } };
    }, status);
    await choose(page, "#f-none");
    await expect(log(page)).toContainText(`HLS, AV1 failed: ${text}`);
    await expect(log(page)).toContainText("Playing Plain MP4");
  });
}

test("blocked autoplay shows a button", async ({ page }) => {
  await page.evaluate(() => {
    const proto = HTMLMediaElement.prototype;
    const play = Object.getOwnPropertyDescriptor(proto, "play") ?? {};
    proto.play = () => Promise.reject(new DOMException("", "NotAllowedError"));
    const allow = () => {
      Object.defineProperty(proto, "play", play);
    };
    document
      .querySelector("#heal-tap")
      ?.addEventListener("click", allow, { capture: true, once: true });
  });
  await choose(page, "#f-none");
  // Longer than the player's patience: a blocked video must not look like a broken codec.
  await page.waitForTimeout(2000);
  await expect(log(page)).toContainText("Autoplay is blocked");
  await expect(log(page)).not.toContainText("failed");
  await page.locator("#heal-tap").press("Enter");
  await expect(log(page)).toContainText("Playing HLS, AV1");
});

test("a pause and scrolling away do not count as a failure", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 300 });
  await choose(page, "#f-none");
  await expect(log(page)).toContainText("Playing HLS, AV1");
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForTimeout(2500);
  await withPlayer(page, (p) => p.querySelector("video")?.pause());
  await page.waitForTimeout(2000);
  await expect(log(page)).not.toContainText("failed");
});

test("nothing happens after the player leaves the page", async ({ page }) => {
  await withPlayer(page, (p) => {
    p.addEventListener("player", (e) => {
      if ("state" in e && e.state === "fail") p.remove();
    });
  });
  await page.click("#play");
  await expect(log(page)).toContainText("failed");
  await page.waitForTimeout(1000);
  await expect(log(page)).not.toContainText("H.264");
});

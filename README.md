# Self-healing video player

A small video web component. When the browser cannot decode a stream, it switches to a version that works.

The case is real: HLS video in AV1 failed in Firefox for Android and was fixed in version 159 ([Mozilla bug 2068878](https://bugzilla.mozilla.org/show_bug.cgi?id=2068878)).

## How it works

1. Try HLS with AV1, then HLS with H.264, then a plain MP4.
2. Count decoded frames at the start. A play call can succeed on a black screen, so it proves nothing.
3. If data arrived but there is no picture for 1.2 seconds, or the decoder reports an error at any moment, move to the next step and continue from the same second.
4. Remember the failed codec, so the next video on the page starts with one that works.

## What does not count as a broken codec

- **No connection or a busy server.** The player waits and tries again, up to five times, then tries the next version.
- **Autoplay is blocked.** The page gets a `player` event with the state `blocked` and can show a button that calls `resume()`.
- **A hidden tab, a pause, a seek or an empty buffer.** No new frames is normal there.
- **A missing or damaged file, or no access.** The player moves on but does not remember the codec.
- **A damaged video.** If every version fails, the video is at fault, and the codecs it marked are cleared.

The player is in `src/healing-video.ts`. The demo page is in `src/main.ts`.

## Run it

    npm install
    npm run dev
    npm test

The tests need Google Chrome: `npx playwright install chrome`.

## Limits

One damaged AV1 file looks the same as a device that cannot play AV1, so after it the page prefers H.264 until reload.

The demo simulates the failure by damaging the video data. It has been tested in desktop Chrome only. The clip is made up.

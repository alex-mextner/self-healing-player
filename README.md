# Self-healing video player

A small video web component. When the browser cannot decode a stream, it switches to a version that works.

The case is real: HLS video in AV1 failed in Firefox for Android and was fixed in version 159 ([Mozilla bug 2068878](https://bugzilla.mozilla.org/show_bug.cgi?id=2068878)).

## How it works

1. Try HLS with AV1, then HLS with H.264, then a plain MP4.
2. Count decoded frames. A play call can succeed on a black screen, so it proves nothing.
3. If data arrived but there is no picture for 1.2 seconds, or the decoder reports an error, move to the next step.
4. Remember the failed codec, so the next video on the page starts with one that works.
5. Never switch codec because of a network error.

The player is in `src/healing-video.ts`. The demo page is in `src/main.ts`.

## Run it

    npm install
    npm run dev

## Limits

The demo simulates the failure by damaging the video data. It has been tested in desktop Chrome only. The clip is made up.

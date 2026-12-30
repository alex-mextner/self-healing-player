import Hls, { type LoaderCallbacks, type LoaderConfiguration, type LoaderContext } from 'hls.js';
import assets from './assets.json';
import { broken, HealingVideo, type Step } from './healing-video';

const files = assets as Record<string, { text?: string; b64?: string }>;
const raw = (n: string) => Uint8Array.from(atob(files[n].b64!), (c) => c.charCodeAt(0));
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const damaged = new Set<Step>();

/** Overwrites the coded picture and keeps the container valid: the browser gets data it cannot decode. */
function damage(name: string, data: Uint8Array) {
  if (name.startsWith('av1_') && name.endsWith('.m4s') && damaged.has('av01')) {
    const mdat = new TextDecoder('latin1').decode(data).indexOf('mdat');
    if (mdat > 0) data.fill(0xff, mdat + 4);
  }
  if (name.startsWith('h264_') && damaged.has('avc1'))
    for (let p = 188 * 3; p < data.length; p += 188) data.fill(0xff, p + 60, p + 188);
  return data;
}
class MemoryLoader extends Hls.DefaultConfig.loader {
  load(context: LoaderContext, _c: LoaderConfiguration, cb: LoaderCallbacks<LoaderContext>) {
    this.context = context;
    const name = context.url.split('/').pop()!, f = files[name], s = this.stats, t = performance.now();
    s.loading = { start: t, first: t + 20, end: t + 40 };
    setTimeout(() => {
      if (s.aborted) return;
      if (!f) return cb.onError({ code: 404, text: 'Not found' }, context, null, s);
      const data = f.text ?? damage(name, raw(name)).buffer;
      s.loaded = s.total = typeof data === 'string' ? data.length : data.byteLength;
      cb.onSuccess({ url: context.url, data, code: 200 }, s, context, null);
    }, 40);
  }
}
const source = { hls: 'https://media.invalid/master.m3u8', mp4: URL.createObjectURL(new Blob([raw('fallback.mp4')], { type: 'video/mp4' })), loader: MemoryLoader };
const names: Record<Step, string> = { av01: 'HLS, AV1', avc1: 'HLS, H.264', mp4: 'Plain MP4' };

function mount(id: string, heal: boolean) {
  const p = document.createElement('healing-video') as HealingVideo;
  p.setAttribute('poster', `data:image/jpeg;base64,${files['poster.jpg'].b64}`);
  p.source = source; p.heal = heal;
  const log = $(`${id}-log`), msg = $(`${id}-msg`);
  p.addEventListener('player', (e) => {
    const { type, step, detail, ms } = (e as CustomEvent).detail as { type: string; step?: Step; detail: string; ms: number };
    const li = document.createElement('li');
    li.className = type;
    const n = step ? names[step] : '';
    li.textContent = `${(ms / 1000).toFixed(1)} s  ${{ try: `Trying ${n}`, playing: `Playing ${n}`, fail: `${n} failed: ${detail}`, gaveup: 'Stopped' }[type]}`;
    log.append(li);
    if (type === 'gaveup') { msg.textContent = 'Unable to play video. Please refresh.'; msg.hidden = false; }
  });
  $(id).prepend(p);
  return () => { log.replaceChildren(); msg.hidden = true; p.start(); };
}
const plain = mount('plain', false), heal = mount('heal', true);
const run = () => { plain(); heal(); };
document.querySelectorAll<HTMLInputElement>('[name=fault]').forEach((r) => (r.onchange = () => {
  damaged.clear(); broken.clear();
  if (r.value !== 'none') damaged.add('av01');
  if (r.value === 'both') damaged.add('avc1');
  run();
}));
$('play').onclick = () => { broken.clear(); run(); };
$('next').onclick = run;
damaged.add('av01');

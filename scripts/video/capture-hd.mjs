// Copy of the explainer skill's capture.mjs with one change: CAPTURE_SCALE lays the page out smaller and
// renders it at full size, so screen text stays readable in a 1080p video.
// capture: record a product demo by driving the real app, frame by frame over CDP.
//
//   node capture.mjs <shots.mjs> [--out DIR] [--fps 30] [--rate 0.25] [--size 1920x1080]
//
// The shot list is an ES module whose default export is `async cam => { ... }`. Each cam call
// adds frames on a virtual clock, so the output is constant-fps however slowly the screenshots
// come back:
//   cam.page                  the Playwright page, for unrecorded setup such as a login
//   cam.check                 optional `async page => {}`, run after every goto and click; throw
//                             from it to stop the capture (a guard on which page is on screen)
//   cam.record(on)            start or stop recording (it starts off)
//   cam.goto(url, hold)       navigate, then hold
//   cam.click(selector, hold) click, then hold while the page reacts
//   cam.hold(seconds)         keep shooting; CSS and Web Animations run at --rate speed, so
//                             transitions are oversampled instead of skipped
//   cam.scroll(dy, seconds)   eased scroll stepped one frame at a time, so every frame moves
// Writes capture.mp4 and capture.json (scroll windows plus a repeated-frame count for each) to
// --out (capture.sh always passes one): the shot list's stem, or its directory when the
// file is shots.mjs. Playwright's own recorder drops frames under load, so this does not use it.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
// EXPLAINER_TOOLS: the explainer toolkit's tools directory, which provides the Playwright runtime.
const { die, loadPlaywright, run, slugFor, videosDir } = await import(pathToFileURL(path.join(process.env.EXPLAINER_TOOLS || die0(), 'runtime.mjs')).href);
function die0() { console.error('set EXPLAINER_TOOLS to the explainer tools directory'); process.exit(2); }

const USAGE = 'usage: capture.mjs <shots.mjs> [--out DIR] [--fps N] [--rate R] [--size WxH]';
const argv = process.argv.slice(2);
let shots, out, fps = 30, rate = 0.25, size = '1920x1080';
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--out') out = argv[++i];
  else if (a === '--fps') fps = Number(argv[++i]);
  else if (a === '--rate') rate = Number(argv[++i]);
  else if (a === '--size') size = argv[++i];
  else if (a === '-h' || a === '--help') { console.log(USAGE); process.exit(0); }
  else if (!a.startsWith('--') && !shots) shots = path.resolve(a);
  else die(`unknown argument ${a}\n${USAGE}`, 2);
}
if (!shots || !fs.existsSync(shots)) die(USAGE, 2);
if (!(fps > 0 && rate > 0 && rate <= 1)) die('--fps must be > 0 and --rate in (0, 1]', 2);
// yuv420p needs even dimensions; catch that now rather than after the whole capture.
const [W, H] = /^\d+x\d+$/.test(size) ? size.split('x').map(Number) : [];
if (!(W > 0 && H > 0 && W % 2 === 0 && H % 2 === 0)) die('--size must be WxH with even positive integers', 2);
const slug = path.basename(shots) === 'shots.mjs' ? path.basename(path.dirname(shots)) : slugFor(shots);
out = path.resolve(out || videosDir(slug));
const framesDir = path.join(out, 'frames');
fs.rmSync(framesDir, { recursive: true, force: true });
fs.mkdirSync(framesDir, { recursive: true });

const { chromium } = loadPlaywright();
const browser = await chromium.launch();
const S = Number(process.env.CAPTURE_SCALE || 1); // render at WxH, lay out at WxH/S, so text is S times larger
const page = await browser.newPage({ viewport: { width: Math.round(W / S), height: Math.round(H / S) }, deviceScaleFactor: S });
const cdp = await page.context().newCDPSession(page);
await cdp.send('Animation.enable');

// Each shot is stamped with the virtual time it was taken; it stays on screen until the next.
const frames = [], scrolls = [];
let recording = false, vt = 0;
async function shoot(scrollY = null) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 92, optimizeForSpeed: true });
  const buf = Buffer.from(data, 'base64');
  const file = path.join(framesDir, `${String(frames.length).padStart(6, '0')}.jpg`);
  fs.writeFileSync(file, buf);
  frames.push({ file, t: vt, scrollY, md5: crypto.createHash('md5').update(buf).digest('hex') });
}
const setRate = r => cdp.send('Animation.setPlaybackRate', { playbackRate: r });
// Cubic in-out with a 15% linear floor: a pure ease starts and ends with sub-pixel steps that
// round to the same scroll position, which reads as a stall.
const easeInOut = x => 0.15 * x + 0.85 * (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

const cam = {
  page,
  check: null,
  async record(on = true) { recording = on; },
  async hold(seconds) {
    if (!recording) return page.waitForTimeout(seconds * 1000);
    // Slow the page's animation clock; each shot advances virtual time by the wall time it took
    // times the rate. The hold ends on the frame grid, so later scroll shots map 1:1 onto frames.
    await setRate(rate);
    const end = Math.round((vt + seconds) * fps) / fps;
    while (end - vt > 1e-9) {
      const before = performance.now();
      await shoot();
      vt = Math.min(end, vt + ((performance.now() - before) / 1000) * rate);
    }
    vt = end;
    await setRate(1);
  },
  async goto(url, hold = 1) {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await cam.check?.(page);
    await cam.hold(hold);
  },
  async click(selector, hold = 1) {
    // Slow the clock first, so a transition the click starts is not half over before the hold.
    if (recording) await setRate(rate);
    await page.click(selector);
    await page.waitForLoadState('domcontentloaded');
    await cam.check?.(page);
    await cam.hold(hold);
  },
  async scroll(dy, seconds) {
    const { y0, max } = await page.evaluate(() => {
      document.documentElement.style.scrollBehavior = 'auto';
      return { y0: window.scrollY, max: document.documentElement.scrollHeight - window.innerHeight };
    });
    const to = Math.max(0, Math.min(max, y0 + dy));
    if (to !== y0 + dy) process.stderr.write(`capture: scroll clamped to ${to - y0}px (page ends)\n`);
    const n = Math.max(1, Math.round(seconds * fps)), from = frames.length, from_s = vt;
    for (let i = 1; i <= n; i++) {
      const y = Math.round(y0 + (to - y0) * easeInOut(i / n));
      await page.evaluate(y => window.scrollTo(0, y), y);
      if (recording) { await shoot(y); vt += 1 / fps; }
    }
    if (recording) scrolls.push({ from, to: frames.length - 1, from_s, asked_px: dy, moved_px: to - y0 });
  },
};

const t0 = performance.now();
try {
  await (await import(pathToFileURL(shots).href)).default(cam);
} finally {
  await browser.close();
}
if (!frames.length) die('the shot list recorded no frames (call cam.record() first)');

// The concat demuxer turns per-shot durations into timestamps; fps= then resamples to a
// constant rate. Its last entry is repeated so the final duration is honoured.
const list = path.join(out, 'frames.ffconcat');
const quote = f => `'${f.replace(/'/g, "'\\''")}'`;
const dur = i => (i + 1 < frames.length ? frames[i + 1].t : vt) - frames[i].t;
fs.writeFileSync(list, ['ffconcat version 1.0',
  ...frames.flatMap((f, i) => [`file ${quote(f.file)}`, `duration ${dur(i).toFixed(6)}`]),
  `file ${quote(frames[frames.length - 1].file)}`].join('\n') + '\n');
const video = path.join(out, 'capture.mp4');
await run('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list,
  '-vf', `fps=${fps},format=yuv420p`, '-c:v', 'libx264', '-crf', '18', '-movflags', '+faststart', video]);

// A dropped step shows as two identical shots where the scroll position was meant to change.
// This checks the shots before encoding; the 1:1 frame grid carries the result into capture.mp4.
const windows = scrolls.map(s => {
  let repeated = 0;
  for (let i = s.from + 1; i <= s.to; i++) {
    if (frames[i].scrollY !== frames[i - 1].scrollY && frames[i].md5 === frames[i - 1].md5) repeated++;
  }
  return { from_s: +s.from_s.toFixed(3), frames: s.to - s.from + 1, repeated, asked_px: s.asked_px, moved_px: s.moved_px };
});
const report = { video, fps, rate, size, frames_shot: frames.length, duration_s: +vt.toFixed(3),
  wall_s: +((performance.now() - t0) / 1000).toFixed(1), scrolls: windows };
fs.writeFileSync(path.join(out, 'capture.json'), JSON.stringify(report, null, 2) + '\n');
fs.rmSync(framesDir, { recursive: true, force: true });
fs.rmSync(list);
console.log(`capture: ${frames.length} shots, ${report.duration_s}s at ${fps}fps in ${report.wall_s}s wall — ${video}`);
const bad = windows.filter(w => w.repeated);
if (bad.length) { console.log(`capture: repeated frames inside ${bad.length} scroll(s) — see capture.json`); process.exit(1); }

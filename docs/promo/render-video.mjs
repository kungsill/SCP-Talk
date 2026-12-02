// Render video.html frame by frame into an MP4 (H.264, 1920x1080, 30 fps) with ffmpeg.
//   node render-video.mjs           full video  -> out/SCP-Talk-presentation.mp4
//   node render-video.mjs --stills  one still per scene -> out/stills/ (layout check)
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { chromium } from './lib.mjs';

const FPS = 30;
const OUT = 'C:/SCPTalk/docs/promo/out';
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
mkdirSync(OUT + '/stills', { recursive: true });

const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
await p.goto('file:///C:/SCPTalk/docs/promo/video.html');
await p.evaluate(() => document.fonts.ready);
await p.waitForTimeout(1000);
const total = await p.evaluate(() => window.TOTAL);

if (process.argv.includes('--stills')) {
  const marks = await p.evaluate(() => [...document.querySelectorAll('.scene')].map((s) => s._start + s._dur - 0.9));
  for (const [i, t] of marks.entries()) {
    await p.evaluate((t) => window.render(t), t);
    await p.screenshot({ path: `${OUT}/stills/s${String(i + 1).padStart(2, '0')}.png` });
  }
  console.log('stills', marks.length, 'total', total.toFixed(1) + 's');
} else {
  const ff = spawn(FFMPEG, ['-y', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-',
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
    `${OUT}/SCP-Talk-presentation.mp4`], { stdio: ['pipe', 'ignore', 'inherit'] });
  const frames = Math.ceil(total * FPS);
  for (let i = 0; i < frames; i++) {
    await p.evaluate((t) => window.render(t), i / FPS);
    const jpg = await p.screenshot({ type: 'jpeg', quality: 95 });
    if (!ff.stdin.write(jpg)) await new Promise((r) => ff.stdin.once('drain', r));
    if (i % 150 === 0) console.log(`frame ${i}/${frames}`);
  }
  ff.stdin.end();
  await new Promise((r) => ff.on('close', r));
  console.log('done', (frames / FPS).toFixed(1) + 's');
}
await b.close();

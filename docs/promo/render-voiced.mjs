// Thai narrated version: stretches each scene to fit its voice clip, renders the frames,
// lays the clips on the timeline and writes subtitles.
//   Input : out/voice/s01.mp3 ... s15.mp3 (or .wav), one per scene, from any source
//           (make-voice.py for synthesized speech, or a person's recordings with the same names)
//   Output: out/SCP-Talk-presentation-th.mp4 and out/SCP-Talk-presentation-th.th_TH.srt
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from './lib.mjs';

const FPS = 30;
const DIR = 'C:/SCPTalk/docs/promo';
const OUT = DIR + '/out';
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const FFPROBE = process.env.FFPROBE || 'ffprobe';
const N = JSON.parse(readFileSync(DIR + '/narration.json', 'utf8'));

const clips = N.scenes.map((_, i) => {
  const base = `${OUT}/voice/s${String(i + 1).padStart(2, '0')}`;
  const f = ['.mp3', '.wav', '.m4a'].map((x) => base + x).find(existsSync);
  if (!f) throw new Error('missing voice clip ' + base + '.mp3');
  const len = parseFloat(execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString());
  return { f, len };
});

const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
await p.goto('file:///' + DIR + '/video.html');
await p.evaluate(() => document.fonts.ready);
await p.waitForTimeout(1000);
const base = await p.evaluate(() => window.setDurations());
const durs = base.map((s, i) => Math.max(s.dur, N.lead + clips[i].len + N.tail));
const timeline = await p.evaluate((d) => window.setDurations(d), durs);
const total = await p.evaluate(() => window.TOTAL);
console.log('total', total.toFixed(1) + 's');

// 1. picture
const silent = `${OUT}/.silent.mp4`;
const ff = spawn(FFMPEG, ['-y', '-v', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-',
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-pix_fmt', 'yuv420p', silent], { stdio: ['pipe', 'ignore', 'inherit'] });
const frames = Math.ceil(total * FPS);
for (let i = 0; i < frames; i++) {
  await p.evaluate((t) => window.render(t), i / FPS);
  const jpg = await p.screenshot({ type: 'jpeg', quality: 95 });
  if (!ff.stdin.write(jpg)) await new Promise((r) => ff.stdin.once('drain', r));
  if (i % 300 === 0) console.log(`frame ${i}/${frames}`);
}
ff.stdin.end();
await new Promise((r) => ff.on('close', r));
await b.close();

// 2. voice on the timeline, then picture + voice
const at = timeline.map((s) => s.start + N.lead);
const inputs = clips.flatMap((c) => ['-i', c.f]);
const delays = clips.map((_, i) => `[${i + 1}:a]aresample=48000,adelay=${Math.round(at[i] * 1000)}:all=1[a${i}]`).join(';');
const mix = clips.map((_, i) => `[a${i}]`).join('') + `amix=inputs=${clips.length}:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000,aformat=channel_layouts=stereo,apad[aout]`;
execFileSync(FFMPEG, ['-y', '-v', 'error', '-i', silent, ...inputs, '-filter_complex', `${delays};${mix}`,
  '-map', '0:v', '-map', '[aout]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-t', total.toFixed(3), '-movflags', '+faststart',
  `${OUT}/SCP-Talk-presentation-th.mp4`], { stdio: 'inherit' });

// 3. subtitles (Facebook reads <name>.th_TH.srt)
const ts = (x) => {
  const ms = Math.round(x * 1000), h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
};
const srt = N.scenes.map((sc, i) => `${i + 1}\n${ts(at[i])} --> ${ts(at[i] + clips[i].len + 0.2)}\n${sc.sub || sc.say}\n`).join('\n');
writeFileSync(`${OUT}/SCP-Talk-presentation-th.th_TH.srt`, srt, 'utf8');
console.log('done');

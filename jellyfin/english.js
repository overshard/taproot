#!/usr/bin/env -S bun
//
// english.js
//
// Finds audio and subtitle tracks that aren't English in D:\Media's movies and
// shows, and takes them out without converting anything. Run it from claude-term
// on the desktop.
//
//   jellyfin/english.js                     list what would go
//   jellyfin/english.js --apply             take it out
//   jellyfin/english.js --apply --trust     also when only a tag says what the audio is
//
// A video never loses its only audio. Subtitles are read, so a wrong or missing
// language tag doesn't matter.

import { mkdirSync, readdirSync, renameSync, rmSync, statSync, statfsSync } from "node:fs";

const media = "/mnt/d/Media";
const work = `${media}/Incoming/english`;
const bin = "/mnt/c/Program Files/Jellyfin/Server";
const spare = 5e9;

const args = process.argv.slice(2);
if (args.some((a) => a !== "--apply" && a !== "--trust")) {
  console.error("english.js [--apply] [--trust]");
  process.exit(2);
}
const apply = args.includes("--apply");
const trust = args.includes("--trust");

const win = (path) => path.replace(/^\/mnt\/(.)\//, (_, d) => `${d.toUpperCase()}:\\`).replaceAll("/", "\\");
const run = (tool, argv) => {
  const p = Bun.spawnSync([`${bin}/${tool}.exe`, "-v", "error", ...argv], { stdin: "ignore", maxBuffer: 1 << 28 });
  return { ok: p.exitCode === 0, out: p.stdout.toString(), err: p.stderr.toString().trim() };
};

const common = new Set(
  "the you and to is that it of what this for in not are your have we do was on be with he my don't can know just but all they so there here she if how about out me at".split(" "),
);
const read = (text) => {
  const words = text.replace(/<[^>]*>|\{[^}]*\}/g, " ").toLowerCase().match(/\p{L}[\p{L}'’]*/gu) ?? [];
  if (words.length < 50) return "short";
  const share = words.filter((w) => common.has(w.replace("’", "'"))).length / words.length;
  return share > 0.18 ? "english" : share < 0.1 ? "foreign" : "unclear";
};

const tag = (s) => {
  const l = (s.tags?.language ?? "und").toLowerCase();
  return /^en/.test(l) ? "english" : /^(und|mul|zxx|mis)$/.test(l) ? "none" : "foreign";
};
const label = (s) => `${s.codec_type} ${s.tags?.language ?? "untagged"}${s.tags?.title ? ` (${s.tags.title})` : ""}`;
const names = /english|original|spanish|german|french|italian|russian|latin|castell|deutsch|ital|pir8/i;
const bitmap = /pgs|dvd_sub|dvb/;

const videos = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? videos(`${dir}/${e.name}`) : /\.(mkv|mp4|m4v)$/i.test(e.name) ? [`${dir}/${e.name}`] : [],
  );

const probe = (file) => {
  const p = run("ffprobe", ["-show_entries", "stream=index,codec_type,codec_name:stream_tags=language,title:stream_disposition=default,attached_pic", "-of", "json", win(file)]);
  return p.ok ? JSON.parse(p.out).streams : null;
};

const readSubs = async (file, subs) => {
  if (!subs.length) return new Map();
  const outs = subs.flatMap((s) => ["-map", `0:${s.index}`, "-f", "srt", win(`${work}/${s.index}.srt`)]);
  const p = run("ffmpeg", ["-nostdin", "-y", "-i", win(file), ...outs]);
  const found = new Map();
  for (const s of subs) {
    const f = Bun.file(`${work}/${s.index}.srt`);
    found.set(s.index, p.ok && (await f.exists()) ? read(await f.text()) : "unclear");
    rmSync(`${work}/${s.index}.srt`, { force: true });
  }
  return found;
};

const hashes = (file, streams) => {
  const p = run("ffmpeg", ["-nostdin", "-i", win(file), ...streams.flatMap((s) => ["-map", `0:${s.index}`]), "-c", "copy", "-f", "streamhash", "-hash", "md5", "-"]);
  return p.ok ? p.out.trim().split(/\r?\n/).map((l) => l.replace(/^\d+,/, "")) : null;
};

let cleaned = 0, saved = 0, failed = 0;
mkdirSync(work, { recursive: true });
for (const file of [...videos(`${media}/Movies`), ...videos(`${media}/Shows`)].sort()) {
  const name = file.split("/").pop();
  const streams = probe(file);
  if (!streams) { console.log(`failed   ${name}: can't read it`); failed++; continue; }

  const audio = streams.filter((s) => s.codec_type === "audio");
  const subs = streams.filter((s) => s.codec_type === "subtitle");
  const english = audio.filter((s) => tag(s) === "english");
  let drop = english.length ? audio.filter((s) => tag(s) === "foreign") : [];
  if (drop.length && !trust && !drop.concat(english).some((s) => names.test(s.tags?.title ?? ""))) {
    console.log(`unsure   ${name}: only tags say which audio is English: ${audio.map(label).join(", ")}`);
    drop = [];
  }

  if (subs.some((s) => tag(s) !== "english")) {
    const text = await readSubs(file, subs.filter((s) => !bitmap.test(s.codec_name)));
    for (const s of subs) {
      const says = text.get(s.index) ?? "bitmap";
      if (says === "foreign" ? tag(s) !== "english" : tag(s) === "foreign" && says !== "english" && says !== "unclear") drop.push(s);
      else if (tag(s) !== "english" && says !== "english" || says === "foreign") console.log(`unsure   ${name}: keeping ${label(s)}, it reads as ${says}`);
    }
  }
  if (!drop.length) continue;
  console.log(`${apply ? "cleaning" : "would cut"} ${name}: ${drop.map(label).join(", ")}`);
  if (!apply) { cleaned++; continue; }

  const mp4 = !/\.mkv$/i.test(name);
  const keep = streams.filter((s) => !drop.includes(s) && !(mp4 && s.codec_type === "data"));
  const size = statSync(file).size;
  const disk = statfsSync(media);
  if (disk.bavail * disk.bsize < size + spare) { console.log(`failed   ${name}: not enough room on D:`); failed++; continue; }

  const copy = `${work}/copy.${name.split(".").pop()}`;
  const first = drop.some((s) => s.codec_type === "audio" && s.disposition?.default) ? ["-disposition:a:0", "default"] : [];
  const made = run("ffmpeg", ["-nostdin", "-y", "-i", win(file), ...keep.flatMap((s) => ["-map", `0:${s.index}`]), "-c", "copy", ...first, win(copy)]);
  const now = made.ok ? probe(copy) : null;
  const before = now && hashes(file, keep);
  const after = before && hashes(copy, now.filter((s) => !(mp4 && s.codec_type === "data")));
  if (!after || before.length !== keep.length || before.join() !== after.join()) {
    console.log(`failed   ${name}: the new file doesn't match, so the original stays${made.err ? ` (${made.err.split("\n")[0]})` : ""}`);
    rmSync(copy, { force: true });
    failed++;
    continue;
  }
  const small = statSync(copy).size;
  try {
    renameSync(copy, file);
  } catch {
    console.log(`failed   ${name}: something has it open, so the original stays`);
    rmSync(copy, { force: true });
    failed++;
    continue;
  }
  saved += size - small;
  cleaned++;
}
rmSync(work, { recursive: true, force: true });
console.log(`${cleaned} ${apply ? "cleaned" : "to clean"}, ${failed} failed${apply ? `, ${(saved / 1e9).toFixed(1)} GB saved` : ""}`);
process.exit(failed ? 1 : 0);

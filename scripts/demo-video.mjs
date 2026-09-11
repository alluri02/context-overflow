// Renders the deterministic demo transcript to a self-contained MP4 using ffmpeg's
// drawtext filter. Nothing is uploaded and no model is called.
import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("..", import.meta.url));

const FONT_CANDIDATES = [
  "C:/Windows/Fonts/consola.ttf",
  "C:/Windows/Fonts/CascadiaMono.ttf",
  "C:/Windows/Fonts/lucon.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
  "/usr/share/fonts/TTF/DejaVuSansMono.ttf",
  "/Library/Fonts/Menlo.ttc",
  "/System/Library/Fonts/Menlo.ttc",
];

const { values } = parseArgs({
  options: {
    out: { type: "string" },
    font: { type: "string" },
    fps: { type: "string" },
    width: { type: "string" },
    height: { type: "string" },
    speed: { type: "string" },
    "cli-path": { type: "string" },
  },
  strict: true,
});

function integer(value, fallback, label) {
  if (value === undefined) return fallback;
  if (!/^[1-9]\d*$/.test(value)) throw new Error(`--${label} must be a positive decimal integer.`);
  return Number(value);
}

const output = resolve(values.out ?? join(root, "dist", "context-overflow-demo.mp4"));
const fps = integer(values.fps, 30, "fps");
const width = integer(values.width, 1600, "width");
const height = integer(values.height, 900, "height");
const speed = Number(values.speed ?? "1");
if (!Number.isFinite(speed) || speed <= 0) throw new Error("--speed must be a positive number.");
const cliPath = resolve(values["cli-path"] ?? join(root, "apps", "cli", "bin", "context-overflow.js"));

const font = values.font ?? FONT_CANDIDATES.find((candidate) => existsSync(candidate));
if (font === undefined || !existsSync(font)) {
  throw new Error(`No monospace font found. Pass --font <path-to-ttf>. Tried:\n${FONT_CANDIDATES.join("\n")}`);
}

const ffmpeg = spawnSync("ffmpeg", ["-hide_banner", "-filters"], { encoding: "utf8" });
if (ffmpeg.error || ffmpeg.status !== 0 || !ffmpeg.stdout.includes("drawtext")) {
  throw new Error("ffmpeg with the drawtext filter (libfreetype) must be on PATH to render the demo video.");
}

process.stdout.write("Running the demo to capture its exact output...\n");
const demo = spawnSync(process.execPath, [cliPath, "demo"], {
  cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: 10 * 60 * 1000,
});
if (demo.error) throw demo.error;
if (demo.status !== 0) throw new Error(`The demo command failed:\n${demo.stderr}`);

const RULE = "-".repeat(78);
// Blank padding rows carry a space: drawtext measures the block from its first row,
// and a leading empty line can collapse the whole card.
const TITLE = [
  "   C O N T E X T   O V E R F L O W",
  " ",
  "   The evidence layer for coding agents.",
  " ",
  "   Know whether the answer is even in the context before you trust it.",
  " ",
  " ",
  "   Everything that follows ran offline and deterministically.",
  "   Model answers are labeled recorded transcripts, not live calls.",
];
const CLOSING = [
  "   A stronger model cannot compensate for missing evidence.",
  " ",
  " ",
  "   context-overflow demo",
  "   context-overflow casefile verify <case>",
  "   context-overflow attack --case <case>",
];

// Split the transcript back into its numbered steps so each one gets its own card.
function segments(transcript) {
  const lines = transcript.replace(/\r\n/g, "\n").split("\n");
  const chunks = [];
  let current = null;
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index] === RULE && /^\d+\. /.test(lines[index + 1] ?? "") && lines[index + 2] === RULE) {
      if (current !== null) chunks.push(current);
      current = { title: lines[index + 1], body: [] };
      index += 2;
      continue;
    }
    if (current !== null) current.body.push(lines[index]);
  }
  if (current !== null) chunks.push(current);
  return chunks;
}

const MAX_ROWS = 34;
const MAX_COLUMNS = 122;

function trimBody(body) {
  const trimmed = [...body];
  while (trimmed.length > 0 && trimmed[0].trim() === "") trimmed.shift();
  while (trimmed.length > 0 && trimmed[trimmed.length - 1].trim() === "") trimmed.pop();
  return trimmed;
}

// Wrap rather than crop: a demo that hides half a finding proves nothing.
function wrap(line, columns) {
  const text = line.replace(/\t/g, "    ").replace(/\s+$/, "");
  if (text.length <= columns) return [text];
  const lead = (/^\s*/.exec(text) ?? [""])[0];
  const indent = `${lead}    `;
  const rows = [];
  let prefix = lead;
  let current = lead;
  for (const word of text.slice(lead.length).split(/\s+/).filter(Boolean)) {
    const candidate = current === prefix ? `${prefix}${word}` : `${current} ${word}`;
    if (candidate.length <= columns) {
      current = candidate;
      continue;
    }
    if (current.trim() !== "") rows.push(current);
    prefix = indent;
    current = `${indent}${word}`;
    while (current.length > columns) {
      rows.push(current.slice(0, columns));
      current = `${indent}${current.slice(columns)}`;
    }
  }
  if (current.trim() !== "") rows.push(current);
  return rows;
}

// One card per screenful, so nothing is cropped out of the frame.
function cards(chunks) {
  const pages = [{ lines: TITLE, seconds: 5 }];
  for (const chunk of chunks) {
    const body = trimBody(chunk.body).flatMap((line) => wrap(`  ${line}`, MAX_COLUMNS));
    const perPage = MAX_ROWS - 3;
    for (let start = 0; start < Math.max(body.length, 1); start += perPage) {
      const slice = body.slice(start, start + perPage);
      const suffix = body.length > perPage ? `   (${Math.floor(start / perPage) + 1}/${Math.ceil(body.length / perPage)})` : "";
      const lines = [`  ${chunk.title}${suffix}`, `  ${"=".repeat(Math.min(MAX_COLUMNS - 4, chunk.title.length + 4))}`, " ", ...slice.map((line) => (line.trim() === "" ? " " : line))];
      const words = slice.reduce((sum, line) => sum + line.trim().split(/\s+/).filter(Boolean).length, 0);
      pages.push({ lines, seconds: Math.min(16, Math.max(3.5, 1.6 + words / 12)) });
    }
  }
  pages.push({ lines: CLOSING, seconds: 6 });
  return pages;
}

// drawtext reads the text from a file, so only the option value needs escaping.
function escapeOption(value) {
  return value.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "'\\\\\\''");
}

const pages = cards(segments(demo.stdout));
await mkdir(dirname(output), { recursive: true });
const workspace = await mkdtemp(join(tmpdir(), "context-overflow-video-"));
try {
  const filters = [];
  let elapsed = 0;
  for (const [index, page] of pages.entries()) {
    const path = join(workspace, `card-${String(index).padStart(3, "0")}.txt`);
    await writeFile(path, `${page.lines.join("\n")}\n`, "utf8");
    const duration = page.seconds / speed;
    const start = elapsed;
    elapsed += duration;
    filters.push([
      "drawtext=fontfile='" + escapeOption(font) + "'",
      "textfile='" + escapeOption(path) + "'",
      // Literal transcript text: no %{...} expansion and no backslash escape processing,
      // so Windows paths and percentages render exactly as the CLI printed them.
      "expansion=none",
      "fontcolor=0xE8E9ED", "fontsize=19", "x=40", "y=36", "line_spacing=6",
      `enable='between(t,${start.toFixed(3)},${elapsed.toFixed(3)})'`,
    ].join(":"));
  }
  const total = elapsed + 0.5;
  const graph = ["[0:v]format=yuv420p", ...filters, "[v]"].join(",").replace(",[v]", "[v]");
  const args = [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", `color=c=0x0E1116:s=${width}x${height}:r=${fps}:d=${total.toFixed(3)}`,
    "-filter_complex", graph, "-map", "[v]",
    "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p",
    "-movflags", "+faststart", output,
  ];
  await new Promise((fulfil, reject) => {
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "inherit", "inherit"] });
    child.once("error", reject);
    child.once("close", (code) => (code === 0 ? fulfil() : reject(new Error(`ffmpeg exited with code ${code}.`))));
  });
  process.stdout.write(`Rendered ${pages.length} cards, ${total.toFixed(1)}s, ${width}x${height}@${fps}: ${output}\n`);
} finally {
  await rm(workspace, { recursive: true, force: true });
}

import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const [sessionDir, optionsRaw] = process.argv.slice(2);
if (!sessionDir || !optionsRaw) {
  process.exit(1);
}

const statePath = path.join(sessionDir, 'state.json');

function readState() {
  return JSON.parse(fs.readFileSync(statePath, 'utf8'));
}

function writeState(state) {
  const tmp = `${statePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, statePath);
}

function extForFormat(fmt) {
  if (fmt === 'jpeg') return '.jpg';
  if (fmt === 'webp') return '.webp';
  return '.png';
}

function normalizeFormat(fmt, filePath) {
  if (fmt === 'jpg' || fmt === 'jpeg') return 'jpeg';
  if (fmt === 'webp') return 'webp';
  if (fmt === 'png') return 'png';
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'jpeg';
  if (ext === '.webp') return 'webp';
  return 'png';
}

async function compressOne(item, opts, passDir, index) {
  const origFmt = normalizeFormat(item.format, item.path);
  const targetFmt = opts.format === 'keep' ? origFmt : opts.format;
  const outExt = extForFormat(targetFmt);
  const baseName = path.basename(item.path, path.extname(item.path));
  const outPath = path.join(passDir, `${String(index).padStart(4, '0')}_${baseName}${outExt}`);

  let pipeline = sharp(item.path, { failOn: 'none' }).rotate();
  const meta = await sharp(item.path, { failOn: 'none' }).metadata();

  let resized = false;
  if (opts.maxWidth > 0 && meta.width && meta.width > opts.maxWidth) {
    pipeline = pipeline.resize({ width: opts.maxWidth, withoutEnlargement: true });
    resized = true;
  }

  let strippedAlpha = false;
  if (targetFmt === 'jpeg') {
    if (meta.hasAlpha) {
      pipeline = pipeline.flatten({ background: '#ffffff' });
      strippedAlpha = true;
    }
  } else if (opts.stripAlpha && meta.hasAlpha) {
    try {
      const stats = await sharp(item.path, { failOn: 'none' }).stats();
      if (stats.channels && stats.channels.length >= 4 && stats.channels[3].min === 255) {
        pipeline = pipeline.removeAlpha();
        strippedAlpha = true;
      }
    } catch {
      // Ignore stats error, keep alpha safely
    }
  }

  const isAuto = opts.qualityMode === 'auto';
  const explicitQ = isAuto ? null : Math.max(10, Math.min(100, Number(opts.qualityMode) || 85));

  if (targetFmt === 'png') {
    const q = isAuto ? 100 : explicitQ;
    if (opts.pngPalette) {
      pipeline = pipeline.png({
        palette: true,
        quality: q,
        effort: 10,
        compressionLevel: 9,
      });
    } else {
      pipeline = pipeline.png({
        palette: false,
        effort: 10,
        compressionLevel: 9,
      });
    }
  } else if (targetFmt === 'jpeg') {
    const q = isAuto ? 82 : explicitQ;
    pipeline = pipeline.jpeg({
      quality: q,
      mozjpeg: true,
    });
  } else if (targetFmt === 'webp') {
    const q = isAuto ? 82 : explicitQ;
    pipeline = pipeline.webp({
      quality: q,
      effort: 6,
    });
  }

  const outBuf = await pipeline.toBuffer();
  const sameFormat = targetFmt === origFmt;
  let keptOriginal = false;
  let finalSize = outBuf.length;

  if (sameFormat && !resized && outBuf.length >= item.origSize) {
    fs.copyFileSync(item.path, outPath);
    finalSize = item.origSize;
    keptOriginal = true;
  } else {
    fs.writeFileSync(outPath, outBuf);
  }

  const outMeta = await sharp(outPath, { failOn: 'none' }).metadata();

  return {
    outPath,
    outFormat: targetFmt,
    outExt,
    compSize: finalSize,
    compWidth: outMeta.width || item.origWidth,
    compHeight: outMeta.height || item.origHeight,
    keptOriginal,
    strippedAlpha,
    resized,
    status: 'done',
    error: null,
  };
}

async function main() {
  const opts = JSON.parse(optionsRaw);
  const state = readState();
  const passDir = path.join(sessionDir, `pass-${opts.passId}`);
  fs.mkdirSync(passDir, { recursive: true });

  // Keep previews from previous runs for images outside the current selection.
  const retained = new Set(state.items.map((item) => item.outPath).filter(Boolean));
  for (const entry of fs.readdirSync(sessionDir)) {
    if (!entry.startsWith('pass-') || entry === `pass-${opts.passId}`) continue;
    const dir = path.join(sessionDir, entry);
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name);
      if (!retained.has(file)) fs.rmSync(file, { force: true });
    }
    if (!fs.readdirSync(dir).length) fs.rmdirSync(dir);
  }

  const items = state.items.filter((item) => item.checked);
  let completed = 0;
  let nextIdx = 0;
  const concurrency = Math.min(3, Math.max(1, items.length));

  async function runNext() {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      const item = items[idx];
      try {
        state.currentFile = item.name;
        const result = await compressOne(item, opts, passDir, idx);
        Object.assign(item, result);
      } catch (err) {
        item.status = 'error';
        item.error = err?.message || String(err);
      }
      completed += 1;
      state.completed = completed;
      state.progress = items.length > 0 ? completed / items.length : 1;
      writeState(state);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => runNext()));

  state.running = false;
  state.currentFile = '';
  state.progress = 1;
  state.lastOptions = opts;
  state.finishedAt = Date.now();
  writeState(state);
}

main().catch((err) => {
  try {
    const state = readState();
    state.running = false;
    state.lastError = err?.message || String(err);
    writeState(state);
  } catch {
    // ignore
  }
  process.exit(1);
});

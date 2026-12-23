import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SUPPORTED_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.DS_Store', 'compressed']);
const MAX_FILES = 500;

const MENU_ITEMS = {
  format: [
    { text: '原格式', value: 'keep' },
    { type: 'separator' },
    { text: 'PNG', value: 'png' },
    { text: 'JPG', value: 'jpeg' },
    { text: 'WebP', value: 'webp' },
  ],
  quality: [
    { text: '智能', value: 'auto' },
    { type: 'separator' },
    { text: '极高 (100)', value: '100' },
    { text: '高画质 (90)', value: '90' },
    { text: '均衡 (80)', value: '80' },
    { text: '高压缩 (70)', value: '70' },
    { text: '极限 (60)', value: '60' },
  ],
};

function handleMenu(key, selected) {
  if (!Object.hasOwn(MENU_ITEMS, key)) return out({});
  const menu = MENU_ITEMS[key].map((item) => {
    if (item.type === 'separator') return { type: 'separator' };
    return {
      type: 'text',
      text: item.text,
      state: item.value === selected ? 'on' : 'off',
      action: {
        type: 'json',
        src: {
          variables: { [`${key}_value`]: item.value },
          update: { ids: { [`${key}Label`]: { text: item.text } } },
        },
      },
    };
  });
  out({ popupmenu: { src: `${key}Anchor`, menu } });
}

function readComponent(name) {
  return fs.readFileSync(path.join(__dirname, '../components', name), 'utf8');
}

function sanitizeMaxWidth(raw) {
  const digits = String(raw ?? '').replace(/[^\d]/g, '').slice(0, 5);
  return digits === '0' ? '' : digits;
}

function defaultSettings() {
  return {
    maxWidth: sanitizeMaxWidth(process.env.default_max_width || ''),
    pngPalette: toBool(process.env.default_png_palette, true),
    stripAlpha: true,
    recursive: false,
  };
}

function getSettings(state) {
  const base = state?.settings || {};
  return {
    maxWidth: sanitizeMaxWidth(base.maxWidth ?? ''),
    pngPalette: toBool(base.pngPalette, true),
    stripAlpha: toBool(base.stripAlpha, true),
    recursive: toBool(state?.recursive ?? base.recursive, false),
  };
}

function settingsVars(settings) {
  return {
    max_width_value: settings.maxWidth || '',
    png_palette_value: settings.pngPalette ? '1' : '0',
    strip_alpha_value: settings.stripAlpha ? '1' : '0',
    recursive_value: settings.recursive ? '1' : '0',
  };
}

function settingsHtml(state) {
  const data = getSettings(state);
  return readComponent('settings.html').replace(
    /\/\*__DATA__\*\/\{[\s\S]*?\};/,
    () => `${JSON.stringify(data)};`,
  );
}

function settingsSheet(sessionId) {
  const state = readState(sessionId);
  const { sheet } = JSON.parse(readComponent('settings.json'));
  sheet.root.components[0].text = settingsHtml(state);
  return { sheet };
}

function overwriteHtml(data) {
  return readComponent('overwrite.html').replace(
    /\/\*__DATA__\*\/\{[\s\S]*?\};/,
    () => `${JSON.stringify(data)};`,
  );
}

function parseSettingsHash(rawUrl) {
  const match = String(rawUrl || '').match(/#s=([^&]+)/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(decodeURIComponent(match[1]));
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      maxWidth: sanitizeMaxWidth(parsed.maxWidth),
      pngPalette: toBool(parsed.pngPalette, true),
      stripAlpha: toBool(parsed.stripAlpha, true),
      recursive: toBool(parsed.recursive, false),
    };
  } catch {
    return null;
  }
}

function formatListHeader(items) {
  if (!items.length) return '共 0 张';
  const checked = items.filter((item) => item.checked).length;
  return checked > 0 ? `已选 ${checked} / ${items.length}` : `共 ${items.length} 张`;
}

function handleToolbar([url, sessionId]) {
  const action = String(url || '').match(/#([a-z]+)-[0-9]+$/)?.[1];
  switch (action) {
    case 'help':
      return out(JSON.parse(readComponent('cheatsheet.json')));
    case 'settings':
      return out(settingsSheet(sessionId));
    case 'close':
      return out({ functions: { ids: { mainWindow: 'close' } } });
    default:
      return out({});
  }
}

async function handleSaveSettings([sessionId, rawUrl]) {
  const state = readState(sessionId);
  if (!state) return out({ sheet: { close: 'settingsSheet' } });
  const parsed = parseSettingsHash(rawUrl);
  if (!parsed) return out({ sheet: { close: 'settingsSheet' } });

  const prevRecursive = Boolean(state.recursive);
  state.settings = parsed;
  state.recursive = parsed.recursive;
  writeState(sessionId, state);

  const shouldRescan = prevRecursive !== parsed.recursive && !state.running && state.sourcePaths?.length > 0;
  if (shouldRescan) {
    return handleInitOrReload('rescan-recursive', [sessionId, '', String(parsed.recursive)], {
      sheet: { close: 'settingsSheet' },
    });
  }

  return out({
    sheet: { close: 'settingsSheet' },
    variables: settingsVars(parsed),
  });
}

function out(obj) {
  process.stdout.write(JSON.stringify(obj));
}

function toBool(v, fallback = false) {
  if (v === undefined || v === null || v === '') return fallback;
  if (typeof v === 'boolean') return v;
  const s = String(v).trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'yes';
}

function expandHome(p) {
  if (!p) return '';
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

function shortenHome(p) {
  if (!p) return '';
  const home = os.homedir();
  if (p === home) return '~';
  if (p.startsWith(home + '/')) return '~' + p.slice(home.length);
  return p;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatPct(before, after) {
  if (!before || before <= 0) return { text: '0%', delta: 0 };
  const pct = ((after - before) / before) * 100;
  const sign = pct > 0 ? '+' : '';
  return { text: `${sign}${pct.toFixed(1)}%`, delta: pct };
}

function sessionDirFor(sessionId) {
  const safe = String(sessionId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safe) return null;
  return path.join(os.tmpdir(), `alfred-imgopt-${safe}`);
}

function readState(sessionId) {
  const dir = sessionDirFor(sessionId);
  if (!dir) return null;
  const file = path.join(dir, 'state.json');
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeState(sessionId, state) {
  const dir = sessionDirFor(sessionId);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'state.json');
  const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, file);
}

function parseRawPaths(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((x) => expandHome(String(x || '').trim())).filter(Boolean);
  }
  const str = String(raw).trim();
  if (!str) return [];
  if (str.startsWith('[')) {
    try {
      const parsed = JSON.parse(str);
      if (Array.isArray(parsed)) {
        return parsed.map((x) => expandHome(String(x || '').trim())).filter(Boolean);
      }
    } catch {
      // fall through
    }
  }
  if (str.includes('\t')) {
    return str.split('\t').map((x) => expandHome(x.trim())).filter(Boolean);
  }
  if (str.includes('\n')) {
    return str.split(/\r?\n/).map((x) => expandHome(x.trim())).filter(Boolean);
  }
  return [expandHome(str)];
}

function isSupportedImage(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return SUPPORTED_EXTS.has(ext);
}

function getFinderContext() {
  const script = `
    const finder = Application("Finder");
    const win = finder.finderWindows()[0];
    if (!win || win.collapsed() || !win.visible()) {
      throw new Error("No active Finder window");
    }
    const selected = [];
    try {
      const sel = finder.selection();
      for (let i = 0; i < sel.length; i++) {
        try {
          let p = decodeURIComponent(sel[i].url().replace(/^file:\\/\\//, ""));
          if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
          selected.push(p);
        } catch (e) {}
      }
    } catch (e) {}
    let activeDir = "";
    try {
      const url = win.target().url();
      if (url.startsWith("file://")) {
        let d = decodeURIComponent(url.replace(/^file:\\/\\//, ""));
        if (d.length > 1 && d.endsWith("/")) d = d.slice(0, -1);
        activeDir = d;
      }
    } catch (e) {}
    JSON.stringify({ selected, activeDir });
  `;
  try {
    const res = execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return JSON.parse(res);
  } catch {
    return { selected: [], activeDir: '' };
  }
}

function scanDirectory(dirPath, recursive, results, seen) {
  if (results.length >= MAX_FILES) return;
  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (results.length >= MAX_FILES) break;
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (recursive && !SKIP_DIRS.has(entry.name)) {
        scanDirectory(full, recursive, results, seen);
      }
    } else if (entry.isFile() && isSupportedImage(full)) {
      const resolved = path.resolve(full);
      if (!seen.has(resolved.normalize())) {
        seen.add(resolved.normalize());
        results.push(resolved);
      }
    }
  }
}

async function collectImages(inputPaths, recursive, selectedPaths = []) {
  // Reserve space for Finder selections before the directory scan hits MAX_FILES.
  const files = [...new Set(selectedPaths.map((p) => path.resolve(p)))].slice(0, MAX_FILES);
  const selectedCount = files.length;
  const seen = new Set(files.map((p) => p.normalize()));

  for (const raw of inputPaths) {
    if (files.length >= MAX_FILES) break;
    const p = path.resolve(expandHome(raw));
    if (!fs.existsSync(p)) continue;
    let st;
    try {
      st = fs.statSync(p);
    } catch {
      continue;
    }
    if (st.isFile()) {
      if (isSupportedImage(p) && !seen.has(p.normalize())) {
        seen.add(p.normalize());
        files.push(p);
      }
    } else if (st.isDirectory()) {
      scanDirectory(p, recursive, files, seen);
    }
  }

  // Gather metadata with bounded concurrency
  const items = [];
  if (!files.length) return items;
  const { default: sharp } = await import('sharp');
  let cursor = 0;
  const workers = Math.min(8, Math.max(1, files.length));

  async function inspectNext() {
    while (cursor < files.length) {
      const idx = cursor++;
      const filePath = files[idx];
      try {
        const st = fs.statSync(filePath);
        const meta = await sharp(filePath, { failOn: 'none' }).metadata();
        const ext = path.extname(filePath).toLowerCase();
        const fmt = meta.format || (ext === '.jpg' || ext === '.jpeg' ? 'jpeg' : ext.slice(1));
        items.push({
          checked: idx < selectedCount,
          path: filePath,
          name: path.basename(filePath),
          dir: path.dirname(filePath),
          ext,
          format: fmt,
          origSize: st.size,
          origWidth: meta.width || 0,
          origHeight: meta.height || 0,
          hasAlpha: Boolean(meta.hasAlpha),
          status: 'pending',
          outPath: null,
          outFormat: null,
          outExt: null,
          compSize: null,
          compWidth: null,
          compHeight: null,
          keptOriginal: false,
          strippedAlpha: false,
          resized: false,
          error: null,
        });
      } catch {
        // Skip unreadable files
      }
    }
  }

  await Promise.all(Array.from({ length: workers }, () => inspectNext()));

  // Show checked files in Finder order, followed by the remaining files by size.
  const order = new Map(files.slice(0, selectedCount).map((p, i) => [p, i]));
  items.sort((a, b) => (order.get(a.path) ?? selectedCount) - (order.get(b.path) ?? selectedCount)
    || b.origSize - a.origSize);
  if (!selectedCount && items.length === 1) items[0].checked = true;
  items.forEach((item, i) => {
    item.uid = `img-${i}`;
  });
  return items;
}

function commonParentDir(paths) {
  if (!paths.length) return '';
  const dirs = paths.map((p) => {
    try {
      return fs.statSync(p).isDirectory() ? path.resolve(p) : path.dirname(path.resolve(p));
    } catch {
      return path.dirname(path.resolve(p));
    }
  });
  const split = dirs.map((d) => d.split(path.sep));
  const minLen = Math.min(...split.map((s) => s.length));
  const common = [];
  for (let i = 0; i < minLen; i++) {
    const seg = split[0][i];
    if (split.every((s) => s[i] === seg)) {
      common.push(seg);
    } else {
      break;
    }
  }
  const joined = common.join(path.sep);
  return joined || path.sep;
}

function fmtUpper(fmt) {
  if (!fmt) return '?';
  return fmt === 'jpeg' ? 'JPG' : fmt.toUpperCase();
}

function changeColour(delta) {
  return delta > 0 ? '#B45309' : delta < 0 ? '#047857' : '#64748B';
}

function buildDataRows(items, running = false) {
  return items.map((item) => {
    const done = item.status === 'done';
    const failed = item.status === 'error';
    let diffText = '';
    let diffColour = '#94A3B8';
    if (done) {
      const change = formatPct(item.origSize, item.compSize);
      diffText = item.keptOriginal ? '已最优' : change.text;
      diffColour = changeColour(change.delta);
    } else if (failed) {
      diffText = '失败';
      diffColour = '#B91C1C';
    }
    return {
      uid: item.uid,
      match: `${item.name} ${item.format} ${item.outFormat || ''}`,
      'cellCheck.checked': item.checked,
      'cellCheck.enabled': !running,
      'cellThumb.image.src': item.path,
      'cellName.text': item.name,
      'cellName.tooltip': item.path,
      'cellSize.text': formatBytes(done ? item.compSize : item.origSize),
      'cellDiff.text': diffText,
      'cellDiff.colour': diffColour,
    };
  });
}

function buildPreviewUpdate(item) {
  const ready = Boolean(item?.status === 'done' && item.outPath && fs.existsSync(item.outPath));
  const failed = item?.status === 'error';
  const change = ready ? formatPct(item.origSize, item.compSize) : null;
  const original = item ? { type: 'file', src: item.path } : null;
  const origMeta = item
    ? `${fmtUpper(item.format)} · ${item.origWidth}×${item.origHeight}${item.hasAlpha ? ' · Alpha' : ''}`
    : '';
  let singleInfo = item ? `${origMeta}  ·  ${formatBytes(item.origSize)}` : '';
  if (failed) singleInfo = `压缩失败 · ${item.error || '无法生成预览'}`;
  let compMeta = '';
  if (ready) {
    compMeta = `${fmtUpper(item.outFormat)} · ${item.compWidth}×${item.compHeight}`;
    if (item.keptOriginal) compMeta += ' · 保留原图';
    else if (item.strippedAlpha) compMeta += ' · 已移除 Alpha';
  }

  return {
    previewTitle: { text: item?.name || '图片预览', tooltip: item?.path || '' },
    revealBtn: { enabled: Boolean(item) },
    singlePreview: { hidden: ready },
    singleImage: { image: ready ? null : original },
    singleInfo: { text: singleInfo, tooltip: singleInfo, colour: failed ? '#B91C1C' : '#64748B' },
    singleHint: { text: item ? '' : '请选择图片' },
    openSingleBtn: { enabled: Boolean(item) && !ready },
    comparison: { hidden: !ready },
    origSize: { text: ready ? formatBytes(item.origSize) : '' },
    origInfo: { text: origMeta, tooltip: origMeta },
    origImage: { image: ready ? original : null },
    compSize: { text: ready ? formatBytes(item.compSize) : '' },
    compDelta: { text: change?.text || '', colour: changeColour(change?.delta) },
    compInfo: { text: compMeta, tooltip: compMeta },
    compImage: { image: ready ? { type: 'file', src: item.outPath } : null },
    openOrigBtn: { enabled: ready },
    openCompBtn: { enabled: ready },
  };
}

function sizeChange(before, after) {
  if (before === after) return '体积不变';
  const diff = formatBytes(Math.abs(before - after));
  return `${after < before ? '节省' : '增加'} ${diff} (${formatPct(before, after).text})`;
}

function buildSummaryText(state, items) {
  if (!state.sourcePaths.length && !state.displayPath) return '点击文件夹图标选择图片或目录';
  if (!state.items.length) return '未找到图片，可选择其他目录或在设置中包含子目录';
  if (!items.length) return '请在右侧勾选要压缩的图片';
  if (state.running) {
    return `正在压缩 ${state.completed || 0}/${items.length} 张  ·  ${state.currentFile || ''}`;
  }
  const done = items.filter((i) => i.status === 'done');
  const failed = items.filter((i) => i.status === 'error').length;
  const total = items.reduce((s, i) => s + i.origSize, 0);
  if (done.length + failed < items.length) {
    return `已选 ${items.length} 张  ·  ${formatBytes(total)}`;
  }
  if (done.length) {
    const orig = done.reduce((s, i) => s + i.origSize, 0);
    const comp = done.reduce((s, i) => s + i.compSize, 0);
    const errors = failed ? `，${failed} 张失败` : '';
    return `已压缩 ${done.length} 张${errors}  ·  ${sizeChange(orig, comp)}`;
  }
  return `${failed} 张图片压缩失败`;
}

function checkedResults(items) {
  if (items.some((item) => item.status === 'pending')) return [];
  return items.filter((item) => item.status === 'done' && item.outPath && fs.existsSync(item.outPath));
}

function replacesOriginal(item) {
  return item.outExt.toLowerCase() === item.ext.toLowerCase()
    || (item.outExt === '.jpg' && item.ext === '.jpeg');
}

function buildSelectionUpdate(state) {
  const checked = state.items.filter((item) => item.checked);
  const summary = buildSummaryText(state, checked);
  const canCompress = checked.length > 0 && !state.running;
  const results = canCompress ? checkedResults(checked) : [];
  const canApply = results.length > 0;
  const saveAsNew = canApply && !results.some(replacesOriginal);
  return {
    listHeader: { text: formatListHeader(state.items) },
    statusLabel: { text: summary, tooltip: summary },
    resultActions: { hidden: !canApply },
    primaryBox: { background: canCompress ? '#047857' : '#94A3B8' },
    compressBtn: {
      enabled: canCompress && !canApply,
      hidden: canApply,
      text: state.running ? '压缩中…' : '开始压缩',
    },
    retryBtn: { enabled: canApply },
    showOverwriteBtn: {
      text: saveAsNew ? '存到原目录' : '覆盖原图',
      contenttintcolour: saveAsNew ? '#475569' : '#B91C1C',
      tooltip: saveAsNew ? '将新格式图片存到原图所在文件夹（⌘S）' : '确认后覆盖原图，转格式的图片会另存到原目录（⌘S）',
    },
    exportBtn: { enabled: canApply, hidden: !canApply },
  };
}

function buildFullUiUpdate(state, extraIds = {}) {
  const items = state.items;
  const selected = items.find((item) => item.uid === state.selectedUid) || items[0] || null;
  return {
    pathField: {
      text: state.displayPath || '',
      tooltip: state.displayPath
        ? `${state.sourceLabel} · ${state.displayPath}（回车扫描）`
        : '输入图片或目录路径，按回车扫描',
      enabled: !state.running,
    },
    chooseBtn: { enabled: !state.running },
    refreshBtn: { enabled: !state.running },
    formatBtn: { enabled: !state.running },
    qualityBtn: { enabled: !state.running },
    fileList: {
      placeholder: items.length ? '没有匹配的图片' : '暂无图片',
      data: {
        src: buildDataRows(items, state.running),
        select: selected ? selected.uid : '',
      },
    },
    progressBar: { progress: state.progress || 0, opacity: state.running ? 1 : 0 },
    ...buildSelectionUpdate(state),
    ...buildPreviewUpdate(selected),
    ...extraIds,
  };
}

function splitSelection(paths) {
  const images = [];
  const folders = [];
  for (const p of paths) {
    try {
      const stat = fs.statSync(p);
      if (stat.isDirectory()) folders.push(p);
      else if (stat.isFile() && isSupportedImage(p)) images.push(p);
    } catch {
      // Ignore items that disappeared or became inaccessible after selection.
    }
  }
  return { images, folders };
}

async function resolveSources(mode, rawPathsArg) {
  if (mode === 'init') {
    const fromEnv = parseRawPaths(process.env.launch_args);
    const fromArg = parseRawPaths(rawPathsArg);
    const incoming = fromArg.length > 0 ? fromArg : fromEnv;
    if (incoming.length > 0) {
      const existing = incoming.filter((p) => fs.existsSync(p));
      if (existing.length > 0) {
        const isSingleDir = existing.length === 1 && fs.statSync(existing[0]).isDirectory();
        return {
          sourcePaths: existing,
          selectedPaths: splitSelection(existing).images,
          displayPath: isSingleDir ? shortenHome(existing[0]) : shortenHome(commonParentDir(existing)),
          sourceLabel: isSingleDir ? '传入目录' : `传入文件 (${existing.length})`,
        };
      }
    }
  }

  // Only an explicit refresh may read a Finder window in the background.
  if (mode === 'finder' || (mode === 'init' && process.env.finder_was_active === '1')) {
    const ctx = getFinderContext();
    const { images: selectedPaths, folders } = splitSelection(ctx.selected);
    // Launch keeps the current folder open. Only a manual refresh imports folders.
    const sources = mode === 'finder' ? [...selectedPaths, ...folders] : selectedPaths;

    if (ctx.activeDir && fs.existsSync(ctx.activeDir) && (mode === 'init' || !sources.length)) {
      return {
        sourcePaths: [ctx.activeDir],
        selectedPaths,
        displayPath: shortenHome(ctx.activeDir),
        sourceLabel: 'Finder 当前目录',
      };
    }

    if (sources.length) {
      const isSingleDir = sources.length === 1 && !selectedPaths.length;
      return {
        sourcePaths: sources,
        selectedPaths,
        displayPath: shortenHome(commonParentDir(sources)),
        sourceLabel: isSingleDir ? 'Finder 选中目录' : `Finder 选中 (${sources.length})`,
      };
    }
  }

  if (mode === 'init' || mode === 'finder' || !rawPathsArg.trim()) {
    return { sourcePaths: [], displayPath: '', sourceLabel: '' };
  }

  // manual scan or opendialog picked
  const parsed = parseRawPaths(rawPathsArg);
  const existing = parsed.filter((p) => fs.existsSync(p));
  if (existing.length === 0) {
    return {
      sourcePaths: [],
      displayPath: rawPathsArg || '',
      sourceLabel: '路径无效',
    };
  }
  const isSingleDir = existing.length === 1 && fs.statSync(existing[0]).isDirectory();
  return {
    sourcePaths: existing,
    displayPath: isSingleDir ? shortenHome(existing[0]) : shortenHome(commonParentDir(existing)),
    sourceLabel: mode === 'picked'
      ? (isSingleDir ? '已选目录' : `已选文件 (${existing.length})`)
      : (isSingleDir ? '指定目录' : `指定文件 (${existing.length})`),
  };
}

async function handleInitOrReload(mode, args, extraResponse = {}) {
  const existingSessionId = args[0] && args[0] !== 'new' ? args[0] : '';
  const sessionId = existingSessionId || crypto.randomBytes(6).toString('hex');
  const rawPathsArg = args[1] || '';
  const recursive = toBool(args[2], false);

  const prev = existingSessionId ? readState(existingSessionId) : null;
  let resolved;

  if (mode === 'rescan-recursive' && prev && prev.sourcePaths && prev.sourcePaths.length > 0) {
    resolved = {
      sourcePaths: prev.sourcePaths,
      displayPath: prev.displayPath,
      sourceLabel: prev.sourceLabel,
    };
  } else {
    resolved = await resolveSources(mode, rawPathsArg);
  }

  const settings = mode === 'init'
    ? defaultSettings()
    : {
      ...getSettings(prev),
      recursive: mode === 'rescan-recursive' ? recursive : getSettings(prev).recursive,
    };

  const items = await collectImages(resolved.sourcePaths, settings.recursive, resolved.selectedPaths);
  const state = {
    sessionId,
    sourcePaths: resolved.sourcePaths,
    displayPath: resolved.displayPath,
    sourceLabel: resolved.sourceLabel,
    recursive: settings.recursive,
    settings,
    items,
    selectedUid: items[0]?.uid || '',
    running: false,
    completed: 0,
    progress: 0,
    passId: (prev?.passId || 0),
    currentFile: '',
  };
  writeState(sessionId, state);

  const initControls = {};
  const defaults = { ...settingsVars(settings) };
  if (mode === 'init') {
    const defQ = String(process.env.default_quality || 'auto').trim();
    const qItem = MENU_ITEMS.quality.find((item) => item.value === defQ);
    if (qItem) {
      defaults.quality_value = defQ;
      initControls.qualityLabel = { text: qItem.text };
    }
  }

  out({
    ...extraResponse,
    variables: {
      session_id: sessionId,
      ...defaults,
      open_dialog_dir: resolved.sourcePaths[0]
        ? (fs.existsSync(resolved.sourcePaths[0]) && fs.statSync(resolved.sourcePaths[0]).isDirectory()
          ? resolved.sourcePaths[0]
          : path.dirname(resolved.sourcePaths[0]))
        : os.homedir(),
    },
    pulse: { src: 'scripts/run.sh', interval: 0 },
    update: {
      ids: buildFullUiUpdate(state, initControls),
    },
  });
}

async function handleSelect(args) {
  const [sessionId, uid] = args;
  const state = readState(sessionId);
  if (!state) return out({});

  // Preview changes must never write over a checkbox change or a running worker.
  const item = state.items.find((i) => i.uid === uid);

  out({
    update: {
      ids: buildPreviewUpdate(item),
    },
  });
}

function handleCheck([sessionId, uid, checked]) {
  const state = readState(sessionId);
  if (!state || state.running) return out({});
  const item = state.items.find((i) => i.uid === uid);
  if (!item) return out({});

  item.checked = toBool(checked);
  state.selectedUid = uid;
  writeState(sessionId, state);
  // Update the backing row too, so scrolling and filtering retain its checkbox.
  const [row] = buildDataRows([item]);
  out({
    update: {
      ids: {
        fileList: { data: { modify: { replace: { srcmap: { [uid]: row } } }, select: uid } },
        ...buildPreviewUpdate(item),
        ...buildSelectionUpdate(state),
      },
    },
  });
}

async function handleCompress(args) {
  const [sessionId, formatVal, qualityVal] = args;
  const state = readState(sessionId);
  if (!state || !state.items || state.items.length === 0) {
    return out({
      update: { ids: { statusLabel: { text: '没有可压缩的图片' } } },
    });
  }
  if (state.running) {
    return out({});
  }

  const checked = state.items.filter((item) => item.checked);
  if (!checked.length) return out({ update: { ids: buildSelectionUpdate(state) } });

  const settings = getSettings(state);
  const format = ['keep', 'png', 'jpeg', 'webp'].includes(formatVal) ? formatVal : 'keep';
  const qualityMode = ['auto', '100', '90', '80', '70', '60'].includes(qualityVal) ? qualityVal : 'auto';
  const parsedW = parseInt(settings.maxWidth, 10);
  const maxWidth = Number.isFinite(parsedW) && parsedW > 0 ? parsedW : 0;
  const pngPalette = settings.pngPalette;
  const stripAlpha = settings.stripAlpha;

  state.passId = (state.passId || 0) + 1;
  state.running = true;
  state.completed = 0;
  state.progress = 0.04;
  const first = checked.find((i) => i.uid === state.selectedUid) || checked[0];
  state.selectedUid = first.uid;
  state.currentFile = checked[0].name;
  checked.forEach((item) => {
    item.status = 'pending';
    item.outPath = null;
    item.outFormat = null;
    item.compSize = null;
    item.error = null;
  });
  writeState(sessionId, state);

  const workerPath = path.join(__dirname, 'worker.mjs');
  const sessionDir = sessionDirFor(sessionId);
  const opts = {
    format,
    qualityMode,
    maxWidth,
    pngPalette,
    stripAlpha,
    passId: state.passId,
  };

  const child = spawn(process.execPath, [workerPath, sessionDir, JSON.stringify(opts)], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();

  out({
    pulse: {
      src: 'scripts/run.sh',
      args: ['poll', sessionId],
      interval: 0.25,
      intervalmode: 'delay',
      now: false,
    },
    update: {
      ids: buildFullUiUpdate(state),
    },
  });
}

async function handlePoll(args) {
  const [sessionId] = args;
  const state = readState(sessionId);
  if (!state) {
    return out({ pulse: { src: 'scripts/run.sh', interval: 0 } });
  }

  const response = {
    update: {
      ids: buildFullUiUpdate(state),
    },
  };

  if (!state.running) {
    response.pulse = { src: 'scripts/run.sh', interval: 0 };
    response.sound = { src: 'Glass' };
  }

  out(response);
}

function confirmOverwrite(sessionId) {
  const state = readState(sessionId);
  if (!state || state.running) return out({});
  const done = checkedResults(state.items.filter((i) => i.checked));
  if (!done.length) return out({});
  const { sheet } = JSON.parse(readComponent('overwrite.json'));
  const overwriteCount = done.filter(replacesOriginal).length;
  const convertedCount = done.length - overwriteCount;
  const totalOrig = done.reduce((s, i) => s + i.origSize, 0);
  const totalComp = done.reduce((s, i) => s + i.compSize, 0);
  const pct = formatPct(totalOrig, totalComp);
  const mode = overwriteCount === 0 ? 'save' : convertedCount > 0 ? 'mixed' : 'overwrite';
  const title = overwriteCount
    ? `覆盖 ${overwriteCount} 张原图？`
    : `将 ${convertedCount} 张新格式存到原目录？`;
  const detail = mode === 'mixed'
    ? `覆盖无法撤销；另有 ${convertedCount} 张转格式后另存到原目录。`
    : mode === 'save'
      ? '新格式文件将与原图保存在一起，原图保持不变。'
      : '压缩结果将直接替换原图，此操作无法撤销。';
  const diffBytes = formatBytes(Math.abs(totalComp - totalOrig));
  const sizeSummary = totalComp === totalOrig
    ? '总体积不变'
    : `${totalComp < totalOrig ? '节省' : '增加'} ${diffBytes}`;
  const deltaKind = pct.delta < 0 ? 'good' : pct.delta > 0 ? 'warn' : 'neutral';

  sheet.root.components[0].text = overwriteHtml({
    mode,
    title,
    detail,
    overwriteCount,
    convertedCount,
    deltaText: pct.text,
    deltaKind,
    sizeSummary,
  });

  if (mode === 'save') {
    const confirmBox = sheet.root.components[1].components[1].components[1];
    confirmBox.background = '#059669';
    confirmBox.components[0].text = '确认保存';
  }
  out({ sheet });
}

async function handleApply(args) {
  const [mode, sessionId] = args;
  const state = readState(sessionId);
  if (!state || !state.items || state.running) return out({});

  const doneItems = checkedResults(state.items.filter((i) => i.checked));
  if (doneItems.length === 0) {
    return out({
      update: { ids: { statusLabel: { text: '请先压缩图片再保存' } } },
    });
  }

  const totalOrig = doneItems.reduce((s, i) => s + i.origSize, 0);
  const totalComp = doneItems.reduce((s, i) => s + i.compSize, 0);
  const change = sizeChange(totalOrig, totalComp);

  if (mode === 'overwrite') {
    let overwritten = 0;
    let converted = 0;
    const errors = [];

    for (const item of doneItems) {
      try {
        const baseName = path.basename(item.path, path.extname(item.path));
        const sameExt = replacesOriginal(item);

        const destPath = sameExt ? item.path : path.join(item.dir, `${baseName}${item.outExt}`);
        // A format change must not replace an unrelated file with the same stem.
        if (!sameExt && fs.existsSync(destPath)) throw new Error('目标文件已存在');
        const tmpDest = path.join(item.dir, `.${baseName}.imgopt.tmp.${process.pid}`);
        fs.copyFileSync(item.outPath, tmpDest);
        fs.renameSync(tmpDest, destPath);

        if (sameExt) {
          item.origSize = item.compSize;
          item.origWidth = item.compWidth;
          item.origHeight = item.compHeight;
          overwritten += 1;
        } else {
          converted += 1;
        }
      } catch (err) {
        errors.push(`${item.name}: ${err.message}`);
      }
    }

    writeState(sessionId, state);

    const parts = [];
    if (overwritten > 0) parts.push(`已覆盖 ${overwritten} 张`);
    if (converted > 0) parts.push(`已生成 ${converted} 张新格式文件（保留原图）`);
    if (errors.length > 0) parts.push(`${errors.length} 张失败`);
    const msg = `${parts.join('，')} · ${change}`;

    return out({
      sheet: { close: 'confirmOverwrite' },
      sound: { src: 'Hero' },
      notification: {
        post: {
          title: 'Image Optimizer',
          text: msg,
        },
      },
      update: {
        ids: {
          ...buildFullUiUpdate(state),
          statusLabel: { text: msg, tooltip: msg },
        },
      },
    });
  }

  if (mode === 'export') {
    const baseRoot = commonParentDir(doneItems.map((i) => i.path));
    const exportRoot = path.join(baseRoot, 'compressed');
    fs.mkdirSync(exportRoot, { recursive: true });

    let exported = 0;
    for (const item of doneItems) {
      const relDir = path.relative(baseRoot, item.dir);
      const targetDir = relDir && !relDir.startsWith('..')
        ? path.join(exportRoot, relDir)
        : exportRoot;
      fs.mkdirSync(targetDir, { recursive: true });
      const baseName = path.basename(item.path, path.extname(item.path));
      const destPath = path.join(targetDir, `${baseName}${item.outExt}`);
      fs.copyFileSync(item.outPath, destPath);
      exported += 1;
    }

    const msg = `已保存 ${exported} 张副本至 ${shortenHome(exportRoot)} · ${change}`;
    return out({
      sound: { src: 'Hero' },
      open: { type: 'file', src: exportRoot },
      notification: {
        post: {
          title: 'Image Optimizer',
          text: msg,
        },
      },
      update: {
        ids: {
          statusLabel: { text: msg, tooltip: msg },
        },
      },
    });
  }

  out({});
}

async function handleOpenFile(args) {
  const [which, sessionId, uid] = args;
  const state = readState(sessionId);
  if (!state) return out({});
  const item = state.items.find((i) => i.uid === uid);
  if (!item) return out({});

  if (which === 'orig' && fs.existsSync(item.path)) {
    return out({ open: { type: 'file', src: item.path } });
  }
  if (which === 'comp' && item.outPath && fs.existsSync(item.outPath)) {
    return out({ open: { type: 'file', src: item.outPath } });
  }
  if (which === 'reveal' && fs.existsSync(item.path)) {
    try {
      execFileSync('/usr/bin/open', ['-R', item.path], { stdio: 'ignore' });
    } catch {
      // ignore
    }
    return out({});
  }
  out({});
}

function handleCleanup(args) {
  const [sessionId] = args;
  const dir = sessionDirFor(sessionId);
  if (dir && fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  out({});
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  switch (cmd) {
    case 'menu':
      return handleMenu(...args);
    case 'toolbar':
      return handleToolbar(args);
    case 'settings':
      return out(settingsSheet(args[0]));
    case 'save-settings':
      return handleSaveSettings(args);
    case 'init':
      return handleInitOrReload('init', args);
    case 'finder':
      return handleInitOrReload('finder', args);
    case 'scan':
      return handleInitOrReload('scan', args);
    case 'picked':
      return handleInitOrReload('picked', args);
    case 'rescan-recursive':
      return handleInitOrReload('rescan-recursive', args);
    case 'select':
      return handleSelect(args);
    case 'check':
      return handleCheck(args);
    case 'compress':
      return handleCompress(args);
    case 'poll':
      return handlePoll(args);
    case 'confirm-overwrite':
      return confirmOverwrite(args[0]);
    case 'apply':
      return handleApply(args);
    case 'open-file':
      return handleOpenFile(args);
    case 'cleanup':
      return handleCleanup(args);
    default:
      out({});
  }
}

main().catch((err) => {
  out({
    update: {
      ids: {
        statusLabel: { text: `出错：${err?.message || String(err)}` },
      },
    },
  });
});

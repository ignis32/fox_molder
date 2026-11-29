import { Viewer } from './viewer.js';
import { parseFile } from './loaders.js';
import { makeZip, stlBinary, download } from './export.js';
import { t, locales, getLang, setLang, onLangChange, applyDom, langName } from './i18n.js';

const $ = (id) => document.getElementById(id);
const viewer = new Viewer($('view'));

// ---------- worker RPC ----------
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let seq = 0;
const pending = new Map();
worker.onmessage = (e) => {
  const { id, ok, result, error, i18n } = e.data;
  const p = pending.get(id);
  pending.delete(id);
  ok ? p.resolve(result) : p.reject(Object.assign(new Error(error), { i18n }));
};
worker.onerror = (e) => setStatus('status.engineError', { error: e.message });
function call(cmd, args, transfer = []) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, cmd, args }, transfer);
  });
}

// ---------- state ----------
const state = { modelName: null, prep: null, result: null, type: 'two', partingMode: 'auto', layout: 'open', earPos: 'bed', boltMount: 'ears' };

// Status line keeps its key, so it can be re-translated on a language switch.
let statusMsg = null;
function setStatus(key, params) {
  statusMsg = key ? { key, params } : null;
  renderStatus();
}
function renderStatus() {
  const s = $('status');
  s.textContent = statusMsg ? t(statusMsg) : '';
  s.classList.toggle('on', !!statusMsg);
}

// An error is shown from its i18n message when the engine sent one.
const errMsg = (err) => err?.i18n || err?.message || String(err);

function params() {
  const num = (id) => parseFloat($(id).value);
  const type = state.type;
  const o = $('orientation');
  return {
    type,
    orientation: o.value,
    orientationLabel: o.options[o.selectedIndex].text,
    spin: num('spin'),
    scale: num('scale') || 100,
    wall: type === 'kit' ? num('kitWall') : num('wall'),
    pour: type === 'kit' ? num('pourKit') : num('pour'),
    vent: $('vent').checked,
    ventD: num('ventD'),
    nutSide: $('nutSide').value,
    boltOffset: num('boltOffset'),
    boltMargin: num('boltMargin'),
    earH: num('earH'),
    earPos: state.earPos,
    boltMount: state.boltMount,
    cornerR: num('cornerR'),
    edgeR: num('edgeR'),
    lip: $('lip').checked,
    closure: $('closure').value,
    partingMode: state.partingMode,
    partingZ: num('partingZ'),
    kitShape: $('kitShape').value,
    layout: state.layout,
    rows: num('rows'),
    cols: num('cols'),
    gap: num('gap'),
    floor: num('floor'),
    rim: num('rim'),
  };
}

function syncVisibility() {
  for (const el of document.querySelectorAll('[data-for]')) {
    el.hidden = !el.dataset.for.split(' ').includes(state.type);
  }
  $('typeHint').textContent = t(`hint.${state.type}`);
  $('partingRow').hidden = !(state.type === 'two' && state.partingMode === 'manual');
  $('ventRow').hidden = !$('vent').checked;
  $('boltRows').hidden = $('closure').value !== 'bolts';
  for (const el of document.querySelectorAll('[data-bolt]')) el.hidden = el.dataset.bolt !== state.boltMount;
  if (state.boltMount === 'ears' && state.earPos === 'full') $('earHRow').hidden = true;
}

function segmented(id, key, after) {
  const box = $(id);
  box.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    for (const x of box.children) x.classList.toggle('on', x === b);
    state[key] = b.dataset.v;
    after?.();
  });
}

// ---------- pipeline: load -> prepare (orientation/scale) -> build ----------
let busy = false;
let again = null; // 'prepare' | 'build' requested while busy

async function run(stage) {
  if (!state.modelName) return;
  if (busy) {
    if (again !== 'prepare') again = stage;
    return;
  }
  busy = true;
  try {
    const P = params();
    if (stage === 'prepare') {
      setStatus('status.preparing');
      state.prep = await call('prepare', { orientation: P.orientation, scale: P.scale, spin: P.spin });
      viewer.setModel(state.prep.mesh);
      onPrepared();
    }
    setStatus('status.building');
    const t0 = performance.now();
    const res = await call('build', params());
    state.result = res;
    state.ms = performance.now() - t0;
    showResult(stage === 'prepare');
    setStatus(null);
  } catch (err) {
    state.result = null;
    showError(errMsg(err));
    setStatus(null);
  } finally {
    busy = false;
    if (again) {
      const s = again;
      again = null;
      run(s);
    }
  }
}

let timer = null;
function schedule(stage) {
  clearTimeout(timer);
  timer = setTimeout(() => run(stage), 250);
}

function onPrepared() {
  const { size, autoParting } = state.prep;
  const r = $('partingZ');
  r.max = size[2].toFixed(1);
  if (state.partingMode === 'auto' || +r.value > size[2]) r.value = autoParting.toFixed(1);
  renderModelInfo();
}

function renderModelInfo() {
  $('partingOut').textContent = t('unit.mm', { v: +$('partingZ').value });
  if (!state.prep) return;
  const { size, volume } = state.prep;
  const [x, y, z] = size.map((v) => Math.round(v * 10) / 10);
  $('modelInfo').hidden = false;
  $('modelInfo').innerHTML =
    `<b>${escapeHtml(state.modelName)}</b><br>` +
    escapeHtml(t('info.model', { x, y, z, ml: Math.round(volume / 100) / 10, tris: state.tris }));
}

function showResult(reframe) {
  const res = state.result;
  lastError = null;
  renderResultText();
  $('parts').innerHTML = '';
  res.parts.forEach((p, i) => {
    const li = document.createElement('li');
    li.innerHTML =
      `<input type="checkbox" checked><span class="sw" style="background:#${p.color.toString(16).padStart(6, '0')}"></span>` +
      `<span class="name"><span class="pname"></span><br><small class="pinfo" style="color:var(--muted)"></small></span>` +
      `<button class="dl">STL</button>`;
    li.querySelector('input').onchange = (e) => viewer.setPartVisible(i, e.target.checked);
    li.querySelector('.dl').onclick = () =>
      download(new Blob([stlBinary(p, p.file)], { type: 'model/stl' }), `${baseName()}_${p.file}`);
    $('parts').appendChild(li);
  });
  renderPartNames();
  $('zip').disabled = false;

  viewer.setParts(res.parts);
  viewer.showParts(true);
  const showM = $('showModel').checked && res.modelOffset;
  viewer.showModel(!!showM);
  viewer.modelGroup.position.set(...(res.modelOffset || [0, 0, 0]));
  viewer.setPlane(null);
  if (reframe) viewer.frame();
  $('empty').hidden = true;
}

// Text of the result panel, re-run on a language switch.
function renderResultText() {
  const res = state.result;
  if (!res) return;
  $('result').hidden = false;
  $('warnings').innerHTML = res.warnings.map((w) => `<div class="warn">${escapeHtml(t(w))}</div>`).join('');
  $('stats').innerHTML =
    res.stats.map(([k, v]) => `<dt>${escapeHtml(t(k))}</dt><dd>${escapeHtml(t(v))}</dd>`).join('') +
    `<dt>${escapeHtml(t('stat.time'))}</dt><dd>${escapeHtml(t('stat.timeValue', { s: (state.ms / 1000).toFixed(2) }))}</dd>`;
  $('notes').innerHTML = res.notes.map((n) => `<li>${escapeHtml(t(n))}</li>`).join('');
}

function renderPartNames() {
  const items = $('parts').children;
  state.result?.parts.forEach((p, i) => {
    if (!items[i]) return;
    items[i].querySelector('.pname').textContent = t(p.name);
    items[i].querySelector('.pinfo').textContent = t('part.tris', { file: p.file, tris: p.indices.length / 3 });
  });
}

let lastError = null;
function showError(msg) {
  lastError = msg;
  state.result = null;
  $('result').hidden = false;
  $('warnings').innerHTML = `<div class="err">${escapeHtml(t(msg))}</div>`;
  $('stats').innerHTML = '';
  $('notes').innerHTML = '';
  $('parts').innerHTML = '';
  $('zip').disabled = true;
  viewer.setParts([]);
  viewer.showModel(true);
  viewer.modelGroup.position.set(0, 0, 0);
}

function baseName() {
  return (state.modelName || 'model').replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N}_-]+/gu, '_');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

// ---------- file input ----------
async function openFile(file) {
  if (!file) return;
  try {
    setStatus('status.reading');
    const meshes = await parseFile(file);
    setStatus('status.checking');
    const transfer = meshes.flatMap((m) => [m.positions.buffer, m.indices?.buffer].filter(Boolean));
    const loaded = await call('load', { meshes }, transfer);
    state.modelName = file.name;
    state.tris = loaded.tris;
    $('controls').disabled = false;
    await run('prepare');
  } catch (err) {
    setStatus(null);
    showError(errMsg(err));
  }
}

$('file').onchange = (e) => openFile(e.target.files[0]);
const drop = $('drop');
for (const t of [drop, $('view')]) {
  t.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  t.addEventListener('dragleave', () => drop.classList.remove('over'));
  t.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    openFile(e.dataTransfer.files[0]);
  });
}
drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') $('file').click(); });

// ---------- controls ----------
for (const id of ['orientation', 'spin', 'scale']) $(id).addEventListener('change', () => schedule('prepare'));
for (const id of ['vent', 'closure']) $(id).addEventListener('change', syncVisibility);
for (const id of ['wall', 'kitWall', 'pour', 'pourKit', 'vent', 'ventD', 'nutSide', 'boltOffset', 'boltMargin', 'earH', 'cornerR', 'edgeR', 'lip', 'closure', 'kitShape', 'rows', 'cols', 'gap', 'floor', 'rim']) {
  $(id).addEventListener('change', () => schedule('build'));
}
segmented('type', 'type', () => { syncVisibility(); schedule('build'); viewer.frame(); });
segmented('partingMode', 'partingMode', () => {
  syncVisibility();
  if (state.partingMode === 'auto' && state.prep) $('partingZ').value = state.prep.autoParting.toFixed(1);
  schedule('build');
});
segmented('layout', 'layout', () => schedule('build'));
segmented('earPos', 'earPos', () => { syncVisibility(); schedule('build'); });
segmented('boltMount', 'boltMount', () => { syncVisibility(); schedule('build'); });

$('partingZ').addEventListener('input', (e) => {
  $('partingOut').textContent = t('unit.mm', { v: +e.target.value });
  if (state.prep) {
    // Preview the plane on the bare model while dragging.
    viewer.showParts(false);
    viewer.showModel(true);
    viewer.modelGroup.position.set(0, 0, 0);
    viewer.setPlane(+e.target.value, state.prep.size);
  }
});
$('partingZ').addEventListener('change', () => {
  viewer.showParts(true);
  schedule('build');
});

$('showModel').onchange = (e) => viewer.showModel(e.target.checked && !!state.result?.modelOffset);
$('cut').onchange = (e) => viewer.setCut(e.target.checked);
$('opacity').oninput = (e) => viewer.setOpacity(+e.target.value);
$('frame').onclick = () => viewer.frame();

$('zip').onclick = async () => {
  if (!state.result) return;
  $('zip').disabled = true;
  setStatus('status.zipping');
  try {
    const blob = await makeZip({ modelName: state.modelName, params: params(), prep: state.prep, result: state.result });
    download(blob, `${baseName()}_mold.zip`);
  } catch (err) {
    showError({ key: 'err.zip', params: { error: err.message } });
  } finally {
    $('zip').disabled = false;
    setStatus(null);
  }
};

// ---------- language ----------
function buildLangSwitch() {
  const box = $('lang');
  box.innerHTML = '';
  for (const code of Object.keys(locales).sort()) {
    const b = document.createElement('button');
    b.textContent = code.toUpperCase();
    b.title = langName(code);
    b.dataset.v = code;
    b.classList.toggle('on', code === getLang());
    b.onclick = () => setLang(code);
    box.appendChild(b);
  }
}

onLangChange(() => {
  applyDom();
  buildLangSwitch();
  syncVisibility();
  renderStatus();
  renderModelInfo();
  if (state.result) {
    renderResultText();
    renderPartNames();
  } else if (lastError) {
    showError(lastError);
  }
});

applyDom();
buildLangSwitch();
syncVisibility();
setStatus('status.engineLoading');
call('init').then(
  () => setStatus(null),
  (e) => setStatus('status.engineFailed', { error: e.message }),
);

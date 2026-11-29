import { Viewer } from './viewer.js';
import { parseFile } from './loaders.js';
import { makeZip, stlBinary, download } from './export.js';

const $ = (id) => document.getElementById(id);
const viewer = new Viewer($('view'));

// ---------- worker RPC ----------
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let seq = 0;
const pending = new Map();
worker.onmessage = (e) => {
  const { id, ok, result, error } = e.data;
  const p = pending.get(id);
  pending.delete(id);
  ok ? p.resolve(result) : p.reject(new Error(error));
};
worker.onerror = (e) => setStatus('Ошибка движка: ' + e.message);
function call(cmd, args, transfer = []) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, cmd, args }, transfer);
  });
}

// ---------- state ----------
const state = { modelName: null, prep: null, result: null, type: 'two', partingMode: 'auto', layout: 'open', earPos: 'bed', boltMount: 'ears' };

const TYPE_HINTS = {
  two: 'Жёсткая форма из двух половин со штифтами, литником и воздушными каналами. Для смолы, воска, мыла, гипса, бетона.',
  kit: 'Печатается основание с моделью и стенки. Заливаете силикон — получаете гибкую форму, в которую потом льёте отливки.',
  tray: 'Плоский лоток с ячейками до 6×6. Для льда, шоколада, мыла, свечей. Проверяет, не застрянет ли отливка.',
};

function setStatus(text) {
  const s = $('status');
  s.textContent = text || '';
  s.classList.toggle('on', !!text);
}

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
  $('typeHint').textContent = TYPE_HINTS[state.type];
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
      setStatus('Подготовка модели…');
      state.prep = await call('prepare', { orientation: P.orientation, scale: P.scale, spin: P.spin });
      viewer.setModel(state.prep.mesh);
      onPrepared();
    }
    setStatus('Строю форму…');
    const t0 = performance.now();
    const res = await call('build', params());
    state.result = res;
    showResult(res, performance.now() - t0, stage === 'prepare');
    setStatus('');
  } catch (err) {
    state.result = null;
    showError(err.message);
    setStatus('');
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
  const { size, volume, autoParting } = state.prep;
  $('modelInfo').hidden = false;
  $('modelInfo').innerHTML =
    `<b>${escapeHtml(state.modelName)}</b><br>` +
    `${size.map((v) => v.toFixed(1)).join(' × ')} мм · ${(volume / 1000).toFixed(1)} мл · ${state.tris.toLocaleString('ru-RU')} треуг.`;
  const r = $('partingZ');
  r.max = size[2].toFixed(1);
  if (state.partingMode === 'auto' || +r.value > size[2]) r.value = autoParting.toFixed(1);
  $('partingOut').textContent = `${(+r.value).toFixed(1)} мм`;
}

function showResult(res, ms, reframe) {
  $('result').hidden = false;
  $('warnings').innerHTML = res.warnings.map((w) => `<div class="warn">${escapeHtml(w)}</div>`).join('');
  $('stats').innerHTML = Object.entries(res.stats)
    .map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`)
    .join('') + `<dt>Расчёт</dt><dd>${(ms / 1000).toFixed(2)} с</dd>`;
  $('notes').innerHTML = res.notes.map((n) => `<li>${escapeHtml(n)}</li>`).join('');
  $('parts').innerHTML = '';
  res.parts.forEach((p, i) => {
    const li = document.createElement('li');
    li.innerHTML =
      `<input type="checkbox" checked><span class="sw" style="background:#${p.color.toString(16).padStart(6, '0')}"></span>` +
      `<span class="name">${escapeHtml(p.name)}<br><small style="color:var(--muted)">${p.file} · ${(p.indices.length / 3).toLocaleString('ru-RU')} треуг.</small></span>` +
      `<button class="dl">STL</button>`;
    li.querySelector('input').onchange = (e) => viewer.setPartVisible(i, e.target.checked);
    li.querySelector('.dl').onclick = () =>
      download(new Blob([stlBinary(p, p.file)], { type: 'model/stl' }), `${baseName()}_${p.file}`);
    $('parts').appendChild(li);
  });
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

function showError(msg) {
  $('result').hidden = false;
  $('warnings').innerHTML = `<div class="err">${escapeHtml(msg)}</div>`;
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
    setStatus('Читаю файл…');
    const meshes = await parseFile(file);
    setStatus('Проверяю сетку…');
    const transfer = meshes.flatMap((m) => [m.positions.buffer, m.indices?.buffer].filter(Boolean));
    const loaded = await call('load', { meshes }, transfer);
    state.modelName = file.name;
    state.tris = loaded.tris;
    $('controls').disabled = false;
    await run('prepare');
  } catch (err) {
    setStatus('');
    showError(err.message);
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
  $('partingOut').textContent = `${(+e.target.value).toFixed(1)} мм`;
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
  setStatus('Собираю архив…');
  try {
    const blob = await makeZip({ modelName: state.modelName, params: params(), prep: state.prep, result: state.result });
    download(blob, `${baseName()}_mold.zip`);
  } catch (err) {
    showError('Не удалось собрать архив: ' + err.message);
  } finally {
    $('zip').disabled = false;
    setStatus('');
  }
};

syncVisibility();
setStatus('Загрузка движка…');
call('init').then(() => setStatus(''), (e) => setStatus('Не удалось загрузить движок: ' + e.message));

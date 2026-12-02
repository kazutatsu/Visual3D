import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// ============================================================
// 1. シーン・カメラ・レンダラーの設定
// ============================================================
const container = document.getElementById('canvas-container');
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x222222);

const camera = new THREE.PerspectiveCamera(45, container.clientWidth / container.clientHeight, 0.1, 1000);
camera.position.set(5, 8, 10);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(container.clientWidth, container.clientHeight);
container.appendChild(renderer.domElement);

// 視点回転（OrbitControls）
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;

// 照明
scene.add(new THREE.AmbientLight(0xffffff, 0.6));
const dirLight = new THREE.DirectionalLight(0xffffff, 0.8);
dirLight.position.set(5, 10, 7);
scene.add(dirLight);

// ============================================================
// 2. 状態
//   moves: 棋譜（内部は 0 始まり。テキスト入出力では 1 始まり）
//   step : 現在表示している手数（0 〜 moves.length）
// ============================================================
let sizeM = 5; // 横のマス数（x 方向）
let sizeN = 5; // 縦のマス数（z 方向）
let moves = []; // { k, x, z, c }
let step = 0;
let playTimer = null;

const COLORS = { R: 0xff3333, B: 0x3333ff, G: 0x33ff33 };
const colorOf = (c) => COLORS[c] ?? 0xffffff;

// ============================================================
// 3. 盤面・コマの描画
// ============================================================
const boardGroup = new THREE.Group();
const piecesGroup = new THREE.Group();
scene.add(boardGroup);
scene.add(piecesGroup);

const sphereGeometry = new THREE.SphereGeometry(0.5, 32, 32);
let boardGeometry = null;
let boardMaterial = null;

// k 段目・(x,z) のコマの 3D 座標（x,z は 0 始まり）
function piecePosition(k, x, z) {
  return new THREE.Vector3(
    x - (sizeM - 1) / 2 + 0.5 * (k - 1),
    0.5 + (k - 1) * 0.7071,
    -z + (sizeN - 1) / 2 - 0.5 * (k - 1)
  );
}

// 選択中の段の「置き場所」マーカー（クリック判定用）
const slotGroup = new THREE.Group();
scene.add(slotGroup);
const slotGeometry = new THREE.CylinderGeometry(0.35, 0.35, 0.04, 24);
const slotMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.25, depthWrite: false });

// k 段目のボードは (横 sizeM-k+1) × (縦 sizeN-k+1) マス
function rebuildSlots() {
  while (slotGroup.children.length > 0) slotGroup.remove(slotGroup.children[0]);
  const k = parseInt(kSelect.value, 10) || 1;
  for (let x = 0; x <= sizeM - k; x++) {
    for (let z = 0; z <= sizeN - k; z++) {
      const slot = new THREE.Mesh(slotGeometry, slotMaterial);
      slot.position.copy(piecePosition(k, x, z));
      slot.userData = { x, z };
      slotGroup.add(slot);
    }
  }
}

function clearPieces() {
  while (piecesGroup.children.length > 0) {
    const obj = piecesGroup.children[0];
    obj.material.dispose(); // ジオメトリは共有なので破棄しない
    piecesGroup.remove(obj);
  }
}

function createBoard(m, n) {
  stopPlayback();
  sizeM = m;
  sizeN = n;

  while (boardGroup.children.length > 0) boardGroup.remove(boardGroup.children[0]);
  boardGeometry?.dispose();
  boardMaterial?.dispose();
  boardGeometry = new THREE.BoxGeometry(0.9, 0.2, 0.9);
  boardMaterial = new THREE.MeshStandardMaterial({ color: 0x8b5a2b });

  for (let x = 0; x < m; x++) {
    for (let z = 0; z < n; z++) {
      const cube = new THREE.Mesh(boardGeometry, boardMaterial);
      cube.position.set(x - (m - 1) / 2, 0, -z + (n - 1) / 2);
      cube.userData = { x, z }; // クリック判定用にマス座標を持たせる
      boardGroup.add(cube);
    }
  }

  controls.target.set(0, 0, 0);
  moves = [];
  step = 0;
  refreshKOptions();
  rebuildSlots();
  hideGhost();
  renderPieces();
}

// moves の先頭 step 手ぶんだけコマを並べ直す
function renderPieces() {
  clearPieces();
  for (let i = 0; i < step; i++) {
    const { k, x, z, c } = moves[i];
    const hex = colorOf(c);
    const material = new THREE.MeshStandardMaterial({ color: hex, roughness: 0.2, metalness: 0.1 });
    if (i === step - 1) {
      // 直前の1手を少し光らせて分かりやすくする
      material.emissive = new THREE.Color(hex);
      material.emissiveIntensity = 0.35;
    }
    const mesh = new THREE.Mesh(sphereGeometry, material);
    mesh.position.copy(piecePosition(k, x, z));
    piecesGroup.add(mesh);
  }
  updateUI();
}

// ============================================================
// 4. UI 要素
// ============================================================
const sizeMSelect = document.getElementById('board-m-select');
const sizeNSelect = document.getElementById('board-n-select');
const kSelect = document.getElementById('piece-k-select');
const autoToggle = document.getElementById('auto-toggle');
const cuiInput = document.getElementById('cui-input');
const statusEl = document.getElementById('status');

const firstBtn = document.getElementById('first-btn');
const prevBtn = document.getElementById('prev-btn');
const playBtn = document.getElementById('play-btn');
const nextBtn = document.getElementById('next-btn');
const lastBtn = document.getElementById('last-btn');
const stepSlider = document.getElementById('step-slider');
const stepLabel = document.getElementById('step-label');
const speedSelect = document.getElementById('speed-select');

const selectedColor = () => document.querySelector('input[name="piece-color"]:checked').value;
const selectedK = () => parseInt(kSelect.value, 10);

function setStatus(msg) {
  statusEl.textContent = msg;
}

// k の選択肢は盤面の小さい方の辺まで
function refreshKOptions() {
  const prev = parseInt(kSelect.value, 10) || 1;
  const max = Math.min(sizeM, sizeN);
  kSelect.innerHTML = '';
  for (let k = 1; k <= max; k++) {
    const opt = document.createElement('option');
    opt.value = String(k);
    opt.textContent = String(k);
    kSelect.appendChild(opt);
  }
  kSelect.value = String(Math.min(prev, max));
}

function updateUI() {
  stepSlider.max = String(moves.length);
  stepSlider.value = String(step);
  stepLabel.textContent = `${step} / ${moves.length} 手`;
  firstBtn.disabled = prevBtn.disabled = step === 0;
  nextBtn.disabled = lastBtn.disabled = step >= moves.length;
  playBtn.disabled = moves.length === 0;
  playBtn.textContent = playTimer ? '⏸ 停止' : '▶ 再生';
  cuiInput.value = exportText();
}

// ============================================================
// 5. 棋譜の入出力
// ============================================================
function exportText() {
  const header = `size=${sizeM}x${sizeN}`;
  const body = moves.map((m) => `${m.k},${m.x + 1},${m.z + 1},${m.c}`);
  return [header, ...body].join('\n');
}

// k 段目のボードは (sizeM-k+1)×(sizeN-k+1) マス。x,z はそのボードの左下から 0 始まり
function isInBounds(k, x, z) {
  return (
    Number.isInteger(k) && Number.isInteger(x) && Number.isInteger(z) &&
    k >= 1 && x >= 0 && z >= 0 &&
    x + k - 1 < sizeM && z + k - 1 < sizeN
  );
}

function isOccupied(k, x, z, upto = moves.length) {
  for (let i = 0; i < upto; i++) {
    const m = moves[i];
    if (m.k === k && m.x === x && m.z === z) return true;
  }
  return false;
}

function loadKifu(text) {
  stopPlayback();
  const tokens = text.split(/\s+/).filter((t) => t.length > 0);

  // size=MxN があれば先に盤面サイズを反映
  const sizeToken = tokens.find((t) => /^size=\d+x\d+$/i.test(t));
  if (sizeToken) {
    const [, m, n] = sizeToken.match(/^size=(\d+)x(\d+)$/i);
    const mm = parseInt(m, 10);
    const nn = parseInt(n, 10);
    if (mm >= 1 && mm <= 9 && nn >= 1 && nn <= 9) {
      sizeMSelect.value = String(mm);
      sizeNSelect.value = String(nn);
      createBoard(mm, nn);
    } else {
      setStatus('size は 1〜9 の範囲で指定してください。現在の盤面サイズで読み込みます。');
    }
  }

  const loaded = [];
  const skipped = [];
  moves = [];

  for (const token of tokens) {
    if (/^size=/i.test(token)) continue;
    const parts = token.split(',');
    if (parts.length !== 4) { skipped.push(token); continue; }

    const k = parseInt(parts[0], 10);
    const x = parseInt(parts[1], 10) - 1;
    const z = parseInt(parts[2], 10) - 1;
    const c = parts[3].trim().toUpperCase();

    if (!isInBounds(k, x, z) || isOccupied(k, x, z, loaded.length) || !c) {
      skipped.push(token);
      continue;
    }
    loaded.push({ k, x, z, c });
    moves = loaded; // isOccupied は moves を見るので同期しておく
  }

  moves = loaded;
  step = moves.length;
  renderPieces();

  setStatus(
    skipped.length === 0
      ? `${moves.length}手を読み込みました。`
      : `${moves.length}手を読み込み、${skipped.length}件を無視しました: ${skipped.slice(0, 3).join(' ')}${skipped.length > 3 ? ' …' : ''}`
  );
}

async function copyKifu() {
  const text = exportText();
  try {
    await navigator.clipboard.writeText(text);
    setStatus('棋譜をコピーしました。');
  } catch {
    cuiInput.select();
    document.execCommand('copy');
    setStatus('棋譜をコピーしました。');
  }
}

function downloadKifu() {
  const blob = new Blob([exportText() + '\n'], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'upperhand-kifu.txt';
  a.click();
  URL.revokeObjectURL(url);
}

// ============================================================
// 6. 再生
// ============================================================
function stopPlayback() {
  if (playTimer) {
    clearInterval(playTimer);
    playTimer = null;
  }
}

function startPlayback() {
  if (moves.length === 0) return;
  if (step >= moves.length) step = 0; // 最後まで進んでいたら最初から
  renderPieces();
  playTimer = setInterval(() => {
    if (step >= moves.length) {
      stopPlayback();
      updateUI();
      return;
    }
    step++;
    renderPieces();
    if (step >= moves.length) stopPlayback();
    updateUI();
  }, parseInt(speedSelect.value, 10));
  updateUI();
}

function goTo(n) {
  stopPlayback();
  step = Math.max(0, Math.min(moves.length, n));
  renderPieces();
}

// ============================================================
// 7. クリックでコマを置く
// ============================================================
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();

// 配置プレビュー（半透明のコマ）
const ghostMaterial = new THREE.MeshStandardMaterial({
  color: 0xffffff, transparent: true, opacity: 0.45, depthWrite: false,
});
const ghost = new THREE.Mesh(sphereGeometry, ghostMaterial);
ghost.visible = false;
scene.add(ghost);

let hoverCell = null; // { x, z }

function pickCell(event) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  const hit = raycaster.intersectObjects(slotGroup.children, false)[0];
  return hit ? { x: hit.object.userData.x, z: hit.object.userData.z } : null;
}

function hideGhost() {
  hoverCell = null;
  ghost.visible = false;
}

function updateGhost() {
  if (!hoverCell) { ghost.visible = false; return; }
  const k = selectedK();
  const { x, z } = hoverCell;
  const occupied = isOccupied(k, x, z, step);
  ghost.position.copy(piecePosition(k, x, z));
  ghostMaterial.color.setHex(occupied ? 0x888888 : colorOf(selectedColor()));
  ghostMaterial.opacity = occupied ? 0.2 : 0.45;
  ghost.visible = true;
}

function placePiece(cell) {
  const k = selectedK();
  const { x, z } = cell;
  const c = selectedColor();

  if (!isInBounds(k, x, z)) return;
  if (isOccupied(k, x, z, step)) {
    setStatus('その位置にはすでにコマがあります。');
    return;
  }

  stopPlayback();
  // 途中の手から置いた場合は、それ以降の手を捨てて分岐する
  if (step < moves.length) moves.length = step;
  moves.push({ k, x, z, c });
  step = moves.length;

  if (autoToggle.checked && (c === 'R' || c === 'B')) {
    const next = c === 'R' ? 'B' : 'R';
    document.querySelector(`input[name="piece-color"][value="${next}"]`).checked = true;
  }

  setStatus('');
  renderPieces();
  updateGhost();
}

// OrbitControls のドラッグとクリックを区別する
let downPos = null;
renderer.domElement.addEventListener('pointerdown', (e) => {
  downPos = { x: e.clientX, y: e.clientY };
});
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!downPos || e.button !== 0) return;
  const moved = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
  downPos = null;
  if (moved > 5) return; // ドラッグ（視点回転）
  const cell = pickCell(e);
  if (cell) placePiece(cell);
});
renderer.domElement.addEventListener('pointermove', (e) => {
  if (e.buttons !== 0) { hideGhost(); return; } // ドラッグ中は非表示
  hoverCell = pickCell(e);
  updateGhost();
});
renderer.domElement.addEventListener('pointerleave', hideGhost);

// ============================================================
// 8. イベント登録
// ============================================================
function handleSizeChange() {
  createBoard(parseInt(sizeMSelect.value, 10), parseInt(sizeNSelect.value, 10));
  setStatus('');
}
sizeMSelect.addEventListener('change', handleSizeChange);
sizeNSelect.addEventListener('change', handleSizeChange);

kSelect.addEventListener('change', () => { rebuildSlots(); hideGhost(); });
document.querySelectorAll('input[name="piece-color"]').forEach((r) => r.addEventListener('change', updateGhost));

document.getElementById('apply-btn').addEventListener('click', () => loadKifu(cuiInput.value));
document.getElementById('copy-btn').addEventListener('click', copyKifu);
document.getElementById('download-btn').addEventListener('click', downloadKifu);

document.getElementById('undo-btn').addEventListener('click', () => {
  stopPlayback();
  moves.pop();
  step = Math.min(step, moves.length);
  renderPieces();
});
document.getElementById('clear-btn').addEventListener('click', () => {
  stopPlayback();
  moves = [];
  step = 0;
  setStatus('');
  renderPieces();
});

firstBtn.addEventListener('click', () => goTo(0));
prevBtn.addEventListener('click', () => goTo(step - 1));
nextBtn.addEventListener('click', () => goTo(step + 1));
lastBtn.addEventListener('click', () => goTo(moves.length));
playBtn.addEventListener('click', () => (playTimer ? (stopPlayback(), updateUI()) : startPlayback()));
stepSlider.addEventListener('input', () => goTo(parseInt(stepSlider.value, 10)));
speedSelect.addEventListener('change', () => {
  if (playTimer) { stopPlayback(); startPlayback(); } // 再生中なら新しい速度で再開
});

// ============================================================
// 9. 初期化・アニメーションループ
// ============================================================
createBoard(5, 5); // 初期盤面サイズは5x5

function animate() {
  requestAnimationFrame(animate);
  controls.update();
  renderer.render(scene, camera);
}
animate();

window.addEventListener('resize', () => {
  camera.aspect = container.clientWidth / container.clientHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(container.clientWidth, container.clientHeight);
});

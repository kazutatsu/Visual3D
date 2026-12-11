import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// バージョン表記（更新するときはここだけ書き換える）
const VERSION = '0.3.3';
const VERSION_DATE = '2026-12-02';
document.getElementById('version').textContent = `UpperHand 3D Visualizer v${VERSION} (${VERSION_DATE})`;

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
//   moves: 棋譜（プレイヤーが置いた手のみ。内部は 0 始まり、テキスト入出力では 1 始まり）
//   step : 現在表示している手数（0 〜 moves.length）
//   state: 先頭 step 手ぶんを再生した盤面（自動配置のコマを含む）
// ============================================================
let sizeM = 5; // 横のマス数（x 方向）
let sizeN = 5; // 縦のマス数（z 方向）
let moves = []; // { k, x, z, c }
let step = 0;
let limits = { R: 1, B: 1 }; // 持ちコマ数（R=先手, B=後手）。createBoard で盤面サイズに合わせて初期化
let state = { map: new Map(), pieces: [] };
let playTimer = null;

const NEUTRAL = 'N'; // 中立コマ（どちらのプレイヤーのものでもない）
const COLORS = { R: 0xff3333, B: 0x3333ff, G: 0x33ff33, [NEUTRAL]: 0xdddddd };
const colorOf = (c) => COLORS[c] ?? 0xffffff;

// ============================================================
// 3. ルール
//   ・k 段目のボードは (sizeM-k+1)×(sizeN-k+1) マス。x,z はそのボードの左下から 0 始まり
//   ・k ≥ 2 の (x,z) は、下の段の (x,z),(x+1,z),(x,z+1),(x+1,z+1) が全て埋まっていれば置ける
//   ・その4つのうち3つ以上が同じ色なら、その色のコマが自動で置かれる（連鎖あり）
//   ・横も縦も奇数の盤面では、開始時に1段目の中央へ中立コマが置かれる（どの色にも数えない）
// ============================================================
const key = (k, x, z) => `${k},${x},${z}`;
const maxLevel = () => Math.min(sizeM, sizeN);

// 持ちコマ数の初期値
//   ピラミッドの総数 T = Σ_{k=1..a} (m-k+1)(n-k+1) = a(a+1)(3b-a+1)/6   （a=min(m,n), b=max(m,n)）
//   中立コマがあれば（m,n が両方奇数）1 を引いて N とし、2人で分ける。
//   N が奇数なら先手（R）が1つ多い: 先手 = ceil(N/2), 後手 = floor(N/2)
function pyramidTotal(m, n) {
  const a = Math.min(m, n);
  const b = Math.max(m, n);
  return (a * (a + 1) * (3 * b - a + 1)) / 6;
}

function defaultLimits() {
  const neutral = sizeM % 2 === 1 && sizeN % 2 === 1 ? 1 : 0;
  const n = pyramidTotal(sizeM, sizeN) - neutral;
  return { R: Math.max(1, Math.ceil(n / 2)), B: Math.max(1, Math.floor(n / 2)) };
}

// 色ごとの持ちコマ数（R 以外は後手と同じ数として扱う）
const limitOf = (c) => (c === 'R' ? limits.R : limits.B);

function isInBounds(k, x, z) {
  return (
    Number.isInteger(k) && Number.isInteger(x) && Number.isInteger(z) &&
    k >= 1 && k <= maxLevel() && x >= 0 && z >= 0 &&
    x + k - 1 < sizeM && z + k - 1 < sizeN
  );
}

function supportsOf(k, x, z) {
  return [
    key(k - 1, x, z), key(k - 1, x + 1, z),
    key(k - 1, x, z + 1), key(k - 1, x + 1, z + 1),
  ];
}

function canPlace(k, x, z, map) {
  if (!isInBounds(k, x, z) || map.has(key(k, x, z))) return false;
  if (k === 1) return true;
  return supportsOf(k, x, z).every((s) => map.has(s));
}

// 3つ以上が同じ色ならその色を返す
function majorityColor(supports) {
  const counts = {};
  for (const p of supports) {
    if (p.c === NEUTRAL) continue; // 中立コマはどちらの色にも数えない
    counts[p.c] = (counts[p.c] || 0) + 1;
  }
  return Object.keys(counts).find((c) => counts[c] >= 3) ?? null;
}

// 先頭 upto 手を順に置いたときの盤面を作る
function simulate(upto) {
  const map = new Map();
  const pieces = [];
  const placed = {}; // 色ごとに置いたコマの数（自動配置も含む。中立コマは除く）
  let winner = null; // 持ちコマを先に全て置き終えた色
  let winMove = -1;  // そのコマが置かれた手のインデックス
  const put = (k, x, z, c, moveIndex, auto) => {
    const p = { k, x, z, c, moveIndex, auto };
    map.set(key(k, x, z), p);
    pieces.push(p);
    if (c !== NEUTRAL) {
      placed[c] = (placed[c] || 0) + 1;
      if (winner === null && placed[c] >= limitOf(c)) {
        winner = c;
        winMove = moveIndex;
      }
    }
  };

  // 奇数×奇数の盤面は、1段目の中央に中立コマを置いてから始める
  if (sizeM % 2 === 1 && sizeN % 2 === 1) {
    put(1, (sizeM - 1) / 2, (sizeN - 1) / 2, NEUTRAL, -1, false);
  }

  for (let i = 0; i < upto; i++) {
    const m = moves[i];
    put(m.k, m.x, m.z, m.c, i, false);

    // 自動配置を、置ける場所がなくなるまで繰り返す（上の段へ連鎖する）
    let changed = true;
    while (changed) {
      changed = false;
      for (let k = 2; k <= maxLevel(); k++) {
        for (let x = 0; x <= sizeM - k; x++) {
          for (let z = 0; z <= sizeN - k; z++) {
            if (map.has(key(k, x, z))) continue;
            const sup = supportsOf(k, x, z).map((s) => map.get(s));
            if (sup.some((p) => !p)) continue;
            const c = majorityColor(sup);
            if (c) {
              put(k, x, z, c, i, true);
              changed = true;
            }
          }
        }
      }
    }
  }
  return { map, pieces, placed, winner, winMove };
}

// ============================================================
// 4. 盤面・コマの描画
// ============================================================
const boardGroup = new THREE.Group();
const piecesGroup = new THREE.Group();
const slotGroup = new THREE.Group();
scene.add(boardGroup);
scene.add(piecesGroup);
scene.add(slotGroup);

const sphereGeometry = new THREE.SphereGeometry(0.5, 32, 32);
const slotGeometry = new THREE.CylinderGeometry(0.35, 0.35, 0.04, 24);
const slotMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.25, depthWrite: false });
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

function clearPieces() {
  while (piecesGroup.children.length > 0) {
    const obj = piecesGroup.children[0];
    obj.material.dispose(); // ジオメトリは共有なので破棄しない
    piecesGroup.remove(obj);
  }
}

// 選んでいる段で、いま置ける場所だけにマーカーを出す（クリック判定にも使う）
function rebuildSlots() {
  while (slotGroup.children.length > 0) slotGroup.remove(slotGroup.children[0]);
  if (state.winner) {
    slotInfo.textContent = 'ゲーム終了です。';
    return;
  }
  for (let k = 1; k <= maxLevel(); k++) {
    for (let x = 0; x <= sizeM - k; x++) {
      for (let z = 0; z <= sizeN - k; z++) {
        if (!canPlace(k, x, z, state.map)) continue;
        const slot = new THREE.Mesh(slotGeometry, slotMaterial);
        slot.position.copy(piecePosition(k, x, z));
        slot.userData = { k, x, z };
        slotGroup.add(slot);
      }
    }
  }
  slotInfo.textContent = slotGroup.children.length === 0 ? 'いま置ける場所がありません。' : '';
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
      boardGroup.add(cube);
    }
  }

  controls.target.set(0, 0, 0);
  limits = defaultLimits();
  moves = [];
  step = 0;
  hideGhost();
  renderPieces();
}

// moves の先頭 step 手ぶんのコマ（自動配置を含む）を並べ直す
function renderPieces() {
  state = simulate(step);
  clearPieces();
  for (const p of state.pieces) {
    const hex = colorOf(p.c);
    const material = new THREE.MeshStandardMaterial({ color: hex, roughness: 0.2, metalness: 0.1 });
    if (p.moveIndex >= 0 && p.moveIndex === step - 1) {
      // 直前の1手（とそれで自動配置されたコマ）を少し光らせる
      material.emissive = new THREE.Color(hex);
      material.emissiveIntensity = 0.35;
    }
    const mesh = new THREE.Mesh(sphereGeometry, material);
    mesh.position.copy(piecePosition(p.k, p.x, p.z));
    piecesGroup.add(mesh);
  }
  rebuildSlots();
  syncTurnColor();
  updateUI();
}

// ============================================================
// 5. UI 要素
// ============================================================
const sizeMSelect = document.getElementById('board-m-select');
const sizeNSelect = document.getElementById('board-n-select');
const slotInfo = document.getElementById('slot-info');
const stockInfo = document.getElementById('stock-info');
const resultEl = document.getElementById('result');
const autoToggle = document.getElementById('auto-toggle');
const cuiInput = document.getElementById('cui-input');
const statusEl = document.getElementById('status');
const tikzOutput = document.getElementById('tikz-output');

const firstBtn = document.getElementById('first-btn');
const prevBtn = document.getElementById('prev-btn');
const playBtn = document.getElementById('play-btn');
const nextBtn = document.getElementById('next-btn');
const lastBtn = document.getElementById('last-btn');
const stepSlider = document.getElementById('step-slider');
const stepLabel = document.getElementById('step-label');
const speedSelect = document.getElementById('speed-select');

const selectedColor = () => document.querySelector('input[name="piece-color"]:checked').value;

function setStatus(msg) {
  statusEl.textContent = msg;
}

// 自動交代がオンのとき、置く色を「いま表示している最後の手と反対の色」にそろえる
// （棋譜の読み込み・巻き戻し・再生のあとでも、次の手番の色になる）
function syncTurnColor() {
  if (!autoToggle.checked) return;
  let next = 'R'; // まだ1手も置かれていなければ先手（R）
  if (step > 0) {
    const last = moves[step - 1].c;
    next = last === 'R' ? 'B' : last === 'B' ? 'R' : null; // G は交代の対象外
  }
  if (next) document.querySelector(`input[name="piece-color"][value="${next}"]`).checked = true;
}

function updateUI() {
  stepSlider.max = String(moves.length);
  stepSlider.value = String(step);
  stepLabel.textContent = `${step} / ${moves.length} 手`;
  firstBtn.disabled = prevBtn.disabled = step === 0;
  nextBtn.disabled = lastBtn.disabled = step >= moves.length;
  playBtn.disabled = moves.length === 0;
  playBtn.textContent = playTimer ? '⏸ 停止' : '▶ 再生';
  // 残りの持ちコマと勝敗の表示
  const players = [['R', '先手'], ['B', '後手']];
  if (state.placed.G) players.push(['G', '']);
  stockInfo.textContent = players
    .map(([c, name]) => {
      const left = Math.max(0, limitOf(c) - (state.placed[c] || 0));
      return `${name ? name + ' ' : ''}${c}: 残り ${left} / ${limitOf(c)}`;
    })
    .join('\n');
  resultEl.textContent = state.winner ? `🏆 ${state.winner} の勝ち（持ちコマを全て置きました）` : '';
  cuiInput.value = exportText();
  tikzOutput.value = exportTikz();
}

// ============================================================
// 6. 棋譜の入出力（自動配置のコマは棋譜に含めない）
// ============================================================
function exportText() {
  const header = `size=${sizeM}x${sizeN}`;
  const body = moves.map((m) => `${m.k},${m.x + 1},${m.z + 1},${m.c}`);
  return [header, ...body].join('\n');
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
  moves = loaded; // simulate は moves を見るので、読み込み中のリストを指しておく

  for (const token of tokens) {
    if (/^(size|pieces)=/i.test(token)) continue;
    const parts = token.split(',');
    if (parts.length !== 4) { skipped.push(token); continue; }

    const k = parseInt(parts[0], 10);
    const x = parseInt(parts[1], 10) - 1;
    const z = parseInt(parts[2], 10) - 1;
    const c = parts[3].trim().toUpperCase();

    // ここまでの手を再生した盤面で、置ける手かどうかを確かめる
    const sim = simulate(loaded.length);
    const { map } = sim;
    if (sim.winner || !c || c === NEUTRAL || !canPlace(k, x, z, map)) {
      skipped.push(token);
      continue;
    }
    loaded.push({ k, x, z, c });
  }

  step = moves.length;
  renderPieces();

  setStatus(
    skipped.length === 0
      ? `${moves.length}手を読み込みました。`
      : `${moves.length}手を読み込み、置けない手 ${skipped.length}件を無視しました: ${skipped.slice(0, 3).join(' ')}${skipped.length > 3 ? ' …' : ''}`
  );
}

// ボタンの文字を一時的に変えて、押した結果をその場で見せる
function flash(btn, label) {
  if (!btn) return;
  if (btn.dataset.label === undefined) btn.dataset.label = btn.textContent;
  btn.textContent = label;
  clearTimeout(btn._flashTimer);
  btn._flashTimer = setTimeout(() => { btn.textContent = btn.dataset.label; }, 1500);
}

// クリップボードへコピー。成功したかどうかを返す
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 下の代替手段を試す
  }
  const tmp = document.createElement('textarea');
  tmp.value = text;
  tmp.style.position = 'fixed';
  tmp.style.opacity = '0';
  document.body.appendChild(tmp);
  tmp.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  tmp.remove();
  return ok;
}

async function copyWithFeedback(text, btn, doneMessage) {
  const ok = await copyText(text);
  flash(btn, ok ? 'コピーしました ✓' : 'コピー失敗');
  setStatus(ok ? doneMessage : 'このページからはコピーできませんでした。テキスト欄を選んで手動でコピーしてください。');
}

function downloadText(text, filename, btn) {
  try {
    const blob = new Blob([text + '\n'], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a); // 一部のブラウザでは DOM に載せないと動かない
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000); // すぐ破棄すると保存が中断されることがある
    flash(btn, '保存を実行 ✓');
    setStatus(`${filename} の保存を実行しました。保存されない場合は、ブラウザがダウンロードを止めている可能性があります。`);
  } catch (err) {
    flash(btn, '保存失敗');
    setStatus('保存に失敗しました。テキスト欄を選んで手動でコピーしてください。');
    console.error(err);
  }
}

// ------------------------------------------------------------
// TikZ 出力
//   \putstone{k}{x}{z}{手数}{色}
//   連鎖（自動配置）で置かれたコマは、きっかけになった手の手数に ' を付ける（例: 4'）
//   中立コマは手数を空にし、色は gray で、最初に出力する（例: \putstone{1}{3}{3}{}{gray}）
// ------------------------------------------------------------
const TIKZ_COLORS = { R: 'black', B: 'white', G: 'gray', [NEUTRAL]: 'gray' };

function exportTikz() {
  const { pieces } = simulate(moves.length);
  const stones = pieces
    .map((p) => {
      // 中立コマ（moveIndex が -1）は手数を空にする
      const label = p.moveIndex < 0 ? '' : `${p.moveIndex + 1}${p.auto ? "'" : ''}`;
      const color = TIKZ_COLORS[p.c] ?? 'gray';
      return `      \\putstone{${p.k}}{${p.x + 1}}{${p.z + 1}}{${label}}{${color}}`;
    });

  return [
    '\\begin{figure}[H]',
    '  \\centering',
    '  \\begin{tikzpicture}',
    '    \\begin{scope}',
    `      \\pgfmathsetmacro{\\M}{${sizeM}} %横`,
    `      \\pgfmathsetmacro{\\N}{${sizeN}} %縦`,
    `      \\pgfmathsetmacro{\\K}{${maxLevel()}} %段目まで`,
    '      \\drawboard',
    ...stones,
    '    \\end{scope}',
    '  \\end{tikzpicture}',
    '  \\caption{}',
    '  \\label{}',
    '\\end{figure}',
  ].join('\n');
}

// ============================================================
// 7. 再生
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
// 8. クリックでコマを置く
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

let hoverCell = null; // { k, x, z }

function pickCell(event) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  const hit = raycaster.intersectObjects(slotGroup.children, false)[0];
  return hit ? { ...hit.object.userData } : null; // { k, x, z }
}

function hideGhost() {
  hoverCell = null;
  ghost.visible = false;
}

function updateGhost() {
  if (!hoverCell || !canPlace(hoverCell.k, hoverCell.x, hoverCell.z, state.map)) {
    ghost.visible = false;
    return;
  }
  ghost.position.copy(piecePosition(hoverCell.k, hoverCell.x, hoverCell.z));
  ghostMaterial.color.setHex(colorOf(selectedColor()));
  ghost.visible = true;
}

function placePiece(cell) {
  const { k, x, z } = cell;
  const c = selectedColor();

  if (state.winner || !canPlace(k, x, z, state.map)) return;

  stopPlayback();
  // 途中の手から置いた場合は、それ以降の手を捨てて分岐する
  if (step < moves.length) moves.length = step;
  moves.push({ k, x, z, c });
  step = moves.length;

  renderPieces();

  const autoCount = state.pieces.filter((p) => p.auto && p.moveIndex === step - 1).length;
  setStatus(autoCount > 0 ? `3つ以上が同じ色だったため、コマが自動で ${autoCount} 個置かれました。` : '');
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
// 9. イベント登録
// ============================================================
function handleSizeChange() {
  createBoard(parseInt(sizeMSelect.value, 10), parseInt(sizeNSelect.value, 10));
  setStatus('');
}
sizeMSelect.addEventListener('change', handleSizeChange);
sizeNSelect.addEventListener('change', handleSizeChange);

autoToggle.addEventListener('change', () => { syncTurnColor(); updateGhost(); });
document.querySelectorAll('input[name="piece-color"]').forEach((r) => r.addEventListener('change', updateGhost));

document.getElementById('apply-btn').addEventListener('click', () => loadKifu(cuiInput.value));
const copyBtn = document.getElementById('copy-btn');
const downloadBtn = document.getElementById('download-btn');
const tikzCopyBtn = document.getElementById('tikz-copy-btn');
const tikzDownloadBtn = document.getElementById('tikz-download-btn');
copyBtn.addEventListener('click', () => copyWithFeedback(exportText(), copyBtn, '棋譜をコピーしました。'));
downloadBtn.addEventListener('click', () => downloadText(exportText(), 'upperhand-kifu.txt', downloadBtn));
tikzCopyBtn.addEventListener('click', () => copyWithFeedback(exportTikz(), tikzCopyBtn, 'TikZ をコピーしました。'));
tikzDownloadBtn.addEventListener('click', () => downloadText(exportTikz(), 'upperhand-kifu.tex', tikzDownloadBtn));

document.getElementById('undo-btn').addEventListener('click', () => {
  stopPlayback();
  moves.pop();
  step = Math.min(step, moves.length);
  setStatus('');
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
// 10. 初期化・アニメーションループ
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
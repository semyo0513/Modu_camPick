/* ============================================================
   tiles.js · 타일 계획, 박스 검증, 중복 병합 (순수 함수)
   - 모델 입력이 128×128로 고정이라, 타일이 클수록 얼굴이 작게 뭉개진다.
     따라서 타일 "개수"가 아니라 타일 "픽셀 크기"를 기준으로 나눈다.
   ============================================================ */

export const FINE_TILE_PX = 280; // 얼굴 폭 약 24px까지 인식되는 크기
const OVERLAP = 0.2;
const MAX_FINE_TILES = 120; // 4K에서 처리량이 폭증하지 않도록 제한
const MIN_FACE_PX = 14;

function axisStarts(length, size) {
  if (size >= length) return [0];
  const count = Math.ceil((length - size * OVERLAP) / (size * (1 - OVERLAP)));
  return Array.from({ length: count }, (_, i) => Math.round((i * (length - size)) / (count - 1)));
}

function grid(w, h, size) {
  const side = Math.min(size, Math.max(w, h));
  const tiles = [];
  for (const y of axisStarts(h, side)) {
    for (const x of axisStarts(w, side)) {
      tiles.push({ x, y, w: Math.min(side, w), h: Math.min(side, h) });
    }
  }
  return tiles;
}

// 작은 타일(뒷줄) + 중간 타일(타일 경계에 걸리는 앞줄) + 전체 화면(셀카 거리)
export function planTiles(w, h, tilePx = FINE_TILE_PX) {
  const longSide = Math.max(w, h);
  let size = tilePx;
  let tiles = grid(w, h, size);
  while (tiles.length > MAX_FINE_TILES) {
    size *= 1.1;
    tiles = grid(w, h, Math.round(size));
  }
  for (let s = Math.round(size * 2.3); s < longSide * 0.8; s = Math.round(s * 2.3)) {
    tiles.push(...grid(w, h, s));
  }
  if (tiles.length > 1) tiles.push({ x: 0, y: 0, w, h });
  return tiles;
}

export function isValidFaceBox(box, keypoints = []) {
  if (box.w < MIN_FACE_PX || box.h < MIN_FACE_PX) return false;
  const aspect = box.w / box.h;
  if (aspect < 0.6 || aspect > 1.6) return false;

  // 키포인트(두 눈, 코, 입) 4개 중 2개 이상이 박스 안에 있어야 한다
  if (keypoints.length >= 4) {
    const inside = keypoints
      .slice(0, 4)
      .filter((k) => k.x >= box.x && k.x <= box.x + box.w && k.y >= box.y && k.y <= box.y + box.h);
    if (inside.length < 2) return false;
  }
  return true;
}

// 화면 가장자리가 아닌 타일 경계에 닿은 박스 = 얼굴이 잘렸을 가능성이 큼
export function touchesInnerEdge(box, tile, frameW, frameH) {
  const m = 2;
  return (
    (tile.x > 0 && box.x <= tile.x + m) ||
    (tile.y > 0 && box.y <= tile.y + m) ||
    (tile.x + tile.w < frameW && box.x + box.w >= tile.x + tile.w - m) ||
    (tile.y + tile.h < frameH && box.y + box.h >= tile.y + tile.h - m)
  );
}

export function isSameFace(a, b) {
  const iw = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const ih = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (iw <= 0 || ih <= 0) return false;
  const inter = iw * ih;
  const areaA = a.w * a.h;
  const areaB = b.w * b.h;
  // 잘린 얼굴은 IoU가 낮으므로 "작은 박스 대비 겹침"도 함께 본다
  return inter / (areaA + areaB - inter) > 0.35 || inter / Math.min(areaA, areaB) > 0.6;
}

// 큰 얼굴의 안쪽이나 바로 아래(목·상체)에 있는 훨씬 작은 박스는
// 귀, 머리카락, 옷 주름을 얼굴로 착각한 것이다. 뒷사람은 몸에 가려 그 위치에 보일 수 없다.
export function dropBodyParts(boxes) {
  return boxes.filter((b) => {
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    return !boxes.some(
      (big) =>
        big.w * 0.5 > b.w &&
        big.score > b.score &&
        Math.abs(cx - (big.x + big.w / 2)) < big.w * 0.75 &&
        cy > big.y &&
        cy < big.y + big.h * 2.2
    );
  });
}

// 점수순으로 남기고 같은 얼굴의 중복 박스를 제거한다
export function mergeBoxes(boxes) {
  const rank = (b) => b.score - (b.isCut ? 1 : 0);
  const kept = [];
  for (const box of [...boxes].sort((a, b) => rank(b) - rank(a))) {
    if (!kept.some((k) => isSameFace(k, box))) kept.push(box);
  }
  return kept;
}

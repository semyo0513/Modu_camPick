/* ============================================================
   scanner.js · 학급 스캔
   - 몇 초 동안 여러 장을 탐지해 결과를 누적한다.
     한 순간 고개를 숙이거나 가려진 학생도 다른 장에서 잡히면 포함된다.
   ============================================================ */

import { isSameFace, mergeBoxes } from "./tiles.js";

const SCAN_MS = 4000;
const MIN_PASSES = 2;
const MAX_PASSES = 8;
const SINGLE_HIT_SCORE = 0.5; // 한 번만 잡힌 얼굴은 점수가 이 이상이어야 인정
const PASS_GAP_MS = 150; // 너무 비슷한 장면만 반복해서 찍지 않도록 간격을 둔다

export class FaceAccumulator {
  constructor() {
    this.faces = [];
  }

  add(boxes, frame = null) {
    const free = new Set(this.faces);
    for (const box of boxes) {
      let match = null;
      let bestDist = Infinity;
      for (const face of free) {
        const dist = Math.hypot(
          box.x + box.w / 2 - (face.box.x + face.box.w / 2),
          box.y + box.h / 2 - (face.box.y + face.box.h / 2)
        );
        const near = dist < Math.max(face.box.w, box.w) * 0.7;
        if ((near || isSameFace(face.box, box)) && dist < bestDist) {
          match = face;
          bestDist = dist;
        }
      }
      if (match) {
        free.delete(match);
        match.hits++;
      } else {
        match = { hits: 1, bestScore: 0, thumb: null };
        this.faces.push(match);
      }
      match.box = { x: box.x, y: box.y, w: box.w, h: box.h };
      if (box.score > match.bestScore) {
        match.bestScore = box.score;
        if (frame) match.thumb = cropFace(frame, match.box);
      }
    }
  }

  results() {
    const accepted = this.faces
      .filter((f) => f.hits >= 2 || f.bestScore >= SINGLE_HIT_SCORE)
      .map((f) => ({ ...f.box, score: f.hits + f.bestScore, thumb: f.thumb }));
    return mergeBoxes(accepted);
  }
}

// 얼굴 주변 40% 여백을 포함해 잘라낸다
export function cropFace(frame, box, size = 160) {
  const out = document.createElement("canvas");
  out.width = out.height = size;
  const ctx = out.getContext("2d");
  const side = Math.max(box.w, box.h) * 1.8;
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  ctx.fillStyle = "#12161F";
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(frame, cx - side / 2, cy - side / 2, side, side, 0, 0, size, size);
  return out;
}

// captureFrame: 현재 화면을 canvas로 반환. isCancelled가 true가 되면 null을 반환한다.
export async function scanClass({ detector, captureFrame, isCancelled, onProgress }) {
  const faces = new FaceAccumulator();
  const start = performance.now();
  let frame = null;

  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const elapsed = performance.now() - start;
    if (pass >= MIN_PASSES && elapsed >= SCAN_MS) break;

    frame = captureFrame();
    const boxes = await detector.detectFine(frame);
    if (isCancelled()) return null;
    faces.add(boxes, frame);

    const ratio = Math.max((pass + 1) / MAX_PASSES, (performance.now() - start) / SCAN_MS);
    onProgress({ ratio: Math.min(1, ratio), count: faces.results().length });
    await new Promise((resolve) => setTimeout(resolve, PASS_GAP_MS));
    if (isCancelled()) return null;
  }
  return { faces: faces.results(), frame };
}

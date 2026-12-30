/* ============================================================
   detector-core.js · MediaPipe 얼굴 탐지 (워커/메인 스레드 공용)
   ============================================================ */

import { planTiles, isValidFaceBox, touchesInnerEdge, isSameFace, mergeBoxes, dropBodyParts } from "./tiles.js";

const LIB_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.20";
const MODEL_URL = "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite";
const INPUT_SIZE = 256;
const TRUSTED_SCORE = 0.85; // 이 이상이면 재확인 없이 얼굴로 인정
const VERIFY_SCORE = 0.75;
const VERIFY_ZOOM = 3; // 얼굴 크기의 몇 배 영역을 확대해 재확인할지

function createCanvas(size) {
  if (typeof document === "undefined") return new OffscreenCanvas(size, size);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  return canvas;
}

export class DetectorCore {
  constructor() {
    this.detector = null;
    this.canvas = createCanvas(INPUT_SIZE);
    this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
    this.ctx.imageSmoothingQuality = "medium";
  }

  async init(minConfidence) {
    const { FaceDetector, FilesetResolver } = await import(LIB_URL);
    const vision = await FilesetResolver.forVisionTasks(`${LIB_URL}/wasm`);

    let lastError;
    for (const delegate of ["GPU", "CPU"]) {
      try {
        const detector = await FaceDetector.createFromOptions(vision, {
          baseOptions: { modelAssetPath: MODEL_URL, delegate },
          runningMode: "IMAGE",
          minDetectionConfidence: minConfidence,
          minSuppressionThreshold: 0.3
        });
        // 일부 기기는 생성은 성공하고 첫 추론에서 실패하므로 미리 한 번 돌려본다
        detector.detect(this.canvas);
        this.detector = detector;
        return;
      } catch (err) {
        console.warn(`${delegate} 초기화 실패`, err);
        lastError = err;
      }
    }
    throw lastError;
  }

  async setConfidence(value) {
    await this.detector.setOptions({ minDetectionConfidence: value });
  }

  // source의 region을 모델 입력 크기로 확대/축소해 탐지하고, source 좌표의 박스로 돌려준다
  detectRegion(source, region, preprocess) {
    const { ctx, canvas } = this;
    const scale = INPUT_SIZE / Math.max(region.w, region.h);
    ctx.filter = "none";
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, INPUT_SIZE, INPUT_SIZE);
    if (preprocess) ctx.filter = "brightness(1.2) contrast(1.15)";
    ctx.drawImage(source, region.x, region.y, region.w, region.h, 0, 0, region.w * scale, region.h * scale);

    const boxes = [];
    for (const det of this.detector.detect(canvas).detections) {
      const bb = det.boundingBox;
      const box = {
        x: region.x + bb.originX / scale,
        y: region.y + bb.originY / scale,
        w: bb.width / scale,
        h: bb.height / scale,
        score: det.categories?.[0]?.score ?? 0
      };
      const keypoints = (det.keypoints || []).map((k) => ({
        x: region.x + (k.x * INPUT_SIZE) / scale,
        y: region.y + (k.y * INPUT_SIZE) / scale
      }));
      if (isValidFaceBox(box, keypoints)) boxes.push(box);
    }
    return boxes;
  }

  // 후보 주변만 확대해 다시 탐지한다. 진짜 얼굴은 배율이 바뀌어도 같은 자리에서 다시 잡힌다.
  verify(source, box, preprocess) {
    const side = Math.max(box.w, box.h) * VERIFY_ZOOM;
    const x = Math.max(0, box.x + box.w / 2 - side / 2);
    const y = Math.max(0, box.y + box.h / 2 - side / 2);
    const region = { x, y, w: Math.min(side, source.width - x), h: Math.min(side, source.height - y) };
    const again = this.detectRegion(source, region, preprocess)
      .filter((b) => isSameFace(b, box) && b.w > box.w * 0.5 && b.w < box.w * 2)
      .sort((a, b) => b.score - a.score)[0];
    return again && again.score >= VERIFY_SCORE ? again : null;
  }

  // source: ImageBitmap 또는 canvas. onYield를 주면 타일 사이사이에 제어를 양보한다.
  async detect(source, { tilePx, preprocess, onYield }) {
    const found = [];
    const tiles = planTiles(source.width, source.height, tilePx);
    for (let i = 0; i < tiles.length; i++) {
      if (onYield && i % 4 === 3) await onYield();
      for (const box of this.detectRegion(source, tiles[i], preprocess)) {
        box.isCut = touchesInnerEdge(box, tiles[i], source.width, source.height);
        found.push(box);
      }
    }

    const verified = [];
    const candidates = mergeBoxes(found);
    for (let i = 0; i < candidates.length; i++) {
      if (onYield && i % 4 === 3) await onYield();
      const box = candidates[i];
      if (box.score >= TRUSTED_SCORE && !box.isCut) verified.push(box);
      else {
        const again = this.verify(source, box, preprocess);
        if (again) verified.push(again);
      }
    }
    return dropBodyParts(mergeBoxes(verified));
  }
}

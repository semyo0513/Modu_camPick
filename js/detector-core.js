/* ============================================================
   detector-core.js · MediaPipe 얼굴 탐지 (워커/메인 스레드 공용)
   ============================================================ */

import { planTiles, isValidFaceBox, touchesInnerEdge, mergeBoxes } from "./tiles.js";

const LIB_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.20";
const MODEL_URL = "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite";
const INPUT_SIZE = 256;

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

  // source: ImageBitmap 또는 canvas. onYield를 주면 타일 사이사이에 제어를 양보한다.
  async detect(source, { tilePx, preprocess, onYield }) {
    const frameW = source.width;
    const frameH = source.height;
    const found = [];
    const { ctx, canvas } = this;
    const tiles = planTiles(frameW, frameH, tilePx);

    for (let i = 0; i < tiles.length; i++) {
      if (onYield && i % 4 === 3) await onYield();
      const tile = tiles[i];
      const scale = INPUT_SIZE / Math.max(tile.w, tile.h);

      ctx.filter = "none";
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, INPUT_SIZE, INPUT_SIZE);
      if (preprocess) ctx.filter = "brightness(1.2) contrast(1.15)";
      ctx.drawImage(source, tile.x, tile.y, tile.w, tile.h, 0, 0, tile.w * scale, tile.h * scale);

      for (const det of this.detector.detect(canvas).detections) {
        const bb = det.boundingBox;
        const box = {
          x: tile.x + bb.originX / scale,
          y: tile.y + bb.originY / scale,
          w: bb.width / scale,
          h: bb.height / scale,
          score: det.categories?.[0]?.score ?? 0
        };
        const keypoints = (det.keypoints || []).map((k) => ({
          x: tile.x + (k.x * INPUT_SIZE) / scale,
          y: tile.y + (k.y * INPUT_SIZE) / scale
        }));
        if (!isValidFaceBox(box, keypoints)) continue;
        box.isCut = touchesInnerEdge(box, tile, frameW, frameH);
        found.push(box);
      }
    }
    return mergeBoxes(found);
  }
}

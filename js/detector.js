/* ============================================================
   detector.js · 얼굴 탐지 엔진 (비동기)
   - 기본: Web Worker에서 탐지해 화면이 멈추지 않게 한다
   - 워커를 쓸 수 없는 브라우저: 메인 스레드에서 나눠 실행
   ============================================================ */

import { DetectorCore } from "./detector-core.js";
import { FINE_TILE_PX } from "./tiles.js";

const LIVE_TILE_PX = { fine: FINE_TILE_PX, balanced: 420, fast: 700 };
const LIVE_LEVELS = ["fine", "balanced", "fast"];
const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

export class FaceDetectionEngine {
  constructor() {
    this.worker = null;
    this.core = null;
    this.pending = new Map();
    this.nextRequestId = 1;
    this.isReady = false;

    this.detail = "auto"; // "auto" | "fine" | "balanced" | "fast"
    this.autoLevel = 1; // LIVE_LEVELS 인덱스 (auto일 때 기기 속도에 맞춰 조절)
    this.isCloseUp = false;
    this.usePreprocess = true;
  }

  async init(minConfidence) {
    if (typeof Worker !== "undefined" && typeof OffscreenCanvas !== "undefined") {
      try {
        this.worker = new Worker(new URL("./detector.worker.js", import.meta.url));
        this.worker.onmessage = ({ data }) => this.settle(data);
        this.worker.onerror = (e) => this.failAll(e.message || "worker error");
        await this.request("init", { minConfidence });
        this.isReady = true;
        return;
      } catch (err) {
        console.warn("워커 탐지를 쓸 수 없어 메인 스레드로 전환합니다.", err);
        this.worker?.terminate();
        this.worker = null;
      }
    }
    this.core = new DetectorCore();
    await this.core.init(minConfidence);
    this.isReady = true;
  }

  request(type, payload, transfer = []) {
    return new Promise((resolve, reject) => {
      const id = this.nextRequestId++;
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, type, payload }, transfer);
    });
  }

  settle({ id, result, error }) {
    const entry = this.pending.get(id);
    this.pending.delete(id);
    if (!entry) return;
    if (error) entry.reject(new Error(error));
    else entry.resolve(result);
  }

  failAll(message) {
    this.pending.forEach(({ reject }) => reject(new Error(message)));
    this.pending.clear();
  }

  async setConfidence(value) {
    if (!this.isReady) return;
    if (this.worker) await this.request("confidence", { value });
    else await this.core.setConfidence(value);
  }

  async run(source, tilePx) {
    const options = { tilePx, preprocess: this.usePreprocess };
    if (!this.worker) return this.core.detect(source, { ...options, onYield: nextTask });
    const bitmap = await createImageBitmap(source);
    return this.request("detect", { ...options, bitmap }, [bitmap]);
  }

  // 실시간 미리보기용. 자동 모드에서는 기기 속도에 맞춰 정밀도를 조절한다.
  async detectLive(source) {
    // 셀카처럼 얼굴이 크게 보이면 잘게 나눌 필요가 없으므로 빠르게 따라가는 데 집중한다
    const autoLevel = this.isCloseUp ? "fast" : LIVE_LEVELS[this.autoLevel];
    const level = this.detail === "auto" ? autoLevel : this.detail;
    const start = performance.now();
    const boxes = await this.run(source, LIVE_TILE_PX[level]);
    const elapsed = performance.now() - start;
    this.isCloseUp = boxes.some((b) => b.w > Math.min(source.width, source.height) * 0.25);
    if (level !== LIVE_LEVELS[this.autoLevel]) return boxes;
    if (elapsed > 700) this.autoLevel = Math.min(this.autoLevel + 1, LIVE_LEVELS.length - 1);
    else if (elapsed < 120) this.autoLevel = Math.max(this.autoLevel - 1, 0);
    return boxes;
  }

  // 학급 스캔용. 항상 가장 촘촘하게 탐지한다.
  detectFine(source) {
    return this.run(source, FINE_TILE_PX);
  }
}

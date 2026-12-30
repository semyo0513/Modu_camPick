/* ============================================================
   app.js · 메인 애플리케이션 오케스트레이터 (ES Module)
   - 모듈 결합: camera, detector, scanner, tracker, raffle, manual, audio
   - 뷰포트 좌표계 1:1 정합 렌더링
   - 박진감 넘치는 룰렛 애니메이션 화면 갱신
   - 전자칠판 터치 제어 및 현장 튜닝 연동
   ============================================================ */

import { soundFx } from "./js/audio.js";
import { FaceDetectionEngine } from "./js/detector.js";
import { FaceTracker } from "./js/tracker.js";
import { raffleEngine } from "./js/raffle.js";
import { CameraController, describeCameraError, facingFromLabel } from "./js/camera.js";
import { scanClass, cropFace } from "./js/scanner.js";
import { initManualMode } from "./js/manual.js";

// 해상도 모드별 프리셋
const RESOLUTION_PRESETS = {
  close: { width: 1280, height: 720, label: "720p" },
  standard: { width: 1920, height: 1080, label: "1080p" },
  far: { width: 2560, height: 1440, label: "1440p" },
  max: { width: 3840, height: 2160, label: "4K" }
};

const LONG_PRESS_MS = 500;
const TAP_SLOP_PX = 12;

class App {
  constructor() {
    this.detector = new FaceDetectionEngine();
    this.tracker = new FaceTracker();

    this.isDrawing = false; // 추첨 연출 중 또는 결과 표시 중
    this.isScanning = false;
    this.isDetecting = false; // 실시간 탐지 요청이 처리 중인지
    this.isCameraMode = true;
    this.viewToken = 0; // 카메라/명단이 바뀌면 증가. 이전 탐지 결과를 버리는 데 사용
    this.isFrozen = false;

    // 화면 정합 좌표계
    this.videoWidth = 0;
    this.videoHeight = 0;
    this.displayWidth = 0;
    this.displayHeight = 0;
    this.scaleX = 1;
    this.scaleY = 1;
    this.isMirror = true;

    // 성능 및 프레임 제어
    this.nextDetectAt = 0;
    this.lastFrameTime = performance.now();
    this.fpsFrames = 0;
    this.lastFpsTime = performance.now();

    // DOM 캐싱
    this.initDom();
    this.camera = new CameraController(this.video);
    this.frameCanvas = document.createElement("canvas");
    this.initEventListeners();
  }

  $(id) {
    return document.getElementById(id);
  }

  initDom() {
    this.video = this.$("video");
    this.overlay = this.$("overlay");
    this.overlayCtx = this.overlay.getContext("2d");
    this.freezeCanvas = this.$("freezeFrame");
    this.viewportContainer = this.$("viewportContainer");
    this.flashOverlay = this.$("flashOverlay");

    this.cameraStatus = this.$("cameraStatus");
    this.cameraStatusText = this.$("cameraStatusText");
    this.faceCountNum = this.$("faceCountNum");
    this.fpsNum = this.$("fpsNum");
    this.lowCountAlert = this.$("lowCountAlert");

    this.deviceSelect = this.$("deviceSelect");
    this.resolutionSelect = this.$("resolutionSelect");
    this.switchCameraBtn = this.$("switchCameraBtn");
    this.scanBtn = this.$("scanBtn");
    this.scanStatus = this.$("scanStatus");
    this.expectedCount = this.$("expectedCount");
    this.mirrorToggleBtn = this.$("mirrorToggleBtn");
    this.lockPositionsBtn = this.$("lockPositionsBtn");
    this.muteToggleBtn = this.$("muteToggleBtn");

    this.fillBtn = this.$("fillBtn");
    this.gridBtn = this.$("gridBtn");
    this.clearAllFacesBtn = this.$("clearAllFacesBtn");

    this.confidenceSlider = this.$("confidenceSlider");
    this.confidenceVal = this.$("confidenceVal");
    this.detailSelect = this.$("detailSelect");
    this.speedSelect = this.$("speedSelect");
    this.preprocessBright = this.$("preprocessBright");

    this.pickCountInput = this.$("pickCount");
    this.drawBtn = this.$("drawBtn");
    this.resetBtn = this.$("resetBtn");
    this.resultPanel = this.$("resultPanel");
    this.resultList = this.$("resultList");
    this.historyTags = this.$("historyTags");

    this.confettiCanvas = this.$("confetti");
  }

  /* ---------- [1] 좌표계 1:1 정합 (허공 박스 원천 방지) ---------- */
  alignCanvas() {
    if (!this.video.videoWidth || !this.video.videoHeight) return;

    this.videoWidth = this.video.videoWidth;
    this.videoHeight = this.video.videoHeight;

    // 세로로 든 휴대폰에서도 화면이 작아지지 않도록 영상 비율에 맞춘다
    this.viewportContainer.style.aspectRatio = `${this.videoWidth} / ${this.videoHeight}`;

    const containerW = this.viewportContainer.clientWidth;
    const containerH = this.viewportContainer.clientHeight;
    const videoRatio = this.videoWidth / this.videoHeight;
    const containerRatio = containerW / containerH;

    let displayW, displayH;
    if (videoRatio > containerRatio) {
      displayW = containerW;
      displayH = containerW / videoRatio;
    } else {
      displayH = containerH;
      displayW = containerH * videoRatio;
    }

    this.displayWidth = displayW;
    this.displayHeight = displayH;
    this.scaleX = displayW / this.videoWidth;
    this.scaleY = displayH / this.videoHeight;

    const dpr = window.devicePixelRatio || 1;
    this.overlay.width = Math.round(displayW * dpr);
    this.overlay.height = Math.round(displayH * dpr);
    this.overlay.style.width = `${displayW}px`;
    this.overlay.style.height = `${displayH}px`;
    this.overlay.style.left = `${(containerW - displayW) / 2}px`;
    this.overlay.style.top = `${(containerH - displayH) / 2}px`;

    this.overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    this.confettiCanvas.width = window.innerWidth;
    this.confettiCanvas.height = window.innerHeight;
  }

  /* ---------- [2] 카메라 시작 & 전환 ---------- */
  // target: { deviceId } 또는 { facing }. 생략하면 현재 카메라를 다시 연다.
  async startCamera(target = this.currentCameraTarget()) {
    const previous = this.currentCameraTarget();
    const previousDevice = this.camera.deviceId;
    const preset = RESOLUTION_PRESETS[this.resolutionSelect.value] || RESOLUTION_PRESETS.standard;
    const size = { width: preset.width, height: preset.height };

    this.resetRoster();
    this.setCameraStatus(false, "카메라 연결 중…");
    try {
      await this.camera.refreshDevices();
      if (!(await this.camera.open({ ...target, ...size }))) return; // 더 새로운 요청이 진행 중
    } catch (err) {
      console.error(err);
      const message = describeCameraError(err);
      this.setCameraStatus(false, message);
      if (!previousDevice || target.deviceId === previousDevice) return;
      // 전환에 실패하면 쓰던 카메라로 돌아간다
      try {
        if (!(await this.camera.open({ ...previous, ...size }))) return;
      } catch (restoreErr) {
        console.error(restoreErr);
        this.setCameraStatus(false, describeCameraError(restoreErr));
        return;
      }
      alert(`${message} 이전 카메라로 돌아갑니다.`);
    }

    // 전면은 거울처럼, 후면은 실제 방향대로. 알 수 없는 웹캠은 현재 설정 유지
    if (this.camera.facing && this.camera.deviceId !== previousDevice) {
      this.setMirror(this.camera.facing === "user");
    }
    if (this.camera.facing) localStorage.setItem("cfg_facing", this.camera.facing);

    this.alignCanvas();
    this.setCameraStatus(true, this.describeCamera());
    await this.populateDevices();
  }

  currentCameraTarget() {
    if (this.camera.deviceId) return { deviceId: this.camera.deviceId };
    return { facing: localStorage.getItem("cfg_facing") || "environment" };
  }

  describeCamera() {
    const name = { user: "전면", environment: "후면" }[this.camera.facing];
    const size = `${this.video.videoWidth}×${this.video.videoHeight}`;
    return this.detector.isReady
      ? `준비 완료 · ${name ? `${name} ` : ""}${size}`
      : `AI 엔진 준비 중… · ${size}`;
  }

  async switchCamera() {
    if (this.isDrawing) return;
    const target = this.camera.nextTarget();
    if (!target) {
      alert("전환할 수 있는 다른 카메라가 없습니다.");
      return;
    }
    await this.startCamera(target);
  }

  setCameraStatus(ready, text) {
    this.cameraStatus.classList.toggle("is-ready", ready);
    this.cameraStatusText.textContent = text;
  }

  // 목록을 다시 만들고, 실제로 켜진 카메라를 선택 상태로 표시한다
  async populateDevices() {
    const cams = await this.camera.refreshDevices();
    this.deviceSelect.replaceChildren(
      ...cams.map((cam, i) => {
        const opt = document.createElement("option");
        opt.value = cam.deviceId;
        const facing = facingFromLabel(cam.label);
        const prefix = facing ? `[${facing === "user" ? "전면" : "후면"}] ` : "";
        opt.textContent = prefix + (cam.label || `카메라 ${i + 1}`);
        return opt;
      })
    );
    if (this.camera.deviceId) this.deviceSelect.value = this.camera.deviceId;
    this.switchCameraBtn.hidden = cams.length < 2;
  }

  setMirror(isMirror) {
    this.isMirror = isMirror;
    this.video.classList.toggle("is-unmirrored", !isMirror);
    this.freezeCanvas.classList.toggle("is-unmirrored", !isMirror);
    this.mirrorToggleBtn.classList.toggle("is-active", isMirror);
    this.mirrorToggleBtn.textContent = isMirror ? "↔️ 좌우 반전 ON" : "➡️ 좌우 반전 OFF";
    this.renderViewfinder();
  }

  /* ---------- [3] 메인 루프 (렌더링 + 비동기 탐지) ---------- */
  mainLoop(now) {
    requestAnimationFrame((t) => this.mainLoop(t));

    this.fpsFrames++;
    if (now - this.lastFpsTime >= 1000) {
      this.fpsNum.textContent = String(this.fpsFrames);
      this.fpsFrames = 0;
      this.lastFpsTime = now;
    }
    const dt = now - this.lastFrameTime;
    this.lastFrameTime = now;

    if (this.isDrawing || !this.isCameraMode) return;
    this.runLiveDetection(now);
    this.tracker.animate(dt);
    this.renderViewfinder();
    this.updateCounts();
  }

  async runLiveDetection(now) {
    const canDetect =
      this.detector.isReady && this.camera.track && this.video.readyState >= 2 && !document.hidden;
    if (!canDetect || this.isDetecting || this.isScanning || this.tracker.isLocked || now < this.nextDetectAt) return;

    this.isDetecting = true;
    const token = this.viewToken;
    const start = performance.now();
    try {
      const boxes = await this.detector.detectLive(this.captureFrame());
      if (token === this.viewToken && !this.isDrawing && !this.isScanning) this.tracker.update(boxes);
    } catch (err) {
      console.warn("탐지 오류:", err);
    } finally {
      this.isDetecting = false;
      // 탐지에 걸린 시간의 절반은 쉬어 발열과 배터리 소모를 줄인다
      const end = performance.now();
      this.nextDetectAt = end + Math.max(60, (end - start) / 2);
    }
  }

  captureFrame() {
    this.frameCanvas.width = this.video.videoWidth;
    this.frameCanvas.height = this.video.videoHeight;
    this.frameCanvas.getContext("2d", { willReadFrequently: true }).drawImage(this.video, 0, 0);
    return this.frameCanvas;
  }

  updateCounts() {
    const count = this.tracker.getConfirmedTracks().length;
    this.faceCountNum.textContent = String(count);
    const suggestScan = !this.tracker.isLocked && !this.isScanning && count > 0 && count < 5;
    this.lowCountAlert.style.display = suggestScan ? "block" : "none";
    this.updateDrawButtonState();
  }

  expectedValue() {
    return Math.min(60, Math.max(1, Math.floor(Number(this.expectedCount.value)) || 30));
  }

  /* ---------- [3-1] 학급 스캔 ---------- */
  async startScan() {
    if (this.isScanning || this.isDrawing) return;
    if (!this.detector.isReady || !this.camera.track || this.video.readyState < 2) {
      alert("카메라와 AI 엔진이 준비된 뒤 다시 눌러주세요.");
      return;
    }

    if (this.video.videoWidth !== this.videoWidth || this.video.videoHeight !== this.videoHeight) {
      this.resetRoster(); // 고정 화면을 보는 동안 휴대폰을 돌린 경우
      this.alignCanvas();
    }
    this.unfreeze();
    this.isScanning = true;
    const token = ++this.viewToken;
    this.scanBtn.disabled = true;
    this.scanStatus.textContent = "카메라를 움직이지 말고 잠시 기다려주세요.";
    this.setScanProgress("스캔 중… 0%");

    try {
      const result = await scanClass({
        detector: this.detector,
        captureFrame: () => this.captureFrame(),
        isCancelled: () => token !== this.viewToken,
        onProgress: ({ ratio, count }) => this.setScanProgress(`스캔 중… ${Math.round(ratio * 100)}% · ${count}명`)
      });
      if (!result) return; // 카메라 전환 등으로 취소됨

      this.tracker.applyScan(result.faces, this.isMirror);
      this.freeze(result.frame);
      this.showScanSummary();
    } catch (err) {
      console.error(err);
      this.scanStatus.textContent = "스캔에 실패했습니다. 다시 시도해주세요.";
    } finally {
      this.isScanning = false;
      this.setScanProgress(null);
      this.updateLockButton();
    }
  }

  setScanProgress(text) {
    this.scanBtn.disabled = text !== null;
    this.scanBtn.textContent = text ?? (this.tracker.hasRoster ? "📸 다시 스캔" : "📸 학급 스캔");
  }

  showScanSummary() {
    const found = this.tracker.getConfirmedTracks().length;
    const expected = this.expectedValue();
    let text = `${found}/${expected}명 인식.`;
    if (found < expected) text += ` 빠진 ${expected - found}명은 화면에서 얼굴을 터치해 추가하세요.`;
    else if (found > expected) text += ` ${found - expected}개가 더 잡혔습니다. 잘못된 박스를 터치해 지우세요.`;

    const widths = this.tracker.tracks.map((t) => t.box.w).sort((a, b) => a - b);
    if (found < expected && widths[Math.floor(widths.length * 0.1)] < 28) {
      text += " 뒷줄 얼굴이 작게 보입니다. 카메라를 더 가까이 두거나 해상도를 높여보세요.";
    }
    this.scanStatus.textContent = text;
  }

  // 스캔한 장면을 멈춰 보여줘 손으로 든 휴대폰에서도 박스와 얼굴이 어긋나지 않게 한다
  freeze(frame) {
    this.freezeCanvas.width = frame.width;
    this.freezeCanvas.height = frame.height;
    this.freezeCanvas.getContext("2d").drawImage(frame, 0, 0);
    this.freezeCanvas.hidden = false;
    this.isFrozen = true;
  }

  unfreeze() {
    this.freezeCanvas.hidden = true;
    this.isFrozen = false;
  }

  updateLockButton() {
    const locked = this.tracker.isLocked;
    this.lockPositionsBtn.classList.toggle("is-locked", locked);
    this.lockPositionsBtn.textContent = locked
      ? this.isFrozen ? "▶️ 실시간으로 돌아가기" : "🔒 위치 고정됨 (해제)"
      : "📌 위치 고정 (잠금)";
  }

  // 명단과 화면 고정을 모두 초기화하고, 진행 중인 탐지 결과를 무효화한다
  resetRoster() {
    this.viewToken++;
    this.tracker.clear();
    this.unfreeze();
    this.updateLockButton();
    this.scanStatus.textContent = "";
    if (!this.isScanning) this.setScanProgress(null);
    this.renderViewfinder();
    this.updateCounts();
  }

  /* ---------- [4] 뷰파인더 렌더링 (룰렛 하이라이트 & 펄스) ---------- */
  renderViewfinder({ activeId = null, flashColor = "#F5B942", lockedIds = null } = {}) {
    this.overlayCtx.clearRect(0, 0, this.overlay.width, this.overlay.height);

    const tracks = this.tracker.getConfirmedTracks();

    tracks.forEach((track) => {
      let rx = track.box.x * this.scaleX;
      let ry = track.box.y * this.scaleY;
      const rw = track.box.w * this.scaleX;
      const rh = track.box.h * this.scaleY;

      // 좌우 반전 시 보정
      if (this.isMirror) {
        rx = this.displayWidth - (rx + rw);
      }

      // 색상 및 선 두께 결정
      let color = track.isManual ? "#38BDF8" : "#4FD1C5";
      let lineWidth = 2;
      let isHighlight = false;

      if (track.isExcluded) {
        color = "#64748B"; // 결석자: 어두운 회색
        lineWidth = 1.5;
      } else if (lockedIds?.has(track.id)) {
        color = "#F5B942"; // 당첨 확정자: 진한 금색
        lineWidth = 4;
      } else if (track.id === activeId) {
        color = flashColor; // 현재 룰렛 커서: 번쩍이는 하이라이트
        lineWidth = 6;
        isHighlight = true;
      }

      this.drawCornerBrackets(rx, ry, rw, rh, color, lineWidth, isHighlight);
      this.drawNumberBadge(rx, ry, rw, rh, track.id, color, isHighlight, track.isExcluded);
    });
  }

  drawCornerBrackets(x, y, w, h, color, lineWidth, isHighlight) {
    const ctx = this.overlayCtx;
    const len = Math.min(w, h) * 0.28;

    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = "round";

    if (isHighlight) {
      // 룰렛 순회 중인 박스는 외곽 네온 글로우 효과
      ctx.shadowColor = color;
      ctx.shadowBlur = 18;
    }

    const corners = [
      [x, y, 1, 1],
      [x + w, y, -1, 1],
      [x, y + h, 1, -1],
      [x + w, y + h, -1, -1]
    ];
    corners.forEach(([cx, cy, dx, dy]) => {
      ctx.beginPath();
      ctx.moveTo(cx, cy + len * dy);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx + len * dx, cy);
      ctx.stroke();
    });
    ctx.restore();
  }

  drawNumberBadge(x, y, w, h, id, color, isHighlight, isExcluded) {
    const ctx = this.overlayCtx;
    const label = String(id) + (isExcluded ? " (결석)" : "");
    const cx = x + Math.min(22, w * 0.2);
    const cy = Math.max(14, y - 12);

    ctx.save();
    ctx.translate(cx, cy);
    if (isHighlight) {
      ctx.scale(1.15, 1.15); // 하이라이트 시 배지 15% 바운스 확대
    }

    ctx.font = "700 14px 'JetBrains Mono', monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    const textW = ctx.measureText(label).width;
    const boxW = Math.max(26, textW + 12);
    const boxH = 22;

    ctx.fillStyle = color;
    ctx.fillRect(-boxW / 2, -boxH / 2, boxW, boxH);
    ctx.fillStyle = "#0B0E14";
    ctx.fillText(label, 0, 1);
    ctx.restore();
  }

  /* ---------- [5] 박진감 넘치는 룰렛 추첨 실행 ---------- */
  async startRaffle() {
    const candidates = this.tracker.getRaffleCandidates();
    const pickCount = Number(this.pickCountInput.value);

    if (candidates.length < 1 || pickCount > candidates.length) {
      alert("추첨 가능한 학생 수가 부족합니다.");
      return;
    }

    this.setDrawing(true);
    this.drawBtn.disabled = true;
    this.drawBtn.classList.add("is-drawing");
    this.drawBtn.textContent = "추첨 진행 중…";

    // 룰렛 추첨 엔진 가동 (onStep, onWinnerLocked, onComplete 콜백)
    const winners = await raffleEngine.runCameraDraw({
      candidates,
      pickCount,
      onStep: ({ activeId, flashColor, lockedIds }) => {
        // 매 스텝마다 화면 캔버스에 룰렛 하이라이트를 즉각 렌더링!
        this.renderViewfinder({ activeId, flashColor, lockedIds });
      },
      onWinnerLocked: ({ winner, lockedIds }) => {
        // 당첨자 1명 확정 순간 화면 셔터 플래시 번쩍!
        this.triggerScreenFlash();
        this.renderViewfinder({ lockedIds });
      },
      onComplete: ({ winners, lockedIds }) => {
        this.renderViewfinder({ lockedIds });
        this.showRaffleResults(winners);
      }
    });
  }

  triggerScreenFlash() {
    this.flashOverlay.classList.add("is-active");
    setTimeout(() => {
      this.flashOverlay.classList.remove("is-active");
    }, 250);
  }

  showRaffleResults(winners) {
    const frame = this.isFrozen ? this.freezeCanvas : this.captureFrame();

    this.resultList.innerHTML = "";
    winners.forEach((w, i) => {
      const chip = document.createElement("div");
      chip.className = "result-chip";
      chip.style.animationDelay = `${i * 120}ms`;

      const img = document.createElement("img");
      img.src = (w.thumb || cropFace(frame, w.box)).toDataURL("image/jpeg", 0.9);
      img.alt = `발표자 ${w.id}번`;
      chip.appendChild(img);

      const label = document.createElement("span");
      label.className = "result-chip-label";
      label.textContent = `발표자 ${i + 1} · ${w.id}번`;
      chip.appendChild(label);

      this.resultList.appendChild(chip);
    });

    this.resultPanel.hidden = false;
    this.fireConfetti();
    this.updateHistoryUI();

    this.drawBtn.classList.remove("is-drawing");
    this.drawBtn.hidden = true;
    this.resetBtn.hidden = false;
  }

  resetRaffle() {
    this.resultPanel.hidden = true;
    this.resultList.innerHTML = "";
    this.drawBtn.hidden = false;
    this.resetBtn.hidden = true;
    this.drawBtn.textContent = "추첨 시작";
    this.drawBtn.disabled = false;
    this.setDrawing(false);
  }

  // 추첨 중에는 명단이 바뀌는 조작을 막는다
  setDrawing(isDrawing) {
    this.isDrawing = isDrawing;
    [this.scanBtn, this.deviceSelect, this.resolutionSelect, this.switchCameraBtn].forEach(
      (el) => (el.disabled = isDrawing)
    );
  }

  updateHistoryUI() {
    this.historyTags.innerHTML = "";
    raffleEngine.history.forEach((h) => {
      const tag = document.createElement("span");
      tag.className = "history-badge";
      tag.textContent = `${h.id}번`;
      this.historyTags.appendChild(tag);
    });
  }

  /* ---------- [6] 컨페티 축하 폭죽 연출 ---------- */
  fireConfetti() {
    const ctx = this.confettiCanvas.getContext("2d");
    const w = window.innerWidth;
    const h = window.innerHeight;
    const colors = ["#F5B942", "#4FD1C5", "#F1EFE7", "#E1523D", "#38BDF8"];
    const particles = Array.from({ length: 140 }, () => ({
      x: Math.random() * w,
      y: -20 - Math.random() * 200,
      size: 5 + Math.random() * 6,
      speedY: 2.5 + Math.random() * 3.5,
      speedX: -1.5 + Math.random() * 3,
      rot: Math.random() * 360,
      spin: -5 + Math.random() * 10,
      color: colors[Math.floor(Math.random() * colors.length)]
    }));

    const start = performance.now();
    const tick = (now) => {
      ctx.clearRect(0, 0, w, h);
      particles.forEach((p) => {
        p.x += p.speedX;
        p.y += p.speedY;
        p.rot += p.spin;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate((p.rot * Math.PI) / 180);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.6);
        ctx.restore();
      });
      if (now - start < 2800) requestAnimationFrame(tick);
      else ctx.clearRect(0, 0, w, h);
    };
    requestAnimationFrame(tick);
  }

  /* ---------- [7] UI 이벤트 리스너 바인딩 ---------- */
  initEventListeners() {
    window.addEventListener("resize", () => this.alignCanvas());
    // 휴대폰을 돌리면 영상 크기가 바뀌어 기존 박스 좌표를 쓸 수 없다
    this.video.addEventListener("resize", () => {
      const changed = this.videoWidth && this.video.videoWidth !== this.videoWidth;
      if (changed && !this.isDrawing && !this.isFrozen) this.resetRoster();
      if (!this.isFrozen) this.alignCanvas();
    });
    new ResizeObserver(() => this.alignCanvas()).observe(this.viewportContainer);

    this.deviceSelect.addEventListener("change", () => this.startCamera({ deviceId: this.deviceSelect.value }));
    this.resolutionSelect.addEventListener("change", () => this.startCamera());
    this.switchCameraBtn.addEventListener("click", () => this.switchCamera());
    navigator.mediaDevices?.addEventListener?.("devicechange", () => this.populateDevices());
    document.addEventListener("visibilitychange", () => {
      // 휴대폰은 화면을 벗어나면 카메라를 끊는 경우가 있다
      if (!document.hidden && !this.isDrawing && this.camera.track?.readyState === "ended") this.startCamera();
    });

    // 학급 스캔
    this.scanBtn.addEventListener("click", () => this.startScan());
    this.expectedCount.addEventListener("change", () => {
      this.expectedCount.value = String(this.expectedValue());
      localStorage.setItem("cfg_expected", this.expectedCount.value);
    });

    this.mirrorToggleBtn.addEventListener("click", () => this.setMirror(!this.isMirror));

    // 위치 고정 토글 (스캔 화면이 고정된 상태면 실시간으로 복귀)
    this.lockPositionsBtn.addEventListener("click", () => {
      if (this.isScanning || this.isDrawing) return;
      if (this.isFrozen) {
        this.resetRoster();
        this.alignCanvas();
        return;
      }
      this.viewToken++;
      this.tracker.isLocked = !this.tracker.isLocked;
      this.updateLockButton();
    });

    // 음소거 토글
    this.muteToggleBtn.addEventListener("click", () => {
      const isMuted = soundFx.toggleMute();
      this.muteToggleBtn.classList.toggle("is-muted", isMuted);
      this.muteToggleBtn.textContent = isMuted ? "🔇 소리 OFF" : "🔊 소리 ON";
    });

    // 좌석 일괄 배치
    this.gridBtn.addEventListener("click", () => {
      if (this.isScanning || this.isDrawing) return;
      this.viewToken++;
      this.tracker.createGrid(this.expectedValue(), this.videoWidth || 1920, this.videoHeight || 1080);
      this.updateLockButton();
    });

    // 빈자리 자동 채우기
    this.fillBtn.addEventListener("click", () => {
      if (this.isScanning || this.isDrawing) return;
      const expected = this.expectedValue();
      this.viewToken++;
      if (!this.tracker.fillTo(expected, this.videoWidth || 1920, this.videoHeight || 1080)) {
        alert(`이미 ${expected}명 이상 등록되어 있습니다.`);
      }
      this.updateLockButton();
    });

    // 전체 초기화
    this.clearAllFacesBtn.addEventListener("click", () => {
      if (this.isScanning || this.isDrawing) return;
      this.resetRoster();
      this.alignCanvas();
    });

    this.initViewportGestures();

    // 튜닝 파라미터 리스너
    this.confidenceSlider.addEventListener("input", () => {
      const val = parseFloat(this.confidenceSlider.value);
      this.confidenceVal.textContent = val.toFixed(2);
      this.detector.setConfidence(val).catch((err) => console.warn("민감도 변경 실패:", err));
      localStorage.setItem("cfg_confidence", String(val));
    });

    this.detailSelect.addEventListener("change", () => {
      this.detector.detail = this.detailSelect.value;
      localStorage.setItem("cfg_detail", this.detailSelect.value);
    });

    this.speedSelect.addEventListener("change", () => {
      raffleEngine.setSpeed(this.speedSelect.value);
      localStorage.setItem("cfg_speed", this.speedSelect.value);
    });

    this.preprocessBright.addEventListener("change", () => {
      this.detector.usePreprocess = this.preprocessBright.checked;
      localStorage.setItem("cfg_preprocess", String(this.preprocessBright.checked));
    });

    // 인원 스테퍼
    this.pickCountInput.addEventListener("input", () => this.updateDrawButtonState());
    this.$("countMinus").addEventListener("click", () => this.stepInput(this.pickCountInput, -1));
    this.$("countPlus").addEventListener("click", () => this.stepInput(this.pickCountInput, 1));

    // 추첨 실행 & 초기화 버튼
    this.drawBtn.addEventListener("click", () => this.startRaffle());
    this.resetBtn.addEventListener("click", () => this.resetRaffle());

    // 전체화면
    this.$("fullscreenBtn").addEventListener("click", () => {
      if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
      else document.exitFullscreen?.();
    });

    initManualMode({
      stepInput: (input, delta) => this.stepInput(input, delta),
      onComplete: () => this.fireConfetti()
    });

    // 모드 전환
    this.$("modeCameraBtn").addEventListener("click", () => this.setMode("camera"));
    this.$("modeManualBtn").addEventListener("click", () => this.setMode("manual"));
  }

  /* 화면 터치: 짧게 누르면 추가/삭제, 길게 누르거나 Shift+클릭하면 결석 전환.
     손을 떼는 시점에 판정해, 휴대폰에서 화면을 스크롤할 때 박스가 생기지 않게 한다. */
  initViewportGestures() {
    const view = this.viewportContainer;
    let press = null;
    const cancel = () => {
      clearTimeout(press?.timer);
      press = null;
    };

    view.addEventListener("contextmenu", (e) => e.preventDefault());
    view.addEventListener("pointerdown", (e) => {
      if (this.isDrawing || this.isScanning || e.button !== 0 || e.target.closest("button")) return;
      cancel();
      press = { x: e.clientX, y: e.clientY };
      press.timer = setTimeout(() => {
        this.handleTap(press.x, press.y, true);
        press = null;
      }, LONG_PRESS_MS);
    });
    view.addEventListener("pointermove", (e) => {
      if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > TAP_SLOP_PX) cancel();
    });
    view.addEventListener("pointercancel", cancel);
    view.addEventListener("pointerleave", cancel);
    view.addEventListener("pointerup", (e) => {
      if (!press) return;
      cancel();
      this.handleTap(e.clientX, e.clientY, e.shiftKey);
    });
  }

  handleTap(clientX, clientY, toggleAbsent) {
    if (this.isDrawing || this.isScanning || !this.videoWidth) return;
    const rect = this.overlay.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    if (px < 0 || px > rect.width || py < 0 || py > rect.height) return;

    const x = (this.isMirror ? this.displayWidth - px : px) / this.scaleX;
    const y = py / this.scaleY;
    const hit = this.tracker.findAt(x, y, 16 / this.scaleX);

    if (toggleAbsent) {
      if (hit) hit.isExcluded = !hit.isExcluded;
      return;
    }
    if (hit) {
      this.tracker.remove(hit);
      return;
    }
    const size = this.manualBoxSize();
    this.tracker.addManualTrack(
      Math.max(0, Math.min(x - size / 2, this.videoWidth - size)),
      Math.max(0, Math.min(y - size / 2, this.videoHeight - size)),
      size,
      size
    );
  }

  // 이미 인식된 얼굴들의 중간 크기에 맞춘다
  manualBoxSize() {
    const widths = this.tracker.getConfirmedTracks().map((t) => t.box.w).sort((a, b) => a - b);
    return widths.length ? widths[Math.floor(widths.length / 2)] : Math.max(this.videoWidth, this.videoHeight) * 0.05;
  }

  stepInput(input, delta) {
    const min = Number(input.min || 1);
    const max = input.max ? Number(input.max) : Infinity;
    input.value = Math.min(max, Math.max(min, Number(input.value) + delta));
    input.dispatchEvent(new Event("input"));
  }

  updateDrawButtonState() {
    if (this.isDrawing) return;
    const candidates = this.tracker.getRaffleCandidates();
    this.pickCountInput.max = Math.max(1, candidates.length);
    this.drawBtn.disabled = this.isScanning || candidates.length < 1 || Number(this.pickCountInput.value) > candidates.length;
  }

  setMode(mode) {
    const isCam = mode === "camera";
    this.isCameraMode = isCam;
    this.$("cameraMode").classList.toggle("is-active", isCam);
    this.$("manualMode").classList.toggle("is-active", !isCam);
    this.$("modeCameraBtn").classList.toggle("is-active", isCam);
    this.$("modeManualBtn").classList.toggle("is-active", !isCam);

    if (isCam && !this.camera.track) this.startCamera();
  }

  async init() {
    const savedConf = parseFloat(localStorage.getItem("cfg_confidence") || "0.35");
    this.confidenceSlider.value = String(savedConf);
    this.confidenceVal.textContent = savedConf.toFixed(2);

    const savedDetail = localStorage.getItem("cfg_detail") || "auto";
    this.detailSelect.value = savedDetail;
    this.detector.detail = savedDetail;

    this.expectedCount.value = localStorage.getItem("cfg_expected") || "30";

    const savedSpeed = localStorage.getItem("cfg_speed") || "normal";
    this.speedSelect.value = savedSpeed;
    raffleEngine.setSpeed(savedSpeed);

    const savedPre = localStorage.getItem("cfg_preprocess") !== "false";
    this.preprocessBright.checked = savedPre;
    this.detector.usePreprocess = savedPre;

    requestAnimationFrame((t) => this.mainLoop(t));

    // AI 엔진을 내려받는 동안에도 카메라 화면은 먼저 보여준다
    const cameraReady = this.startCamera();
    try {
      await this.detector.init(savedConf);
    } catch (err) {
      console.error(err);
      await cameraReady;
      this.setCameraStatus(false, "AI 엔진을 불러오지 못했습니다. 인터넷 연결을 확인해주세요. (터치 등록은 가능)");
      return;
    }
    await cameraReady;
    // 준비 중에 민감도를 바꿨다면 반영
    const conf = parseFloat(this.confidenceSlider.value);
    if (conf !== savedConf) await this.detector.setConfidence(conf);
    if (this.camera.track) this.setCameraStatus(true, this.describeCamera());
  }
}

window.addEventListener("DOMContentLoaded", () => {
  const app = new App();
  app.init();
});

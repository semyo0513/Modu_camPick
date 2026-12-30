/* ============================================================
   camera.js · 카메라 열기 및 전면/후면 전환
   ============================================================ */

const FRONT_LABEL = /front|user|facetime|전면|셀카/i;
const BACK_LABEL = /back|rear|environment|후면/i;

export function facingFromLabel(label = "") {
  if (BACK_LABEL.test(label)) return "environment";
  if (FRONT_LABEL.test(label)) return "user";
  return null;
}

export class CameraController {
  constructor(video) {
    this.video = video;
    this.stream = null;
    this.deviceId = null;
    this.facing = null; // "user" | "environment" | null(PC 웹캠 등 알 수 없음)
    this.devices = [];
    this.openToken = 0;
  }

  get track() {
    return this.stream?.getVideoTracks()[0] || null;
  }

  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }

  async refreshDevices() {
    const all = await navigator.mediaDevices.enumerateDevices();
    this.devices = all.filter((d) => d.kind === "videoinput");
    return this.devices;
  }

  // 원하는 카메라를 확실히 여는 조건부터 느슨한 조건 순으로 시도한다
  buildAttempts({ deviceId, facing }) {
    const attempts = [];
    if (deviceId) attempts.push({ deviceId: { exact: deviceId } });
    if (facing) {
      attempts.push({ facingMode: { exact: facing } });
      const byLabel = this.devices.find((d) => d.deviceId && facingFromLabel(d.label) === facing);
      if (byLabel) attempts.push({ deviceId: { exact: byLabel.deviceId } });
      attempts.push({ facingMode: { ideal: facing } });
    }
    if (!attempts.length) attempts.push({});
    return attempts;
  }

  // 성공하면 true, 도중에 다른 카메라 요청이 들어와 무효가 되면 false
  async open({ deviceId = null, facing = null, width, height }) {
    const token = ++this.openToken;
    // 휴대폰은 카메라 두 개를 동시에 열 수 없어 기존 카메라를 먼저 끈다
    this.stop();

    let lastError;
    for (const target of this.buildAttempts({ deviceId, facing })) {
      const constraints = {
        audio: false,
        video: { ...target, width: { ideal: width }, height: { ideal: height }, frameRate: { ideal: 30 } }
      };
      for (let retry = 0; retry < 2; retry++) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia(constraints);
          if (token !== this.openToken) {
            stream.getTracks().forEach((t) => t.stop());
            return false;
          }
          await this.attach(stream, target);
          return token === this.openToken;
        } catch (err) {
          if (token !== this.openToken) return false;
          this.stop();
          lastError = err;
          if (err.name === "NotAllowedError") throw err;
          // 직전 카메라가 아직 해제되지 않은 경우: 잠시 후 한 번 더 시도
          if (err.name !== "NotReadableError" && err.name !== "AbortError") break;
          await new Promise((resolve) => setTimeout(resolve, 400));
          if (token !== this.openToken) return false;
        }
      }
    }
    throw lastError;
  }

  async attach(stream, target) {
    this.stream = stream;
    const track = this.track;
    const settings = track.getSettings();
    this.deviceId = settings.deviceId || target.deviceId?.exact || null;
    this.facing = settings.facingMode || facingFromLabel(track.label) || target.facingMode?.exact || null;
    this.video.srcObject = stream;
    await this.video.play();
  }

  // 전환 버튼을 눌렀을 때 열어야 할 카메라. 전환할 곳이 없으면 null
  nextTarget() {
    if (this.devices.length < 2) return null;
    if (this.facing) {
      const facing = this.facing === "user" ? "environment" : "user";
      // 휴대폰은 렌즈가 여러 개라 장치 순환 대신 전면↔후면으로 바로 전환한다.
      // 방향 정보가 없는 외장 웹캠(PC)은 아래에서 장치 순서대로 전환한다.
      const isPhone = Boolean(this.track?.getSettings().facingMode);
      if (isPhone || this.devices.some((d) => facingFromLabel(d.label) === facing)) return { facing };
    }
    const index = this.devices.findIndex((d) => d.deviceId === this.deviceId);
    return { deviceId: this.devices[(index + 1) % this.devices.length].deviceId };
  }
}

export function describeCameraError(err) {
  switch (err?.name) {
    case "NotAllowedError":
      return "카메라 권한이 차단되어 있습니다. 브라우저 설정에서 허용해주세요.";
    case "NotFoundError":
      return "연결된 카메라를 찾을 수 없습니다.";
    case "NotReadableError":
    case "AbortError":
      return "다른 앱이 카메라를 사용 중입니다. 종료 후 다시 시도해주세요.";
    case "OverconstrainedError":
      return "선택한 카메라를 열 수 없습니다.";
    default:
      return "카메라를 시작할 수 없습니다.";
  }
}

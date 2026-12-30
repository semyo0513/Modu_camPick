/* 얼굴 탐지 워커.
   MediaPipe가 내부에서 importScripts를 쓰기 때문에 모듈 워커가 아닌
   클래식 워커로 실행하고, 필요한 모듈은 동적 import로 불러온다. */
let core = null;

async function handle({ type, payload }) {
  if (type === "init") {
    const { DetectorCore } = await import("./detector-core.js");
    core = new DetectorCore();
    return core.init(payload.minConfidence);
  }
  if (type === "confidence") return core.setConfidence(payload.value);
  try {
    return await core.detect(payload.bitmap, payload);
  } finally {
    payload.bitmap.close();
  }
}

// 요청을 순서대로 처리한다 (탐지 도중 옵션이 바뀌지 않도록)
let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try {
      self.postMessage({ id: data.id, result: await handle(data) });
    } catch (err) {
      self.postMessage({ id: data.id, error: String(err?.message || err) });
    }
  });
};

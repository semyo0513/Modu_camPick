/* ============================================================
   tracker.js · 얼굴 박스 관리
   - 실시간: 탐지 결과가 불규칙한 간격으로 오므로 "시간" 기준으로 소멸
   - 학급 스캔: 스캔 결과로 명단을 확정하고 위치를 고정
   - 재스캔 시 기존 번호와 결석 표시 유지
   ============================================================ */

const CONFIRM_HITS = 2;
const EXPIRE_MS = 2000;
const EXPIRE_MISSES = 3;
const FOLLOW_MS = 120; // 박스가 새 위치를 따라가는 시간 상수
const GRID_COLS = 6;

const center = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const distance = (a, b) => {
  const ca = center(a);
  const cb = center(b);
  return Math.hypot(ca.x - cb.x, ca.y - cb.y);
};
const toBox = ({ x, y, w, h }) => ({ x, y, w, h });

export class FaceTracker {
  constructor() {
    this.clear();
  }

  clear() {
    this.tracks = [];
    this.nextId = 1;
    this.isLocked = false;
    this.hasRoster = false; // 스캔/일괄배치로 번호가 확정된 상태인지
  }

  createTrack(box, extra = {}) {
    return {
      id: this.nextId++,
      box: toBox(box),
      target: toBox(box),
      hits: 1,
      misses: 0,
      lastSeen: performance.now(),
      isManual: false,
      isPlaceholder: false, // 좌석 배치 도구가 만든 빈자리 박스
      isExcluded: false,
      thumb: null,
      ...extra
    };
  }

  // 가까운 쌍부터 1:1로 짝지어 [트랙, 탐지] 목록을 돌려준다
  matchPairs(detections, reach) {
    const pairs = [];
    this.tracks.forEach((track) => {
      detections.forEach((det) => {
        const dist = distance(track.target, det);
        if (dist < Math.max(track.target.w, track.target.h, det.w) * reach) pairs.push({ track, det, dist });
      });
    });
    pairs.sort((a, b) => a.dist - b.dist);

    const matches = new Map();
    const usedDets = new Set();
    for (const { track, det } of pairs) {
      if (matches.has(track) || usedDets.has(det)) continue;
      matches.set(track, det);
      usedDets.add(det);
    }
    return { matches, unmatched: detections.filter((d) => !usedDets.has(d)) };
  }

  // 실시간 탐지 결과 반영
  update(detections) {
    if (this.isLocked) return;
    const now = performance.now();
    const { matches, unmatched } = this.matchPairs(detections, 0.9);

    this.tracks.forEach((track) => {
      const det = matches.get(track);
      if (track.isManual) return; // 수동 박스는 그대로 두되 중복 생성만 막는다
      if (det) {
        track.target = toBox(det);
        track.hits++;
        track.misses = 0;
        track.lastSeen = now;
      } else {
        track.misses++;
      }
    });
    unmatched.forEach((det) => this.tracks.push(this.createTrack(det)));
    this.tracks = this.tracks.filter(
      (t) => t.isManual || t.misses < EXPIRE_MISSES || now - t.lastSeen < EXPIRE_MS
    );
  }

  // 매 화면 프레임마다 박스를 목표 위치로 부드럽게 이동
  animate(dt) {
    const k = 1 - Math.exp(-dt / FOLLOW_MS);
    this.tracks.forEach(({ box, target }) => {
      for (const key of ["x", "y", "w", "h"]) box[key] += (target[key] - box[key]) * k;
    });
  }

  // 스캔 결과로 명단 확정
  applyScan(faces, isMirror) {
    const keepIds = this.hasRoster;
    const { matches, unmatched } = this.matchPairs(faces, 0.9);

    // 직접 터치해 추가한 학생은 남기고, 자동으로 채운 빈자리는 스캔 결과로 대체한다
    this.tracks = this.tracks.filter((t) => matches.has(t) || (t.isManual && !t.isPlaceholder));
    matches.forEach((face, track) => {
      track.box = toBox(face);
      track.target = toBox(face);
      track.thumb = face.thumb;
      track.hits = CONFIRM_HITS;
      track.isManual = false;
      track.isPlaceholder = false;
    });
    const added = unmatched.map((face) =>
      this.createTrack(face, { id: 0, hits: CONFIRM_HITS, thumb: face.thumb })
    );
    this.tracks.push(...added);

    // 첫 스캔이면 전체를, 재스캔이면 새로 찾은 학생만 좌석 순서대로 번호를 매긴다
    if (!keepIds) this.nextId = 1;
    else this.nextId = Math.max(0, ...this.tracks.map((t) => t.id)) + 1;
    this.sortBySeat(keepIds ? added : this.tracks, isMirror).forEach((t) => (t.id = this.nextId++));

    this.hasRoster = true;
    this.isLocked = true;
  }

  // 화면 위→아래 줄, 같은 줄에서는 화면 왼쪽→오른쪽
  sortBySeat(tracks, isMirror) {
    const rows = [];
    const sorted = [...tracks].sort((a, b) => center(a.box).y - center(b.box).y);
    for (const track of sorted) {
      const row = rows[rows.length - 1];
      if (row && center(track.box).y - center(row[0].box).y < row[0].box.h * 0.8) row.push(track);
      else rows.push([track]);
    }
    const dir = isMirror ? -1 : 1;
    return rows.flatMap((row) => row.sort((a, b) => dir * (a.box.x - b.box.x)));
  }

  getConfirmedTracks() {
    return this.tracks.filter((t) => t.isManual || t.hits >= CONFIRM_HITS);
  }

  getRaffleCandidates() {
    return this.getConfirmedTracks().filter((t) => !t.isExcluded);
  }

  addManualTrack(x, y, w, h, isPlaceholder = false) {
    this.tracks.push(this.createTrack({ x, y, w, h }, { isManual: true, isPlaceholder }));
  }

  // 터치 지점의 박스. 작은 박스도 손가락으로 누를 수 있도록 minRadius를 보장하되
  // 옆 학생과 겹치면 가장 가까운 쪽을 고른다.
  findAt(x, y, minRadius) {
    let best = null;
    let bestDist = Infinity;
    this.getConfirmedTracks().forEach((track) => {
      const c = center(track.box);
      const dist = Math.hypot(x - c.x, y - c.y);
      const reach = Math.max(track.box.w * 0.7, track.box.h * 0.7, minRadius);
      if (dist < reach && dist < bestDist) {
        best = track;
        bestDist = dist;
      }
    });
    return best;
  }

  remove(track) {
    this.tracks = this.tracks.filter((t) => t !== track);
  }

  // 원근감을 반영한 좌석 배열 (앞줄은 크게, 뒷줄은 작게)
  seatSlots(count, videoW, videoH) {
    const rows = Math.ceil(count / GRID_COLS);
    return Array.from({ length: count }, (_, i) => {
      const depth = rows > 1 ? Math.floor(i / GRID_COLS) / (rows - 1) : 0.5;
      const w = videoW * (0.045 + depth * 0.025);
      const h = videoH * (0.065 + depth * 0.035);
      return {
        x: videoW * (0.08 + ((i % GRID_COLS) / (GRID_COLS - 1)) * 0.84) - w / 2,
        y: videoH * (0.16 + depth * 0.64) - h / 2,
        w,
        h
      };
    });
  }

  createGrid(count, videoW, videoH) {
    this.clear();
    this.seatSlots(count, videoW, videoH).forEach((s) => this.addManualTrack(s.x, s.y, s.w, s.h, true));
    this.hasRoster = true;
    this.isLocked = true;
  }

  // 기존 박스에서 먼 빈자리부터 채워 count명을 만든다
  fillTo(count, videoW, videoH) {
    const confirmed = this.getConfirmedTracks();
    const needed = count - confirmed.length;
    if (needed <= 0) return false;

    const slots = this.seatSlots(count, videoW, videoH)
      .map((slot) => ({ slot, gap: Math.min(...confirmed.map((t) => distance(slot, t.box)), Infinity) }))
      .sort((a, b) => b.gap - a.gap)
      .slice(0, needed);
    this.tracks = confirmed;
    slots.forEach(({ slot }) => this.addManualTrack(slot.x, slot.y, slot.w, slot.h, true));
    this.hasRoster = true;
    this.isLocked = true;
    return true;
  }
}

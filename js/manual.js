/* ============================================================
   manual.js · 번호 추첨 모드
   ============================================================ */

import { soundFx } from "./audio.js";
import { pickRandomUnique, raffleEngine, SPEED_PRESETS } from "./raffle.js";

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function initManualMode({ stepInput, onComplete }) {
  const total = $("totalCount");
  const count = $("pickCountManual");
  const grid = $("manualGrid");
  const drawBtn = $("drawBtnManual");
  const resetBtn = $("resetBtnManual");
  const panel = $("manualResultPanel");
  const list = $("manualResultList");
  const controls = [total, count, $("countMinusM"), $("countPlusM")];

  const totalValue = () => Math.min(100, Math.max(1, Math.floor(Number(total.value)) || 1));

  function renderGrid() {
    grid.replaceChildren(
      ...Array.from({ length: totalValue() }, (_, i) => {
        const cell = document.createElement("div");
        cell.className = "manual-num";
        cell.textContent = String(i + 1);
        return cell;
      })
    );
    updateButton();
  }

  function updateButton() {
    const n = Number(count.value);
    count.max = String(totalValue());
    drawBtn.disabled = !Number.isInteger(n) || n < 1 || n > totalValue();
  }

  async function draw() {
    controls.forEach((c) => (c.disabled = true));
    drawBtn.disabled = true;
    const cells = [...grid.children];
    const winners = pickRandomUnique(cells, Number(count.value));
    const delays = SPEED_PRESETS[raffleEngine.speedMode];

    let pool = cells;
    for (const winner of winners) {
      const target = pool.indexOf(winner);
      for (let k = 0; k < delays.length; k++) {
        const offset = target - (delays.length - 1 - k);
        const cell = pool[((offset % pool.length) + pool.length) % pool.length];
        const flash = k % 2 ? "is-flash-a" : "is-flash-b";
        cell.classList.add(flash);
        soundFx.playTick(k / (delays.length - 1));
        await sleep(delays[k]);
        cell.classList.remove(flash);
      }
      winner.classList.add("is-winner");
      soundFx.playShutter();
      pool = pool.filter((c) => c !== winner);
      await sleep(300);
    }

    list.replaceChildren(
      ...winners.map((w) => {
        const chip = document.createElement("div");
        chip.className = "result-chip";
        const label = document.createElement("span");
        label.className = "result-chip-label";
        label.textContent = `${w.textContent}번`;
        chip.append(label);
        return chip;
      })
    );
    panel.hidden = false;
    drawBtn.hidden = true;
    resetBtn.hidden = false;
    soundFx.playFanfare();
    onComplete();
  }

  function reset() {
    panel.hidden = true;
    drawBtn.hidden = false;
    resetBtn.hidden = true;
    controls.forEach((c) => (c.disabled = false));
    renderGrid();
  }

  total.addEventListener("input", renderGrid);
  count.addEventListener("input", updateButton);
  $("countMinusM").addEventListener("click", () => stepInput(count, -1));
  $("countPlusM").addEventListener("click", () => stepInput(count, 1));
  drawBtn.addEventListener("click", draw);
  resetBtn.addEventListener("click", reset);
  renderGrid();
}

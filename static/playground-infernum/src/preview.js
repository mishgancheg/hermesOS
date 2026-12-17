"use strict";

const byId = (id) => document.getElementById(id);
const ground = byId("ground");
const markers = byId("markers");
const map = byId("map");
const scene = document.createElement("canvas");
scene.width = 1800;
scene.height = 1400;
const g = scene.getContext("2d");
const underlay = ground.getContext("2d");
const overlay = markers.getContext("2d");
const palette = config.map;
const variant = config.edition;
const params = new URLSearchParams(location.search);
const parsedSeed = params.get("seed");
let seed = parsedSeed !== null && /^\d{1,10}$/.test(parsedSeed)
  ? Math.min(Number(parsedSeed), 2147483647) : 120;
const mapWidth = 23;
const mapHeight = 11.5;
const level = 6;
const nodes = [
  {id:"hermes", name:"Цитадель Hermes", short:"Hermes", code:"CORE · 01", status:"Работа", tone:"#c8bc72", seal:"✧", count:2, ranks:"III — координация · I — первичный разбор", description:"Ядро Workbench. Получает результат сбора и связывает запросы, локальные модели и архив."},
  {id:"telegram", name:"Дозор Telegram", short:"Дозор", code:"NEWS · 02", status:"Запланировано", tone:"#d7a85a", seal:"✦", count:0, ranks:"При запуске I — разбор входящих материалов", description:"Сбор публикаций из выбранных каналов. В демонстрации передаёт отчёт о подборке в Hermes."},
  {id:"archive", name:"Архив хроник", short:"Архив", code:"HISTORY · 03", status:"Ожидание", tone:"#aba48a", seal:"▤", count:0, ranks:"При запуске II — подготовка сводки", description:"Хранит курсоры и сводки выбранных чатов. В демонстрации получает запрос истории от Hermes."},
  {id:"models", name:"Печи моделей", short:"Печи", code:"MODELS · 04", status:"Работа", tone:"#c8bc72", seal:"♢", count:1, ranks:"II — обработка задач локальной моделью", description:"Маршрутизатор локальных моделей Workbench. В демонстрации принимает запрос анализа от Hermes."},
  {id:"drafts", name:"Кузница черновиков", short:"Кузница", code:"CODEX · 05", status:"Остановка", tone:"#c57b69", seal:"⚒", count:0, ranks:"При запуске III — разработка в черновике", description:"Изолированное рабочее пространство Codex. В демонстрации очередь задач остановлена."},
].map((node, index) => {
  const [col, row] = config.positions[index];
  return {...node, col, row};
});
const lookups = new Map(nodes.map((node) => [node.id, node]));
const camera = {x: 0, y: 0, zoom: 1};
let displayed = nodes[0];
let viewWidth = 0;
let viewHeight = 0;
let portrait = false;
let scale = 1;
let ratio = 1;
let route = null;
let animationFrame = null;
let activityTimer;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

function hash(x, y, offset = 0) {
  let state = Math.imul(x + 739, 374761393) ^ Math.imul(y + 1567, 668265263);
  state ^= Math.imul(seed + offset + 43, 1274126177);
  state = Math.imul(state ^ (state >>> 13), 1274126177);
  return ((state ^ (state >>> 16)) >>> 0) / 4294967296;
}

function project(col, row, z = 0) {
  return [(col - row) * mapWidth, (col + row) * mapHeight - z];
}

function polygon(ctx, points, fill, stroke, weight = 1) {
  ctx.beginPath();
  ctx.moveTo(...points[0]);
  for (const point of points.slice(1)) ctx.lineTo(...point);
  ctx.closePath();
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = weight; ctx.stroke(); }
}

function line(ctx, points, color, weight = 1) {
  ctx.strokeStyle = color;
  ctx.lineWidth = weight;
  ctx.beginPath();
  ctx.moveTo(...points[0]);
  for (const point of points.slice(1)) ctx.lineTo(...point);
  ctx.stroke();
}

function ellipse(ctx, x, y, rx, ry, fill, stroke, weight = 1, angle = 0) {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, angle, 0, 2 * Math.PI);
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = weight; ctx.stroke(); }
}

function terrainAt(col, row) {
  const drift = (seed % 541) / 93;
  const round = variant === "c"
    ? Math.hypot((col - row) * .68, (col + row) * 1.04)
    : Math.hypot(col * 1.01, row * .88);
  const edge = palette.radius + 1.4 * Math.sin(row * .42 + drift) + 1.1 * Math.cos(col * .49);
  if (round > edge + hash(col, row) && !nodes.some((node) =>
    Math.abs(node.col - col) + Math.abs(node.row - row) < 1.8)) return null;
  const plaza = nodes.some((node) => Math.abs(node.col - col) + Math.abs(node.row - row) < 2.4);
  const river = Math.abs(row - (col * -.48 + 3.65 * Math.sin(col / 4.9 + drift))) < palette.river
    && !plaza && (variant === "b" || Math.abs(col) + Math.abs(row) > 8);
  const road = !river && (plaza || nodes.some((node) =>
    (node.row === row && col >= Math.min(node.col, 0) && col <= Math.max(node.col, 0)) ||
    (col === 0 && row >= Math.min(node.row, 0) && row <= Math.max(node.row, 0))
  ));
  const ridges = Math.sin(col * .39) + Math.cos(row * .41 + drift);
  const variation = hash(col, row);
  const elevation = river ? -3 : plaza || variant === "d" ? 0
    : Math.max(0, Math.round(ridges + (variant === "b" ? round / 11 : variation - .8))) * level;
  return {col, row, river, road, elevation, variation, round};
}

function graphicBackground() {
  const backdrop = g.createRadialGradient(0, -40, 100, 0, -15, 735);
  backdrop.addColorStop(0, palette.sky);
  backdrop.addColorStop(.51, palette.mist);
  backdrop.addColorStop(1, palette.background);
  g.fillStyle = backdrop;
  g.fillRect(-scene.width / 2, -scene.height / 2, scene.width, scene.height);
  for (let i = 0; i < 16000; i++) {
    const x = Math.round(hash(i, 2, 1) * scene.width) - scene.width / 2;
    const y = Math.round(hash(i, 7, 2) * scene.height) - scene.height / 2;
    g.globalAlpha = .025 + hash(i, 6, 4) * .09;
    g.fillStyle = i % 4 === 0 ? palette.light : "#000000";
    g.fillRect(x, y, i % 7 === 0 ? 3 : 1, 1);
  }
  g.globalAlpha = 1;
  if (variant === "c") drawFolio();
  if (variant === "d") {
    g.save();
    g.globalAlpha = variant === "c" ? .26 : .16;
    for (let r = 190; r <= 695; r += 51) ellipse(g, 0, 9, r * 1.32, r * .68, null, palette.line);
    for (let i = 0; i < 48; i++) {
      const a = i * Math.PI / 24;
      const inner = i % 4 === 0 ? 536 : 558;
      line(g, [[Math.cos(a) * inner * 1.32, Math.sin(a) * inner * .68], [Math.cos(a) * 573 * 1.32, Math.sin(a) * 573 * .68]], palette.line);
    }
    g.restore();
  }
}

function drawFolio() {
  const page = [
    [-436, -181], [-418, -218], [-341, -235], [-202, -229], [-97, -213], [0, -198],
    [109, -218], [270, -241], [405, -227], [430, -202], [434, 177], [419, 214],
    [290, 236], [146, 222], [1, 202], [-152, 229], [-312, 237], [-419, 218], [-445, 178],
  ];
  const dyedPaper = g.createLinearGradient(-445, 0, 434, 0);
  for (const [stop, color] of [
    [0, "#593931"], [.085, "#785442"], [.28, "#8c664b"], [.42, "#7b5140"],
    [.486, "#633b31"], [.505, "#4e302c"], [.526, "#855b44"], [.725, "#80583f"], [1, "#54322d"],
  ]) dyedPaper.addColorStop(stop, color);
  polygon(g, page.map(([x, y]) => [x + 5, y + 15]), "#150c12", "#9f6849", 2);
  polygon(g, page.map(([x, y]) => [x + 2, y + 8]), "#4a2828", "#bc8d58", 1.8);
  polygon(g, page, dyedPaper, "#97613e", 2.8);
  g.save();
  g.clip();
  for (let i = 0; i < 7700; i++) {
    const x = hash(i, 2, 88) * 892 - 451;
    const y = hash(i, 5, 88) * 515 - 258;
    g.globalAlpha = .06 + hash(i, 9, 88) * .16;
    g.fillStyle = i % 4 === 1 ? "#ead3a3" : "#1d1016";
    g.fillRect(x, y, 1 + (i % 7 === 0 ? 3 : 0), 1);
  }
  g.globalAlpha = 1;
  line(g, [[1, -197], [-1, -115], [2, -40], [0, 119], [1, 202]], "#321c23", 2.4);
  g.restore();
  for (const sign of [-1, 1]) {
    const base = [
      [15 * sign, -186], [176 * sign, -213], [327 * sign, -216],
      [403 * sign, -201], [412 * sign, -172], [415 * sign, 180],
      [392 * sign, 202], [287 * sign, 216], [141 * sign, 203], [14 * sign, 183],
    ];
    polygon(g, base, null, "#be915c", 1.3);
    const cornerX = 362 * sign;
    for (const flip of [-1, 1]) {
      const cornerY = 171 * flip;
      const curl = [
        [cornerX - 40 * sign, cornerY + 9 * flip], [cornerX - 17 * sign, cornerY + 18 * flip],
        [cornerX + 16 * sign, cornerY + 14 * flip], [cornerX + 30 * sign, cornerY - 5 * flip],
        [cornerX + 23 * sign, cornerY - 32 * flip], [cornerX + 24 * sign, cornerY - 48 * flip],
      ];
      line(g, curl, "#dcb479", 1.1);
      for (let i = 0; i < curl.length; i++) {
        const [x, y] = curl[i];
        ellipse(g, x - 5 * sign, y - 5 * flip, 5, 2.1, i % 2 ? "#593638" : "#b68d5a", "#e2b47e", .7, sign * flip * .73);
      }
      ellipse(g, cornerX + 17 * sign, cornerY - 1 * flip, 8, 8, "#782c38", "#dcae6e", 1.5);
      ellipse(g, cornerX + 17 * sign, cornerY - 1 * flip, 3.2, 3.2, "#e0b878");
    }
    g.save();
    g.globalAlpha = .36;
    g.strokeStyle = "#2c1a20";
    for (let row = 0; row < 6; row++) {
      const y = -132 + row * 7;
      const start = -383 * sign;
      const length = (30 + hash(row, sign, 122) * 47) * sign;
      line(g, [[start, y], [start + length, y]], "#401f2b", 1 + row % 2);
    }
    g.restore();
  }
  const cx = 322, cy = 115;
  ellipse(g, cx, cy, 29, 29, "#703d35", "#c79a5e", .9);
  ellipse(g, cx, cy, 24, 24, null, "#b88952", .7);
  polygon(g, [[cx, cy - 26], [cx + 4, cy - 4], [cx + 25, cy], [cx + 4, cy + 4],
    [cx, cy + 25], [cx - 4, cy + 4], [cx - 25, cy], [cx - 4, cy - 4]], "#d3aa6d", "#562b33");
  ellipse(g, cx, cy, 3, 3, "#612e34", "#ce9e63", .7);
  g.fillStyle = "#f3d398";
  g.font = "italic 10px Georgia";
  g.fillText("N", cx - 4, cy - 33);
}

function tile(tile) {
  const {col, row, river, road, elevation, variation, round} = tile;
  const top = [
    project(col - .5, row - .5, elevation), project(col + .5, row - .5, elevation),
    project(col + .5, row + .5, elevation), project(col - .5, row + .5, elevation),
  ];
  const frontR = terrainAt(col + 1, row)?.elevation ?? -23;
  const frontL = terrainAt(col, row + 1)?.elevation ?? -23;
  const sides = [[top[1], top[2], frontR, palette.shade], [top[2], top[3], frontL, palette.shadow]];
  for (const [left, right, neighboring, color] of sides) {
    if (neighboring >= elevation) continue;
    const h = Math.min(elevation - neighboring, 40);
    polygon(g, [left, right, [right[0], right[1] + h], [left[0], left[1] + h]], color, palette.ink, .6);
    for (let rib = 4; rib < h; rib += 4) {
      line(g, [[left[0], left[1] + rib], [right[0], right[1] + rib]], palette.cliff, .7);
    }
  }
  const colors = river ? palette.lava : road ? palette.road : palette.tile;
  const face = colors[Math.floor(variation * colors.length)];
  const stroke = variant === "c" && !river ? "#54342c6b" : palette.ink;
  polygon(g, top, face, river ? palette.lava[0] : stroke, variant === "c" ? .55 : .9);
  if (river) {
    for (let i = 0; i < 4; i++) {
      const a = col - .35 + hash(col * 4 + i, row, 12) * .7;
      const b = row - .37 + i * .23;
      line(g, [project(a - .13, b, elevation), project(a + .13, b + .06, elevation)], palette.lava[3], .8);
    }
    return;
  }
  const quantity = variant === "c" ? 17 : variant === "d" ? 7 : 12;
  for (let i = 0; i < quantity; i++) {
    const a = col - .44 + hash(col * 23 + i, row, 15) * .88;
    const b = row - .44 + hash(col, row * 23 + i, 16) * .88;
    const [x, y] = project(a, b, elevation);
    const size = hash(col * 23 + i, row, 17) * (variant === "c" ? 9 : 6);
    g.globalAlpha = variant === "c" ? .32 : .17;
    line(g, [[x - size / 2, y + size * .32], [x + size / 2, y - size * .32]], i % 4 === 0 ? palette.light : palette.ink, 1);
    g.globalAlpha = 1;
  }
  if (variant === "d" && (col % 3 === 0 || row % 3 === 0)) {
    line(g, [top[0], top[1], top[2]], palette.cliff, .7);
  }
  if (variant === "c" && round > palette.radius * .75) {
    const [x, y] = project(col, row, elevation);
    for (let hatch = 0; hatch < 5; hatch++) {
      const shift = hatch * 4 - 10;
      line(g, [[x + shift - 3, y + 4], [x + shift + 2, y - 3]], "#4626258f", .8);
    }
  }
  if (road && variant === "a") {
    for (const offset of [-.22, .21]) {
      line(g, [project(col - .48, row + offset, elevation), project(col + .45, row + offset, elevation)], palette.cliff, .65);
    }
  }
  if (round > palette.radius * .7) {
    g.fillStyle = "#0a0808" + (round > palette.radius * .87 ? "65" : "32");
    polygon(g, top, g.fillStyle);
  }
}

function pathFor(node) {
  const clampOffset = (value) => Math.sign(value) * Math.max(1.1, Math.abs(value) - 1);
  const end = project(node.col, node.row);
  if (variant === "d") return [project(0, 0), project(0, clampOffset(node.row)), project(node.col, clampOffset(node.row)), end];
  return [project(0, 0), project(0, node.row / 2), project(node.col * .45, node.row), end];
}

function drawRoutes() {
  for (const node of nodes.slice(1)) {
    const points = pathFor(node);
    if (variant === "d") {
      line(g, points, "#110c11", 8);
      line(g, points, palette.line, 4);
      line(g, points, "#341a21", 1.6);
      for (const [x, y] of points) ellipse(g, x, y, 5, 3, "#602f34", "#d0a07c");
    } else {
      g.save();
      g.setLineDash(variant === "c" ? [2, 7] : [1, 6]);
      line(g, points, palette.line, variant === "b" ? 2 : 1.3);
      g.restore();
    }
  }
}

function tower(x, y, w, h, style, hasLight = false) {
  const top = y - h;
  const peak = w * palette.roof;
  const ledge = w * .27;
  const left = [x - w, y - ledge];
  const right = [x + w, y - ledge];
  const foot = [x, y + ledge];
  const leftTop = [x - w, top - ledge];
  const rightTop = [x + w, top - ledge];
  const spine = [x, top + ledge];
  polygon(g, [left, foot, spine, leftTop], palette.wall, palette.ink);
  polygon(g, [foot, right, rightTop, spine], palette.wallDark, palette.ink);
  for (let offset = 7; offset < h - 4; offset += style === "a" ? 5 : 8) {
    const course = y - offset;
    line(g, [[x - w, course - ledge], [x, course + ledge], [x + w, course - ledge]], palette.mortar, .75);
    const brick = offset % 3 === 0 ? .3 : .65;
    line(g, [[x - w * brick, course + ledge - ledge * 2 * brick], [x - w * brick, course + ledge - ledge * 2 * brick - 4]], palette.mortar, .7);
  }
  const bands = style === "a" ? [1, h - 3] : [1, 5, h - 3];
  for (const offset of bands) {
    line(g, [[x - w - 1, y - ledge - offset], [x, y + ledge - offset], [x + w + 1, y - ledge - offset]], palette.edge, 1.6);
  }
  if (style === "d") {
    polygon(g, [leftTop, [x, top - ledge * 3], rightTop, spine], palette.top, palette.edge);
    line(g, [[x - w / 2, top - ledge], [x, top - ledge * 2], [x + w / 2, top - ledge]], palette.line, 1.3);
  } else if (style === "b") {
    polygon(g, [leftTop, [x - w * .32, top - peak], [x + w * .66, top - peak * .42], rightTop, spine], palette.top, palette.edge, 1.2);
    polygon(g, [[x - w * .32, top - peak], [x + w * .66, top - peak * .42], rightTop, spine], palette.roofDark, palette.ink);
    line(g, [[x - w * .32, top - peak], spine], palette.line, 1);
  } else {
    polygon(g, [leftTop, [x, top - peak], spine], palette.top, palette.edge);
    polygon(g, [spine, [x, top - peak], rightTop], palette.roofDark, palette.edge);
    for (let rib = 1; rib < 5; rib++) {
      const delta = rib / 5;
      line(g, [[x, top - peak], [x - delta * w, top + ledge * (1 - 2 * delta)]], palette.mortar, .7);
    }
    line(g, [[x, top - peak], [x, top - peak - (style === "c" ? 11 : 6)]], palette.edge, 1);
    ellipse(g, x, top - peak - (style === "c" ? 11 : 6), 1.5, 1.5, palette.line);
    if (style === "c") {
      for (let rib = 1; rib < 6; rib++) {
        const fraction = rib / 6;
        const roofY = (top - peak) * (1 - fraction) + (top + ledge) * fraction;
        line(g, [[x, roofY], [x + w * fraction, roofY - 2 * ledge * fraction]], "#dbb775a6", .8);
      }
    }
  }
  if (h >= 18) windowGlow(x - w * .43, top + h * .50, Math.max(2, w * .13), Math.min(20, h * .27), hasLight);
}

function windowGlow(x, y, width, height, on = true) {
  const stroke = on ? palette.window : palette.edge;
  polygon(g, [[x - width, y], [x - width, y - height * .63], [x, y - height], [x + width, y - height * .60], [x + width, y], [x, y + 2]], on ? palette.sun : palette.ink, stroke);
  if (!on) return;
  g.save();
  g.globalAlpha = .17;
  ellipse(g, x, y - height * .45, width * 2.8, height * .8, palette.sun);
  g.restore();
  line(g, [[x, y - height + 1], [x, y + 2]], palette.window, .8);
}

function platform(x, y, w, h) {
  polygon(g, [[x - w, y], [x, y - h], [x + w, y], [x, y + h]], palette.plinth, palette.edge, 1.6);
  polygon(g, [[x - w, y], [x, y + h], [x, y + h + 8], [x - w, y + 8]], palette.wall, palette.ink);
  polygon(g, [[x, y + h], [x + w, y], [x + w, y + 8], [x, y + h + 8]], palette.wallDark, palette.ink);
  polygon(g, [[x - w * .86, y], [x, y - h * .86], [x + w * .86, y], [x, y + h * .86]], null, palette.mortar, 1);
}

function stairs(x, y, width) {
  polygon(g, [[x - width, y - 10], [x + width, y - 10], [x + width + 4, y + 8], [x - width - 4, y + 8]], palette.wall, palette.ink);
  for (let j = -8; j <= 8; j += 3) line(g, [[x - width - (j + 8) * .25, y + j], [x + width + (j + 8) * .25, y + j]], palette.edge, 1);
}

function drawGate(x, y, w, h) {
  const columns = [[x - w, y + w * .15], [x + w, y + w * .15]];
  for (const [col, baseline] of columns) tower(col, baseline, 7, h, variant, false);
  const apex = y - h - w * .25;
  line(g, [[x - w, y - h * .53], [x - w * .68, y - h], [x, apex], [x + w * .68, y - h], [x + w, y - h * .53]], palette.edge, 4);
  line(g, [[x - w, y - h * .54], [x - w * .68, y - h - 2], [x, apex - 2], [x + w * .68, y - h - 2], [x + w, y - h * .54]], palette.top, 1.2);
}

function drawBeacon(x, y, w, h, light) {
  tower(x, y, w, h * .45, "d", light);
  tower(x, y - h * .42, w * .67, h * .58, "d", light);
  const ringY = y - h - w * .26;
  ellipse(g, x, ringY - w * .3, w, w * .64, palette.wallDark, palette.edge, 2, Math.PI / 8);
  ellipse(g, x, ringY - w * .3, w * .51, w * .43, light ? palette.sun : palette.shadow, palette.line);
  if (light) {
    line(g, [[x - w, ringY], [x, ringY - w], [x + w, ringY]], palette.window, 1.5);
    const halo = g.createRadialGradient(x, ringY, 1, x, ringY, w * 2.25);
    halo.addColorStop(0, palette.sun + "55");
    halo.addColorStop(1, palette.sun + "00");
    ellipse(g, x, ringY, w * 2.25, w * 2.25, halo);
  }
}

function building(node) {
  const [x, y] = project(node.col, node.row);
  const core = node.id === "hermes";
  const light = node.id !== "drafts" && node.id !== "archive";
  const p = core ? 1.48 : 1;
  ellipse(g, x, y + 13, 61 * p, 27 * p, "#0403039a");
  platform(x, y, 52 * p, 25 * p);
  if (variant === "a") {
    if (core) {
      tower(x - 34, y - 19, 21, 86, "a", true);
      tower(x + 33, y - 20, 22, 79, "a", true);
      tower(x, y - 13, 28, 126, "a", true);
      ellipse(g, x - 10, y - 99, 8, 8, palette.window, palette.edge, 1.4);
      ellipse(g, x - 10, y - 99, 5, 5, palette.sun, palette.ink);
      for (const offset of [-41, 40]) tower(x + offset, y + 3, 12, 72 - Math.abs(offset) / 5, "a", true);
      drawGate(x, y + 5, 22, 40);
    } else if (node.id === "telegram") {
      tower(x - 11, y - 2, 17, 81, "a", true);
      tower(x + 14, y + 1, 12, 44, "a", true);
      line(g, [[x - 11, y - 102], [x - 11, y - 116], [x + 13, y - 108]], palette.sun, 2);
    } else if (node.id === "archive") {
      tower(x + 12, y - 9, 22, 38, "a", false);
      tower(x - 16, y + 2, 19, 54, "a", false);
      drawGate(x, y + 6, 19, 28);
    } else if (node.id === "models") {
      tower(x - 20, y - 10, 10, 61, "a", true);
      tower(x + 15, y - 15, 9, 50, "a", true);
      tower(x, y + 4, 25, 30, "a", true);
      windowGlow(x - 14, y - 4, 7, 15);
    } else {
      tower(x - 16, y - 10, 13, 45, "a", false);
      tower(x + 16, y + 2, 16, 29, "a", false);
      drawGate(x, y + 6, 19, 29);
    }
  } else if (variant === "b") {
    if (core) {
      tower(x, y - 2, 60, 25, "d", true);
      tower(x, y - 22, 49, 26, "d", true);
      tower(x, y - 45, 37, 27, "d", true);
      tower(x, y - 67, 25, 43, "b", true);
      tower(x - 45, y - 1, 11, 72, "b", false);
      tower(x + 48, y - 1, 14, 86, "b", false);
      for (let i = 0; i < 13; i++) line(g, [[x - 11, y - 3 - i * 5], [x + 10, y - 3 - i * 5]], palette.line, 1.4);
    } else if (node.id === "telegram") {
      tower(x - 1, y, 22, 62, "b", true);
      tower(x + 21, y + 5, 9, 42, "b", false);
    } else if (node.id === "archive") {
      tower(x, y - 5, 36, 26, "d");
      tower(x, y - 24, 23, 24, "d");
      tower(x - 3, y - 44, 13, 16, "b");
    } else if (node.id === "models") {
      for (const [dx, dy, h] of [[-13, -10, 67], [15, -3, 47], [-3, 7, 50]]) tower(x + dx, y + dy, 11, h, "b", true);
    } else {
      drawGate(x, y, 23, 37);
      tower(x - 28, y - 5, 12, 23, "b");
    }
  } else if (variant === "c") {
    if (core) {
      tower(x - 40, y - 9, 17, 62, "c", true);
      tower(x + 40, y - 9, 17, 68, "c", true);
      tower(x, y - 18, 30, 104, "c", true);
      tower(x - 26, y + 6, 16, 68, "c", true);
      tower(x + 26, y + 6, 16, 67, "c", true);
      drawGate(x, y + 9, 19, 32);
    } else if (node.id === "telegram") {
      tower(x, y, 18, 76, "c", true);
      line(g, [[x, y - 108], [x + 32, y - 109], [x + 22, y - 103], [x + 33, y - 97], [x, y - 99]], palette.line, 1.4);
    } else if (node.id === "archive") {
      for (const [dx, dy, w, h] of [[0, -14, 18, 55], [-22, 0, 15, 44], [18, 4, 17, 38]]) tower(x + dx, y + dy, w, h, "c");
    } else if (node.id === "models") {
      tower(x - 18, y - 7, 12, 50, "c", true);
      tower(x + 12, y + 4, 23, 35, "c", true);
      windowGlow(x + 3, y + 2, 7, 13);
    } else {
      drawGate(x, y, 24, 40);
      tower(x + 27, y + 4, 12, 25, "c");
    }
  } else {
    if (core) {
      drawBeacon(x - 30, y - 7, 16, 62, true);
      drawBeacon(x + 33, y - 10, 16, 72, true);
      drawBeacon(x, y + 3, 27, 105, true);
      for (let i = 0; i < 5; i++) line(g, [[x - 20 + i * 10, y + 19], [x - 20 + i * 10, y + 6]], palette.line, 1);
    } else if (node.id === "telegram") {
      drawBeacon(x, y, 22, 71, true);
      line(g, [[x - 23, y - 33], [x, y - 53], [x + 23, y - 33]], palette.line, 2);
    } else if (node.id === "archive") {
      for (const [dx, dy, w, h] of [[-15, -10, 22, 32], [15, -1, 22, 32], [-8, 8, 20, 21]]) tower(x + dx, y + dy, w, h, "d");
    } else if (node.id === "models") {
      for (const [dx, dy, h] of [[0, -15, 48], [-20, 0, 43], [18, 1, 31]]) drawBeacon(x + dx, y + dy, 13, h, true);
    } else {
      tower(x, y, 34, 30, "d");
      drawGate(x, y - 5, 18, 49);
    }
  }
  stairs(x, y + (core ? 22 : 14), core ? 12 : 7);
}

function rubble(col, row, elevation) {
  const [x, y] = project(col, row, elevation);
  const n = hash(col, row, 61);
  if (variant === "c") {
    const height = 8 + n * 16;
    line(g, [[x, y + 2], [x, y - height * .7], [x - 4, y - height], [x - 8, y - height * .82]], palette.line, 1);
    line(g, [[x, y - height * .36], [x + 6, y - height * .66], [x + 11, y - height * .46]], palette.line, 1);
    ellipse(g, x - 8, y - height * .8, 2.3, 3.5, palette.lava[2]);
    ellipse(g, x + 10, y - height * .45, 2.1, 4, palette.lava[1]);
  } else if (variant === "a" && n > .54) {
    tower(x, y, 7 + n * 6, 9 + n * 14, "a");
  } else if (variant === "d") {
    if (n > .63) {
      line(g, [[x, y + 4], [x, y - 10]], palette.edge, 1.2);
      ellipse(g, x, y - 13, 2.3, 2.3, palette.lava[2], palette.edge);
    }
  } else {
    const w = 5 + n * 9;
    const h = variant === "b" ? 10 + n * 27 : 8 + n * 15;
    ellipse(g, x + 5, y + 5, w * 1.8, w * .37, "#08060670");
    polygon(g, [[x - w, y], [x - w * .35, y - h * .78], [x + 1, y - h], [x, y + 3]], palette.wall, palette.ink);
    polygon(g, [[x, y + 3], [x + 1, y - h], [x + w * .53, y - h * .45], [x + w, y - 3]], palette.wallDark, palette.ink);
    line(g, [[x - w * .35, y - h * .78], [x + 1, y - h], [x + w * .53, y - h * .45]], palette.cliff);
  }
}

function bakeScene() {
  g.save();
  g.translate(scene.width / 2, scene.height / 2);
  graphicBackground();
  const tiles = [];
  for (let col = -21; col <= 21; col++) {
    for (let row = -21; row <= 21; row++) {
      const cell = terrainAt(col, row);
      if (cell) tiles.push(cell);
    }
  }
  tiles.sort((a, b) => a.col + a.row - b.col - b.row);
  tiles.forEach(tile);
  drawRoutes();
  const decor = tiles.filter(({col, row, river, road}) =>
    !river && !road && hash(col, row, 3) > palette.debris
    && !nodes.some((node) => Math.abs(node.col - col) < 2 && Math.abs(node.row - row) < 2));
  const objects = [...decor.map((cell) => [cell.col + cell.row, () => rubble(cell.col, cell.row, cell.elevation)]),
    ...nodes.map((node) => [node.col + node.row, () => building(node)])];
  objects.sort((a, b) => a[0] - b[0]).forEach(([, draw]) => draw());
  const fog = g.createRadialGradient(0, -25, 243, 0, 0, 660);
  fog.addColorStop(0, palette.background + "00");
  fog.addColorStop(.62, palette.background + "66");
  fog.addColorStop(1, palette.background);
  g.fillStyle = fog;
  g.fillRect(-scene.width / 2, -scene.height / 2, scene.width, scene.height);
  g.restore();
}

function screen(x, y) {
  return [viewWidth * .5 + (camera.x + x) * scale, centerY() + (camera.y + y) * scale];
}

function centerY() {
  return viewHeight * (portrait ? .43 : .52);
}

function markerPosition(node) {
  const [x, y] = project(node.col, node.row);
  return screen(x, y + 20);
}

function renderGround() {
  const [x, y] = screen(-scene.width / 2, -scene.height / 2);
  underlay.fillStyle = palette.background;
  underlay.fillRect(0, 0, viewWidth, viewHeight);
  underlay.drawImage(scene, x, y, scene.width * scale, scene.height * scale);
  for (const node of nodes) {
    const [sx, sy] = markerPosition(node);
    const mark = byId("mark-" + node.id);
    mark.style.left = sx + "px";
    mark.style.top = sy + "px";
    mark.hidden = sx < 24 || sx > viewWidth - 24 || sy < 24 || sy > viewHeight - 24;
  }
}

function person(ctx, x, y, size, phase = 0) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size, size);
  ellipse(ctx, 1, 1, 9, 3, "#06040699");
  polygon(ctx, [[-7, -1], [-4, -14], [0, -19], [4, -13], [7, 0], [1, -3], [-3, 0]], palette.wallDark, palette.edge);
  polygon(ctx, [[-5, -12], [-4, -20], [1, -24], [5, -16], [3, -11], [-1, -15]], palette.wall, palette.line, .9);
  line(ctx, [[0, -16], [3, -16]], palette.sun, 1.3);
  line(ctx, [[2, -9], [6, -8], [6, -5]], palette.edge, 1.3);
  line(ctx, [[-3, -1], [-4 + Math.sin(phase) * 2, 2]], palette.line, 1.6);
  line(ctx, [[2, -2], [2 - Math.sin(phase) * 2, 2]], palette.line, 1.6);
  ctx.restore();
}

function routePoint(points, progress) {
  const position = Math.min(progress * (points.length - 1), points.length - 1);
  const step = Math.min(Math.floor(position), points.length - 2);
  const rem = position - step;
  const from = points[step];
  const to = points[step + 1];
  return [from[0] + (to[0] - from[0]) * rem, from[1] + (to[1] - from[1]) * rem];
}

function drawOverlay(time = performance.now()) {
  overlay.clearRect(0, 0, viewWidth, viewHeight);
  const [x, y] = screen(...project(displayed.col, displayed.row));
  overlay.save();
  overlay.setLineDash([6 * scale, 4 * scale]);
  ellipse(overlay, x, y + 4 * scale, (displayed.id === "hermes" ? 80 : 54) * scale, 26 * scale, null, palette.line, 1.1 * scale);
  overlay.restore();
  if (!route) {
    // The sample unit is associated with the running Hermes node.
    const [homeX, homeY] = screen(...project(0, 0));
    person(overlay, homeX + 35 * scale, homeY + 33 * scale, scale);
    return;
  }
  const progress = reducedMotion.matches ? .92 : Math.min((time - route.start) / 3300, 1);
  const [px, py] = screen(...routePoint(route.points, progress));
  overlay.save();
  overlay.setLineDash([3 * scale, 5 * scale]);
  line(overlay, route.points.map((point) => screen(...point)), palette.sun, 1.4 * scale);
  overlay.restore();
  person(overlay, px, py, scale, progress * 56);
  if (progress === 1 || reducedMotion.matches) route = null;
  else if (animationFrame === null) {
    animationFrame = requestAnimationFrame((next) => {
      animationFrame = null;
      if (route) drawOverlay(next);
    });
  }
}

function render() {
  scale = camera.zoom * Math.min(viewWidth / (portrait ? 735 : 900), viewHeight / 570, 1.5);
  renderGround();
  drawOverlay();
}

function resize() {
  viewWidth = innerWidth;
  viewHeight = innerHeight;
  portrait = viewWidth < 480 && viewHeight > viewWidth * 1.35;
  ratio = Math.min(devicePixelRatio, 2);
  for (const [canvas, context] of [[ground, underlay], [markers, overlay]]) {
    canvas.width = Math.round(viewWidth * ratio);
    canvas.height = Math.round(viewHeight * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.imageSmoothingEnabled = variant === "c";
  }
  render();
}

function select(node, reveal = false, focus = false) {
  displayed = node;
  for (const entry of nodes) byId("mark-" + entry.id).setAttribute("aria-pressed", entry === node ? "true" : "false");
  byId("seal").textContent = node.seal;
  byId("name").textContent = node.name;
  byId("code").textContent = node.code;
  byId("state").textContent = node.status;
  byId("state-light").style.setProperty("--dot", node.tone);
  byId("description").textContent = node.description;
  byId("count").textContent = node.count;
  byId("ranks").textContent = node.ranks;
  byId("connection").textContent = node.id === "drafts"
    ? "Демонстрационная очередь остановлена."
    : node.id === "telegram" ? "Событие сценария: Дозор → Hermes"
      : "Маршрут сценария: Hermes → " + (node.id === "hermes" ? "Печи" : node.short);
  byId("replay").disabled = node.id === "drafts";
  if (reveal) details(true);
  if (focus) byId("toggle-details").focus();
  drawOverlay();
}

function details(open) {
  byId("details").hidden = !open;
  const handle = byId("toggle-details");
  handle.setAttribute("aria-expanded", String(open));
  handle.setAttribute("aria-label", open ? "Свернуть свиток" : "Развернуть свиток");
}

function showMenu(open) {
  byId("menu").hidden = !open;
  byId("open-menu").setAttribute("aria-expanded", String(open));
  if (open) byId("menu-nodes").querySelector("button").focus();
  else byId("open-menu").focus();
}

function replay(node) {
  if (node.id === "drafts") return;
  const target = node.id === "hermes" ? lookups.get("models") : node;
  const points = pathFor(target);
  const incoming = target.id === "telegram";
  route = {points: incoming ? points.reverse() : points, start: performance.now()};
  const status = byId("activity");
  status.textContent = "Сценарий · " + (incoming ? target.short + " → Hermes" : "Hermes → " + target.short);
  status.hidden = false;
  clearTimeout(activityTimer);
  activityTimer = setTimeout(() => { status.hidden = true; }, 4000);
  drawOverlay(route.start);
}

function zoom(factor, x = viewWidth / 2, y = centerY()) {
  const previous = camera.zoom;
  camera.zoom = Math.max(.58, Math.min(2.8, camera.zoom * factor));
  const next = camera.zoom / previous;
  camera.x += (x - viewWidth / 2) * (1 / next - 1) / scale;
  camera.y += (y - centerY()) * (1 / next - 1) / scale;
  render();
}

function pan(dx, dy) {
  camera.x = Math.min(650, Math.max(-650, camera.x + dx / scale));
  camera.y = Math.min(360, Math.max(-360, camera.y + dy / scale));
  render();
}

function resetCamera() {
  Object.assign(camera, {x: 0, y: 0, zoom: 1});
  render();
}

for (const node of nodes) {
  const mark = document.createElement("button");
  mark.id = "mark-" + node.id;
  mark.className = "map-mark";
  mark.style.setProperty("--dot", node.tone);
  mark.setAttribute("aria-label", node.name + " · " + node.status);
  const text = document.createElement("span");
  text.textContent = node.short;
  mark.append(text);
  mark.addEventListener("click", () => select(node, true));
  byId("marks").append(mark);
  const menuButton = document.createElement("button");
  menuButton.textContent = node.name + " · " + node.status;
  menuButton.addEventListener("click", () => {
    const [x, y] = project(node.col, node.row);
    camera.x = -x;
    camera.y = -y;
    render();
    showMenu(false);
    select(node, true, true);
  });
  byId("menu-nodes").append(menuButton);
}

map.addEventListener("wheel", (event) => {
  event.preventDefault();
  zoom(Math.exp(-event.deltaY * .0016), event.clientX, event.clientY);
}, {passive: false});

const pointers = new Map();
let dragDistance = 0;
map.addEventListener("pointerdown", (event) => {
  if (event.button > 0) return;
  if (pointers.size === 0) dragDistance = 0;
  else dragDistance = 100;
  pointers.set(event.pointerId, [event.clientX, event.clientY]);
  map.setPointerCapture(event.pointerId);
});
map.addEventListener("pointermove", (event) => {
  const previous = pointers.get(event.pointerId);
  if (!previous) return;
  const current = [event.clientX, event.clientY];
  const [dx, dy] = [current[0] - previous[0], current[1] - previous[1]];
  dragDistance += Math.hypot(dx, dy);
  pointers.set(event.pointerId, current);
  if (pointers.size === 1) { pan(dx, dy); return; }
  const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1];
  if (!other) return;
  const distance = Math.hypot(previous[0] - other[0], previous[1] - other[1]);
  if (distance > 4) zoom(Math.hypot(current[0] - other[0], current[1] - other[1]) / distance,
    (current[0] + other[0]) / 2, (current[1] + other[1]) / 2);
});
map.addEventListener("pointerup", (event) => {
  pointers.delete(event.pointerId);
  if (dragDistance > 7 || pointers.size) return;
  const candidates = nodes.map((node) => {
    const [x, y] = screen(...project(node.col, node.row, node.id === "hermes" ? 49 : 23));
    return [node, Math.hypot(event.clientX - x, (event.clientY - y) * .75)];
  }).sort((a, b) => a[1] - b[1]);
  if (candidates[0][1] < 36 * scale) select(candidates[0][0], true);
});
map.addEventListener("pointercancel", (event) => pointers.delete(event.pointerId));
map.addEventListener("keydown", (event) => {
  const delta = {ArrowLeft:[34,0], ArrowRight:[-34,0], ArrowUp:[0,28], ArrowDown:[0,-28]}[event.key];
  if (delta) pan(...delta);
  else if (event.key === "+" || event.key === "=") zoom(1.2);
  else if (event.key === "-") zoom(1 / 1.2);
  else return;
  event.preventDefault();
});

let scrollOrigin;
let scrollSwiped = false;
const scrollHandle = byId("toggle-details");
scrollHandle.addEventListener("pointerdown", (event) => {
  scrollOrigin = event.clientY;
  scrollSwiped = false;
  scrollHandle.setPointerCapture(event.pointerId);
});
scrollHandle.addEventListener("pointerup", (event) => {
  const offset = event.clientY - scrollOrigin;
  if (Math.abs(offset) > 23) {
    scrollSwiped = true;
    details(offset < 0);
  }
});
scrollHandle.addEventListener("click", () => {
  if (!scrollSwiped) details(byId("details").hidden);
  scrollSwiped = false;
});
byId("open-menu").addEventListener("click", () => showMenu(byId("menu").hidden));
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (!byId("menu").hidden) showMenu(false);
  else if (!byId("details").hidden) {
    details(false);
    scrollHandle.focus();
  }
});
byId("replay").addEventListener("click", () => replay(displayed));
byId("zoom-in").addEventListener("click", () => zoom(1.2));
byId("zoom-out").addEventListener("click", () => zoom(1 / 1.2));
byId("reset-camera").addEventListener("click", resetCamera);
byId("seed").value = seed;
byId("seed-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const nextSeed = byId("seed").valueAsNumber;
  if (!Number.isInteger(nextSeed) || nextSeed < 0 || nextSeed > 2147483647) return;
  seed = nextSeed;
  bakeScene();
  resetCamera();
  showMenu(false);
});

function capture() {
  const captureCanvas = document.createElement("canvas");
  const density = Math.min(1, 1100 / viewWidth, 720 / viewHeight);
  captureCanvas.width = Math.round(viewWidth * density);
  captureCanvas.height = Math.round(viewHeight * density);
  const ctx = captureCanvas.getContext("2d");
  ctx.scale(density, density);
  ctx.drawImage(ground, 0, 0, viewWidth, viewHeight);
  ctx.drawImage(markers, 0, 0, viewWidth, viewHeight);
  ctx.font = "11px system-ui";
  for (const node of nodes) {
    if (byId("mark-" + node.id).hidden) continue;
    const [x, y] = markerPosition(node);
    const width = ctx.measureText(node.short).width + 20;
    ctx.fillStyle = "#14100e";
    ctx.fillRect(x - width / 2, y - 9, width, 18);
    ctx.fillStyle = node.tone;
    ctx.fillRect(x - width / 2 + 5, y - 2, 4, 4);
    ctx.fillStyle = "#e8d4a9";
    ctx.fillText(node.short, x - width / 2 + 12, y + 4);
  }
  ctx.fillStyle = "#1c1510";
  ctx.fillRect(0, Math.max(viewHeight - 38, 0), viewWidth, 38);
  ctx.fillStyle = "#e8d4a9";
  ctx.font = "13px system-ui";
  ctx.fillText("INFERNUM · " + config.title + " · seed " + seed, 12, viewHeight - 15);
  return captureCanvas.toDataURL("image/png");
}

window.addEventListener("message", (event) => {
  if (window.parent === window || event.source !== window.parent) return;
  const data = event.data;
  if (!data || typeof data !== "object") return;
  if (data.type === "playground.capture" && typeof data.requestId === "string" && data.requestId.length <= 160) {
    event.source.postMessage({
      type: "playground.capture.result", requestId: data.requestId, dataURL: capture(),
    }, event.origin === "null" ? "*" : event.origin);
  } else if (data.type === "playground.select" && lookups.has(data.value)) {
    select(lookups.get(data.value), true);
  } else if (data.type === "playground.activity" && lookups.has(data.value)) {
    replay(lookups.get(data.value));
  }
});

window.addEventListener("resize", resize);
bakeScene();
resize();
select(nodes[0]);

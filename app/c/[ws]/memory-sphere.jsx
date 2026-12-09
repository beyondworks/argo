'use client';
// 기억 구(球) — 에이미 MemorySphere(src/renderer/src/components/MemorySphere.tsx)를 그대로 옮긴 판(유건 2026-12-08 「파티클로 3D 구현까지 해줘 에이미랑 똑같이」).
// 원문 머리말: Memory graph: the particle sphere from leankim.xyz (aidu-web WikiGraph), adapted to Aimee.
// 묶음(cluster)마다 빛나는 입자 무리, 허브끼리 뼈대, 허브에 올리거나 왼쪽 목록에 올리면 그 묶음이 제 색으로 빛난다.
// 라이트 테마는 어두운 입자 + 보통 합성(더하기 합성은 어두운 바탕에서만 된다). 바뀐 것: 타입 제거, 글꼴 = 앱 --font, 이름표 문구는 label 인자.
import { prefersReducedMotion } from '../../prefers.mjs';
import { useEffect, useMemo, useRef } from 'react';

export const MEMORY_HOVER = 'argo-memory-cluster';
export function lightCluster(index) { window.dispatchEvent(new CustomEvent(MEMORY_HOVER, { detail: index })); }
// Memory graph: the particle sphere from leankim.xyz (aidu-web WikiGraph), adapted to Aimee.
// Each memory cluster is a hub with a glowing patch of particles; hubs are joined by a backbone.
// Hovering a tree row or a hub lights that cluster in its color. Light theme draws dark particles
// with normal blending (additive blending only works on a dark background).


const normalize3 = (x, y, z, r = 1) => {
  const l = Math.hypot(x, y, z) || 1;
  return { x: (x / l) * r, y: (y / l) * r, z: (z / l) * r };
};
const cross = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const rand = (seed) => {
  const v = Math.sin(seed * 12.9898) * 43758.5453;
  return v - Math.floor(v);
};
const rgb = (hex) => {
  const v = Number.parseInt(hex.replace('#', ''), 16);
  return { r: (v >> 16) & 255, g: (v >> 8) & 255, b: v & 255 };
};

function buildGraph(clusters) {
  const nodes = [];
  const links = [];
  const hubs = [];
  const members = [];
  const golden = Math.PI * (3 - Math.sqrt(5));

  // 1) Field: glowing particles filling the sphere volume, not only its surface.
  const fieldCount = 420;
  for (let i = 0; i < fieldCount; i += 1) {
    const y = 1 - (i / (fieldCount - 1)) * 2;
    const ring = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = golden * i;
    const radius = 0.16 + Math.pow(rand(i + 3.1), 0.46) * 0.86 + 0.018 * Math.sin(i * 1.33);
    nodes.push({ x: Math.cos(theta) * ring * radius, y: y * radius, z: Math.sin(theta) * ring * radius, phase: i * 0.27, size: 0, cluster: -1, degree: 0 });
  }

  // 2) One dense patch per cluster, spread over the sphere by the golden angle.
  const hubCount = clusters.length;
  for (let h = 0; h < hubCount; h += 1) {
    const y = 1 - ((h + 0.5) / hubCount) * 2;
    const ring = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = golden * h + 0.45;
    const center = normalize3(Math.cos(theta) * ring, y, Math.sin(theta) * ring, 0.56 + rand(h + 8.2) * 0.24);
    const tA = normalize3(-center.z, 0.0001, center.x);
    const tBr = cross(center, tA);
    const tB = normalize3(tBr.x, tBr.y, tBr.z);
    const hubIndex = nodes.length;
    hubs.push(hubIndex);
    members[h] = [];
    nodes.push({ ...center, phase: h * 1.7, size: 0, cluster: h, hub: true, degree: 0 });

    const memCount = clusters[h].ids.length;
    const count = Math.min(96, 34 + memCount * 8);
    const stride = Math.max(1, Math.floor(count / Math.max(1, memCount)));
    const spread = 0.16 + Math.min(memCount, 8) * 0.012 + (h % 3) * 0.02;
    for (let i = 0; i < count; i += 1) {
      const angle = (i / count) * Math.PI * 2 + h * 0.55;
      const amp = Math.sqrt((i + 1) / count) * spread * (0.58 + rand(h * 90 + i) * 0.72) + 0.022 * Math.sin(i * 1.71);
      const p = normalize3(
        center.x + tA.x * Math.cos(angle) * amp + tB.x * Math.sin(angle) * amp,
        center.y + tA.y * Math.cos(angle) * amp + tB.y * Math.sin(angle) * amp,
        center.z + tA.z * Math.cos(angle) * amp + tB.z * Math.sin(angle) * amp,
        0.48 + 0.34 * rand(h * 31 + i * 1.7) + 0.06 * Math.sin(i * 0.83),
      );
      const idx = nodes.length;
      // Real memories are the first particles of the patch, spaced around it.
      const memory = memCount > 0 && i % stride === 0 && i / stride < memCount;
      nodes.push({ ...p, phase: i * 0.31 + h, size: 0, cluster: h, memory, degree: 0 });
      members[h].push(idx);
      links.push([hubIndex, idx]);
      if (i > 2 && i % 3 === 0) links.push([idx - 1, idx]);
      if (i > 5 && i % 5 === 0) links.push([idx - 5, idx]);
      if (i > 8 && i % 8 === 0) links.push([idx - 7, idx]);
      if (i > 14 && i % 11 === 0) links.push([idx - 13, idx]);
    }
  }

  // 3) Hub-to-hub backbone.
  const backbone = [];
  if (hubs.length > 1)
    for (let a = 0; a < hubs.length; a += 1)
      for (const step of a % 2 === 0 ? [1, 3] : [1]) {
        const b = (a + step) % hubs.length;
        if (b === a) continue;
        const e = [hubs[a], hubs[b]];
        links.push(e);
        backbone.push(e);
      }

  // 4) Size by degree (more links, bigger), memories a step larger.
  links.forEach(([a, b]) => {
    nodes[a].degree += 1;
    nodes[b].degree += 1;
  });
  for (const n of nodes) {
    if (n.hub) n.size = 2.2 + Math.min(n.degree, 150) * 0.02;
    else if (n.cluster === -1) n.size = 0.46 + rand(n.phase + 4.7) * 1.04;
    else n.size = 0.7 + Math.min(n.degree, 18) * 0.2 + rand(n.phase + 2.2) * 1.04 + (n.memory ? 1.1 : 0);
  }
  return { nodes, links, hubs, members, backbone };
}

/** `inset` is the width covered on the right (detail card); the sphere centers in what is left. */
export function MemorySphere({ clusters, selected = null, dark, inset = 0, onPick, palette, label = '' }) {
  const canvasRef = useRef(null);
  const hoverRef = useRef(null);
  const selectedRef = useRef(selected);
  const onPickRef = useRef(onPick);
  const insetRef = useRef(inset);
  insetRef.current = inset;
  selectedRef.current = selected;
  onPickRef.current = onPick;
  const sig = clusters.map((c) => `${c.key}:${c.ids.length}`).join('|');
    const graph = useMemo(() => buildGraph(clusters), [sig]);
  const meta = useMemo(() => clusters.map((c) => ({ name: c.name, color: rgb(c.color), count: c.ids.length })), [clusters]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const reduced = prefersReducedMotion();
    const ink = dark ? { r: 236, g: 239, b: 240 } : { r: 38, g: 38, b: 42 };
    const paint = palette?.length ? palette : null;
    const fieldInk = dark ? { r: 210, g: 215, b: 218 } : { r: 92, g: 92, b: 98 };
    const fade = dark ? 1 : 0.62;
    const blend = dark ? 'lighter' : 'source-over';
    const textInk = dark ? '236,239,240' : '24,24,26';
    // 제로 리뷰 PR 30 F2: the ring round a name is the map's own ground (the first painted backdrop above the canvas)
    // 제로 리뷰 PR 30 N2: read again when the theme or look changes while the map is open (Aimee's app.setTheme)
    let groundKey = '';
    let groundRgb = '';
    const ground = () => {
      const d = document.documentElement.dataset;
      const key = `${d.theme ?? ''}|${d.look ?? ''}|${dark}`;
      if (key === groundKey) return groundRgb;
      groundKey = key;
      groundRgb = dark ? '18,18,20' : '250,250,250';
      for (let el = canvas.parentElement; el; el = el.parentElement) {
        const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/.exec(getComputedStyle(el).backgroundColor);
        if (m && (m[4] === undefined || parseFloat(m[4]) > 0.5)) return (groundRgb = `${m[1]},${m[2]},${m[3]}`);
      }
      return groundRgb;
    };

    let width = 0;
    let height = 0;
    let raf = 0;
    let frame = 0;
    let last = 0;
    let progress = 0;
    let yaw = -0.18;
    let pitch = 0.08;
    let cx = 0;
    let cy = 0;
    let radius = 0;
    let shownCluster = null;
    const pts = graph.nodes.map((n) => ({ ...n, sx: 0, sy: 0, scale: 1, depth: 0 }));

    const resize = () => {
      const r = canvas.parentElement.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      width = r.width;
      height = r.height;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (reduced) draw(0, true);
    };

    const rgba = (c, a) => `rgba(${c.r},${c.g},${c.b},${a})`;

    function draw(ts = 0, force = false) {
      if (!force && !reduced && ts - last < 1000 / 30) {
        raf = requestAnimationFrame(draw);
        return;
      }
      last = ts;
      frame += 1;
      ctx.clearRect(0, 0, width, height);
      // Glide toward the free area when the detail card opens or closes.
      const free = Math.max(320, width - insetRef.current);
      const targetCx = free / 2;
      cx = cx === 0 || reduced ? targetCx : cx + (targetCx - cx) * 0.12;
      cy = height / 2;
      radius = Math.min(free * 0.36, height * 0.38, 340);
      const tick = reduced ? 0 : frame * 0.012;
      const active = hoverRef.current ?? selectedRef.current;
      if (active !== null) shownCluster = active;
      progress += ((active === null ? 0 : 1) - progress) * 0.08;
      if (reduced) progress = active === null ? 0 : 1;

      const field = ctx.createRadialGradient(cx, cy, radius * 0.12, cx, cy, radius * 1.22);
      field.addColorStop(0, rgba(ink, 0.13 * fade * (dark ? 1 : 0.5)));
      field.addColorStop(0.44, rgba(ink, 0.068 * fade * (dark ? 1 : 0.5)));
      field.addColorStop(1, rgba(ink, 0));
      ctx.fillStyle = field;
      ctx.beginPath();
      ctx.arc(cx, cy, radius * 1.22, 0, Math.PI * 2);
      ctx.fill();

      const targetYaw = -0.18 + tick * 0.18;
      const targetPitch = 0.08 + Math.sin(tick * 0.5) * 0.08;
      yaw += Math.atan2(Math.sin(targetYaw - yaw), Math.cos(targetYaw - yaw)) * (reduced ? 1 : 0.012);
      pitch += (targetPitch - pitch) * (reduced ? 1 : 0.012);
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const cosP = Math.cos(pitch);
      const sinP = Math.sin(pitch);
      for (let i = 0; i < graph.nodes.length; i += 1) {
        const n = graph.nodes[i];
        const breathe = reduced || n.cluster !== shownCluster || progress < 0.02 ? 0 : Math.sin(tick + n.phase) * 0.006 * progress;
        const x = n.x * (1 + breathe);
        const y = n.y * (1 + breathe);
        const z = n.z * (1 + breathe);
        const rx = x * cosY + z * sinY;
        const rz = -x * sinY + z * cosY;
        const ry = y * cosP - rz * sinP;
        const rz2 = y * sinP + rz * cosP;
        const p = pts[i];
        p.sx = cx + rx * radius;
        p.sy = cy + ry * radius;
        p.scale = 0.68 + Math.max(0, Math.min(1, (rz2 + 1) / 2)) * 0.72;
        p.depth = rz2;
      }

      ctx.save();
      ctx.globalCompositeOperation = blend;
      for (let h = 0; h < graph.hubs.length; h += 1) {
        const hub = pts[graph.hubs[h]];
        if (hub.depth < -0.75) continue;
        const d = Math.max(0, Math.min(1, (hub.depth + 1) / 2));
        const r = radius * (0.145 + (h % 5) * 0.022) * (0.86 + hub.scale * 0.18);
        const cloud = ctx.createRadialGradient(hub.sx, hub.sy, 0, hub.sx, hub.sy, r);
        cloud.addColorStop(0, rgba(ink, 0.27 * d * fade * (dark ? 1 : 0.45)));
        cloud.addColorStop(0.32, rgba(ink, 0.13 * d * fade * (dark ? 1 : 0.45)));
        cloud.addColorStop(0.66, rgba(ink, 0.038 * d * fade * (dark ? 1 : 0.45)));
        cloud.addColorStop(1, rgba(ink, 0));
        ctx.fillStyle = cloud;
        ctx.beginPath();
        ctx.arc(hub.sx, hub.sy, r, 0, Math.PI * 2);
        ctx.fill();
      }
      let pi = 0;
      for (const p of pts) {
        pi++;
        const d = Math.max(0.1, Math.min(1, (p.depth + 1.1) / 2.2));
        const pulse = reduced ? 0 : Math.sin(tick * 2.2 + p.phase) * 0.13;
        const on = shownCluster !== null && p.cluster === shownCluster;
        const dim = shownCluster !== null && p.cluster !== -1 && !on ? 1 - progress * 0.35 : 1;
        const a = p.cluster === -1 ? 0.24 + d * 0.58 : p.hub ? 0.24 + d * 0.34 : 0.24 + d * 0.42;
        // Aimee theme: coloured field particles at full strength so the colours read on paper.
        ctx.globalAlpha = paint && p.cluster === -1 ? Math.min(1, a * 1.15) * dim : a * fade * dim * (p.cluster === -1 && !dark ? 0.7 : 1);
        ctx.fillStyle = paint && p.cluster === -1 ? paint[pi % paint.length] : rgba(p.cluster === -1 ? fieldInk : ink, 1);
        ctx.beginPath();
        ctx.arc(p.sx, p.sy, Math.max(0.82, p.size * (0.86 + p.scale * 0.88 + pulse) * (p.cluster === -1 ? 1.34 : 1.28) * (dark ? 1 : 0.82)), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      ctx.restore();

      // Lit cluster: synapses and particles in the cluster color.
      if (shownCluster !== null && progress > 0.01 && meta[shownCluster]) {
        const c = meta[shownCluster].color;
        const col = (a) => rgba(c, a * (dark ? 1 : 0.9));
        const hubIdx = graph.hubs[shownCluster];
        const hub = pts[hubIdx];
        ctx.save();
        ctx.globalCompositeOperation = blend;
        const flare = Math.min(1, (0.48 + Math.max(0, Math.sin(tick * 10.8)) * 0.24 + Math.max(0, Math.sin(tick * 17.6 + 1.2)) * 0.18) * progress);
        const synapse = (from, to, strength, seed, w = 1) => {
          const dx = to.sx - from.sx;
          const dy = to.sy - from.sy;
          const len = Math.hypot(dx, dy) || 1;
          const nx = -dy / len;
          const ny = dx / len;
          const jitter = Math.sin(tick * 5.7 + seed * 1.91) * radius * 0.028;
          const bend = Math.cos(tick * 4.3 + seed * 2.37) * radius * 0.018;
          const qx = (from.sx + to.sx) / 2 + nx * (jitter + bend);
          const qy = (from.sy + to.sy) / 2 + ny * (jitter - bend);
          ctx.lineCap = 'round';
          for (const [a, lw] of [
            [0.08 * progress + 0.11 * flare, 5.2 + w * 1.55 + flare * 1.6],
            [0.22 * progress + 0.25 * flare, 2.2 + w + flare * 0.85],
            [Math.min(0.96, 0.62 * progress + 0.42 * flare), Math.max(0.7, (0.74 + flare * 0.36) * w)],
          ]) {
            ctx.strokeStyle = col(a * strength);
            ctx.lineWidth = lw * strength;
            ctx.beginPath();
            ctx.moveTo(from.sx, from.sy);
            ctx.quadraticCurveTo(qx, qy, to.sx, to.sy);
            ctx.stroke();
          }
        };
        const glow = ctx.createRadialGradient(hub.sx, hub.sy, radius * 0.02, hub.sx, hub.sy, radius * 0.5);
        glow.addColorStop(0, col(Math.min(0.42, 0.18 * progress + 0.2 * flare)));
        glow.addColorStop(0.5, col(0.08 * progress));
        glow.addColorStop(1, col(0));
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(hub.sx, hub.sy, radius * 0.5, 0, Math.PI * 2);
        ctx.fill();

        const wave = (tick * 1.25) % 1;
        ctx.strokeStyle = col(progress * (1 - wave) * 0.22);
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(hub.sx, hub.sy, radius * (0.06 + wave * 0.3), 0, Math.PI * 2);
        ctx.stroke();

        // Thin links inside the cluster.
        ctx.strokeStyle = col(1);
        ctx.lineWidth = 0.7;
        ctx.globalAlpha = progress * (0.22 + flare * 0.12);
        ctx.beginPath();
        const inCluster = new Set(graph.members[shownCluster]);
        inCluster.add(hubIdx);
        for (const [a, b] of graph.links) {
          if (!inCluster.has(a) || !inCluster.has(b)) continue;
          ctx.moveTo(pts[a].sx, pts[a].sy);
          ctx.lineTo(pts[b].sx, pts[b].sy);
        }
        ctx.stroke();
        ctx.globalAlpha = 1;

        graph.backbone.forEach(([a, b], i) => {
          if (a !== hubIdx && b !== hubIdx) return;
          const from = pts[a];
          const to = pts[b];
          if (from.depth < -0.82 || to.depth < -0.82) return;
          synapse(from, to, Math.max(0, Math.min(1, (from.depth + to.depth + 1.8) / 2.5)) * 0.6, i, 0.9);
        });
        graph.members[shownCluster].forEach((idx, i) => {
          const p = pts[idx];
          if (p.depth < -0.76) return;
          if (p.memory) synapse(hub, p, Math.max(0, Math.min(1, (p.depth + hub.depth + 1.8) / 2.5)) * 0.4, shownCluster * 37 + i, 0.58);
          const pulse = 0.6 + Math.sin(tick * 2.7 + i * 0.42) * 0.13;
          ctx.globalAlpha = (0.18 + progress * (p.memory ? 0.7 : 0.38)) * pulse;
          ctx.fillStyle = col(1);
          ctx.beginPath();
          ctx.arc(p.sx, p.sy, (p.size + (p.memory ? 0.8 : 0.2)) * (0.62 + p.scale * 0.42), 0, Math.PI * 2);
          ctx.fill();
        });
        ctx.globalAlpha = (0.3 + progress * 0.5) * (0.72 + Math.sin(tick * 3.4) * 0.16);
        ctx.fillStyle = col(1);
        ctx.beginPath();
        ctx.arc(hub.sx, hub.sy, (hub.size + 1.6) * (0.86 + hub.scale * 0.42), 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.restore();
      }

      // Cluster names next to front-facing hubs.
      ctx.save();
      ctx.font = `500 12px ${getComputedStyle(document.documentElement).getPropertyValue('--font').trim() || '-apple-system, sans-serif'}`;
      ctx.textBaseline = 'middle';
      for (let h = 0; h < graph.hubs.length; h += 1) {
        const hub = pts[graph.hubs[h]];
        const on = h === shownCluster && progress > 0.05;
        // 제로 리뷰 PR 30 F2: a name is drawn readable or not at all — the hubs turned to the back (and fading out) have none;
        // the ones facing front are at 0.88, the hovered one at 0.95
        if (!on && hub.depth < 0.25) continue;
        const a = on ? 0.95 : 0.88;
        const label = `${meta[h].name}  ${meta[h].count}`;
        // N19 (나인 11-07: grey names over the white dots were mostly unreadable): a ring of the map's own ground goes round
        // the letters first, so a name reads over any dots under it
        ctx.lineJoin = 'round';
        ctx.lineWidth = 4;
        ctx.strokeStyle = `rgba(${ground()},0.92)`;
        ctx.strokeText(label, hub.sx + 10, hub.sy - 10);
        ctx.fillStyle = on ? rgba(meta[h].color, dark ? 1 : 1) : `rgba(${textInk},${a})`;
        if (on && !dark) ctx.fillStyle = `rgba(${textInk},0.95)`;
        ctx.fillText(label, hub.sx + 10, hub.sy - 10);
      }
      ctx.restore();

      if (!reduced) raf = requestAnimationFrame(draw);
    }

    const nearestHub = (e) => {
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      let best = null;
      let bestD = 34 * 34;
      graph.hubs.forEach((idx, h) => {
        const p = pts[idx];
        if (p.depth < -0.2) return;
        const d = (p.sx - x) ** 2 + (p.sy - y) ** 2;
        if (d < bestD) (bestD = d), (best = h);
      });
      return best;
    };
    const onMove = (e) => {
      const h = nearestHub(e);
      canvas.style.cursor = h === null ? 'default' : 'pointer';
      if (h !== null || hoverRef.current !== null) hoverRef.current = h;
      if (reduced) draw(0, true);
    };
    const onLeave = () => {
      hoverRef.current = null;
      canvas.style.cursor = 'default';
      if (reduced) draw(0, true);
    };
    const onClick = (e) => onPickRef.current(nearestHub(e));
    const onTree = (e) => {
      hoverRef.current = e.detail;
      if (reduced) draw(0, true);
    };

    const ro = new ResizeObserver(resize);
    ro.observe(canvas.parentElement);
    resize();
    draw(0, true);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('click', onClick);
    window.addEventListener(MEMORY_HOVER, onTree);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('click', onClick);
      window.removeEventListener(MEMORY_HOVER, onTree);
    };
  }, [graph, meta, dark, palette]);

  return <canvas ref={canvasRef} className="mem-canvas" aria-label={label} role="img" />;
}

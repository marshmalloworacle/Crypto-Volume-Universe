// The 3D bubble universe: one instanced mesh for all bubbles, one for surge halos, a 2D canvas for labels.
import * as THREE from './vendor/three.module.js';

const MAX = 3000;
const GREEN = new THREE.Color('#27e37f'), RED = new THREE.Color('#e5545f'), GREY = new THREE.Color('#6c7685'), NEW = new THREE.Color('#5b8cff');

const bubbleMaterial = () => new THREE.ShaderMaterial({
  vertexShader: `attribute vec3 aColor; attribute vec2 aFx; varying vec3 vN, vV, vC; varying vec2 vFx;
    void main(){ vC=aColor; vFx=aFx; vec4 mv=modelViewMatrix*instanceMatrix*vec4(position,1.0);
      vN=normalize(normalMatrix*mat3(instanceMatrix)*normal); vV=-mv.xyz; gl_Position=projectionMatrix*mv; }`,
  fragmentShader: `varying vec3 vN, vV, vC; varying vec2 vFx;
    void main(){ vec3 n=normalize(vN), v=normalize(vV); float rim=pow(1.0-abs(dot(n,v)),2.2);
      float spec=pow(max(dot(reflect(-normalize(vec3(0.4,0.7,0.8)),n),v),0.0),24.0);
      float lit=0.65+0.35*max(dot(n,normalize(vec3(0.4,0.7,0.8))),0.0);
      vec3 c=vC*(0.30+0.42*vFx.x)*lit + vC*rim*(1.0+vFx.y) + vec3(spec*0.3);
      gl_FragColor=vec4(c,1.0); }`
});
const haloMaterial = () => new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  vertexShader: `attribute vec3 aColor; attribute float aA; varying vec3 vC; varying vec2 vU; varying float vA;
    void main(){ vC=aColor; vA=aA; vU=uv*2.0-1.0; vec4 c=modelViewMatrix*instanceMatrix*vec4(0.0,0.0,0.0,1.0);
      c.xy+=position.xy*length(instanceMatrix[0].xyz); gl_Position=projectionMatrix*c; }`,
  fragmentShader: `varying vec3 vC; varying vec2 vU; varying float vA;
    void main(){ float d=length(vU); float a=smoothstep(1.0,0.55,d)*smoothstep(0.35,0.6,d); gl_FragColor=vec4(vC,a*vA); }`
});

export class Universe {
  constructor(canvas, labels, { onPick, onHover }) {
    this.canvas = canvas; this.labels = labels; this.onPick = onPick; this.onHover = onHover;
    this.nodes = new Map(); this.order = [];
    this.view = { scale: 'sqrt', speed: 1, quality: 'medium', glow: true };
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.scene = new THREE.Scene(); this.scene.background = new THREE.Color('#07090c');
    this.camera = new THREE.PerspectiveCamera(48, 1, 0.5, 4000);
    this.cam = { theta: 0, phi: Math.PI / 2, dist: 120, target: new THREE.Vector3(), t: 0, p: Math.PI / 2, d: 120, tg: new THREE.Vector3() };
    this.buildMeshes(5);
    const stars = new Float32Array(1500 * 3);
    for (let i = 0; i < stars.length; i += 3) { const v = new THREE.Vector3().randomDirection().multiplyScalar(500 + Math.random() * 700); stars.set([v.x, v.y, v.z], i); }
    const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.BufferAttribute(stars, 3));
    this.scene.add(new THREE.Points(sg, new THREE.PointsMaterial({ color: '#3b4a66', size: 1.6, sizeAttenuation: false })));
    this.ray = new THREE.Raycaster(); this.dummy = new THREE.Object3D(); this.clock = 0; this.last = performance.now(); this.visible = true;
    this.controls();
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    requestAnimationFrame((t) => this.frame(t));
  }
  buildMeshes(detail) {
    for (const m of [this.mesh, this.halo]) if (m) { this.scene.remove(m); m.geometry.dispose(); m.material.dispose(); }
    const g = new THREE.IcosahedronGeometry(1, detail);
    // smooth normals: on a unit sphere the normal is the position
    g.setAttribute('normal', g.getAttribute('position').clone());
    this.color = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
    this.fx = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 2), 2);
    g.setAttribute('aColor', this.color); g.setAttribute('aFx', this.fx);
    this.mesh = new THREE.InstancedMesh(g, bubbleMaterial(), MAX); this.mesh.count = 0; this.mesh.frustumCulled = false;
    const q = new THREE.PlaneGeometry(2, 2);
    this.hColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
    this.hA = new THREE.InstancedBufferAttribute(new Float32Array(MAX), 1);
    q.setAttribute('aColor', this.hColor); q.setAttribute('aA', this.hA);
    this.halo = new THREE.InstancedMesh(q, haloMaterial(), MAX); this.halo.count = 0; this.halo.frustumCulled = false;
    this.scene.add(this.mesh, this.halo);
  }
  setView(v) {
    const changed = v.quality !== this.view.quality;
    this.view = { ...this.view, ...v };
    if (changed) { this.buildMeshes({ low: 2, medium: 5, high: 9 }[this.view.quality]); this.resize(); }
  }
  resize() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h) return;
    const dpr = this.view.quality === 'low' ? 1 : Math.min(window.devicePixelRatio, this.view.quality === 'high' ? 2 : 1.5);
    this.renderer.setPixelRatio(dpr); this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    this.labels.width = w * dpr; this.labels.height = h * dpr; this.dpr = dpr; this.w = w; this.h = h;
  }

  // rows: snapshot rows; values drive size, colour, brightness and pulse
  update(rows, format) {
    const top = Math.max(1, ...rows.map((r) => r.vol || 0));
    const radius = (v) => {
      if (!(v > 0)) return 0.35;
      if (this.view.scale === 'log') return 0.9 + 8 * Math.pow(Math.max(0, Math.log10(v) - 2) / Math.max(1, Math.log10(top) - 2), 2.2);
      return 0.9 + 10 * Math.sqrt(v / top);
    };
    const keep = new Set();
    rows.slice(0, MAX).forEach((r, rank) => {
      keep.add(r.k);
      let n = this.nodes.get(r.k);
      if (!n) {
        // golden-angle spiral by rank: busiest coins start in the middle
        const a = rank * 2.39996, d = 2.2 * Math.sqrt(rank);
        const born = this.first === false;
        n = { x: Math.cos(a) * d * 1.5, y: Math.sin(a) * d, z: (Math.random() - 0.5) * 24, r: 0.1, seed: Math.random() * 100, born: born && r.isNew ? 1 : 0 };
        if (n.born) { n.x *= 4; n.y *= 4; }
        this.nodes.set(r.k, n);
      }
      n.grow = n.target ? radius(r.vol) - n.target : 0;
      n.target = radius(r.vol); n.row = r; n.label = format(r);
      const p = r.buyPct;
      const base = p == null ? GREY : p >= 52 ? GREEN : p <= 48 ? RED : GREY;
      n.color = n.color || new THREE.Color();
      n.color.copy(GREY).lerp(base, p == null ? 0 : Math.min(1, 0.35 + Math.abs(p - 50) / 12));
      if (r.isNew) n.color.lerp(NEW, 0.5);
      n.bright = r.vol == null ? 0 : Math.min(1.4, 0.35 + (r.rel != null ? r.rel / 3 : 0.2));
      n.dim = r.vol == null ? 0.35 : 1;
    });
    for (const k of this.nodes.keys()) if (!keep.has(k)) this.nodes.delete(k);
    this.order = [...this.nodes.values()];
    if (rows.length) this.first = false;
  }

  physics(dt) {
    for (const n of this.order) if (n.r > 2.5) n.z *= 0.94;   // keep the large bubbles on one plane so they do not hide each other
    const list = this.order, cell = 7, grid = new Map(), big = [], small = [];
    for (const n of list) (n.r > cell / 2 ? big : small).push(n);
    const push = (a, b) => {
      let dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
      const min = a.r + b.r + 0.35, d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= min * min) return;
      const d = Math.sqrt(d2) || 0.01, f = ((min - d) / d) * 0.5, wa = (b.r * b.r) / (a.r * a.r + b.r * b.r);
      dx *= f; dy *= f; dz *= f;
      a.x -= dx * wa; a.y -= dy * wa; a.z -= dz * wa; b.x += dx * (1 - wa); b.y += dy * (1 - wa); b.z += dz * (1 - wa);
    };
    for (const n of small) {
      const cx = Math.floor(n.x / cell), cy = Math.floor(n.y / cell), cz = Math.floor(n.z / cell);
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
        const c = grid.get((cx + i) * 73856093 ^ (cy + j) * 19349663 ^ (cz + k) * 83492791);
        if (c) for (const o of c) push(o, n);
      }
      const key = cx * 73856093 ^ cy * 19349663 ^ cz * 83492791;
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(n);
    }
    for (let i = 0; i < big.length; i++) { for (let j = i + 1; j < big.length; j++) push(big[i], big[j]); for (const n of small) push(big[i], n); }
    const pull = 1 - Math.pow(0.9, dt * 6);
    for (const n of list) { n.x -= n.x * pull * 0.35; n.y -= n.y * pull * 0.55; n.z -= n.z * pull * 0.6; }
  }

  frame(now) {
    requestAnimationFrame((t) => this.frame(t));
    const dt = Math.min(0.05, (now - this.last) / 1000);
    if (!this.visible || document.hidden) { this.last = now; return; }
    if (this.view.quality === 'low' && now - this.last < 32) return;
    this.last = now;
    const speed = this.view.speed;
    this.clock += dt * speed;
    this.physics(dt);
    const c = this.cam, k = 1 - Math.pow(0.0005, dt);
    c.theta += (c.t - c.theta) * k; c.phi += (c.p - c.phi) * k; c.dist += (c.d - c.dist) * k; c.target.lerp(c.tg, k);
    const sway = Math.sin(this.clock * 0.07) * 0.12;
    this.camera.position.set(Math.sin(c.phi) * Math.sin(c.theta + sway), Math.cos(c.phi), Math.sin(c.phi) * Math.cos(c.theta + sway)).multiplyScalar(c.dist).add(c.target);
    this.camera.lookAt(c.target);
    let i = 0, h = 0;
    for (const n of this.order) {
      n.r += (n.target - n.r) * Math.min(1, dt * 3);
      const level = n.row.surge ? n.row.surge.level : 0;
      const pulse = level >= 2 && speed > 0 ? 1 + 0.07 * level * Math.max(0, Math.sin(this.clock * 4 + n.seed)) ** 3 : 1;
      const wob = this.view.quality === 'low' ? 0 : 0.35;
      n.px = n.x + Math.sin(this.clock * 0.5 + n.seed) * wob; n.py = n.y + Math.cos(this.clock * 0.4 + n.seed * 2) * wob; n.pz = n.z;
      this.dummy.position.set(n.px, n.py, n.pz); this.dummy.scale.setScalar(n.r * pulse); this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);
      this.color.setXYZ(i, n.color.r * n.dim, n.color.g * n.dim, n.color.b * n.dim);
      this.fx.setXY(i, n.bright, level >= 3 ? 0.8 : 0.15);
      i++;
      if (this.view.glow && (level >= 2 || n.row.isNew)) {
        this.dummy.scale.setScalar(n.r * (1.7 + 0.2 * Math.sin(this.clock * 3 + n.seed))); this.dummy.updateMatrix();
        this.halo.setMatrixAt(h, this.dummy.matrix);
        const col = n.row.isNew ? NEW : n.color;
        this.hColor.setXYZ(h, col.r, col.g, col.b); this.hA.setX(h, n.row.isNew ? 0.7 : 0.2 + level * 0.15); h++;
      }
    }
    this.mesh.count = i; this.halo.count = h;
    for (const a of [this.mesh.instanceMatrix, this.color, this.fx, this.halo.instanceMatrix, this.hColor, this.hA]) a.needsUpdate = true;
    this.renderer.render(this.scene, this.camera);
    this.drawLabels();
  }

  drawLabels() {
    const g = this.labels.getContext('2d');
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); g.clearRect(0, 0, this.w, this.h);
    const v = new THREE.Vector3(), f = this.h / (2 * Math.tan((this.camera.fov * Math.PI) / 360));
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.shadowColor = '#000'; g.shadowBlur = 4; g.fillStyle = '#fff';
    const used = [];
    // biggest first; a label that would collide with one already drawn is skipped
    for (const n of [...this.order].sort((a, b) => b.r - a.r)) {
      v.set(n.px, n.py, n.pz).applyMatrix4(this.camera.matrixWorldInverse);
      if (v.z > -1) continue;
      const pr = (n.r * f) / -v.z;
      if (pr < 13) continue;
      v.applyMatrix4(this.camera.projectionMatrix);
      const x = ((v.x + 1) / 2) * this.w, y = ((1 - v.y) / 2) * this.h;
      const size = Math.min(Math.min(22, Math.max(9, pr * 0.42)), (pr * 1.7) / Math.max(2, n.row.s.length * 0.62));
      g.font = `600 ${size}px "Segoe UI",sans-serif`;
      const half = g.measureText(n.row.s).width / 2 + 2, tall = pr > 22 ? size + 8 : size / 2 + 2;
      if (used.some((o) => Math.abs(o[0] - x) < o[2] + half && Math.abs(o[1] - y) < o[3] + tall)) continue;
      used.push([x, y, half, tall]);
      g.fillText(n.row.s, x, pr > 22 ? y - pr * 0.14 : y);
      if (pr > 22) { g.font = `${Math.min(13, pr * 0.26)}px "Segoe UI",sans-serif`; g.fillText(n.label, x, y + pr * 0.3); }
    }
  }

  pick(x, y) {
    this.ray.setFromCamera({ x: (x / this.w) * 2 - 1, y: 1 - (y / this.h) * 2 }, this.camera);
    this.mesh.boundingSphere = null;
    const hit = this.ray.intersectObject(this.mesh)[0];
    return hit && this.order[hit.instanceId] ? this.order[hit.instanceId].row : null;
  }
  focusOn(key) {
    const n = this.nodes.get(key);
    if (!n) return;
    this.cam.d = Math.max(45, n.r * 15); this.cam.t = 0; this.cam.p = Math.PI / 2;
    this.cam.tg.set(n.x + this.cam.d * 0.2, n.y, n.z);   // keeps the bubble clear of the side panel
  }
  reset() { Object.assign(this.cam, { t: 0, p: Math.PI / 2, d: 120 }); this.cam.tg.set(0, 0, 0); }
  zoom(f) { this.cam.d = Math.min(600, Math.max(12, this.cam.d * f)); }

  controls() {
    let down = null;
    const el = this.canvas, pos = (e) => { const r = el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('pointerdown', (e) => { el.setPointerCapture(e.pointerId); down = { x: e.clientX, y: e.clientY, moved: 0, pan: e.button !== 0 || e.shiftKey }; });
    el.addEventListener('pointermove', (e) => {
      if (!down) { const [x, y] = pos(e); this.onHover(this.pick(x, y), x, y); return; }
      const dx = e.clientX - down.x, dy = e.clientY - down.y;
      down.x = e.clientX; down.y = e.clientY; down.moved += Math.abs(dx) + Math.abs(dy);
      if (down.pan) {
        const s = this.cam.d / this.h;
        this.cam.tg.addScaledVector(new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 0), -dx * s).addScaledVector(new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 1), dy * s);
      } else { this.cam.t -= dx * 0.005; this.cam.p = Math.min(Math.PI - 0.15, Math.max(0.15, this.cam.p - dy * 0.005)); }
      this.onHover(null);
    });
    el.addEventListener('pointerup', (e) => { if (down && down.moved < 5 && e.button === 0) { const [x, y] = pos(e), r = this.pick(x, y); if (r) this.onPick(r.k); } down = null; });
    el.addEventListener('pointerleave', () => this.onHover(null));
    el.addEventListener('wheel', (e) => { e.preventDefault(); this.zoom(Math.exp(e.deltaY * 0.0011)); }, { passive: false });
  }
}

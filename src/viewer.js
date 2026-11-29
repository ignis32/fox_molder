// three.js preview: Z-up scene with orbit controls, a parting plane and a section cut.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export class Viewer {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.localClippingEnabled = true;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x1d2126);
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.5, 20000);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(150, -200, 150);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.8);
    sun.position.set(1, -1.5, 2);
    this.camera.add(sun);
    this.scene.add(this.camera);

    this.grid = new THREE.GridHelper(400, 40, 0x56606b, 0x2e343b);
    this.grid.rotation.x = Math.PI / 2;
    this.scene.add(this.grid);

    this.clip = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this.cut = false;
    this.opacity = 1;
    this.modelGroup = new THREE.Group();
    this.partGroup = new THREE.Group();
    this.scene.add(this.modelGroup, this.partGroup);
    this.partMeshes = [];

    const planeMat = new THREE.MeshBasicMaterial({
      color: 0xffd34d, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false,
    });
    this.plane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), planeMat);
    this.plane.visible = false;
    this.scene.add(this.plane);

    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    const loop = () => {
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
      requestAnimationFrame(loop);
    };
    loop();
  }

  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  geometry({ positions, indices }) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    g.setIndex(new THREE.BufferAttribute(indices, 1));
    // Flat shading reads mold edges better than smoothed normals.
    const flat = g.toNonIndexed();
    flat.computeVertexNormals();
    g.dispose();
    return flat;
  }

  material(color, opacity = 1) {
    return new THREE.MeshStandardMaterial({
      color, roughness: 0.65, metalness: 0.05, side: THREE.DoubleSide, flatShading: true,
      transparent: opacity < 1, opacity, clippingPlanes: this.cut ? [this.clip] : [],
    });
  }

  clear(group) {
    for (const c of [...group.children]) {
      c.geometry.dispose();
      c.material.dispose();
      group.remove(c);
    }
  }

  setModel(mesh) {
    this.clear(this.modelGroup);
    if (!mesh) return;
    this.modelGroup.add(new THREE.Mesh(this.geometry(mesh), this.material(0xb8bec6)));
  }

  setParts(parts) {
    this.clear(this.partGroup);
    this.partMeshes = parts.map((p) => {
      const m = new THREE.Mesh(this.geometry(p), this.material(p.color, this.opacity));
      this.partGroup.add(m);
      return m;
    });
  }

  showModel(v) { this.modelGroup.visible = v; }
  showParts(v) { this.partGroup.visible = v; }
  setPartVisible(i, v) { if (this.partMeshes[i]) this.partMeshes[i].visible = v; }

  setOpacity(o) {
    this.opacity = o;
    for (const m of this.partMeshes) {
      m.material.opacity = o;
      m.material.transparent = o < 1;
      m.material.depthWrite = o >= 0.99;
      m.material.needsUpdate = true;
    }
  }

  setCut(on) {
    this.cut = on;
    const all = [...this.modelGroup.children, ...this.partGroup.children];
    for (const m of all) {
      m.material.clippingPlanes = on ? [this.clip] : [];
      m.material.needsUpdate = true;
    }
  }

  setPlane(z, size) {
    if (z == null) { this.plane.visible = false; return; }
    this.plane.visible = true;
    this.plane.position.set(0, 0, z);
    this.plane.scale.set(size[0] * 1.6 + 20, size[1] * 1.6 + 20, 1);
  }

  frame(target = this.partGroup.children.length ? this.partGroup : this.modelGroup) {
    const box = new THREE.Box3().setFromObject(target);
    if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3());
    const r = box.getSize(new THREE.Vector3()).length() / 2;
    const dist = r / Math.sin((this.camera.fov * Math.PI) / 360);
    const dir = new THREE.Vector3(0.6, -1, 0.75).normalize();
    this.controls.target.copy(c);
    this.camera.position.copy(c).addScaledVector(dir, dist * 1.05);
    this.camera.near = dist / 100;
    this.camera.far = dist * 20;
    this.camera.updateProjectionMatrix();
    const s = Math.max(100, Math.ceil((r * 4) / 50) * 50);
    this.grid.scale.setScalar(s / 400);
  }
}

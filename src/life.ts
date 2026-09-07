import * as THREE from 'three';

const vec = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
// Quiet, decorative life. Animation time is independent of the energy clock.
export class GardenLife {
  readonly root = new THREE.Group();
  private bird = new THREE.Group();
  private wings: THREE.Mesh[] = [];
  private cat = new THREE.Group();
  private legs: THREE.Mesh[] = [];
  private tail: THREE.Group = new THREE.Group();
  private outbound = new THREE.CatmullRomCurve3([vec(-6.65, 3.75, 5.1), vec(-3.9, 7, 2), vec(-4.5, 6, -3), vec(-7, 3.5, -6.6)]);
  private inbound = new THREE.CatmullRomCurve3([vec(-7, 3.5, -6.6), vec(-9, 6, -2), vec(-8, 5, 2), vec(-6.65, 3.75, 5.1)]);
  constructor() {
    const mat = (color: number) => new THREE.MeshStandardMaterial({ color, roughness: 0.85 });
    const navy = mat(0x3d535e), breast = mat(0xc5b77a), black = mat(0x182524), fur = mat(0x7d7b6f), white = mat(0xd9d7c5);
    const oval = (parent: THREE.Group, material: THREE.Material, radius: number, scale: number[], pos: number[]) => {
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 14, 10), material);
      mesh.scale.set(scale[0], scale[1], scale[2]); mesh.position.set(pos[0], pos[1], pos[2]); mesh.castShadow = true; parent.add(mesh); return mesh;
    };
    oval(this.bird, navy, 0.17, [0.72, 0.82, 1.25], [0, 0.07, 0]);
    oval(this.bird, breast, 0.135, [0.74, 0.85, 0.92], [0, 0.02, 0.07]);
    oval(this.bird, navy, 0.1, [1, 1, 1], [0, 0.2, 0.16]);
    const beak = new THREE.Mesh(new THREE.ConeGeometry(0.035, 0.12, 8), black); beak.rotation.x = Math.PI / 2; beak.position.set(0, 0.2, 0.29); this.bird.add(beak);
    for (const side of [-1, 1]) {
      oval(this.bird, black, 0.014, [1, 1, 1], [side * 0.081, 0.23, 0.195]);
      this.wings.push(oval(this.bird, navy, 0.2, [1.75, 0.12, 0.72], [side * 0.21, 0.13, -0.035]));
      const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.12, 5), black); foot.position.set(side * 0.045, -0.11, 0.03); this.bird.add(foot);
    }
    oval(this.bird, navy, 0.16, [0.38, 0.15, 1.6], [0, 0.03, -0.24]);
    this.root.add(this.bird);
    oval(this.cat, fur, 0.29, [0.63, 0.7, 1.35], [0, 0.34, 0]);
    oval(this.cat, white, 0.19, [0.65, 0.8, 0.7], [0, 0.29, 0.28]);
    oval(this.cat, fur, 0.18, [0.91, 1, 0.85], [0, 0.58, 0.32]);
    oval(this.cat, white, 0.085, [1.1, 0.65, 0.65], [0, 0.54, 0.465]);
    for (const side of [-1, 1]) {
      const ear = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.18, 6), fur); ear.position.set(side * 0.105, 0.76, 0.32); ear.rotation.z = side * -0.13; this.cat.add(ear);
      oval(this.cat, black, 0.026, [1, 0.72, 0.4], [side * 0.083, 0.61, 0.466]);
      for (const z of [-0.22, 0.25]) { const leg = oval(this.cat, fur, 0.08, [0.7, 1.9, 0.8], [side * 0.13, 0.16, z]); this.legs.push(leg); }
    }
    const tailCurve = new THREE.CatmullRomCurve3([vec(0, 0.33, -0.26), vec(0, 0.55, -0.55), vec(0.03, 0.9, -0.55), vec(0.12, 1.02, -0.47)]);
    this.tail.add(new THREE.Mesh(new THREE.TubeGeometry(tailCurve, 20, 0.04, 8, false), fur)); this.cat.add(this.tail);
    this.root.add(this.cat);
  }
  update(elapsed: number, rain: boolean, reducedMotion: boolean) {
    const time = reducedMotion ? 0 : elapsed;
    const phase = time % 54;
    const flying = !rain && ((phase >= 14 && phase < 25) || phase >= 40);
    if (flying) {
      const curve = phase < 25 ? this.outbound : this.inbound;
      const t = phase < 25 ? (phase - 14) / 11 : (phase - 40) / 14;
      this.bird.position.copy(curve.getPointAt(t));
      const tangent = curve.getTangentAt(t);
      this.bird.rotation.y = Math.atan2(tangent.x, tangent.z);
      this.bird.rotation.x = -tangent.y * 0.5;
    } else {
      this.bird.position.copy(phase >= 25 && phase < 40 && !rain ? this.outbound.getPoint(1) : this.outbound.getPoint(0));
      this.bird.rotation.set(0, Math.sin(time * 0.5) * 0.2 + 1.2, 0);
    }
    this.wings.forEach((wing, i) => { wing.rotation.z = (i ? -1 : 1) * (flying ? Math.sin(time * 22) * 0.7 : -1.1); });
    const walk = time % 75, walking = !reducedMotion && walk > 9 && walk < 43;
    const x = walking ? -7.5 + (walk - 9) / 34 * 15 : walk >= 43 ? 7.5 : -7.5;
    this.cat.position.set(rain ? 7.4 : x, 0.14 + (walking && !rain ? Math.sin(time * 12) * 0.016 : 0), rain ? 3.6 : 9.12);
    this.cat.rotation.y = walking ? Math.PI / 2 : 0.3;
    this.legs.forEach((leg, i) => { leg.rotation.x = walking && !rain ? Math.sin(time * 12 + (i === 0 || i === 3 ? 0 : Math.PI)) * 0.36 : 0; });
    this.tail.rotation.z = Math.sin(time * 1.5) * 0.08;
  }
}

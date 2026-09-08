import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, kw, type Appliance, type Asset, type SimulationView } from './model';
import { GardenLife } from './life';
import { electricalFlow, amps, type ElectricalBranch } from './electrical';

type Material = THREE.MeshStandardMaterial;
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const SUN_DISTANCE = 1000;
const SUN_RADIUS = SUN_DISTANCE * Math.tan(THREE.MathUtils.degToRad(0.53 / 2));
const palette = { solar: 0xf6c96d, battery: 0x8dc7ff, inverter: 0x6fe0bb, ev: 0xba9aef, grid: 0xd5fa66, home: 0xf1f0d5 };
const applianceColors = { heatpump: 0xffb279, ac: 0x8ee4e5, kitchen: 0xf6d480, sauna: 0xf49e8e, other: 0xd9dbb9 };
const applianceNames = { heatpump: 'Värmepump', ac: 'AC', kitchen: 'Kök', sauna: 'Bastu', other: 'Hushåll' };
const appliancePoints = { heatpump: V(-4, 0.65, -4.8), ac: V(-4, 1.3, -0.9), kitchen: V(-3, 0.65, 2.7), sauna: V(0.6, 0.65, -4), other: V(0.1, 0.65, 0.1) };
type FlowKey = ElectricalBranch;
export class HomeScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(34, 1, 0.1, 150);
  private sky = new THREE.Scene();
  private skyCamera = new THREE.PerspectiveCamera(34, 1, 0.1, SUN_DISTANCE * 2);
  private controls: OrbitControls;
  private staticRoot = new THREE.Group();
  private houseRoot = new THREE.Group();
  private solarRoot = new THREE.Group();
  private interior = new THREE.Group();
  private life = new GardenLife();
  private indoorLabels: { node: HTMLButtonElement; anchor: THREE.Vector3; appliance: Appliance }[] = [];
  private labels: { node: HTMLButtonElement; anchor: THREE.Vector3; asset: Asset }[] = [];
  private leaderLayer = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  private labelLeaders = new Map<HTMLButtonElement, SVGPathElement>();
  private flows: { curve: THREE.CatmullRomCurve3; tube: THREE.Mesh; beads: THREE.InstancedMesh; key: FlowKey; reverse: number; color: number }[] = [];
  private energyView = false;
  private energyHub!: THREE.Mesh;
  private solarCells!: Material;
  private panelCount = -1;
  private storageShell = new THREE.Group();
  private inverterShell = new THREE.Group();
  private roofSnow!: Material;
  private fallingLeaves!: THREE.InstancedMesh;
  private sun: THREE.DirectionalLight;
  private sunVisual = new THREE.Group();
  private ambient: THREE.HemisphereLight;
  private windows: Material;
  private grass: Material;
  private blossom: Material;
  private deciduousCanopy?: THREE.Mesh;
  private roof: Material;
  private walls: Material;
  private lights: THREE.PointLight[] = [];
  private rain: THREE.LineSegments;
  private winterRoot = new THREE.Group();
  private flowers = new THREE.Group();
  private clouds: THREE.Group[] = [];
  private cloudMat = new THREE.MeshStandardMaterial({ color: 0xc6d1d1, roughness: 1, transparent: true, opacity: 0.85 });
  private fallenLeaves!: THREE.InstancedMesh;
  private stars!: THREE.Points;
  private snowflakes!: THREE.Points;
  private moon!: THREE.Mesh;
  private frameId = 0;
  private lastDraw = 0;
  private resizeObserver: ResizeObserver;
  private visibilityObserver: IntersectionObserver;
  private inViewport = true;
  private view: SimulationView | null = null;
  private electrical: ReturnType<typeof electricalFlow> | null = null;
  private started = performance.now();
  private disposed = false;
  private lowMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  private baseTarget = V(0, 1.5, 0.6);
  private d = new THREE.Object3D();

  constructor(private host: HTMLElement, private select: (asset: Asset) => void) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    const gl = this.renderer.getContext(), debug = gl.getExtension('WEBGL_debug_renderer_info');
    const gpu = debug ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : '';
    const software = /swiftshader|llvmpipe|software/i.test(gpu);
    // CPU-only browsers retain the complete model with a smaller render buffer.
    // Avoid shadow passes that can otherwise block their main thread for seconds.
    this.renderer.setPixelRatio(software ? 0.75 : Math.min(devicePixelRatio, 1.7));
    this.renderer.shadowMap.enabled = !software;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.domElement.setAttribute('aria-label', 'Interaktiv 3D-modell av huset, solpanelerna, batteriet och bilen. Dra för att rotera och skrolla för att zooma.');
    this.renderer.domElement.setAttribute('role', 'img');
    host.appendChild(this.renderer.domElement);
    this.leaderLayer.classList.add('scene-label-leaders');
    this.leaderLayer.setAttribute('aria-hidden', 'true');
    host.appendChild(this.leaderLayer);
    this.camera.position.set(22, 17, 25);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.copy(this.baseTarget);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.minDistance = 17;
    this.controls.maxDistance = 48;
    this.controls.minPolarAngle = 0.25;
    this.controls.maxPolarAngle = Math.PI / 2.15;
    this.controls.enablePan = true;
    this.controls.maxTargetRadius = 5;
    this.controls.update();
    if (!software) {
      const environment = new RoomEnvironment();
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      this.scene.environment = pmrem.fromScene(environment, 0.04).texture;
      this.scene.environmentIntensity = 0.55;
      environment.dispose(); pmrem.dispose();
    }
    this.ambient = new THREE.HemisphereLight(0xc6d4ea, 0x4a5141, 2.4);
    this.scene.add(this.ambient);
    this.sun = new THREE.DirectionalLight(0xffe1a9, 4);
    this.sun.position.set(-12, 18, 10); this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(1024, 1024);
    Object.assign(this.sun.shadow.camera, { left: -20, right: 20, top: 20, bottom: -20, near: 1, far: 70 });
    this.sun.shadow.bias = -0.0002; this.sun.shadow.normalBias = 0.035;
    this.scene.add(this.sun);
    const sunDisk = new THREE.Mesh(new THREE.SphereGeometry(SUN_RADIUS, 48, 32), new THREE.MeshBasicMaterial({ color: 0xffeac3, toneMapped: false }));
    this.sunVisual.add(sunDisk);
    const glowCanvas = document.createElement('canvas'); glowCanvas.width = glowCanvas.height = 128;
    const glowContext = glowCanvas.getContext('2d')!;
    const gradient = glowContext.createRadialGradient(64, 64, 10, 64, 64, 64);
    gradient.addColorStop(0, 'rgba(255,226,162,.65)'); gradient.addColorStop(0.3, 'rgba(255,205,115,.2)'); gradient.addColorStop(1, 'rgba(255,193,94,0)');
    glowContext.fillStyle = gradient; glowContext.fillRect(0, 0, 128, 128);
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(glowCanvas), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
    glow.scale.set(SUN_RADIUS * 8, SUN_RADIUS * 8, 1); this.sunVisual.add(glow); this.sky.add(this.sunVisual);
    this.sunVisual.visible = false;
    this.walls = this.mat(0xe4e3cc, 0.9);
    this.roof = this.mat(0x50554b, 0.87);
    this.windows = this.mat(0x78929a, 0.18, 0.65); this.windows.emissive.set(0xe5a04e);
    this.grass = this.mat(0x6e7e4c, 1);
    this.blossom = this.mat(0xdbb5ad, 0.95);
    this.scene.add(this.staticRoot, this.houseRoot, this.solarRoot, this.interior, this.life.root);
    this.buildGround();
    const landscape = this.staticRoot; this.staticRoot = this.houseRoot; this.buildHouse(); this.staticRoot = landscape;
    this.buildCarport(); this.buildGarden(); this.buildDevices(); this.buildInterior();
    this.buildSeasonDetails();
    this.mergeStatic(); this.mergeStatic(this.houseRoot); this.mergeStatic(this.solarRoot); this.mergeStatic(this.interior); this.mergeStatic(this.winterRoot);
    this.deciduousCanopy = this.staticRoot.children.find(o => o instanceof THREE.Mesh && o.material === this.blossom) as THREE.Mesh | undefined;
    this.interior.visible = false;
    this.buildFlows();
    const rainPositions = new Float32Array(200 * 6);
    for (let i = 0; i < 200; i++) { const x = Math.sin(i * 4.12) * 12, z = Math.cos(i * 7.23) * 12; rainPositions.set([x, 0, z, x + 0.025, -0.33, z], i * 6); }
    const rainGeometry = new THREE.BufferGeometry(); rainGeometry.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3));
    this.rain = new THREE.LineSegments(rainGeometry, new THREE.LineBasicMaterial({ color: 0xa9c9df, transparent: true, opacity: 0.34 }));
    this.rain.visible = false; this.scene.add(this.rain);
    this.addLabel('solar', V(-0.3, 6.95, -2), 'Solpaneler · DC', '9 kWp');
    this.addLabel('battery', V(3.45, 1.8, -1.3), 'Batteri · DC', '10 kWh');
    this.addLabel('inverter', V(3.3, 3.05, -3.25), 'Sungrow · DC ↔ AC', '8 kW AC');
    this.addLabel('ev', V(6.2, 1.4, 4.6), 'Easee → Model Y · AC', '11 kW AC');
    this.addLabel('grid', V(-4.5, 0.3, 10), 'Elnät · AC', 'SE4');
    this.addLabel('zap', V(1.6, 1.8, 4.6), 'Zap + FTW', 'P1 · styrloop');
    for (const appliance of Object.keys(appliancePoints) as Appliance[]) {
      const node = document.createElement('button'); node.className = 'scene-label indoor-label'; node.dataset.appliance = appliance;
      node.innerHTML = `<span class="label-dot" style="background:#${applianceColors[appliance].toString(16)}"></span><span><span class="label-name">${applianceNames[appliance]}</span><strong>0 kW</strong><small>0 A</small></span>`;
      node.setAttribute('aria-label', `Visa förbrukning för ${applianceNames[appliance]}`);
      node.onclick = () => document.getElementById(`load-${appliance}`)?.focus();
      this.host.appendChild(node); this.indoorLabels.push({ node, appliance, anchor: appliancePoints[appliance].clone().add(V(0, 1.2, 0)) });
      this.addLeader(node, applianceColors[appliance]);
    }
    this.resizeObserver = new ResizeObserver(() => this.resize()); this.resizeObserver.observe(host); this.resize();
    this.visibilityObserver = new IntersectionObserver(([entry]) => { this.inViewport = entry.isIntersecting; });
    this.visibilityObserver.observe(host);
    this.renderer.autoClear = false;
    this.frameId = requestAnimationFrame(this.draw);
  }
  private mat(color: number, roughness = 0.7, metalness = 0): Material { return new THREE.MeshStandardMaterial({ color, roughness, metalness }); }
  private box(w: number, h: number, d: number, pos: number[], material: Material, radius = 0, parent = this.staticRoot) {
    const geometry = radius > 0 ? new RoundedBoxGeometry(w, h, d, 2, radius) : new THREE.BoxGeometry(w, h, d);
    const mesh = new THREE.Mesh(geometry, material); mesh.position.set(pos[0], pos[1], pos[2]);
    mesh.castShadow = true; mesh.receiveShadow = true; parent.add(mesh); return mesh;
  }
  private cylinder(r1: number, r2: number, h: number, pos: number[], mat: Material, segments = 12) {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r1, r2, h, segments), mat);
    mesh.position.set(pos[0], pos[1], pos[2]); mesh.castShadow = true; mesh.receiveShadow = true; this.staticRoot.add(mesh); return mesh;
  }
  private cable(points: THREE.Vector3[], radius: number, material: Material) {
    const mesh = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 32, radius, 6, false), material);
    this.staticRoot.add(mesh); return mesh;
  }
  private buildGround() {
    const concrete = this.mat(0x888879, 0.97), base = this.mat(0x333b34, 0.9), stone = this.mat(0x999b8b, 0.97);
    this.box(20.3, 0.7, 22.3, [0, -0.45, 0.6], base, 0.4);
    this.box(20, 0.13, 22, [0, -0.02, 0.6], this.grass, 0.25);
    this.box(7.3, 0.12, 12.5, [5.8, 0.075, 5.4], concrete, 0.12);
    for (let x = 2.5; x < 9.1; x += 0.64) for (let z = -0.4; z < 11.3; z += 0.82) this.box(0.615, 0.025, 0.79, [x, 0.15, z], stone);
    this.box(20, 0.09, 1.45, [0, 0.1, 10.82], this.mat(0x656e69, 1), 0.06);
    this.box(20, 0.18, 0.18, [0, 0.13, 10.08], concrete);
    this.box(0.7, 0.06, 16, [-8.5, 0.1, -0.4], concrete);
    const wood = this.mat(0x968570, 0.94);
    for (let i = 0; i < 22; i++) this.box(6.9, 0.18, 0.18, [-1.3, 0.21, 4.7 + i * 0.195], wood);
    this.box(2.2, 0.13, 0.5, [-0.5, 0.11, 9], wood);
  }
  private buildHouse() {
    const white = this.mat(0xe9e9dc, 0.72), trim = this.mat(0xc9cabc, 0.76), dark = this.mat(0x3f4742, 0.85);
    this.box(7.4, 4.35, 10.7, [-1.25, 2.25, -0.75], this.walls);
    this.box(7.6, 0.23, 10.9, [-1.25, 0.2, -0.75], this.mat(0xbbbeb0, 1));
    // Gable at each end, with a ridge along the long side of the house.
    const shape = new THREE.Shape(); shape.moveTo(-3.7, 0); shape.lineTo(3.7, 0); shape.lineTo(0, 2.65); shape.closePath();
    const gable = new THREE.ExtrudeGeometry(shape, { depth: 10.7, bevelEnabled: false });
    const mesh = new THREE.Mesh(gable, this.walls); mesh.position.set(-1.25, 4.425, -6.1); mesh.castShadow = true; this.staticRoot.add(mesh);
    for (let y = 0.54; y < 4.43; y += 0.17) {
      this.box(7.42, 0.027, 10.72, [-1.25, y, -0.75], trim);
    }
    for (let y = 0.1; y < 2.63; y += 0.17) {
      const width = 7.4 * (1 - y / 2.65);
      this.box(width, 0.025, 0.025, [-1.25, 4.425 + y, 4.615], trim);
      this.box(width, 0.025, 0.025, [-1.25, 4.425 + y, -6.12], trim);
    }
    const angle = Math.atan2(2.65, 3.7), slope = Math.hypot(2.65, 3.7) + 0.35;
    for (const side of [-1, 1]) {
      const roof = this.box(slope, 0.14, 11.45, [-1.25 + side * 1.9, 5.72, -0.75], this.roof);
      roof.rotation.z = -side * angle;
      const edge = this.box(slope + 0.02, 0.23, 0.13, [-1.25 + side * 1.9, 5.68, 4.99], white); edge.rotation.z = -side * angle;
      const rearEdge = this.box(slope + 0.02, 0.23, 0.13, [-1.25 + side * 1.9, 5.68, -6.49], white); rearEdge.rotation.z = -side * angle;
      this.box(0.12, 0.19, 11.5, [-1.25 + side * 4.05, 4.29, -0.75], dark);
      for (let row = 0; row < 15; row++) {
        const u = (row + 0.5) / 15;
        this.box(0.035, 0.035, 11.34, [-1.25 + side * u * 4.03, 7.12 - u * 2.88, -0.75], dark);
      }
    }
    this.box(0.16, 0.13, 11.5, [-1.25, 7.1, -0.75], this.roof, 0.04);
    this.buildPanels(24);
    const frontWindow = (x: number, y: number, w: number, h: number) => {
      this.box(w + 0.18, h + 0.2, 0.11, [x, y, 4.65], white);
      this.box(w, h, 0.045, [x, y, 4.725], this.windows);
      this.box(0.07, h, 0.06, [x, y, 4.76], white);
      this.box(w + 0.28, 0.075, 0.23, [x, y - h / 2 - 0.07, 4.72], trim);
    };
    frontWindow(-3.2, 1.92, 1.72, 1.64); frontWindow(-0.86, 1.92, 1.7, 1.64);
    frontWindow(-2.42, 4.98, 0.88, 1.4); frontWindow(-0.35, 4.98, 0.88, 1.4);
    for (const x of [-2.42, -0.35]) { const awning = this.box(1.05, 0.06, 0.4, [x, 5.75, 4.83], dark); awning.rotation.x = 0.22; }
    this.box(0.92, 2.14, 0.11, [1.48, 1.3, 4.65], white);
    this.box(0.72, 1.94, 0.07, [1.48, 1.32, 4.74], this.mat(0xb7bcab, 0.8));
    this.box(0.035, 0.15, 0.05, [1.75, 1.25, 4.8], dark);
    for (let z = -4.8; z <= 2.5; z += 2.45) {
      this.box(0.12, 1.64, 1.7, [2.49, 2.14, z], white);
      this.box(0.03, 1.43, 1.49, [2.57, 2.14, z], this.windows);
      this.box(0.04, 1.45, 0.07, [2.6, 2.14, z], white);
      this.box(0.25, 0.065, 1.88, [2.59, 1.34, z], trim);
    }
    for (const x of [-4.91, 2.42]) for (const z of [-6.1, 4.57]) {
      this.box(0.15, 4.3, 0.12, [x, 2.31, z], white);
      const pipe = this.cylinder(0.05, 0.05, 4.25, [x + (x > 0 ? 0.17 : -0.17), 2.29, z], this.mat(0x7c827b, 0.4, 0.5)); pipe.castShadow = false;
    }
    // White horizontal terrace screen, open on the driveway side.
    for (let i = 0; i < 11; i++) {
      this.box(6.7, 0.087, 0.05, [-1.45, 0.46 + i * 0.14, 8.85], white);
      this.box(0.05, 0.087, 4.1, [-4.82, 0.46 + i * 0.14, 6.8], white);
    }
    for (const x of [-4.8, -1.45, 1.9]) this.box(0.1, 1.8, 0.1, [x, 1.15, 8.84], white);
    const patio = this.mat(0x545952, 0.87);
    this.cylinder(0.48, 0.48, 0.075, [-2.1, 1.1, 6.5], patio, 24);
    this.cylinder(0.06, 0.06, 0.8, [-2.1, 0.65, 6.5], dark);
    for (const dx of [-0.9, 0.9]) { this.box(0.58, 0.07, 0.56, [-2.1 + dx, 0.76, 6.5], patio); this.box(0.58, 0.52, 0.07, [-2.1 + dx, 1.04, 6.22], patio); for (const dz of [-0.2, 0.2]) this.box(0.04, 0.6, 0.04, [-2.1 + dx, 0.43, 6.5 + dz], dark); }
    this.cylinder(0.035, 0.035, 2.55, [-3.8, 1.54, 5.4], dark);
    const parasol = new THREE.Mesh(new THREE.ConeGeometry(0.25, 1.65, 7), this.mat(0x8c817e, 0.9)); parasol.position.set(-3.8, 2, 5.4); this.staticRoot.add(parasol);
  }
  private buildPanels(count: number) {
    this.solarRoot.traverse(o => { if (o instanceof THREE.Mesh) { o.geometry.dispose(); (o.material as Material).dispose(); } }); this.solarRoot.clear();
    this.panelCount = count;
    const frameMat = this.mat(0x252e36, 0.36, 0.7), cells = this.mat(0x142a39, 0.18, 0.8), cellLine = this.mat(0x445967, 0.5, 0.5);
    this.solarCells = cells; cells.emissive.set(0x46728a);
    const angle = Math.atan2(2.65, 3.7), columns = Math.max(1, Math.ceil(count / 4));
    const panelDepth = Math.min(1.58, 9.95 / columns - 0.08);
    for (let i = 0; i < count; i++) {
      const u = 0.62 + i % 4 * 0.86, z = -5.65 + (Math.floor(i / 4) + 0.5) * 9.95 / columns;
      const x = -1.25 + Math.cos(angle) * u, y = 7.15 - Math.sin(angle) * u;
      const frame = this.box(0.83, 0.08, panelDepth, [x, y, z], frameMat, 0.025, this.solarRoot); frame.rotation.z = -angle;
      const panel = this.box(0.77, 0.014, panelDepth - 0.06, [x + 0.045, y + 0.065, z], cells, 0, this.solarRoot); panel.rotation.z = -angle;
      for (let line = 1; line < 6; line++) { const trace = this.box(0.77, 0.008, 0.009, [x + 0.05, y + 0.075, z - panelDepth / 2 + line * panelDepth / 6], cellLine, 0, this.solarRoot); trace.rotation.z = -angle; }
    }
    this.mergeStatic(this.solarRoot);
  }
  private buildCarport() {
    const white = this.mat(0xdadbc9, 0.79), roof = this.mat(0x747a68, 0.7), dark = this.mat(0x182329, 0.33, 0.5);
    for (const x of [2.95, 8.5]) for (const z of [-1.3, 5.4]) this.box(0.15, 3.17, 0.15, [x, 1.75, z], white);
    this.box(5.88, 0.23, 0.19, [5.72, 3.25, 5.4], white);
    this.box(5.88, 0.23, 0.19, [5.72, 3.25, -1.3], white);
    for (const x of [2.89, 8.55]) this.box(0.17, 0.22, 6.9, [x, 3.25, 2.05], white);
    // Open pergola construction keeps the car visible from above, as in the reference.
    for (let z = -1.3; z <= 5.5; z += 0.65) this.box(5.8, 0.12, 0.08, [5.72, 3.26, z], roof);
    const paint = new THREE.MeshPhysicalMaterial({ color: 0x144b83, metalness: 0.82, roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.1 });
    const glass = new THREE.MeshPhysicalMaterial({ color: 0x152f42, metalness: 0.65, roughness: 0.1, clearcoat: 1 });
    const car = new THREE.Group(); car.position.set(5.85, 0.24, 2.35); this.staticRoot.add(car);
    this.box(1.94, 0.63, 4.57, [0, 0.6, 0], paint, 0.26, car);
    this.box(1.82, 0.33, 4.27, [0, 0.97, -0.06], paint, 0.18, car);
    this.box(1.61, 0.62, 2.62, [0, 1.3, -0.16], glass, 0.26, car);
    this.box(1.64, 0.07, 2.02, [0, 1.58, -0.25], dark, 0.07, car);
    this.box(1.78, 0.14, 1, [0, 1.02, 1.52], paint, 0.08, car);
    // Juniper's continuous front light bar and rear light strip.
    const headlight = this.mat(0xe1f2ef, 0.2); headlight.emissive.set(0xc3deee); headlight.emissiveIntensity = 1.2;
    this.box(1.64, 0.045, 0.05, [0, 1.01, 2.21], headlight, 0.02, car);
    this.box(1.72, 0.045, 0.035, [0, 1.04, -2.23], this.mat(0x992f34, 0.3), 0.01, car);
    this.box(1.76, 0.2, 0.08, [0, 0.43, 2.18], dark, 0.04, car);
    const tire = this.mat(0x202621, 0.94), rim = this.mat(0x666e72, 0.29, 0.88);
    for (const side of [-1, 1]) {
      for (const z of [-1.38, 1.37]) {
        const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.25, 24), tire); wheel.rotation.z = Math.PI / 2; wheel.position.set(side * 0.95, 0.44, z); wheel.castShadow = true; car.add(wheel);
        const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.29, 0.29, 0.265, 12), rim); hub.rotation.z = Math.PI / 2; hub.position.copy(wheel.position); car.add(hub);
        const cover = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.21, 0.27, 5), dark); cover.rotation.z = Math.PI / 2; cover.position.copy(wheel.position); car.add(cover);
      }
      this.box(0.075, 0.03, 0.27, [side * 0.95, 1.02, -0.2], dark, 0.015, car);
      this.box(0.28, 0.11, 0.23, [side * 0.98, 1.23, 0.72], paint, 0.05, car);
    }
  }
  private buildGarden() {
    const hedge = this.mat(0x455e3f, 1), hedgeTop = this.mat(0x596f47, 1), trunk = this.mat(0x665b4a, 1);
    for (let z = -8.8; z < 9.3; z += 0.74) {
      this.box(1.1, 1.2, 0.82, [-9.25, 0.64, z], hedge, 0.18);
      this.box(1.08, 0.27, 0.86, [-9.25, 1.23, z], hedgeTop, 0.12);
    }
    for (let x = -8.8; x < 9; x += 0.74) this.box(0.81, 1.25, 1, [x, 0.63, -9.8], hedge, 0.16);
    for (let x = -8.8; x < 1.4; x += 0.74) this.box(0.81, 1.08, 0.85, [x, 0.59, 9.6], hedge, 0.15);
    const tree = (x: number, z: number, scale: number, material: Material) => {
      this.cylinder(0.12 * scale, 0.2 * scale, 3.3 * scale, [x, 1.68 * scale, z], trunk, 8);
      for (let i = 0; i < 16; i++) {
        const a = i * 2.399, r = (0.3 + (i % 5) * 0.29) * scale;
        const y = (2.9 + Math.sin(i * 1.19) * 0.9) * scale;
        const leaf = new THREE.Mesh(new THREE.SphereGeometry((0.65 + (i % 3) * 0.12) * scale, 24, 16), material);
        leaf.scale.set(1, 0.94 + (i % 3) * 0.07, 0.93);
        leaf.position.set(x + Math.cos(a) * r, y, z + Math.sin(a) * r); leaf.castShadow = true; leaf.receiveShadow = true; this.staticRoot.add(leaf);
        if (i < 5) this.cable([V(x, 1.8 * scale, z), V(x + Math.cos(a) * r * 0.6, y * 0.8, z + Math.sin(a) * r * 0.6), leaf.position.clone()], 0.04 * scale, trunk);
      }
    };
    tree(-6.8, 5.25, 1.1, this.blossom); tree(-7, -6.6, 0.9, hedgeTop); tree(7.2, -7.8, 0.85, hedgeTop);
    const flower = this.mat(0xc8b29a, 0.9);
    for (let i = 0; i < 18; i++) { const leaf = new THREE.Mesh(new THREE.IcosahedronGeometry(0.28 + (i % 3) * 0.06, 0), i % 4 === 0 ? flower : hedge); leaf.position.set(-6.2 + (i % 3) * 0.36, 0.3, -4.8 + Math.floor(i / 3) * 1.25); this.staticRoot.add(leaf); }
    const wood = this.mat(0x9f957d, 0.9);
    for (let i = 0; i < 8; i++) this.box(2.1, 0.13, 0.07, [8.9, 0.45 + i * 0.2, 6.3], wood);
  }
  private buildDevices() {
    const shell = this.mat(0xd9ddd7, 0.45), dark = this.mat(0x252f2c, 0.62), orange = this.mat(0xf48539, 0.43), led = this.mat(0xbde663, 0.4);
    led.emissive.set(0x8db344); led.emissiveIntensity = 1.2;
    this.scene.add(this.storageShell, this.inverterShell);
    const baseRoot = this.staticRoot;
    this.staticRoot = this.inverterShell;
    // Sungrow inverter and separate 10 kWh storage, visible beside the home.
    this.box(0.6, 0.9, 0.85, [2.94, 2, -3], shell, 0.09);
    this.box(0.07, 0.17, 0.67, [3.26, 2.27, -3], orange, 0.02);
    this.box(0.07, 0.14, 0.25, [3.27, 2, -3], dark, 0.025);
    this.box(0.045, 0.02, 0.18, [3.32, 1.92, -3], led);
    this.staticRoot = this.storageShell;
    this.box(0.79, 1.47, 1.2, [3.05, 0.98, -1.8], shell, 0.09);
    for (let y = 0.38; y < 1.7; y += 0.28) this.box(0.8, 0.018, 1.21, [3.05, y, -1.8], dark);
    this.box(0.05, 0.06, 0.3, [3.47, 1.66, -1.8], led);
    this.staticRoot = baseRoot; this.mergeStatic(this.inverterShell); this.mergeStatic(this.storageShell);
    this.cable([V(3.1, 1.65, -3), V(3.22, 0.23, -3), V(3.2, 0.23, -2.2), V(3.2, 0.35, -2.2)], 0.035, dark);
    // Meter and Zap are a measurement/control node; coloured power paths are
    // diagram overlays, not a claim that household power passes through Zap.
    this.box(0.44, 0.65, 0.15, [2.03, 1.74, 4.78], shell, 0.05);
    this.box(0.24, 0.14, 0.025, [2.03, 1.84, 4.875], dark, 0.015);
    this.box(0.16, 0.24, 0.12, [2.31, 1.6, 4.83], orange, 0.035);
    this.box(0.075, 0.025, 0.01, [2.31, 1.64, 4.897], led);
    // The AC distribution board sits below the meter. Zap carries data only.
    this.box(0.56, 0.42, 0.18, [2.05, 1.08, 4.83], shell, 0.04);
    for (let i = 0; i < 5; i++) this.box(0.055, 0.1, 0.025, [1.87 + i * 0.085, 1.08, 4.935], dark, 0.005);
    // Easee wallbox and AC cable to the left rear quarter of the Tesla.
    this.box(0.27, 0.45, 0.2, [3.18, 1.72, 3.9], dark, 0.08);
    this.box(0.025, 0.2, 0.11, [3.33, 1.73, 3.9], led, 0.01);
    this.cable([V(3.3, 1.5, 3.9), V(3.6, 0.24, 3.6), V(4.25, 0.22, 1.15), V(4.9, 1.05, 0.85)], 0.045, dark);
    this.box(0.65, 1.1, 0.38, [-4.7, 0.66, 9.9], this.mat(0x959e90, 0.75), 0.035);
    this.box(0.29, 0.04, 0.05, [-4.7, 0.98, 10.11], shell);
    for (const p of [V(1.6, 2.5, 4.9), V(8.5, 2.9, 5.5)]) {
      const light = new THREE.PointLight(0xffd293, 0, 8, 2); light.position.copy(p); this.scene.add(light); this.lights.push(light);
    }
  }
  private buildInterior() {
    const floor = this.mat(0xc4b496), wall = this.mat(0xa9b3a3), white = this.mat(0xe0e4d8), charcoal = this.mat(0x273332), wood = this.mat(0xb58355);
    const b = (w: number, h: number, d: number, p: number[], m: Material, r = 0) => this.box(w, h, d, p, m, r, this.interior);
    b(7.25, 0.14, 10.5, [-1.25, 0.35, -0.75], floor);
    for (let x = -4.7; x < 2.4; x += 0.26) b(0.012, 0.012, 10.4, [x, 0.425, -0.75], wood);
    // A schematic cutaway: the floor plan and appliance positions are examples.
    b(0.09, 0.6, 10.3, [-1.6, 0.71, -0.75], wall);
    b(7.1, 0.6, 0.1, [-1.25, 0.71, -2.5], wall);
    b(7.1, 0.6, 0.1, [-1.25, 0.71, 1.35], wall);
    // Heat pump, buffer cylinder and a small fan on its front.
    b(1, 1.1, 0.7, [-3.8, 1, -5], white, 0.08);
    const fan = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.028, 8, 24), charcoal); fan.position.set(-3.8, 1.04, -4.63); this.interior.add(fan);
    for (const angle of [0, Math.PI / 2]) { const blade = b(0.5, 0.06, 0.04, [-3.8, 1.04, -4.61], charcoal, 0.02); blade.rotation.z = angle; }
    b(0.6, 1.25, 0.6, [-2.5, 1.05, -5], white, 0.24);
    // Wall-mounted AC, with its vent aimed into the room.
    b(0.15, 1.8, 2.3, [-4.65, 1.3, -0.65], wall);
    b(0.36, 0.46, 1.1, [-4.45, 1.76, -0.8], white, 0.07);
    b(0.025, 0.04, 0.92, [-4.255, 1.62, -0.8], charcoal);
    // Kitchen counter, hob, sink and fridge.
    b(0.68, 0.78, 2.5, [-4.2, 0.82, 2.8], white, 0.025);
    b(0.74, 0.08, 2.56, [-4.2, 1.25, 2.8], charcoal, 0.02);
    b(0.57, 0.025, 0.55, [-4.2, 1.3, 2.1], this.mat(0x102227));
    for (const z of [1.97, 2.23]) for (const x of [-4.33, -4.07]) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.08, 0.012, 5, 16), this.mat(0x718984)); ring.rotation.x = Math.PI / 2; ring.position.set(x, 1.32, z); this.interior.add(ring);
    }
    b(0.42, 0.025, 0.5, [-4.2, 1.3, 3.25], this.mat(0x94a6ac, 0.3, 0.8), 0.06);
    b(0.74, 1.73, 0.7, [-2.6, 1.28, 3.83], white, 0.05);
    b(0.03, 0.34, 0.04, [-2.83, 1.43, 4.21], charcoal);
    b(1.1, 0.07, 0.8, [-2.65, 1.01, 2.1], wood, 0.05); b(0.1, 0.65, 0.1, [-2.65, 0.66, 2.1], charcoal);
    // Sauna benches, timber slats and heater.
    b(3.7, 0.05, 3.3, [0.4, 0.46, -4.28], wood);
    b(3.7, 1.18, 0.11, [0.4, 1.04, -5.83], wood);
    for (let x = -1.3; x <= 2.2; x += 0.22) b(0.018, 1.15, 0.02, [x, 1.04, -5.76], charcoal);
    b(2.1, 0.1, 0.55, [-0.1, 1.02, -5.35], this.mat(0xd2af7d)); b(2.1, 0.1, 0.55, [-0.1, 0.7, -4.75], wood);
    b(0.55, 0.66, 0.55, [1.55, 0.81, -4.9], charcoal, 0.05);
    b(0.48, 0.035, 0.48, [1.55, 1.16, -4.9], this.mat(0xce8671), 0.04);
    // Living room and laundry stand for the remaining household load.
    const fabric = this.mat(0x6b827a, 0.96);
    b(1.8, 0.38, 0.8, [0.25, 0.74, 0.45], fabric, 0.15); b(1.85, 0.46, 0.18, [0.25, 1.03, 0.77], fabric, 0.07);
    b(1.15, 0.69, 0.08, [0.15, 1.3, -1.93], charcoal, 0.04); b(1.5, 0.4, 0.4, [0.15, 0.65, -2], wood);
    b(0.7, 0.8, 0.7, [1.55, 0.86, 3.4], white, 0.035);
    const drum = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.06, 8, 24), charcoal); drum.position.set(1.55, 0.89, 3.77); this.interior.add(drum);
  }
  private buildSeasonDetails() {
    const snow = this.mat(0xe3eaf0, 0.97);
    this.roofSnow = snow.clone();
    this.scene.add(this.winterRoot, this.flowers);
    this.box(19.85, 0.045, 21.8, [0, 0.092, 0.6], snow, 0.18, this.winterRoot);
    this.box(6.7, 0.045, 3.7, [-1.3, 0.335, 6.7], snow, 0.07, this.winterRoot);
    const angle = Math.atan2(2.65, 3.7), slope = Math.hypot(2.65, 3.7) + 0.35;
    for (const side of [-1, 1]) {
      const cap = this.box(slope, 0.04, 11.45, [-1.25 + side * 1.9, 5.81, -0.75], this.roofSnow, 0, this.winterRoot); cap.rotation.z = -side * angle;
    }
    for (let z = -8.8; z < 9.3; z += 1.25) this.box(1.06, 0.12, 1.25, [-9.25, 1.41, z], snow, 0.06, this.winterRoot);
    for (let x = -8.8; x < 9; x += 1.25) this.box(1.25, 0.12, 0.92, [x, 1.29, -9.8], snow, 0.06, this.winterRoot);
    for (let x = -8.8; x < 1.4; x += 1.25) this.box(1.25, 0.1, 0.8, [x, 1.17, 9.6], snow, 0.045, this.winterRoot);
    // Fallen leaves and blossoms are seasonal illustration, not measured cover.
    const leafGeo = new THREE.SphereGeometry(0.12, 8, 5); leafGeo.scale(1, 0.12, 0.55);
    this.fallenLeaves = new THREE.InstancedMesh(leafGeo, this.mat(0xc68a46, 0.95), 230);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < 230; i++) {
      const r = 0.4 + (i % 31) / 31 * 3.1, a = i * 2.399;
      dummy.position.set(clamp(-6.8 + Math.cos(a) * r, -8.6, 0.5), 0.17, clamp(5.25 + Math.sin(a) * r * 1.4, -8, 9));
      dummy.rotation.set(0, i * 1.46, 0); dummy.updateMatrix(); this.fallenLeaves.setMatrixAt(i, dummy.matrix);
      this.fallenLeaves.setColorAt(i, new THREE.Color([0xd69a3c, 0xa94f2d, 0xe9bd70, 0xb46932][i % 4]));
    }
    this.scene.add(this.fallenLeaves);
    this.fallingLeaves = new THREE.InstancedMesh(leafGeo.clone(), this.mat(0xda994d, 0.92), 42);
    this.fallingLeaves.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 42; i++) this.fallingLeaves.setColorAt(i, new THREE.Color([0xd99a3e, 0xa94f2d, 0xf0c779][i % 3]));
    this.scene.add(this.fallingLeaves);
    const petals = this.mat(0xe5babd, 0.9), stem = this.mat(0x41693f, 1);
    for (let i = 0; i < 50; i++) {
      const x = -7.9 + (i % 4) * 0.23, z = -4.4 + Math.floor(i / 4) * 0.58;
      this.box(0.024, 0.28, 0.024, [x, 0.24, z], stem, 0, this.flowers);
      const bloom = new THREE.Mesh(new THREE.SphereGeometry(0.10, 8, 6), petals); bloom.scale.y = 0.55; bloom.position.set(x, 0.4, z); this.flowers.add(bloom);
    }
    this.mergeStatic(this.flowers);
    for (let i = 0; i < 6; i++) {
      const group = new THREE.Group();
      for (let j = 0; j < 6; j++) {
        const cloud = new THREE.Mesh(new THREE.SphereGeometry(0.55 + (j % 3) * 0.2, 20, 14), this.cloudMat);
        cloud.position.set((j % 3 - 1) * 0.82, j < 3 ? 0 : 0.4, Math.floor(j / 3) * 0.46);
        cloud.scale.set(1.4, 0.57, 0.92); group.add(cloud);
      }
      group.position.set(-10 + i * 4, 9.5 + (i % 2) * 1.1, -7 - (i % 3) * 1.7);
      this.scene.add(group); this.clouds.push(group);
    }
    const starGeo = new THREE.BufferGeometry(), positions = new Float32Array(100 * 3);
    for (let i = 0; i < 100; i++) positions.set([Math.sin(i * 11.71) * 25, 10 + (i % 15) * 0.9, -12 + Math.cos(i * 5.94) * 15], i * 3);
    starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.stars = new THREE.Points(starGeo, new THREE.PointsMaterial({ color: 0xd5e3fb, size: 0.045, transparent: true, opacity: 0.8, toneMapped: false })); this.scene.add(this.stars);
    this.moon = new THREE.Mesh(new THREE.SphereGeometry(0.43, 40, 28), new THREE.MeshBasicMaterial({ color: 0xc7d7eb }));
    this.moon.position.set(-8, 10.7, -5); this.scene.add(this.moon);
    const snowGeo = new THREE.BufferGeometry(), flakes = new Float32Array(200 * 3);
    for (let i = 0; i < 200; i++) flakes.set([Math.sin(i * 4.12) * 11, i % 14, Math.cos(i * 7.23) * 10], i * 3);
    snowGeo.setAttribute('position', new THREE.BufferAttribute(flakes, 3));
    this.snowflakes = new THREE.Points(snowGeo, new THREE.PointsMaterial({ color: 0xe4edf4, size: 0.075, transparent: true, opacity: 0.8 })); this.scene.add(this.snowflakes);
  }
  private mergeStatic(root = this.staticRoot) {
    root.updateMatrixWorld(true);
    const batches = new Map<Material, THREE.BufferGeometry[]>();
    root.traverse(object => {
      if (!(object instanceof THREE.Mesh) || Array.isArray(object.material)) return;
      const geometry = object.geometry.clone().applyMatrix4(object.matrixWorld);
      const list = batches.get(object.material) ?? []; list.push(geometry); batches.set(object.material, list);
      object.geometry.dispose();
    });
    root.clear();
    batches.forEach((geometries, material) => {
      const clean = geometries.map(g => { const n = g.index ? g.toNonIndexed() : g; if (n !== g) g.dispose(); n.deleteAttribute('uv'); return n; });
      const merged = mergeGeometries(clean, false);
      if (merged) { const mesh = new THREE.Mesh(merged, material); mesh.castShadow = true; mesh.receiveShadow = true; root.add(mesh); }
      clean.forEach(g => g.dispose());
    });
  }
  private buildFlows() {
    const hub = V(2.05, 1.08, 4.96);
    const inverter = V(3.38, 1.8, -3);
    const specs: { key: FlowKey; color: number; reverse: number; points: THREE.Vector3[] }[] = [
      { key: 'grid', color: palette.grid, reverse: 1, points: [V(-4.5, 0.45, 10), V(-2, 0.44, 9.35), V(1.6, 0.44, 9.3), V(1.6, 0.44, 5.6), V(2.03, 1.74, 4.98), hub] },
      { key: 'pv1', color: palette.solar, reverse: 1, points: [V(1.6, 5.2, -4.4), V(3.2, 4.6, -4.4), V(3.55, 2.25, -3.6), inverter] },
      { key: 'pv2', color: palette.solar, reverse: 1, points: [V(1.6, 5.2, -0.4), V(3.2, 4.6, -0.4), V(3.55, 2.25, -2.4), inverter] },
      { key: 'battery', color: palette.battery, reverse: 1, points: [inverter, V(3.65, 1.1, -2.9), V(3.65, 0.75, -2.3), V(3.48, 1.2, -1.8)] },
      { key: 'inverter', color: palette.inverter, reverse: 1, points: [inverter, V(4.25, 1.1, -3.4), V(4.25, 0.44, -2.2), V(4.25, 0.44, 4.8), V(3, 0.44, 5.45), hub] },
      { key: 'ev', color: palette.ev, reverse: 1, points: [hub, V(3.3, 1.72, 3.9), V(3.6, 0.44, 3.6), V(4.25, 0.44, 1.15), V(4.9, 1.05, 0.85)] },
      { key: 'load', color: palette.home, reverse: 1, points: [hub, V(0.8, 0.52, 4.9), V(0, 1.1, 4.8)] },
    ];
    for (const key of Object.keys(appliancePoints) as Appliance[]) specs.push({ key, color: applianceColors[key], reverse: -1,
      points: [appliancePoints[key], V(-1.3, 0.51, appliancePoints[key].z), V(-1.3, 0.52, 3.65), V(0, 0.52, 3.7), V(0, 1.1, 4.8)] });
    for (const spec of specs) {
      // Diagram paths float above paving and decking so power is visible.
      const points = spec.points.map(p => V(p.x, Math.max(0.43, p.y), p.z));
      const curve = new THREE.CatmullRomCurve3(points, false, 'catmullrom', 0.1);
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 72, 0.042, 8, false), new THREE.MeshBasicMaterial({ color: spec.color, transparent: true, opacity: 0.85, toneMapped: false }));
      const beads = new THREE.InstancedMesh(new THREE.SphereGeometry(0.09, 10, 8), new THREE.MeshBasicMaterial({ color: spec.color, toneMapped: false }), 14);
      beads.instanceMatrix.setUsage(THREE.DynamicDrawUsage); tube.visible = beads.visible = false; this.scene.add(tube, beads);
      this.flows.push({ ...spec, curve, tube, beads });
    }
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.31, 0.025, 6, 32), new THREE.MeshBasicMaterial({ color: 0xd5fa66 })); ring.position.copy(hub); this.scene.add(ring); this.energyHub = ring; ring.visible = false;
  }
  private addLabel(asset: Asset, anchor: THREE.Vector3, name: string, sub: string) {
    const node = document.createElement('button'); node.className = `scene-label label-${asset}`; node.dataset.asset = asset;
    node.innerHTML = `<span class="label-dot"></span><span><span class="label-name">${name}</span><strong>${sub}</strong><small></small></span>`;
    node.setAttribute('aria-label', `Visa ${name}`); node.onclick = () => this.select(asset); this.host.appendChild(node);
    this.labels.push({ node, anchor, asset });
    this.addLeader(node, asset === 'zap' ? palette.grid : palette[asset]);
  }
  private addLeader(node: HTMLButtonElement, color: number) {
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    line.setAttribute('stroke', `#${color.toString(16).padStart(6, '0')}`);
    this.leaderLayer.appendChild(line); this.labelLeaders.set(node, line);
  }
  private resize() {
    const { width, height } = this.host.getBoundingClientRect();
    this.renderer.setSize(width, height); this.camera.aspect = width / Math.max(1, height); this.camera.updateProjectionMatrix();
    this.skyCamera.aspect = this.camera.aspect; this.skyCamera.updateProjectionMatrix();
  }
  update(view: SimulationView) {
    this.view = view;
    this.electrical = electricalFlow(view);
    if (this.panelCount !== view.config.panelCount) { this.buildPanels(view.config.panelCount); this.setEnergyView(this.energyView); }
    const batteryScale = Math.max(0.35, view.config.batteryWh / 10000);
    this.storageShell.scale.y = batteryScale; this.storageShell.position.y = 0.23 * (1 - batteryScale);
    const inverterScale = Math.sqrt(view.config.inverterW / 8000);
    this.inverterShell.scale.set(inverterScale, inverterScale, inverterScale);
    this.inverterShell.position.set(2.94 * (1 - inverterScale), 2 * (1 - inverterScale), -3 * (1 - inverterScale));
    this.host.dataset.panelCount = String(view.config.panelCount);
    this.host.dataset.batteryKwh = String(view.config.batteryWh / 1000);
    this.host.dataset.inverterKw = String(view.config.inverterW / 1000);
    this.host.dataset.fuseTripped = String(view.fuseTripped);
    const daylight = clamp(view.weather.sun * 2, 0, 1);
    this.sun.intensity = view.weather.sun > 0 ? (0.1 + daylight * 3) * (1 - view.weather.cloud * 0.006) : 0;
    this.ambient.intensity = 0.6 + daylight * 1.2;
    this.scene.environmentIntensity = 0.2 + daylight * 0.48;
    this.windows.emissiveIntensity = view.fuseTripped ? 0 : (1 - daylight) * 1.5 + 0.03;
    // The panel roof faces +X = south. +Z is east. Solar azimuth is zero
    // at south, negative in the morning and positive in the afternoon.
    const elevationSin = clamp(view.weather.sun, -1, 1);
    const horizontal = Math.sqrt(1 - elevationSin * elevationSin);
    const sunDirection = V(horizontal * Math.cos(view.weather.azimuth), elevationSin, -horizontal * Math.sin(view.weather.azimuth));
    this.sun.position.copy(sunDirection).multiplyScalar(35);
    this.sunVisual.position.copy(sunDirection).multiplyScalar(SUN_DISTANCE);
    this.sunVisual.visible = view.weather.sun > 0.02 && view.weather.cloud < 80;
    this.solarCells.emissiveIntensity = Math.min(0.28, -view.flow.pv / 26000);
    this.sun.color.set(daylight < 0.5 ? 0xffc281 : 0xffecd0);
    this.lights.forEach(l => { l.intensity = view.fuseTripped ? 0 : (1 - daylight) * 10; });
    this.grass.color.set(view.season === 'winter' ? 0xacb6a1 : view.season === 'autumn' ? 0x7c8456 : 0x748955);
    this.blossom.color.set(view.season === 'spring' ? 0xddabae : view.season === 'winter' ? 0xabb4a2 : view.season === 'autumn' ? 0xbd8154 : 0x799759);
    this.winterRoot.visible = view.season === 'winter';
    this.flowers.visible = view.season === 'spring' || view.season === 'summer';
    this.fallenLeaves.visible = view.season === 'autumn';
    this.fallingLeaves.visible = view.season === 'autumn';
    if (this.deciduousCanopy) this.deciduousCanopy.visible = view.season !== 'winter';
    this.stars.visible = view.weather.sun < -0.07 && view.weather.cloud < 70;
    this.moon.visible = view.weather.sun < -0.03 && view.weather.cloud < 85;
    this.cloudMat.color.set(daylight < 0.15 ? 0x526077 : view.weather.rain > 0.4 ? 0x9faeb5 : 0xc6d3d4);
    this.cloudMat.opacity = 0.55 + view.weather.cloud * 0.0035;
    this.clouds.forEach((cloud, i) => { cloud.visible = i < Math.round(view.weather.cloud / 17); });
    this.snowflakes.visible = view.season === 'winter' && view.weather.cloud > 55;
    this.rain.visible = view.weather.rain > 0.4 && view.season !== 'winter';
    const isNight = view.weather.sun < -0.03, isTwilight = !isNight && view.weather.sun < 0.2;
    const skies = { spring: ['#253b40', '#263c2b'], summer: ['#28434c', '#293e2c'], autumn: ['#2a363a', '#2e3829'], winter: ['#34444e', '#3b4644'] };
    const top = isNight ? '#0c1428' : isTwilight ? '#59443c' : skies[view.season][0];
    const bottom = isNight ? '#18212b' : isTwilight ? '#313a2c' : skies[view.season][1];
    this.host.parentElement!.style.background = `radial-gradient(ellipse at 55% 40%, ${isTwilight ? '#b97b4233' : '#829e8c0d'}, transparent 65%), linear-gradient(${top}, ${bottom})`;
    this.host.parentElement!.dataset.season = view.season;
    this.host.parentElement!.dataset.weather = view.weatherMode;
    this.host.parentElement!.dataset.daylight = isNight ? 'night' : isTwilight ? 'twilight' : 'day';
    this.host.dataset.night = String(daylight < 0.25);
    this.host.dataset.energyView = String(this.energyView);
    this.host.dataset.snow = String(this.winterRoot.visible);
    this.host.dataset.fallingLeaves = String(this.fallingLeaves.visible);
    for (const label of this.indoorLabels) {
      label.node.querySelector('strong')!.textContent = `${kw(view.householdLoads[label.appliance])} kW`;
      label.node.querySelector('small')!.textContent = `${amps(this.electrical.applianceA[label.appliance])} A · högsta fas`;
    }
    for (const label of this.labels) {
      const text = label.node.querySelector('strong')!;
      const f = view.flow;
      const e = this.electrical;
      const value = label.asset === 'solar' ? `${kw(e.pvDcW)} kW`
        : label.asset === 'battery' ? `${kw(e.batteryDcW)} kW ${f.battery >= 0 ? 'in' : 'ut'}`
        : label.asset === 'inverter' ? `${kw(e.inverterAcW)} kW ${e.inverterAcW >= 0 ? 'ut' : 'in'}`
        : label.asset === 'ev' ? `${kw(f.ev)} kW` : label.asset === 'grid' ? `${kw(f.grid)} kW ${f.grid >= 0 ? 'in' : 'ut'}`
        : view.meterOffline ? `P1 saknas · ${Math.round(view.meterAge)} s` : 'P1 → FTW';
      const detail = label.asset === 'solar' ? `${e.pvStrings.map(p => amps(p.amps)).join(' / ')} A · MPPT`
        : label.asset === 'battery' ? `${amps(e.batteryA)} A · ${view.config.batteryV} V`
        : label.asset === 'inverter' ? `${amps(e.inverterA)} A/fas`
        : label.asset === 'ev' ? `${amps(e.evA)} A/fas`
        : label.asset === 'grid' ? `${amps(Math.max(...f.phases.map(Math.abs)))} A · högsta fas` : 'Endast data';
      if (text.textContent !== value) text.textContent = value;
      label.node.querySelector('small')!.textContent = detail;
      label.node.classList.toggle('selected', view.selectedAsset === label.asset);
    }
  }
  resetCamera() { this.camera.position.set(22, 17, 25); this.controls.target.copy(this.baseTarget); this.controls.update(); }
  zoom(direction: number) { const delta = this.camera.position.clone().sub(this.controls.target); this.camera.position.copy(this.controls.target).add(delta.multiplyScalar(direction > 0 ? 0.85 : 1.15)); this.controls.update(); }
  setEnergyView(visible: boolean) {
    this.energyView = visible; this.interior.visible = visible; this.energyHub.visible = visible;
    this.houseRoot.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return;
      const mat = object.material as Material; mat.transparent = visible; mat.opacity = visible ? 0.045 : 1;
      mat.depthWrite = !visible; mat.needsUpdate = true; object.castShadow = !visible;
    });
    this.solarRoot.traverse(object => { if (object instanceof THREE.Mesh) { const mat = object.material as Material; mat.transparent = visible; mat.opacity = visible ? 0.32 : 1; mat.depthWrite = !visible; object.castShadow = !visible; } });
    this.roofSnow.transparent = visible; this.roofSnow.opacity = visible ? 0 : 1; this.roofSnow.depthWrite = !visible;
    this.host.dataset.energyView = String(visible);
  }
  private draw = (now: number) => {
    if (this.disposed) return;
    if (!this.inViewport) { this.frameId = requestAnimationFrame(this.draw); return; }
    if (now - this.lastDraw < 1000 / (this.lowMotion ? 10 : 30)) { this.frameId = requestAnimationFrame(this.draw); return; }
    this.lastDraw = now;
    this.controls.update();
    const elapsed = (now - this.started) / 1000;
    if (this.electrical) for (const f of this.flows) {
      const power = this.electrical.branchW[f.key]; const active = Math.abs(power) > 25;
      const sign = Math.sign(power) * f.reverse;
      const speed = this.lowMotion ? 0 : (0.04 + Math.min(Math.abs(power) / 40000, 0.18)) * sign;
      f.tube.visible = this.energyView; f.beads.visible = active && this.energyView;
      (f.tube.material as THREE.MeshBasicMaterial).opacity = active ? 0.85 : 0.12;
      const count = active ? Math.max(3, Math.min(14, Math.ceil(Math.abs(power) / 650))) : 0;
      f.beads.count = count;
      for (let i = 0; i < count; i++) { const u = ((i / count + elapsed * speed) % 1 + 1) % 1; this.d.position.copy(f.curve.getPointAt(u)); this.d.updateMatrix(); f.beads.setMatrixAt(i, this.d.matrix); }
      f.beads.instanceMatrix.needsUpdate = true;
    }
    if (this.rain.visible && !this.lowMotion) {
      const attr = this.rain.geometry.getAttribute('position');
      for (let i = 0; i < attr.count / 2; i++) { const y = ((15 + i / 15 - elapsed * 8) % 15 + 15) % 15 + 0.2; attr.setY(i * 2, y); attr.setY(i * 2 + 1, y - 0.33); }
      attr.needsUpdate = true;
    }
    if (!this.lowMotion) {
      this.clouds.forEach((cloud, i) => { cloud.position.x = ((-10 + i * 4 + elapsed * (0.04 + (this.view?.weather.wind ?? 5) / 150)) + 40) % 26 - 13; });
      if (this.snowflakes.visible) { const attr = this.snowflakes.geometry.getAttribute('position'); for (let i = 0; i < attr.count; i++) { attr.setY(i, ((i / 13 - elapsed * 0.7) % 14 + 14) % 14); attr.setX(i, Math.sin(i * 4.12) * 11 + Math.sin(elapsed * 0.3 + i) * 0.3); } attr.needsUpdate = true; }
    }
    this.life.update(elapsed, (this.view?.weather.rain ?? 0) > 0.4, this.lowMotion);
    if (this.fallingLeaves.visible) {
      const time = this.lowMotion ? 0 : elapsed;
      for (let i = 0; i < 42; i++) {
        const phase = ((time * (0.1 + i % 4 * 0.012) + i * 0.31) % 1 + 1) % 1;
        this.d.position.set(-6.8 + Math.sin(i * 8.1) * 1.5 + phase * 1.2 + Math.sin(time + i) * 0.25, 0.22 + (1 - phase) * (3.3 + i % 3 * 0.5), 5.25 + Math.cos(i * 4.9) * 1.65 + Math.sin(time * 0.6 + i) * 0.4);
        this.d.rotation.set(time * 1.1 + i, time * 0.7 + i, Math.sin(time + i) * 0.8); this.d.updateMatrix(); this.fallingLeaves.setMatrixAt(i, this.d.matrix);
      }
      this.fallingLeaves.instanceMatrix.needsUpdate = true; this.d.rotation.set(0, 0, 0);
    }
    const width = this.host.clientWidth, height = this.host.clientHeight;
    const labelInset = Math.max(12, 12 - this.host.offsetLeft);
    const compass = this.host.parentElement?.querySelector<HTMLElement>('.compass div');
    if (compass) { const center = V(0, 0, 0).project(this.camera), north = V(-1, 0, 0).project(this.camera); compass.style.transform = `rotate(${Math.atan2(north.x - center.x, north.y - center.y)}rad)`; }
    const labelRects: { x: number; y: number; w: number; h: number }[] = [];
    const sceneTools = this.host.parentElement?.querySelector<HTMLElement>('.scene-tools');
    if (sceneTools) labelRects.push({ x: sceneTools.offsetLeft - this.host.offsetLeft, y: sceneTools.offsetTop - this.host.offsetTop, w: sceneTools.offsetWidth, h: sceneTools.offsetHeight });
    for (const label of [...this.labels, ...this.indoorLabels]) {
      const point = label.anchor.clone().project(this.camera);
      const anchorX = (point.x + 1) * width / 2, anchorY = (1 - point.y) * height / 2;
      const hidden = ('appliance' in label ? !this.energyView : this.energyView && (label.asset === 'zap' || label.asset === 'grid'))
        || point.z > 1 || anchorX < 0 || anchorX > width || anchorY < 0 || anchorY > height;
      const w = label.node.offsetWidth, h = label.node.offsetHeight;
      let x = anchorX - w / 2, y = anchorY - h;
      let placed = false;
      if (!hidden) {
        const minY = width < 600 ? 55 : 100, maxY = height - h - 85;
        const xs = [x, labelInset, width - w - labelInset, ...labelRects.flatMap(r => [r.x - w - 8, r.x + r.w + 8])];
        const ys = [y, minY, maxY, ...labelRects.flatMap(r => [r.y - h - 8, r.y + r.h + 8])];
        const candidates = xs.flatMap(xx => ys.map(yy => [clamp(xx, labelInset, width - w - labelInset), clamp(yy, minY, maxY)]));
        candidates.sort((a, b) => (a[0] - x) ** 2 + (a[1] - y) ** 2 - (b[0] - x) ** 2 - (b[1] - y) ** 2);
        for (const [xx, yy] of candidates) {
          if (!labelRects.some(r => xx < r.x + r.w + 5 && xx + w + 5 > r.x && yy < r.y + r.h + 5 && yy + h + 5 > r.y)) { x = xx; y = yy; placed = true; break; }
        }
        if (placed) labelRects.push({ x, y, w, h });
      }
      label.node.style.transform = `translate(${x}px, ${y}px)`;
      label.node.style.visibility = placed ? 'visible' : 'hidden';
      const leader = this.labelLeaders.get(label.node)!;
      leader.style.visibility = placed ? 'visible' : 'hidden';
      if (placed) leader.setAttribute('d', `M ${anchorX} ${anchorY} L ${clamp(anchorX, x, x + w)} ${clamp(anchorY, y, y + h)}`);
    }
    // The sky follows camera rotation only: no parallax or size change when
    // moving around the house. Draw it first so the house and clouds occlude it.
    this.skyCamera.quaternion.copy(this.camera.quaternion);
    this.renderer.clear();
    this.renderer.render(this.sky, this.skyCamera);
    this.renderer.clearDepth();
    this.renderer.render(this.scene, this.camera); this.frameId = requestAnimationFrame(this.draw);
  };
  dispose() {
    this.disposed = true; cancelAnimationFrame(this.frameId); this.resizeObserver.disconnect(); this.visibilityObserver.disconnect(); this.controls.dispose();
    this.scene.traverse(object => { if (object instanceof THREE.Mesh || object instanceof THREE.Points || object instanceof THREE.LineSegments) { object.geometry.dispose(); (Array.isArray(object.material) ? object.material : [object.material]).forEach(m => m.dispose()); } if (object instanceof THREE.Sprite) { object.material.map?.dispose(); object.material.dispose(); } });
    this.sky.traverse(object => { if (object instanceof THREE.Mesh) { object.geometry.dispose(); (object.material as THREE.Material).dispose(); } if (object instanceof THREE.Sprite) { object.material.map?.dispose(); object.material.dispose(); } });
    this.scene.environment?.dispose(); this.renderer.dispose(); this.renderer.domElement.remove(); this.leaderLayer.remove(); [...this.labels, ...this.indoorLabels].forEach(l => l.node.remove());
  }
}

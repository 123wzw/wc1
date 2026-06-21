(function() {
  'use strict';

  const COLORS = {
    bg: 0x0a0a0f,
    grid: 0x2a2a3a,
    axis: 0x3a3a4a,
    laser: 0xff2222
  };

  const MAX_STROKE_POINTS = 1000;
  const STORAGE_KEY = 'whiteboard_local_cache';
  const RADIAL_SEGMENTS = 12;
  const BASE_GRADIENT_SPEED = 0.8;

  const state = {
    clientId: null,
    ws: null,
    connected: false,
    serverVersion: 0,
    localVersion: 0,
    expectedSeq: 0,
    tool: 'pen',
    color: '#ff4444',
    size: 0.1,
    isDrawing: false,
    currentStroke: null,
    currentPoints: [],
    currentStrokeMeta: null,
    objectIdCounter: 0,
    sceneObjects: new Map(),
    remoteCursors: new Map(),
    remoteStrokes: new Map(),
    remoteLasers: new Map(),
    messageQueue: new Map(),
    isProcessingQueue: false,
    gradientEnabled: false,
    gradientStart: '#ff4444',
    gradientEnd: '#4488ff',
    shiftPressed: false,
    laserActive: false,
    localLaserMesh: null,
    lastLaserSend: 0,
    lastPointTime: 0,
    lastPointPosition: null
  };

  let scene, camera, renderer, raycaster, mouse;
  let drawPlane, groundGrid;

  const controlsState = {
    enabled: true,
    target: new THREE.Vector3(0, 0, 0),
    spherical: new THREE.Spherical(12, Math.PI / 3, Math.PI / 4),
    sphericalDelta: new THREE.Spherical(0, 0, 0),
    scale: 1,
    panOffset: new THREE.Vector3(),
    isDragging: false,
    dragButton: -1,
    prevMouse: new THREE.Vector2(),
    rotateSpeed: 0.005,
    panSpeed: 0.01,
    zoomSpeed: 0.001,
    minDistance: 2,
    maxDistance: 50
  };

  const tmpColorA = new THREE.Color();
  const tmpColorB = new THREE.Color();
  const tmpVec = new THREE.Vector3();

  function init() {
    initThree();
    initControls();
    initToolbar();
    initLaserMesh();
    initKeyboard();
    loadLocalCache();
    initWebSocket();
    animate();
  }

  function initThree() {
    const container = document.getElementById('canvas-container');

    scene = new THREE.Scene();
    scene.background = new THREE.Color(COLORS.bg);
    scene.fog = new THREE.Fog(COLORS.bg, 30, 80);

    camera = new THREE.PerspectiveCamera(
      60,
      window.innerWidth / window.innerHeight,
      0.1,
      1000
    );
    updateCameraPosition();

    renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance'
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.2;
    container.appendChild(renderer.domElement);

    raycaster = new THREE.Raycaster();
    mouse = new THREE.Vector2();

    const ambientLight = new THREE.AmbientLight(0xffffff, 0.4);
    scene.add(ambientLight);

    const dirLight = new THREE.DirectionalLight(0xffffff, 0.8);
    dirLight.position.set(10, 20, 10);
    dirLight.castShadow = true;
    dirLight.shadow.mapSize.width = 2048;
    dirLight.shadow.mapSize.height = 2048;
    dirLight.shadow.camera.near = 0.5;
    dirLight.shadow.camera.far = 100;
    dirLight.shadow.camera.left = -25;
    dirLight.shadow.camera.right = 25;
    dirLight.shadow.camera.top = 25;
    dirLight.shadow.camera.bottom = -25;
    scene.add(dirLight);

    const fillLight = new THREE.DirectionalLight(0x8888ff, 0.3);
    fillLight.position.set(-10, 5, -10);
    scene.add(fillLight);

    groundGrid = new THREE.GridHelper(40, 40, COLORS.grid, COLORS.grid);
    groundGrid.position.y = -0.001;
    groundGrid.material.opacity = 0.5;
    groundGrid.material.transparent = true;
    scene.add(groundGrid);

    drawPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(100, 100),
      new THREE.MeshBasicMaterial({ visible: false })
    );
    drawPlane.rotation.x = -Math.PI / 2;
    scene.add(drawPlane);

    const axesHelper = new THREE.AxesHelper(1.5);
    axesHelper.position.set(-18, 0.01, -18);
    scene.add(axesHelper);

    window.addEventListener('resize', onWindowResize);
    const canvas = renderer.domElement;
    canvas.addEventListener('mousedown', onMouseDown);
    canvas.addEventListener('mousemove', onMouseMove);
    canvas.addEventListener('mouseup', onMouseUp);
    canvas.addEventListener('mouseleave', onMouseUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  function initLaserMesh() {
    const group = new THREE.Group();

    const core = new THREE.Mesh(
      new THREE.SphereGeometry(0.04, 24, 24),
      new THREE.MeshBasicMaterial({ color: 0xffffff })
    );
    group.add(core);

    const glow = new THREE.Mesh(
      new THREE.SphereGeometry(0.12, 32, 32),
      new THREE.MeshBasicMaterial({
        color: COLORS.laser,
        transparent: true,
        opacity: 0.6,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    group.add(glow);

    const outerGlow = new THREE.Mesh(
      new THREE.RingGeometry(0.15, 0.25, 48),
      new THREE.MeshBasicMaterial({
        color: COLORS.laser,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.5,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    outerGlow.rotation.x = -Math.PI / 2;
    outerGlow.position.y = 0.001;
    group.add(outerGlow);

    const light = new THREE.PointLight(COLORS.laser, 1.5, 4, 2);
    group.add(light);

    group.visible = false;
    scene.add(group);
    state.localLaserMesh = group;
  }

  function initKeyboard() {
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Shift' && !state.shiftPressed) {
        state.shiftPressed = true;
        setLaserActive(true);
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.key === 'Shift') {
        state.shiftPressed = false;
        setLaserActive(false);
      }
    });

    window.addEventListener('blur', () => {
      state.shiftPressed = false;
      setLaserActive(false);
    });
  }

  function setLaserActive(active) {
    state.laserActive = active;
    document.getElementById('laserBtn').classList.toggle('active', active);
    if (state.localLaserMesh) {
      state.localLaserMesh.visible = active;
    }
    if (!active) {
      sendMessage({ type: 'laserOff' });
    }
  }

  function updateCameraPosition() {
    const offset = new THREE.Vector3();
    offset.setFromSpherical(controlsState.spherical);
    camera.position.copy(controlsState.target).add(offset).add(controlsState.panOffset);
    camera.lookAt(controlsState.target.clone().add(controlsState.panOffset));
  }

  function initControls() {
    controlsState.spherical.radius = 12;
    controlsState.spherical.phi = Math.PI / 3;
    controlsState.spherical.theta = Math.PI / 4;
    updateCameraPosition();
  }

  function onWindowResize() {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  }

  function onMouseDown(e) {
    if (e.button === 0 && state.tool !== 'pen') {
      handleGeometryPlace(e);
      return;
    }

    controlsState.isDragging = true;
    controlsState.dragButton = e.button;
    controlsState.prevMouse.set(e.clientX, e.clientY);

    if (e.button === 0 && state.tool === 'pen' && !state.shiftPressed) {
      startDrawing(e);
    }
  }

  function onMouseMove(e) {
    if (controlsState.isDragging) {
      const deltaX = e.clientX - controlsState.prevMouse.x;
      const deltaY = e.clientY - controlsState.prevMouse.y;

      if (controlsState.dragButton === 2) {
        controlsState.sphericalDelta.theta -= deltaX * controlsState.rotateSpeed;
        controlsState.sphericalDelta.phi -= deltaY * controlsState.rotateSpeed;
      } else if (controlsState.dragButton === 1) {
        const panX = -deltaX * controlsState.panSpeed * controlsState.spherical.radius * 0.1;
        const panY = deltaY * controlsState.panSpeed * controlsState.spherical.radius * 0.1;
        const right = new THREE.Vector3();
        const up = new THREE.Vector3(0, 1, 0);
        camera.getWorldDirection(right);
        right.cross(up).normalize();
        controlsState.panOffset.addScaledVector(right, panX);
        controlsState.panOffset.y += panY;
      }

      controlsState.prevMouse.set(e.clientX, e.clientY);
    }

    if (state.isDrawing && state.tool === 'pen' && !state.shiftPressed) {
      continueDrawing(e);
    }

    if (state.laserActive) {
      updateLocalLaser(e);
    }

    sendCursorPosition(e);
  }

  function onMouseUp(e) {
    if (controlsState.isDragging && controlsState.dragButton === 0 && state.tool === 'pen' && !state.shiftPressed) {
      endDrawing();
    }
    controlsState.isDragging = false;
    controlsState.dragButton = -1;
  }

  function onWheel(e) {
    e.preventDefault();
    const delta = -e.deltaY * controlsState.zoomSpeed;
    controlsState.scale *= Math.pow(0.95, -delta * 100);
    controlsState.scale = Math.max(0.1, Math.min(10, controlsState.scale));
  }

  function updateControls() {
    controlsState.spherical.theta += controlsState.sphericalDelta.theta;
    controlsState.spherical.phi += controlsState.sphericalDelta.phi;
    controlsState.spherical.phi = Math.max(0.05, Math.min(Math.PI - 0.05, controlsState.spherical.phi));
    controlsState.spherical.radius = Math.max(
      controlsState.minDistance,
      Math.min(controlsState.maxDistance, controlsState.spherical.radius / controlsState.scale)
    );

    controlsState.sphericalDelta.set(0, 0, 0);
    controlsState.scale = 1;

    updateCameraPosition();
  }

  function getIntersectionPoint(e) {
    const rect = renderer.domElement.getBoundingClientRect();
    mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

    raycaster.setFromCamera(mouse, camera);
    const intersects = raycaster.intersectObject(drawPlane);
    return intersects.length > 0 ? intersects[0].point : null;
  }

  function updateLocalLaser(e) {
    const point = getIntersectionPoint(e);
    if (!point) return;

    state.localLaserMesh.position.set(point.x, point.y + 0.01, point.z);

    const now = Date.now();
    if (now - state.lastLaserSend < 16) return;
    state.lastLaserSend = now;

    sendMessage({
      type: 'laser',
      position: pointToArray(point)
    });
  }

  function generateObjectId() {
    const prefix = state.clientId ? `${state.clientId}` : 'local';
    return `obj_${prefix}_${Date.now()}_${(++state.objectIdCounter)}`;
  }

  function computeSpeedFactor(distance, deltaMs) {
    if (deltaMs <= 0 || distance <= 0) return 1;
    const speed = distance / (deltaMs / 1000);
    const factor = BASE_GRADIENT_SPEED / Math.max(speed, 0.05);
    return Math.max(0.2, Math.min(3.0, factor));
  }

  function lerpColor(startHex, endHex, t, target) {
    tmpColorA.set(startHex);
    tmpColorB.set(endHex);
    t = Math.max(0, Math.min(1, t));
    target.setRGB(
      tmpColorA.r + (tmpColorB.r - tmpColorA.r) * t,
      tmpColorA.g + (tmpColorB.g - tmpColorA.g) * t,
      tmpColorA.b + (tmpColorB.b - tmpColorA.b) * t
    );
  }

  function computeGradientT(meta, pointIndex) {
    if (!meta || !meta.weightedLengths || meta.weightedLengths.length === 0) return 0;
    if (meta.totalWeighted <= 0) return pointIndex / Math.max(1, meta.weightedLengths.length - 1);
    const t = meta.weightedLengths[pointIndex] / meta.totalWeighted;
    return Math.max(0, Math.min(1, t));
  }

  function startDrawing(e) {
    const point = getIntersectionPoint(e);
    if (!point) return;

    state.isDrawing = true;
    state.currentPoints = [point.clone()];
    state.lastPointTime = performance.now();
    state.lastPointPosition = point.clone();

    const meta = {
      isGradient: state.gradientEnabled,
      startColor: state.gradientEnabled ? state.gradientStart : state.color,
      endColor: state.gradientEnabled ? state.gradientEnd : state.color,
      distances: [0],
      weightedLengths: [0],
      totalWeighted: 0,
      lastTime: state.lastPointTime,
      lastPos: point.clone()
    };
    state.currentStrokeMeta = meta;

    const strokeId = generateObjectId();

    if (state.gradientEnabled) {
      state.currentStroke = createProceduralGradientStroke(
        meta.startColor, meta.endColor, state.size, strokeId
      );
    } else {
      state.currentStroke = createStrokeMesh(state.currentPoints, state.color, state.size);
    }
    state.currentStroke.userData.strokeId = strokeId;
    scene.add(state.currentStroke);

    sendMessage({
      type: 'drawStart',
      strokeId: strokeId,
      color: state.color,
      size: state.size,
      point: pointToArray(point),
      meta: {
        isGradient: meta.isGradient,
        startColor: meta.startColor,
        endColor: meta.endColor
      }
    });
  }

  function continueDrawing(e) {
    const point = getIntersectionPoint(e);
    if (!point) return;

    const lastPoint = state.currentPoints[state.currentPoints.length - 1];
    if (point.distanceTo(lastPoint) < 0.02) return;

    const now = performance.now();
    const meta = state.currentStrokeMeta;

    if (meta.isGradient && state.currentPoints.length >= 1) {
      const segDist = lastPoint.distanceTo(point);
      const deltaT = now - meta.lastTime;
      const factor = computeSpeedFactor(segDist, deltaT);
      const weighted = meta.weightedLengths[meta.weightedLengths.length - 1] + segDist * factor;
      meta.distances.push(segDist);
      meta.weightedLengths.push(weighted);
      meta.totalWeighted = weighted;
      meta.lastTime = now;
      meta.lastPos = point.clone();
    }

    state.currentPoints.push(point.clone());

    if (state.gradientEnabled && state.currentStroke.userData.isProcedural) {
      updateProceduralGradientStroke(state.currentStroke, point.clone(), state.currentPoints.length - 1, meta);
    } else {
      updateStrokeMesh(state.currentStroke, state.currentPoints, state.color, state.size);
    }

    sendMessage({
      type: 'drawContinue',
      strokeId: state.currentStroke.userData.strokeId,
      point: pointToArray(point)
    });
  }

  function endDrawing() {
    if (!state.isDrawing || !state.currentStroke) return;

    state.isDrawing = false;

    if (state.currentPoints.length < 2) {
      scene.remove(state.currentStroke);
      disposeMesh(state.currentStroke);
      state.currentStroke = null;
      state.currentPoints = [];
      state.currentStrokeMeta = null;
      return;
    }

    const meta = state.currentStrokeMeta;

    let finalMesh;
    if (state.gradientEnabled && state.currentStroke.userData.isProcedural) {
      finalMesh = finalizeProceduralGradientStroke(state.currentStroke, state.currentPoints, meta);
    } else {
      finalMesh = state.currentStroke;
    }

    if (!finalMesh) {
      state.currentStroke = null;
      state.currentPoints = [];
      state.currentStrokeMeta = null;
      return;
    }

    const strokeData = {
      id: state.currentStroke.userData.strokeId,
      type: 'stroke',
      color: state.color,
      size: state.size,
      points: state.currentPoints.map(pointToArray),
      completed: true,
      isGradient: meta.isGradient,
      startColor: meta.startColor,
      endColor: meta.endColor,
      distances: meta.distances,
      weightedLengths: meta.weightedLengths,
      totalWeighted: meta.totalWeighted
    };
    state.sceneObjects.set(strokeData.id, { data: strokeData, mesh: finalMesh });

    sendMessage({
      type: 'drawEnd',
      strokeId: strokeData.id,
      object: strokeData
    });

    saveLocalCache();

    state.currentStroke = null;
    state.currentPoints = [];
    state.currentStrokeMeta = null;
  }

  function createStrokeMesh(points, color, size) {
    if (points.length < 2) {
      const geo = new THREE.SphereGeometry(size / 2, 16, 16);
      const mat = new THREE.MeshStandardMaterial({
        color: color,
        roughness: 0.5,
        metalness: 0.1,
        emissive: color,
        emissiveIntensity: 0.15
      });
      const sphere = new THREE.Mesh(geo, mat);
      if (points.length > 0) sphere.position.copy(points[0]);
      sphere.castShadow = true;
      return sphere;
    }

    const curve = new THREE.CatmullRomCurve3(points);
    const tubeGeo = new THREE.TubeGeometry(curve, Math.max(points.length * 2, 8), size / 2, RADIAL_SEGMENTS, false);
    const mat = new THREE.MeshStandardMaterial({
      color: color,
      roughness: 0.5,
      metalness: 0.1,
      emissive: color,
      emissiveIntensity: 0.15
    });
    const tube = new THREE.Mesh(tubeGeo, mat);
    tube.castShadow = true;
    return tube;
  }

  function createGradientStrokeMesh(points, meta, size) {
    if (points.length < 2) {
      return createStrokeMesh(points, meta.startColor, size);
    }

    const tubularSegments = Math.max(points.length * 2, 8);
    const curve = new THREE.CatmullRomCurve3(points);
    const tubeGeo = new THREE.TubeGeometry(curve, tubularSegments, size / 2, RADIAL_SEGMENTS, false);

    buildGradientVertexColors(tubeGeo, tubularSegments, points, meta);

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.5,
      metalness: 0.1,
      emissive: 0x000000,
      emissiveIntensity: 0,
      flatShading: false
    });
    const tube = new THREE.Mesh(tubeGeo, mat);
    tube.castShadow = true;
    return tube;
  }

  function buildGradientVertexColors(geometry, tubularSegments, points, meta) {
    const colorArr = new Float32Array(geometry.attributes.position.count * 3);
    const ringCount = RADIAL_SEGMENTS + 1;

    for (let i = 0; i <= tubularSegments; i++) {
      const pointT = i / tubularSegments;
      const pointIdx = Math.min(Math.floor(pointT * (points.length - 1)), points.length - 1);
      const colorT = meta && meta.weightedLengths
        ? computeGradientT(meta, pointIdx)
        : pointT;

      const color = tmpColorA.set(0xff0000);
      lerpColor(meta.startColor, meta.endColor, colorT, color);

      for (let j = 0; j <= RADIAL_SEGMENTS; j++) {
        const idx = (i * ringCount + j) * 3;
        colorArr[idx] = color.r;
        colorArr[idx + 1] = color.g;
        colorArr[idx + 2] = color.b;
      }
    }

    geometry.setAttribute('color', new THREE.BufferAttribute(colorArr, 3));
  }

  function createProceduralGradientStroke(startHex, endHex, size, strokeId) {
    const dummyPoints = [];
    for (let i = 0; i < MAX_STROKE_POINTS; i++) {
      dummyPoints.push(new THREE.Vector3(0, 0, 0));
    }
    const curve = new THREE.CatmullRomCurve3(dummyPoints);
    const maxTubular = MAX_STROKE_POINTS * 2;
    const tubeGeo = new THREE.TubeGeometry(curve, maxTubular, size / 2, RADIAL_SEGMENTS, false);

    const totalVerts = tubeGeo.attributes.position.count;
    const colorArr = new Float32Array(totalVerts * 3);
    tubeGeo.setAttribute('color', new THREE.BufferAttribute(colorArr, 3));

    tubeGeo.attributes.position.setUsage(THREE.DynamicDrawUsage);
    tubeGeo.attributes.color.setUsage(THREE.DynamicDrawUsage);
    if (tubeGeo.attributes.normal) {
      tubeGeo.attributes.normal.setUsage(THREE.DynamicDrawUsage);
    }
    if (tubeGeo.attributes.uv) {
      tubeGeo.attributes.uv.setUsage(THREE.DynamicDrawUsage);
    }

    tubeGeo.setDrawRange(0, 0);

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.5,
      metalness: 0.1,
      emissive: 0x000000,
      emissiveIntensity: 0,
      flatShading: false
    });

    const tube = new THREE.Mesh(tubeGeo, mat);
    tube.castShadow = true;
    tube.frustumCulled = false;
    tube.visible = false;
    tube.userData.isProcedural = true;
    tube.userData.proceduralPoints = [];
    tube.userData.proceduralSize = size;
    tube.userData.proceduralStartHex = startHex;
    tube.userData.proceduralEndHex = endHex;
    tube.userData.strokeId = strokeId;

    return tube;
  }

  function updateProceduralGradientStroke(mesh, newPoint, newPointIndex, meta) {
    const points = mesh.userData.proceduralPoints;
    points.push(newPoint.clone());
    if (points.length > MAX_STROKE_POINTS) points.shift();
    mesh.userData.proceduralPoints = points;

    if (points.length < 2) {
      mesh.position.copy(newPoint);
      return;
    }

    const radius = mesh.userData.proceduralSize / 2;
    const tubularSegments = Math.min(points.length * 2, MAX_STROKE_POINTS * 2);
    const ringCount = RADIAL_SEGMENTS + 1;

    const curve = new THREE.CatmullRomCurve3(points);
    const frames = curve.computeFrenetFrames(tubularSegments, false);

    const geo = mesh.geometry;
    const posArr = geo.attributes.position.array;
    const normArr = geo.attributes.normal.array;
    const uvArr = geo.attributes.uv.array;
    const colorArr = geo.attributes.color.array;

    const startColor = mesh.userData.proceduralStartHex;
    const endColor = mesh.userData.proceduralEndHex;
    const workingColor = new THREE.Color();

    for (let i = 0; i <= tubularSegments; i++) {
      const t = i / tubularSegments;
      const P = curve.getPointAt(t);
      const N = frames.normals[i];
      const B = frames.binormals[i];

      const pointIdx = Math.min(Math.floor(t * (points.length - 1)), points.length - 1);
      const colorT = computeGradientT(meta, pointIdx);
      lerpColor(startColor, endHex, colorT, workingColor);

      for (let j = 0; j <= RADIAL_SEGMENTS; j++) {
        const v = (j / RADIAL_SEGMENTS) * Math.PI * 2;
        const sin = Math.sin(v);
        const cos = Math.cos(v);

        const nx = cos * N.x + sin * B.x;
        const ny = cos * N.y + sin * B.y;
        const nz = cos * N.z + sin * B.z;

        const idx = (i * ringCount + j) * 3;
        posArr[idx] = P.x + radius * nx;
        posArr[idx + 1] = P.y + radius * ny;
        posArr[idx + 2] = P.z + radius * nz;

        normArr[idx] = nx;
        normArr[idx + 1] = ny;
        normArr[idx + 2] = nz;

        const uvIdx = (i * ringCount + j) * 2;
        uvArr[uvIdx] = t;
        uvArr[uvIdx + 1] = j / RADIAL_SEGMENTS;

        colorArr[idx] = workingColor.r;
        colorArr[idx + 1] = workingColor.g;
        colorArr[idx + 2] = workingColor.b;
      }
    }

    const indexCount = tubularSegments * RADIAL_SEGMENTS * 6;
    geo.setDrawRange(0, indexCount);
    geo.attributes.position.needsUpdate = true;
    geo.attributes.normal.needsUpdate = true;
    geo.attributes.uv.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    geo.computeBoundingBox();

    mesh.visible = true;
  }

  function finalizeProceduralGradientStroke(mesh, points, meta) {
    if (points.length < 2) return null;

    const startHex = mesh.userData.proceduralStartHex;
    const endHex = mesh.userData.proceduralEndHex;
    const size = mesh.userData.proceduralSize;
    const strokeId = mesh.userData.strokeId;

    const finalMeta = {
      isGradient: true,
      startColor: startHex,
      endColor: endHex,
      distances: meta.distances,
      weightedLengths: meta.weightedLengths,
      totalWeighted: meta.totalWeighted
    };

    const finalMesh = createGradientStrokeMesh(points, finalMeta, size);
    finalMesh.userData.strokeId = strokeId;

    scene.remove(mesh);
    disposeMesh(mesh);
    scene.add(finalMesh);

    return finalMesh;
  }

  function updateStrokeMesh(mesh, points, color, size) {
    if (points.length < 2) {
      if (points.length === 1) {
        mesh.position.copy(points[0]);
      }
      return;
    }

    const newMesh = createStrokeMesh(points, color, size);
    newMesh.userData.strokeId = mesh.userData.strokeId;
    const parent = mesh.parent;
    const idx = parent ? parent.children.indexOf(mesh) : -1;

    if (parent && idx !== -1) {
      parent.remove(mesh);
      disposeMesh(mesh);
      parent.children.splice(idx, 0, newMesh);
    } else {
      scene.remove(mesh);
      disposeMesh(mesh);
      scene.add(newMesh);
    }

    state.currentStroke = newMesh;
  }

  function handleGeometryPlace(e) {
    const point = getIntersectionPoint(e);
    if (!point) return;

    const finalColor = state.gradientEnabled ? state.gradientStart : state.color;

    const geomData = {
      id: generateObjectId(),
      type: 'geometry',
      shape: state.tool,
      position: pointToArray(point),
      color: finalColor,
      size: state.size,
      rotation: [0, Math.random() * Math.PI * 2, 0],
      completed: true
    };

    const mesh = createGeometryMesh(geomData);
    scene.add(mesh);
    state.sceneObjects.set(geomData.id, { data: geomData, mesh: mesh });

    sendMessage({
      type: 'addGeometry',
      object: geomData
    });

    saveLocalCache();
  }

  function createGeometryMesh(data) {
    let geometry;
    const s = data.size * 2;

    switch (data.shape) {
      case 'cube':
        geometry = new THREE.BoxGeometry(s, s, s);
        break;
      case 'sphere':
        geometry = new THREE.SphereGeometry(s / 2, 32, 32);
        break;
      case 'cylinder':
        geometry = new THREE.CylinderGeometry(s / 2, s / 2, s, 32);
        break;
      case 'cone':
        geometry = new THREE.ConeGeometry(s / 2, s, 32);
        break;
      default:
        geometry = new THREE.BoxGeometry(s, s, s);
    }

    const material = new THREE.MeshStandardMaterial({
      color: data.color,
      roughness: 0.4,
      metalness: 0.2,
      emissive: data.color,
      emissiveIntensity: 0.1
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(data.position[0], data.position[1], data.position[2]);
    mesh.rotation.set(data.rotation[0], data.rotation[1], data.rotation[2]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(geometry),
      new THREE.LineBasicMaterial({ color: 0x000000, opacity: 0.3, transparent: true })
    );
    mesh.add(edges);

    mesh.userData.geomId = data.id;
    return mesh;
  }

  function disposeMesh(mesh) {
    if (!mesh) return;
    mesh.traverse((child) => {
      if (child.geometry) child.geometry.dispose();
      if (child.material) {
        if (Array.isArray(child.material)) {
          child.material.forEach((m) => m.dispose());
        } else {
          child.material.dispose();
        }
      }
    });
  }

  function clearScene() {
    for (const [id, { mesh }] of state.sceneObjects) {
      scene.remove(mesh);
      disposeMesh(mesh);
    }
    state.sceneObjects.clear();

    for (const [id, mesh] of state.remoteStrokes) {
      scene.remove(mesh);
      disposeMesh(mesh);
    }
    state.remoteStrokes.clear();

    saveLocalCache();
  }

  function pointToArray(p) {
    return [Math.round(p.x * 1000) / 1000, Math.round(p.y * 1000) / 1000, Math.round(p.z * 1000) / 1000];
  }

  function arrayToPoint(arr) {
    return new THREE.Vector3(arr[0], arr[1], arr[2]);
  }

  function saveLocalCache() {
    try {
      const cache = {
        version: state.localVersion,
        state: Array.from(state.sceneObjects.entries()).map(([id, { data }]) => data)
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));
    } catch (e) {
      console.warn('保存本地缓存失败:', e.message);
    }
  }

  function loadLocalCache() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const cache = JSON.parse(raw);
      state.localVersion = cache.version || 0;
      return cache;
    } catch (e) {
      console.warn('加载本地缓存失败:', e.message);
      return null;
    }
  }

  function initToolbar() {
    document.querySelectorAll('.tool-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.id === 'laserBtn') {
          setLaserActive(!state.laserActive);
          return;
        }
        document.querySelectorAll('.tool-btn').forEach((b) => {
          if (b.id !== 'laserBtn') b.classList.remove('active');
        });
        btn.classList.add('active');
        state.tool = btn.dataset.tool;
      });
    });

    const colorPicker = document.getElementById('colorPicker');
    colorPicker.addEventListener('input', (e) => {
      state.color = e.target.value;
      updateActiveColorSwatch();
    });

    document.querySelectorAll('.color-swatch').forEach((swatch) => {
      swatch.addEventListener('click', () => {
        state.color = swatch.dataset.color;
        colorPicker.value = state.color;
        updateActiveColorSwatch();
      });
    });
    updateActiveColorSwatch();

    const sizeSlider = document.getElementById('sizeSlider');
    const sizeValue = document.getElementById('sizeValue');
    sizeSlider.addEventListener('input', (e) => {
      state.size = parseFloat(e.target.value);
      sizeValue.textContent = state.size.toFixed(2);
    });

    const gradToggle = document.getElementById('gradientToggle');
    const gradStart = document.getElementById('gradientStart');
    const gradEnd = document.getElementById('gradientEnd');

    gradToggle.addEventListener('change', (e) => {
      state.gradientEnabled = e.target.checked;
    });

    gradStart.addEventListener('input', (e) => {
      state.gradientStart = e.target.value;
    });

    gradEnd.addEventListener('input', (e) => {
      state.gradientEnd = e.target.value;
    });

    document.getElementById('clearBtn').addEventListener('click', () => {
      if (confirm('确定要清除整个画布吗？此操作不可撤销。')) {
        clearScene();
        sendMessage({ type: 'clear' });
      }
    });
  }

  function updateActiveColorSwatch() {
    document.querySelectorAll('.color-swatch').forEach((swatch) => {
      swatch.classList.toggle('active', swatch.dataset.color.toLowerCase() === state.color.toLowerCase());
    });
  }

  function initWebSocket() {
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${location.host}`;
    state.ws = new WebSocket(wsUrl);

    state.ws.onopen = () => {
      state.connected = true;
      updateConnectionStatus(true);
      console.log('WebSocket connected');

      if (state.clientId !== null && state.localVersion > state.serverVersion) {
        sendMessage({ type: 'syncRequest' });
      }
    };

    state.ws.onclose = () => {
      state.connected = false;
      updateConnectionStatus(false);
      console.log('WebSocket disconnected. Reconnecting in 3s...');
      state.expectedSeq = 0;
      state.messageQueue.clear();
      setTimeout(initWebSocket, 3000);
    };

    state.ws.onerror = (err) => {
      console.error('WebSocket error:', err);
    };

    state.ws.onmessage = (event) => {
      let data;
      try {
        data = JSON.parse(event.data);
      } catch (e) {
        console.error('Invalid WS message:', e);
        return;
      }
      enqueueMessage(data);
    };
  }

  function updateConnectionStatus(connected) {
    const indicator = document.getElementById('statusIndicator');
    const text = document.getElementById('statusText');
    indicator.classList.toggle('connected', connected);
    indicator.classList.toggle('disconnected', !connected);
    text.textContent = connected ? '已连接' : '连接断开';
  }

  function sendMessage(data) {
    if (state.connected && state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify(data));
    }
  }

  function enqueueMessage(data) {
    if (data.seq !== undefined) {
      state.messageQueue.set(data.seq, data);
      processMessageQueue();
    } else {
      handleWSMessage(data);
    }
  }

  function processMessageQueue() {
    if (state.isProcessingQueue) return;
    state.isProcessingQueue = true;

    try {
      while (true) {
        const msg = state.messageQueue.get(state.expectedSeq);
        if (!msg) break;

        state.messageQueue.delete(state.expectedSeq);
        state.expectedSeq++;

        if (msg.version !== undefined && msg.version > state.serverVersion) {
          state.serverVersion = msg.version;
        }

        handleWSMessage(msg);
      }

      if (state.messageQueue.size > 100) {
        console.warn(`[!] 消息队列积压 ${state.messageQueue.size} 条，请求全量同步`);
        state.messageQueue.clear();
        state.expectedSeq = 0;
        sendMessage({ type: 'syncRequest' });
      }
    } finally {
      state.isProcessingQueue = false;
    }
  }

  function handleWSMessage(data) {
    if (data.clientId && data.clientId === state.clientId) return;

    switch (data.type) {
      case 'init': {
        state.clientId = data.clientId;
        state.serverVersion = data.version;
        state.expectedSeq = data.seq + 1;

        const localCache = loadLocalCache();
        if (localCache && data.version <= localCache.version) {
          console.log(`[i] 使用本地缓存 (v${localCache.version}), 服务端 v${data.version}`);
          loadState(localCache.state);
        } else {
          console.log(`[i] 使用服务端数据 (v${data.version})`);
          clearScene();
          loadState(data.state);
        }

        state.localVersion = state.serverVersion;
        document.getElementById('userCount').textContent = `在线: ${data.userCount}`;
        break;
      }

      case 'syncResponse': {
        state.serverVersion = data.version;
        state.expectedSeq = data.seq + 1;
        clearScene();
        loadState(data.state);
        state.localVersion = state.serverVersion;
        saveLocalCache();
        console.log(`[✓] 全量同步完成, v${data.version}`);
        break;
      }

      case 'userCount': {
        document.getElementById('userCount').textContent = `在线: ${data.userCount}`;
        break;
      }

      case 'drawStart': {
        handleRemoteDrawStart(data);
        break;
      }

      case 'drawContinue': {
        handleRemoteDrawContinue(data);
        break;
      }

      case 'drawEnd': {
        handleRemoteDrawEnd(data);
        break;
      }

      case 'addGeometry': {
        handleRemoteAddGeometry(data);
        break;
      }

      case 'clear': {
        clearScene();
        if (data.version !== undefined) {
          state.localVersion = data.version;
        }
        saveLocalCache();
        break;
      }

      case 'cursor': {
        handleRemoteCursor(data);
        break;
      }

      case 'cursorRemove': {
        handleRemoteCursorRemove(data);
        break;
      }

      case 'laser': {
        handleRemoteLaser(data);
        break;
      }

      case 'laserOff': {
        handleRemoteLaserOff(data);
        break;
      }
    }
  }

  function loadState(stateData) {
    for (const obj of stateData) {
      if (state.sceneObjects.has(obj.id)) continue;

      try {
        if (obj.type === 'stroke') {
          const points = obj.points.map(arrayToPoint);
          const meta = {
            isGradient: obj.isGradient || false,
            startColor: obj.startColor || obj.color,
            endColor: obj.endColor || obj.color,
            distances: obj.distances,
            weightedLengths: obj.weightedLengths,
            totalWeighted: obj.totalWeighted
          };
          let mesh;
          if (meta.isGradient) {
            mesh = createGradientStrokeMesh(points, meta, obj.size);
          } else {
            mesh = createStrokeMesh(points, obj.color, obj.size);
          }
          mesh.userData.strokeId = obj.id;
          scene.add(mesh);
          state.sceneObjects.set(obj.id, { data: obj, mesh: mesh });
        } else if (obj.type === 'geometry') {
          const mesh = createGeometryMesh(obj);
          scene.add(mesh);
          state.sceneObjects.set(obj.id, { data: obj, mesh: mesh });
        }
      } catch (e) {
        console.warn('加载对象失败:', obj.id, e.message);
      }
    }
  }

  function handleRemoteDrawStart(data) {
    if (state.remoteStrokes.has(data.strokeId)) {
      console.warn(`[!] 重复的 drawStart: ${data.strokeId}`);
      return;
    }

    const point = arrayToPoint(data.point);
    const meta = data.meta || {};
    const isGrad = meta.isGradient || false;
    const startColor = meta.startColor || data.color;
    const endColor = meta.endColor || data.color;

    let mesh;
    if (isGrad) {
      mesh = createProceduralGradientStroke(startColor, endColor, data.size, data.strokeId);
    } else {
      mesh = createProceduralStrokeMesh(data.color, data.size);
    }
    mesh.userData.strokeId = data.strokeId;
    mesh.userData.remotePoints = [point];
    mesh.userData.remoteColor = data.color;
    mesh.userData.remoteSize = data.size;
    mesh.userData.remoteIsGradient = isGrad;
    mesh.userData.remoteStartColor = startColor;
    mesh.userData.remoteEndColor = endColor;

    if (mesh.userData.isProcedural) {
      if (isGrad) {
        updateProceduralGradientStroke(mesh, point, 0, {
          weightedLengths: [0],
          totalWeighted: 0.0001
        });
      } else {
        updateProceduralStrokeMesh(mesh, point);
      }
    }

    scene.add(mesh);
    state.remoteStrokes.set(data.strokeId, mesh);
  }

  function handleRemoteDrawContinue(data) {
    const mesh = state.remoteStrokes.get(data.strokeId);
    if (!mesh) {
      console.warn(`[!] 收到 drawContinue 但未找到 stroke: ${data.strokeId}, 自动创建`);
      handleRemoteDrawStart({
        ...data,
        point: data.point
      });
      return;
    }

    const point = arrayToPoint(data.point);
    const pts = mesh.userData.remotePoints;
    pts.push(point);
    mesh.userData.remotePoints = pts;

    if (mesh.userData.isProcedural) {
      if (mesh.userData.remoteIsGradient) {
        const n = pts.length - 1;
        const dist = n > 0 ? (pts[n].distanceTo(pts[n - 1])) : 0;
        const prevWeight = n > 0 && mesh.userData.remoteWeighted
          ? mesh.userData.remoteWeighted[mesh.userData.remoteWeighted.length - 1]
          : 0;
        if (!mesh.userData.remoteWeighted) mesh.userData.remoteWeighted = [0];
        mesh.userData.remoteWeighted.push(prevWeight + dist * 0.8);
        const totalW = mesh.userData.remoteWeighted[mesh.userData.remoteWeighted.length - 1];

        updateProceduralGradientStroke(mesh, point, n, {
          weightedLengths: mesh.userData.remoteWeighted,
          totalWeighted: Math.max(totalW, 0.0001)
        });
      } else {
        updateProceduralStrokeMesh(mesh, point);
      }
    }
  }

  function handleRemoteDrawEnd(data) {
    const obj = data.object;
    if (!obj) return;

    let mesh = state.remoteStrokes.get(obj.id);

    if (mesh) {
      const points = obj.points.map(arrayToPoint);
      let finalMesh;

      if (obj.isGradient) {
        const meta = {
          isGradient: true,
          startColor: obj.startColor,
          endColor: obj.endColor,
          weightedLengths: obj.weightedLengths,
          totalWeighted: obj.totalWeighted
        };
        finalMesh = createGradientStrokeMesh(points, meta, obj.size);
      } else {
        finalMesh = createStrokeMesh(points, obj.color, obj.size);
      }

      if (finalMesh) {
        finalMesh.userData.strokeId = obj.id;
        scene.remove(mesh);
        disposeMesh(mesh);
        scene.add(finalMesh);
        state.sceneObjects.set(obj.id, { data: obj, mesh: finalMesh });
      }
      state.remoteStrokes.delete(obj.id);
    } else {
      const points = obj.points.map(arrayToPoint);
      let finalMesh;
      if (obj.isGradient) {
        const meta = {
          isGradient: true,
          startColor: obj.startColor,
          endColor: obj.endColor,
          weightedLengths: obj.weightedLengths,
          totalWeighted: obj.totalWeighted
        };
        finalMesh = createGradientStrokeMesh(points, meta, obj.size);
      } else {
        finalMesh = createStrokeMesh(points, obj.color, obj.size);
      }
      finalMesh.userData.strokeId = obj.id;
      scene.add(finalMesh);
      state.sceneObjects.set(obj.id, { data: obj, mesh: finalMesh });
    }

    if (data.version !== undefined) {
      state.localVersion = data.version;
    }
    saveLocalCache();
  }

  function handleRemoteAddGeometry(data) {
    if (!data.object) return;

    if (state.sceneObjects.has(data.object.id)) {
      console.warn(`[!] 重复的几何体 ID: ${data.object.id}`);
      return;
    }

    try {
      const mesh = createGeometryMesh(data.object);
      scene.add(mesh);
      state.sceneObjects.set(data.object.id, { data: data.object, mesh: mesh });

      if (data.version !== undefined) {
        state.localVersion = data.version;
      }
      saveLocalCache();
    } catch (e) {
      console.warn('创建远程几何体失败:', e.message);
    }
  }

  function handleRemoteCursor(data) {
    let cursor = state.remoteCursors.get(data.clientId);
    if (!cursor) {
      const color = intToHslColor(data.clientId);
      cursor = createRemoteCursor(color);
      state.remoteCursors.set(data.clientId, cursor);
      scene.add(cursor);
    }
    cursor.position.set(data.position[0], data.position[1] + 0.01, data.position[2]);
    cursor.visible = true;
  }

  function handleRemoteCursorRemove(data) {
    const cursor = state.remoteCursors.get(data.clientId);
    if (cursor) {
      scene.remove(cursor);
      disposeMesh(cursor);
      state.remoteCursors.delete(data.clientId);
    }
  }

  function handleRemoteLaser(data) {
    let laser = state.remoteLasers.get(data.clientId);
    if (!laser) {
      const color = intToHslColor(data.clientId);
      laser = createRemoteLaser(color);
      state.remoteLasers.set(data.clientId, laser);
      scene.add(laser);
    }
    laser.position.set(data.position[0], data.position[1] + 0.01, data.position[2]);
    laser.visible = true;

    clearTimeout(laser.userData.hideTimer);
    laser.userData.hideTimer = setTimeout(() => {
      if (laser) laser.visible = false;
    }, 800);
  }

  function handleRemoteLaserOff(data) {
    const laser = state.remoteLasers.get(data.clientId);
    if (laser) {
      laser.visible = false;
    }
  }

  function createRemoteLaser(baseColor) {
    const group = new THREE.Group();

    const core = new THREE.Mesh(
      new THREE.SphereGeometry(0.035, 20, 20),
      new THREE.MeshBasicMaterial({ color: 0xffffff })
    );
    group.add(core);

    const glow = new THREE.Mesh(
      new THREE.SphereGeometry(0.1, 24, 24),
      new THREE.MeshBasicMaterial({
        color: baseColor,
        transparent: true,
        opacity: 0.65,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    group.add(glow);

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.12, 0.2, 36),
      new THREE.MeshBasicMaterial({
        color: baseColor,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.5,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.001;
    group.add(ring);

    group.visible = false;
    return group;
  }

  function createProceduralStrokeMesh(color, size) {
    const dummyPoints = [];
    for (let i = 0; i < MAX_STROKE_POINTS; i++) {
      dummyPoints.push(new THREE.Vector3(0, 0, 0));
    }
    const curve = new THREE.CatmullRomCurve3(dummyPoints);
    const tubeGeo = new THREE.TubeGeometry(curve, MAX_STROKE_POINTS * 2, size / 2, RADIAL_SEGMENTS, false);
    const mat = new THREE.MeshStandardMaterial({
      color: color,
      roughness: 0.5,
      metalness: 0.1,
      emissive: color,
      emissiveIntensity: 0.15
    });
    const tube = new THREE.Mesh(tubeGeo, mat);
    tube.castShadow = true;
    tube.frustumCulled = false;
    tube.userData.isProcedural = true;
    tube.userData.proceduralPoints = [];
    tube.userData.proceduralSize = size;
    tube.userData.proceduralColor = color;

    const posAttr = tubeGeo.attributes.position;
    posAttr.setUsage(THREE.DynamicDrawUsage);

    tubeGeo.setDrawRange(0, 0);
    tube.visible = false;

    return tube;
  }

  function updateProceduralStrokeMesh(mesh, newPoint) {
    if (!mesh.userData.isProcedural) return;

    const points = mesh.userData.proceduralPoints;
    points.push(newPoint.clone());
    mesh.userData.proceduralPoints = points;

    if (points.length < 2) return;
    if (points.length > MAX_STROKE_POINTS) points.shift();

    const radius = mesh.userData.proceduralSize / 2;
    const tubularSegments = Math.min(points.length * 2, MAX_STROKE_POINTS * 2);
    const radialSegments = RADIAL_SEGMENTS;

    const curve = new THREE.CatmullRomCurve3(points);
    const frames = curve.computeFrenetFrames(tubularSegments, false);

    const geo = mesh.geometry;
    const posAttr = geo.attributes.position;
    const normalAttr = geo.attributes.normal;
    const uvAttr = geo.attributes.uv;

    for (let i = 0; i <= tubularSegments; i++) {
      const t = i / tubularSegments;
      const P = curve.getPointAt(t);
      const N = frames.normals[i];
      const B = frames.binormals[i];

      for (let j = 0; j <= radialSegments; j++) {
        const v = (j / radialSegments) * Math.PI * 2;
        const sin = Math.sin(v);
        const cos = Math.cos(v);

        const nx = cos * N.x + sin * B.x;
        const ny = cos * N.y + sin * B.y;
        const nz = cos * N.z + sin * B.z;

        const idx = (i * (radialSegments + 1) + j) * 3;
        posAttr.array[idx] = P.x + radius * nx;
        posAttr.array[idx + 1] = P.y + radius * ny;
        posAttr.array[idx + 2] = P.z + radius * nz;

        normalAttr.array[idx] = nx;
        normalAttr.array[idx + 1] = ny;
        normalAttr.array[idx + 2] = nz;

        uvAttr.array[idx / 3 * 2] = t;
        uvAttr.array[idx / 3 * 2 + 1] = j / radialSegments;
      }
    }

    const indexCount = tubularSegments * radialSegments * 6;
    geo.setDrawRange(0, indexCount);
    posAttr.needsUpdate = true;
    normalAttr.needsUpdate = true;
    uvAttr.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    geo.computeBoundingBox();

    mesh.visible = true;
  }

  function createRemoteCursor(color) {
    const group = new THREE.Group();

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.08, 0.12, 32),
      new THREE.MeshBasicMaterial({ color: color, side: THREE.DoubleSide, transparent: true, opacity: 0.9 })
    );
    ring.rotation.x = -Math.PI / 2;
    group.add(ring);

    const dot = new THREE.Mesh(
      new THREE.SphereGeometry(0.03, 16, 16),
      new THREE.MeshBasicMaterial({ color: color })
    );
    group.add(dot);

    return group;
  }

  function intToHslColor(n) {
    const hue = (n * 137.508) % 360;
    return new THREE.Color(`hsl(${hue}, 80%, 60%)`);
  }

  let lastCursorSend = 0;
  function sendCursorPosition(e) {
    const now = Date.now();
    if (now - lastCursorSend < 50) return;
    lastCursorSend = now;

    const point = getIntersectionPoint(e);
    if (!point) return;

    sendMessage({
      type: 'cursor',
      position: pointToArray(point)
    });
  }

  function animate() {
    requestAnimationFrame(animate);
    updateControls();

    if (state.localLaserMesh && state.localLaserMesh.visible) {
      const pulse = 0.92 + Math.sin(performance.now() * 0.008) * 0.08;
      state.localLaserMesh.scale.setScalar(pulse);
    }

    renderer.render(scene, camera);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

/*
 * Hotel Remastered: a separate, high-end look for the same board (used only with ?remaster).
 * createRemaster(api) is called once by board3d.js when the scene is complete; it re-dresses what is there and adds to it.
 *   light    sky that lights the scene and shows in reflections, contact-hardening sun shadows, drifting cloud shadows
 *   land     grass blades, flowers, leafy trees and palms, a forest to the horizon
 *   water    planar reflections, ripples, caustics; wet roads mirror the hotels in the rain
 *   hotels   relief, weathering, and windows with rooms behind the glass that light up one by one
 *   camera   lens blur, glow, colour grade, film grain, sun flare
 *   life     birds, yachts, balloons, fountain spray, pollen by day, fireflies by night
 * Quality levels 3..0 are stepped down by the governor before the ordinary Lite/Low looks are used.
 */
function createRemaster(api) {
  const { THREE, mergeGeometries, renderer, scene, camera, controls, composer, ShaderPass, sun, sky, skyU, M, treeParts, waterMat, waterNormal,
    wetMats, clouds, cars, env, wcur, sunDir, passes, wx, wz, U, ROAD_W, curve, scenery, inOcean, coastPts, bounds, footprints, rnd, pmrem } = api;
  const [X0, Z0, X1, Z1] = bounds;
  const V3 = (x, y, z) => new THREE.Vector3(x, y, z), C = c => new THREE.Color(c);
  const lerp = (a, b, t) => a + (b - a) * t, clamp01 = x => Math.min(1, Math.max(0, x)), sstep = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
  let quality = 3, time = 0;

  // ---------------------------------------------------------------- values every surface shader can read
  // (typed arrays are shared by reference when three.js copies a material's uniforms, so one write reaches them all)
  const A = new Float32Array(4); // time, wind, cloud cover, sunlight 0..1
  const B = new Float32Array(4); // wetness, night 0..1, quality, sun colour warmth
  const D = new Float32Array(4); // direction towards the sun (xyz), driver view
  const NOISE = `
    float rmH(vec3 p){ p = fract(p * vec3(.1031, .1030, .0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
    float rmH2(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
    float rmN2(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(rmH2(i), rmH2(i + vec2(1, 0)), f.x), mix(rmH2(i + vec2(0, 1)), rmH2(i + vec2(1, 1)), f.x), f.y); }
    float rmN3(vec3 p){ vec3 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
      return mix(mix(mix(rmH(i), rmH(i + vec3(1, 0, 0)), f.x), mix(rmH(i + vec3(0, 1, 0)), rmH(i + vec3(1, 1, 0)), f.x), f.y), mix(mix(rmH(i + vec3(0, 0, 1)), rmH(i + vec3(1, 0, 1)), f.x), mix(rmH(i + vec3(0, 1, 1)), rmH(i + vec3(1, 1, 1)), f.x), f.y), f.z); }
    float rmFbm(vec2 p){ float s = 0., a = .5; for (int k = 0; k < 4; k++) { s += a * rmN2(p); p = p * 2.03 + 17.3; a *= .5; } return s; }
    float rmCloud(vec2 w, float t, float cover){ float n = rmFbm(w * .13 + vec2(t * .035, t * .012)); return smoothstep(.62 - cover * .3, .86 - cover * .3, n); }`;

  // where the street lamps throw their light (seen from above); surfaces near a lamp are lit by it after dark
  const lampC = document.createElement('canvas'); lampC.width = lampC.height = 1024; const lampTex = new THREE.CanvasTexture(lampC), LS = 24; lampTex.clone = () => lampTex; // one texture for every material
  { const g = lampC.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, 1024, 1024); g.globalCompositeOperation = 'lighter'; scene.updateMatrixWorld(true); const v = V3();
    scene.traverse(o => { if (!o.isMesh || o.material !== M.bulb) return; o.getWorldPosition(v); const x = (v.x / LS + 0.5) * 1024, y = (v.z / LS + 0.5) * 1024, r = 1.15 / LS * 1024, gr = g.createRadialGradient(x, y, 0, x, y, r); for (let i = 0; i <= 8; i++) { const t = i / 8; gr.addColorStop(t, `rgba(255,255,255,${(0.95 * Math.pow(1 - t, 2) / (1 + 5 * t * t)).toFixed(3)})`); } g.fillStyle = gr; g.fillRect(x - r, y - r, 2 * r, 2 * r); }); lampTex.flipY = false; lampTex.needsUpdate = true; }

  // ---- sunlight shadows: crisp where things touch the ground, softer the further the shadow falls
  {
    const S = THREE.ShaderChunk;
    S.shadowmap_pars_fragment = S.shadowmap_pars_fragment.replace('float getShadow(', `
      float rmPCSS(sampler2D map, vec2 texel, vec3 c, float perWorld){
        float ang = 6.2831853 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715))));
        float sum = 0., n = 0.;
        for (int i = 0; i < 12; i++) { float r = sqrt((float(i) + .5) / 12.), a = ang + float(i) * 2.399963; float d = unpackRGBAToDepth(texture2D(map, c.xy + vec2(cos(a), sin(a)) * r * .17 * perWorld)); if (d < c.z) { sum += d; n += 1.; } }
        if (n < .5) return 1.;
        float pen = clamp((c.z - sum / n) * 49. * .055, .008, .19) * perWorld, lit = 0.;
        for (int i = 0; i < 36; i++) { float r = sqrt((float(i) + .5) / 36.), a = ang + float(i) * 2.399963; lit += step(c.z - pen * r * .0012 / perWorld, unpackRGBAToDepth(texture2D(map, c.xy + vec2(cos(a), sin(a)) * r * pen))); }
        return lit / 36.;
      }
      float getShadow(`).replace('#if defined( SHADOWMAP_TYPE_PCF )', `#if 1
        shadow = rmPCSS(shadowMap, 1. / shadowMapSize, shadowCoord.xyz, shadowRadius);
      #elif defined( SHADOWMAP_TYPE_PCF )`);
    // every lit surface: world position, cloud shadows, and (unless RM_PLAIN) weathering that breaks up flat colour
    for (const key of ['standard', 'physical']) {
      const L = THREE.ShaderLib[key]; L.uniforms.rmA = { value: A }; L.uniforms.rmB = { value: B }; L.uniforms.rmD = { value: D }; L.uniforms.rmLamp = { value: lampTex };
      L.vertexShader = L.vertexShader.replace('#include <common>', '#include <common>\n varying vec3 vRmW; uniform vec4 rmA, rmB, rmD;\n' + NOISE)
        .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
          { vec4 q = vec4(transformed, 1.); 
            #ifdef USE_INSTANCING
              q = instanceMatrix * q;
            #endif
            vRmW = (modelMatrix * q).xyz; }`);
      L.fragmentShader = L.fragmentShader.replace('#include <common>', '#include <common>\n varying vec3 vRmW; uniform vec4 rmA, rmB, rmD; uniform sampler2D rmLamp; float rmMask = 0.; vec3 rmRoom = vec3(0.); float rmRoomOn = 0.;\n' + NOISE)
        .replace('#include <color_fragment>', `#include <color_fragment>
          #ifndef RM_PLAIN
          { vec3 gn = normalize(cross(dFdx(vRmW), dFdy(vRmW))); float wall = 1. - abs(gn.y), px = length(fwidth(vRmW));
            float fine = mix(rmN3(vRmW * 70.) * .6 + rmN3(vRmW * 160.) * .4, .5, smoothstep(.003, .02, px)), broad = rmN3(vRmW * 5.);
            float streak = mix(rmN3(vec3(vRmW.x * 42., vRmW.y * 2.6, vRmW.z * 42.)), .5, smoothstep(.006, .03, px)) * wall;
            diffuseColor.rgb *= 1. + (fine - .5) * .16 + (broad - .5) * .14 - streak * .1;
            diffuseColor.rgb *= mix(1., .72, wall * (1. - smoothstep(0., .1 + .06 * broad, vRmW.y))); }  // grime where walls meet the ground
          #endif`)
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
          { vec2 cw = vRmW.xz + rmD.xz / max(rmD.y, .25) * (5. - vRmW.y); float cs = 1. - .62 * rmCloud(cw, rmA.x, rmA.z) * rmA.w;
            reflectedLight.directDiffuse *= cs; reflectedLight.directSpecular *= cs;
            float lp = texture2D(rmLamp, vRmW.xz / 24. + .5).r * rmB.y * (1. - smoothstep(.3, .85, vRmW.y)); reflectedLight.directDiffuse += material.diffuseColor * vec3(1., .62, .27) * lp * 1.9; }`);
    }
  }
  const own = (m, key, fn) => { m.userData.rm = true; m.onBeforeCompile = fn; m.customProgramCacheKey = () => 'rm-' + key; m.needsUpdate = true; return m; };

  // ---------------------------------------------------------------- new buildings and cars (remaster-models.js) take the place of the board's own
  if (api.createModels) {
    const md = api.createModels({ THREE, mergeGeometries, own, M, plateTex: api.plateTex, nightMats: api.nightMats }), dress = o => o.traverse(q => { if (q.isMesh) { q.castShadow = q.material.alphaTest === 0; q.receiveShadow = true; } });
    scene.userData.simpleGlass = md.glassMat.userData.simpleTint = new THREE.Color('#7d8c98'); // Low has no rooms behind the panes: plain glass by day, a warm glow at night
    for (const id in api.hotels) { const def = scenery.hotels[id]; api.hotels[id].pieces.forEach((old, k) => {
      const p = def.pieces[k], g = md.build(p.style, p, def.ring), roof = p.style === 'hut' ? old.children.filter(c => c.isGroup) : [];
      old.traverse(o => { const i = api.pickables.indexOf(o); if (i >= 0 && !roof.some(r => r.children.includes(o))) api.pickables.splice(i, 1); }); old.clear(); old.add(...g.children.slice(), ...roof); dress(old); old.traverse(o => { if (o.isMesh) { o.userData.hotel = id; if (!api.pickables.includes(o)) api.pickables.push(o); } }); }); }
    scene.userData.landmarks.forEach((old, i) => { const g = i ? md.townHall(scenery.landmarks.townHall) : md.bank(scenery.landmarks.bank); old.clear(); old.add(...g.children.slice()); dress(old); });
    { api.entranceGeo.computeBoundingBox(); const b = api.entranceGeo.boundingBox; api.entranceGeo.copy(md.entrance(b.max.x - b.min.x, b.max.z - b.min.z, b.max.y)); M.entrance = md.solidMat; }
    // rubber, chrome, rims and cabin of a car: one vertex-coloured mesh instead of a dozen small ones
    const trim = own(new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, envMapIntensity: 1.3, defines: { RM_PLAIN: 1 } }), 'cartrim', sh => {
      sh.vertexShader = sh.vertexShader.replace('void main() {', 'attribute vec2 aRM; varying vec2 vRM;\nvoid main() { vRM = aRM;');
      sh.fragmentShader = sh.fragmentShader.replace('void main() {', 'varying vec2 vRM;\nvoid main() {').replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = vRM.x;').replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = vRM.y;'); });
    const slim = g => { const L = []; g.updateMatrixWorld(true); const inv = g.matrixWorld.clone().invert(); g.traverse(o => { const q = o.material; if (!o.isMesh || !q.isMeshStandardMaterial || q.isMeshPhysicalMaterial || q.map || q.transparent || q.emissive.getHex()) return; L.push(o); });
      if (!L.length) return; const parts = L.map(o => { const s = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone(), n = s.attributes.position.count, q = o.material, C = new Float32Array(n * 3), R = new Float32Array(n * 2); for (let i = 0; i < n; i++) { C.set([q.color.r, q.color.g, q.color.b], i * 3); R.set([q.roughness, q.metalness], i * 2); } const t = new THREE.BufferGeometry(); t.setAttribute('position', s.attributes.position); t.setAttribute('normal', s.attributes.normal); t.setAttribute('color', new THREE.BufferAttribute(C, 3)); t.setAttribute('aRM', new THREE.BufferAttribute(R, 2)); t.applyMatrix4(o.matrixWorld.clone().premultiply(inv)); o.removeFromParent(); return t; });
      g.add(new THREE.Mesh(mergeGeometries(parts), trim)); };
    cars.forEach((c, i) => { const d = c.userData, m = md.car(i, scenery.playerColours[i]); d.body.clear(); slim(m.body); d.body.add(...m.body.children.slice()); api.mergeRigid(d.body); for (const w of d.wheels) { w.clear(); const mw = m.wheel(); slim(mw); w.add(...mw.children.slice()); api.mergeRigid(w); } [d.body, ...d.wheels].forEach(g => g.traverse(q => { if (q.isMesh) { q.castShadow = !q.material.transparent && (g !== d.body || q.material !== trim); q.receiveShadow = true; q.userData.rmCar = true; } })); });
  }

  // ---------------------------------------------------------------- sky: one shader for the dome you see and the light it casts
  const skyUni = Object.assign(skyU, { uT: { value: 0 }, uCover: { value: 0.2 }, uDay: { value: 1 }, uGround: { value: C('#8d9166') }, uGlow: { value: 1 }, uEnv: { value: 0 } });
  const skyMat = new THREE.ShaderMaterial({ uniforms: skyUni, side: THREE.BackSide, depthWrite: false, fog: false,
    vertexShader: 'varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform vec3 top, horizon, sunDir, sunCol, uGround; uniform float sunAmt, uT, uCover, uDay, uGlow, uEnv; varying vec3 vDir; ${NOISE}
      void main(){ vec3 v = normalize(vDir), s = normalize(sunDir); float h = max(v.y, 0.), d = max(dot(v, s), 0.);
        vec3 c = mix(horizon, top, pow(h, .48));
        c += sunCol * (pow(d, 6.) * .22 + pow(d, 48.) * .4) * sunAmt * (1. - h * .4);          // glow round the sun
        c += vec3(1., .42, .16) * uGlow * pow(1. - h, 7.) * (.25 + .75 * pow(d, 2.));           // the horizon at dusk
        float night = 1. - uDay;
        if (night > .05 && uEnv < .5) { vec3 q = v * 210., g = floor(q); float st = rmH(g); c += vec3(.9, .95, 1.) * step(.9955, st) * smoothstep(.34, .04, length(fract(q) - .5 - (vec3(rmH(g + 3.), rmH(g + 7.), rmH(g + 9.)) - .5) * .3)) * 2.2 * smoothstep(.02, .3, h) * night * (1. - uCover) * (.35 + .65 * sin(uT * 2. + st * 900.) * .5 + .3); }
        if (v.y > .015) { vec2 p = v.xz / (v.y + .12) * 1.7 + vec2(uT * .006, uT * .002);         // cumulus, lit from the sun's side
          float n = rmFbm(p * 1.3) * .7 + rmFbm(p * 4.1 + 3.) * .3, k = smoothstep(.6 - uCover * .34, .8 - uCover * .25, n) * smoothstep(.015, .16, v.y);
          float n2 = rmFbm((p + s.xz * .22) * 1.3) * .7 + rmFbm((p + s.xz * .22) * 4.1 + 3.) * .3, lit = clamp((n - n2) * 3.2 + .62, 0., 1.);
          vec3 cc = mix(mix(horizon, top, .35) * .72, vec3(1.) * .55 + sunCol * .55, lit * (.35 + .65 * uDay)) * (.14 + .95 * uDay); cc += sunCol * pow(d, 10.) * .5 * sunAmt; c = mix(c, cc, k * .92); }
        c += vec3(.02, .036, .078) * night * (1. + uEnv * 2.2) * (.5 + .5 * h);
        c += sunCol * smoothstep(.99955, .9998, dot(v, s)) * 14. * sunAmt * (1. - uEnv);
        if (v.y < 0.) c = mix(horizon, uGround * (.12 + .75 * uDay), smoothstep(0., -.18, v.y));
        gl_FragColor = vec4(c, 1.); }` });
  sky.material = skyMat;
  const envScene = new THREE.Scene(), envSky = new THREE.Mesh(new THREE.SphereGeometry(40, 48, 24), skyMat); envScene.add(envSky);
  let envRT = null, envKey = '', envAt = -9;
  function refreshEnv() {
    const key = [Math.round(env.hour * 6), Math.round(wcur.cover * 6), Math.round(wcur.rain * 3)].join();
    if (key === envKey || (envRT && time - envAt < 1.5)) return;
    envKey = key; envAt = time; skyUni.uEnv.value = 1; const old = envRT; envRT = pmrem.fromScene(envScene, 0.02, 0.1, 100); skyUni.uEnv.value = 0; scene.environment = envRT.texture; if (old) old.dispose();
  }

  // ---------------------------------------------------------------- mirror: the scene reflected in the water line, shared by water and wet roads
  const blank = new THREE.DataTexture(new Uint8Array(4), 1, 1); blank.needsUpdate = true;
  const refl = { tex: { value: blank }, mat: { value: new THREE.Matrix4() }, on: { value: 1 } };
  const mirror = new THREE.PerspectiveCamera(); let mirrorRT = null; const hideInMirror = [];
  function renderMirror() {
    refl.on.value = quality >= 1 && !api.isLite() ? 1 : 0; if (!refl.on.value) return;
    const sz = renderer.getDrawingBufferSize(new THREE.Vector2()), k = quality >= 3 ? 0.6 : 0.4, w = Math.max(64, Math.round(sz.x * k)), h = Math.max(64, Math.round(sz.y * k));
    if (!mirrorRT) { mirrorRT = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter }); refl.tex.value = mirrorRT.texture; }
    if (mirrorRT.width !== w || mirrorRT.height !== h) mirrorRT.setSize(w, h);
    const Y = 0.012; camera.updateMatrixWorld();
    const e = camera.matrixWorld.elements, eye = V3(e[12], 2 * Y - e[13], e[14]), dir = V3(-e[8], e[9], -e[10]), up = V3(e[4], -e[5], e[6]);
    mirror.position.copy(eye); mirror.up.copy(up); mirror.lookAt(eye.clone().add(dir)); mirror.updateMatrixWorld();
    mirror.projectionMatrix.copy(camera.projectionMatrix); mirror.projectionMatrix.elements[8] *= -1; mirror.far = camera.far;
    refl.mat.value.set(.5, 0, 0, .5, 0, .5, 0, .5, 0, 0, .5, .5, 0, 0, 0, 1).multiply(mirror.projectionMatrix).multiply(mirror.matrixWorldInverse);
    // clip everything below the mirror line
    const pl = new THREE.Plane(V3(0, 1, 0), -Y).applyMatrix4(mirror.matrixWorldInverse), cp = new THREE.Vector4(pl.normal.x, pl.normal.y, pl.normal.z, pl.constant), pm = mirror.projectionMatrix.elements, q = new THREE.Vector4();
    q.x = (Math.sign(cp.x) + pm[8]) / pm[0]; q.y = (Math.sign(cp.y) + pm[9]) / pm[5]; q.z = -1; q.w = (1 + pm[10]) / pm[14]; cp.multiplyScalar(2 / cp.dot(q));
    pm[2] = cp.x; pm[6] = cp.y; pm[10] = cp.z + 1 - .003; pm[14] = cp.w; mirror.projectionMatrixInverse.copy(mirror.projectionMatrix).invert();
    const vis = hideInMirror.map(o => o.visible); hideInMirror.forEach(o => { o.visible = false; });
    const was = renderer.getRenderTarget(), skyP = sky.position.clone(); sky.position.copy(eye); sky.updateMatrixWorld(true); refl.on.value = 0; refl.tex.value = blank;
    renderer.setRenderTarget(mirrorRT); renderer.clear(); renderer.render(scene, mirror); renderer.setRenderTarget(was);
    refl.on.value = 1; refl.tex.value = mirrorRT.texture; sky.position.copy(skyP); sky.updateMatrixWorld(true); hideInMirror.forEach((o, i) => { o.visible = vis[i]; });
  }
  const REFL_PARS = 'uniform sampler2D rmRefl; uniform mat4 rmReflM; uniform float rmReflOn;\n vec4 rmMirror(vec3 w, vec2 off, float lod){ vec4 p = rmReflM * vec4(w, 1.); vec2 uv = p.xy / p.w + off; return vec4(min(textureLod(rmRefl, clamp(uv, .004, .996), lod).rgb, vec3(6.)), rmReflOn); }\n';
  const addRefl = sh => { sh.uniforms.rmRefl = refl.tex; sh.uniforms.rmReflM = refl.mat; sh.uniforms.rmReflOn = refl.on; };

  // ---------------------------------------------------------------- water
  function waterLook(m, kind) {
    m.defines = Object.assign(m.defines || {}, { RM_PLAIN: 1 }); m.envMapIntensity = 0.35; m.clearcoat = 0; m.roughness = 0.08;
    m.color.set({ pool: '#1fa9cf', sea: '#0f6f9c', koi: '#1d6f66', river: '#1c7fa3', shore: '#d8f4ee' }[kind]);
    own(m, 'water-' + kind, sh => {
      addRefl(sh);
      sh.fragmentShader = sh.fragmentShader.replace('void main() {', REFL_PARS + `
        vec2 rmRip(vec2 p, float t){ vec2 a = texture2D(normalMap, p * ${kind === 'sea' ? '.22' : '.55'} + vec2(t * .013, t * .009)).xy, b = texture2D(normalMap, p.yx * ${kind === 'sea' ? '.61' : '1.35'} - vec2(t * .021, t * .012)).xy, c = texture2D(normalMap, p * 3.1 + vec2(-t * .05, t * .036)).xy; return (a + b * .8 + c * .45 - 1.125) * 1.6; }
        float rmCau(vec2 p, float t){ float m = 1.; for (int k = 0; k < 2; k++) { vec2 q = p * (k == 0 ? 7. : 10.5) + float(k) * 4.7, i = floor(q), f = fract(q); float d1 = 9., d2 = 9.; for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 g = vec2(x, y), h = vec2(rmH2(i + g), rmH2(i + g + 37.)); vec2 r = g + .5 + .42 * sin(t * 1.3 + 6.28 * h) - f; float d = dot(r, r); if (d < d1) { d2 = d1; d1 = d; } else d2 = min(d2, d); } m = min(m, sqrt(d2) - sqrt(d1)); } return pow(1. - clamp(m * 2.4, 0., 1.), 5.); }\n void main() {`)
        .replace('#include <normal_fragment_maps>', `vec2 rip = rmRip(vRmW.xz, rmA.x) * (.55 + .7 * rmA.y); vec3 wn = normalize(vec3(rip.x * ${kind === 'sea' ? '.5' : '.32'}, 1., rip.y * ${kind === 'sea' ? '.5' : '.32'})); normal = normalize((viewMatrix * vec4(wn, 0.)).xyz);`)
        .replace('#include <opaque_fragment>', `
          vec3 V = normalize(cameraPosition - vRmW); float fr = .05 + .95 * pow(1. - max(dot(V, wn), 0.), 4.);
          ${kind === 'pool' || kind === 'koi' ? 'outgoingLight += vec3(.75, 1., .95) * rmCau(vRmW.xz + rip * .02, rmA.x) * (.04 + .5 * rmA.w + .16 * rmB.y) * ' + (kind === 'koi' ? '.14' : '.5') + ';' : ''}
          ${kind === 'sea' ? 'outgoingLight *= .82 + .4 * rmFbm(vRmW.xz * .35 + rmA.x * .02); { float crest = smoothstep(.62, .95, rmFbm(vRmW.xz * vec2(1.1, 2.6) + vec2(rmA.x * .16, 0.)) * (.75 + .5 * rmA.y)); outgoingLight += crest * .3 * (.15 + rmA.w); }' : ''}
          vec4 mr = rmMirror(vRmW, wn.xz * .055, 1.2); outgoingLight = mix(outgoingLight, mr.rgb, clamp(fr * 1.35 + .1, 0., .9) * mr.a);
          { vec3 H = normalize(V + rmD.xyz); float gl = pow(max(dot(normalize(wn + vec3(rip.x, 0., rip.y) * .35), H), 0.), 420.); outgoingLight += vec3(1., .9, .72) * gl * 9. * rmA.w; }
          #include <opaque_fragment>`);
    });
  }
  waterLook(waterMat, 'pool');
  scene.traverse(o => { const m = o.material; if (m && m.vertexColors && m.transparent && m.roughness === 0.12) { m.normalMap = waterNormal; waterLook(m, 'shore'); } });
  const seen = new Set([waterMat]);
  scene.traverse(o => { for (const m of [].concat(o.material || [])) if (m.normalMap === waterNormal && !seen.has(m) && !m.vertexColors) { seen.add(m); waterLook(m, m.color.getHexString() === '2c8a86' ? 'koi' : m.color.getHexString() === '2286c2' ? 'sea' : 'river'); } });

  // ---- roads: a printed, sealed surface that mirrors the hotels when it rains
  for (const m of scene.userData.roadMats) {
    m.roughness = 0.5; m.defines = Object.assign(m.defines || {}, { RM_PLAIN: 1 });
    own(m, 'road', sh => {
      addRefl(sh);
      sh.fragmentShader = sh.fragmentShader.replace('void main() {', REFL_PARS + 'void main() {')
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
          float px = length(fwidth(vRmW)), grit = mix(rmN2(vRmW.xz * 190.), .5, smoothstep(.002, .012, px)), wear = rmFbm(vRmW.xz * 3.2);
          diffuseColor.rgb *= .97 + (grit - .5) * .16 + (wear - .5) * .16;
          float pud = smoothstep(.62 - rmB.x * .34, .74 - rmB.x * .3, rmFbm(vRmW.xz * 1.7 + 9.)) * smoothstep(.05, .4, rmB.x);
          diffuseColor.rgb *= 1. - rmB.x * .3 - pud * .12; roughnessFactor = mix(roughnessFactor + (grit - .5) * .2, .07, max(pud, rmB.x * .55));`)
        .replace('#include <opaque_fragment>', `
          { vec3 V = normalize(cameraPosition - vRmW); float fr = .04 + .96 * pow(1. - max(V.y, 0.), 4.5); vec2 j = (vec2(grit, rmN2(vRmW.xz * 170. + 5.)) - .5) * .02 * (1. - pud);
            vec4 mr = rmMirror(vRmW, j, mix(4.2, .8, max(pud, rmB.x * .5))); outgoingLight = mix(outgoingLight, mr.rgb, clamp(fr * (.4 + .9 * rmB.x) + pud * .24, 0., .85) * mr.a); }
          #include <opaque_fragment>`);
    });
  }

  // ---------------------------------------------------------------- facades: relief from the artwork, and rooms behind the windows
  {
    const mats = new Set();
    for (const k in M) for (const m of [].concat(M[k])) {
      if (!m.isMeshStandardMaterial) continue;
      if (m.map && m.map.userData && m.map.userData.lit) mats.add([m, k]);
      else if (m.isMeshPhysicalMaterial && k !== 'gold' && k !== 'entrance') { m.clearcoat *= 0.25; m.roughness = Math.min(0.9, m.roughness + 0.28); }
    }
    for (const [m, k] of mats) {
      const glassy = k === 'glass'; m.clearcoat = glassy ? 0.6 : 0; m.roughness = glassy ? 0.16 : 0.78; m.bumpMap = m.map; m.bumpScale = glassy ? 0.6 : 2.4; m.envMapIntensity = glassy ? 1.5 : 1;
      own(m, 'facade' + (glassy ? '-glass' : ''), sh => {
        sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\n attribute float rmSeed; varying float vRmS;').replace('#include <begin_vertex>', '#include <begin_vertex>\n vRmS = rmSeed;');
        sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n varying float vRmS;')
          .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
            #ifdef USE_EMISSIVEMAP
            { rmMask = texture2D(emissiveMap, vEmissiveMapUv).r; vec2 tile = floor(vMapUv), f = fract(vMapUv); float id = rmH(vec3(tile + .5, floor(vRmS * 97.) + 3.)), id2 = rmH(vec3(tile.yx + 7.5, floor(vRmS * 53.) + 11.));
              vec3 p1 = dFdx(vRmW), p2 = dFdy(vRmW); vec2 u1 = dFdx(vMapUv), u2 = dFdy(vMapUv); float det = u1.x * u2.y - u2.x * u1.y; det = abs(det) < 1e-12 ? 1e-12 : det;
              vec3 T = (p1 * u2.y - p2 * u1.y) / det, Bt = (p2 * u1.x - p1 * u2.x) / det, Ng = normalize(cross(p1, p2)); vec3 V = normalize(vRmW - cameraPosition); if (dot(V, Ng) > 0.) Ng = -Ng;
              float depth = max(length(T), .02) * 1.1; vec3 d = vec3(dot(V, T) / max(dot(T, T), 1e-6), dot(V, Bt) / max(dot(Bt, Bt), 1e-6), max(-dot(V, Ng), .02) / depth);
              vec3 tm = vec3((step(0., d.xy) - f) / (abs(d.xy) + 1e-5) * sign(d.xy + 1e-9), 1. / d.z); float t = min(tm.x, min(tm.y, tm.z)); vec3 h = vec3(f, 0.) + d * t;
              vec3 wallc = mix(vec3(.62, .5, .38), mix(vec3(.45, .55, .62), vec3(.7, .42, .34), id2), id); vec3 rc = wallc;
              if (tm.y <= min(tm.x, tm.z)) rc = d.y < 0. ? vec3(.3, .2, .13) : vec3(.85); else if (tm.x < tm.z) rc *= .72; else { rc *= .92; rc = mix(rc, vec3(.2, .13, .09), step(abs(h.x - .3 - id * .4), .2) * step(h.y, .42)); rc = mix(rc, wallc.zxy * 1.2, step(abs(h.x - .5), .13) * step(abs(h.y - .7), .1)); }
              rc *= 1. - .5 * h.z; float cur = step(.5, id2); rc = mix(rc, mix(vec3(.85, .8, .7), vec3(.6, .25, .2), step(.8, id)), cur * step(.36, abs(f.x - .5)));
              rmRoom = rc; rmRoomOn = step(.34 + .2 * sin(id2 * 40.), id) * (.6 + .7 * id2);
              float seePx = 1. - smoothstep(.25, .6, max(fwidth(vMapUv.x), fwidth(vMapUv.y))); rmMask *= mix(.55, 1., seePx);
              diffuseColor.rgb = mix(diffuseColor.rgb, ${glassy ? 'mix(vec3(.05, .11, .17), rc * .25, .35)' : 'mix(rc * .24, vec3(.025, .045, .07), .55)'}, rmMask * ${glassy ? '.85' : '.8'}); roughnessFactor = mix(roughnessFactor, .05, rmMask); }
            #endif`)
          .replace('#include <opaque_fragment>', `
            #if defined( USE_EMISSIVEMAP ) && defined( USE_ENVMAP )
              { float fz = pow(1. - max(dot(geometryViewDir, nonPerturbedNormal), 0.), 3.); outgoingLight = mix(outgoingLight, getIBLRadiance(geometryViewDir, normalize(nonPerturbedNormal + (viewMatrix * vec4(0., 1., 0., 0.)).xyz * .5 + (rmH(vec3(floor(vMapUv), 5.)) - .5) * .06), .06) * 1.25, rmMask * (.3 + .6 * fz) * (1. - .6 * rmB.y * step(.01, rmRoomOn))); }
            #endif
            #include <opaque_fragment>`)
          .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
            #ifdef USE_EMISSIVEMAP
              totalEmissiveRadiance *= step(0., vRmS) * rmRoomOn * (.35 + 1.5 * rmRoom) * mix(vec3(1.), vec3(.8, .95, 1.25), step(.9, rmRoom.g));
            #endif`)
          .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n normal = normalize(mix(normal, nonPerturbedNormal, rmMask * .9));');
      });
    }
    const facadeMats = new Set([...mats].map(x => x[0])), doneG = new WeakSet(); let n = 0;
    scene.traverse(o => { if (!o.isMesh || doneG.has(o.geometry) || ![].concat(o.material).some(m => facadeMats.has(m))) return; doneG.add(o.geometry); n++;
      const c = o.geometry.attributes.position.count, bb = new THREE.Box3().setFromBufferAttribute(o.geometry.attributes.position), a = new Float32Array(c).fill(bb.max.y - bb.min.y < 0.14 ? -1 : (n * 0.61803) % 1); // chimneys and the like have no rooms
      o.geometry.setAttribute('rmSeed', new THREE.BufferAttribute(a, 1)); });
  }
  scene.traverse(o => { for (const m of [].concat(o.material || [])) if (m.isMeshPhysicalMaterial && m.map && m.clearcoat === 0.7) { m.clearcoat = 0.12; m.roughness = 0.6; m.defines = Object.assign(m.defines || {}, { RM_PLAIN: 1 }); m.needsUpdate = true; } }); // sign boards: no glare over the lettering
  // cars: deep lacquer that mirrors the sky; signs and glass keep their clean print
  for (const c of cars) c.traverse(o => { if (!o.userData.rmCar) for (const m of [].concat(o.material || [])) if (m.isMeshStandardMaterial) { m.defines = Object.assign(m.defines || {}, { RM_PLAIN: 1 }); if (m.clearcoat === 1 && m.metalness === 0) { m.metalness = 0.35; m.roughness = 0.32; m.clearcoatRoughness = 0.02; m.envMapIntensity = 1.5; } m.needsUpdate = true; } });

  // ---------------------------------------------------------------- foliage: leaves scattered over a hidden core, lit as one soft shape
  const leafMat = own(new THREE.MeshStandardMaterial({ color: '#ffffff', vertexColors: true, roughness: 0.78, side: THREE.DoubleSide, defines: { RM_PLAIN: 1 } }), 'leaf', sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      { vec3 o = vec3(0.);
        #ifdef USE_INSTANCING
          o = instanceMatrix[3].xyz;
        #endif
        o += (modelMatrix * vec4(0., 0., 0., 1.)).xyz; float t = rmA.x, w = .25 + rmA.y * 1.3;
        transformed += vec3(sin(t * 2.3 + position.y * 26. + o.x * 3.), sin(t * 3.1 + position.x * 31.) * .5, cos(t * 2.7 + position.z * 29. + o.z * 3.)) * .0075 * w * smoothstep(0., .12, length(position)); }`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>', 'float faceDirection = 1.; vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal;')
      .replace('#include <opaque_fragment>', `{ vec3 V = normalize(vRmW - cameraPosition); float b = pow(max(dot(V, rmD.xyz), 0.), 3.); outgoingLight += diffuseColor.rgb * vec3(1.15, 1.1, .45) * (.1 + b * .8) * rmA.w; }\n#include <opaque_fragment>`);
  });
  const strawMat = new THREE.MeshStandardMaterial({ color: '#ffffff', vertexColors: true, roughness: 0.92, side: THREE.DoubleSide, defines: { RM_PLAIN: 1 } });
  function leafCloud(src, count, size, cols, o) {
    o = o || {}; const g0 = src.index ? src.toNonIndexed() : src, P = g0.attributes.position, Nn = g0.attributes.normal, tri = P.count / 3, cum = []; let tot = 0;
    const a = V3(), b = V3(), c = V3(); for (let t = 0; t < tri; t++) { a.fromBufferAttribute(P, t * 3); b.fromBufferAttribute(P, t * 3 + 1); c.fromBufferAttribute(P, t * 3 + 2); tot += b.sub(a).cross(c.sub(a)).length(); cum.push(tot); }
    const pos = [], nor = [], col = [], cc = cols.map(C), box = new THREE.Box3().setFromBufferAttribute(P), ctr = box.getCenter(V3()), hgt = Math.max(1e-3, box.max.y - box.min.y);
    const n = V3(), p = V3(), x = V3(), y = V3(), k = new THREE.Color(), push = (q, nn, s) => { pos.push(q.x, q.y, q.z); nor.push(nn.x, nn.y, nn.z); col.push(k.r * s, k.g * s, k.b * s); };
    // the dark heart of the bush
    for (let i = 0; i < P.count; i++) { p.fromBufferAttribute(P, i).sub(ctr).multiplyScalar(o.straw ? 0.99 : 0.86).add(ctr); n.fromBufferAttribute(Nn, i); k.copy(cc[0]); push(p, n, o.straw ? 0.55 : 0.42); }
    for (let i = 0; i < count; i++) {
      const r = rnd() * tot; let lo = 0, hi = tri - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < r) lo = m + 1; else hi = m; }
      let u = rnd(), v = rnd(); if (u + v > 1) { u = 1 - u; v = 1 - v; } const w = 1 - u - v; p.set(0, 0, 0); n.set(0, 0, 0);
      [w, u, v].forEach((q, j) => { p.addScaledVector(a.fromBufferAttribute(P, lo * 3 + j), q); n.addScaledVector(a.fromBufferAttribute(Nn, lo * 3 + j), q); }); n.normalize();
      const lift = (rnd() * 1.3 - 0.45) * size * (o.fluff === undefined ? 1 : o.fluff); p.addScaledVector(n, lift);
      x.set(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize(); y.copy(n).multiplyScalar(0.35 + rnd() * 0.5).add(b.set(rnd() - 0.5, rnd() - 0.65, rnd() - 0.5)).normalize(); x.cross(y).normalize();
      if (o.straw) { y.set(n.x + (rnd() - 0.5) * 0.25, -0.35 - Math.hypot(n.x, n.z), n.z + (rnd() - 0.5) * 0.25); y.addScaledVector(n, 0.12 - y.dot(n)).normalize(); x.crossVectors(n, y).normalize(); }
      const L = size * (0.75 + rnd() * 0.6), W = L * (o.slim || 0.42), sh = (0.62 + 0.5 * (p.y - box.min.y) / hgt) * (0.8 + rnd() * 0.42) * (lift > 0 ? 1.08 : 0.8);
      k.copy(cc[Math.floor(rnd() * cc.length)]); const sn = n.clone().multiplyScalar(0.85).add(b.set(0, 0.35, 0)).addScaledVector(y, 0.15).normalize();
      const p0 = p.clone().addScaledVector(y, -L * 0.45), p1 = p.clone().addScaledVector(x, W), p2 = p.clone().addScaledVector(y, L * 0.65), p3 = p.clone().addScaledVector(x, -W);
      for (const q of [p0, p1, p2, p0, p2, p3]) push(q, sn, q === p2 ? sh * 1.22 : sh);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.computeBoundingSphere(); return g;
  }
  const blobs = list => mergeGeometries(list.map(([x, y, z, r]) => new THREE.IcosahedronGeometry(r, 1).translate(x, y, z)));
  const GREEN = [['#3c6b22', '#4c7f2a', '#5d9232', '#48762a'], ['#567f2b', '#6d9a35', '#83ab3f', '#5f8a30']];
  const crownBig = [[0, -0.01, 0, 0.13], [0.1, 0.03, 0.03, 0.09], [-0.09, 0.02, 0.05, 0.1], [0.01, 0.02, -0.1, 0.095], [-0.02, 0.1, 0, 0.1]], crownSmall = [[-0.05, 0.02, -0.02, 0.08], [0.04, -0.02, 0.04, 0.065], [-0.03, -0.04, 0.05, 0.06]];
  treeParts.bigA.geo = leafCloud(blobs(crownBig), 420, 0.05, GREEN[0]); treeParts.bigB.geo = leafCloud(blobs(crownBig), 420, 0.05, GREEN[1]);
  treeParts.smallA.geo = leafCloud(blobs(crownSmall), 180, 0.047, GREEN[0]); treeParts.smallB.geo = leafCloud(blobs(crownSmall), 180, 0.047, GREEN[1]);
  for (const k of ['bigA', 'bigB', 'smallA', 'smallB', 'palmLeaf']) treeParts[k].mat = leafMat;
  const barkMat = new THREE.MeshStandardMaterial({ color: '#6b4c34', roughness: 0.95 });
  treeParts.trunk.geo = (() => { const parts = [new THREE.CylinderGeometry(0.018, 0.032, 0.24, 9, 4).translate(0, 0.02, 0)];
    for (const [az, l] of [[0.4, 0.13], [2.6, 0.12], [4.5, 0.11]]) parts.push(new THREE.CylinderGeometry(0.006, 0.013, l, 6).translate(0, l / 2, 0).rotateZ(0.75).rotateY(az).translate(0, 0.09, 0)); return mergeGeometries(parts); })();
  treeParts.trunk.mat = barkMat;
  treeParts.palmTrunk.geo = (() => { const g = new THREE.CylinderGeometry(0.02, 0.034, 0.56, 10, 26), P = g.attributes.position; for (let i = 0; i < P.count; i++) { const t = P.getY(i) / 0.56 + 0.5, ring = 1 + 0.13 * Math.abs(Math.sin(t * 40)), foot = 1 + 0.5 * Math.pow(1 - t, 6); P.setX(i, P.getX(i) * ring * foot + Math.sin(t * Math.PI) * 0.025); P.setZ(i, P.getZ(i) * ring * foot); } g.computeVertexNormals(); return g; })();
  treeParts.palmTrunk.mat = new THREE.MeshStandardMaterial({ color: '#8d7355', roughness: 0.95 });
  treeParts.palmLeaf.geo = (() => { // two arching fronds of narrow leaflets per slot (local +y runs outwards from the crown)
    const pos = [], nor = [], col = [], upv = V3(Math.sin(1.9), Math.cos(1.9), 0), k = new THREE.Color();
    for (const [turn, len, dr] of [[0, 0.36, 1], [0.52, 0.3, 0.45]]) {
      const Q = new THREE.Quaternion().setFromAxisAngle(upv, turn), at = t => V3((0.42 * t - 1.05 * dr * t * t) * len, t * len * (1 - 0.18 * t * dr), 0), put = (p, s) => { p.applyQuaternion(Q); pos.push(p.x, p.y, p.z); nor.push(upv.x, upv.y, upv.z); col.push(k.r * s, k.g * s, k.b * s); };
      const N = 22; for (let i = 1; i < N; i++) for (const sd of [1, -1]) { const t = i / N, p = at(t), tg = at(Math.min(1, t + 0.03)).sub(p).normalize(), L = 0.105 * Math.sin(Math.PI * Math.min(1, t * 0.86 + 0.14)) + 0.012;
        const d = V3(0, 0, sd).multiplyScalar(0.8).addScaledVector(tg, 0.55).addScaledVector(upv, -0.28).normalize(), w = tg.clone().multiplyScalar(0.0085); k.set(i % 3 ? '#5c8a2c' : '#79a43a');
        const tip = p.clone().addScaledVector(d, L), a = p.clone().sub(w), b = p.clone().add(w); put(a.clone(), 0.7); put(b.clone(), 0.75); put(tip, 1.2); }
      k.set('#8a9a45'); for (let i = 0; i < 8; i++) { const p = at(i / 8), q = at((i + 1) / 8), w = V3(0, 0, 0.004); put(p.clone().sub(w), 0.8); put(p.clone().add(w), 0.8); put(q.clone(), 0.9); }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); return g;
  })();
  // hedges, cypresses, topiary, bonsai: the same treatment for every rounded green shape on the hotels' grounds
  const hsl = {}; scene.traverse(o => { if (!o.isMesh || !/Sphere|Icosahedron|Cone/.test(o.geometry.type) || !o.material.color || o.material.map) return;
    o.material.color.getHSL(hsl); if (hsl.h < 0.2 || hsl.h > 0.46 || hsl.s < 0.12 || o.scale.x > 5) return;
    if (o.scale.x !== o.scale.y) { o.geometry = o.geometry.clone().scale(o.scale.x, o.scale.y, o.scale.z); o.scale.set(1, 1, 1); o.updateMatrix(); }
    const b = new THREE.Box3().setFromObject(new THREE.Mesh(o.geometry)), s = b.getSize(V3()), r = Math.cbrt(s.x * s.y * s.z); o.geometry = leafCloud(o.geometry, Math.round(160 + r * 1700), Math.max(0.018, r * 0.14), GREEN[hsl.l > 0.36 ? 1 : 0], { fluff: 0.7 }); o.material = leafMat; });

  // the Waikiki roofs: bundles of real straw hanging down the slope over the old thatch
  scene.traverse(o => { if (!o.isMesh || o.material !== M.hutRoof) return; o.geometry = leafCloud(o.geometry, 1500, 0.075, ['#8a5f38', '#a87a49', '#6d4727', '#c39a62', '#7b5230'], { slim: 0.1, fluff: 0.12, straw: true }); o.material = strawMat; });

  // ---------------------------------------------------------------- where things can grow
  // Drawn once as a map seen from above (fast), then read as a grid: 0 nothing, 1 lawn or field, 2+ the lawn under hotel n's future grounds
  const PAD = 8.5, CELL = 0.03, GW = Math.ceil((X1 - X0 + PAD * 2) / CELL), GH = Math.ceil((Z1 - Z0 + PAD * 2) / CELL), gx = x => (x - X0 + PAD) / CELL, gz = z => (z - Z0 + PAD) / CELL, grid = new Uint8Array(GW * GH), plotIds = [null, null];
  const riverPts = new THREE.CatmullRomCurve3(scenery.river.path.map(([x, y]) => V3(wx(x), 0, wz(y))), false, 'catmullrom', 0.5).getSpacedPoints(120), riverW = scenery.river.width / U + 0.06;
  const coastNear = coastPts.filter((_, i) => i % 8 === 0), inBoard = (x, z) => x > X0 && x < X1 && z > Z0 && z < Z1;
  {
    const c = document.createElement('canvas'); c.width = GW; c.height = GH; const g = c.getContext('2d', { willReadFrequently: true }), line = (pts, w) => { g.lineWidth = w / CELL; g.lineJoin = g.lineCap = 'round'; g.beginPath(); pts.forEach((p, i) => i ? g.lineTo(gx(p.x), gz(p.z)) : g.moveTo(gx(p.x), gz(p.z))); g.stroke(); };
    g.fillStyle = '#0f0'; g.fillRect(0, 0, GW, GH);
    { const b = scene.userData.boardCanvas; g.drawImage(b.c, gx(X0), gz(Z0), (X1 - X0) / CELL, (Z1 - Z0) / CELL); }                    // the printed board, in its own colours
    { const b = scene.userData.sandCanvas; if (b) { const w = b.c.width / b.S / U, x = wx(b.x0), z = wz(b.y0); g.drawImage(b.c, gx(x), gz(z), w / CELL, w / CELL); } }
    g.fillStyle = g.strokeStyle = '#000'; g.beginPath(); api.oceanPoly.forEach(([x, z], i) => i ? g.lineTo(gx(x), gz(z)) : g.moveTo(gx(x), gz(z))); g.fill(); line(coastPts, 2.6);
    g.lineWidth = 0.42 / CELL; g.strokeRect(gx(X0 - 0.16), gz(Z0 - 0.16), (X1 - X0 + 0.32) / CELL, (Z1 - Z0 + 0.32) / CELL);         // the gravel path
    { const r = curve.getSpacedPoints(420); r.push(r[0]); line(r, ROAD_W + 0.1); } line(riverPts, riverW);
    for (const [x, y] of scenery.carPark.bays) g.fillRect(gx(wx(x) - 0.24), gz(wz(y) - 0.36), 0.48 / CELL, 0.72 / CELL);
    const d = g.getImageData(0, 0, GW, GH).data; for (let i = 0; i < grid.length; i++) { const r = d[i * 4], q = d[i * 4 + 1], b = d[i * 4 + 2]; grid[i] = q > 60 && q > r * 1.18 && q > b * 1.35 ? 1 : 0; }
    // the hotels' pools, courts and fairways: flat shapes that will cover the lawn once built
    scene.updateMatrixWorld(true); const v = V3();
    for (const id in api.hotels) { const gr = api.hotels[id].grounds; if (!gr) continue; const n = plotIds.push(id) - 1; g.clearRect(0, 0, GW, GH); g.fillStyle = '#fff'; g.beginPath();
      gr.group.traverse(o => { if (!o.isMesh) return; const b = new THREE.Box3().setFromObject(o); if (b.max.y > 0.5 || b.max.x - b.min.x < 0.25 || b.max.z - b.min.z < 0.25) return; const P = o.geometry.attributes.position, I = o.geometry.index, cnt = I ? I.count : P.count;
        for (let k = 0; k < cnt; k += 3) for (let q = 0; q < 3; q++) { v.fromBufferAttribute(P, I ? I.getX(k + q) : k + q).applyMatrix4(o.matrixWorld); q ? g.lineTo(gx(v.x), gz(v.z)) : g.moveTo(gx(v.x), gz(v.z)); } });
      g.fill('nonzero'); const e = g.getImageData(0, 0, GW, GH).data; for (let i = 0; i < grid.length; i++) if (e[i * 4 + 3] > 60 && grid[i]) grid[i] = n; }
  }
  const canGrow = (x, z) => { const a = gx(x) | 0, b = gz(z) | 0; return a < 0 || b < 0 || a >= GW || b >= GH ? 0 : grid[b * GW + a]; };
  const grows = (x, z) => canGrow(x, z) === 1 && !(inBoard(x, z) && footprints.some(([fx, fy, r]) => (wx(fx) - x) ** 2 + (wz(fy) - z) ** 2 < (r / U) ** 2));

  // ---------------------------------------------------------------- grass: real blades, in tiles that thin out with distance
  const TILE = 2.2, tiles = [], cutaways = [];
  const bladeGeo = (() => { const p = [], h = [0, 0.42, 0.78, 1], w = [1, 0.82, 0.46, 0]; for (let i = 0; i < 3; i++) { const a = [-w[i], h[i]], b = [w[i], h[i]], c = [w[i + 1], h[i + 1]], d = [-w[i + 1], h[i + 1]]; p.push(...a, 0, ...b, 0, ...c, 0); if (i < 2) p.push(...a, 0, ...c, 0, ...d, 0); } return new Float32Array(p); })();
  const grassMat = own(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85, side: THREE.DoubleSide, defines: { RM_PLAIN: 1 } }), 'grass', sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\n attribute vec4 aB; attribute vec4 aC; varying vec3 vG; varying float vH;')
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = normalize(vec3(sin(aB.w) * .28, 1., cos(aB.w) * .28));')
      .replace('#include <begin_vertex>', `
        float h = position.y, ca = cos(aB.w), sa = sin(aB.w), dist = distance(cameraPosition, vec3(aB.x, 0., aB.y)), wide = .0052 * (1. + clamp(dist * .115, 0., 2.6));
        float gust = rmN2(aB.xy * .55 - vec2(rmA.x * (.35 + rmA.y), rmA.x * .16)), bend = (.12 + .2 * aC.w + (gust - .3) * (.35 + 1.5 * rmA.y)) * aB.z;
        vec3 transformed = vec3(position.x * wide * ca, h * aB.z, position.x * wide * sa);
        vec2 lean = normalize(vec2(.9, .35) + .9 * vec2(sin(aB.w * 3.), cos(aB.w * 3.))) * bend * h * h; transformed.xz += lean; transformed.y -= dot(lean, lean) * .5 / max(aB.z, .01);
        transformed.xz += aB.xy; vG = aC.rgb; vH = h;`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n varying vec3 vG; varying float vH;')
      .replace('#include <normal_fragment_begin>', 'float faceDirection = 1.; vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal;')
      .replace('#include <color_fragment>', 'diffuseColor.rgb = vG * mix(.34, 1.28, vH);')
      .replace('#include <opaque_fragment>', `{ vec3 V = normalize(vRmW - cameraPosition); outgoingLight += diffuseColor.rgb * vec3(1.2, 1.1, .4) * vH * (.06 + .75 * pow(max(dot(V, rmD.xyz), 0.), 4.)) * rmA.w; }\n#include <opaque_fragment>`);
  });
  function patchOf(list, colours, mat, base) {
    const n = list.length, b = new Float32Array(n * 4), c = new Float32Array(n * 4), k = new THREE.Color(); let mx = 0;
    list.forEach(([x, z, h, r, v], i) => { b.set([x, z, h, r], i * 4); k.copy(colours[0]).lerp(colours[1], v); if (rnd() < 0.05) k.lerp(colours[2], 0.7); c.set([k.r, k.g, k.b, rnd()], i * 4); mx = Math.max(mx, h); });
    const g = new THREE.InstancedBufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(base, 3)); g.setAttribute('aB', new THREE.InstancedBufferAttribute(b, 4)); g.setAttribute('aC', new THREE.InstancedBufferAttribute(c, 4)); g.instanceCount = n;
    const bx = new THREE.Box3(); list.forEach(([x, z]) => bx.expandByPoint(V3(x, 0, z))); bx.expandByScalar(mx + 0.05); g.boundingSphere = bx.getBoundingSphere(new THREE.Sphere());
    const m = new THREE.Mesh(g, mat); m.receiveShadow = true; m.userData.merged = m.userData.noSimple = m.userData.rmNoAO = true; scene.add(m); hideInMirror.push(m); tiles.push({ m, n, c: g.boundingSphere.center, r: g.boundingSphere.radius }); return m;
  }
  const G1 = [C('#48782a'), C('#8aac42'), C('#c2b866')], bump2 = (x, z, f) => 0.5 + 0.25 * Math.sin(x * f + 1.3 * Math.sin(z * f * 0.7)) + 0.25 * Math.sin(z * f * 1.3 + 2.1 * Math.sin(x * f * 0.6));
  function plantGrass() {
    const R = 7.5, plots = {}; // plots: the lawn where a hotel's pool or courts will go, there until they are built
    for (let tx = X0 - R; tx < X1 + R; tx += TILE) for (let tz = Z0 - R; tz < Z1 + R; tz += TILE) {
      const mid = inBoard(tx + TILE / 2, tz + TILE / 2), out = Math.max(X0 - tx - TILE / 2, tx + TILE / 2 - X1, Z0 - tz - TILE / 2, tz + TILE / 2 - Z1), dens = mid ? 2300 : out < 2.5 ? 1150 : 520, n = Math.round(dens * TILE * TILE), list = [];
      for (let i = 0; i < n; i++) { const x = tx + rnd() * TILE, z = tz + rnd() * TILE; const ok = canGrow(x, z); if (!ok) continue; const inside = inBoard(x, z), v = bump2(x, z, 1.1), tall = inside ? 0.028 + rnd() * 0.022 : 0.05 + rnd() * 0.06 + (v > 0.62 ? 0.05 : 0); (ok === 1 ? list : plots[ok] || (plots[ok] = [])).push([x, z, tall, rnd() * 6.28, clamp01(v * 0.75 + rnd() * 0.4 - 0.1)]); }
      if (list.length > 20) patchOf(list, G1, grassMat, bladeGeo);
    }
    for (const n in plots) { patchOf(plots[n], G1, grassMat, bladeGeo); tiles[tiles.length - 1].plot = plotIds[n]; }
  }
  // wild flowers in drifts, and reeds along the river
  const flowerGeo = (() => { const p = []; const tri = (a, b, c) => p.push(...a, ...b, ...c); tri([-0.35, 0, 0], [0.35, 0, 0], [0, 0.86, 0]); for (let i = 0; i < 5; i++) { const a = i / 5 * 6.283, b = a + 0.62, m = a + 0.31, r = 2.6; tri([0, 0.9, 0], [Math.cos(a) * r, 0.96, Math.sin(a) * r], [Math.cos(b) * r, 0.96, Math.sin(b) * r]); tri([Math.cos(a) * r, 0.96, Math.sin(a) * r], [Math.cos(m) * r * 1.5, 1, Math.sin(m) * r * 1.5], [Math.cos(b) * r, 0.96, Math.sin(b) * r]); } return new Float32Array(p); })();
  const flowerMat = own(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.7, side: THREE.DoubleSide, defines: { RM_PLAIN: 1 } }), 'flower', sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\n attribute vec4 aB; attribute vec4 aC; varying vec3 vG; varying float vH;').replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0., 1., 0.);')
      .replace('#include <begin_vertex>', `float ca = cos(aB.w), sa = sin(aB.w); vec3 q = position; float s = .0058; vec3 transformed = vec3((q.x * ca - q.z * sa) * s, q.y * aB.z, (q.x * sa + q.z * ca) * s); float gust = rmN2(aB.xy * .55 - vec2(rmA.x * (.35 + rmA.y), rmA.x * .16)); transformed.xz += vec2(.9, .35) * (gust - .3) * (.25 + 1.2 * rmA.y) * aB.z * q.y * q.y + aB.xy; vG = aC.rgb; vH = q.y;`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n varying vec3 vG; varying float vH;').replace('#include <normal_fragment_begin>', 'float faceDirection = 1.; vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal;').replace('#include <color_fragment>', 'diffuseColor.rgb = vH < .88 ? vec3(.12, .25, .05) : vH < .93 ? vec3(.95, .68, .08) : vG;');
  });
  function plantFlowers() {
    const kinds = [[C('#f4f1e6'), C('#ffffff'), C('#fff3b0')], [C('#d8321f'), C('#f0533a'), C('#ff8a5c')], [C('#7a5bd0'), C('#a58be8'), C('#d9c8ff')], [C('#f2c12a'), C('#ffd95a'), C('#ffeeaa')], [C('#e36aa6'), C('#f7a8cb'), C('#ffffff')]];
    const beds = kinds.map(() => []);
    for (let b = 0; b < 230; b++) { const x = X0 - 6 + rnd() * (X1 - X0 + 12), z = Z0 - 6 + rnd() * (Z1 - Z0 + 12), k = Math.floor(rnd() * kinds.length), r = 0.12 + rnd() * 0.42; if (!grows(x, z)) continue;
      for (let i = 0, n = 16 + rnd() * 46; i < n; i++) { const a = rnd() * 6.28, q = Math.sqrt(rnd()) * r, fx = x + Math.cos(a) * q, fz = z + Math.sin(a) * q; if (canGrow(fx, fz) === 1) beds[k].push([fx, fz, (inBoard(fx, fz) ? 0.045 : 0.09) + rnd() * 0.035, rnd() * 6.28, rnd()]); } }
    beds.forEach((l, k) => { if (l.length) patchOf(l, kinds[k], flowerMat, flowerGeo); });
    const reeds = []; for (const p of riverPts) for (const s of [1, -1]) if (rnd() < 0.75) for (let i = 0; i < 9; i++) { const a = rnd() * 6.28, r = riverW / 2 + 0.01 + rnd() * 0.05, x = p.x + Math.cos(a) * r, z = p.z + Math.sin(a) * r; if (canGrow(x, z) === 1) reeds.push([x, z, 0.09 + rnd() * 0.08, rnd() * 6.28, rnd()]); }
    if (reeds.length) patchOf(reeds, [C('#4d7a2a'), C('#93a34a'), C('#c9b76a')], grassMat, bladeGeo);
  }
  // ---- woods and hills out to the horizon
  const woods = [], noAO = [];
  function plantWoods() {
    const crown = leafCloud(blobs([[0, 0.34, 0, 0.17], [0.12, 0.28, 0.04, 0.12], [-0.1, 0.3, 0.07, 0.13], [0.02, 0.45, -0.03, 0.12]]), 330, 0.056, ['#ffffff', '#e4ecd2', '#cfdcc0']);
    const spruce = leafCloud(mergeGeometries([0, 1, 2, 3].map(i => new THREE.ConeGeometry(0.17 - i * 0.034, 0.24, 10).translate(0, 0.17 + i * 0.13, 0))), 280, 0.058, ['#ffffff', '#dfe8dc', '#c8d6cc'], { slim: 0.28 });
    const trunkG = new THREE.CylinderGeometry(0.018, 0.034, 0.3, 6).translate(0, 0.13, 0), spots = [[], []]; let guard = 0;
    while (spots[0].length + spots[1].length < 900 && guard++ < 9000) { const a = rnd() * 6.283, r = 13 + Math.pow(rnd(), 0.8) * 52, x = Math.cos(a) * r * 1.12, z = Math.sin(a) * r; if (Math.max(X0 - x, x - X1, Z0 - z, z - Z1) < 4.5 || bump2(x, z, 0.23) < 0.52) continue; if (inOcean(x, z) || coastNear.some(p => (p.x - x) ** 2 + (p.z - z) ** 2 < 5)) continue; spots[bump2(x + 40, z, 0.13) > 0.55 ? 1 : 0].push([x, z, 2 + rnd() * 2.2 + r * 0.015]); }
    const O = new THREE.Object3D(), k = new THREE.Color(), pal = [['#4d7527', '#6d9433', '#8a9a3a', '#5a8a35'], ['#2f5b34', '#3b6a3a', '#47703a']], SECT = 10;
    spots.forEach((all, j) => { for (let q = 0; q < SECT; q++) { const l = all.filter(([x, z]) => Math.floor((Math.atan2(z, x) / 6.2832 + 0.5) * SECT * 0.99999) === q); if (!l.length) continue;
      const m = new THREE.InstancedMesh(j ? spruce : crown, leafMat, l.length), tr = new THREE.InstancedMesh(trunkG, barkMat, l.length);
      l.forEach(([x, z, s], i) => { O.position.set(x, -0.02, z); O.rotation.y = rnd() * 6.28; O.scale.set(s, s * (0.9 + rnd() * 0.35), s); O.updateMatrix(); m.setMatrixAt(i, O.matrix); tr.setMatrixAt(i, O.matrix); m.setColorAt(i, k.set(pal[j][Math.floor(rnd() * pal[j].length)]).multiplyScalar(0.85 + rnd() * 0.35)); });
      for (const o of [m, tr]) { o.computeBoundingSphere(); o.userData.merged = o.userData.noSimple = true; scene.add(o); hideInMirror.push(o); noAO.push(o); woods.push(o); } } });
    // a range of hills behind everything, folded by noise
    const seg = 220, pos = [], idx = [], hh = (a, f) => Math.sin(a * f + 1.7 * Math.sin(a * f * 0.37)); 
    for (let i = 0; i <= seg; i++) for (let j = 0; j < 5; j++) { const a = i / seg * 6.2832, r = 70 + j * 6, H = (3.2 + 2.2 * hh(a, 5) + 1.3 * hh(a, 13) + 0.5 * hh(a, 31)) * [0, 0.55, 1, 0.8, 0][j]; const x = Math.cos(a) * r, z = Math.sin(a) * r, sea = inOcean(x * 0.8, z * 0.8) || inOcean(x, z) ? 0 : 1; pos.push(x, -0.1 + Math.max(0, H) * sea, z); if (i < seg && j < 4) { const o = i * 5 + j; idx.push(o, o + 1, o + 5, o + 1, o + 6, o + 5); } }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); const hills = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: '#55713f', roughness: 1, side: THREE.DoubleSide })); hills.userData.merged = true; scene.add(hills);
  }
  plantGrass(); plantFlowers(); plantWoods();
  // the lawn under the blades is darker, richer turf
  { const tint = (m, c) => { m.color.set(c); m.defines = Object.assign(m.defines || {}, { RM_PLAIN: 1 }); m.needsUpdate = true; }; tint(scene.userData.land.material, '#b4c29a');
    const top = scene.userData.boardTop.material; top.defines = { RM_PLAIN: 1 }; own(top, 'boardtop', sh => { sh.fragmentShader = sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      { float gr = smoothstep(.02, .12, diffuseColor.g - max(diffuseColor.r, diffuseColor.b * 1.15)), px = length(fwidth(vRmW)), n = rmFbm(vRmW.xz * 2.2), f = mix(rmN2(vRmW.xz * 120.), .5, smoothstep(.003, .015, px));
        diffuseColor.rgb = mix(diffuseColor.rgb * (.86 + .2 * n + (f - .5) * .2), vec3(.105, .2, .035) * (.7 + .75 * n + (f - .5) * .5), gr); }`); }); }

  // ---------------------------------------------------------------- life
  const life = [], moving = o => { o.traverse(q => { q.userData.merged = true; if (q.isMesh) q.castShadow = true; }); scene.add(o); return o; };
  { // a flock that wheels over the coast
    const p = [0, 0, 0.1, 0, 0, -0.08, 0.32, 0, -0.05, 0, 0, 0.1, 0, 0, -0.08, -0.32, 0, -0.05], g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(new Array(6).fill([0, 1, 0]).flat(), 3));
    const m = new THREE.MeshStandardMaterial({ color: '#f4f2ec', roughness: 0.8, side: THREE.DoubleSide, defines: { RM_PLAIN: 1 } }), NB = 26, fl = new THREE.InstancedMesh(g, own(m, 'bird', sh => { sh.vertexShader = sh.vertexShader.replace('#include <begin_vertex>', 'vec3 transformed = position; transformed.y += abs(position.x) * sin(rmA.x * 9. + instanceMatrix[3].x * 2.3 + instanceMatrix[3].z) * .75;'); }), NB); fl.frustumCulled = false; fl.userData.merged = fl.userData.noSimple = true; scene.add(fl);
    const O = new THREE.Object3D(), b = [...Array(NB)].map((_, i) => ({ a: (i % 9) * 0.05 + Math.floor(i / 9) * 2.1, r: 5.5 + (i % 5) * 0.32 + Math.floor(i / 9) * 2.2, y: 2.9 + (i % 4) * 0.2 + Math.floor(i / 9) * 0.6, v: 0.15 - Math.floor(i / 9) * 0.02 }));
    life.push(() => { b.forEach((q, i) => { const a = q.a + time * q.v, cx = [-7, 5, -3][Math.floor(i / 9)], cz = [-6.5, -3, 4][Math.floor(i / 9)]; O.position.set(cx + Math.cos(a) * q.r, q.y + Math.sin(time * 0.7 + i) * 0.12, cz + Math.sin(a) * q.r * 0.7); O.rotation.set(0, -a, 0.32); O.scale.setScalar(0.34); O.updateMatrix(); fl.setMatrixAt(i, O.matrix); }); fl.instanceMatrix.needsUpdate = true; fl.visible = B[1] < 0.7 && wcur.rain < 0.5; });
  }
  { // yachts on the bay
    const hull = (() => { const g = new THREE.SphereGeometry(0.5, 24, 12, 0, 6.2832, Math.PI / 2, Math.PI / 2), P = g.attributes.position; for (let i = 0; i < P.count; i++) { const x = P.getX(i) * 2; P.setXYZ(i, x * 0.3, P.getY(i) * 0.16, P.getZ(i) * 0.2 * (x > 0 ? 1 - 0.55 * x * x : 1)); } g.computeVertexNormals(); return g; })();
    const white = new THREE.MeshPhysicalMaterial({ color: '#fbfaf5', roughness: 0.25, clearcoat: 1, side: THREE.DoubleSide, defines: { RM_PLAIN: 1 } }), teak = new THREE.MeshStandardMaterial({ color: '#a8713f', roughness: 0.6 }), wake = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.22, depthWrite: false });
    const sailG = (w, h, b) => { const g = new THREE.PlaneGeometry(1, 1, 8, 10), P = g.attributes.position; for (let i = 0; i < P.count; i++) { const v = P.getY(i) + 0.5, u = P.getX(i) + 0.5; P.setXYZ(i, u * w * (1 - v * 0.96), v * h, Math.sin(u * Math.PI) * Math.cos(v * 1.4) * b); } g.computeVertexNormals(); return g; };
    const spots = []; let gd = 0; while (spots.length < 6 && gd++ < 900) { const x = -30 + rnd() * 34, z = -26 + rnd() * 34; if (inOcean(x, z) && coastNear.every(p => (p.x - x) ** 2 + (p.z - z) ** 2 > 5) && spots.every(s => (s[0] - x) ** 2 + (s[1] - z) ** 2 > 14) && Math.hypot(x + 9, z + 7) < 13) spots.push([x, z]); }
    spots.forEach(([x, z], i) => { const y = new THREE.Group(), sm = new THREE.MeshStandardMaterial({ color: ['#fdfaf0', '#f4d9c6', '#e8463a', '#fdfaf0', '#2f6fb0', '#f2c43c'][i % 6], roughness: 0.85, side: THREE.DoubleSide, defines: { RM_PLAIN: 1 } });
      y.add(new THREE.Mesh(hull, white)); const dk = new THREE.Mesh(new THREE.CircleGeometry(0.5, 24).rotateX(-Math.PI / 2).scale(0.56, 1, 0.16), teak); dk.position.set(-0.03, 0.002, 0); y.add(dk); const ms = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.008, 0.78, 6), teak); ms.position.set(0.04, 0.39, 0); y.add(ms);
      const s1 = new THREE.Mesh(sailG(-0.3, 0.68, 0.05), sm); s1.position.set(0.035, 0.08, 0); y.add(s1); const s2 = new THREE.Mesh(sailG(0.22, 0.56, 0.04), sm); s2.position.set(0.05, 0.06, 0); y.add(s2);
      const wk = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 0.2).rotateX(-Math.PI / 2), wake); wk.material.map = wakeTex(); wk.position.set(-0.72, -0.045, 0); y.add(wk); y.scale.setScalar(0.85 + rnd() * 0.45); moving(y); wk.castShadow = false;
      const r = 0.7 + rnd() * 0.5, ph = rnd() * 6.28, v = 0.05 + rnd() * 0.03; life.push(() => { const a = ph + time * v; y.position.set(x + Math.cos(a) * r, 0.06 + Math.sin(time * 1.3 + ph) * 0.008, z + Math.sin(a) * r); y.rotation.set(Math.sin(time + ph) * 0.05 + 0.1 * wcur.wind, -a - Math.PI / 2, Math.sin(time * 0.8 + ph) * 0.03, 'YXZ'); }); });
  }
  function wakeTex() { if (wakeTex.t) return wakeTex.t; const c = document.createElement('canvas'); c.width = 128; c.height = 32; const g = c.getContext('2d'), gr = g.createLinearGradient(0, 0, 128, 0); gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(1, 'rgba(255,255,255,1)'); g.fillStyle = gr; g.beginPath(); g.moveTo(128, 14); g.lineTo(0, 0); g.lineTo(0, 32); g.lineTo(128, 18); g.fill(); return wakeTex.t = new THREE.CanvasTexture(c); }
  { // hot-air balloons drifting beyond the board
    const prof = []; for (let i = 0; i <= 26; i++) { const t = i / 26; prof.push(new THREE.Vector2(0.09 + 0.62 * Math.pow(Math.sin(Math.pow(t, 0.72) * Math.PI), 0.78) * (1 - 0.02 * t) - (t > 0.96 ? 0.09 * (t - 0.96) / 0.04 : 0), t * 1.55)); }
    const env0 = new THREE.LatheGeometry(prof.map(p => new THREE.Vector2(Math.max(0.001, p.x), p.y)), 48), P = env0.attributes.position; for (let i = 0; i < P.count; i++) { const a = Math.atan2(P.getZ(i), P.getX(i)), k = 1 + 0.035 * Math.abs(Math.cos(a * 8)); P.setX(i, P.getX(i) * k); P.setZ(i, P.getZ(i) * k); } env0.computeVertexNormals();
    const sets = [['#e33b2e', '#fbf3e0', '#f2b632'], ['#2566b8', '#fbf3e0', '#e8482f'], ['#f2a81e', '#7a2a86', '#fbf3e0'], ['#1c8f74', '#fbf3e0', '#f2c43c']], glow = [];
    [[-13.5, 5.2, 4.5], [13.2, 6.2, -5.5], [3.5, 7.6, -14.5], [15.5, 4.6, 7.5]].forEach(([x, y, z], i) => { const c = document.createElement('canvas'); c.width = 512; c.height = 256; const g = c.getContext('2d'), S = sets[i]; for (let k = 0; k < 16; k++) { g.fillStyle = S[k % 2]; g.fillRect(k * 32, 0, 32, 256); } g.fillStyle = S[2]; for (let k = 0; k < 16; k++) { g.beginPath(); g.moveTo(k * 32, 118); g.lineTo(k * 32 + 16, 88); g.lineTo(k * 32 + 32, 118); g.lineTo(k * 32 + 16, 148); g.fill(); } g.fillRect(0, 214, 512, 14); g.fillRect(0, 34, 512, 10); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
      const m = new THREE.MeshStandardMaterial({ map: t, emissiveMap: t, emissive: C('#ffb060'), emissiveIntensity: 0, roughness: 0.6, side: THREE.DoubleSide, defines: { RM_PLAIN: 1 } }); glow.push(m);
      const b = new THREE.Group(); b.add(new THREE.Mesh(env0, m)); const bk = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.12, 0.17), new THREE.MeshStandardMaterial({ color: '#8a5a2c', roughness: 0.9 })); bk.position.y = -0.27; b.add(bk); for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) { const r = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.25, 4), bk.material); r.position.set(sx * 0.075, -0.11, sz * 0.075); b.add(r); }
      moving(b); const ph = rnd() * 6; life.push(() => { b.position.set(x + Math.sin(time * 0.05 + ph) * 1.5, y + Math.sin(time * 0.16 + ph) * 0.3, z + Math.cos(time * 0.041 + ph) * 1.5); b.rotation.y = time * 0.04 + ph; b.visible = camera.position.y < 14 && wcur.rain < 0.6; m.emissiveIntensity = B[1] * (0.45 + 0.4 * Math.max(0, Math.sin(time * 0.9 + ph * 3))); }); });
  }
  // drifting points: spray, pollen, fireflies
  function motes(n, colour, size, additive, place) {
    const p = new Float32Array(n * 3), s = new Float32Array(n * 4); for (let i = 0; i < n; i++) { const q = place(i); p.set(q, i * 3); s.set([rnd(), rnd(), rnd(), rnd()], i * 4); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3)); g.setAttribute('seed', new THREE.BufferAttribute(s, 4)); return { g, u: { uT: { value: 0 }, uA: { value: 0 }, uC: { value: C(colour) }, uS: { value: size }, uP: { value: 1 } }, additive };
  }
  function addMotes(o, body, alpha) {
    const m = new THREE.Points(o.g, new THREE.ShaderMaterial({ uniforms: o.u, transparent: true, depthWrite: false, blending: o.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      vertexShader: `attribute vec4 seed; uniform float uT, uS, uP; varying float vA; void main(){ vec3 p = position; float a = 1., t = uT; ${body} vA = a; vec4 mv = modelViewMatrix * vec4(p, 1.); gl_Position = projectionMatrix * mv; gl_PointSize = max(1.5, uS * uP / -mv.z); }`,
      fragmentShader: `uniform vec3 uC; uniform float uA; varying float vA; void main(){ float d = length(gl_PointCoord - .5) * 2.; float k = ${alpha}; gl_FragColor = vec4(uC, k * vA * uA); if (gl_FragColor.a < .004) discard; }` }));
    m.frustumCulled = false; m.renderOrder = 8; m.userData.merged = m.userData.noSimple = true; scene.add(m); hideInMirror.push(m); return m;
  }
  const lawnSpot = h => { for (let k = 0; k < 40; k++) { const x = X0 - 3 + rnd() * (X1 - X0 + 6), z = Z0 - 3 + rnd() * (Z1 - Z0 + 6); if (canGrow(x, z)) return [x, h(), z]; } return [0, 0.2, 0]; };
  const R = scenery.hotels.etoile.ring, FX = wx(R.x), FZ = wz(R.y);
  const spray = motes(700, '#eaf8ff', 26, false, i => [FX, i % 7 === 0 ? 0.42 : 0.38, FZ]), pollen = motes(420, '#ffe9b0', 9, true, () => lawnSpot(() => 0.1 + rnd() * 1.3)), flies = motes(260, '#d8ff6a', 20, true, () => lawnSpot(() => 0.06 + rnd() * 0.3));
  addMotes(spray, 'float l = .75, k = fract(t / l + seed.x), q = k * l; float an = floor(seed.y * 9.) / 9. * 6.2832 + seed.z * .12; if (seed.w < .22) { p.y += (1.25 * q - 1.9 * q * q) + .02; p.xz += (seed.yz - .5) * .05 * k; } else { p.xz += vec2(cos(an), sin(an)) * .42 * q; p.y += .95 * q - 2.05 * q * q; } a = (1. - k * .6) * step(.05, p.y);', 'smoothstep(1., .2, d) * .55');
  addMotes(pollen, 'p += vec3(sin(t * .31 + seed.x * 40.), sin(t * .47 + seed.y * 40.) * .4, cos(t * .27 + seed.z * 40.)) * .35; a = .35 + .65 * sin(t * 1.1 + seed.w * 60.);', 'exp(-d * d * 4.) * .5');
  addMotes(flies, 'p += vec3(sin(t * .5 + seed.x * 40.) + sin(t * 1.3 + seed.y * 9.) * .4, sin(t * .9 + seed.y * 40.) * .3, cos(t * .43 + seed.z * 40.)) * .22; a = pow(max(0., sin(t * (.8 + seed.w) + seed.x * 60.)), 3.);', '(exp(-d * d * 22.) * 1.6 + exp(-d * d * 4.) * .35)');

  // ---------------------------------------------------------------- the lens
  const dof = passes.gtao ? new ShaderPass({
    uniforms: { tDiffuse: { value: null }, tDepth: { value: passes.gtao.depthTexture }, near: { value: 0.1 }, far: { value: 200 }, focus: { value: 10 }, aper: { value: 1 }, maxR: { value: 14 }, res: { value: new THREE.Vector2(1, 1) } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform sampler2D tDiffuse, tDepth; uniform float near, far, focus, aper, maxR; uniform vec2 res; varying vec2 vUv;
      float lin(vec2 uv){ float z = texture2D(tDepth, uv).x * 2. - 1.; return 2. * near * far / (far + near - z * (far - near)); }
      float coc(float d){ return clamp((d - focus) / d * aper, -1., 1.) * maxR; }
      void main(){ float cd = lin(vUv), c0 = coc(cd); vec4 base = texture2D(tDiffuse, vUv); vec3 acc = base.rgb; float w = 1., R = max(abs(c0), 1.2), rot = 6.2832 * fract(52.98 * fract(dot(gl_FragCoord.xy, vec2(.0671, .00584))));
        float reach = max(R, maxR * .55 * smoothstep(0., 1., aper)); if (max(abs(c0), abs(coc(lin(vUv + vec2(0., reach / res.y))))) < .7) { gl_FragColor = base; return; }
        for (int i = 0; i < 44; i++) { float r = sqrt((float(i) + .5) / 44.) * reach, a = float(i) * 2.399963 + rot; vec2 uv = vUv + vec2(cos(a), sin(a)) * r / res; float d = lin(uv), c = abs(coc(d)); if (d > cd) c = min(c, abs(c0)); // sharp things in front keep their edges
          float k = smoothstep(r - 1., r + 1., c); vec3 s = min(texture2D(tDiffuse, uv).rgb, vec3(12.)); k *= 1. + 1.6 * smoothstep(.8, 3., dot(s, vec3(.333))); acc += s * k; w += k; }
        gl_FragColor = vec4(acc / w, base.a); }` }) : null;
  const film = new ShaderPass({
    uniforms: { tDiffuse: { value: null }, uT: { value: 0 }, sunUV: { value: new THREE.Vector3(0, 0, 0) }, warm: { value: 0.5 }, night: { value: 0 }, asp: { value: 1.7 }, bars: { value: 0 }, fade: { value: 1 }, res: { value: new THREE.Vector2(1, 1) } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform sampler2D tDiffuse; uniform float uT, warm, night, asp, bars, fade; uniform vec3 sunUV; uniform vec2 res; varying vec2 vUv;
      float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233)) + uT) * 43758.5453); }
      void main(){ vec2 d = vUv - .5; float r2 = dot(d, d); vec2 ca = d * r2 * .0055; vec3 c = vec3(texture2D(tDiffuse, vUv - ca).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv + ca).b);
        vec2 px = 1. / res; vec3 bl = (texture2D(tDiffuse, vUv + vec2(px.x, 0.)).rgb + texture2D(tDiffuse, vUv - vec2(px.x, 0.)).rgb + texture2D(tDiffuse, vUv + vec2(0., px.y)).rgb + texture2D(tDiffuse, vUv - vec2(0., px.y)).rgb) * .25; c = max(c + (c - bl) * .28, 0.);
        if (sunUV.z > 0.) { vec2 s = sunUV.xy - .5; for (int i = 0; i < 5; i++) { float k = float(i); vec2 g = (d + s * (.35 + k * .38)) * vec2(asp, 1.); float q = length(g), rr = .03 + .035 * fract(k * 2.7); c += mix(vec3(1., .55, .25), vec3(.4, .8, 1.), fract(k * .61)) * smoothstep(rr, rr * .75, q) * .045 * sunUV.z; } vec2 g = (vUv - sunUV.xy) * vec2(asp, 1.); c += vec3(1., .8, .5) * sunUV.z * (.1 / (1. + 26. * dot(g, g))); }
        float l = dot(c, vec3(.2126, .7152, .0722)); c = mix(c, c * c * (3. - 2. * c), .3);
        c += (1. - smoothstep(0., .45, l)) * mix(vec3(-.004, .004, .013), vec3(-.004, .002, .022), night) + smoothstep(.45, 1., l) * vec3(.022, .008, -.02) * warm; // cool shadows, warm light
        c = mix(vec3(dot(c, vec3(.2126, .7152, .0722))), c, 1.1); c *= 1. - .34 * smoothstep(.22, .95, length(d * vec2(1.15, 1.))); c += (h(gl_FragCoord.xy) - .5) * .018 * (1.2 - l);
        c *= fade * step(bars, vUv.y) * step(vUv.y, 1. - bars); gl_FragColor = vec4(clamp(c, 0., 1.), 1.); }` });
  { const at = composer.passes.indexOf(passes.bloom || passes.grade); if (dof) composer.insertPass(dof, at); composer.addPass(film); }
  if (passes.gtao) { passes.gtao.updateGtaoMaterial({ radius: 0.42, distanceExponent: 1.5, thickness: 1.4, scale: 1.15, samples: 14, distanceFallOff: 1, screenSpaceRadius: false }); passes.gtao.blendIntensity = 1;
    const ov = passes.gtao.overrideVisibility.bind(passes.gtao); passes.gtao.overrideVisibility = function () { ov(); for (const t of tiles) t.m.visible = false; for (const o of noAO) o.visible = false; }; }
  const cine = { bars: 0, wantBars: 0, focus: null, f: 12, aper: 0.5 };

  // ---------------------------------------------------------------- every frame
  const _v = V3(), _s = V3();
  function step(dt) {
    stepCinema(dt); time += dt; const lite = api.isLite(), drv = !!api.driver(), a = (env.hour - 6) / 12 * Math.PI, el = Math.sin(a), day = sstep(-0.08, 0.2, el), low = Math.exp(-Math.pow((el - 0.12) / 0.2, 2)) * (1 - wcur.cover * 0.65);
    if (env.timeMode === 'auto') env.rate = 24 / 600 * (el > 0 && el < 0.55 ? 0.35 : el <= 0 ? 0.8 : 0.9); // linger on the golden hours
    A[0] = time; A[1] = wcur.wind; A[2] = Math.min(1, wcur.cover * 0.9); A[3] = day * (1 - wcur.dim * 0.85) * sstep(0, 0.12, el);
    B[0] += (wcur.rain - B[0]) * Math.min(1, dt * (wcur.rain > B[0] ? 0.3 : 0.05)); B[1] = 1 - sstep(-0.05, 0.28, el); B[2] = quality; D[0] = sunDir.x; D[1] = sunDir.y; D[2] = sunDir.z; D[3] = drv ? 1 : 0;
    // a stronger, warmer sun against a cooler sky
    const warm = 1 - sstep(0.12, 0.92, el); // the sun rides lower than the standard game's, so shadows rake across the board
    sunDir.set(Math.cos(a), Math.max(el, 0.09) * 1.12, 0.6).normalize(); sun.position.copy(sunDir).multiplyScalar(22).add(sun.target.position); D[0] = sunDir.x; D[1] = sunDir.y; D[2] = sunDir.z;
    skyUni.sunDir.value.copy(day < 0.3 ? api.moon.position : sunDir).normalize();
    sun.intensity *= 2.25; sun.color.lerp(_c1, warm * 0.62); sun.shadow.radius = 1 / (sun.shadow.camera.right - sun.shadow.camera.left); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.012;
    api.hemi.intensity *= lerp(1.1, 0.32, day); api.fill.intensity *= 0.15; api.moon.intensity *= 2.6; scene.environmentIntensity = lerp(0.95, 0.56, day) * (1 - wcur.dim * 0.15); renderer.toneMappingExposure = lerp(1.18, 0.99, day);
    scene.userData.simpleFill = lerp(0.75, 2.3, day); if (scene.userData.simpleGlass) scene.userData.simpleGlass.setRGB(lerp(0.2, 2.6, B[1]), lerp(0.26, 1.9, B[1]), lerp(0.32, 0.95, B[1]));
    skyUni.uT.value = time; skyUni.uCover.value = wcur.cover; skyUni.uDay.value = day; skyUni.uGlow.value = low * 1.15;
    if (day > 0.1) { skyUni.top.value.lerp(_c2, 0.7 * day * (1 - wcur.cover * 0.7)); }
    skyUni.horizon.value.lerp(_c3, 0.85 * day * (1 - wcur.cover * 0.75) * (1 - wcur.mist)).lerp(_c4, (warm * 0.05 + low * 0.66) * day); scene.fog.color.copy(skyUni.horizon.value);
    // haze that belongs to the distance, not the board
    const camD = camera.position.distanceTo(controls.target); if (!lite) { scene.fog.near = drv ? 9 - 6 * wcur.mist : camD + 16 - 14 * wcur.mist; scene.fog.far = drv ? 85 - 55 * wcur.mist : camD + 95 - 62 * wcur.mist; }
    refreshEnv();
    for (const m of clouds) { m.visible = false; m.userData.shadow.visible = false; }
    const ml = passes.bloom; if (ml && !lite) { const fw = ml.threshold > 1.5; ml.enabled = true; if (!fw) { ml.strength = 0.16 + 0.34 * B[1] + 0.1 * low; ml.threshold = lerp(1.05, 0.8, B[1]); ml.radius = 0.62; } }
    if (passes.farBlur) passes.farBlur.enabled = false; passes.grade.enabled = false;
    // grass thins out with distance and with quality
    const q = lite ? 0 : [0, 0.4, 0.7, 1][quality]; for (const t of tiles) { const d = Math.max(0, _v.copy(t.c).distanceTo(camera.position) - t.r), n = Math.floor(t.n * q * lerp(1, 0.34, sstep(5, 26, d))); t.m.visible = n > 0 && d < 60 && !(t.plot && api.hotels[t.plot].grounds.group.visible); t.m.geometry.instanceCount = n; }
    for (const [m] of api.glowMats) if (m.color.getHexString() === 'ffc982') m.opacity *= 0.22;
    for (const f of life) f();
    const P = renderer.getDrawingBufferSize(_sz).y / 2 * camera.projectionMatrix.elements[5] / 700; for (const o of [spray, pollen, flies]) { o.u.uT.value = time; o.u.uP.value = P * 0.9; }
    spray.u.uA.value = 1; spray.u.uC.value.setRGB(0.9, 0.96, 1).multiplyScalar(0.25 + 0.85 * day); pollen.u.uA.value = A[3] * (0.4 + low) * (camD < 14 || drv ? 1 : 0.4); flies.u.uA.value = B[1] * (1 - wcur.rain) * 1.2;
    // focus on what the camera is looking at; from high above everything stays sharp enough to play by
    let want = cine.focus ? _v.copy(cine.focus).distanceTo(camera.position) : camD; const drvCar = drv && cars[api.driver().i]; if (drvCar) want = camera.position.distanceTo(drvCar.position); cine.f += (want - cine.f) * Math.min(1, dt * 5);
    if (dof) { const u = dof.uniforms; dof.enabled = !lite && quality >= 2 && !!passes.gtao.enabled; renderer.getDrawingBufferSize(u.res.value); u.near.value = camera.near; u.far.value = camera.far; u.focus.value = cine.f; u.aper.value = drv ? 0.35 : lerp(0.5, 0.3, sstep(3, 16, camD)) * (cine.wantBars ? 1.25 : 1); u.maxR.value = u.res.value.y * 0.012; }
    cine.bars += (cine.wantBars - cine.bars) * Math.min(1, dt * 2.5); const f = film.uniforms; f.uT.value = time % 7; f.bars.value = cine.bars * 0.07; f.warm.value = day * (0.6 + low * 0.8); f.night.value = B[1]; f.asp.value = camera.aspect; renderer.getDrawingBufferSize(f.res.value);
    _s.copy(sunDir).multiplyScalar(100).add(camera.position).project(camera); const on = _s.z < 1 && Math.abs(_s.x) < 1.15 && Math.abs(_s.y) < 1.15; f.sunUV.value.set(_s.x * 0.5 + 0.5, _s.y * 0.5 + 0.5, lerp(f.sunUV.value.z, on ? A[3] * (1 - wcur.cover * 0.8) : 0, Math.min(1, dt * 6)));
  }
  // ---------------------------------------------------------------- the title film: slow dolly shots through different hours and weathers
  const SHOTS = [ // camera from, to; looking at from, to; hour, cover, rain; seconds
    [[-10.2, 1.25, -7.6], [-8.6, 1.7, -8.6], [-3.4, 0.75, -1.6], [-2.4, 0.75, -1.2], 17.15, 0.35, 0, 11],
    [[3.9, 0.95, 4.9], [3.15, 0.72, 4.05], [0.9, 0.5, 1.1], [0.5, 0.5, 0.9], 15.6, 0.3, 0, 10],
    [[4.2, 3.1, 7.8], [-0.4, 3.4, 8.6], [-0.7, 0.35, 0.1], [-1.4, 0.3, -0.1], 21.5, 0.15, 0, 13],
    [[-1.3, 0.7, 2.7], [-0.75, 0.55, 2.1], [-4.7, 0.72, -0.9], [-4.9, 0.7, -0.9], 19.3, 1, 1, 11],
    [[-9.2, 0.62, -5.0], [-7.9, 0.55, -6.4], [-5.1, 0.35, -4.4], [-4.6, 0.35, -4.7], 10.2, 0.25, 0, 10],
    [[7.5, 5.6, 9.2], [2.2, 8.4, 11.6], [-1.6, 0, 0.4], [-1.4, 0, 0.6], 16.6, 0.3, 0, 13]];
  const film_ = { on: false, i: 0, t: 0 };
  function setShot(i) { film_.i = i % SHOTS.length; film_.t = 0; const s = SHOTS[film_.i]; env.hour = s[4]; env.timeMode = 'shot'; env.weatherMode = 'shot'; env.weather = s[6] ? 'rain' : s[5] > 0.3 ? 'fair' : 'sunny'; wcur.cover = s[5]; wcur.rain = s[6]; wcur.dim = s[6] ? 0.55 : 0.05; wcur.mist = s[6] * 0.2; wcur.wind = 0.3; B[0] = s[6]; envKey = ''; envAt = -9; }
  function cinema(on) {
    if (on === film_.on) return; film_.on = on; cine.wantBars = on ? 1 : 0; controls.enabled = !on;
    if (on) { api.anims.length = 0; setShot(0); } else { env.hour = 16.4; env.timeMode = 'auto'; env.target = undefined; env.weatherMode = 'auto'; env.weather = 'sunny'; env.nextChange = 150; wcur.cover = 0.15; wcur.rain = wcur.mist = wcur.dim = 0; B[0] = 0; envKey = ''; envAt = -9; film.uniforms.fade.value = 1; const v = api.homeView(); camera.position.copy(v.pos); controls.target.copy(v.target); controls.update(); api.emitEnv(); }
  }
  function stepCinema(dt) {
    if (!film_.on) return; film_.t += dt; const s = SHOTS[film_.i], T = s[7]; if (film_.t >= T) { setShot(film_.i + 1); return stepCinema(0); }
    const k = film_.t / T, e = k * k * (3 - 2 * k) * 0.5 + k * 0.5, m = (a, b) => V3(lerp(a[0], b[0], e), lerp(a[1], b[1], e), lerp(a[2], b[2], e));
    camera.position.copy(m(s[0], s[1])); controls.target.copy(m(s[2], s[3])); camera.lookAt(controls.target); film.uniforms.fade.value = sstep(0, 0.9, film_.t) * sstep(0, 0.8, T - film_.t);
  }
  const _c1 = C('#ff9140'), _c2 = C('#1f66bd'), _c3 = C('#a4d2f7'), _c4 = C('#ff9c57'), _sz = new THREE.Vector2();

  return {
    cinema, setShot, step, render() { if (!api.isLite()) renderMirror(); else refl.on.value = 0; }, cine,
    // the governor asks for less: true = something was turned down here, false = fall back to the ordinary lighter looks
    stepDown() { if (quality <= 0 || api.isLite()) return false; quality--; return true; }, stepUp() { if (quality >= 3 || api.isLite()) return false; quality++; return true; }, get quality() { return quality; }, set quality(q) { quality = q; }, tiles
  };
}
if (typeof module !== 'undefined') module.exports = createRemaster;

/* The surroundings, alive: ground shaped by noise, instanced trees, shrubs, grass and rocks (models
   grown in Blender, foliage-data.js), a reflecting pool with a water shader, and particles (dust in
   the sunbeams by day, fireflies in the garden at night).

   POOL is a garden feature on the open ground off the NE side, outside the plan: set it to null to
   leave it out. Everything here stands outside the plot; nothing changes the house. */
(function () {
  const A = (window.APP = window.APP || {});
  const T = window.THREE;
  if (!T) return;

  const POOL = [-15.5, 24.5, -7.5, 38.5];                 // x0, y0, x1, y1 on the plan
  const COMPASS = [-9, 10, 4.9];                          // kept clear: x, y, radius
  const HOUSE = [-2.2, -2.2, 31.2, 54.5];

  // value noise and its layered sum, the same everywhere so grass sits on the ground it grows from
  const h2 = (x, y) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); };
  const vn = (x, y) => { const i = Math.floor(x), j = Math.floor(y); let f = x - i, g = y - j; f = f * f * (3 - 2 * f); g = g * g * (3 - 2 * g); return (h2(i, j) * (1 - f) + h2(i + 1, j) * f) * (1 - g) + (h2(i, j + 1) * (1 - f) + h2(i + 1, j + 1) * f) * g; };
  const fbm = (x, y) => vn(x, y) * 0.55 + vn(x * 2.03 + 5, y * 2.03 + 9) * 0.29 + vn(x * 4.1 + 17, y * 4.1 + 3) * 0.16;
  const smooth = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
  const outOf = (r, x, y, m) => Math.hypot(Math.max(r[0] - m - x, 0, x - r[2] - m), Math.max(r[1] - m - y, 0, y - r[3] - m));
  const rise = (x, y) => { // height of the ground above its level edge: flat by the house, the road, the pool and the compass
    let k = smooth(0, 14, outOf(HOUSE, x, y, 0)) * smooth(0, 5, Math.hypot(x - COMPASS[0], y - COMPASS[1]) - COMPASS[2]);
    if (POOL) k *= smooth(0, 6, outOf(POOL, x, y, 1));
    k *= y < 66 ? smooth(54, 46, y) : smooth(78, 88, y);
    return k * (fbm(x * 0.055, y * 0.055) * 1.5 + fbm(x * 0.3, y * 0.3) * 0.28);
  };
  const green = (x, y) => smooth(0.4, 0.62, fbm(x * 0.05 + 40, y * 0.05 + 11)) * 0.75 + 0.25 * smooth(34, 6, Math.abs(x + 12)) * smooth(60, 20, Math.abs(y - 20));

  let R = null; // { step parts }
  A.buildNature = function (scene) {
    const P = A.plan, GR = P.ground, M = A.M, ctx = A.groups.ctx, K = A.texKit;
    const E = GR ? P.GF + GR.PORCH + 0.2 : P.GF, G0 = E - 0.3; // G0 = ground level at the plot's edge
    const rnd = K.rng(2026), on = (m, cast) => { m.castShadow = !!cast; m.receiveShadow = true; ctx.add(m); return m; };
    R = { grass: [], uni: { tShadow: { value: null }, shadowM: { value: new T.Matrix4() }, sunDir: { value: new T.Vector3(0, 1, 0) }, sunCol: { value: new T.Vector3(1, 1, 1) }, zen: { value: new T.Vector3() }, hor: { value: new T.Vector3() }, night: { value: 0 }, time: A.clock } };

    // --- ground: a grid pushed up by noise -----------------------------------------------------
    const speck = K.tex(512, (g, s, Rn) => { // soil and dry grass, seen close
      g.fillStyle = '#d9d6cb'; g.fillRect(0, 0, s, s);
      for (let i = 0; i < 9000; i++) { const v = Rn(); g.fillStyle = v < 0.45 ? 'rgba(90,82,62,0.16)' : v < 0.8 ? 'rgba(255,252,240,0.20)' : 'rgba(120,130,78,0.20)'; const r = 0.6 + Rn() * 2.2; g.fillRect(Rn() * s, Rn() * s, r, r * (0.6 + Rn() * 2)); }
    }, 91);
    M.terrain = A.subsurface(new T.MeshLambertMaterial({ map: speck, bumpMap: speck, bumpScale: 1.2, vertexColors: true }), { amount: 0 });
    const soil = new T.Color(0xb3a98c), lawn = new T.Color(0x7f9150), mixC = new T.Color();
    for (const [x0, y0, x1, y1, nx, ny] of [[-140, -120, 170, 54.5, 100, 58], [-140, 78, 170, 200, 40, 16]]) {
      const pos = [], col = [], uv = [], idx = [];
      for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
        const x = x0 + ((x1 - x0) * i) / nx, y = y0 + ((y1 - y0) * j) / ny;
        pos.push(x, G0 + rise(x, y), y); uv.push(x / 5, y / 5);
        mixC.copy(soil).lerp(lawn, green(x, y) * 0.85).multiplyScalar(0.9 + 0.2 * vn(x * 0.4, y * 0.4)); col.push(mixC.r, mixC.g, mixC.b);
      }
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1; idx.push(a, c, b, b, c, d); }
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2)); g.setAttribute('color', new T.Float32BufferAttribute(col, 3)); g.setIndex(idx);
      g.computeVertexNormals();
      on(new T.Mesh(g, M.terrain)).name = 'terrain';
    }

    // --- foliage: a few Blender models, drawn many times (one draw per part) --------------------
    if (A.hasModel && A.hasModel('tree_neem')) {
      const leafMat = (c, t, wind, amount) => A.subsurface(new T.MeshLambertMaterial({ color: c, side: T.DoubleSide }), // matt: no reflections to pay for on thousands of leaves
         { color: t, amount: amount || 1.7, thick: 1.2, soft: true, wind });
      const treeW = { height: 16, bend: 0.55, flutter: 0.05 }, spireW = { height: 20, bend: 0.8, flutter: 0.05 };
      M.neemA = leafMat(0x4f7238, 0xd2e660, treeW); M.neemB = leafMat(0x67884a, 0xdcf070, treeW);
      M.ashA = leafMat(0x3f6a35, 0xc4e058, spireW); M.ashB = leafMat(0x558044, 0xd2ea66, spireW);
      M.shrubA = leafMat(0x4c7a3c, 0xcfe662, { height: 2.4, bend: 0.12, flutter: 0.02 }); M.shrubB = leafMat(0x6d9450, 0xdcf072, { height: 2.4, bend: 0.12, flutter: 0.02 });
      M.blade = leafMat(0x7d9a48, 0xdff07a, { height: 0.7, bend: 0.2, flutter: 0 }, 1.3);
      const barkOf = (w) => A.subsurface(new T.MeshLambertMaterial({ color: 0x7a6450 }), { amount: 0, wind: Object.assign({}, w, { flutter: 0 }) }); // sways with its leaves
      M.barkN = barkOf(treeW); M.barkA = barkOf(spireW); M.rock = A.subsurface(new T.MeshLambertMaterial({ color: 0x9b9384 }), { amount: 0 });

      const m4 = new T.Matrix4(), q = new T.Quaternion(), UP = new T.Vector3(0, 1, 0), sc = new T.Vector3(), v = new T.Vector3(), c3 = new T.Color();
      const scatter = (name, mats, list, cast, tint) => { // list: [x, y, scale, turn, lift]
        if (!list.length) return [];
        return A.modelParts(name).map((p) => {
          const im = new T.InstancedMesh(p.geo, mats[p.r], list.length);
          list.forEach(([x, y, s, turn, lift], i) => {
            q.setFromAxisAngle(UP, turn); sc.set(s, s * (0.92 + 0.16 * h2(x, y)), s); v.set(x, G0 + rise(x, y) + (lift || 0), y);
            im.setMatrixAt(i, m4.compose(v, q, sc));
            if (tint) im.setColorAt(i, c3.setHSL(0.24 + (h2(y, x) - 0.5) * 0.05, 0.12, 0.86 + 0.14 * h2(x + 3, y))); // no two quite the same green
          });
          im.name = name; im.userData.full = list.length;
          return on(im, cast && p.r !== 'blade');
        });
      };
      const T1 = [[-14, 81, 1], [16, 81.5, 1.2], [44, 81, 0.9], [72, 82, 1.1], [-46, 81, 1], [-12, 58, 0.8], [40, 58.5, 0.9]], T2 = [[-19, 19.5, 0.95], [-16, -13, 0.9], [9, -21, 1.1], [27, -23, 0.95], [-21, 45, 0.8], [-31, 6, 1.1], [44, -30, 1.0]];
      const turnOf = (a) => a.map(([x, y, s]) => [x, y, s * 1.28, h2(x, y) * 6.28]);
      const neem = { bark: M.barkN, leaf: M.neemA, leaf2: M.neemB };
      scatter('tree_neem', neem, turnOf(T1), true, true);
      scatter('tree_neem', neem, turnOf(T2), true, true);
      scatter('tree_ashoka', { bark: M.barkA, leaf: M.ashA, leaf2: M.ashB }, [[-40, -14], [-40.5, -3], [-39.8, 27], [-40.2, 38], [-40, 49], [33.5, -14], [-5, -30]].map(([x, y]) => [x, y, 0.95 + 0.25 * h2(x, y), h2(y, x) * 6.28]), true, true);
      const bushes = [[-4.2, 21.5, 1.0], [-5.6, 42.5, 1.15], [-17.6, 24, 1.1], [-17.8, 37.6, 0.95], [-6.4, 23.2, 0.7], [-4.0, 2.4, 1.0], [-5.2, -3.6, 1.2], [6, -5.2, 1.1], [15.5, -5.0, 0.95], [24, -5.6, 1.15], [-24, 14, 1.3], [-26, 32, 1.2], [-13.4, 51.6, 0.9], [-4.2, 50.8, 0.8]];
      scatter('shrub', { bark: M.barkN, leaf: M.shrubA, leaf2: M.shrubB }, bushes.map(([x, y, s]) => [x, y, s, h2(x, y) * 6.28]), true, true);
      const stones = [[-6.2, 40.2, 0.75, 'a'], [-16.9, 40.3, 1.0, 'b'], [-17.4, 26.8, 0.55, 'a'], [-22.5, 30, 1.25, 'b'], [-5.9, 25.6, 0.4, 'a']];
      for (const k of ['a', 'b']) scatter('rock_' + k, { rock: M.rock }, stones.filter((s) => s[3] === k).map(([x, y, s]) => [x, y, s, h2(x, y) * 6.28, -0.06]), true);

      // grass: in patches where the noise is green, split into squares so those out of view are skipped
      const cells = {}, keep = (x, y) => outOf(HOUSE, x, y, 0) > 0.2 && Math.hypot(x - COMPASS[0], y - COMPASS[1]) > COMPASS[2] - 0.3 && (!POOL || outOf(POOL, x, y, 0.75) > 0);
      let made = 0;
      for (let i = 0; i < 24000 && made < 5600; i++) {
        const near = rnd() < 0.62, x = near ? -26 + rnd() * 24 : -42 + rnd() * 84, y = near ? -6 + rnd() * 58 : -44 + rnd() * (x < -2 ? 96 : 42);
        if (!keep(x, y) || rnd() > green(x, y) * 1.25 - 0.12) continue;
        const key = Math.floor(x / 22) + ',' + Math.floor(y / 22);
        (cells[key] = cells[key] || []).push([x, y, 0.75 + rnd() * 0.85, rnd() * 6.28]); made++;
      }
      for (const k in cells) R.grass.push(...scatter('grass', { blade: M.blade }, cells[k], false, true));
    }

    // --- the reflecting pool --------------------------------------------------------------------
    if (POOL) {
      const [x0, y0, x1, y1] = POOL, top = G0 + 0.75, wl = G0 + 0.52, B = new A.Batcher(), w = 0.85;
      B.box('stone', x0 - w, y0 - w, x1 + w, y0, G0 - 0.3, top, 'ctx'); B.box('stone', x0 - w, y1, x1 + w, y1 + w, G0 - 0.3, top, 'ctx');
      B.box('stone', x0 - w, y0, x0, y1, G0 - 0.3, top, 'ctx'); B.box('stone', x1, y0, x1 + w, y1, G0 - 0.3, top, 'ctx');
      B.flush(A.groups);
      const wm = new T.ShaderMaterial({
        uniforms: Object.assign({ box: { value: new T.Vector4(x0, y0, x1, y1) } }, R.uni),
        vertexShader: 'varying vec3 vW; void main(){ vW = (modelMatrix*vec4(position, 1.0)).xyz; gl_Position = projectionMatrix*viewMatrix*vec4(vW, 1.0); }',
        fragmentShader: [
          '#include <packing>',
          'varying vec3 vW; uniform vec4 box; uniform float time; uniform vec3 sunDir; uniform vec3 sunCol; uniform vec3 zen; uniform vec3 hor; uniform float night; uniform sampler2D tShadow; uniform mat4 shadowM;',
          A.glslNoise,
          'float wave(vec2 p){ return vnoise(p*1.3 + time*vec2(0.33, 0.21))*0.55 + vnoise(p*2.9 - time*vec2(0.41, -0.35))*0.28 + vnoise(p*6.7 + time*vec2(-0.6, 0.5))*0.13; }', // the surface, pushed by drifting noise
          'float drop(vec2 p){ float s = 0.0; for (int i = 0; i < 3; i++) { float k = floor(time*0.33 + float(i)*0.37), a = fract(time*0.33 + float(i)*0.37); vec2 c = mix(box.xy, box.zw, vec2(h21(vec2(k, float(i))), h21(vec2(float(i) + 7.0, k)))); float d = length(p - c) - a*3.4; s += sin(d*9.0)*exp(-d*d*5.0)*(1.0 - a)*(1.0 - a); } return s*0.05; }', // rings from falling drops
          'float surf(vec2 p){ return wave(p)*0.085 + drop(p)*0.6; }',
          'vec3 sky(vec3 d){ vec3 c = mix(hor, zen, pow(clamp(d.y, 0.0, 1.0), 0.5)); return c; }',
          'float lines(vec2 p){ vec2 g = abs(fract(p) - 0.5); return smoothstep(0.455, 0.485, max(g.x, g.y)); }',
          'void main(){',
          '  vec2 p = vW.xz; float e = 0.05, h = surf(p); vec3 n = normalize(vec3(-(surf(p + vec2(e, 0.0)) - h)/e, 1.0, -(surf(p + vec2(0.0, e)) - h)/e));',
          '  vec3 V = normalize(cameraPosition - vW), L = normalize(sunDir);',
          '  float F = 0.02 + 0.98*pow(1.0 - max(dot(n, V), 0.0), 5.0);',                               // mirror-like at a low angle, clear from above
          '  vec4 s = shadowM*vec4(vW, 1.0); float lit = step(s.z - 0.0012, unpackRGBAToDepth(texture2D(tShadow, s.xy)));',
          '  vec3 r = refract(-V, n, 0.75); float deep = 1.5; vec2 f = p + r.xz/max(-r.y, 0.2)*deep;',    // where the bent sight line meets the tiled floor
          '  float edge = min(min(f.x - box.x, box.z - f.x), min(f.y - box.y, box.w - f.y));',
          '  vec3 tile = mix(vec3(0.16, 0.36, 0.37), vec3(0.10, 0.27, 0.30), h21(floor(f*2.0))); tile = mix(tile, vec3(0.42, 0.50, 0.48), lines(f*2.0)*0.7); tile *= edge < 0.0 ? 0.6 : 1.0;',
          '  float ca = abs(vnoise(f*2.3 + time*vec2(0.5, 0.33)) - vnoise(f*2.3 - time*vec2(0.42, 0.5) + 9.0)); ca = pow(1.0 - clamp(ca*2.4, 0.0, 1.0), 5.0);', // caustics: light focused by the waves
          '  vec3 amb = (hor + zen)*0.32 + vec3(0.05, 0.04, 0.03)*night;',
          '  vec3 under = tile*(amb + sunCol*lit*max(L.y, 0.0)*(0.55 + 1.5*ca)*0.75); under = mix(under, vec3(0.03, 0.13, 0.14)*(amb + 0.35*sunCol*lit*max(L.y, 0.0)), 0.38);', // the water's own colour with depth
          '  vec3 R_ = reflect(-V, n); R_.y = abs(R_.y); vec3 refl = sky(R_)*(1.0 - 0.45*night);',
          '  float g = max(dot(R_, L), 0.0); refl += sunCol*lit*(pow(g, 900.0)*22.0 + pow(g, 90.0)*0.5);',    // sun glitter, bright enough to bloom
          '  gl_FragColor = vec4(mix(under, refl, F), 1.0);',
          '  #include <tonemapping_fragment>',
          '  #include <colorspace_fragment>',
          '}',
        ].join('\n'),
      });
      const wg = new T.PlaneGeometry(x1 - x0, y1 - y0); wg.rotateX(-Math.PI / 2); wg.translate((x0 + x1) / 2, wl, (y0 + y1) / 2);
      const wmesh = new T.Mesh(wg, wm); wmesh.name = 'water'; ctx.add(wmesh);
      M.water = wm;
    }

    // --- particles ------------------------------------------------------------------------------
    const points = (n, uniforms, vs, fs) => {
      const g = new T.BufferGeometry(), a = new Float32Array(n * 3), b = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) { for (let k = 0; k < 4; k++) b[i * 4 + k] = rnd(); }
      g.setAttribute('position', new T.BufferAttribute(a, 3)); g.setAttribute('seed', new T.BufferAttribute(b, 4));
      const m = new T.Points(g, new T.ShaderMaterial({ uniforms, vertexShader: vs, fragmentShader: fs, transparent: true, depthWrite: false, blending: T.AdditiveBlending }));
      m.frustumCulled = false; m.renderOrder = 7; scene.add(m);
      return m;
    };
    const PH = { value: 700 }; // pixels per unit slope: keeps specks a true size
    R.ph = PH;
    /* Dust: 900 specks in a box that travels with the viewer. Each asks the sun's shadow map whether it
       hangs in sunlight; only those that do can be seen. */
    R.dust = points(900, Object.assign({ ph: PH, lo: { value: new T.Vector3(-0.6, P.GF, 0.3) }, hi: { value: new T.Vector3(30, P.H, 46.6) } }, R.uni), [
      '#include <packing>',
      'attribute vec4 seed; uniform float time; uniform float ph; uniform vec3 lo; uniform vec3 hi; uniform mat4 shadowM; uniform sampler2D tShadow; varying float vA;',
      'void main(){',
      '  vec3 S = vec3(17.0, 9.0, 17.0), dr = vec3(sin(time*0.13 + seed.w*40.0)*0.6 + time*0.05, sin(time*0.21 + seed.w*70.0)*0.35 - time*0.03, cos(time*0.11 + seed.w*55.0)*0.6);',
      '  vec3 w = cameraPosition + (fract(seed.xyz + (dr - cameraPosition)/S) - 0.5)*S;',
      '  vec4 s = shadowM*vec4(w, 1.0); float lit = step(s.z - 0.0008, unpackRGBAToDepth(texture2D(tShadow, s.xy)));',
      '  lit *= step(lo.x, w.x)*step(w.x, hi.x)*step(lo.y, w.y)*step(w.y, hi.y)*step(lo.z, w.z)*step(w.z, hi.z);',
      '  vec4 mv = viewMatrix*vec4(w, 1.0); float z = -mv.z;',
      '  vA = lit*smoothstep(0.8, 2.0, z)*smoothstep(9.0, 5.0, z)*(0.35 + 0.65*pow(0.5 + 0.5*sin(time*(0.7 + seed.w) + seed.x*30.0), 2.0));',
      '  gl_Position = vA > 0.01 ? projectionMatrix*mv : vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = clamp((0.010 + 0.016*seed.w)*ph/z, 1.0, 5.0);',
      '}'].join('\n'), 'uniform vec3 sunCol; varying float vA; void main(){ vec2 d = gl_PointCoord - 0.5; float a = smoothstep(0.5, 0.0, length(d)); gl_FragColor = vec4(sunCol*vA*a*0.55, 1.0); }');
    // fireflies over the garden after dark
    R.flies = points(70, Object.assign({ ph: PH, base: { value: G0 } }, R.uni), [
      'attribute vec4 seed; uniform float time; uniform float ph; uniform float base; uniform float night; varying float vA;',
      'void main(){ float t = time*(0.18 + 0.2*seed.w);',
      '  vec3 w = vec3(mix(-27.0, -3.5, seed.x) + sin(t*2.1 + seed.z*20.0)*1.6, base + 0.8 + seed.y*4.2 + sin(t*3.0 + seed.x*30.0)*0.5, mix(-4.0, 50.0, seed.z) + cos(t*1.7 + seed.y*25.0)*1.6);',
      '  vec4 mv = viewMatrix*vec4(w, 1.0); vA = night*pow(max(sin(time*(0.8 + seed.w) + seed.x*50.0), 0.0), 3.0)*smoothstep(130.0, 60.0, -mv.z);',
      '  gl_Position = vA > 0.01 ? projectionMatrix*mv : vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = clamp(0.09*ph/-mv.z, 1.5, 9.0); }'].join('\n'),
    'varying float vA; void main(){ vec2 d = gl_PointCoord - 0.5; float r = length(d), a = smoothstep(0.5, 0.05, r); gl_FragColor = vec4(vec3(0.85, 1.0, 0.32)*vA*a*(1.2 + 5.0*smoothstep(0.2, 0.0, r)), 1.0); }');

    ctx.updateMatrixWorld(true);
    A.setFoliage(A.foliage === undefined ? 1 : A.foliage);
  };

  // how much of the grass is drawn (post.js sets it with the effects level)
  A.setFoliage = function (k) {
    A.foliage = k;
    if (!R) return;
    for (const m of R.grass) m.count = Math.max(1, Math.round(m.userData.full * k));
    if (R.dust) R.dust.visible = k >= 0.5;
  };
  A.natureCut = (cut) => { if (R && R.dust) R.dust.visible = cut === 'none' && (A.foliage === undefined || A.foliage >= 0.5); };
  A.natureMood = function (o, day, dusk, night) {
    if (!R) return;
    const u = R.uni, k = 0.62 * o.env + 0.05;
    A.skyAmb.value.setRGB((o.zen[0] * 0.5 + o.hor[0] * 0.5) * k + 0.004 * night, (o.zen[1] * 0.5 + o.hor[1] * 0.5) * k + 0.004 * night, (o.zen[2] * 0.5 + o.hor[2] * 0.5) * k + 0.006 * night);
    u.sunDir.value.set(o.d[0], o.d[1], o.d[2]).normalize();
    u.sunCol.value.set(o.c[0], o.c[1], o.c[2]).multiplyScalar(o.i / 3.14159);
    u.zen.value.set(o.zen[0], o.zen[1], o.zen[2]); u.hor.value.set(o.hor[0], o.hor[1], o.hor[2]); u.night.value = night;
    if (R.flies) R.flies.visible = night > 0.05;
  };
  A.natureStep = function (dt, camera) {
    A.clock.value += dt;
    if (!R) return;
    const s = A.sun && A.sun.shadow;
    if (s && s.map) { R.uni.tShadow.value = s.map.texture; R.uni.shadowM.value.copy(s.matrix); }
    const h = A.fx ? A.fx.size[1] : A.renderer.domElement.height;
    R.ph.value = (camera.projectionMatrix.elements[5] * h) / 2;
  };
})();

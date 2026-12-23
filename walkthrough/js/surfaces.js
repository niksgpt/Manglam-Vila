/* How surfaces take the light, beyond plain colour:
     subsurface scattering  leaves, curtains, sheers, lamp shades and white marble let some light
                            through: a leaf against the sun glows, a sunlit curtain warms the room side
     relief                 the brick, felt, stone, slats and weave textures also shape the surface
     glass                  clear panes that mirror the sky at a glance and never catch false sun
     wind                   foliage bends in gusts (a noise field drifting over the garden)
   Built on the standard PBR materials, so shadows, lamps and the sky's reflections all still apply. */
(function () {
  const A = (window.APP = window.APP || {});
  const T = window.THREE;
  if (!T) return;
  A.clock = { value: 0 };                       // seconds, moved on by natureStep (nature.js)
  A.skyAmb = { value: new T.Color(0.3, 0.3, 0.32) }; // the sky's soft light on matt foliage (set with the hour)
  A.windV = { value: new T.Vector3(1, 0, 0.45) }; // which way it blows, and how hard

  const NOISE = [
    'float h21(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x*p.y); }',
    'float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0 - 2.0*f);',
    '  return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y); }',
  ].join('\n');
  A.glslNoise = NOISE;

  /* o: { color: tint of the light that comes through, amount, thick: feet of the thing itself to ignore in the
          shadow map (so it does not shade its own back), soft: true = keep the modelled normals on both faces,
          wind: { height, bend, flutter } } */
  A.subsurface = function (m, o) {
    if (!m) return m;
    const u = { sssCol: { value: new T.Color(o.color === undefined ? 0xffffff : o.color) }, sssAmt: { value: o.amount === undefined ? 1 : o.amount }, sssThick: { value: (o.thick || 0.4) / 240 } };
    const w = o.wind, sky = m.isMeshLambertMaterial; // the matt shader has no sky reflection, so the sky's soft light is added here
    if (sky) u.skyAmb = A.skyAmb;
    if (w) { u.windH = { value: w.height }; u.windB = { value: w.bend }; u.windF = { value: w.flutter || 0 }; u.time = A.clock; u.windV = A.windV; }
    m.userData.sss = u;
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, u);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec3 sssCol; uniform float sssAmt; uniform float sssThick;' + (sky ? ' uniform vec3 skyAmb;' : ''))
        .replace('#include <lights_fragment_begin>', [
          '#include <lights_fragment_begin>',
          '#if NUM_DIR_LIGHTS > 0',
          '{ vec3 L = directionalLights[0].direction; float behind = max(dot(-geometryNormal, L), 0.0), ahead = pow(max(dot(geometryViewDir, -normalize(L + geometryNormal*0.3)), 0.0), 4.0), sh = 1.0;',
          '#if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0',
          '  if (receiveShadow) { vec4 sc = vDirectionalShadowCoord[0]; sc.z -= sssThick; sh = getShadow(directionalShadowMap[0], directionalLightShadows[0].shadowMapSize, directionalLightShadows[0].shadowBias, directionalLightShadows[0].shadowRadius, sc); }',
          '#endif',
          '  reflectedLight.directDiffuse += directionalLights[0].color*sh*(behind*0.55 + ahead*0.8)*sssAmt*material.diffuseColor*sssCol*RECIPROCAL_PI; }',
          '#endif',
          sky ? 'reflectedLight.indirectDiffuse += skyAmb*material.diffuseColor*(0.55 + 0.45*inverseTransformDirection(geometryNormal, viewMatrix).y);' : '',
          // a little of the lamps' light comes through too
          '#if NUM_POINT_LIGHTS > 0',
          '{ IncidentLight il; for (int i = 0; i < NUM_POINT_LIGHTS; i++) { getPointLightInfo(pointLights[i], geometryPosition, il); reflectedLight.directDiffuse += il.color*max(dot(-geometryNormal, il.direction), 0.0)*0.25*sssAmt*material.diffuseColor*sssCol*RECIPROCAL_PI; } }',
          '#endif',
        ].join('\n'));
      if (o.soft) sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(vNormal);');
      if (w) {
        sh.vertexShader = sh.vertexShader
          .replace('#include <common>', '#include <common>\nuniform float windH; uniform float windB; uniform float windF; uniform float time; uniform vec3 windV;\n' + NOISE)
          .replace('#include <begin_vertex>', [
            '#include <begin_vertex>',
            'vec3 ip = vec3(0.0);',
            '#ifdef USE_INSTANCING',
            '  ip = instanceMatrix[3].xyz;',
            '#endif',
            '{ float h = clamp(position.y/windH, 0.0, 1.0), g = vnoise(ip.xz*0.045 - windV.xz*time*0.32)*1.3 - 0.3 + 0.35*sin(time*1.7 + ip.x*0.3 + ip.z*0.21);', // gusts crossing the garden
            '  transformed.xz += windV.xz*g*h*h*windB;',
            '  transformed += objectNormal*sin(time*4.6 + position.x*5.0 + position.z*7.0 + ip.x)*windF*h*(0.5 + g); }',
          ].join('\n'));
      }
    };
    m.customProgramCacheKey = () => 'sss' + (o.soft ? 's' : '') + (w ? 'w' : '') + (sky ? 'k' : '');
    m.needsUpdate = true;
    return m;
  };

  /* Relief: the texture's own light and dark push the surface in and out. Called again when a style
     swaps a texture. The number is how strong it reads. */
  const RELIEF = { plaster: 1.5, felt: 1.5, brick: 2.2, stone: 1.1, stonefloor: 1.0, cladding: 1.6, fluted: 1.5, wpc: 1.6, curtainFab: 0.9, joinery: 0.35, deck: 0.6 };
  A.relief = function () {
    const M = A.M;
    for (const k in RELIEF) { const m = M[k]; if (m && m.map && m.bumpMap !== m.map) { m.bumpMap = m.map; m.bumpScale = RELIEF[k]; m.needsUpdate = true; } }
  };

  A.buildSurfaces = function () {
    const M = A.M;
    A.relief();
    // leaves: potted plants indoors; the garden's own leaves are in nature.js
    A.subsurface(M.leafFine, { color: 0xc8e060, amount: 1.5, thick: 0.25 });
    A.subsurface(M.leafFine2, { color: 0xd4e86c, amount: 1.5, thick: 0.25 });
    // cloth: sun on the far side warms the near side
    A.subsurface(M.curtainFab, { color: 0xffe2bd, amount: 1.0, thick: 0.55 });
    A.subsurface(M.sheer, { color: 0xfff4e2, amount: 1.3, thick: 0.4 });
    A.subsurface(M.glowSoft, { color: 0xffd9a8, amount: 0.8, thick: 0.9 });
    // white marble: light sinks in a little before it comes back
    A.subsurface(M.stairMarble, { color: 0xfff1e4, amount: 0.35, thick: 0.35 });
    // clear glass: almost no colour of its own, only reflections, stronger at a glancing angle; added over the view
    for (const [k, c, a, e] of [['glass', 0x0a1011, 0.07, 1.7], ['railglass', 0x0d1614, 0.1, 1.7]]) {
      const g = M[k];
      g.color.setHex(c); g.metalness = 0; g.roughness = 0.03; g.opacity = a; g.envMapIntensity = e;
      g.blending = T.CustomBlending; g.blendSrc = T.OneFactor; g.blendDst = T.OneMinusSrcAlphaFactor; g.blendEquation = T.AddEquation;
      g.needsUpdate = true;
    }
  };
})();

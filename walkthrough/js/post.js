/* The picture pipeline. The scene is drawn in high dynamic range at a reduced size, then:
     1. depth pre-pass     hidden surfaces are found first, so only what is seen is shaded
     2. scene              PBR materials, sun shadow map, room lamps, emissive fittings
     3. AO + light shafts  ambient occlusion from the depth buffer, and volumetric sunlight: each
                           sight line through the house is marched through the sun's shadow map (half size)
     4. temporal upscale   frames drawn a fraction of a pixel apart are gathered into one full-size,
                           anti-aliased picture (this replaces 4x MSAA, at a fraction of its cost)
     5. bloom              lamps, sky glints and other bright light spill softly over their edges
     6. finish             ACES filmic tone mapping, colour grading by time of day, vignette
   Levels (A.fx.setLevel): 'high' everything, 'balanced' lighter AO and shafts, 'light' no AO or shafts.
   Without the needed graphics support A.buildPost returns null and main.js draws the scene plainly. */
(function () {
  const A = (window.APP = window.APP || {});
  const T = window.THREE;
  if (!T) return;

  A.fxSupported = function () {
    try {
      const gl = document.createElement('canvas').getContext('webgl2');
      const ok = !!(gl && gl.getExtension('EXT_color_buffer_float'));
      const lose = gl && gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
      return ok;
    } catch (err) { return false; }
  };

  const VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
  const DEPTH = [
    'uniform sampler2D tDepth; uniform vec4 P; uniform vec4 Q;', // P = (P00, P11, P20, P21), Q = (P22, P32)
    'float viewZ(float d){ return -Q.y / (d*2.0 - 1.0 + Q.x); }', // negative, in front of the camera
    'vec3 viewAt(vec2 uv, float d){ float z = viewZ(d); vec2 n = uv*2.0 - 1.0; return vec3(-z*(n + P.zw)/P.xy, z); }',
    'vec3 viewPos(vec2 uv){ return viewAt(uv, texture2D(tDepth, uv).x); }',
  ].join('\n');
  const IGN = 'float ign(vec2 p){ return fract(52.9829189*fract(dot(p, vec2(0.06711056, 0.00583715)))); }';

  const AO_FRAG = [
    '#include <packing>',
    'varying vec2 vUv; uniform vec2 res; uniform float frame; uniform mat4 camW; uniform mat4 shadowM; uniform sampler2D tShadow;',
    'uniform vec3 boxLo; uniform vec3 boxHi; uniform vec3 sunDir; uniform float shaft; uniform float radius;',
    DEPTH, IGN,
    'void main(){',
    '  float d = texture2D(tDepth, vUv).x;',
    '  vec3 p = viewAt(vUv, d);',
    '  float noise = fract(ign(gl_FragCoord.xy) + frame*0.61803399);',
    '  float ao = 1.0;',
    '  #if AO_TAPS > 0',
    '  if (d < 0.99999 && -p.z < 160.0) {',
    '    vec2 px = 1.0/res;',
    '    vec3 r = viewPos(vUv + vec2(px.x, 0.0)) - p, l = p - viewPos(vUv - vec2(px.x, 0.0));',
    '    vec3 t = viewPos(vUv + vec2(0.0, px.y)) - p, b = p - viewPos(vUv - vec2(0.0, px.y));',
    '    vec3 n = normalize(cross(abs(r.z) < abs(l.z) ? r : l, abs(t.z) < abs(b.z) ? t : b));',
    '    float scr = min(radius*P.y*0.5/-p.z, 0.22), rad2 = radius*radius, sum = 0.0;', // sample ring on the screen
    '    float bias = 0.012 - p.z*0.0022, aspect = res.x/res.y;',
    '    for (int i = 0; i < AO_TAPS; i++) {',
    '      float a = (float(i) + noise)/float(AO_TAPS), ang = a*18.8496 + noise*6.2832, rr = a*scr;',
    '      vec3 q = viewPos(vUv + vec2(cos(ang)/aspect, sin(ang))*rr) - p;',
    '      float vv = dot(q, q), f = max(1.0 - vv/rad2, 0.0);',
    '      sum += f*f*max(dot(q, n) - bias, 0.0)/(vv + 0.03);',
    '    }',
    '    ao = clamp(1.0 - sum*1.9*radius/float(AO_TAPS), 0.0, 1.0);',
    '    ao = mix(ao, 1.0, smoothstep(90.0, 160.0, -p.z));',
    '  }',
    '  #endif',
    '  float beam = 0.0;',
    '  #if SHAFT_STEPS > 0',
    '  if (shaft > 0.0) {', // sunlight hanging in the air of the rooms: only the stretch inside the house is marched
    '    vec3 ro = camW[3].xyz, wp = (camW*vec4(p, 1.0)).xyz, rd = wp - ro;',
    '    float len = min(length(rd), 90.0); rd = normalize(rd);',
    '    vec3 inv = 1.0/(rd + vec3(equal(rd, vec3(0.0)))*1e-5), ta = (boxLo - ro)*inv, tb = (boxHi - ro)*inv;',
    '    vec3 tn = min(ta, tb), tf = max(ta, tb);',
    '    float t0 = max(max(max(tn.x, tn.y), tn.z), 0.0), t1 = min(min(min(tf.x, tf.y), tf.z), len);',
    '    if (t1 > t0) {',
    '      float dt = (t1 - t0)/float(SHAFT_STEPS), lit = 0.0;',
    '      vec4 s0 = shadowM*vec4(ro + rd*(t0 + noise*dt), 1.0), ds = shadowM*vec4(rd*dt, 0.0);',
    '      for (int i = 0; i < SHAFT_STEPS; i++) { vec3 s = s0.xyz + ds.xyz*float(i); lit += step(s.z - 0.0006, unpackRGBAToDepth(texture2D(tShadow, s.xy))); }',
    '      float c = dot(rd, sunDir), g = 0.62, hg = (1.0 - g*g)/pow(1.0 + g*g - 2.0*g*c, 1.5);', // brighter looking toward the sun
    '      beam = lit*dt*shaft*(0.35 + 0.65*hg);',
    '    }',
    '  }',
    '  #endif',
    '  gl_FragColor = vec4(ao, beam, -p.z, 1.0);',
    '}',
  ].join('\n');

  // edge-aware blur of AO and shafts (z = distance, kept as it is)
  const BLUR_FRAG = [
    'varying vec2 vUv; uniform sampler2D tMap; uniform vec2 dir;',
    'void main(){',
    '  vec4 c = texture2D(tMap, vUv); vec2 s = c.xy; float w = 1.0;',
    '  for (int i = 1; i <= 2; i++) for (int k = -1; k <= 1; k += 2) {',
    '    vec4 q = texture2D(tMap, vUv + dir*float(i*k)*1.35);',
    '    float g = (i == 1 ? 0.8 : 0.45)*exp(-abs(q.z - c.z)*9.0/(0.4 + c.z*0.12)); s += q.xy*g; w += g;',
    '  }',
    '  gl_FragColor = vec4(s/w, c.z, 1.0);',
    '}',
  ].join('\n');

  const MIX_FRAG = [
    'varying vec2 vUv; uniform sampler2D tScene; uniform sampler2D tAO; uniform vec2 aoRes; uniform vec3 beamCol; uniform float aoOn; uniform vec3 haze; uniform float hazeAmt;',
    DEPTH,
    'void main(){',
    '  vec3 c = max(texture2D(tScene, vUv).rgb, vec3(0.0)); c = min(c, vec3(40.0)); if (!(c.r + c.g + c.b < 1e5)) c = vec3(0.0);',
    '  float d = texture2D(tDepth, vUv).x, z = -viewZ(d);',
    '  if (aoOn > 0.0) {', // the four half-size samples around this pixel, those at the same distance counting most
    '    vec2 f = vUv*aoRes - 0.5, b = floor(f), k = f - b; vec2 s = vec2(0.0); float w = 1e-4;',
    '    for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {',
    '      vec4 q = texture2D(tAO, (b + vec2(float(i), float(j)) + 0.5)/aoRes);',
    '      float g = (i == 0 ? 1.0 - k.x : k.x)*(j == 0 ? 1.0 - k.y : k.y) + 0.02;',
    '      g *= exp(-abs(q.z - z)*8.0/(0.3 + z*0.08)) + 1e-3; s += q.xy*g; w += g;',
    '    }',
    '    s /= w;',
    '    float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));',
    '    float ao = mix(1.0, s.x, aoOn*(1.0 - 0.75*smoothstep(0.9, 2.4, lum)));', // direct sun and lamps are not darkened
    '    vec3 tint = c/(lum + 0.05);',
    '    c *= mix(vec3(ao), vec3(1.0), (1.0 - ao)*0.28*clamp(tint, 0.0, 1.4));',  // light bounced between coloured walls
    '    c += beamCol*s.y;',
    '  }',
    '  if (hazeAmt > 0.0 && d < 0.99999) c = mix(c, haze, (1.0 - exp(-max(z - 40.0, 0.0)*hazeAmt)));', // distance haze outdoors
    '  gl_FragColor = vec4(c, min(z, 6000.0));', // distance rides along for the next step
    '}',
  ].join('\n');

  /* Temporal upscale. Each frame the camera is shifted by a fraction of a pixel (jit); every full-size
     pixel gathers the nearest small-frame samples, and blends them into its own past, found again
     through the depth buffer. The past is limited to the colours around it now, so nothing trails. */
  const TAA_FRAG = [
    'varying vec2 vUv; uniform sampler2D tCur; uniform sampler2D tHist; uniform vec2 inRes; uniform vec2 outRes; uniform vec2 jit; uniform float reset;',
    'uniform mat4 camW; uniform mat4 prevVP; uniform float keep; uniform float age; uniform vec4 P;',
    'vec3 tm(vec3 c){ return c/(1.0 + max(c.r, max(c.g, c.b))); }',
    'vec3 itm(vec3 c){ return c/max(1.0 - max(c.r, max(c.g, c.b)), 0.004); }',
    'vec3 yc(vec3 c){ return vec3(dot(c, vec3(0.25, 0.5, 0.25)), dot(c, vec3(0.5, 0.0, -0.5)), dot(c, vec3(-0.25, 0.5, -0.25))); }',
    'vec3 cy(vec3 c){ return vec3(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z); }',
    'void main(){',
    '  vec2 q = vUv*inRes, base = floor(q - jit), lim = 0.5/inRes; vec3 sum = vec3(0.0), m1 = vec3(0.0), m2 = vec3(0.0); float ws = 0.0, near = 1e9, best = 9.0, r2 = outRes.x*outRes.x/(inRes.x*inRes.x);',
    '  for (int n = 0; n < 5; n++) {',
    '    vec2 k = n == 0 ? vec2(0.0) : n == 1 ? vec2(1.0, 0.0) : n == 2 ? vec2(-1.0, 0.0) : n == 3 ? vec2(0.0, 1.0) : vec2(0.0, -1.0);',
    '    vec2 t = base + k + 0.5, o = t + jit - q; vec4 s = texture2D(tCur, clamp(t/inRes, lim, 1.0 - lim));',
    '    vec3 c = yc(tm(s.rgb)); float d2 = dot(o, o), w = exp(-2.2*d2*r2) + 0.003*exp(-2.6*d2); sum += c*w; ws += w; m1 += c; m2 += c*c; best = min(best, d2); near = min(near, s.a);',
    '  }',
    '  vec3 cur = sum/ws, mu = m1/5.0, sg = sqrt(max(m2/5.0 - mu*mu, vec3(0.0)));',
    '  vec3 vp = vec3(near*(vUv*2.0 - 1.0 + P.zw)/P.xy, -near); vec4 pc = prevVP*(camW*vec4(vp, 1.0)); vec2 puv = pc.xy/pc.w*0.5 + 0.5;',
    '  bool off = reset > 0.5 || pc.w <= 0.0 || puv.x < 0.0 || puv.y < 0.0 || puv.x > 1.0 || puv.y > 1.0;',
    '  if (off) { gl_FragColor = vec4(itm(max(cy(cur), vec3(0.0))), 1.0); return; }',
    '  float move = length((puv - vUv)*outRes); vec3 h;',
    '  if (move < 0.02 || sg.x < 0.012) h = texture2D(tHist, puv).rgb;',    // still, or a plain wall: one plain read is enough
    '  else {', // the past read with a sharp (Catmull-Rom) filter, so moving does not soften it a little more each frame
    '    vec2 sp = puv*outRes, t1 = floor(sp - 0.5) + 0.5, f = sp - t1, w0 = f*(-0.5 + f*(1.0 - 0.5*f)), w1 = 1.0 + f*f*(-2.5 + 1.5*f), w2 = f*(0.5 + f*(2.0 - 1.5*f)), w3 = f*f*(-0.5 + 0.5*f), wm = w1 + w2;',
    '    vec2 a0 = (t1 - 1.0)/outRes, a3 = (t1 + 2.0)/outRes, am = (t1 + w2/wm)/outRes;',
    '    vec4 q0 = vec4(texture2D(tHist, vec2(am.x, a0.y)).rgb, 1.0)*wm.x*w0.y + vec4(texture2D(tHist, vec2(a0.x, am.y)).rgb, 1.0)*w0.x*wm.y + vec4(texture2D(tHist, am).rgb, 1.0)*wm.x*wm.y + vec4(texture2D(tHist, vec2(a3.x, am.y)).rgb, 1.0)*w3.x*wm.y + vec4(texture2D(tHist, vec2(am.x, a3.y)).rgb, 1.0)*wm.x*w3.y;',
    '    h = q0.rgb/q0.a;',
    '  }',
    '  h = yc(tm(max(h, vec3(0.0))));',
    '  vec3 half_ = sg*mix(2.4, 1.25, clamp(move*0.25, 0.0, 1.0)) + 0.004, dv = h - mu, a = abs(dv/half_); float ma = max(a.x, max(a.y, a.z));',
    '  if (ma > 1.0) h = mu + dv/ma;',
    '  float close = exp(-2.2*best*r2);',                                   // this frame has a sample right here
    '  float k = mix(move < 0.02 ? 0.01 : 0.045, keep, close) + clamp(move*0.004, 0.0, 0.06);',
    '  k = max(k, (0.2 + 0.8*close)/(age*0.5 + 1.0));',                     // after a cut the first frames count for more, so it sharpens at once
    '  gl_FragColor = vec4(itm(clamp(cy(mix(h, cur, k)), 0.0, 0.995)), 1.0);',
    '}',
  ].join('\n');

  const DOWN_FRAG = [
    'varying vec2 vUv; uniform sampler2D tMap; uniform vec2 px; uniform float first;',
    'vec3 s(vec2 o){ vec3 c = texture2D(tMap, vUv + o*px).rgb;',
    '  if (first > 0.5) { float l = max(c.r, max(c.g, c.b)); c *= smoothstep(1.15, 3.2, l); c /= 1.0 + 0.12*l; } return c; }', // only what is brighter than white
    'void main(){ gl_FragColor = vec4((s(vec2(0.0))*4.0 + s(vec2(1.0, 1.0)) + s(vec2(-1.0, 1.0)) + s(vec2(1.0, -1.0)) + s(vec2(-1.0, -1.0)))/8.0, 1.0); }',
  ].join('\n');
  const UP_FRAG = [
    'varying vec2 vUv; uniform sampler2D tMap; uniform sampler2D tBase; uniform vec2 px; uniform float amt;',
    'vec3 s(vec2 o){ return texture2D(tMap, vUv + o*px).rgb; }',
    'void main(){ vec3 c = s(vec2(-2.0, 0.0)) + s(vec2(2.0, 0.0)) + s(vec2(0.0, 2.0)) + s(vec2(0.0, -2.0)) + 2.0*(s(vec2(1.0, 1.0)) + s(vec2(-1.0, 1.0)) + s(vec2(1.0, -1.0)) + s(vec2(-1.0, -1.0)));',
    '  gl_FragColor = vec4(texture2D(tBase, vUv).rgb + c/12.0*amt, 1.0); }',
  ].join('\n');

  const FINAL_FRAG = [
    'varying vec2 vUv; uniform sampler2D tMap; uniform sampler2D tBloom; uniform vec2 px; uniform float bloom; uniform float exposure; uniform float sharp;',
    'uniform vec3 shadowTint; uniform vec3 lightTint; uniform float sat; uniform float contrast; uniform float vig; uniform float frame;',
    'vec3 fit(vec3 v){ vec3 a = v*(v + 0.0245786) - 0.000090537, b = v*(0.983729*v + 0.4329510) + 0.238081; return a/b; }',
    'vec3 aces(vec3 c){',                                                    // the ACES filmic curve, as in Three.js
    '  const mat3 I = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);',
    '  const mat3 O = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);',
    '  return clamp(O*fit(I*(c*exposure/0.6)), 0.0, 1.0); }',
    'void main(){',
    '  vec3 c = texture2D(tMap, vUv).rgb;',
    '  vec3 n = texture2D(tMap, vUv + vec2(px.x, 0.0)).rgb, s = texture2D(tMap, vUv - vec2(px.x, 0.0)).rgb, e = texture2D(tMap, vUv + vec2(0.0, px.y)).rgb, w = texture2D(tMap, vUv - vec2(0.0, px.y)).rgb;',
    '  vec3 lo = min(c, min(min(n, s), min(e, w))), hi = max(c, max(max(n, s), max(e, w)));',
    '  c = clamp(c + (c - (n + s + e + w)*0.25)*sharp, lo, hi);',             // crispness back, without halos
    '  c += texture2D(tBloom, vUv).rgb*bloom;',
    '  c = aces(c);',
    '  c = mix(c*12.92, 1.055*pow(max(c, vec3(0.0031308)), vec3(1.0/2.4)) - 0.055, step(vec3(0.0031308), c));',
    '  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));',                      // colour grading, on the finished picture
    '  c = mix(vec3(l), c, sat);',
    '  c = mix(c, c*c*(3.0 - 2.0*c), contrast);',
    '  c *= mix(shadowTint, lightTint, smoothstep(0.08, 0.85, l));',
    '  vec2 v = vUv - 0.5; c *= 1.0 - vig*smoothstep(0.18, 0.62, dot(v, v)*1.35);',
    '  c += (fract(sin(dot(gl_FragCoord.xy + frame, vec2(12.9898, 78.233)))*43758.5453) - 0.5)/255.0;', // no banding in the sky
    '  gl_FragColor = vec4(c, 1.0);',
    '}',
  ].join('\n');

  const LEVELS = {
    high: { ao: 10, shafts: 14, aoScale: 0.5, foliage: 1, bloom: 4 },
    balanced: { ao: 7, shafts: 9, aoScale: 0.4, foliage: 0.6, bloom: 4 },
    light: { ao: 0, shafts: 0, aoScale: 0.5, foliage: 0.25, bloom: 3 },
  };

  /* Work the eye cannot see, taken out of the standard materials (only when this pipeline is running, since its
     frame-to-frame smoothing is what makes the first one possible):
       shadows     6 samples on a disk turned differently each frame, in place of 17 fixed ones
       room lamps  the gloss of a lamp is worked out only on surfaces smooth enough to show it
       sky mirror  very rough surfaces take the sky's soft light instead of looking up a reflection */
  let trimmed = false;
  function trimShaders() {
    if (trimmed) return;
    trimmed = true;
    const C = T.ShaderChunk;
    const swap = (name, from, to) => { const was = C[name], now = was.replace(from, () => to); if (now === was) console.warn('shader left as it was:', name); C[name] = now; };
    const sh = C.shadowmap_pars_fragment, i = sh.indexOf('#if defined( SHADOWMAP_TYPE_PCF )'), j = sh.indexOf('#elif defined( SHADOWMAP_TYPE_PCF_SOFT )');
    if (i > 0 && j > i) C.shadowmap_pars_fragment = sh.slice(0, i) + [
      '#if defined( SHADOWMAP_TYPE_PCF )',
      '  vec2 texel = vec2(1.0)/shadowMapSize; shadow = 0.0;', // the turn of the disk for this frame travels in the far decimals of the radius
      '  float turn = 6.2832*fract(52.9829189*fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + fract(shadowRadius*100.0));',
      '  for (int k = 0; k < 6; k++) { float a = float(k)*2.39996 + turn, d = sqrt((float(k) + 0.5)/6.0)*shadowRadius; shadow += texture2DCompare(shadowMap, shadowCoord.xy + vec2(cos(a), sin(a))*d*texel, shadowCoord.z); }',
      '  shadow /= 6.0;', ''].join('\n') + sh.slice(j);
    else console.warn('shadow filter left as it was');
    swap('lights_fragment_begin', 'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );', [
      '#ifdef STANDARD',
      '  if (material.roughness > 0.5) reflectedLight.directDiffuse += directLight.color*saturate(dot(geometryNormal, directLight.direction))*BRDF_Lambert(material.diffuseColor);',
      '  else',
      '#endif',
      '  RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );'].join('\n'));
    swap('lights_fragment_maps', 'radiance += getIBLRadiance( geometryViewDir, geometryNormal, material.roughness );',
      'if (material.roughness < 0.8) radiance += getIBLRadiance( geometryViewDir, geometryNormal, material.roughness ); else radiance += iblIrradiance*RECIPROCAL_PI;');
    // the inner picture is smaller than the finished one, so textures would be read too coarsely: ask for finer detail
    swap('map_fragment', 'texture2D( map, vMapUv )', 'texture2D( map, vMapUv, -0.9 )');
  }

  A.buildPost = function (renderer, scene, camera) {
    trimShaders();
    const tri = new T.BufferGeometry();
    tri.setAttribute('position', new T.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    tri.setAttribute('uv', new T.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
    const quad = new T.Mesh(tri), qs = new T.Scene(), qc = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    quad.frustumCulled = false; qs.add(quad); qs.matrixWorldAutoUpdate = false;
    const V = (v) => ({ value: v }), v2 = () => new T.Vector2(), v3 = (x, y, z) => new T.Vector3(x, y, z);
    const uP = V(new T.Vector4()), uQ = V(new T.Vector4()), uDepth = V(null), uCamW = V(new T.Matrix4()), uFrame = V(0);
    const dep = { tDepth: uDepth, P: uP, Q: uQ };
    const mat = (frag, uniforms, defines) => new T.ShaderMaterial({ vertexShader: VERT, fragmentShader: frag, uniforms, defines: defines || {}, depthTest: false, depthWrite: false, toneMapped: false });
    const PL = A.plan, hz = (n) => (n === undefined ? 0 : n);
    const mAO = mat(AO_FRAG, Object.assign({ res: V(v2()), frame: uFrame, camW: uCamW, shadowM: V(new T.Matrix4()), tShadow: V(null), boxLo: V(v3(-1, hz(PL.GF), 0)), boxHi: V(v3(30.4, PL.H, 47)), sunDir: V(v3(0, 1, 0)), shaft: V(0), radius: V(1.7) }, dep), { AO_TAPS: 10, SHAFT_STEPS: 14 });
    const mBlur = mat(BLUR_FRAG, { tMap: V(null), dir: V(v2()) });
    const mMix = mat(MIX_FRAG, Object.assign({ tScene: V(null), tAO: V(null), aoRes: V(v2()), beamCol: V(v3(1, 1, 1)), aoOn: V(1), haze: V(v3(1, 1, 1)), hazeAmt: V(0) }, dep));
    const mTAA = mat(TAA_FRAG, Object.assign({ tCur: V(null), tHist: V(null), inRes: V(v2()), outRes: V(v2()), jit: V(v2()), reset: V(1), camW: uCamW, prevVP: V(new T.Matrix4()), keep: V(0.12), age: V(0) }, dep));
    const mDown = mat(DOWN_FRAG, { tMap: V(null), px: V(v2()), first: V(0) });
    const mUp = mat(UP_FRAG, { tMap: V(null), tBase: V(null), px: V(v2()), amt: V(0.85) });
    const mFinal = mat(FINAL_FRAG, { tMap: V(null), tBloom: V(null), px: V(v2()), bloom: V(0.5), exposure: V(1), sharp: V(0.35), shadowTint: V(v3(1, 1, 1)), lightTint: V(v3(1, 1, 1)), sat: V(1.04), contrast: V(0.12), vig: V(0.16), frame: uFrame });

    const rt = (w, h, o) => new T.WebGLRenderTarget(Math.max(1, w), Math.max(1, h), Object.assign({ type: T.HalfFloatType, format: T.RGBAFormat, depthBuffer: false, generateMipmaps: false, minFilter: T.LinearFilter, magFilter: T.LinearFilter }, o || {}));
    let R = null, outW = 0, outH = 0, inW = 0, inH = 0, scale = 0.75, level = 'high', L = LEVELS.high, now = 0.75, still = 0, fr = 0, age = 0, reset = true;
    const REST = 8; // frames without moving before the finer picture is used
    const prevVP = new T.Matrix4(), lastPos = new T.Vector3(1e9, 0, 0), proj = new T.Matrix4(), projI = new T.Matrix4(), lastCut = { v: '' }, lastM = new T.Matrix4();

    const drop = (keys) => { if (R) for (const k of keys) { const v = R[k]; if (!v) continue; (Array.isArray(v) ? v : [v]).forEach((t) => { if (t.depthTexture) t.depthTexture.dispose(); t.dispose(); }); delete R[k]; } };
    /* The small pictures, drawn at the inner size; remade when the speed asks for another size (the full-size
       past is kept). Two sets: one for moving, and a larger one used while the viewer stands still, when
       fine lettering and grain matter more than speed. */
    const STILL = 0.8;
    function inner(k) {
      const w = Math.max(160, Math.round(outW * k)), h = Math.max(90, Math.round(outH * k)), dt = new T.DepthTexture(w, h, T.UnsignedIntType);
      dt.minFilter = dt.magFilter = T.NearestFilter;
      const aw = Math.round(w * L.aoScale), ah = Math.round(h * L.aoScale), near = { minFilter: T.NearestFilter, magFilter: T.NearestFilter };
      return { k, w, h, scene: rt(w, h, { depthBuffer: true, depthTexture: dt }), mix: rt(w, h, near), ao: rt(aw, ah), ao2: rt(aw, ah) };
    }
    const freeIn = (n) => { const q = sets[n]; if (q) { for (const t of [q.scene, q.mix, q.ao, q.ao2]) { if (t.depthTexture) t.depthTexture.dispose(); t.dispose(); } delete sets[n]; } };
    const sets = {};
    function useIn(n) {
      const k = n === 'still' ? Math.max(STILL, scale) : scale;
      if (sets[n] && sets[n].k !== k) freeIn(n);
      const q = sets[n] || (sets[n] = inner(k));
      R.scene = q.scene; R.mix = q.mix; R.ao = q.ao; R.ao2 = q.ao2; inW = q.w; inH = q.h; now = k;
    }
    function buildIn() { freeIn('move'); useIn('move'); }
    function build() {
      drop(['hist', 'down', 'up']);
      R = R || {};
      R.hist = [rt(outW, outH), rt(outW, outH)]; R.down = []; R.up = [];
      let w = outW / 2, h = outH / 2; // the glow is soft: it starts at a quarter of the size
      for (let i = 0; i < L.bloom; i++) { w = Math.round(w / 2); h = Math.round(h / 2); R.down.push(rt(w, h)); if (i < L.bloom - 1) R.up.push(rt(w, h)); }
      freeIn('still'); buildIn();
      reset = true;
    }
    const pass = (m, target) => { quad.material = m; renderer.setRenderTarget(target); renderer.render(qs, qc); };

    /* Depth pre-pass: every solid, still surface of a group joined into one bare mesh, in a scene of its own
       (a handful of draws, no lights). It is drawn first, depth only; the real materials then shade only
       what is in front. */
    const preScene = new T.Scene(), pre = {}, preMat = new T.MeshBasicMaterial({ colorWrite: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 2 });
    preScene.matrixWorldAutoUpdate = false;
    function prepass(key, grp) {
      if (pre[key]) { preScene.remove(pre[key].mesh); pre[key].mesh.geometry.dispose(); delete pre[key]; }
      if (!grp) return;
      grp.updateMatrixWorld(true);
      const v = new T.Vector3(), list = [];
      let nV = 0, nI = 0;
      grp.traverse((o) => {
        if (!o.isMesh || o.isInstancedMesh || !o.visible || Array.isArray(o.material)) return;
        const m = o.material;
        if (m.transparent || m.alphaTest || !m.depthWrite || m.side !== T.FrontSide || m.isShaderMaterial) return;
        list.push(o); nV += o.geometry.attributes.position.count; nI += o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count;
      });
      if (!list.length) return;
      const pos = new Float32Array(nV * 3), idx = new Uint32Array(nI);
      let vo = 0, io = 0;
      for (const o of list) {
        const p = o.geometry.attributes.position, ix = o.geometry.index;
        for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld); pos[(vo + i) * 3] = v.x; pos[(vo + i) * 3 + 1] = v.y; pos[(vo + i) * 3 + 2] = v.z; }
        if (ix) for (let i = 0; i < ix.count; i++) idx[io++] = ix.getX(i) + vo; else for (let i = 0; i < p.count; i++) idx[io++] = i + vo;
        vo += p.count;
      }
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.BufferAttribute(pos, 3));
      g.setIndex(new T.BufferAttribute(idx, 1));
      g.computeBoundingSphere();
      const mesh = new T.Mesh(g, preMat);
      mesh.matrixAutoUpdate = false;
      preScene.add(mesh); pre[key] = { mesh, grp };
    }

    const halton = (i, b) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };
    const lerp = (a, b, k) => a + (b - a) * k;

    const fx = {
      get level() { return level; }, get scale() { return scale; }, get resting() { return still > REST; }, rest: true, get size() { return [inW, inH, outW, outH]; }, LEVELS, uniforms: { ao: mAO.uniforms, mix: mMix.uniforms, taa: mTAA.uniforms, final: mFinal.uniforms },
      setLevel(n) { if (!LEVELS[n]) n = 'high'; level = n; L = LEVELS[n]; mAO.defines.AO_TAPS = L.ao; mAO.defines.SHAFT_STEPS = L.shafts; mAO.needsUpdate = true; if (outW) { build(); } if (A.setFoliage) A.setFoliage(L.foliage); },
      setSize(w, h) { w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h)); if (R && w === outW && h === outH) return; outW = w; outH = h; build(); },
      setScale(s) { s = Math.min(1, Math.max(0.5, s)); if (Math.abs(s - scale) < 0.02) return false; scale = s; if (outW) buildIn(); return true; },
      reset() { reset = true; },
      prepass(which) { const g = A.groups; for (const k of which || ['main', 'gmain', 'both', 'ceil', 'furn', 'gfurn']) prepass(k, g[k]); },
      /* The look of the hour: how much light hangs in the air, and the grade. */
      mood(day, dusk, night, sunCol, sunI, hor) {
        mMix.uniforms.beamCol.value.set(sunCol[0], sunCol[1], sunCol[2]);
        fx.beam = 0.0105 * Math.min(1.25, sunI / 4.2);
        mMix.uniforms.haze.value.set(hor[0], hor[1], hor[2]).multiplyScalar(lerp(0.92, 0.7, night));
        const f = mFinal.uniforms;
        f.bloom.value = lerp(0.42, 0.62, night);
        f.exposure.value = lerp(1.0, 1.06, night);
        f.sat.value = 1.05 + 0.05 * dusk;
        f.contrast.value = lerp(0.12, 0.16, Math.max(dusk, night));
        // shadows lean cool, lights lean warm; whites stay white by day
        f.shadowTint.value.set(lerp(0.985, 0.96, night), lerp(0.995, 0.985, night), lerp(1.02, 1.05, night));
        f.lightTint.value.set(1.0 + 0.012 * dusk, 1.0, 1.0 - 0.02 * dusk);
        f.vig.value = lerp(0.14, 0.24, night);
      },
      beam: 0.01,
      render(dt) {
        if (!R) return;
        fr = (fr + 1) % 4096;
        const cut = A.cut + '|' + (camera.view && camera.view.enabled ? 1 : 0);
        if (lastPos.distanceToSquared(camera.position) > 9 || cut !== lastCut.v) reset = true;
        lastPos.copy(camera.position); lastCut.v = cut;
        camera.updateMatrixWorld();
        camera.updateProjectionMatrix();
        proj.copy(camera.projectionMatrix); projI.copy(camera.projectionMatrixInverse);
        {
          const m = camera.matrixWorld.elements, l = lastM.elements; let d = 0;
          for (let i = 0; i < 16; i++) d += Math.abs(m[i] - l[i]);
          still = d < 1e-4 && !reset ? still + 1 : 0; lastM.copy(camera.matrixWorld);
          useIn(fx.rest && still > REST ? 'still' : 'move');
        }
        // a different fraction of a pixel each frame; longer cycles when the frame is drawn smaller
        const cyc = Math.max(8, Math.min(32, Math.round(8 / (now * now)))), k = (fr % cyc) + 1, jx = halton(k, 2) - 0.5, jy = halton(k, 3) - 0.5;
        const e = camera.projectionMatrix.elements;
        e[8] += (2 * jx) / inW; e[9] += (2 * jy) / inH;
        camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();

        const auto = renderer.autoClear;
        for (const k in pre) { let v = true; for (let g = pre[k].grp; g; g = g.parent) if (!g.visible) v = false; pre[k].mesh.visible = v; }
        if (A.sun) A.sun.shadow.radius = 3.2 + (((fr * 0.61803399) % 1) * 0.98 + 0.01) * 0.01; // turns the shadow samples each frame
        renderer.autoClear = true;
        renderer.setRenderTarget(R.scene);
        renderer.render(preScene, camera);
        renderer.autoClear = false;
        renderer.render(scene, camera);
        renderer.autoClear = true;

        uP.value.set(e[0], e[5], proj.elements[8], proj.elements[9]); // positions are read without the shift
        uQ.value.set(e[10], e[14], 0, 0);
        uDepth.value = R.scene.depthTexture; uCamW.value.copy(camera.matrixWorld); uFrame.value = fr % 64;
        const sun = A.sun, sh = sun && sun.shadow.map, useAO = L.ao > 0;
        let src = R.scene.texture;
        const inside = A.cut === 'none';
        if (useAO) {
          const u = mAO.uniforms;
          u.res.value.set(R.ao.width, R.ao.height);
          if (sh) { u.tShadow.value = sh.texture; u.shadowM.value.copy(sun.shadow.matrix); }
          u.sunDir.value.copy(A.sunDir);
          u.shaft.value = sh && inside && sun.intensity > 0.05 ? fx.beam : 0;
          pass(mAO, R.ao);
          mBlur.uniforms.tMap.value = R.ao.texture; mBlur.uniforms.dir.value.set(1 / R.ao.width, 0); pass(mBlur, R.ao2);
          mBlur.uniforms.tMap.value = R.ao2.texture; mBlur.uniforms.dir.value.set(0, 1 / R.ao.height); pass(mBlur, R.ao);
        }
        {
          const u = mMix.uniforms;
          u.tScene.value = src; u.tAO.value = R.ao.texture; u.aoRes.value.set(R.ao.width, R.ao.height); u.aoOn.value = useAO ? 0.92 : 0; u.hazeAmt.value = inside ? 0.00055 : 0;
          pass(mMix, R.mix); src = R.mix.texture;
        }
        const h0 = R.hist[fr & 1], h1 = R.hist[(fr + 1) & 1];
        {
          const u = mTAA.uniforms;
          u.tCur.value = src; u.tHist.value = h0.texture; u.inRes.value.set(inW, inH); u.outRes.value.set(outW, outH); u.jit.value.set(jx, jy);
          age = reset ? 0 : age + 1; u.age.value = age;
          u.reset.value = reset ? 1 : 0; u.prevVP.value.copy(prevVP);
          pass(mTAA, h1);
          prevVP.multiplyMatrices(proj, camera.matrixWorldInverse);
          reset = false;
        }
        let from = h1;
        for (let i = 0; i < R.down.length; i++) {
          mDown.uniforms.tMap.value = from.texture; mDown.uniforms.px.value.set((i ? 1 : 1.5) / from.width, (i ? 1 : 1.5) / from.height); mDown.uniforms.first.value = i === 0 ? 1 : 0;
          pass(mDown, R.down[i]); from = R.down[i];
        }
        for (let i = R.down.length - 2; i >= 0; i--) {
          mUp.uniforms.tMap.value = from.texture; mUp.uniforms.tBase.value = R.down[i].texture; mUp.uniforms.px.value.set(0.5 / from.width, 0.5 / from.height);
          pass(mUp, R.up[i]); from = R.up[i];
        }
        mFinal.uniforms.tMap.value = h1.texture; mFinal.uniforms.tBloom.value = from.texture; mFinal.uniforms.px.value.set(1 / outW, 1 / outH); mFinal.uniforms.sharp.value = 0.4 + 0.5 * (1 - now);
        pass(mFinal, null);
        renderer.autoClear = auto;
        camera.projectionMatrix.copy(proj); camera.projectionMatrixInverse.copy(projI);
      },
    };
    return fx;
  };
})();

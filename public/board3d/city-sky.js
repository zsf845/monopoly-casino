/* ============================================================
   city-sky.js —— 独立轻量渐变夜空穹顶（零外部/中央夜城依赖）
   ============================================================ */
import { BackSide, Mesh, ShaderMaterial, SphereGeometry } from './vendor/three.module.min.js';

export function createCitySky() {
  const material = new ShaderMaterial({
    side: BackSide,
    depthWrite: false,
    fog: false,
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldDir = wp.xyz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 vWorldDir;
      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }
      void main() {
        vec3 dir = normalize(vWorldDir);
        float up = clamp(dir.y, -1.0, 1.0);

        /* 与场景雾色 #070b12（线性约 0.0021, 0.0034, 0.0061）地平线无缝融合 */
        vec3 baseFog = vec3(0.00212, 0.00335, 0.00605);
        vec3 zenith  = vec3(0.0045,  0.0085,  0.0195);

        /* 湾区夜空地平线微光带：西侧偏浅紫霓虹、东侧偏青蓝海湾雾 */
        float horizonBand = smoothstep(-0.04, 0.16, up) * exp(-3.6 * max(0.0, up));
        float east = clamp(0.5 + 0.5 * dir.x, 0.0, 1.0);
        vec3 horizonTint = mix(vec3(0.022, 0.006, 0.032), vec3(0.005, 0.032, 0.052), east);

        float skyBlend = smoothstep(-0.02, 0.42, up);
        vec3 col = mix(baseFog, zenith, skyBlend) + horizonBand * horizonTint;

        /* 极克制的高天星尘，仅在高仰角可见，不抢棋盘焦点 */
        if (up > 0.22) {
          vec2 uv = dir.xz / (up + 0.35) * 42.0;
          vec2 id = floor(uv);
          vec2 f = fract(uv) - 0.5;
          float n = hash21(id);
          float starMask = step(0.985, n);
          float d = length(f);
          float spark = smoothstep(0.18, 0.0, d) * starMask * smoothstep(0.22, 0.65, up);
          col += spark * mix(vec3(0.24, 0.34, 0.52), vec3(0.55, 0.48, 0.42), fract(n * 31.7)) * 0.42;
        }

        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }
    `
  });

  const sky = new Mesh(new SphereGeometry(65, 24, 14), material);
  sky.name = 'Night City sky';
  sky.renderOrder = -100;
  sky.frustumCulled = false;
  sky.userData.isAtmosphere = true;
  sky.raycast = () => {};
  return sky;
}

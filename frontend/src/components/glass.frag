#version 300 es
precision highp float;

uniform vec2 size;
uniform float time;
uniform float origin;
uniform float radius;
uniform float rise;
uniform float fall;
in vec2 uv;
out vec4 color;

float glint(float distance, float width) {
  float x = distance / width;
  return exp(-x*x);
}

// A broad moving softbox, with the spectrum split at the leading edge.
vec3 glass(float x, float v, float offset) {
  float phase = 6.2831853 * (x - time * 0.056 - offset);
  float light = cos(phase + 0.58);
  float a = abs(v);
  float lens = v + 0.08 * sin(phase + 0.3);
  float focus = sin(phase) * 1.22 - lens * lens * 2.48;

  vec3 pearl = mix(vec3(0.86, 0.875, 0.923), vec3(0.44, 0.465, 0.56), light * 0.5 + 0.5);
  pearl += vec3(0.046, 0.04, 0.038) * cos(phase - v * 1.8);
  pearl = mix(pearl, vec3(0.97, 0.98, 1.0), pow(a, 3.) * 2.1);

  vec3 caustic = mix(pearl, vec3(1.00, 0.73, 0.64), smoothstep(-0.46, -0.04, focus));
  caustic = mix(caustic, vec3(1., 0.963, 0.96), smoothstep(-0.18, 0.07, focus));
  caustic = mix(caustic, vec3(0.77, 0.91, 1.), smoothstep(0.0, 0.17, focus));
  caustic = mix(caustic, vec3(0.68, 0.73, 0.91), smoothstep(0.12, 0.34, focus));
  caustic = mix(caustic, vec3(0.99, 0.73, 0.80), smoothstep(0.29, 0.42, focus));
  caustic = mix(caustic, vec3(1., 0.94, 0.75), smoothstep(0.41, 0.50, focus));
  caustic = mix(caustic, vec3(0.974, 0.985, 1.), smoothstep(0.49, 0.56, focus));
  float reflection = smoothstep(-0.55, 0.48, cos(phase));
  pearl = mix(pearl, caustic, reflection * (1. - smoothstep(0.55, 0.79, a)) * 0.93);

  // Rolled edges with a fine pair of reflected highlights.
  float rim = a + 0.032 * sin(phase * 1.6 + v) * (1. - smoothstep(0.81, 1., a));
  vec3 silver = mix(vec3(0.37, 0.36, 0.46), vec3(0.59, 0.59, 0.66), 0.5 + 0.5 * cos(phase + v));
  silver += vec3(0.28, 0.30, 0.32) * glint(rim - 0.904, 0.057);
  silver += vec3(0.27, 0.25, 0.25) * glint(rim - 0.945, 0.023);
  silver -= vec3(0.14, 0.14, 0.12) * glint(a - 0.989, 0.012);
  pearl = mix(pearl, silver, smoothstep(0.70, 0.81, rim));
  pearl += vec3(0.35, 0.42, 0.48) * glint(rim - 0.776, 0.016);
  pearl += vec3(0.34, 0.20, 0.13) * glint(rim - 0.81, 0.021);
  return pearl;
}

void strand(inout vec3 scene, float start, float end, float height, float phase) {
  float x = uv.x;
  float t = clamp((x - start) / (end - start), 0., 1.);
  float center = origin + height * t * t * (3. - 2. * t);
  // Project onto the curve normal so the strand keeps its width around bends.
  float slope = height * 6. * t * (1. - t) / (size.x * (end - start));
  float d = (uv.y * size.y - center) * inversesqrt(1. + slope * slope);
  float outside = abs(d) - radius;
  if (outside > 1.0) return;
  vec3 surface = glass(x, d / radius, phase);
  scene = mix(scene, surface, 1. - smoothstep(-0.8, 0.8, outside));
}

void main() {
  vec3 scene = vec3(1.);
  strand(scene, 0.335, 1.11, -rise * 1.065, 0.64);
  strand(scene, 0.50, 1.07,  fall * 0.413, 0.77);
  strand(scene, 0.51, 1.08, -rise * 0.47,  0.72);
  strand(scene, 0.10, 1.02,  fall,         0.55);
  color = vec4(scene, 1.);
}

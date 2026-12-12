#version 300 es
precision highp float;

uniform vec2 size;
uniform float time;
uniform float progress;
uniform float dark;
in vec2 uv;
out vec4 color;

// Soft specular line along the edge of a fold.
float streak(float d, float width) {
  float x = d / max(width, 0.001);
  return exp(-x*x);
}

void main() {
  float travel = smoothstep(-.65, 1.4, progress);
  float open = smoothstep(.27, 1.15, progress);
  vec2 p = uv - vec2(.5, .5 - .16 * smoothstep(.95, 1.6, progress));
  p *= size / mix(min(size.x, size.y), max(size.x, size.y), .32);
  float r = max(length(p), .0001);
  float angle = atan(p.y, p.x);
  float phase = time * .135 + travel * 3.2;

  // Unwind the spiral into long rays as settlement comes into view.
  float a = angle - mix(1.40, -.18, open) * log(r + .085) + phase;
  float drift = sin(a * 3. - phase * 1.4 + r * 4.);
  float blade = a * 12. / 6.2831853 + .19 * drift + .14 * cos(2. * angle - phase);
  float fold = fract(blade + .5) - .5;
  float seed = .5 + .5 * sin(2. * angle - 3.5 * r + phase * 1.6);
  float shimmer = .5 + .5 * cos(7. * r + 3. * a - time * .27);
  float width = .02 + (.08 + .14 * seed) * smoothstep(.08, .4, r);
  float d = abs(fold) - width;
  float blur = .004 + .009 * shimmer + .002 / r;
  float taper = smoothstep(.04, .28, r) * (1. - smoothstep(.43, .96, r));
  float power = (.14 + .86 * seed) * (.16 + .84 * shimmer);
  float sheen = streak(d, blur) + .39 * streak(d, blur * 3.);
  float bloom = streak(d + .04, .07 + .13 * seed) * smoothstep(-.005, .08, -d);
  vec3 silver = vec3(.72, .80, .93) * (sheen + bloom * .65);
  float focus = fold + width - .035 * drift;
  vec3 prism = vec3(
    streak(focus - .003, .044),
    streak(focus - .038, .07),
    streak(focus - .092, .11)
  );
  float flare = smoothstep(.04, .32, r) * smoothstep(.02, .14, width);
  // A travelling reflection splits into a pair of fine lines at the rim.
  float sweep = pow(.5 + .5 * sin(4. * a + time * 1.15 - 8. * r), 4.);
  float line = streak(focus + .016, blur * .65) + .5 * streak(focus + .045, blur * .55);
  vec3 edgeLight = vec3(1., .88, .74) * line * (.22 + sweep * 1.55);
  vec3 light = silver * .56 + (edgeLight + prism * (.32 + open * (.72 + sweep * .96))) * flare;
  float fade = smoothstep(-.9, .08, progress) * (1. - smoothstep(1.08, 1.95, progress));
  float edge = smoothstep(0., .24, uv.y) * (1. - smoothstep(.77, 1., uv.y));
  float strength = taper * fade * edge * power;

  vec3 day = vec3(1.) - vec3(.78, .74, .69) * strength * (sheen * .40 + bloom * .44);
  vec3 night = vec3(13., 22., 45.) / 255. + light * strength * (.80 + .26 * open);
  color = vec4(mix(day, night, dark), 1.);
}

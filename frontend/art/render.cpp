// Offline studio for Selo's glass illustrations. No dependencies in the web app.
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>
#include <webp/encode.h>

namespace {
constexpr double pi = 3.141592653589793, tau = 2 * pi;
struct V {
  double x = 0, y = 0, z = 0;
  double operator[](int i) const { return i == 0 ? x : i == 1 ? y : z; }
  V operator+(V b) const { return {x + b.x, y + b.y, z + b.z}; }
  V operator-(V b) const { return {x - b.x, y - b.y, z - b.z}; }
  V operator*(double s) const { return {x * s, y * s, z * s}; }
  V operator*(V b) const { return {x * b.x, y * b.y, z * b.z}; }
  V tilt(double a) const { return {x, y * cos(a) - z * sin(a), z * cos(a) + y * sin(a)}; }
  V roll(double a) const { return {x * cos(a) - y * sin(a), x * sin(a) + y * cos(a), z}; }
};
double dot(V a, V b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
V cross(V a, V b) { return {a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x}; }
V unit(V v) { return v * (1 / sqrt(std::max(1e-30, dot(v, v)))); }
V blend(V a, V b, double w) { return a * (1 - w) + b * w; }
double sq(double a) { return a * a; }
double clamp(double v) { return std::clamp(v, 0., 1.); }
struct Vertex {
  V p, n;
};
struct Triangle {
  Vertex a, b, c;
  bool pearl;
};
struct Ray {
  V origin, dir;
};
struct Hit {
  double t = 100;
  V normal;
  bool pearl = false;
};
struct Box {
  V lo{100, 100, 100}, hi{-100, -100, -100};
  void add(V p) {
    lo = {std::min(lo.x, p.x), std::min(lo.y, p.y), std::min(lo.z, p.z)};
    hi = {std::max(hi.x, p.x), std::max(hi.y, p.y), std::max(hi.z, p.z)};
  }
  bool intersects(V origin, V inv, double limit) const {
    V a = (lo - origin) * inv, b = (hi - origin) * inv;
    double near = std::max(std::max(std::min(a.x, b.x), std::min(a.y, b.y)), std::min(a.z, b.z));
    double far = std::min(std::min(std::max(a.x, b.x), std::max(a.y, b.y)), std::max(a.z, b.z));
    return far >= std::max(0., near) && near < limit;
  }
};
struct Node {
  Box box;
  int left = -1, right = -1, start = 0, end = 0, axis = 0;
};

struct Mesh {
  std::vector<Triangle> tris;
  std::vector<Node> tree;

  // Tessellate a parametric surface, interpolating the analytic shape's normals.
  template <class F> void surface(int nu, int nv, F f, bool pearl = false) {
    std::vector<Vertex> prev(nv + 1), row(nv + 1);
    constexpr double h = .00001;
    for (int i = 0; i <= nu; i++) {
      for (int j = 0; j <= nv; j++) {
        double u = double(i) / nu, v = double(j) / nv;
        V du = f(u + h, v) - f(u - h, v), dv = f(u, v + h) - f(u, v - h);
        row[j] = {f(u, v), unit(cross(du, dv))};
        if (i && j) {
          tris.push_back({prev[j - 1], row[j - 1], row[j], pearl});
          tris.push_back({prev[j - 1], row[j], prev[j], pearl});
        }
      }
      row.swap(prev);
    }
  }

  // Median split on the widest axis. Leaves contain at most eight triangles.
  int build(int start, int end) {
    int id = int(tree.size());
    Node node;
    tree.emplace_back();
    node.start = start;
    node.end = end;
    for (int i = start; i < end; i++) {
      auto &t = tris[i];
      node.box.add(t.a.p);
      node.box.add(t.b.p);
      node.box.add(t.c.p);
    }
    if (end - start > 8) {
      V size = node.box.hi - node.box.lo;
      int axis = size.x > size.y ? 0 : 1;
      if (size.z > size[axis])
        axis = 2;
      node.axis = axis;
      int mid = (start + end) / 2;
      auto centre = [axis](const Triangle &t) { return (t.a.p + t.b.p + t.c.p)[axis]; };
      std::nth_element(tris.begin() + start, tris.begin() + mid, tris.begin() + end,
                       [&](const Triangle &a, const Triangle &b) { return centre(a) < centre(b); });
      node.left = build(start, mid);
      node.right = build(mid, end);
    }
    tree[id] = node;
    return id;
  }
  Hit trace(Ray ray) const {
    auto inv = [](double a) { return std::abs(a) < 1e-14 ? 1e14 : 1 / a; };
    V reciprocal{inv(ray.dir.x), inv(ray.dir.y), inv(ray.dir.z)};
    Hit hit;
    int stack[64] = {0}, count = 1;
    while (count) {
      auto &node = tree[stack[--count]];
      if (!node.box.intersects(ray.origin, reciprocal, hit.t))
        continue;
      if (node.left >= 0) {
        bool neg = ray.dir[node.axis] < 0;
        stack[count++] = neg ? node.left : node.right;
        stack[count++] = neg ? node.right : node.left;
        continue;
      }
      for (int i = node.start; i < node.end; i++) {
        auto &t = tris[i];
        V e = t.b.p - t.a.p, f = t.c.p - t.a.p, p = cross(ray.dir, f);
        double det = dot(e, p);
        if (std::abs(det) < 1e-13)
          continue;
        V s = ray.origin - t.a.p;
        double u = dot(s, p) / det;
        if (u < -1e-10 || u > 1 + 1e-10)
          continue;
        V q = cross(s, e);
        double v = dot(ray.dir, q) / det;
        if (v < -1e-10 || u + v > 1 + 1e-10)
          continue;
        double distance = dot(f, q) / det;
        if (distance < .00002 || distance >= hit.t)
          continue;
        hit = {distance, unit(t.a.n * (1 - u - v) + t.b.n * u + t.c.n * v), t.pearl};
      }
    }
    return hit;
  }
};

struct Scene {
  Mesh mesh;
  bool violet = false, shadow = false;
  double aspect = 1.5;
  V tint{.038, .124, .88};

  void pearl(V centre, double radius) {
    mesh.surface(
        180, 96,
        [=](double u, double v) {
          double a = tau * u, b = pi * (v - .5);
          return centre + V{cos(a) * cos(b), sin(b), sin(a) * cos(b)} * radius;
        },
        true);
  }
  void artwork(const std::string &name) {
    violet = name == "put";
    if (violet)
      tint = {.26, .075, .79};
    shadow = name == "call" || violet;
    if (name == "call") {
      // A smooth glass helix with sealed round ends and a rising core.
      constexpr double start = -.52, turns = 2.18;
      auto pose = [](V p) { return p.tilt(.32).roll(-.19) + V{-.018, -.025, 0}; };
      mesh.surface(720, 96, [=](double u, double v) {
        double t = std::clamp((u - .02) / .96, 0., 1.), angle = start + tau * turns * t;
        double cap = (u - .02 - .96 * t) / .02 * pi * .5, r = .675 - .15 * t;
        V out{cos(angle), 0, sin(angle)}, centre = out * r + V{0, 1.14 * t - .57, 0};
        V tangent =
            unit(V{-sin(angle), 1.14 / (tau * turns * r), cos(angle)} - out * (.15 / (tau * turns * r)));
        V side = unit(cross(tangent, out));
        double radius = .126 + .012 * cos(t * tau);
        return pose(centre + (out * cos(tau * v) + side * sin(tau * v)) * (cos(cap) * radius) +
                    tangent * (sin(cap) * radius));
      });
      pearl(pose({0, .638, 0}), .226);
    } else if (violet) {
      // Three protective, progressively wider bands around a central bead.
      auto pose = [](V p) { return p.tilt(.46).roll(.14) + V{0, .04, 0}; };
      for (int k = 0; k < 3; k++)
        mesh.surface(360, 96, [=](double u, double v) {
          double a = tau * u, b = tau * v;
          double r = .42 + .145 * k + .171 * cos(b);
          return pose({r * cos(a), -.50 + .30 * k + .14 * sin(b), r * sin(a)});
        });
      pearl(pose({0, .368, 0}), .405);
    } else if (name == "vortex") {
      aspect = 1;
      for (int k = 0; k < 12; k++)
        mesh.surface(128, 56, [=](double u, double v) {
          double a = k * pi / 6 + .88 * u, r = .19 + .8 * u;
          double w = .097 * sin(pi * u);
          return V{r, w * cos(tau * v), w * sin(tau * v)}.roll(a);
        });
    } else {
      // Wide, sweeping refractive ribbons for the page divider and WebGL fallback.
      bool header = name == "strands";
      aspect = header ? 4. / 3 : 2.8;
      for (int k = 0; k < 4; k++)
        mesh.surface(300, 72, [=](double u, double v) {
          double x = u * 2.4 - 1.2, t = clamp((x + .62 - .12 * k) / 1.62), b = tau * v;
          double y = header ? -.055 + (1.12 - .61 * k) * t * t * (3 - 2 * t)
                            : .32 * cos(2.68 * x + .64 * k) + .21 * (k - 1.5);
          return V{x * aspect, y + (.113 + .032 * k) * cos(b), k * .41 + .155 * sin(b)};
        });
    }
    mesh.build(0, int(mesh.tris.size()));
  }

  // Continuous daylight studio with white strip lights and dark flags.
  V room(V d) const {
    double y = d.y + .14 * d.x;
    V c = blend({.64, .72, .97}, {.92, .96, 1}, clamp(.46 + y));
    auto strip = [](double x, double mid, double width, double edge) {
      return clamp((width - std::abs(x - mid)) / edge + .5);
    };
    c = blend(c, {.019, .051, .186}, .98 * strip(y, -.14, .145, .10));
    c = blend(c, tint, .62 * strip(y, -.40, .12, .18));
    c = blend(c, {.025, .052, .16}, .88 * strip(d.x + .21 * d.z, .83, .12, .10));
    c = blend(c, {.09, .115, .24}, .9 * strip(d.x - .15 * d.y, -.83, .10, .08));
    double key = strip(d.x - .48 * d.y, -.64, .19, .039) * strip(d.y, .50, .40, .034);
    double rim = strip(d.x + .28 * d.y, .80, .055, .016) * strip(d.y, .23, .63, .035);
    double floor = strip(y, -.50, .042, .035);
    double edge = strip(y, .3, .016, .012);
    return c + V{1, .985, .96} * (key * 3.8 + rim * 3) + V{.64, .79, 1} * (floor * 1.45) +
           V{1, .68, .42} * edge;
  }
  V glass(Ray ray, Hit hit, double ior) const {
    V out{}, power{1, 1, 1};
    bool inside = false;
    for (int depth = 0; depth < 10; depth++) {
      if (hit.t == 100)
        return out + power * room(ray.dir);
      V n = hit.normal, d = ray.dir;
      if (dot(n, d) > 0)
        n = n * (-1);
      double cosI = clamp(-dot(n, d));
      V reflection = d + n * (2 * cosI);
      if (hit.pearl) {
        double light = clamp(.46 + .56 * dot(n, unit({-.6, .77, .5})));
        V enamel = blend(tint * .045, tint * 1.23, sq(light));
        double edge = pow(1 - cosI, 3), sky = clamp((reflection.y + .12) / .5);
        double key = pow(clamp(dot(reflection, unit({-.46, .64, .56}))), 42);
        double rim = pow(clamp(dot(reflection, unit({.78, .26, -.47}))), 17);
        double bounce = pow(clamp(dot(n, unit({.22, -.95, .11}))), 4);
        V shine = room(reflection) * (.029 + .22 * edge) + V{1, 1, 1} * (key * 2 + rim * .45 + sky * .11);
        return out + power * (enamel + shine + V{.18, .28, .64} * bounce + V{.05, .17, .32} * pow(light, 5));
      }
      if (inside) {
        V a = violet ? V{1.03, 1.65, .21} : V{1.76, 1.08, .10};
        if (!shadow)
          a = a * .58;
        power = power * V{exp(-a.x * hit.t), exp(-a.y * hit.t), exp(-a.z * hit.t)};
      }
      double eta = inside ? ior : 1 / ior;
      double k = 1 - eta * eta * (1 - cosI * cosI);
      if (k < 0) {
        ray.dir = reflection;
      } else {
        double f0 = sq((1 - ior) / (1 + ior));
        double fresnel = f0 + (1 - f0) * pow(1 - (inside ? sqrt(k) : cosI), 5);
        out = out + power * room(reflection) * fresnel;
        power = power * (1 - fresnel);
        ray.dir = unit(d * eta + n * (eta * cosI - sqrt(k)));
        inside = !inside;
      }
      ray.origin = ray.origin + d * hit.t + ray.dir * .00002;
      hit = mesh.trace(ray);
    }
    return out + power * room(ray.dir) * .72;
  }
};

void render(const Scene &s, const std::string &path, int h, int samples) {
  int w = int(std::round(s.aspect * h));
  std::vector<unsigned char> rgba(w * h * 4);
  std::atomic<int> next{0};
  auto work = [&] {
    for (int j; (j = next++) < h;)
      for (int i = 0; i < w; i++) {
        V color;
        double alpha = 0;
        for (int a = 0; a < samples; a++)
          for (int b = 0; b < samples; b++) {
            double x = (2 * (i + (a + .5) / samples) - w) / h, y = 1 - 2 * (j + (b + .5) / samples) / h;
            Ray ray{{x, y, 4}, {0, 0, -1}};
            Hit hit = s.mesh.trace(ray);
            if (hit.t == 100) {
              if (s.shadow) {
                double zone = sq((x + .018) / .62) + sq((y + .84) / .06);
                double opacity = (.22 * exp(-zone) + .064 * exp(-zone * .47)) *
                                 clamp((1 - std::abs(y)) * 16) * clamp((s.aspect - std::abs(x)) * 4);
                color = color + V{.12, .21, .54} * opacity;
                alpha += opacity;
              }
              continue;
            }
            // Trace three wavelengths independently for dispersion along the rims.
            V rgb = s.glass(ray, hit, 1.476);
            if (!hit.pearl)
              rgb = {s.glass(ray, hit, 1.466).x, rgb.y, s.glass(ray, hit, 1.49).z};
            auto srgb = [](double x) { return pow(clamp(x), 1 / 2.2); };
            color = color + V{srgb(rgb.x), srgb(rgb.y), srgb(rgb.z)};
            alpha += 1;
          }
        int p = 4 * (j * w + i);
        if (alpha > 0)
          for (int k = 0; k < 3; k++)
            rgba[p + k] = std::lround(255 * clamp(color[k] / alpha));
        rgba[p + 3] = std::lround(255 * alpha / (samples * samples));
      }
  };
  std::vector<std::thread> workers;
  unsigned count = std::clamp(std::thread::hardware_concurrency(), 1u, 12u);
  for (unsigned i = 0; i < count; i++)
    workers.emplace_back(work);
  for (auto &thread : workers)
    thread.join();
  uint8_t *encoded = nullptr;
  size_t bytes = WebPEncodeRGBA(rgba.data(), w, h, 4 * w, 94, &encoded);
  if (!bytes)
    throw std::runtime_error("WebP encoding failed");
  std::ofstream file(path, std::ios::binary);
  file.write(reinterpret_cast<char *>(encoded), bytes);
  WebPFree(encoded);
  if (!file)
    throw std::runtime_error("Could not write " + path);
  printf("%s  %dx%d  %zu triangles  %zu bytes\n", path.c_str(), w, h, s.mesh.tris.size(), bytes);
}
} // namespace
int main(int argc, char **argv) {
  if (argc != 5) {
    fprintf(stderr, "Usage: render call|put|strands|prism|vortex path.webp height samples-per-axis\n");
    return 1;
  }
  const std::string name = argv[1];
  const int height = std::atoi(argv[3]), samples = std::atoi(argv[4]);
  if ((name != "call" && name != "put" && name != "prism" && name != "vortex" && name != "strands") ||
      height < 16 || height > 4096 || samples < 1 || samples > 8) {
    fprintf(stderr, "Invalid scene or sampling parameters.\n");
    return 1;
  }
  Scene scene;
  scene.artwork(name);
  render(scene, argv[2], height, samples);
}

export const percentText = (v) => (100 * v).toFixed(2) + "%";
const svg = (s, h = 150) => '<svg viewBox="0 0 300 ' + h + '">' + s + "</svg>";
function text(x, y, s, anchor = "middle", size = 13) {
  return (
    '<text x="' +
    x +
    '" y="' +
    y +
    '" font-size="' +
    size +
    '" fill="#242528" text-anchor="' +
    anchor +
    '">' +
    String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;") +
    "</text>"
  );
}
export function empty(s) {
  return svg(text(150, 76, s));
}
export function lens(project, r) {
  const surfaces = project.surfaces;
  return svg(
    [0, 2, 4, 6]
      .map((j, i) => {
        const radius = i === 1 ? r : surfaces[j].radius_mm,
          x = 39 + 74 * i;
        const curve = 54 / radius;
        return (
          '<path d="M' +
          x +
          " 8 q-" +
          curve +
          ' 38 0 76 h12 V8Z" fill="' +
          (j === 2 ? "#deeaff" : "#eee") +
          '" stroke="#333"/>' +
          text(x + 4, 105, "L" + (i + 1)) +
          text(x + 4, 125, radius.toFixed(3))
        );
      })
      .join("") + text(150, 149, project.source.wavelength_nm + " nm · 前表面半径 (mm)"),
  );
}
export function rays(p) {
  const zmax = Math.max(...p.rays.flatMap((r) => r.physical_z));
  const xs = (x) => 10 + (x * 280) / zmax,
    ys = (y) => 65 - y * 17;
  let surfaces = p.surfaces
    .filter((s) => s.aperture > 0)
    .map(
      (s) =>
        '<path d="M' +
        xs(s.physical_z) +
        " " +
        ys(s.aperture) +
        "V" +
        ys(-s.aperture) +
        '" stroke="#9298a4" stroke-width="2"/>',
    )
    .join("");
  return svg(
    surfaces +
      p.rays
        .map(
          (ray) =>
            '<polyline fill="none" stroke="#222" stroke-width=".8" points="' +
            ray.physical_z.map((x, i) => xs(x) + "," + ys(ray.t[i])).join(" ") +
            '"/>',
        )
        .join("") +
      text(150, 145, "YZ 截面 · z = 0 – " + zmax.toFixed(2) + " mm"),
  );
}
export function spots(p) {
  let size = 60 / Math.max(0.00001, ...p.x.map(Math.abs), ...p.y.map(Math.abs));
  return svg(
    p.x
      .map(
        (x, i) =>
          '<circle cx="' + (150 + x * size) + '" cy="' + (66 - p.y[i] * size) + '" r="0.8" opacity=".58"/>',
      )
      .join("") + text(150, 146, p.key_metrics.map((m) => m.label + " " + m.value).join(" · ")),
  );
}
export function scanPlot({ samples, best, lower, upper }) {
  let points = samples.map(([x, y]) => [38 + (247 * (x - lower)) / (upper - lower), 110 - 100 * y]);
  return svg(
    '<path d="M38 9V110H286" fill="none" stroke="#888"/>' +
      text(18, 15, "100%", "middle", 11) +
      text(18, 112, "0%") +
      '<polyline fill="none" stroke="#2461ed" stroke-width="2" points="' +
      points.map((p) => p.join(",")).join(" ") +
      '"/>' +
      points.map(([x, y]) => '<circle cx="' + x + '" cy="' + y + '" r="3" fill="#2461ed"/>').join("") +
      text(38, 127, lower.toFixed(3)) +
      text(278, 127, upper.toFixed(3)) +
      text(150, 148, "采样峰值 " + best[0].toFixed(3) + " mm · " + percentText(best[1])),
  );
}
export function bars(rows, title) {
  return svg(
    rows
      .map(([name, v, s], i) => {
        let y = 20 + i * 42;
        return (
          text(6, y + 12, name, "start") +
          '<rect x="95" y="' +
          y +
          '" width="121" height="14" fill="#eee"/><rect x="95" y="' +
          y +
          '" width="' +
          Math.min(121, Math.max(0, v * 121)) +
          '" height="14" fill="#252525"/>' +
          text(293, y + 12, s, "end")
        );
      })
      .join("") + text(150, 116, title),
    125,
  );
}

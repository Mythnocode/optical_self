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
        let y = 18 + i * 40;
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
      .join("") + text(150, 116 + 40 * (rows.length - 2), title),
    125 + 40 * (rows.length - 2),
  );
}
export function datasetPlot(d) {
  if (d.seq)
    return svg(
      text(150, 28, d.valid + " / " + d.count + " 条有效序列", "middle", 17) +
      text(150, 58, "4 片透镜 · 每片 11 个数值特征") +
      text(150, 85, "8 个设计变量 · 失败 " + d.failed + " 次") +
      text(150, 114, "L2 = " + d.radius.toFixed(3) + " mm · 训练时划分样本"),
      125,
    );
  const colors = ["#262628", "#5276e7", "#b8c4e2"];
  let offset = 12;
  const segments = d.split
    .map((count, i) => {
      const w = (count * 276) / d.valid;
      const rect = '<rect x="' + offset + '" y="53" width="' + w + '" height="12" fill="' + colors[i] + '"/>';
      offset += w;
      return rect;
    })
    .join("");
  return svg(
    text(12, 31, d.valid + " 条有效样本", "start", 17) +
      text(288, 31, d.paths.length + " 个变量", "end") +
      segments +
      text(12, 87, "训练 " + d.split[0], "start") +
      text(150, 87, "验证 " + d.split[1]) +
      text(288, 87, "测试 " + d.split[2], "end") +
      text(150, 115, "L2 = " + d.radius.toFixed(3) + " mm · 失败 " + d.failed + " 条"),
    125,
  );
}
import { label } from "./search.js";
export function shapPlot(d) {
  const max = Math.max(...d.ranks.map((r) => r.value), 1e-12);
  const unit = d.target === "coupling_loss_db" ? "损耗 dB" : "效率";
  return svg(
    text(8, 16, "平均 |SHAP| · " + unit, "start", 12) +
      text(292, 16, d.sampleCount + " 个样本", "end", 12) +
      d.ranks
        .map(({ path, value }, i) => {
          const y = 32 + i * 21;
          return (
            text(8, y + 10, label(path), "start", 12) +
            '<rect x="72" y="' +
            y +
            '" width="' +
            (146 * value) / max +
            '" rx="2" height="11" fill="' +
            (i === 0 ? "#2857db" : "#303035") +
            '"/>' +
            text(292, y + 10, value.toPrecision(3), "end", 12)
          );
        })
        .join(""),
    36 + d.ranks.length * 21,
  );
}
export function searchPlot(d) {
  const y = 68 + d.changes.length * 21;
  return svg(
    text(8, 18, d.kept ? "保留基准方案" : "优化候选", "start", 14) +
      text(292, 18, percentText(d.baseline) + " → " + percentText(d.eff), "end", 14) +
      text(8, 43, "变量 (mm)", "start", 12) +
      text(177, 43, "原始", "end", 12) +
      text(292, 43, "候选", "end", 12) +
      d.changes
        .map(
          ({ path, from, to }, i) =>
            text(8, 64 + i * 21, label(path), "start", 13) +
            text(177, 64 + i * 21, from.toFixed(5), "end") +
            text(292, 64 + i * 21, to.toFixed(5), "end"),
        )
        .join("") +
      text(150, y + 19, (d.seq ? "GA · "+d.population+" × "+d.generations : d.model ? "XGBoost" : "随机森林") + " · 代理搜索 " + d.calls + " 次"),
    y + 30,
  );
}

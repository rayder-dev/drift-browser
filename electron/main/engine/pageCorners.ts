const COLOR = /^rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)$/;

export const DEFAULT_CORNER_COLOR = "rgb(23, 24, 28)";

export function isCornerColor(value: string): boolean {
  return COLOR.test(value.trim());
}

export function cornerScript(radius: number, color: string): string {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${radius}" height="${radius}" viewBox="0 0 ${radius} ${radius}" style="display:block">` +
    `<path id="p" data-r="${radius}" d="M0 0H${radius}A${radius} ${radius} 0 0 0 0 ${radius}Z" style="fill:${color}"/></svg>`;
  return (
    `(function () {` +
    `var d = document;` +
    `d.documentElement.style.background = "transparent";` +
    `d.body.style.cssText = "margin:0;background:transparent;overflow:hidden";` +
    `var p = d.getElementById("p");` +
    `if (p && p.getAttribute("data-r") === ${JSON.stringify(String(radius))}) { p.style.fill = ${JSON.stringify(color)}; return; }` +
    `d.body.innerHTML = ${JSON.stringify(svg)};` +
    `})();`
  );
}

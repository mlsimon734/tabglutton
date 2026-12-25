/** Inline the logo SVG into the page's `#logo-mark`, so its fills follow the theme's tokens. */
export async function loadLogoMark(): Promise<void> {
  try {
    const res = await fetch(browser.runtime.getURL("icons/logo-mark.svg"));
    if (!res.ok) return;
    const doc = new DOMParser().parseFromString(await res.text(), "image/svg+xml");
    const svg = doc.documentElement;
    if (svg.nodeName.toLowerCase() === "svg") {
      document.getElementById("logo-mark")?.replaceChildren(document.importNode(svg, true));
    }
  } catch (err) {
    console.warn("[tabglutton] logo load failed", err);
  }
}

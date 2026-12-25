/** The value of a color or a font of the theme. */
export const cssToken = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** The browser also sends mouse events when a list scrolls below a pointer that does not move. */
export const pointerMoved = (e: MouseEvent) => e.movementX !== 0 || e.movementY !== 0;

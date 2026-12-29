// JSDOM's native pointer capture models a mouse with no active buttons.
// Synthetic pointer events dispatched by tests cannot change that device state.
// Model capture ownership for those events; tests still dispatch to their intended target.
const captureOwners = new Map<number, Element>();

Element.prototype.setPointerCapture = function (pointerId) {
  captureOwners.set(pointerId, this);
};
Element.prototype.hasPointerCapture = function (pointerId) {
  return captureOwners.get(pointerId) === this;
};
Element.prototype.releasePointerCapture = function (pointerId) {
  if (captureOwners.get(pointerId) === this) captureOwners.delete(pointerId);
};

export function resetPointerCapture() {
  captureOwners.clear();
}

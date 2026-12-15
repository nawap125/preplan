// Standalone replacement for the @hatch/space-sdk/fields macro: field
// props are optional input attributes, so an empty nested proxy (every
// FIELDS.action.field spread is {}) keeps the same form behavior.
const empty: Record<string, unknown> = new Proxy(
  {},
  { get: () => empty },
);
export function actionFields<T>(): T {
  return empty as T;
}

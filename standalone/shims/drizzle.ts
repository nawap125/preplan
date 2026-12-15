// Standalone replacement for the two drizzle-orm helpers actions.ts
// uses. They return plain descriptors the localStorage DB shim reads.
export function eq(col: { field: string }, value: unknown) {
  return { field: col.field, value };
}
export function desc(col: { field: string }) {
  return { descField: col.field };
}

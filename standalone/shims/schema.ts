// Standalone replacement for server/src/schema.ts (drizzle tables):
// identity objects for the localStorage DB shim in ./sdk.ts.
import { loadsTable, settingsTable } from "./sdk";

export const loads = loadsTable;
export const settings = settingsTable;

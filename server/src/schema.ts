import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const loads = sqliteTable("loads", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  rawMessage: text("raw_message").notNull().default(""),
  decoded: text("decoded").notNull().default("{}"),
  route: text("route"),
  weather: text("weather"),
  weatherAsOf: integer("weather_as_of", { mode: "timestamp_ms" }),
  stops: text("stops"),
  stopsAsOf: integer("stops_as_of", { mode: "timestamp_ms" }),
  news: text("news"),
  newsAsOf: integer("news_as_of", { mode: "timestamp_ms" }),
  revenue: real("revenue"),
  isActive: integer("is_active").notNull().default(0),
  deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const settings = sqliteTable("settings", {
  id: integer("id").primaryKey(),
  data: text("data").notNull().default("{}"),
});

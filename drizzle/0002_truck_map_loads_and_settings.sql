DROP TABLE entries;
--> statement-breakpoint
DROP TABLE entry_details;
--> statement-breakpoint
CREATE TABLE loads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  raw_message TEXT NOT NULL DEFAULT '',
  decoded TEXT NOT NULL DEFAULT '{}',
  route TEXT,
  weather TEXT,
  weather_as_of INTEGER,
  revenue REAL,
  is_active INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  data TEXT NOT NULL DEFAULT '{}'
);

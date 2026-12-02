CREATE TABLE IF NOT EXISTS view_counter_totals (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  total INTEGER NOT NULL DEFAULT 0
    CHECK (total >= 0 AND total <= 9007199254740991)
);

INSERT OR IGNORE INTO view_counter_totals (id, total) VALUES (1, 0);

CREATE TABLE IF NOT EXISTS view_counter_daily (
  day TEXT PRIMARY KEY CHECK (length(day) = 10),
  total INTEGER NOT NULL
    CHECK (total >= 0 AND total <= 9007199254740991)
);

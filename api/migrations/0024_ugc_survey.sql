CREATE TABLE IF NOT EXISTS ugc_survey_responses (
  id TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  language TEXT NOT NULL CHECK(language IN ('en','uk','ru')),
  answers TEXT NOT NULL CHECK(json_valid(answers)),
  email TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ugc_survey_created ON ugc_survey_responses(created_at DESC);
CREATE INDEX IF NOT EXISTS ugc_survey_language ON ugc_survey_responses(language);

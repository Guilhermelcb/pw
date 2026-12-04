CREATE TABLE pa_users (
  id text PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE pa_sessions (
  digest text PRIMARY KEY,
  user_id text NOT NULL REFERENCES pa_users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX pa_sessions_expiration ON pa_sessions (expires_at);

CREATE TABLE pa_oauth_attempts (
  state_digest text PRIMARY KEY,
  browser_digest text NOT NULL,
  verifier text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX pa_oauth_attempts_expiration ON pa_oauth_attempts (expires_at);

CREATE TABLE pa_campaigns (
  id text PRIMARY KEY,
  visibility text NOT NULL CHECK (visibility IN ('administrator-only', 'unrestricted-testing')),
  revision integer NOT NULL CHECK (revision >= 1),
  metadata json NOT NULL CHECK (json_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE pa_memberships (
  campaign_id text NOT NULL REFERENCES pa_campaigns(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES pa_users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('admin', 'member')),
  PRIMARY KEY (campaign_id, user_id)
);
CREATE INDEX pa_memberships_by_user ON pa_memberships (user_id, campaign_id);

CREATE TABLE pa_membership_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  campaign_id text NOT NULL REFERENCES pa_campaigns(id) ON DELETE CASCADE,
  actor_id text NOT NULL REFERENCES pa_users(id),
  member_id text NOT NULL REFERENCES pa_users(id),
  role text NOT NULL CHECK (role IN ('admin', 'member')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE pa_campaign_rows (
  campaign_id text NOT NULL REFERENCES pa_campaigns(id) ON DELETE CASCADE,
  collection text NOT NULL,
  row_id text NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  value json NOT NULL CHECK (json_typeof(value) = 'object'),
  PRIMARY KEY (campaign_id, collection, row_id)
);

CREATE TABLE pa_campaign_changes (
  campaign_id text NOT NULL REFERENCES pa_campaigns(id) ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision >= 2),
  actor_id text NOT NULL REFERENCES pa_users(id),
  change json NOT NULL CHECK (json_typeof(change) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (campaign_id, revision)
);

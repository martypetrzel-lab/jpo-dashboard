-- @statement
ALTER TABLE events
  ADD COLUMN IF NOT EXISTS registered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS registration_was_open BOOLEAN,
  ADD COLUMN IF NOT EXISTS closed_observed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS duration_seconds BIGINT,
  ADD COLUMN IF NOT EXISTS registered_by TEXT,
  ADD COLUMN IF NOT EXISTS observation_reason TEXT,
  ADD COLUMN IF NOT EXISTS observation_model_version INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS closure_inferred BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS closure_inferred_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS closure_inference_reason TEXT
-- @statement
CREATE TABLE IF NOT EXISTS observation_model_control (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK(id), enabled BOOLEAN NOT NULL DEFAULT FALSE
)
-- @statement
INSERT INTO observation_model_control(id,enabled) VALUES(TRUE,FALSE) ON CONFLICT(id) DO NOTHING
-- @statement
CREATE TABLE IF NOT EXISTS observation_backfill_audit (
  event_id TEXT PRIMARY KEY, previous_values JSONB NOT NULL, calculated_values JSONB NOT NULL,
  reason TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)
-- @statement
CREATE TABLE IF NOT EXISTS observation_backfill_runs (
  id TEXT PRIMARY KEY, summary JSONB NOT NULL, finished_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)
-- @statement
CREATE TABLE IF NOT EXISTS event_observation_history (
  event_id TEXT NOT NULL, detected_at TIMESTAMPTZ NOT NULL, is_closed BOOLEAN NOT NULL,
  observer TEXT NOT NULL, kind TEXT NOT NULL,
  PRIMARY KEY(event_id,detected_at,observer,kind)
)
-- @statement
CREATE INDEX IF NOT EXISTS idx_observation_first_closed_audit
  ON event_reconciliation_audit(event_id,checked_at) WHERE new_normalized_status='completed'
-- @statement
CREATE OR REPLACE FUNCTION capture_event_registration() RETURNS trigger AS $body$
DECLARE
  initial BOOLEAN;
  previous_version INTEGER := 0;
  previous_registered TIMESTAMPTZ;
  previous_closed TIMESTAMPTZ;
  reopened BOOLEAN := FALSE;
  observed TIMESTAMPTZ := NOW();
  ending TIMESTAMPTZ;
BEGIN
  -- An inferred retirement is not an observed end, and must never freeze a
  -- fabricated duration at the time the maintenance job happens to run.
  IF NEW.closure_inferred THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND OLD.closure_inferred AND NOT NEW.closure_inferred THEN
    NEW.registered_at := OLD.registered_at;
    NEW.registration_was_open := NULL;
    NEW.closed_observed_at := NULL; NEW.duration_seconds := NULL;
    NEW.observation_reason := 'activity_gap';
    RETURN NEW;
  END IF;
  IF NOT COALESCE((SELECT enabled FROM observation_model_control WHERE id=TRUE),FALSE) THEN RETURN NEW; END IF;
  IF NEW.duration_source='manual' OR NEW.source_kind='manual' OR NEW.manual_status_override IS NOT NULL THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' THEN
    previous_version := OLD.observation_model_version;
    previous_registered := OLD.registered_at;
    previous_closed := OLD.closed_observed_at;
    -- Keep the first closure for audit, but never reuse it as the final
    -- duration if the source moved back to an active state. The OLD active
    -- check also covers rows reopened before this rule was installed.
    reopened := NEW.source='stredocesky' AND (OLD.observation_reason IS NOT DISTINCT FROM 'reopened'
      OR (previous_closed IS NOT NULL AND (NOT NEW.is_closed OR NOT OLD.is_closed)));
  END IF;
  IF previous_version=1 THEN
    NEW.registered_at := OLD.registered_at;
    NEW.registration_was_open := OLD.registration_was_open;
    NEW.closed_observed_at := OLD.closed_observed_at;
    NEW.registered_by := OLD.registered_by;
  ELSE
    NEW.registered_at := NULL; NEW.registration_was_open := NULL;
    NEW.closed_observed_at := NULL; NEW.registered_by := NULL;
    IF NEW.first_seen_was_open IS TRUE AND COALESCE(NEW.first_seen_status,'') !~* 'ukon[cč]|completed|closed' THEN
      NEW.registered_at := NEW.first_seen_at;
      NEW.registration_was_open := TRUE; NEW.registered_by := 'server';
    END IF;
  END IF;
  IF NEW.source_kind='esp' THEN
    -- The first upsert is only an intermediate state. Wait for the UPDATE of
    -- the actual device clocks; never use the HTTP receipt time for ESP.
    IF NEW.esp_observed_at IS NULL THEN RETURN NEW; END IF;
    observed := NEW.esp_observed_at;
    IF NEW.esp_first_observed_open IS TRUE AND
       (NEW.registered_at IS NULL OR NEW.esp_first_observed_at<NEW.registered_at) THEN
      NEW.registered_at := NEW.esp_first_observed_at;
      NEW.registration_was_open := TRUE; NEW.registered_by := 'esp';
    ELSIF NEW.registered_at IS NULL AND NEW.esp_first_observed_open IS FALSE THEN
      NEW.registration_was_open := FALSE;
    END IF;
    ending := NEW.esp_closed_observed_at;
  ELSE
    IF TG_OP='INSERT' THEN
      NEW.registered_at := NEW.first_seen_at;
      NEW.registration_was_open := NOT NEW.is_closed; NEW.registered_by := 'server';
      IF NEW.is_closed THEN ending := observed; END IF;
    ELSIF NEW.is_closed AND NOT OLD.is_closed THEN
      ending := observed;
    ELSIF previous_version=0 AND NEW.is_closed AND NEW.normalized_status='completed'
      AND COALESCE(NEW.duration_source,'') !~ 'stale|estimated_close|close_update' THEN
      ending := NEW.status_changed_at;
    END IF;
  END IF;
  IF NEW.registered_at>NOW()+INTERVAL '5 seconds' THEN
    NEW.registered_at := NULL; NEW.registration_was_open := NULL;
  END IF;
  IF NEW.closed_observed_at IS NULL AND ending>=NEW.registered_at AND ending<=NOW()+INTERVAL '5 seconds' THEN
    NEW.closed_observed_at := ending;
  END IF;
  NEW.duration_seconds := CASE WHEN NOT reopened AND NEW.registration_was_open IS TRUE AND NEW.closed_observed_at>=NEW.registered_at
    THEN FLOOR(EXTRACT(EPOCH FROM NEW.closed_observed_at-NEW.registered_at))::bigint ELSE NULL END;
  NEW.observation_model_version := 1;
  NEW.observation_reason := CASE WHEN reopened THEN 'reopened' WHEN NEW.registration_was_open IS FALSE THEN 'first_seen_closed'
    WHEN NEW.registered_at IS NULL OR NEW.registration_was_open IS NULL THEN 'missing_initial_state'
    WHEN NEW.closed_observed_at IS NOT NULL THEN 'measured'
    WHEN NEW.is_closed THEN 'missing_closed_observation' ELSE 'live' END;
  IF previous_registered IS NULL AND NEW.registered_at IS NOT NULL AND NEW.registration_was_open IS NOT NULL THEN
    INSERT INTO event_observation_history(event_id,detected_at,is_closed,observer,kind)
      VALUES(NEW.id,NEW.registered_at,NOT NEW.registration_was_open,COALESCE(NEW.registered_by,'server'),'registration')
      ON CONFLICT DO NOTHING;
  END IF;
  IF previous_closed IS NULL AND NEW.closed_observed_at IS NOT NULL THEN
    INSERT INTO event_observation_history(event_id,detected_at,is_closed,observer,kind)
      VALUES(NEW.id,NEW.closed_observed_at,TRUE,COALESCE(NEW.registered_by,'server'),'closure') ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END
$body$ LANGUAGE plpgsql
-- @statement
DROP TRIGGER IF EXISTS event_registration_clock ON events
-- @statement
CREATE TRIGGER event_registration_clock BEFORE INSERT OR UPDATE OF is_closed,esp_observed_at,esp_closed_observed_at
  ON events FOR EACH ROW EXECUTE FUNCTION capture_event_registration()

-- @statement
CREATE TABLE IF NOT EXISTS stale_activity_audit (
  id BIGSERIAL PRIMARY KEY,event_id TEXT NOT NULL,previous_values JSONB NOT NULL,
  reason TEXT NOT NULL,decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)
-- @statement
CREATE OR REPLACE FUNCTION guard_inferred_activity() RETURNS trigger AS $guard$
DECLARE
  fresh_esp BOOLEAN;
  fresh_state BOOLEAN;
BEGIN
  IF NOT OLD.closure_inferred THEN RETURN NEW; END IF;
  fresh_esp := NEW.esp_observed_at IS NOT NULL AND
    NEW.esp_observed_at IS DISTINCT FROM OLD.esp_observed_at AND NEW.esp_observed_at>=NOW()-INTERVAL '72 hours';
  fresh_state := NEW.last_source_check_at IS NOT NULL AND NEW.last_source_check_at>=NOW()-INTERVAL '1 minute'
    AND NEW.reconciliation_error IS NULL AND (
      (NEW.normalized_status='active' AND COALESCE(NEW.source_status,NEW.status_text,'') ~* 'prob[ií]h|aktiv|SaP na m[ií]st')
      OR (NEW.normalized_status='completed' AND COALESCE(NEW.source_status,NEW.status_text,'') ~* 'ukon[cč]|completed|closed')
    );
  IF NEW.manual_status_override IS NOT NULL OR NEW.status_source='manual' OR fresh_esp OR fresh_state THEN
    NEW.closure_inferred := FALSE; NEW.closure_inferred_at := NULL; NEW.closure_inference_reason := NULL;
    IF fresh_state AND NOT fresh_esp THEN NEW.is_closed := NEW.normalized_status='completed'; END IF;
    IF NEW.status_source='inferred_stale_closed' THEN
      NEW.status_source := CASE WHEN NEW.is_closed THEN 'explicit_closed' ELSE 'explicit_open' END;
      NEW.status_text := COALESCE(NEW.source_status,NEW.status_text);
    END IF;
  ELSE
    NEW.is_closed := TRUE; NEW.status_source := 'inferred_stale_closed';
    NEW.status_text := 'pravděpodobně ukončeno'; NEW.normalized_status := 'archived_unconfirmed';
  END IF;
  RETURN NEW;
END
$guard$ LANGUAGE plpgsql
-- @statement
DROP TRIGGER IF EXISTS a_inferred_activity_guard ON events
-- @statement
CREATE TRIGGER a_inferred_activity_guard BEFORE UPDATE OF is_closed,esp_observed_at,last_source_check_at,normalized_status
  ON events FOR EACH ROW EXECUTE FUNCTION guard_inferred_activity()

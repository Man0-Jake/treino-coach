CREATE TABLE IF NOT EXISTS trainers (
  id UUID PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  email VARCHAR(190) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS students (
  id UUID PRIMARY KEY,
  trainer_id UUID NOT NULL REFERENCES trainers(id) ON DELETE CASCADE,
  name VARCHAR(140) NOT NULL,
  email VARCHAR(190),
  phone VARCHAR(40),
  birth_date DATE,
  goal VARCHAR(100),
  level VARCHAR(30) NOT NULL DEFAULT 'iniciante',
  notes TEXT,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS students_trainer_idx ON students(trainer_id, active, name);

CREATE TABLE IF NOT EXISTS exercises (
  id UUID PRIMARY KEY,
  external_id VARCHAR(180) UNIQUE,
  trainer_id UUID REFERENCES trainers(id) ON DELETE CASCADE,
  name VARCHAR(180) NOT NULL,
  force VARCHAR(40),
  level VARCHAR(40),
  mechanic VARCHAR(60),
  equipment VARCHAR(90),
  primary_muscles TEXT[] NOT NULL DEFAULT '{}',
  secondary_muscles TEXT[] NOT NULL DEFAULT '{}',
  instructions TEXT[] NOT NULL DEFAULT '{}',
  category VARCHAR(70),
  images TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS exercises_trainer_idx ON exercises(trainer_id);
CREATE INDEX IF NOT EXISTS exercises_name_idx ON exercises USING GIN (to_tsvector('simple', name));
CREATE INDEX IF NOT EXISTS exercises_primary_muscles_idx ON exercises USING GIN (primary_muscles);

CREATE TABLE IF NOT EXISTS workout_plans (
  id UUID PRIMARY KEY,
  trainer_id UUID NOT NULL REFERENCES trainers(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  title VARCHAR(160) NOT NULL,
  goal VARCHAR(120),
  weekly_frequency INTEGER NOT NULL DEFAULT 3 CHECK (weekly_frequency BETWEEN 1 AND 14),
  notes TEXT,
  status VARCHAR(24) NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'archived')),
  starts_on DATE,
  ends_on DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS workout_plans_trainer_idx ON workout_plans(trainer_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS workout_plans_student_idx ON workout_plans(student_id);

CREATE TABLE IF NOT EXISTS workout_days (
  id UUID PRIMARY KEY,
  plan_id UUID NOT NULL REFERENCES workout_plans(id) ON DELETE CASCADE,
  label VARCHAR(90) NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS workout_days_plan_idx ON workout_days(plan_id, sort_order);

CREATE TABLE IF NOT EXISTS workout_exercises (
  id UUID PRIMARY KEY,
  day_id UUID NOT NULL REFERENCES workout_days(id) ON DELETE CASCADE,
  exercise_id UUID NOT NULL REFERENCES exercises(id) ON DELETE RESTRICT,
  sets INTEGER NOT NULL DEFAULT 3 CHECK (sets BETWEEN 1 AND 20),
  reps VARCHAR(40) NOT NULL DEFAULT '10-12',
  rest_seconds INTEGER NOT NULL DEFAULT 60 CHECK (rest_seconds BETWEEN 0 AND 900),
  load VARCHAR(60),
  tempo VARCHAR(30),
  notes TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS workout_exercises_day_idx ON workout_exercises(day_id, sort_order);


-- Convites de uso unico para cadastrar outros personais na mesma instalacao.
CREATE TABLE IF NOT EXISTS trainer_invites (
  id UUID PRIMARY KEY,
  created_by UUID NOT NULL REFERENCES trainers(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  accepted_trainer_id UUID REFERENCES trainers(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS trainer_invites_creator_idx
  ON trainer_invites(created_by, expires_at) WHERE used_at IS NULL;

-- Migração aditiva de monitoramento e administração.
-- Não remove nem recria contas, alunos, exercícios ou fichas existentes.
ALTER TABLE trainers
  ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'trainer';
ALTER TABLE trainers
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;

-- Em instalações existentes sem administrador, promove a conta mais antiga
-- (a conta que fez a configuração inicial da plataforma).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM trainers WHERE role = 'admin') THEN
    UPDATE trainers
       SET role = 'admin'
     WHERE id = (
       SELECT id FROM trainers ORDER BY created_at ASC, id ASC LIMIT 1
     );
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS audit_events (
  id UUID PRIMARY KEY,
  trainer_id UUID REFERENCES trainers(id) ON DELETE SET NULL,
  actor_email VARCHAR(190),
  event_type VARCHAR(60) NOT NULL,
  action VARCHAR(120) NOT NULL,
  method VARCHAR(10),
  route VARCHAR(240),
  resource_type VARCHAR(60),
  resource_id VARCHAR(120),
  ip_address INET,
  user_agent VARCHAR(500),
  success BOOLEAN NOT NULL DEFAULT TRUE,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS audit_events_created_idx ON audit_events(created_at DESC);
CREATE INDEX IF NOT EXISTS audit_events_trainer_idx ON audit_events(trainer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_events_type_idx ON audit_events(event_type, created_at DESC);

CREATE TABLE IF NOT EXISTS audit_sessions (
  id UUID PRIMARY KEY,
  session_hash CHAR(64) NOT NULL UNIQUE,
  trainer_id UUID NOT NULL REFERENCES trainers(id) ON DELETE CASCADE,
  ip_address INET,
  user_agent VARCHAR(500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS audit_sessions_trainer_idx ON audit_sessions(trainer_id, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS audit_sessions_active_idx ON audit_sessions(expires_at, last_seen_at)
  WHERE revoked_at IS NULL AND ended_at IS NULL;

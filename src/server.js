require('dotenv').config();

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const session = require('express-session');
const connectPgSimple = require('connect-pg-simple')(session);
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');
const rateLimit = require('express-rate-limit');
const PDFDocument = require('pdfkit');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL nao definida. Copie .env.example para .env e configure o PostgreSQL.');
  process.exit(1);
}
if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
  console.error('SESSION_SECRET deve ser definida com pelo menos 32 caracteres.');
  process.exit(1);
}
if (!process.env.SETUP_KEY || process.env.SETUP_KEY.length < 12) {
  console.error('SETUP_KEY deve ser definida com pelo menos 12 caracteres para proteger o primeiro acesso.');
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: isProduction ? { rejectUnauthorized: false } : false,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      scriptSrc: ["'self'"],
      imgSrc: ["'self'", 'data:'],
      fontSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"]
    }
  }
}));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));
app.use(session({
  store: new connectPgSimple({ pool, createTableIfMissing: true, tableName: 'user_sessions' }),
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  name: 'ironcoach.sid',
  cookie: {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'lax',
    maxAge: 1000 * 60 * 60 * 12
  }
}));
app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'] }));

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 12, standardHeaders: 'draft-7', legacyHeaders: false });
const inviteLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false });
const registrationLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 8, standardHeaders: 'draft-7', legacyHeaders: false });
const id = () => crypto.randomUUID();
const clean = (value, max = 5000) => String(value ?? '').trim().slice(0, max);
const asArray = (value) => Array.isArray(value) ? value.map(v => clean(v, 500)).filter(Boolean) : [];
const asInt = (value, fallback, min, max) => {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};
const validEmail = value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const hashInviteToken = token => crypto.createHash('sha256').update(token).digest('hex');
const validInviteToken = token => /^[A-Za-z0-9_-]{40,50}$/.test(token);

async function cleanupAuditHistory() {
  await pool.query("DELETE FROM audit_events WHERE created_at < NOW() - INTERVAL '180 days'");
  await pool.query("DELETE FROM audit_sessions WHERE created_at < NOW() - INTERVAL '180 days'");
}

async function initializeDatabase() {
  const schema = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
  await pool.query(schema);
  // Retencao operacional: eventos e sessoes antigas sao removidos apos 180 dias.
  await cleanupAuditHistory();

  const catalogPath = path.join(__dirname, '..', 'data', 'exercises-ptbr-full-translation.json');
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const exercise of catalog) {
      await client.query(
        `INSERT INTO exercises
          (id, external_id, trainer_id, name, force, level, mechanic, equipment,
           primary_muscles, secondary_muscles, instructions, category, images)
         VALUES ($1,$2,NULL,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (external_id) DO NOTHING`,
        [id(), clean(exercise.id, 180), clean(exercise.name, 180), exercise.force || null,
          exercise.level || null, exercise.mechanic || null, exercise.equipment || null,
          asArray(exercise.primaryMuscles), asArray(exercise.secondaryMuscles),
          asArray(exercise.instructions), exercise.category || null, asArray(exercise.images)]
      );
    }
    await client.query('COMMIT');
    console.log(`Catalogo carregado: ${catalog.length} exercicios de referencia.`);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function handleError(res, error, message = 'Nao foi possivel concluir a operacao.') {
  console.error(error);
  if (error.code === '23505') return res.status(409).json({ error: 'Ja existe um registro com esses dados.' });
  if (error.code === '23503') return res.status(400).json({ error: 'Existe um vinculo invalido ou um registro em uso.' });
  return res.status(500).json({ error: message });
}

const hashSessionId = sessionId => crypto.createHash('sha256').update(String(sessionId || '')).digest('hex');
const requestIp = req => (req.ip && req.ip !== '::1' ? req.ip : req.ip === '::1' ? '127.0.0.1' : null);
const requestAgent = req => clean(req.get('user-agent') || '', 500) || null;

async function logAuditEvent(req, { trainerId = null, email = null, eventType, action, method = null, route = null, resourceType = null, resourceId = null, success = true, details = {} }) {
  try {
    await pool.query(
      `INSERT INTO audit_events
        (id,trainer_id,actor_email,event_type,action,method,route,resource_type,resource_id,ip_address,user_agent,success,details)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)`,
      [id(), trainerId, email, eventType, action, method, route, resourceType, resourceId,
        requestIp(req), requestAgent(req), success, JSON.stringify(details || {})]
    );
  } catch (error) {
    // Auditoria nunca deve interromper o fluxo principal da aplicacao.
    console.error('Falha ao gravar evento de auditoria:', error.message);
  }
}

async function recordAuditSession(req, trainerId) {
  const sessionHash = hashSessionId(req.sessionID);
  const expiresAt = new Date(Date.now() + (req.session?.cookie?.maxAge || 12 * 60 * 60 * 1000));
  await pool.query(
    `INSERT INTO audit_sessions (id,session_hash,trainer_id,ip_address,user_agent,created_at,last_seen_at,expires_at)
     VALUES ($1,$2,$3,$4,$5,NOW(),NOW(),$6)
     ON CONFLICT (session_hash) DO UPDATE SET
       last_seen_at=NOW(), expires_at=EXCLUDED.expires_at,
       ip_address=EXCLUDED.ip_address, user_agent=EXCLUDED.user_agent`,
    [id(), sessionHash, trainerId, requestIp(req), requestAgent(req), expiresAt]
  );
}

async function requireAuth(req, res, next) {
  if (!req.session?.trainerId) return res.status(401).json({ error: 'Sua sessao expirou. Entre novamente.' });
  try {
    const userResult = await pool.query(
      'SELECT id,name,email,role,is_active FROM trainers WHERE id=$1', [req.session.trainerId]
    );
    const user = userResult.rows[0];
    if (!user || !user.is_active) {
      req.session.destroy(() => {});
      res.clearCookie('ironcoach.sid');
      return res.status(401).json({ error: 'Sua conta esta desativada ou nao existe mais. Entre em contato com o administrador.' });
    }

    const sessionHash = hashSessionId(req.sessionID);
    const existing = await pool.query('SELECT revoked_at FROM audit_sessions WHERE session_hash=$1 AND trainer_id=$2', [sessionHash, user.id]);
    if (existing.rowCount && existing.rows[0].revoked_at) {
      req.session.destroy(() => {});
      res.clearCookie('ironcoach.sid');
      return res.status(401).json({ error: 'Esta sessao foi encerrada pelo administrador. Entre novamente.' });
    }
    if (!existing.rowCount) {
      await recordAuditSession(req, user.id);
    } else {
      await pool.query(
        `UPDATE audit_sessions SET last_seen_at=NOW(), expires_at=$2, ip_address=$3, user_agent=$4
         WHERE session_hash=$1 AND revoked_at IS NULL`,
        [sessionHash, new Date(Date.now() + (req.session?.cookie?.maxAge || 12 * 60 * 60 * 1000)), requestIp(req), requestAgent(req)]
      );
    }
    req.authUser = user;
    req.userRole = user.role || 'trainer';
    next();
  } catch (error) {
    handleError(res, error, 'Nao foi possivel validar sua sessao.');
  }
}

function requireAdmin(req, res, next) {
  return requireAuth(req, res, () => {
    if (req.userRole !== 'admin') return res.status(403).json({ error: 'Acesso restrito ao administrador geral.' });
    next();
  });
}

// Registra alteracoes bem-sucedidas sem guardar dados pessoais enviados nos formularios.
app.use('/api', (req, res, next) => {
  const excluded = ['/login', '/logout', '/setup', '/register'];
  const isAdminSessionRevoke = req.path.startsWith('/admin/sessions/');
  const shouldAudit = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !excluded.includes(req.path) && !isAdminSessionRevoke;
  if (shouldAudit) {
    res.on('finish', () => {
      if (res.statusCode < 400 && req.session?.trainerId) {
        const resource = req.path.startsWith('/students') ? 'aluno'
          : req.path.startsWith('/plans') ? 'ficha de treino'
          : req.path.startsWith('/exercises') ? 'exercicio'
          : req.path.startsWith('/invites') ? 'convite' : 'registro';
        const verb = req.method === 'POST' ? 'Criou' : req.method === 'DELETE' ? 'Excluiu' : 'Atualizou';
        logAuditEvent(req, {
          trainerId: req.session.trainerId,
          email: req.authUser?.email || null,
          eventType: 'activity',
          action: `${verb} ${resource}`,
          method: req.method,
          route: req.path,
          resourceType: resource,
          resourceId: req.params?.id || null,
          success: true
        });
      }
    });
  }
  next();
});

async function ownedStudent(trainerId, studentId) {
  const result = await pool.query('SELECT id FROM students WHERE id=$1 AND trainer_id=$2', [studentId, trainerId]);
  return result.rowCount > 0;
}

async function ownedExercise(trainerId, exerciseId) {
  const result = await pool.query('SELECT id FROM exercises WHERE id=$1 AND (trainer_id IS NULL OR trainer_id=$2)', [exerciseId, trainerId]);
  return result.rowCount > 0;
}

// Primeiro acesso da instalacao: cria a primeira conta de personal.
app.get('/api/setup-status', async (_req, res) => {
  try {
    const result = await pool.query('SELECT EXISTS (SELECT 1 FROM trainers) AS configured');
    res.json({ configured: result.rows[0].configured });
  } catch (error) { handleError(res, error, 'Falha ao verificar a configuracao inicial.'); }
});

// Somente o administrador geral pode gerar convites de uso unico para outros personais.
// O token em texto puro so e mostrado uma vez; no banco armazenamos apenas seu SHA-256.
app.post('/api/invites', requireAdmin, inviteLimiter, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(741902612)');
    const active = await client.query(
      `SELECT COUNT(*)::int AS total FROM trainer_invites
       WHERE created_by=$1 AND used_at IS NULL AND expires_at > NOW()`,
      [req.session.trainerId]
    );
    if (active.rows[0].total >= 5) {
      await client.query('ROLLBACK');
      return res.status(429).json({ error: 'Voce ja possui 5 convites ativos. Aguarde um convite expirar ou ser utilizado.' });
    }
    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await client.query(
      'INSERT INTO trainer_invites (id,created_by,token_hash,expires_at) VALUES ($1,$2,$3,$4)',
      [id(), req.session.trainerId, hashInviteToken(token), expiresAt]
    );
    await client.query('COMMIT');
    res.status(201).json({ token, expiresAt: expiresAt.toISOString() });
  } catch (error) {
    await client.query('ROLLBACK');
    handleError(res, error, 'Nao foi possivel gerar o convite.');
  } finally { client.release(); }
});

app.get('/api/invites/validate', inviteLimiter, async (req, res) => {
  const token = String(req.query.token || '');
  if (!validInviteToken(token)) return res.status(400).json({ valid: false, error: 'Convite invalido ou incompleto.' });
  try {
    const result = await pool.query(
      `SELECT expires_at FROM trainer_invites
       WHERE token_hash=$1 AND used_at IS NULL AND expires_at > NOW()`,
      [hashInviteToken(token)]
    );
    if (!result.rowCount) return res.status(410).json({ valid: false, error: 'Este convite ja foi utilizado ou expirou. Peca um novo convite ao personal.' });
    res.json({ valid: true, expiresAt: result.rows[0].expires_at });
  } catch (error) { handleError(res, error, 'Falha ao validar o convite.'); }
});

app.post('/api/register', registrationLimiter, async (req, res) => {
  const name = clean(req.body.name, 120);
  const email = clean(req.body.email, 190).toLowerCase();
  const password = String(req.body.password || '');
  const token = String(req.body.token || '');
  if (!validInviteToken(token)) return res.status(403).json({ error: 'Convite invalido. Solicite um novo convite.' });
  if (name.length < 2 || !validEmail(email) || password.length < 10) {
    return res.status(400).json({ error: 'Informe nome, e-mail valido e senha com pelo menos 10 caracteres.' });
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const client = await pool.connect();
  let trainer;
  try {
    await client.query('BEGIN');
    const invite = await client.query(
      `SELECT id FROM trainer_invites
       WHERE token_hash=$1 AND used_at IS NULL AND expires_at > NOW()
       FOR UPDATE`,
      [hashInviteToken(token)]
    );
    if (!invite.rowCount) {
      await client.query('ROLLBACK');
      return res.status(410).json({ error: 'Este convite ja foi utilizado ou expirou. Peca um novo convite ao personal.' });
    }
    const trainerId = id();
    const inserted = await client.query(
      `INSERT INTO trainers (id,name,email,password_hash,role,is_active) VALUES ($1,$2,$3,$4,'trainer',TRUE) RETURNING id,name,email,role`,
      [trainerId, name, email, passwordHash]
    );
    await client.query(
      'UPDATE trainer_invites SET used_at=NOW(),accepted_trainer_id=$1 WHERE id=$2',
      [trainerId, invite.rows[0].id]
    );
    await client.query('COMMIT');
    trainer = inserted.rows[0];
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') return res.status(409).json({ error: 'Ja existe uma conta com este e-mail. Tente entrar ou use outro e-mail.' });
    return handleError(res, error, 'Nao foi possivel criar a conta.');
  } finally { client.release(); }

  req.session.regenerate(async error => {
    if (error) return handleError(res, error, 'A conta foi criada, mas nao foi possivel iniciar a sessao. Entre com seu e-mail e senha.');
    req.session.trainerId = trainer.id;
    req.session.trainerName = trainer.name;
    req.session.trainerRole = 'trainer';
    req.session.trainerEmail = trainer.email;
    try {
      await recordAuditSession(req, trainer.id);
      await logAuditEvent(req, { trainerId: trainer.id, email: trainer.email, eventType: 'account_created', action: 'Conta de personal criada por convite', method: 'POST', route: '/api/register', resourceType: 'conta' });
      await logAuditEvent(req, { trainerId: trainer.id, email: trainer.email, eventType: 'login_success', action: 'Login realizado apos cadastro', method: 'POST', route: '/api/register' });
      res.status(201).json({ trainer });
    } catch (sessionError) { handleError(res, sessionError, 'Conta criada, mas nao foi possivel iniciar o monitoramento da sessao. Entre novamente.'); }
  });
});

app.post('/api/setup', loginLimiter, async (req, res) => {
  const name = clean(req.body.name, 120);
  const email = clean(req.body.email, 190).toLowerCase();
  const password = String(req.body.password || '');
  const setupKey = String(req.body.setupKey || '');
  const expectedKey = process.env.SETUP_KEY || '';
  const providedBytes = Buffer.from(setupKey);
  const expectedBytes = Buffer.from(expectedKey);
  const keyMatches = providedBytes.length === expectedBytes.length && crypto.timingSafeEqual(providedBytes, expectedBytes);
  if (!keyMatches) return res.status(403).json({ error: 'Chave de configuração inválida.' });
  if (name.length < 2 || !validEmail(email) || password.length < 10) {
    return res.status(400).json({ error: 'Informe nome, e-mail válido e senha com pelo menos 10 caracteres.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(741902611)');
    const existing = await client.query('SELECT id FROM trainers LIMIT 1');
    if (existing.rowCount) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'A configuracao inicial ja foi concluida.' });
    }
    const trainerId = id();
    const hash = await bcrypt.hash(password, 12);
    await client.query("INSERT INTO trainers (id,name,email,password_hash,role,is_active) VALUES ($1,$2,$3,$4,'admin',TRUE)", [trainerId, name, email, hash]);
    await client.query('COMMIT');
    req.session.regenerate(async sessionError => {
      if (sessionError) return handleError(res, sessionError, 'Conta criada, mas nao foi possivel iniciar sua sessao.');
      req.session.trainerId = trainerId;
      req.session.trainerName = name;
      req.session.trainerRole = 'admin';
      req.session.trainerEmail = email;
      try {
        await recordAuditSession(req, trainerId);
        await logAuditEvent(req, { trainerId, email, eventType: 'account_created', action: 'Conta inicial de administrador criada', method: 'POST', route: '/api/setup', resourceType: 'conta' });
        await logAuditEvent(req, { trainerId, email, eventType: 'login_success', action: 'Login inicial realizado', method: 'POST', route: '/api/setup' });
        res.status(201).json({ trainer: { id: trainerId, name, email, role: 'admin' } });
      } catch (auditError) { handleError(res, auditError, 'Conta criada, mas nao foi possivel iniciar a sessao.'); }
    });
    return;
  } catch (error) {
    await client.query('ROLLBACK');
    handleError(res, error, 'Nao foi possivel criar sua conta.');
  } finally { client.release(); }
});

app.post('/api/login', loginLimiter, async (req, res) => {
  const email = clean(req.body.email, 190).toLowerCase();
  const password = String(req.body.password || '');
  try {
    const result = await pool.query('SELECT id,name,email,password_hash,role,is_active FROM trainers WHERE email=$1', [email]);
    const trainer = result.rows[0];
    if (!trainer || !trainer.is_active || !(await bcrypt.compare(password, trainer.password_hash))) {
      await logAuditEvent(req, {
        trainerId: trainer?.id || null, email: email || null, eventType: 'login_failed',
        action: 'Tentativa de login malsucedida', method: 'POST', route: '/api/login', success: false,
        details: { reason: trainer && !trainer.is_active ? 'account_disabled' : 'invalid_credentials' }
      });
      return res.status(401).json({ error: 'E-mail ou senha incorretos, ou conta desativada.' });
    }
    req.session.regenerate(async error => {
      if (error) return handleError(res, error, 'Nao foi possivel iniciar sua sessao.');
      req.session.trainerId = trainer.id;
      req.session.trainerName = trainer.name;
      req.session.trainerRole = trainer.role || 'trainer';
      req.session.trainerEmail = trainer.email;
      try {
        await recordAuditSession(req, trainer.id);
        await logAuditEvent(req, { trainerId: trainer.id, email: trainer.email, eventType: 'login_success', action: 'Login realizado', method: 'POST', route: '/api/login' });
        res.json({ trainer: { id: trainer.id, name: trainer.name, email: trainer.email, role: trainer.role || 'trainer' } });
      } catch (sessionError) { handleError(res, sessionError, 'Nao foi possivel registrar sua sessao.'); }
    });
  } catch (error) { handleError(res, error, 'Falha ao entrar.'); }
});

app.post('/api/logout', async (req, res) => {
  const trainerId = req.session?.trainerId || null;
  const sessionHash = hashSessionId(req.sessionID);
  if (trainerId) {
    await pool.query('UPDATE audit_sessions SET ended_at=NOW(),last_seen_at=NOW() WHERE session_hash=$1 AND trainer_id=$2', [sessionHash, trainerId]).catch(error => console.error('Falha ao encerrar registro da sessao:', error.message));
    await logAuditEvent(req, { trainerId, email: req.session.trainerEmail || null, eventType: 'logout', action: 'Logout realizado', method: 'POST', route: '/api/logout' });
  }
  req.session.destroy(error => {
    if (error) return handleError(res, error, 'Nao foi possivel encerrar a sessao.');
    res.clearCookie('ironcoach.sid');
    res.json({ ok: true });
  });
});

app.get('/api/me', requireAuth, async (req, res) => {
  try {
    const result = await pool.query('SELECT id,name,email,role,is_active,created_at FROM trainers WHERE id=$1', [req.session.trainerId]);
    if (!result.rowCount) return res.status(401).json({ error: 'Conta nao encontrada.' });
    res.json({ trainer: result.rows[0] });
  } catch (error) { handleError(res, error); }
});

// Area administrativa: os endpoints sao protegidos no servidor, nao apenas ocultos na interface.
app.get('/api/admin/overview', requireAdmin, async (_req, res) => {
  try {
    const [accounts, activeSessions, loginsToday, students, plans, failedLogins] = await Promise.all([
      pool.query('SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE is_active)::int AS active FROM trainers'),
      pool.query(`SELECT COUNT(*)::int AS total FROM audit_sessions
        WHERE revoked_at IS NULL AND ended_at IS NULL AND expires_at > NOW()
          AND last_seen_at > NOW() - INTERVAL '15 minutes'`),
      pool.query("SELECT COUNT(*)::int AS total FROM audit_events WHERE event_type='login_success' AND created_at >= CURRENT_DATE"),
      pool.query('SELECT COUNT(*)::int AS total FROM students'),
      pool.query('SELECT COUNT(*)::int AS total FROM workout_plans'),
      pool.query("SELECT COUNT(*)::int AS total FROM audit_events WHERE event_type='login_failed' AND created_at >= NOW() - INTERVAL '24 hours'")
    ]);
    res.json({
      stats: {
        trainers: accounts.rows[0].total,
        activeTrainers: accounts.rows[0].active,
        activeSessions: activeSessions.rows[0].total,
        loginsToday: loginsToday.rows[0].total,
        students: students.rows[0].total,
        plans: plans.rows[0].total,
        failedLogins24h: failedLogins.rows[0].total
      }
    });
  } catch (error) { handleError(res, error, 'Falha ao carregar os indicadores administrativos.'); }
});

app.get('/api/admin/trainers', requireAdmin, async (_req, res) => {
  try {
    const result = await pool.query(`
      SELECT t.id,t.name,t.email,t.role,t.is_active,t.created_at,
        (SELECT MAX(a.created_at) FROM audit_events a WHERE a.trainer_id=t.id AND a.event_type='login_success') AS last_login,
        (SELECT COUNT(*)::int FROM students s WHERE s.trainer_id=t.id) AS students_count,
        (SELECT COUNT(*)::int FROM audit_sessions x WHERE x.trainer_id=t.id AND x.revoked_at IS NULL AND x.ended_at IS NULL AND x.expires_at>NOW() AND x.last_seen_at>NOW()-INTERVAL '15 minutes') AS active_sessions
      FROM trainers t ORDER BY t.created_at ASC LIMIT 200`);
    res.json({ trainers: result.rows });
  } catch (error) { handleError(res, error, 'Falha ao listar contas.'); }
});

app.get('/api/admin/sessions', requireAdmin, async (_req, res) => {
  try {
    const result = await pool.query(`
      SELECT s.id,t.name AS trainer_name,t.email,s.ip_address,s.user_agent,s.created_at,s.last_seen_at,s.expires_at,s.revoked_at,s.ended_at,(s.session_hash=$1) AS is_current,
        CASE WHEN s.revoked_at IS NOT NULL THEN 'revogada'
             WHEN s.ended_at IS NOT NULL THEN 'encerrada'
             WHEN s.expires_at <= NOW() THEN 'expirada'
             WHEN s.last_seen_at > NOW()-INTERVAL '15 minutes' THEN 'ativa'
             ELSE 'inativa' END AS status
      FROM audit_sessions s JOIN trainers t ON t.id=s.trainer_id
      ORDER BY s.last_seen_at DESC LIMIT 100`, [hashSessionId(_req.sessionID)]);
    res.json({ sessions: result.rows });
  } catch (error) { handleError(res, error, 'Falha ao listar sessoes.'); }
});

app.get('/api/admin/activity', requireAdmin, async (req, res) => {
  const limit = asInt(req.query.limit, 100, 1, 200);
  try {
    const result = await pool.query(`
      SELECT a.id,a.event_type,a.action,a.method,a.route,a.resource_type,a.resource_id,a.ip_address,a.user_agent,a.success,a.details,a.created_at,
             COALESCE(t.name,a.actor_email,'Conta removida') AS actor_name, COALESCE(t.email,a.actor_email) AS actor_email
      FROM audit_events a LEFT JOIN trainers t ON t.id=a.trainer_id
      ORDER BY a.created_at DESC LIMIT $1`, [limit]);
    res.json({ events: result.rows });
  } catch (error) { handleError(res, error, 'Falha ao carregar o historico de atividades.'); }
});

app.post('/api/admin/sessions/:id/revoke', requireAdmin, async (req, res) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.id)) {
    return res.status(400).json({ error: 'Identificador de sessao invalido.' });
  }
  try {
    const currentHash = hashSessionId(req.sessionID);
    const result = await pool.query(
      `UPDATE audit_sessions SET revoked_at=NOW()
       WHERE id=$1 AND revoked_at IS NULL AND session_hash<>$2
       RETURNING id,trainer_id`, [req.params.id, currentHash]
    );
    if (!result.rowCount) return res.status(404).json({ error: 'Sessao nao encontrada, ja encerrada ou pertence ao acesso atual.' });
    await logAuditEvent(req, { trainerId: req.session.trainerId, email: req.authUser?.email, eventType: 'session_revoked', action: 'Sessao de outro dispositivo revogada', method: 'POST', route: '/api/admin/sessions/:id/revoke', resourceType: 'sessao', resourceId: result.rows[0].id, details: { affectedTrainerId: result.rows[0].trainer_id } });
    res.json({ ok: true });
  } catch (error) { handleError(res, error, 'Nao foi possivel revogar a sessao.'); }
});

app.get('/api/dashboard', requireAuth, async (req, res) => {
  const trainerId = req.session.trainerId;
  try {
    const [students, plans, exercises, recentStudents, recentPlans] = await Promise.all([
      pool.query('SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE active)::int AS active FROM students WHERE trainer_id=$1', [trainerId]),
      pool.query("SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status='active')::int AS active FROM workout_plans WHERE trainer_id=$1", [trainerId]),
      pool.query('SELECT COUNT(*)::int AS total FROM exercises WHERE trainer_id IS NULL OR trainer_id=$1', [trainerId]),
      pool.query('SELECT id,name,goal,level,created_at FROM students WHERE trainer_id=$1 ORDER BY created_at DESC LIMIT 5', [trainerId]),
      pool.query(`SELECT p.id,p.title,p.status,p.updated_at,s.name AS student_name,
                    (SELECT COUNT(*)::int FROM workout_days d WHERE d.plan_id=p.id) AS days_count
                  FROM workout_plans p JOIN students s ON s.id=p.student_id
                  WHERE p.trainer_id=$1 ORDER BY p.updated_at DESC LIMIT 5`, [trainerId])
    ]);
    res.json({
      stats: {
        students: students.rows[0].total,
        activeStudents: students.rows[0].active,
        plans: plans.rows[0].total,
        activePlans: plans.rows[0].active,
        exercises: exercises.rows[0].total
      },
      recentStudents: recentStudents.rows,
      recentPlans: recentPlans.rows
    });
  } catch (error) { handleError(res, error, 'Falha ao carregar o painel.'); }
});

// Alunos
app.get('/api/students', requireAuth, async (req, res) => {
  const trainerId = req.session.trainerId;
  const search = `%${clean(req.query.search, 100)}%`;
  try {
    const result = await pool.query(
      `SELECT s.id,s.name,s.email,s.phone,s.birth_date,s.goal,s.level,s.notes,s.active,s.created_at,s.updated_at,
        COUNT(DISTINCT p.id)::int AS plans_count
       FROM students s LEFT JOIN workout_plans p ON p.student_id=s.id
       WHERE s.trainer_id=$1 AND ($2='%%' OR s.name ILIKE $2 OR COALESCE(s.email,'') ILIKE $2 OR COALESCE(s.phone,'') ILIKE $2)
       GROUP BY s.id ORDER BY s.active DESC,s.name ASC`, [trainerId, search]
    );
    res.json({ students: result.rows });
  } catch (error) { handleError(res, error, 'Falha ao carregar alunos.'); }
});

app.post('/api/students', requireAuth, async (req, res) => {
  const body = req.body || {};
  const name = clean(body.name, 140);
  if (name.length < 2) return res.status(400).json({ error: 'Informe o nome do aluno.' });
  const trainerId = req.session.trainerId;
  try {
    const result = await pool.query(
      `INSERT INTO students (id,trainer_id,name,email,phone,birth_date,goal,level,notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING id,name,email,phone,birth_date,goal,level,notes,active,created_at`,
      [id(), trainerId, name, clean(body.email, 190).toLowerCase() || null,
        clean(body.phone, 40) || null, body.birth_date || null, clean(body.goal, 100) || null,
        clean(body.level, 30) || 'iniciante', clean(body.notes, 4000) || null]
    );
    res.status(201).json({ student: result.rows[0] });
  } catch (error) { handleError(res, error, 'Nao foi possivel cadastrar o aluno.'); }
});

app.patch('/api/students/:id', requireAuth, async (req, res) => {
  const body = req.body || {};
  const trainerId = req.session.trainerId;
  const fields = [];
  const values = [req.params.id, trainerId];
  const add = (column, value) => { values.push(value); fields.push(`${column}=$${values.length}`); };
  if (body.name !== undefined) {
    const name = clean(body.name, 140);
    if (name.length < 2) return res.status(400).json({ error: 'Informe um nome valido.' });
    add('name', name);
  }
  if (body.email !== undefined) add('email', clean(body.email, 190).toLowerCase() || null);
  if (body.phone !== undefined) add('phone', clean(body.phone, 40) || null);
  if (body.birth_date !== undefined) add('birth_date', body.birth_date || null);
  if (body.goal !== undefined) add('goal', clean(body.goal, 100) || null);
  if (body.level !== undefined) add('level', clean(body.level, 30) || 'iniciante');
  if (body.notes !== undefined) add('notes', clean(body.notes, 4000) || null);
  if (typeof body.active === 'boolean') add('active', body.active);
  if (!fields.length) return res.status(400).json({ error: 'Nenhum campo para atualizar.' });
  try {
    const result = await pool.query(
      `UPDATE students SET ${fields.join(', ')},updated_at=NOW() WHERE id=$1 AND trainer_id=$2
       RETURNING id,name,email,phone,birth_date,goal,level,notes,active,updated_at`, values
    );
    if (!result.rowCount) return res.status(404).json({ error: 'Aluno nao encontrado.' });
    res.json({ student: result.rows[0] });
  } catch (error) { handleError(res, error, 'Nao foi possivel atualizar o aluno.'); }
});

app.delete('/api/students/:id', requireAuth, async (req, res) => {
  try {
    const result = await pool.query('DELETE FROM students WHERE id=$1 AND trainer_id=$2 RETURNING id', [req.params.id, req.session.trainerId]);
    if (!result.rowCount) return res.status(404).json({ error: 'Aluno nao encontrado.' });
    res.json({ ok: true });
  } catch (error) { handleError(res, error, 'Nao foi possivel excluir o aluno.'); }
});

// Biblioteca de exercicios
app.get('/api/exercises/meta', requireAuth, async (req, res) => {
  try {
    const [muscles, equipment, categories] = await Promise.all([
      pool.query(`SELECT DISTINCT muscle FROM (SELECT UNNEST(primary_muscles || secondary_muscles) AS muscle FROM exercises WHERE trainer_id IS NULL OR trainer_id=$1) q WHERE muscle<>'' ORDER BY muscle`, [req.session.trainerId]),
      pool.query('SELECT DISTINCT equipment FROM exercises WHERE equipment IS NOT NULL AND (trainer_id IS NULL OR trainer_id=$1) ORDER BY equipment', [req.session.trainerId]),
      pool.query('SELECT DISTINCT category FROM exercises WHERE category IS NOT NULL AND (trainer_id IS NULL OR trainer_id=$1) ORDER BY category', [req.session.trainerId])
    ]);
    res.json({ muscles: muscles.rows.map(x => x.muscle), equipment: equipment.rows.map(x => x.equipment), categories: categories.rows.map(x => x.category) });
  } catch (error) { handleError(res, error); }
});

app.get('/api/exercises', requireAuth, async (req, res) => {
  const trainerId = req.session.trainerId;
  const search = clean(req.query.search, 100);
  const muscle = clean(req.query.muscle, 80);
  const equipment = clean(req.query.equipment, 90);
  const category = clean(req.query.category, 70);
  const page = asInt(req.query.page, 1, 1, 10000);
  const limit = asInt(req.query.limit, 24, 1, 60);
  const values = [trainerId];
  const conditions = ['(trainer_id IS NULL OR trainer_id=$1)'];
  if (search) { values.push(`%${search}%`); conditions.push(`(name ILIKE $${values.length} OR array_to_string(primary_muscles,' ') ILIKE $${values.length} OR array_to_string(secondary_muscles,' ') ILIKE $${values.length})`); }
  if (muscle) { values.push(muscle); conditions.push(`(primary_muscles @> ARRAY[$${values.length}]::text[] OR secondary_muscles @> ARRAY[$${values.length}]::text[])`); }
  if (equipment) { values.push(equipment); conditions.push(`equipment=$${values.length}`); }
  if (category) { values.push(category); conditions.push(`category=$${values.length}`); }
  try {
    const where = conditions.join(' AND ');
    const count = await pool.query(`SELECT COUNT(*)::int AS total FROM exercises WHERE ${where}`, values);
    values.push(limit, (page - 1) * limit);
    const result = await pool.query(
      `SELECT id,external_id,name,force,level,mechanic,equipment,primary_muscles,secondary_muscles,instructions,category,images,
        CASE WHEN trainer_id IS NULL THEN 'catalogo' ELSE 'personalizado' END AS source
       FROM exercises WHERE ${where} ORDER BY name LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values
    );
    res.json({ exercises: result.rows, total: count.rows[0].total, page, pages: Math.max(1, Math.ceil(count.rows[0].total / limit)) });
  } catch (error) { handleError(res, error, 'Falha ao pesquisar exercicios.'); }
});

app.post('/api/exercises', requireAuth, async (req, res) => {
  const body = req.body || {};
  const name = clean(body.name, 180);
  if (name.length < 2) return res.status(400).json({ error: 'Informe o nome do exercicio.' });
  try {
    const result = await pool.query(
      `INSERT INTO exercises (id,trainer_id,name,force,level,mechanic,equipment,primary_muscles,secondary_muscles,instructions,category)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       RETURNING id,name,force,level,mechanic,equipment,primary_muscles,secondary_muscles,instructions,category`,
      [id(), req.session.trainerId, name, clean(body.force, 40) || null, clean(body.level, 40) || 'iniciante',
        clean(body.mechanic, 60) || null, clean(body.equipment, 90) || null,
        asArray(body.primary_muscles), asArray(body.secondary_muscles), asArray(body.instructions), clean(body.category, 70) || 'forca']
    );
    res.status(201).json({ exercise: { ...result.rows[0], source: 'personalizado' } });
  } catch (error) { handleError(res, error, 'Nao foi possivel cadastrar o exercicio.'); }
});

app.delete('/api/exercises/:id', requireAuth, async (req, res) => {
  try {
    const result = await pool.query('DELETE FROM exercises WHERE id=$1 AND trainer_id=$2 RETURNING id', [req.params.id, req.session.trainerId]);
    if (!result.rowCount) return res.status(404).json({ error: 'Exercicio personalizado nao encontrado.' });
    res.json({ ok: true });
  } catch (error) { handleError(res, error, 'Este exercicio pode estar sendo usado em uma ficha.'); }
});

// Planos de treino
app.get('/api/plans', requireAuth, async (req, res) => {
  const search = `%${clean(req.query.search, 100)}%`;
  try {
    const result = await pool.query(
      `SELECT p.id,p.title,p.goal,p.weekly_frequency,p.status,p.starts_on,p.ends_on,p.updated_at,
        s.id AS student_id,s.name AS student_name,
        COUNT(DISTINCT d.id)::int AS days_count, COUNT(we.id)::int AS exercises_count
       FROM workout_plans p JOIN students s ON s.id=p.student_id
       LEFT JOIN workout_days d ON d.plan_id=p.id LEFT JOIN workout_exercises we ON we.day_id=d.id
       WHERE p.trainer_id=$1 AND ($2='%%' OR p.title ILIKE $2 OR s.name ILIKE $2)
       GROUP BY p.id,s.id ORDER BY p.updated_at DESC`, [req.session.trainerId, search]
    );
    res.json({ plans: result.rows });
  } catch (error) { handleError(res, error, 'Falha ao carregar treinos.'); }
});

async function fetchPlan(trainerId, planId) {
  const base = await pool.query(
    `SELECT p.*, s.name AS student_name,s.email AS student_email,s.phone AS student_phone,t.name AS trainer_name
     FROM workout_plans p JOIN students s ON s.id=p.student_id JOIN trainers t ON t.id=p.trainer_id
     WHERE p.id=$1 AND p.trainer_id=$2`, [planId, trainerId]
  );
  if (!base.rowCount) return null;
  const dayRows = await pool.query('SELECT id,label,sort_order FROM workout_days WHERE plan_id=$1 ORDER BY sort_order,id', [planId]);
  const exerciseRows = await pool.query(
    `SELECT we.id,we.day_id,we.sets,we.reps,we.rest_seconds,we.load,we.tempo,we.notes,we.sort_order,
      e.id AS exercise_id,e.name AS exercise_name,e.primary_muscles,e.equipment,e.instructions
     FROM workout_exercises we JOIN workout_days d ON d.id=we.day_id
     JOIN exercises e ON e.id=we.exercise_id
     WHERE d.plan_id=$1 ORDER BY d.sort_order,we.sort_order`, [planId]
  );
  const days = dayRows.rows.map(day => ({ ...day, exercises: exerciseRows.rows.filter(ex => ex.day_id === day.id) }));
  return { ...base.rows[0], days };
}

app.get('/api/plans/:id', requireAuth, async (req, res) => {
  try {
    const plan = await fetchPlan(req.session.trainerId, req.params.id);
    if (!plan) return res.status(404).json({ error: 'Treino nao encontrado.' });
    res.json({ plan });
  } catch (error) { handleError(res, error, 'Falha ao abrir a ficha.'); }
});

async function savePlan(req, res, update) {
  const body = req.body || {};
  const trainerId = req.session.trainerId;
  const studentId = clean(body.student_id, 80);
  const title = clean(body.title, 160);
  const days = Array.isArray(body.days) ? body.days.slice(0, 14) : [];
  if (title.length < 2 || !studentId) return res.status(400).json({ error: 'Selecione um aluno e informe o nome do treino.' });
  if (!(await ownedStudent(trainerId, studentId))) return res.status(400).json({ error: 'O aluno selecionado nao pertence a esta conta.' });
  const client = await pool.connect();
  let planId = update ? req.params.id : id();
  try {
    await client.query('BEGIN');
    if (update) {
      const exists = await client.query('SELECT id FROM workout_plans WHERE id=$1 AND trainer_id=$2', [planId, trainerId]);
      if (!exists.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Treino nao encontrado.' }); }
      await client.query(
        `UPDATE workout_plans SET student_id=$3,title=$4,goal=$5,weekly_frequency=$6,notes=$7,status=$8,starts_on=$9,ends_on=$10,updated_at=NOW()
         WHERE id=$1 AND trainer_id=$2`,
        [planId, trainerId, studentId, title, clean(body.goal, 120) || null,
          asInt(body.weekly_frequency, 3, 1, 14), clean(body.notes, 5000) || null,
          ['draft','active','archived'].includes(body.status) ? body.status : 'active', body.starts_on || null, body.ends_on || null]
      );
      await client.query('DELETE FROM workout_days WHERE plan_id=$1', [planId]);
    } else {
      await client.query(
        `INSERT INTO workout_plans (id,trainer_id,student_id,title,goal,weekly_frequency,notes,status,starts_on,ends_on)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [planId, trainerId, studentId, title, clean(body.goal, 120) || null,
          asInt(body.weekly_frequency, 3, 1, 14), clean(body.notes, 5000) || null,
          ['draft','active','archived'].includes(body.status) ? body.status : 'active', body.starts_on || null, body.ends_on || null]
      );
    }

    let exerciseCount = 0;
    for (const [dayIndex, day] of days.entries()) {
      const dayId = id();
      await client.query('INSERT INTO workout_days (id,plan_id,label,sort_order) VALUES ($1,$2,$3,$4)',
        [dayId, planId, clean(day.label, 90) || `Treino ${String.fromCharCode(65 + dayIndex)}`, dayIndex]);
      const entries = Array.isArray(day.exercises) ? day.exercises.slice(0, 40) : [];
      for (const [exerciseIndex, entry] of entries.entries()) {
        const exerciseId = clean(entry.exercise_id, 80);
        const allowed = await client.query('SELECT id FROM exercises WHERE id=$1 AND (trainer_id IS NULL OR trainer_id=$2)', [exerciseId, trainerId]);
        if (!allowed.rowCount) continue;
        await client.query(
          `INSERT INTO workout_exercises (id,day_id,exercise_id,sets,reps,rest_seconds,load,tempo,notes,sort_order)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [id(), dayId, exerciseId, asInt(entry.sets, 3, 1, 20), clean(entry.reps, 40) || '10-12',
            asInt(entry.rest_seconds, 60, 0, 900), clean(entry.load, 60) || null,
            clean(entry.tempo, 30) || null, clean(entry.notes, 1000) || null, exerciseIndex]
        );
        exerciseCount += 1;
      }
    }
    await client.query('COMMIT');
    const plan = await fetchPlan(trainerId, planId);
    res.status(update ? 200 : 201).json({ plan, exerciseCount });
  } catch (error) {
    await client.query('ROLLBACK');
    handleError(res, error, 'Nao foi possivel salvar a ficha.');
  } finally { client.release(); }
}

app.post('/api/plans', requireAuth, (req, res) => savePlan(req, res, false));
app.put('/api/plans/:id', requireAuth, (req, res) => savePlan(req, res, true));
app.delete('/api/plans/:id', requireAuth, async (req, res) => {
  try {
    const result = await pool.query('DELETE FROM workout_plans WHERE id=$1 AND trainer_id=$2 RETURNING id', [req.params.id, req.session.trainerId]);
    if (!result.rowCount) return res.status(404).json({ error: 'Treino nao encontrado.' });
    res.json({ ok: true });
  } catch (error) { handleError(res, error, 'Nao foi possivel excluir o treino.'); }
});

// Exportacao de planilha CSV e ficha PDF.
app.get('/api/plans/:id/csv', requireAuth, async (req, res) => {
  try {
    const plan = await fetchPlan(req.session.trainerId, req.params.id);
    if (!plan) return res.status(404).json({ error: 'Treino nao encontrado.' });
    const safeName = `${plan.student_name}-${plan.title}`.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9-]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
    const cell = value => {
      let text = String(value ?? '');
      if (/^[=+@-]/.test(text)) text = `'${text}`;
      return `"${text.replace(/"/g, '""')}"`;
    };
    const rows = [
      ['Aluno', plan.student_name], ['Personal', plan.trainer_name], ['Ficha', plan.title],
      ['Objetivo', plan.goal || ''], ['Frequencia semanal', `${plan.weekly_frequency}x`],
      ['Inicio', plan.starts_on || ''], ['Termino', plan.ends_on || ''], [],
      ['Dia de treino', 'Exercicio', 'Series', 'Repeticoes', 'Descanso (segundos)', 'Carga', 'Tempo', 'Observacoes']
    ];
    for (const day of plan.days) {
      if (!day.exercises.length) rows.push([day.label, 'Sem exercicios', '', '', '', '', '', '']);
      for (const exercise of day.exercises) {
        rows.push([day.label, exercise.exercise_name, exercise.sets, exercise.reps,
          exercise.rest_seconds, exercise.load || '', exercise.tempo || '', exercise.notes || '']);
      }
    }
    const csv = '\uFEFF' + rows.map(row => row.map(cell).join(';')).join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="ficha-${safeName || 'treino'}.csv"`);
    res.send(csv);
  } catch (error) { handleError(res, error, 'Nao foi possivel exportar a planilha.'); }
});

app.get('/api/plans/:id/pdf', requireAuth, async (req, res) => {
  try {
    const plan = await fetchPlan(req.session.trainerId, req.params.id);
    if (!plan) return res.status(404).json({ error: 'Treino nao encontrado.' });
    const safeName = `${plan.student_name}-${plan.title}`.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9-]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="ficha-${safeName || 'treino'}.pdf"`);
    const doc = new PDFDocument({ size: 'A4', margins: { top: 48, bottom: 48, left: 48, right: 48 }, info: { Title: `Ficha de treino - ${plan.student_name}`, Author: plan.trainer_name } });
    doc.pipe(res);
    const orange = '#f04418';
    const dark = '#202124';
    const muted = '#666b73';
    const pageBottom = 785;
    const ensureSpace = (height = 60) => { if (doc.y + height > pageBottom) doc.addPage(); };
    doc.roundedRect(48, 42, 499, 74, 12).fill('#17191d');
    doc.fillColor(orange).font('Helvetica-Bold').fontSize(12).text('IRON COACH', 68, 58, { characterSpacing: 1.8 });
    doc.fillColor('#ffffff').fontSize(22).text('Ficha de treinamento', 68, 77);
    doc.fillColor(dark).fontSize(16).font('Helvetica-Bold').text(plan.student_name, 48, 136);
    doc.fillColor(muted).font('Helvetica').fontSize(9).text(`PERSONAL TRAINER  ${plan.trainer_name}`, 48, 160);
    doc.text(`OBJETIVO  ${plan.goal || 'Nao informado'}     FREQUENCIA  ${plan.weekly_frequency}x por semana`, 48, 176, { width: 500 });
    if (plan.starts_on || plan.ends_on) {
      const start = plan.starts_on ? new Date(plan.starts_on).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : '—';
      const end = plan.ends_on ? new Date(plan.ends_on).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : '—';
      doc.text(`PERIODO  ${start} ate ${end}`, 48, 191);
    }
    doc.moveTo(48, 211).lineTo(547, 211).strokeColor('#e5e7eb').stroke();
    doc.y = 228;
    for (const [dayIndex, day] of plan.days.entries()) {
      ensureSpace(86);
      doc.roundedRect(48, doc.y, 499, 28, 7).fill('#fff0eb');
      doc.fillColor(orange).font('Helvetica-Bold').fontSize(11).text(day.label || `Treino ${dayIndex + 1}`, 60, doc.y + 8);
      doc.y += 38;
      if (!day.exercises.length) {
        doc.fillColor(muted).font('Helvetica').fontSize(9).text('Nenhum exercicio adicionado.', 60, doc.y);
        doc.y += 20;
      }
      for (const [exerciseIndex, exercise] of day.exercises.entries()) {
        ensureSpace(74);
        doc.fillColor(dark).font('Helvetica-Bold').fontSize(10).text(`${exerciseIndex + 1}. ${exercise.exercise_name}`, 60, doc.y, { width: 475 });
        doc.moveDown(0.25);
        doc.fillColor(muted).font('Helvetica').fontSize(9).text(
          `${exercise.sets} series  |  ${exercise.reps} repeticoes  |  Descanso: ${exercise.rest_seconds}s${exercise.load ? `  |  Carga: ${exercise.load}` : ''}${exercise.tempo ? `  |  Tempo: ${exercise.tempo}` : ''}`,
          60, doc.y, { width: 470 }
        );
        doc.moveDown(0.25);
        if (exercise.notes) {
          doc.fillColor(dark).fontSize(8).text(`Orientacao: ${exercise.notes}`, 60, doc.y, { width: 465 });
          doc.moveDown(0.3);
        }
        doc.y += 7;
      }
      doc.y += 10;
    }
    if (plan.notes) {
      ensureSpace(70);
      doc.moveTo(48, doc.y).lineTo(547, doc.y).strokeColor('#e5e7eb').stroke();
      doc.y += 12;
      doc.fillColor(dark).font('Helvetica-Bold').fontSize(10).text('Observacoes gerais', 48, doc.y);
      doc.moveDown(0.45);
      doc.fillColor(muted).font('Helvetica').fontSize(9).text(plan.notes, 48, doc.y, { width: 499 });
    }
    doc.end();
  } catch (error) { handleError(res, error, 'Nao foi possivel gerar a ficha em PDF.'); }
});

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(500).json({ error: 'Erro inesperado no servidor.' });
});

initializeDatabase().then(() => {
  const auditCleanupTimer = setInterval(() => {
    cleanupAuditHistory().catch(error => console.error('Falha na limpeza do historico de auditoria:', error.message));
  }, 24 * 60 * 60 * 1000);
  auditCleanupTimer.unref?.();
  app.listen(PORT, () => console.log(`Iron Coach disponivel na porta ${PORT}`));
}).catch(error => {
  console.error('Falha ao iniciar o banco de dados:', error);
  process.exit(1);
});

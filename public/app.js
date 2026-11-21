const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const state = {
  trainer: null,
  currentView: 'dashboard',
  students: [],
  exercisesMeta: null,
  exerciseIndex: new Map(),
  exercisePage: 1,
  exercisePages: 1,
  pickerTimer: null,
  exerciseTimer: null,
  studentTimer: null,
  planTimer: null,
  planDraft: null,
  selectedDay: 0,
  editingStudentId: null,
  adminRefreshTimer: null
};

const viewTitles = {
  dashboard: 'Visão geral', students: 'Alunos', exercises: 'Exercícios',
  workouts: 'Fichas de treino', editor: 'Montar ficha', settings: 'Configurações', admin: 'Monitoramento'
};

const labels = {
  iniciante: 'Iniciante', intermediario: 'Intermediário', avancado: 'Avançado',
  forca: 'Força', alongamento: 'Alongamento', pliometria: 'Pliometria',
  powerlifting: 'Powerlifting', 'levantamento-olimpico': 'Levantamento olímpico',
  strongman: 'Strongman', cardio: 'Cardio',
  barra: 'Barra', halteres: 'Halteres', outros: 'Outros', 'peso-do-corpo': 'Peso do corpo',
  cabo: 'Cabo', maquina: 'Máquina', kettlebell: 'Kettlebell', faixas: 'Faixas elásticas',
  'bola-medicinal': 'Bola medicinal', 'bola-de-exercicio': 'Bola de exercício',
  'rolo-de-espuma': 'Rolo de espuma', 'barra-w': 'Barra W', pull: 'Puxar', push: 'Empurrar', static: 'Estático'
};

function label(value) {
  if (!value) return 'Não informado';
  const key = String(value).toLowerCase();
  return labels[key] || key.replaceAll('-', ' ').replace(/\b\w/g, c => c.toUpperCase());
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

function initials(name) {
  return String(name || 'PT').trim().split(/\s+/).slice(0, 2).map(part => part[0] || '').join('').toUpperCase();
}

function dateLabel(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

function dateTimeLabel(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

function statusLabel(status) {
  return ({ active: 'Ativa', draft: 'Rascunho', archived: 'Arquivada' })[status] || status;
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) }
  });
  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await response.json() : null;
  if (!response.ok) {
    if (response.status === 401 && state.trainer) { state.trainer = null; showAuth('login'); }
    throw new Error(data?.error || `Erro ${response.status}`);
  }
  return data;
}

function toast(message, type = 'success') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  $('#toastRegion').append(el);
  setTimeout(() => el.remove(), 3800);
}

function showDialog(html) {
  $('#dialogContent').innerHTML = html;
  const dialog = $('#appDialog');
  if (!dialog.open) dialog.showModal();
}

function closeDialog() {
  const dialog = $('#appDialog');
  if (dialog.open) dialog.close();
  $('#dialogContent').innerHTML = '';
}

function showAuth(mode, inviteToken = '') {
  const isSetup = mode === 'setup';
  const isInvite = mode === 'invite';
  $('#appShell').classList.add('hidden');
  $('#authScreen').classList.remove('hidden');
  const title = isSetup ? 'Crie sua conta' : isInvite ? 'Ative seu acesso' : 'Bem-vindo de volta';
  const subtitle = isSetup
    ? 'Configure o primeiro acesso do personal trainer.'
    : isInvite
      ? 'Voce recebeu um convite. Crie sua conta pessoal para comecar.'
      : 'Entre na sua area de trabalho para continuar gerenciando seus treinos.';
  $('#authContent').innerHTML = `
    <div class="auth-title">${title}</div>
    <p class="auth-subtitle">${subtitle}</p>
    <div id="authError" class="auth-error hidden"></div>
    <form id="authForm" class="auth-form">
      ${(isSetup || isInvite) ? `<div class="form-field"><label for="authName">NOME DO PERSONAL</label><input id="authName" name="name" autocomplete="name" required minlength="2" placeholder="Seu nome"></div>` : ''}
      ${isSetup ? `<div class="form-field"><label for="setupKey">CHAVE DE CONFIGURACAO</label><input id="setupKey" name="setupKey" autocomplete="off" required placeholder="Chave definida no servidor"></div>` : ''}
      <div class="form-field"><label for="authEmail">E-MAIL</label><input id="authEmail" name="email" type="email" autocomplete="username" required placeholder="voce@email.com"></div>
      <div class="form-field"><label for="authPassword">SENHA</label><input id="authPassword" name="password" type="password" autocomplete="${isSetup || isInvite ? 'new-password' : 'current-password'}" required minlength="${isSetup || isInvite ? 10 : 1}" placeholder="${isSetup || isInvite ? 'Pelo menos 10 caracteres' : 'Sua senha'}"></div>
      <button class="button button-primary" type="submit">${isSetup ? 'Criar conta e acessar' : isInvite ? 'Aceitar convite e criar conta' : 'Entrar na plataforma'} <span>→</span></button>
    </form>
    ${isInvite ? '<p class="auth-subtitle">Este convite e individual, de uso unico e tem prazo de validade.</p>' : ''}`;
  $('#authForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const payload = Object.fromEntries(form.entries());
    if (isInvite) payload.token = inviteToken;
    try {
      const endpoint = isSetup ? '/api/setup' : isInvite ? '/api/register' : '/api/login';
      const result = await api(endpoint, { method: 'POST', body: JSON.stringify(payload) });
      state.trainer = result.trainer;
      if (isInvite) history.replaceState(null, '', window.location.pathname + window.location.search);
      showApp();
    } catch (error) {
      const errorBox = $('#authError');
      errorBox.textContent = error.message;
      errorBox.classList.remove('hidden');
    }
  });
}

function showApp() {
  $('#authScreen').classList.add('hidden');
  $('#appShell').classList.remove('hidden');
  $('#profileName').textContent = state.trainer.name;
  $('#welcomeName').textContent = state.trainer.name.split(' ')[0];
  $('#profileAvatar').textContent = initials(state.trainer.name);
  $('#topAvatar').textContent = initials(state.trainer.name);
  $('#topUserName').textContent = state.trainer.name;
  $('#settingsName').textContent = state.trainer.name;
  $('#settingsEmail').textContent = state.trainer.email;
  $('#settingsRole').textContent = state.trainer.role === 'admin' ? 'Administrador geral' : 'Personal trainer';
  $$('.admin-only').forEach(element => element.classList.toggle('hidden', state.trainer.role !== 'admin'));
  $('#mobileBottomNav').classList.toggle('is-admin', state.trainer.role === 'admin');
  $('#todayLabel').textContent = new Date().toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: 'short' });
  navigate('dashboard', true);
  loadDashboard();
}

function navigate(view, force = false) {
  if (!viewTitles[view]) return;
  if (view === 'admin' && state.trainer?.role !== 'admin') { toast('Acesso restrito ao administrador geral.', 'error'); return; }
  if (state.currentView === 'editor' && view !== 'editor' && !force && state.planDraft) {
    if (!confirm('Sair da edição? As alterações não salvas serão perdidas.')) return;
  }
  state.currentView = view;
  $$('.view-section').forEach(section => section.classList.toggle('hidden', section.id !== `view-${view}`));
  $$('.nav-item[data-view]').forEach(button => button.classList.toggle('active', button.dataset.view === view));
  $('#pageCrumb').textContent = viewTitles[view];
  if (view === 'dashboard') loadDashboard();
  if (view === 'students') loadStudents();
  if (view === 'exercises') loadExercises(1);
  if (view === 'workouts') loadPlans();
  if (view === 'settings') loadSettings();
  if (view === 'admin') loadAdminPanel();
}

async function loadDashboard() {
  try {
    const data = await api('/api/dashboard');
    const stats = [
      { title: 'Alunos cadastrados', value: data.stats.students, sub: `${data.stats.activeStudents} ativos`, icon: '♙' },
      { title: 'Fichas de treino', value: data.stats.plans, sub: `${data.stats.activePlans} em andamento`, icon: '▤' },
      { title: 'Exercícios disponíveis', value: data.stats.exercises, sub: 'Catálogo + personalizados', icon: '✣' },
      { title: 'Alunos ativos', value: data.stats.activeStudents, sub: data.stats.students ? `${Math.round(data.stats.activeStudents / data.stats.students * 100)}% da carteira` : 'Cadastre seu primeiro aluno', icon: '◉' }
    ];
    $('#statsGrid').innerHTML = stats.map(stat => `
      <article class="stat-card"><div class="stat-top"><span>${stat.title}</span><span class="stat-icon">${stat.icon}</span></div>
      <div class="stat-value">${stat.value.toLocaleString('pt-BR')}</div><div class="stat-foot">${stat.sub}</div></article>`).join('');
    $('#recentPlans').innerHTML = data.recentPlans.length ? data.recentPlans.map(plan => `
      <div class="recent-item"><div class="recent-icon">▤</div><div class="recent-copy"><strong>${escapeHtml(plan.title)}</strong><small>${escapeHtml(plan.student_name)} · ${plan.days_count} ${plan.days_count === 1 ? 'dia de treino' : 'dias de treino'} · ${dateLabel(plan.updated_at)}</small></div><span class="status-pill status-${plan.status}">${statusLabel(plan.status)}</span></div>`).join('') : '<div class="empty-inline">Suas fichas aparecerão aqui quando você montar o primeiro treino.</div>';
    $('#recentStudents').innerHTML = data.recentStudents.length ? data.recentStudents.map(student => `
      <div class="student-mini"><div class="avatar">${initials(student.name)}</div><div><strong>${escapeHtml(student.name)}</strong><small>${escapeHtml(student.goal || label(student.level))}</small></div></div>`).join('') : '<div class="empty-inline">Cadastre alunos para acompanhar sua carteira por aqui.</div>';
  } catch (error) { toast(error.message, 'error'); }
}

async function loadStudents(search = '') {
  try {
    const data = await api(`/api/students?search=${encodeURIComponent(search)}`);
    state.students = data.students;
    $('#studentCount').textContent = `${data.students.length} ${data.students.length === 1 ? 'aluno' : 'alunos'}`;
    const body = $('#studentsTableBody');
    const empty = $('#studentsEmpty');
    if (!data.students.length) {
      body.innerHTML = '';
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');
    body.innerHTML = data.students.map(student => `
      <tr>
        <td><div class="student-cell"><div class="avatar">${initials(student.name)}</div><div><strong>${escapeHtml(student.name)}</strong><small>${escapeHtml(student.email || student.phone || 'Sem contato informado')}</small></div></div></td>
        <td>${escapeHtml(student.goal || '—')}</td><td><span class="level-tag">${label(student.level)}</span></td>
        <td>${student.plans_count}</td><td><span class="status-pill ${student.active ? 'status-active' : 'status-archived'}">${student.active ? 'Ativo' : 'Inativo'}</span></td>
        <td><div class="table-actions"><button class="table-icon-button" title="Editar aluno" data-student-edit="${student.id}">✎</button><button class="table-icon-button" title="${student.active ? 'Desativar' : 'Reativar'} aluno" data-student-toggle="${student.id}" data-active="${student.active}">${student.active ? '◌' : '↻'}</button></div></td>
      </tr>`).join('');
  } catch (error) { toast(error.message, 'error'); }
}

function openStudentForm(student = null) {
  state.editingStudentId = student?.id || null;
  const editing = Boolean(student);
  showDialog(`
    <div class="dialog-header"><div><h2>${editing ? 'Editar aluno' : 'Cadastrar aluno'}</h2><p>Preencha os dados para organizar o acompanhamento.</p></div><button class="dialog-close" type="button" data-close-dialog>×</button></div>
    <form id="studentForm" class="dialog-body">
      <div class="dialog-form-grid">
        <div class="form-field span-2"><label for="studentName">NOME COMPLETO *</label><input id="studentName" name="name" required minlength="2" maxlength="140" value="${escapeHtml(student?.name || '')}" placeholder="Nome do aluno"></div>
        <div class="form-field"><label for="studentEmail">E-MAIL</label><input id="studentEmail" name="email" type="email" value="${escapeHtml(student?.email || '')}" placeholder="aluno@email.com"></div>
        <div class="form-field"><label for="studentPhone">TELEFONE / WHATSAPP</label><input id="studentPhone" name="phone" value="${escapeHtml(student?.phone || '')}" placeholder="(00) 00000-0000"></div>
        <div class="form-field"><label for="studentBirth">DATA DE NASCIMENTO</label><input id="studentBirth" name="birth_date" type="date" value="${student?.birth_date ? String(student.birth_date).slice(0,10) : ''}"></div>
        <div class="form-field"><label for="studentLevel">NÍVEL</label><select id="studentLevel" name="level"><option value="iniciante" ${student?.level === 'iniciante' ? 'selected' : ''}>Iniciante</option><option value="intermediario" ${student?.level === 'intermediario' ? 'selected' : ''}>Intermediário</option><option value="avancado" ${student?.level === 'avancado' ? 'selected' : ''}>Avançado</option></select></div>
        <div class="form-field span-2"><label for="studentGoal">OBJETIVO PRINCIPAL</label><input id="studentGoal" name="goal" maxlength="100" value="${escapeHtml(student?.goal || '')}" placeholder="Ex.: hipertrofia, condicionamento, mobilidade"></div>
        <div class="form-field span-2"><label for="studentNotes">OBSERVAÇÕES DO PERSONAL</label><textarea id="studentNotes" name="notes" rows="3" placeholder="Preferências, restrições informadas, observações...">${escapeHtml(student?.notes || '')}</textarea></div>
      </div>
      <div class="dialog-footer">
        ${editing ? `<button class="button button-danger" type="button" id="deleteStudentButton">Excluir aluno</button>` : ''}
        <button class="button button-secondary" type="button" data-close-dialog>Cancelar</button><button class="button button-primary" type="submit">${editing ? 'Salvar alterações' : 'Cadastrar aluno'}</button>
      </div>
    </form>`);
  $('#studentForm').addEventListener('submit', async event => {
    event.preventDefault();
    const payload = Object.fromEntries(new FormData(event.currentTarget).entries());
    try {
      await api(editing ? `/api/students/${student.id}` : '/api/students', { method: editing ? 'PATCH' : 'POST', body: JSON.stringify(payload) });
      closeDialog();
      toast(editing ? 'Cadastro do aluno atualizado.' : 'Aluno cadastrado com sucesso.');
      if (state.currentView === 'students') loadStudents($('#studentSearch')?.value || '');
      if (state.currentView === 'dashboard') loadDashboard();
      state.students = [];
    } catch (error) { toast(error.message, 'error'); }
  });
  if (editing) {
    $('#deleteStudentButton').addEventListener('click', async () => {
      if (!confirm(`Excluir ${student.name}? As fichas relacionadas também serão excluídas.`)) return;
      try {
        await api(`/api/students/${student.id}`, { method: 'DELETE' });
        closeDialog(); toast('Aluno excluído.'); loadStudents();
      } catch (error) { toast(error.message, 'error'); }
    });
  }
}

async function loadExerciseMeta() {
  if (state.exercisesMeta) return state.exercisesMeta;
  state.exercisesMeta = await api('/api/exercises/meta');
  const selectOptions = (items, placeholder) => `<option value="">${placeholder}</option>${items.map(item => `<option value="${escapeHtml(item)}">${escapeHtml(label(item))}</option>`).join('')}`;
  $('#muscleFilter').innerHTML = selectOptions(state.exercisesMeta.muscles, 'Todos os músculos');
  $('#equipmentFilter').innerHTML = selectOptions(state.exercisesMeta.equipment, 'Todos os equipamentos');
  $('#categoryFilter').innerHTML = selectOptions(state.exercisesMeta.categories, 'Todas as categorias');
  return state.exercisesMeta;
}

async function loadExercises(page = 1) {
  state.exercisePage = page;
  try {
    await loadExerciseMeta();
    const query = new URLSearchParams({
      page: String(page), limit: '24', search: $('#exerciseSearch')?.value || '',
      muscle: $('#muscleFilter')?.value || '', equipment: $('#equipmentFilter')?.value || '',
      category: $('#categoryFilter')?.value || ''
    });
    const data = await api(`/api/exercises?${query}`);
    state.exercisePages = data.pages;
    $('#exerciseResultCount').textContent = `${data.total.toLocaleString('pt-BR')} exercício${data.total === 1 ? '' : 's'} encontrado${data.total === 1 ? '' : 's'}`;
    $('#exercisePageLabel').textContent = `Página ${data.page} de ${data.pages}`;
    $('#exercisePrev').disabled = data.page <= 1;
    $('#exerciseNext').disabled = data.page >= data.pages;
    $('#exercisePrev').style.opacity = data.page <= 1 ? '.4' : '1';
    $('#exerciseNext').style.opacity = data.page >= data.pages ? '.4' : '1';
    state.exerciseIndex = new Map(data.exercises.map(exercise => [exercise.id, exercise]));
    $('#exerciseGrid').innerHTML = data.exercises.length ? data.exercises.map(exercise => `
      <article class="exercise-card">
        <div class="exercise-card-top"><span class="exercise-symbol">✣</span><span class="exercise-origin">${exercise.source === 'catalogo' ? 'CATÁLOGO' : 'PERSONALIZADO'}</span></div>
        <h3>${escapeHtml(exercise.name)}</h3>
        <div class="exercise-muscles">${escapeHtml((exercise.primary_muscles || []).map(label).join(', ') || 'Grupo muscular não definido')}</div>
        <div class="exercise-tags"><span>${label(exercise.level)}</span><span>${label(exercise.equipment)}</span><span>${label(exercise.category)}</span></div>
        <div class="exercise-card-actions"><button data-exercise-detail="${exercise.id}">Ver execução e detalhes →</button>${exercise.source === 'personalizado' ? `<button data-exercise-delete="${exercise.id}" title="Excluir exercício">Excluir</button>` : ''}</div>
      </article>`).join('') : '<div class="empty-inline">Nenhum exercício encontrado com esses filtros.</div>';
  } catch (error) { toast(error.message, 'error'); }
}

function openExerciseDetail(exercise) {
  const instructions = exercise.instructions?.length ? `<ol class="instruction-list">${exercise.instructions.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ol>` : '<p class="muted">Nenhuma instrução cadastrada.</p>';
  showDialog(`
    <div class="dialog-header"><div><p class="eyebrow">${exercise.source === 'catalogo' ? 'CATÁLOGO DE EXERCÍCIOS' : 'EXERCÍCIO PERSONALIZADO'}</p><h2>${escapeHtml(exercise.name)}</h2><p>${label(exercise.level)} · ${label(exercise.equipment)} · ${label(exercise.category)}</p></div><button class="dialog-close" type="button" data-close-dialog>×</button></div>
    <div class="dialog-body"><div class="detail-muscle-row">${(exercise.primary_muscles || []).map(m => `<span>Principal: ${escapeHtml(label(m))}</span>`).join('')}${(exercise.secondary_muscles || []).map(m => `<span>Secundário: ${escapeHtml(label(m))}</span>`).join('')}</div><h3 style="font-size:11px;margin:0 0 10px">Instruções de execução</h3>${instructions}</div>`);
}

function openExerciseForm() {
  showDialog(`
    <div class="dialog-header"><div><h2>Cadastrar exercício</h2><p>Crie um movimento próprio para usar nas fichas dos seus alunos.</p></div><button class="dialog-close" type="button" data-close-dialog>×</button></div>
    <form id="exerciseForm" class="dialog-body">
      <div class="dialog-form-grid">
        <div class="form-field span-2"><label>NOME DO EXERCÍCIO *</label><input name="name" required minlength="2" maxlength="180" placeholder="Ex.: Agachamento com halteres"></div>
        <div class="form-field"><label>NÍVEL</label><select name="level"><option value="iniciante">Iniciante</option><option value="intermediario">Intermediário</option><option value="avancado">Avançado</option></select></div>
        <div class="form-field"><label>EQUIPAMENTO</label><input name="equipment" placeholder="Ex.: halteres, máquina"></div>
        <div class="form-field"><label>CATEGORIA</label><select name="category"><option value="forca">Força</option><option value="alongamento">Alongamento</option><option value="pliometria">Pliometria</option><option value="cardio">Cardio</option><option value="powerlifting">Powerlifting</option></select></div>
        <div class="form-field"><label>MECÂNICA</label><select name="mechanic"><option value="composto">Composto</option><option value="isolado">Isolado</option><option value="">Não definida</option></select></div>
        <div class="form-field span-2"><label>MÚSCULOS PRINCIPAIS</label><input name="primary_muscles" placeholder="Ex.: quadriceps, gluteos, abdominais"><span class="hint">Separe os grupos musculares por vírgula.</span></div>
        <div class="form-field span-2"><label>MÚSCULOS SECUNDÁRIOS</label><input name="secondary_muscles" placeholder="Ex.: panturrilhas, lombar"></div>
        <div class="form-field span-2"><label>INSTRUÇÕES DE EXECUÇÃO</label><textarea name="instructions" rows="4" placeholder="Descreva uma etapa por linha..."></textarea></div>
      </div>
      <div class="dialog-footer"><button class="button button-secondary" type="button" data-close-dialog>Cancelar</button><button class="button button-primary" type="submit">Salvar exercício</button></div>
    </form>`);
  $('#exerciseForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const payload = Object.fromEntries(form.entries());
    payload.primary_muscles = payload.primary_muscles.split(',').map(v => v.trim()).filter(Boolean);
    payload.secondary_muscles = payload.secondary_muscles.split(',').map(v => v.trim()).filter(Boolean);
    payload.instructions = payload.instructions.split('\n').map(v => v.trim()).filter(Boolean);
    try {
      await api('/api/exercises', { method: 'POST', body: JSON.stringify(payload) });
      closeDialog(); state.exercisesMeta = null; toast('Exercício salvo na sua biblioteca.'); loadExercises(1);
    } catch (error) { toast(error.message, 'error'); }
  });
}

async function loadPlans(search = '') {
  try {
    const data = await api(`/api/plans?search=${encodeURIComponent(search)}`);
    $('#planCount').textContent = `${data.plans.length} ${data.plans.length === 1 ? 'ficha' : 'fichas'}`;
    $('#plansList').innerHTML = data.plans.length ? data.plans.map(plan => `
      <article class="plan-card">
        <div class="plan-card-top"><div><h3>${escapeHtml(plan.title)}</h3><div class="plan-card-sub">Aluno: ${escapeHtml(plan.student_name)}</div></div><span class="status-pill status-${plan.status}">${statusLabel(plan.status)}</span></div>
        <div class="plan-card-stats"><div><strong>${plan.days_count}</strong><span>Dias de treino</span></div><div><strong>${plan.exercises_count}</strong><span>Exercícios</span></div><div><strong>${plan.weekly_frequency}x</strong><span>Por semana</span></div><div><strong>${dateLabel(plan.updated_at)}</strong><span>Atualizada</span></div></div>
        <div class="plan-card-actions"><button class="button button-primary button-small" data-plan-edit="${plan.id}">Editar ficha</button><button class="button button-secondary button-small" data-plan-pdf="${plan.id}">↓ PDF</button><button class="button button-secondary button-small" data-plan-csv="${plan.id}">↓ CSV</button><button class="button button-secondary button-small" data-plan-duplicate="${plan.id}">Duplicar</button><button class="button button-danger button-small" data-plan-delete="${plan.id}">Excluir</button></div>
      </article>`).join('') : '<div class="panel empty-state" style="grid-column:1/-1"><span>▤</span><h3>Nenhuma ficha encontrada</h3><p>Selecione um aluno, adicione exercícios e monte a primeira ficha de treino.</p><button class="button button-primary" id="emptyNewWorkout">Montar primeiro treino</button></div>';
  } catch (error) { toast(error.message, 'error'); }
}

async function openPlanEditor(planId = null) {
  try {
    if (!state.students.length) {
      const data = await api('/api/students');
      state.students = data.students;
    }
    if (!state.students.length) {
      toast('Cadastre um aluno antes de montar uma ficha.', 'error');
      navigate('students', true);
      openStudentForm();
      return;
    }
    if (planId) {
      const data = await api(`/api/plans/${planId}`);
      const plan = data.plan;
      state.planDraft = {
        id: plan.id, student_id: plan.student_id, title: plan.title, goal: plan.goal || '',
        weekly_frequency: plan.weekly_frequency, notes: plan.notes || '', status: plan.status,
        starts_on: plan.starts_on ? String(plan.starts_on).slice(0,10) : '',
        ends_on: plan.ends_on ? String(plan.ends_on).slice(0,10) : '',
        days: plan.days.map(day => ({ label: day.label, exercises: day.exercises.map(ex => ({
          exercise_id: ex.exercise_id, exercise_name: ex.exercise_name,
          primary_muscles: ex.primary_muscles || [], sets: ex.sets, reps: ex.reps,
          rest_seconds: ex.rest_seconds, load: ex.load || '', tempo: ex.tempo || '', notes: ex.notes || ''
        })) }))
      };
    } else {
      state.planDraft = {
        id: null, student_id: '', title: 'Nova ficha de treino', goal: '', weekly_frequency: 3,
        notes: '', status: 'active', starts_on: '', ends_on: '',
        days: [{ label: 'Treino A', exercises: [] }, { label: 'Treino B', exercises: [] }, { label: 'Treino C', exercises: [] }]
      };
    }
    state.selectedDay = 0;
    state.currentView = 'editor';
    $$('.view-section').forEach(section => section.classList.toggle('hidden', section.id !== 'view-editor'));
    $$('.nav-item[data-view]').forEach(button => button.classList.remove('active'));
    $('#pageCrumb').textContent = planId ? 'Editar ficha' : 'Nova ficha';
    renderEditor();
  } catch (error) { toast(error.message, 'error'); }
}

function renderEditor() {
  const draft = state.planDraft;
  if (!draft) return;
  const currentDay = draft.days[state.selectedDay] || { label: '', exercises: [] };
  $('#editorMount').innerHTML = `
    <div class="editor-topline"><button class="editor-back" id="editorBack">← Voltar para fichas</button><div class="editor-actions">${draft.id ? `<button class="button button-secondary button-small" id="editorPdf">↓ Baixar PDF</button><button class="button button-secondary button-small" id="editorCsv">↓ Planilha CSV</button>` : ''}<button class="button button-secondary button-small" id="editorSaveDraft">Salvar rascunho</button><button class="button button-primary button-small" id="editorSave">✓ Salvar ficha</button></div></div>
    <div class="editor-heading"><p class="eyebrow">CONSTRUTOR DE TREINO</p><h1>${draft.id ? 'Editar ficha de treino' : 'Montar nova ficha'}</h1><p class="muted">Defina as informações gerais e organize os exercícios por dia de treinamento.</p></div>
    <div class="editor-grid">
      <article class="panel editor-form">
        <h2>Informações da ficha</h2>
        <div class="form-field"><label for="editorStudent">ALUNO *</label><select id="editorStudent"><option value="">Selecione um aluno</option>${state.students.map(student => `<option value="${student.id}" ${student.id === draft.student_id ? 'selected' : ''}>${escapeHtml(student.name)}${student.active ? '' : ' (inativo)'}</option>`).join('')}</select></div>
        <div class="form-field"><label for="editorTitle">NOME DA FICHA *</label><input id="editorTitle" value="${escapeHtml(draft.title)}" maxlength="160" placeholder="Ex.: Hipertrofia - Bloco 1"></div>
        <div class="form-field"><label for="editorGoal">OBJETIVO</label><input id="editorGoal" value="${escapeHtml(draft.goal)}" maxlength="120" placeholder="Ex.: Hipertrofia e força"></div>
        <div class="form-grid">
          <div class="form-field"><label for="editorFrequency">FREQUÊNCIA / SEMANA</label><input id="editorFrequency" type="number" min="1" max="14" value="${draft.weekly_frequency}"></div>
          <div class="form-field"><label for="editorStatus">STATUS</label><select id="editorStatus"><option value="active" ${draft.status === 'active' ? 'selected' : ''}>Ativa</option><option value="draft" ${draft.status === 'draft' ? 'selected' : ''}>Rascunho</option><option value="archived" ${draft.status === 'archived' ? 'selected' : ''}>Arquivada</option></select></div>
          <div class="form-field"><label for="editorStart">INÍCIO</label><input id="editorStart" type="date" value="${draft.starts_on}"></div>
          <div class="form-field"><label for="editorEnd">TÉRMINO</label><input id="editorEnd" type="date" value="${draft.ends_on}"></div>
        </div>
        <div class="form-field editor-note"><label for="editorNotes">OBSERVAÇÕES GERAIS</label><textarea id="editorNotes" rows="4" placeholder="Orientações gerais para o aluno...">${escapeHtml(draft.notes)}</textarea></div>
        <p class="hint" style="font-size:9px;color:#737982;line-height:1.6">Os dados da ficha ficam vinculados ao aluno selecionado. Você pode editar e exportar a ficha em PDF sempre que precisar.</p>
      </article>
      <article class="panel editor-workout-panel">
        <div class="panel-heading"><div><h2>Divisão de treinamento</h2><p>Adicione dias e escolha os exercícios de cada sessão.</p></div><span class="level-tag">${draft.days.length} ${draft.days.length === 1 ? 'dia' : 'dias'}</span></div>
        <div class="day-tabs">${draft.days.map((day, index) => `<button class="day-tab ${index === state.selectedDay ? 'active' : ''}" data-day-index="${index}">${escapeHtml(day.label || `Treino ${index + 1}`)}</button>`).join('')}<button class="add-day" id="addDayButton">＋ Dia</button></div>
        <div class="day-name-row"><input id="currentDayLabel" maxlength="90" value="${escapeHtml(currentDay.label)}" aria-label="Nome do dia de treino"><span>${currentDay.exercises.length} exercícios adicionados</span></div>
        <div class="workout-exercise-list">
          ${currentDay.exercises.length ? currentDay.exercises.map((exercise, index) => `
            <div class="workout-exercise-row" data-ex-row="${index}">
              <div class="workout-exercise-head"><span class="exercise-order">${String(index + 1).padStart(2,'0')}</span><div><strong>${escapeHtml(exercise.exercise_name)}</strong><small>${escapeHtml((exercise.primary_muscles || []).map(label).join(', ') || 'Grupo muscular não definido')}</small></div><button class="remove-exercise" data-remove-exercise="${index}" title="Remover exercício">×</button></div>
              <div class="exercise-config-grid">
                <label>Séries<input type="number" min="1" max="20" data-ex-index="${index}" data-ex-field="sets" value="${exercise.sets}"></label>
                <label>Repetições<input data-ex-index="${index}" data-ex-field="reps" value="${escapeHtml(exercise.reps)}" placeholder="10-12"></label>
                <label>Descanso (s)<input type="number" min="0" max="900" data-ex-index="${index}" data-ex-field="rest_seconds" value="${exercise.rest_seconds}"></label>
                <label>Carga<input data-ex-index="${index}" data-ex-field="load" value="${escapeHtml(exercise.load)}" placeholder="Livre"></label>
                <label>Tempo<input data-ex-index="${index}" data-ex-field="tempo" value="${escapeHtml(exercise.tempo)}" placeholder="2-0-2"></label>
                <label class="wide-field">Orientação / observação<input data-ex-index="${index}" data-ex-field="notes" value="${escapeHtml(exercise.notes)}" placeholder="Ex.: controlar a descida"></label>
              </div>
            </div>`).join('') : `<div class="empty-day"><strong>Este dia ainda não tem exercícios</strong><p>Busque na biblioteca e adicione os movimentos que farão parte desta sessão.</p><button class="button button-secondary button-small" id="emptyAddExercise">＋ Adicionar primeiro exercício</button></div>`}
        </div>
        ${currentDay.exercises.length ? '<button class="add-exercise-button" id="addExerciseButton">＋ Adicionar exercício à sessão</button>' : ''}
      </article>
    </div>
    <div class="editor-savebar"><button class="button button-secondary" id="editorCancel">Cancelar</button><button class="button button-primary" id="editorBottomSave">Salvar ficha e continuar</button></div>`;
}

function syncEditorForm() {
  const draft = state.planDraft;
  if (!draft) return;
  const get = id => $(id)?.value;
  if ($('#editorStudent')) draft.student_id = get('#editorStudent');
  if ($('#editorTitle')) draft.title = get('#editorTitle');
  if ($('#editorGoal')) draft.goal = get('#editorGoal');
  if ($('#editorFrequency')) draft.weekly_frequency = Number(get('#editorFrequency')) || 3;
  if ($('#editorStatus')) draft.status = get('#editorStatus');
  if ($('#editorStart')) draft.starts_on = get('#editorStart');
  if ($('#editorEnd')) draft.ends_on = get('#editorEnd');
  if ($('#editorNotes')) draft.notes = get('#editorNotes');
  if (draft.days[state.selectedDay] && $('#currentDayLabel')) draft.days[state.selectedDay].label = get('#currentDayLabel');
  $$('[data-ex-index]').forEach(input => {
    const index = Number(input.dataset.exIndex);
    const field = input.dataset.exField;
    if (draft.days[state.selectedDay]?.exercises[index]) {
      const value = input.type === 'number' ? Number(input.value) : input.value;
      draft.days[state.selectedDay].exercises[index][field] = value;
    }
  });
}

async function saveCurrentPlan(statusOverride = null) {
  syncEditorForm();
  const draft = state.planDraft;
  if (!draft.student_id) return toast('Selecione o aluno da ficha.', 'error');
  if (!draft.title || draft.title.trim().length < 2) return toast('Informe um nome para a ficha.', 'error');
  if (statusOverride) draft.status = statusOverride;
  const payload = { ...draft };
  try {
    const data = await api(draft.id ? `/api/plans/${draft.id}` : '/api/plans', {
      method: draft.id ? 'PUT' : 'POST', body: JSON.stringify(payload)
    });
    state.planDraft.id = data.plan.id;
    toast(`Ficha salva com ${data.exerciseCount ?? data.plan.days.reduce((sum, day) => sum + day.exercises.length, 0)} exercício(s).`);
    renderEditor();
  } catch (error) { toast(error.message, 'error'); }
}

function openPicker() {
  syncEditorForm();
  showDialog(`
    <div class="dialog-header"><div><h2>Adicionar exercício</h2><p>Escolha um exercício do catálogo ou da sua biblioteca personalizada.</p></div><button class="dialog-close" type="button" data-close-dialog>×</button></div>
    <label class="search-field exercise-picker-search"><span>⌕</span><input id="pickerSearch" type="search" placeholder="Digite o nome ou músculo..." autofocus></label>
    <div id="pickerResults" class="picker-results"><div class="empty-inline">Carregando exercícios...</div></div>`);
  searchPicker();
  $('#pickerSearch').addEventListener('input', () => {
    clearTimeout(state.pickerTimer);
    state.pickerTimer = setTimeout(searchPicker, 220);
  });
}

async function searchPicker() {
  const query = $('#pickerSearch')?.value || '';
  try {
    const data = await api(`/api/exercises?search=${encodeURIComponent(query)}&limit=18&page=1`);
    if (!$('#pickerResults')) return;
    $('#pickerResults').innerHTML = data.exercises.length ? data.exercises.map(exercise => `
      <button class="picker-item" data-picker-add="${exercise.id}">
        <span class="exercise-symbol">✣</span><span><strong>${escapeHtml(exercise.name)}</strong><small>${escapeHtml((exercise.primary_muscles || []).map(label).join(', ') || 'Grupo não definido')} · ${label(exercise.equipment)}</small></span><span class="picker-add">＋</span>
      </button>`).join('') : '<div class="empty-inline">Nenhum exercício corresponde à busca.</div>';
  } catch (error) { toast(error.message, 'error'); }
}

function addExerciseToDraft(exerciseId) {
  const button = $(`[data-picker-add="${CSS.escape(exerciseId)}"]`);
  if (!button) return;
  const exerciseName = $('strong', button)?.textContent || 'Exercício';
  const subtitle = $('small', button)?.textContent || '';
  const muscleText = subtitle.split(' · ')[0];
  state.planDraft.days[state.selectedDay].exercises.push({
    exercise_id: exerciseId, exercise_name: exerciseName,
    primary_muscles: muscleText === 'Grupo não definido' ? [] : muscleText.split(', '),
    sets: 3, reps: '10-12', rest_seconds: 60, load: '', tempo: '', notes: ''
  });
  closeDialog();
  renderEditor();
}

async function duplicatePlan(planId) {
  try {
    const data = await api(`/api/plans/${planId}`);
    const plan = data.plan;
    state.planDraft = {
      id: null, student_id: plan.student_id, title: `${plan.title} (cópia)`, goal: plan.goal || '',
      weekly_frequency: plan.weekly_frequency, notes: plan.notes || '', status: 'draft',
      starts_on: '', ends_on: '', days: plan.days.map(day => ({ label: day.label, exercises: day.exercises.map(ex => ({
        exercise_id: ex.exercise_id, exercise_name: ex.exercise_name, primary_muscles: ex.primary_muscles,
        sets: ex.sets, reps: ex.reps, rest_seconds: ex.rest_seconds, load: ex.load || '', tempo: ex.tempo || '', notes: ex.notes || ''
      })) }))
    };
    state.selectedDay = 0;
    state.currentView = 'editor';
    $$('.view-section').forEach(section => section.classList.toggle('hidden', section.id !== 'view-editor'));
    $$('.nav-item[data-view]').forEach(button => button.classList.remove('active'));
    $('#pageCrumb').textContent = 'Duplicar ficha';
    renderEditor();
  } catch (error) { toast(error.message, 'error'); }
}

async function downloadFile(planId, format = 'pdf') {
  try {
    const response = await fetch(`/api/plans/${planId}/${format}`, { credentials: 'same-origin' });
    if (!response.ok) {
      let message = format === 'pdf' ? 'Não foi possível gerar o PDF.' : 'Não foi possível exportar a planilha.';
      try { message = (await response.json()).error || message; } catch (_) { /* resposta nao JSON */ }
      throw new Error(message);
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `ficha-treino-${planId.slice(0,8)}.${format}`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1200);
    toast(format === 'pdf' ? 'PDF da ficha gerado.' : 'Planilha CSV exportada.');
  } catch (error) { toast(error.message, 'error'); }
}

function adminStatusPill(status) {
  const normalized = String(status || '').toLowerCase();
  const active = normalized === 'ativa' || normalized === 'ativo';
  const failed = normalized === 'revogada' || normalized === 'expirada' || normalized === 'encerrada' || normalized === 'inativa' || normalized === 'inativo';
  return `<span class="status-pill ${active ? 'status-active' : failed ? 'status-archived' : 'status-draft'}">${escapeHtml(status || '—')}</span>`;
}

function userAgentLabel(value) {
  const ua = String(value || 'Dispositivo não identificado');
  if (/Edg\//i.test(ua)) return 'Microsoft Edge';
  if (/OPR\//i.test(ua)) return 'Opera';
  if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) return 'Google Chrome';
  if (/Firefox\//i.test(ua)) return 'Mozilla Firefox';
  if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) return 'Safari';
  return ua.slice(0, 88);
}

async function loadAdminPanel() {
  if (state.trainer?.role !== 'admin') return;
  const refresh = $('#refreshAdminButton');
  if (refresh) { refresh.disabled = true; refresh.textContent = 'Atualizando...'; }
  try {
    const [overview, accounts, sessions, activity] = await Promise.all([
      api('/api/admin/overview'),
      api('/api/admin/trainers'),
      api('/api/admin/sessions'),
      api('/api/admin/activity?limit=200')
    ]);

    const stats = [
      { title: 'Personais cadastrados', value: overview.stats.trainers, sub: `${overview.stats.activeTrainers} contas ativas`, icon: '♙' },
      { title: 'Sessões ativas', value: overview.stats.activeSessions, sub: 'Atividade nos últimos 15 minutos', icon: '◉' },
      { title: 'Logins hoje', value: overview.stats.loginsToday, sub: `${overview.stats.failedLogins24h} tentativas recusadas em 24h`, icon: '↗' },
      { title: 'Alunos cadastrados', value: overview.stats.students, sub: `${overview.stats.plans} fichas de treino`, icon: '▤' }
    ];
    $('#adminStats').innerHTML = stats.map(stat => `
      <article class="stat-card"><div class="stat-top"><span>${escapeHtml(stat.title)}</span><span class="stat-icon">${stat.icon}</span></div>
      <div class="stat-value">${Number(stat.value || 0).toLocaleString('pt-BR')}</div><div class="stat-foot">${escapeHtml(stat.sub)}</div></article>`).join('');

    $('#adminAccountsCount').textContent = `${accounts.trainers.length} contas`;
    $('#adminAccountsBody').innerHTML = accounts.trainers.length ? accounts.trainers.map(account => `
      <tr>
        <td><div class="admin-user-cell"><div class="avatar">${escapeHtml(initials(account.name))}</div><div><strong>${escapeHtml(account.name)}</strong><small>${escapeHtml(account.email)}</small></div></div></td>
        <td>${account.role === 'admin' ? '<span class="admin-role">Administrador</span>' : 'Personal'}</td>
        <td>${dateLabel(account.created_at)}</td><td>${dateTimeLabel(account.last_login)}</td>
        <td>${Number(account.students_count || 0)}</td><td>${Number(account.active_sessions || 0)}</td>
        <td>${adminStatusPill(account.is_active ? 'Ativa' : 'Inativa')}</td>
      </tr>`).join('') : '<tr><td colspan="7">Nenhuma conta cadastrada.</td></tr>';

    $('#adminSessionsCount').textContent = `${sessions.sessions.length} registros`;
    $('#adminSessionsBody').innerHTML = sessions.sessions.length ? sessions.sessions.map(item => `
      <tr>
        <td><div class="admin-user-cell compact"><div><strong>${escapeHtml(item.trainer_name)}</strong><small>${escapeHtml(item.email)}</small></div></div></td>
        <td>${adminStatusPill(item.status)}</td><td>${dateTimeLabel(item.last_seen_at)}</td>
        <td>${escapeHtml(item.ip_address || '—')}</td>
        <td><span title="${escapeHtml(item.user_agent || '')}">${escapeHtml(userAgentLabel(item.user_agent))}</span></td>
        <td>${item.is_current ? '<span class="admin-current-session">Este acesso</span>' : ['ativa','inativa'].includes(item.status) ? `<button class="button button-danger button-small" data-revoke-session="${escapeHtml(item.id)}">Encerrar</button>` : '—'}</td>
      </tr>`).join('') : '<tr><td colspan="6">Nenhuma sessão registrada ainda.</td></tr>';

    $('#adminActivityCount').textContent = `${activity.events.length} eventos`;
    $('#adminActivityBody').innerHTML = activity.events.length ? activity.events.map(item => {
      const kind = item.event_type === 'login_success' ? 'Acesso' : item.event_type === 'login_failed' ? 'Tentativa recusada' : item.event_type === 'logout' ? 'Saída' : item.event_type === 'account_created' ? 'Conta criada' : item.event_type === 'session_revoked' ? 'Sessão encerrada' : 'Alteração';
      const reason = item.details?.reason === 'account_disabled' ? 'Conta desativada' : item.details?.reason === 'invalid_credentials' ? 'Credenciais inválidas' : (item.route || '—');
      return `<tr>
        <td><div class="admin-user-cell compact"><div><strong>${escapeHtml(item.actor_name || item.actor_email || 'Desconhecido')}</strong><small>${escapeHtml(item.actor_email || '')}</small></div></div></td>
        <td><strong>${escapeHtml(item.action || kind)}</strong><small class="admin-subline">${escapeHtml(kind)}</small></td>
        <td>${item.success ? '<span class="status-pill status-active">Sucesso</span>' : '<span class="status-pill status-failed">Recusado</span>'}</td>
        <td>${dateTimeLabel(item.created_at)}</td><td>${escapeHtml(item.ip_address || '—')}</td><td><span title="${escapeHtml(item.user_agent || '')}">${escapeHtml(reason)}</span></td>
      </tr>`;
    }).join('') : '<tr><td colspan="6">As atividades aparecerão aqui conforme os usuários utilizarem o sistema.</td></tr>';
  } catch (error) { toast(error.message, 'error'); }
  finally {
    if (refresh) { refresh.disabled = false; refresh.textContent = '↻ Atualizar dados'; }
  }
}

async function revokeAdminSession(sessionId) {
  if (!confirm('Encerrar esta sessão? O usuário precisará entrar novamente nesse dispositivo.')) return;
  try {
    await api(`/api/admin/sessions/${encodeURIComponent(sessionId)}/revoke`, { method: 'POST', body: JSON.stringify({}) });
    toast('Sessão marcada para encerramento.');
    await loadAdminPanel();
  } catch (error) { toast(error.message, 'error'); }
}

async function createTrainerInvite() {
  const button = $('#createTrainerInvite');
  const resultBox = $('#trainerInviteResult');
  if (!button || !resultBox) return;
  button.disabled = true;
  button.textContent = 'Gerando convite...';
  try {
    const data = await api('/api/invites', { method: 'POST', body: JSON.stringify({}) });
    const inviteUrl = `${window.location.origin}/#convite=${encodeURIComponent(data.token)}`;
    const expiration = new Date(data.expiresAt).toLocaleString('pt-BR');
    resultBox.innerHTML = `
      <p class="invite-help">Copie e envie este link ao seu amigo. Ele so pode ser usado uma vez e expira em ${escapeHtml(expiration)}.</p>
      <input class="invite-url" id="trainerInviteUrl" readonly aria-label="Link de convite" value="${escapeHtml(inviteUrl)}">
      <button type="button" class="button button-secondary button-small" id="copyTrainerInvite">Copiar link</button>`;
    resultBox.classList.remove('hidden');
    $('#copyTrainerInvite').addEventListener('click', async () => {
      const input = $('#trainerInviteUrl');
      try {
        await navigator.clipboard.writeText(input.value);
        toast('Link de convite copiado. Envie-o ao seu amigo.');
      } catch (_) { input.focus(); input.select(); toast('Selecione e copie o link manualmente.', 'error'); }
    });
  } catch (error) { toast(error.message, 'error'); }
  finally { button.disabled = false; button.textContent = 'Gerar novo convite ↗'; }
}

async function loadSettings() {
  try {
    const data = await api('/api/exercises?limit=1&page=1');
    $('#customExerciseCount').textContent = Math.max(0, data.total - 873).toLocaleString('pt-BR');
  } catch (error) { toast(error.message, 'error'); }
}

// Navegação e ações globais
$$('.nav-item[data-view]').forEach(button => button.addEventListener('click', () => navigate(button.dataset.view)));
async function signOut() {
  if (!confirm('Deseja sair da sua conta?')) return;
  try { await api('/api/logout', { method: 'POST' }); } catch (_) { /* mesmo assim volta para o login */ }
  state.trainer = null;
  state.planDraft = null;
  const status = await api('/api/setup-status').catch(() => ({ configured: true }));
  showAuth(status.configured ? 'login' : 'setup');
}
$('#logoutButton').addEventListener('click', signOut);
$('#settingsLogoutButton').addEventListener('click', signOut);
$('#createTrainerInvite').addEventListener('click', createTrainerInvite);
$('#refreshAdminButton').addEventListener('click', loadAdminPanel);
$('#adminSessionsBody').addEventListener('click', event => {
  const button = event.target.closest('[data-revoke-session]');
  if (button) revokeAdminSession(button.dataset.revokeSession);
});
$('#quickAddButton').addEventListener('click', () => openStudentForm());
$('#newStudentButton').addEventListener('click', () => openStudentForm());
$('#emptyNewStudent').addEventListener('click', () => openStudentForm());
$('#dashboardNewWorkout').addEventListener('click', () => openPlanEditor());
$('#newWorkoutButton').addEventListener('click', () => openPlanEditor());
$('#shortcutStudent').addEventListener('click', () => openStudentForm());
$('#shortcutWorkout').addEventListener('click', () => openPlanEditor());
$('#shortcutExercise').addEventListener('click', openExerciseForm);
$('#newExerciseButton').addEventListener('click', openExerciseForm);
$('#exercisePrev').addEventListener('click', () => loadExercises(Math.max(1, state.exercisePage - 1)));
$('#exerciseNext').addEventListener('click', () => loadExercises(Math.min(state.exercisePages, state.exercisePage + 1)));

$('#studentSearch').addEventListener('input', () => {
  clearTimeout(state.studentTimer);
  state.studentTimer = setTimeout(() => loadStudents($('#studentSearch').value), 240);
});
$('#planSearch').addEventListener('input', () => {
  clearTimeout(state.planTimer);
  state.planTimer = setTimeout(() => loadPlans($('#planSearch').value), 240);
});
$('#exerciseSearch').addEventListener('input', () => {
  clearTimeout(state.exerciseTimer);
  state.exerciseTimer = setTimeout(() => loadExercises(1), 240);
});
['muscleFilter','equipmentFilter','categoryFilter'].forEach(id => $(`#${id}`).addEventListener('change', () => loadExercises(1)));

document.addEventListener('click', async event => {
  const close = event.target.closest('[data-close-dialog]');
  if (close) return closeDialog();
  const go = event.target.closest('[data-go]');
  if (go) return navigate(go.dataset.go);
  if (event.target.closest('#emptyNewWorkout')) return openPlanEditor();
  const studentEdit = event.target.closest('[data-student-edit]');
  if (studentEdit) {
    const student = state.students.find(item => item.id === studentEdit.dataset.studentEdit);
    if (student) openStudentForm(student);
    return;
  }
  const studentToggle = event.target.closest('[data-student-toggle]');
  if (studentToggle) {
    const student = state.students.find(item => item.id === studentToggle.dataset.studentToggle);
    if (!student) return;
    try {
      await api(`/api/students/${student.id}`, { method: 'PATCH', body: JSON.stringify({ active: !student.active }) });
      toast(student.active ? 'Aluno desativado.' : 'Aluno reativado.'); loadStudents($('#studentSearch').value);
    } catch (error) { toast(error.message, 'error'); }
    return;
  }
  const exerciseDetail = event.target.closest('[data-exercise-detail]');
  if (exerciseDetail) {
    const exercise = state.exerciseIndex.get(exerciseDetail.dataset.exerciseDetail);
    if (exercise) openExerciseDetail(exercise);
    else toast('Atualize a biblioteca e tente novamente.', 'error');
    return;
  }
  const exerciseDelete = event.target.closest('[data-exercise-delete]');
  if (exerciseDelete) {
    if (!confirm('Excluir este exercício personalizado? Se ele estiver em uma ficha, a exclusão será impedida.')) return;
    try {
      await api(`/api/exercises/${exerciseDelete.dataset.exerciseDelete}`, { method: 'DELETE' });
      toast('Exercício excluído.'); state.exercisesMeta = null; loadExercises(state.exercisePage);
    } catch (error) { toast(error.message, 'error'); }
    return;
  }
  const editPlan = event.target.closest('[data-plan-edit]');
  if (editPlan) return openPlanEditor(editPlan.dataset.planEdit);
  const pdfPlan = event.target.closest('[data-plan-pdf]');
  if (pdfPlan) return downloadFile(pdfPlan.dataset.planPdf, 'pdf');
  const csvPlan = event.target.closest('[data-plan-csv]');
  if (csvPlan) return downloadFile(csvPlan.dataset.planCsv, 'csv');
  const duplicate = event.target.closest('[data-plan-duplicate]');
  if (duplicate) return duplicatePlan(duplicate.dataset.planDuplicate);
  const deletePlan = event.target.closest('[data-plan-delete]');
  if (deletePlan) {
    if (!confirm('Excluir esta ficha e todos os exercícios organizados nela?')) return;
    try { await api(`/api/plans/${deletePlan.dataset.planDelete}`, { method: 'DELETE' }); toast('Ficha excluída.'); loadPlans($('#planSearch').value); }
    catch (error) { toast(error.message, 'error'); }
    return;
  }
  const pickerAdd = event.target.closest('[data-picker-add]');
  if (pickerAdd) return addExerciseToDraft(pickerAdd.dataset.pickerAdd);
  const dayTab = event.target.closest('[data-day-index]');
  if (dayTab && state.currentView === 'editor') {
    syncEditorForm(); state.selectedDay = Number(dayTab.dataset.dayIndex); renderEditor(); return;
  }
  const removeExercise = event.target.closest('[data-remove-exercise]');
  if (removeExercise) {
    syncEditorForm(); state.planDraft.days[state.selectedDay].exercises.splice(Number(removeExercise.dataset.removeExercise), 1); renderEditor(); return;
  }
});

// Eventos do construtor de fichas
$('#editorMount').addEventListener('click', event => {
  const target = event.target;
  if (target.closest('#editorBack') || target.closest('#editorCancel')) { syncEditorForm(); return navigate('workouts'); }
  if (target.closest('#editorSave') || target.closest('#editorBottomSave')) return saveCurrentPlan();
  if (target.closest('#editorSaveDraft')) return saveCurrentPlan('draft');
  if (target.closest('#editorPdf')) return state.planDraft?.id ? downloadFile(state.planDraft.id, 'pdf') : toast('Salve a ficha antes de exportar.', 'error');
  if (target.closest('#editorCsv')) return state.planDraft?.id ? downloadFile(state.planDraft.id, 'csv') : toast('Salve a ficha antes de exportar.', 'error');
  if (target.closest('#addExerciseButton') || target.closest('#emptyAddExercise')) return openPicker();
  if (target.closest('#addDayButton')) {
    syncEditorForm();
    if (state.planDraft.days.length >= 14) return toast('O limite é de 14 dias por ficha.', 'error');
    const next = state.planDraft.days.length;
    state.planDraft.days.push({ label: `Treino ${String.fromCharCode(65 + next)}`, exercises: [] });
    state.selectedDay = next; renderEditor();
  }
});

$('#appDialog').addEventListener('click', event => {
  if (event.target === $('#appDialog')) closeDialog();
});

// Inicialização
(async function bootstrap() {
  try {
    const status = await api('/api/setup-status');
    if (!status.configured) return showAuth('setup');

    const inviteToken = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('convite');
    if (inviteToken) {
      try {
        await api(`/api/invites/validate?token=${encodeURIComponent(inviteToken)}`);
        return showAuth('invite', inviteToken);
      } catch (error) {
        showAuth('login');
        const errorBox = $('#authError');
        errorBox.textContent = error.message || 'Convite invalido ou expirado. Peça outro convite.';
        errorBox.classList.remove('hidden');
        return;
      }
    }

    try {
      const data = await api('/api/me');
      state.trainer = data.trainer;
      showApp();
    } catch (_) { showAuth('login'); }
  } catch (error) {
    showAuth('login');
    const errorBox = document.createElement('div');
    errorBox.className = 'auth-error';
    errorBox.textContent = 'Não foi possível conectar ao servidor. Confira a configuração do banco de dados.';
    $('#authContent').prepend(errorBox);
  }
})();

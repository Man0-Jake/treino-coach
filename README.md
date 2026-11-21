# Iron Coach — Gestão de treinos para personal trainers

Aplicação web para organizar alunos, manter uma biblioteca de exercícios e montar fichas de treino personalizadas para exportar em PDF.

## O que já está incluído

- Painel com indicadores de alunos, fichas e exercícios.
- Cadastro, edição, ativação e exclusão de alunos.
- Biblioteca com os **873 exercícios** do arquivo `exercises-ptbr-full-translation.json` enviado para o projeto.
- Busca e filtros por músculo, equipamento e categoria.
- Cadastro de exercícios personalizados pelo personal.
- Construtor de fichas com vários dias/sessões e exercícios em cada dia.
- Configuração de séries, repetições, descanso, carga, tempo e observações por exercício.
- Edição, duplicação, arquivamento e exclusão de fichas.
- Exportação da ficha em PDF para compartilhar com o aluno e CSV para abrir no Excel/Google Sheets.
- Contas individuais para vários personais, com dados isolados por conta.
- Convites de uso único para novos personais, gerados pelo administrador geral dentro de Configurações e válidos por 7 dias.
- Papel de administrador geral e papel de personal, com rotas administrativas protegidas no servidor.
- Painel de monitoramento com contas, logins bem-sucedidos e recusados, sessões e histórico de alterações.
- Registro de IP e navegador para auditoria de acesso, sem armazenar senhas nem conteúdo dos formulários.
- Encerramento administrativo de sessões de outros dispositivos.
- Conta protegida por senha e sessão armazenada no PostgreSQL.
- Interface responsiva para computador, tablet e celular.

## Tecnologias

O projeto usa **JavaScript** (não Java), HTML e CSS no front-end, Node.js com Express no servidor e PostgreSQL como banco de dados. A biblioteca original de exercícios é mantida em JSON e importada para o banco automaticamente na primeira inicialização.

## Rodar localmente com Docker

Você precisa ter Docker Desktop instalado.

1. Extraia a pasta do projeto.
2. Copie `.env.example` para um arquivo chamado `.env`.
3. Edite `.env` e defina `SESSION_SECRET` e `SETUP_KEY` com valores próprios. A chave de sessão deve ter pelo menos 32 caracteres e a chave inicial pelo menos 12.
4. Na pasta do projeto, execute:

```bash
docker compose up --build -d
```

5. Abra `http://localhost:3000`.
6. Na primeira tela, informe a chave que você colocou em `SETUP_KEY`, seu nome, e-mail e uma senha com pelo menos 10 caracteres.

O PostgreSQL fica em um volume Docker chamado `iron_coach_data`; os dados não são apagados quando o container é reiniciado. Para parar a aplicação, use `docker compose down`. **Não use `docker compose down -v`** a menos que queira apagar também o volume do banco.

## Rodar sem Docker

É necessário Node.js 20 ou superior e uma instância PostgreSQL disponível.

```bash
cp .env.example .env
# Edite DATABASE_URL, SESSION_SECRET e SETUP_KEY
npm install
npm start
```

Abra `http://localhost:3000`. O servidor cria as tabelas e importa os exercícios do catálogo ao iniciar.

## Publicar na internet

A aplicação pode ser publicada em um serviço Node.js (por exemplo, Render) e usar PostgreSQL gerenciado (por exemplo, Neon ou Supabase).

1. Crie um banco PostgreSQL e copie a string de conexão (`DATABASE_URL`).
2. Publique a pasta/repositório no Render como **Web Service** com runtime Node.
3. Use `npm install --omit=dev` como comando de build e `npm start` como comando de inicialização.
4. Configure as variáveis de ambiente:
   - `NODE_ENV=production`
   - `DATABASE_URL` — string de conexão do PostgreSQL.
   - `SESSION_SECRET` — segredo aleatório longo, exclusivo da aplicação.
   - `SETUP_KEY` — chave privada para liberar a criação da primeira conta.
   - `PORT` — não precisa configurar manualmente no Render; a plataforma informa a porta.
5. Depois da publicação, abra a URL do site e crie a conta usando a `SETUP_KEY` configurada.

Existe um arquivo `render.yaml` com a configuração inicial sugerida. Em produção, use um banco PostgreSQL gerenciado com backup e armazenamento persistente. Não utilize o PostgreSQL de um container efêmero como banco de produção.

## Monitoramento e migração de dados

Antes da atualização, recomenda-se criar um backup ou ponto de restauração no Neon. Na inicialização, `db/schema.sql` executa uma migração **aditiva**: adiciona `role` e `is_active` à tabela `trainers` e cria `audit_events` e `audit_sessions` caso ainda não existam. Não apaga nem recria contas, alunos, exercícios, fichas ou sessões existentes. Em uma instalação existente sem administrador marcado, a conta de personal mais antiga é promovida a `admin`; na instalação nova, a conta criada em `/api/setup` recebe o papel `admin`. Contas criadas por convite recebem o papel `trainer`.

O menu **Monitoramento** aparece somente para administradores. Além da ocultação na interface, todos os endpoints `/api/admin/*` verificam a função `admin` no servidor. O painel apresenta contas, logins, tentativas de login recusadas, sessões, IP, navegador e alterações de alunos/exercícios/fichas. O administrador pode revogar sessões de outros dispositivos, mas não a sessão que está usando no momento.

Para fins de segurança e privacidade, o sistema registra e-mail informado em tentativa de login, endereço IP, user-agent, horário e tipo de evento. Não registra senha nem conteúdo dos formulários. Eventos e sessões de auditoria com mais de 180 dias são eliminados na inicialização. Informe os usuários sobre esse monitoramento e documente a finalidade e a retenção na política de privacidade/LGPD da instalação.

**Limite dos dados históricos:** os eventos só passam a ser registrados depois desta versão. Sessões anteriores à atualização serão reconhecidas quando fizerem a próxima requisição autenticada; o sistema não consegue reconstruir logins ou atividades ocorridos antes da instalação do monitoramento.

## Estrutura de dados

- `trainers`: conta do personal.
- `students`: alunos pertencentes ao personal.
- `exercises`: catálogo importado e exercícios personalizados.
- `workout_plans`: informações gerais de cada ficha.
- `workout_days`: divisão da ficha em sessões/dias.
- `workout_exercises`: exercícios e parâmetros de prescrição de cada sessão.

O esquema SQL está em `db/schema.sql`. A aplicação cria as tabelas automaticamente e vincula cada aluno e ficha à conta autenticada.

## Observações

- A configuração inicial cria a primeira conta de personal usando `SETUP_KEY`. Depois disso, não há cadastro público aberto: um personal já autenticado deve ir a **Configurações → Convidar outro personal → Gerar convite** e enviar o link de uso único ao próximo personal. O convite expira em 7 dias. Cada conta possui alunos, exercícios personalizados e fichas separados; o catálogo de referência de exercícios é compartilhado.
- Os caminhos de imagens existentes no JSON original são preservados como metadados; os arquivos de imagem em si não vieram junto com os JSONs enviados. Por isso, o catálogo usa cartões de texto e instruções em vez de mostrar imagens quebradas.
- A ficha PDF é gerada no servidor com as informações salvas. Para entregar a ficha atualizada, salve as alterações antes de baixar o PDF.
- Faça backups regulares do PostgreSQL. Este projeto é uma base funcional de gestão e organização; não substitui a avaliação profissional individual do aluno.

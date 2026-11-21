# Atualizar o Iron Coach para o painel de monitoramento

## Antes de começar

1. No Neon, crie um backup/ponto de restauração ou confirme que há um backup recente.
2. Não exclua o projeto Neon, o banco, nem as variáveis do Render.
3. Esta atualização é um patch do código; não substitua a pasta `.git` do repositório.

## Aplicar os arquivos

1. Baixe e extraia `iron-coach-monitoramento-update.zip` diretamente dentro da pasta local do repositório `iron-coach` (a mesma pasta que contém `.git`).
2. Permita que o Windows substitua os arquivos existentes.
3. Os arquivos devem ser colocados nestes caminhos, sem uma pasta `iron-coach-monitoring-update` adicional:
   - `src/server.js`
   - `db/schema.sql`
   - `public/app.js`
   - `public/index.html`
   - `public/styles.css`
   - `package.json`
   - `README.md`
4. Abra o GitHub Desktop. Confira as alterações, faça commit com a mensagem `Adiciona monitoramento administrativo ao Iron Coach` e clique em **Push origin**.
5. O Render deverá detectar o commit e iniciar um novo deploy. Aguarde o estado **Live** e confira os Logs.

## Como a migração funciona

Na inicialização, a aplicação executa `db/schema.sql`. A migração adiciona `role` e `is_active` à tabela `trainers` e cria `audit_events` e `audit_sessions` se não existirem. Ela não apaga ou recria contas, alunos, exercícios, fichas, nem altera os IDs existentes.

Se ainda não houver uma conta com `role = 'admin'`, a conta mais antiga cadastrada recebe o papel `admin`. Em uma instalação nova, a conta criada em `/api/setup` já recebe esse papel. Contas criadas por convite recebem o papel `trainer`.

Não é necessário executar SQL manualmente no Neon e não é necessário alterar `DATABASE_URL`, `SESSION_SECRET` ou `SETUP_KEY` no Render.

## Primeiro acesso após a atualização

1. Atualize a página do Iron Coach com `Ctrl + F5`.
2. Saia e entre novamente para gerar um evento de login novo.
3. Em Configurações, confira se o perfil aparece como **Administrador geral**.
4. O menu **Monitoramento** deve aparecer na navegação.

Se o seu perfil não aparecer como Administrador geral, não crie outro banco e não apague nada. Verifique o log de deploy e solicite ajuda para conferir o papel da conta mais antiga.

## Dados de auditoria

O histórico registra login aceito/recusado, logout, criação de conta e alterações de alunos, fichas, exercícios e convites. Para investigação de segurança, também registra IP e navegador. Não armazena senhas nem conteúdo de formulários. Os eventos e sessões são eliminados após 180 dias. Atualize a política de privacidade e informe os usuários sobre esse monitoramento.
